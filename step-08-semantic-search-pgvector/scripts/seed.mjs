// Copies the demo company's sales data into another company (your own org),
// so the signed-in account in Claude and ChatGPT sees data. Idempotent.
// Usage: node scripts/seed.mjs <org_id>   (or set SEED_ORG_ID in .dev.vars)
// Reads DATABASE_URL from the environment or the git-ignored .dev.vars.
// Row-level security is forced on every business table, so this script sets
// app.tenant_id for the transaction the same way tools do: first 'demo' to
// read the sample rows, then the target company to write the copies.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readDevVars() {
	const vars = {};
	let text;
	try {
		text = await readFile(path.join(root, ".dev.vars"), "utf8");
	} catch {
		return vars;
	}
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		vars[key] = value;
	}
	return vars;
}

const devVars = await readDevVars();
const connectionString = process.env.DATABASE_URL || devVars.DATABASE_URL;
const targetOrg = process.argv[2] || process.env.SEED_ORG_ID || devVars.SEED_ORG_ID;
if (!connectionString) {
	console.error("DATABASE_URL is not set. Add it to .dev.vars or the environment.");
	process.exit(1);
}
if (!targetOrg || targetOrg === "demo") {
	console.error("Usage: node scripts/seed.mjs <org_id>  (a real company id, not 'demo')");
	process.exit(1);
}

const client = new pg.Client({ connectionString });
client.on("error", (error) => console.error("Postgres client error", error));
await client.connect();
try {
	await client.query("BEGIN");

	// 1. Read the demo company's rows with the tenant set to 'demo'.
	await client.query("SELECT set_config('app.tenant_id', 'demo', true)");
	const categories = (
		await client.query(
			"SELECT category_id, name FROM sales.categories WHERE org_id = 'demo' ORDER BY category_id",
		)
	).rows;
	const customers = (
		await client.query(
			"SELECT customer_id, name, email, city FROM sales.customers WHERE org_id = 'demo' ORDER BY customer_id",
		)
	).rows;
	const products = (
		await client.query(
			"SELECT product_id, name, category_id, list_price FROM sales.products WHERE org_id = 'demo' ORDER BY product_id",
		)
	).rows;
	const orders = (
		await client.query(
			"SELECT order_id, customer_id, order_date, paid_on FROM sales.orders WHERE org_id = 'demo' ORDER BY order_id",
		)
	).rows;
	const items = (
		await client.query(
			"SELECT order_id, line_no, product_id, quantity, unit_price FROM sales.order_items WHERE org_id = 'demo' ORDER BY order_id, line_no",
		)
	).rows;
	const flat = (
		await client.query(
			`SELECT order_id, order_date, customer_name, customer_email, customer_city,
			        product_name, category, unit_price, quantity, paid_on
			   FROM staging.flat_sales WHERE org_id = 'demo' ORDER BY order_id, product_name`,
		)
	).rows;

	// 2. Switch the transaction to the target company before writing.
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrg]);

	for (const row of categories) {
		await client.query(
			`INSERT INTO sales.categories (org_id, category_id, name)
			 VALUES ($1, $2, $3) ON CONFLICT (org_id, category_id) DO NOTHING`,
			[targetOrg, row.category_id, row.name],
		);
	}
	for (const row of customers) {
		await client.query(
			`INSERT INTO sales.customers (org_id, customer_id, name, email, city)
			 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id, customer_id) DO NOTHING`,
			[targetOrg, row.customer_id, row.name, row.email, row.city],
		);
	}
	for (const row of products) {
		await client.query(
			`INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
			 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id, product_id) DO NOTHING`,
			[targetOrg, row.product_id, row.name, row.category_id, row.list_price],
		);
	}
	for (const row of orders) {
		await client.query(
			`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date, paid_on)
			 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id, order_id) DO NOTHING`,
			[targetOrg, row.order_id, row.customer_id, row.order_date, row.paid_on],
		);
	}
	for (const row of items) {
		await client.query(
			`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
			 VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
			[targetOrg, row.order_id, row.line_no, row.product_id, row.quantity, row.unit_price],
		);
	}
	let flatCopied = 0;
	for (const row of flat) {
		const res = await client.query(
			`INSERT INTO staging.flat_sales
			 (org_id, order_id, order_date, customer_name, customer_email, customer_city,
			  product_name, category, unit_price, quantity, paid_on)
			 SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
			  WHERE NOT EXISTS (
			        SELECT 1 FROM staging.flat_sales
			         WHERE org_id = $1 AND order_id = $2
			           AND product_name = $7 AND unit_price = $9 AND quantity = $10
			  )`,
			[
				targetOrg,
				row.order_id,
				row.order_date,
				row.customer_name,
				row.customer_email,
				row.customer_city,
				row.product_name,
				row.category,
				row.unit_price,
				row.quantity,
				row.paid_on,
			],
		);
		flatCopied += res.rowCount ?? 0;
	}
	await client.query("COMMIT");
	console.log(`categories: ${categories.length} row(s) copied into ${targetOrg}`);
	console.log(`customers: ${customers.length} row(s) copied into ${targetOrg}`);
	console.log(`products: ${products.length} row(s) copied into ${targetOrg}`);
	console.log(`orders: ${orders.length} row(s) copied into ${targetOrg}`);
	console.log(`order_items: ${items.length} row(s) copied into ${targetOrg}`);
	console.log(`flat_sales: up to ${flatCopied} row(s) copied into ${targetOrg}`);
} catch (error) {
	await client.query("ROLLBACK");
	throw error;
} finally {
	await client.end().catch(() => {});
}
