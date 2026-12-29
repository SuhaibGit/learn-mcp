// Copies the demo company's sales data into another company (your own org),
// so the signed-in account in Claude and ChatGPT sees data. Idempotent.
// Usage: node scripts/seed.mjs <org_id>   (or set SEED_ORG_ID in .dev.vars)
// Reads DATABASE_URL from the environment or the git-ignored .dev.vars.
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
	const copies = [
		[
			"categories",
			`INSERT INTO sales.categories (org_id, category_id, name)
			 SELECT $1, category_id, name FROM sales.categories WHERE org_id = 'demo'
			 ON CONFLICT (org_id, category_id) DO NOTHING`,
		],
		[
			"customers",
			`INSERT INTO sales.customers (org_id, customer_id, name, email, city)
			 SELECT $1, customer_id, name, email, city FROM sales.customers WHERE org_id = 'demo'
			 ON CONFLICT (org_id, customer_id) DO NOTHING`,
		],
		[
			"products",
			`INSERT INTO sales.products (org_id, product_id, name, category_id, list_price)
			 SELECT $1, product_id, name, category_id, list_price FROM sales.products WHERE org_id = 'demo'
			 ON CONFLICT (org_id, product_id) DO NOTHING`,
		],
		[
			"orders",
			`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date, paid_on)
			 SELECT $1, order_id, customer_id, order_date, paid_on FROM sales.orders WHERE org_id = 'demo'
			 ON CONFLICT (org_id, order_id) DO NOTHING`,
		],
		[
			"order_items",
			`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
			 SELECT $1, order_id, line_no, product_id, quantity, unit_price FROM sales.order_items WHERE org_id = 'demo'
			 ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
		],
	];
	for (const [table, sql] of copies) {
		const result = await client.query(sql, [targetOrg]);
		console.log(`${table}: ${result.rowCount} row(s) copied into ${targetOrg}`);
	}
	await client.query("COMMIT");
} catch (error) {
	await client.query("ROLLBACK");
	throw error;
} finally {
	await client.end().catch(() => {});
}
