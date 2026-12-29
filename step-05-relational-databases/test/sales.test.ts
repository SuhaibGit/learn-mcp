import { beforeAll, describe, expect, it } from "vite-plus/test";
import { withDb } from "../src/db.ts";
import { compareDesigns, describeSchema, runBusinessQuestion } from "../src/sales.ts";
import migration1 from "../db/migrations/0001_flat_sales.sql?raw";
import migration2 from "../db/migrations/0002_1nf.sql?raw";
import migration3 from "../db/migrations/0003_2nf.sql?raw";
import migration4 from "../db/migrations/0004_3nf.sql?raw";

const MIGRATIONS: Array<[string, string]> = [
	["0001_flat_sales", migration1],
	["0002_1nf", migration2],
	["0003_2nf", migration3],
	["0004_3nf", migration4],
];

function testDb<T>(fn: (client: import("pg").Client) => Promise<T>): Promise<T> {
	return withDb({ DATABASE_URL: __TEST_DATABASE_URL__ }, fn);
}

async function applyMigrations(client: import("pg").Client) {
	await client.query(`
		CREATE TABLE IF NOT EXISTS public.schema_migrations (
			version text PRIMARY KEY,
			applied_at timestamptz NOT NULL DEFAULT now()
		)
	`);
	const applied = new Set(
		(await client.query("SELECT version FROM public.schema_migrations")).rows.map(
			(row: { version: string }) => row.version,
		),
	);
	for (const [version, sql] of MIGRATIONS) {
		if (applied.has(version)) continue;
		await client.query("BEGIN");
		try {
			await client.query(sql);
			await client.query("INSERT INTO public.schema_migrations (version) VALUES ($1)", [
				version,
			]);
			await client.query("COMMIT");
		} catch (error) {
			await client.query("ROLLBACK");
			throw error;
		}
	}
}

async function seedTestOrgs(client: import("pg").Client) {
	for (const org of ["test_a", "test_b"]) {
		await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [org]);
		await client.query("DELETE FROM sales.order_items WHERE org_id = $1", [org]);
		await client.query("DELETE FROM sales.orders WHERE org_id = $1", [org]);
		await client.query("DELETE FROM sales.products WHERE org_id = $1", [org]);
		await client.query("DELETE FROM sales.categories WHERE org_id = $1", [org]);
		await client.query("DELETE FROM sales.customers WHERE org_id = $1", [org]);
	}

	// Org A: two customers, two products, Jan/Feb 2025 orders.
	await client.query(
		`INSERT INTO sales.categories (org_id, category_id, name) VALUES
		 ('test_a', 1, 'Packaging'), ('test_a', 2, 'Safety'),
		 ('test_b', 1, 'Packaging')`,
	);
	await client.query(
		`INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES
		 ('test_a', 1, 'Harbor Hardware', 'harbor@example.com', 'Portland'),
		 ('test_a', 2, 'Cedar Co', 'cedar@example.com', 'Seattle'),
		 ('test_b', 1, 'Other Org Customer', 'other@example.com', 'Boise')`,
	);
	await client.query(
		`INSERT INTO sales.products (org_id, product_id, name, category_id, list_price) VALUES
		 ('test_a', 1, 'Packing Tape', 1, 4.50),
		 ('test_a', 2, 'Nitrile Gloves', 2, 10.00),
		 ('test_b', 1, 'Packing Tape', 1, 4.50)`,
	);
	await client.query(
		`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date, paid_on) VALUES
		 ('test_a', 'SO-T1', 1, '2025-01-08', '2025-01-07'),
		 ('test_a', 'SO-T2', 2, '2025-02-04', NULL),
		 ('test_a', 'SO-T3', 1, '2025-03-01', '2025-02-28'),
		 ('test_b', 'SO-B1', 1, '2025-01-15', '2025-01-14')`,
	);
	// SO-T1: 10 * 4.50 + 2 * 9.50 = 64 (historic line price differs from list_price).
	// SO-T2: 5 * 10.00 = 50. SO-T3: 4 * 4.50 = 18. Org B: 999 (must never appear for A).
	await client.query(
		`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES
		 ('test_a', 'SO-T1', 1, 1, 10, 4.50),
		 ('test_a', 'SO-T1', 2, 2, 2, 9.50),
		 ('test_a', 'SO-T2', 1, 2, 5, 10.00),
		 ('test_a', 'SO-T3', 1, 1, 4, 4.50),
		 ('test_b', 'SO-B1', 1, 1, 100, 9.99)`,
	);
	// The old flat sheet: a multi-product cell, and Harbor in two cities.
	await client.query(
		`INSERT INTO staging.flat_sales
		 (org_id, order_id, order_date, customer_name, customer_email, customer_city,
		  product_name, category, unit_price, quantity, paid_on) VALUES
		 ('test_a', 'SO-T1', '2025-01-08', 'Harbor Hardware', 'harbor@example.com', 'Portland',
		  'Packing Tape; Nitrile Gloves', 'Packaging; Safety', '4.50; 9.50', '10; 2', '2025-01-07'),
		 ('test_a', 'SO-T2', '2025-02-04', 'Cedar Co', 'cedar@example.com', 'Seattle',
		  'Nitrile Gloves', 'Safety', '10.00', '5', NULL),
		 ('test_a', 'SO-T3', '2025-03-01', 'Harbor Hardware', 'harbor@example.com', 'Seattle',
		  'Packing Tape', 'Packaging', '4.50', '4', '2025-02-28')`,
	);
}

describe.skipIf(!__TEST_DATABASE_URL__)("sales database and tools (real Postgres)", () => {
	beforeAll(async () => {
		await testDb(async (client) => {
			await applyMigrations(client);
			await seedTestOrgs(client);
		});
	});

	it("describe_schema returns tables, keys and foreign keys", async () => {
		const tables = await testDb((client) => describeSchema(client));
		const customers = tables.find((t) => t.schema === "sales" && t.name === "customers");
		expect(customers?.primaryKey).toEqual(["org_id", "customer_id"]);
		const orderItems = tables.find((t) => t.schema === "sales" && t.name === "order_items");
		expect(orderItems?.primaryKey).toEqual(["org_id", "order_id", "line_no"]);
		expect(
			orderItems?.foreignKeys.some(
				(fk) => fk.references.table === "products" && fk.columns.includes("org_id"),
			),
		).toBe(true);
		expect(tables.some((t) => t.schema === "staging" && t.name === "flat_sales")).toBe(true);
	});

	it("answers questions from the signed-in company's rows only", async () => {
		const a = await testDb((client) => runBusinessQuestion(client, "test_a", "monthly_revenue"));
		expect(a.rows).toEqual([
			{ month: "2025-01", revenue: 64, orders: 1 },
			{ month: "2025-02", revenue: 50, orders: 1 },
			{ month: "2025-03", revenue: 18, orders: 1 },
		]);
		const b = await testDb((client) => runBusinessQuestion(client, "test_b", "monthly_revenue"));
		expect(b.rows).toEqual([{ month: "2025-01", revenue: 999, orders: 1 }]);
	});

	it("top_products uses line unit_price, not today's list_price", async () => {
		const top = await testDb((client) => runBusinessQuestion(client, "test_a", "top_products"));
		expect(top.rows[0]).toEqual({ product: "Nitrile Gloves", units: 7, revenue: 69 });
		expect(top.rows[1]).toEqual({ product: "Packing Tape", units: 14, revenue: 63 });
	});

	it("handles parameterised and empty answers clearly", async () => {
		const cust = await testDb((client) =>
			runBusinessQuestion(client, "test_a", "customer_revenue", {
				customerName: "harbor hardware",
			}),
		);
		expect(cust.rows).toEqual([{ customer: "Harbor Hardware", orders: 2, revenue: 82 }]);

		const prod = await testDb((client) =>
			runBusinessQuestion(client, "test_a", "product_sales", { productName: "Nitrile Gloves" }),
		);
		expect(prod.rows).toEqual([
			{ product: "Nitrile Gloves", list_price: 10, units: 7, revenue: 69 },
		]);

		const unpaid = await testDb((client) =>
			runBusinessQuestion(client, "test_a", "unpaid_orders"),
		);
		expect(unpaid.rows).toEqual([
			{ order_id: "SO-T2", customer: "Cedar Co", order_date: "2025-02-04", total: 50 },
		]);

		const none = await testDb((client) =>
			runBusinessQuestion(client, "test_a", "customer_revenue", { customerName: "Nobody" }),
		);
		expect(none.rows).toEqual([]);
		expect(none.summary).toContain("no matching data");
	});

	it("compare_designs reports the flat sheet's anomalies and difference", async () => {
		const total = await testDb((client) => compareDesigns(client, "test_a", "total_revenue"));
		// Flat excludes the multi-product cell (SO-T1, 64); single cells total 50 + 18 = 68.
		// Normalized includes all lines: 132.
		expect(total.flat).toEqual([{ revenue: 68, lines: 2 }]);
		expect(total.normalized).toEqual([{ revenue: 132, lines: 4 }]);
		expect(total.anomalies.join(" ")).toContain("SO-T1");

		const city = await testDb((client) => compareDesigns(client, "test_a", "revenue_by_city"));
		expect(city.anomalies.join(" ")).toContain("Harbor Hardware");
		expect(city.anomalies.join(" ")).toContain("Portland, Seattle");
		// Normalized sees one city for Harbor; flat splits it across Portland and Seattle.
		expect(city.normalized).toEqual([
			{ city: "Portland", revenue: 82 },
			{ city: "Seattle", revenue: 50 },
		]);
	});

	it("enforces company-scoped foreign keys (no pointing at another company's row)", async () => {
		// Org B has product 1 only; product 2 exists for Org A only.
		await expect(
			testDb((client) =>
				client.query(
					`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
					 VALUES ('test_b', 'SO-B1', 2, 2, 1, 10.00)`,
				),
			),
		).rejects.toThrow(/foreign key/i);

		// A duplicate customer name inside one company is refused by UNIQUE (org_id, name).
		await expect(
			testDb((client) =>
				client.query(
					`INSERT INTO sales.customers (org_id, customer_id, name, email, city)
					 VALUES ('test_a', 99, 'Harbor Hardware', 'x@example.com', 'Portland')`,
				),
			),
		).rejects.toThrow(/unique/i);
	});
});
