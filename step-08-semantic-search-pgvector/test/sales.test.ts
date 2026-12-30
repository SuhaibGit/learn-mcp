import { beforeAll, describe, expect, it } from "vite-plus/test";
import { forTenant, withDb } from "../src/db.ts";
import {
	compareDesigns,
	createOrder,
	describeSchema,
	getSalesSummary,
	listOrders,
	QUESTION_NAMES,
	runBusinessQuestion,
} from "../src/sales.ts";
import {
	replacePolicyDocument,
	searchPolicyPassages,
	searchProductDescriptions,
} from "../src/retrieval.ts";
import { testEmbedding } from "../src/test-embedder.mjs";
import {
	addPolicyDocumentForTenant,
	answerBusinessQuestionForTenant,
	compareDesignsForTenant,
	createOrderForTenant,
	describeSchemaForTenant,
	findProductsForTenant,
	getSalesSummaryForTenant,
	listOrdersForTenant,
	searchSalesPolicyForTenant,
} from "../src/tool-db.ts";
import migration1 from "../db/migrations/0001_flat_sales.sql?raw";
import migration2 from "../db/migrations/0002_1nf.sql?raw";
import migration3 from "../db/migrations/0003_2nf.sql?raw";
import migration4 from "../db/migrations/0004_3nf.sql?raw";
import migration5 from "../db/migrations/0005_connector_role.sql?raw";
import migration6 from "../db/migrations/0006_rls.sql?raw";
import migration7 from "../db/migrations/0007_tenants.sql?raw";
import migration8 from "../db/migrations/0008_company_settings.sql?raw";
import migration9 from "../db/migrations/0009_revoke_truncate_new_tables.sql?raw";
import migration10 from "../db/migrations/0010_pgvector_policies.sql?raw";
import migration11 from "../db/migrations/0011_hnsw_vector_indexes.sql?raw";

const MIGRATIONS: Array<[string, string]> = [
	["0001_flat_sales", migration1],
	["0002_1nf", migration2],
	["0003_2nf", migration3],
	["0004_3nf", migration4],
	["0005_connector_role", migration5],
	["0006_rls", migration6],
	["0007_tenants", migration7],
	["0008_company_settings", migration8],
	["0009_revoke_truncate_new_tables", migration9],
	["0010_pgvector_policies", migration10],
	["0011_hnsw_vector_indexes", migration11],
];

const OWNER_ENV = { DATABASE_URL: __TEST_DATABASE_URL__ };
// The app_connector login for the dev branch: NOBYPASSRLS, so tests using it
// exercise row-level security the same way the deployed Worker does.
const APP_ENV = { DATABASE_URL: __TEST_APP_DATABASE_URL__ };
const RETRIEVAL_ENV = { ...APP_ENV, EMBEDDINGS: "test" };

function testDb<T>(fn: (client: import("pg").Client) => Promise<T>): Promise<T> {
	return withDb(OWNER_ENV, fn);
}

function appTenant<T>(orgId: string, fn: (client: import("pg").Client) => Promise<T>): Promise<T> {
	return forTenant(APP_ENV, { orgId }, fn);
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

// Seeds two companies. It sets app.tenant_id the same way tools do, so it
// works even when FORCE RLS applies to the owner (no relying on BYPASSRLS).
async function seedTestOrgs(client: import("pg").Client) {
	await client.query("BEGIN");
	try {
		for (const org of ["test_a", "test_b"]) {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
			await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [org]);
			await client.query("DELETE FROM sales.order_items WHERE org_id = $1", [org]);
			await client.query("DELETE FROM sales.orders WHERE org_id = $1", [org]);
			await client.query("DELETE FROM sales.policy_documents WHERE org_id = $1", [org]);
			await client.query("DELETE FROM sales.products WHERE org_id = $1", [org]);
			await client.query("DELETE FROM sales.categories WHERE org_id = $1", [org]);
			await client.query("DELETE FROM sales.customers WHERE org_id = $1", [org]);
		}

		// Org A: two customers, two products, Jan/Feb/Mar 2025 orders.
		await client.query("SELECT set_config('app.tenant_id', 'test_a', true)");
		await client.query(
			`INSERT INTO sales.categories (org_id, category_id, name) VALUES
			 ('test_a', 1, 'Packaging'), ('test_a', 2, 'Safety')`,
		);
		await client.query(
			`INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES
			 ('test_a', 1, 'Harbor Hardware', 'harbor@example.com', 'Portland'),
			 ('test_a', 2, 'Cedar Co', 'cedar@example.com', 'Seattle')`,
		);
		await client.query(
			`INSERT INTO sales.products (org_id, product_id, name, category_id, list_price) VALUES
			 ('test_a', 1, 'Packing Tape', 1, 4.50),
			 ('test_a', 2, 'Nitrile Gloves', 2, 10.00)`,
		);
		await setProductDescription(
			client,
			"test_a",
			1,
			"Strong brown adhesive tape for sealing cardboard shipping boxes.",
		);
		await setProductDescription(
			client,
			"test_a",
			2,
			"Disposable protective gloves for handling chemicals and food.",
		);
		await insertPolicy(client, "test_a", "discounts", "Discount policy", [
			"Sales representatives may offer up to 10% off list price without approval.",
			"Discounts above 20% need approval from the company owner.",
		]);
		await insertPolicy(client, "test_a", "returns", "Return policy", [
			"Customers may return unused stock within 30 days of delivery with a receipt.",
			"Refunds are issued as credit to the customer account within 5 business days.",
		]);
		await client.query(
			`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date, paid_on) VALUES
			 ('test_a', 'SO-T1', 1, '2025-01-08', '2025-01-07'),
			 ('test_a', 'SO-T2', 2, '2025-02-04', NULL),
			 ('test_a', 'SO-T3', 1, '2025-03-01', '2025-02-28')`,
		);
		// SO-T1: 10 * 4.50 + 2 * 9.50 = 64 (historic line price differs from list_price).
		// SO-T2: 5 * 10.00 = 50. SO-T3: 4 * 4.50 = 18.
		await client.query(
			`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES
			 ('test_a', 'SO-T1', 1, 1, 10, 4.50),
			 ('test_a', 'SO-T1', 2, 2, 2, 9.50),
			 ('test_a', 'SO-T2', 1, 2, 5, 10.00),
			 ('test_a', 'SO-T3', 1, 1, 4, 4.50)`,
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

		// Org B: sentinel rows that must never appear in Org A's results.
		await client.query("SELECT set_config('app.tenant_id', 'test_b', true)");
		await client.query(
			`INSERT INTO sales.categories (org_id, category_id, name) VALUES
			 ('test_b', 1, 'Packaging')`,
		);
		await client.query(
			`INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES
			 ('test_b', 1, 'Other Org Customer', 'other@example.com', 'Boise')`,
		);
		await client.query(
			`INSERT INTO sales.products (org_id, product_id, name, category_id, list_price) VALUES
			 ('test_b', 1, 'Packing Tape', 1, 4.50),
			 ('test_b', 3, 'B Only Widget', 1, 7.77)`,
		);
		await setProductDescription(
			client,
			"test_b",
			3,
			"Secret Org B widget for sentinel tests.",
		);
		await insertPolicy(client, "test_b", "returns", "Return policy", [
			"Org B Policy Sentinel: returns are allowed within 2 days only.",
		]);
		await client.query(
			`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date, paid_on) VALUES
			 ('test_b', 'SO-B1', 1, '2025-01-15', '2025-01-14')`,
		);
		await client.query(
			`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES
			 ('test_b', 'SO-B1', 1, 1, 100, 9.99)`,
		);
		await client.query(
			`INSERT INTO staging.flat_sales
			 (org_id, order_id, order_date, customer_name, customer_email, customer_city,
			  product_name, category, unit_price, quantity, paid_on) VALUES
			 ('test_b', 'SO-B1', '2025-01-15', 'Other Org Customer', 'other@example.com', 'Boise',
			  'Packing Tape', 'Packaging', '9.99', '100', '2025-01-14')`,
		);
		await client.query("COMMIT");
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}

// Markers that exist only for Org B in the seeded test data.
const OTHER_ORG_MARKERS =
	/Other Org Customer|other@example\.com|Boise|SO-B1|B Only Widget|Org B Policy Sentinel|999/;

function vectorLiteral(vector: Array<number>): string {
	return `[${vector.join(",")}]`;
}

async function insertPolicy(
	client: import("pg").Client,
	orgId: string,
	documentId: string,
	title: string,
	rules: Array<string>,
) {
	await client.query(
		`INSERT INTO sales.policy_documents (org_id, document_id, title)
		 VALUES ($1, $2, $3)`,
		[orgId, documentId, title],
	);
	for (const [index, rule] of rules.entries()) {
		await client.query(
			`INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
			 VALUES ($1, $2, $3, $4, $5::vector)`,
			[orgId, documentId, index + 1, rule, vectorLiteral(testEmbedding(rule))],
		);
	}
}

async function setProductDescription(
	client: import("pg").Client,
	orgId: string,
	productId: number,
	description: string,
) {
	await client.query(
		`UPDATE sales.products
		    SET description = $3, description_embedding = $4::vector
		  WHERE org_id = $1 AND product_id = $2`,
		[orgId, productId, description, vectorLiteral(testEmbedding(description))],
	);
}

function expectNoOtherOrg(value: unknown) {
	expect(JSON.stringify(value)).not.toMatch(OTHER_ORG_MARKERS);
}

describe.skipIf(!__TEST_DATABASE_URL__ || !__TEST_APP_DATABASE_URL__)(
	"sales database and tools (real Postgres)",
	() => {
		beforeAll(async () => {
			await testDb(async (client) => {
				await applyMigrations(client);
				await seedTestOrgs(client);
			});
		});

		it("connector role has no BYPASSRLS and cannot change the schema", async () => {
			const role = await testDb((client) =>
				client.query(
					`SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin
					   FROM pg_roles WHERE rolname = 'app_connector'`,
				),
			);
			expect(role.rows[0]).toEqual({
				rolsuper: false,
				rolbypassrls: false,
				rolcreaterole: false,
				rolcreatedb: false,
				rolcanlogin: true,
			});
			const rights = await testDb((client) =>
				client.query(
					`SELECT has_schema_privilege('app_connector', 'sales', 'USAGE') AS schema_usage,
					        has_schema_privilege('app_connector', 'sales', 'CREATE') AS schema_create,
					        has_table_privilege('app_connector', 'sales.orders', 'SELECT') AS can_select,
					        has_table_privilege('app_connector', 'sales.orders', 'INSERT') AS can_insert,
					        has_table_privilege('app_connector', 'sales.orders', 'TRUNCATE') AS can_truncate,
					        has_table_privilege('app_connector', 'sales.orders', 'DELETE') AS can_delete,
					        has_table_privilege('app_connector', 'staging.flat_sales', 'SELECT') AS can_read_flat,
					        has_table_privilege('app_connector', 'staging.flat_sales', 'INSERT') AS can_write_flat`,
				),
			);
			expect(rights.rows[0]).toEqual({
				schema_usage: true,
				schema_create: false,
				can_select: true,
				can_insert: true,
				can_truncate: false,
				can_delete: true,
				can_read_flat: true,
				can_write_flat: false,
			});
		});

		it("closes lesson 19.10 gaps: no TRUNCATE, SECURITY DEFINER functions, unsafe views or materialized views", async () => {
			const gaps = await testDb(async (client) => {
				const tables = await client.query(
					`SELECT schemaname, tablename FROM pg_tables
					  WHERE schemaname IN ('sales', 'staging')`,
				);
				const truncatable: string[] = [];
				for (const row of tables.rows as Array<{ schemaname: string; tablename: string }>) {
					const fq = `"${row.schemaname}"."${row.tablename}"`;
					const rights = await client.query(
						`SELECT has_table_privilege('app_connector', $1, 'TRUNCATE') AS connector,
						        has_table_privilege(current_user, $1, 'TRUNCATE') AS owner`,
						[fq],
					);
					if (rights.rows[0]?.connector || rights.rows[0]?.owner) truncatable.push(fq);
				}
				const definer = await client.query(
					`SELECT p.oid::regprocedure::text AS fn
					   FROM pg_proc p
					   JOIN pg_namespace n ON n.oid = p.pronamespace
					  WHERE n.nspname IN ('sales', 'staging', 'public')
					    AND p.prosecdef
					    AND has_function_privilege('app_connector', p.oid, 'EXECUTE')`,
				);
				const unsafeViews = await client.query(
					`SELECT c.oid::regclass::text AS view_name
					   FROM pg_class c
					   JOIN pg_namespace n ON n.oid = c.relnamespace
					  WHERE n.nspname IN ('sales', 'staging', 'public')
					    AND c.relkind IN ('v', 'm')
					    AND has_table_privilege('app_connector', c.oid, 'SELECT')
					    AND (
					          c.relkind = 'm'
					          OR NOT EXISTS (
					               SELECT 1
					                 FROM unnest(coalesce(c.reloptions, ARRAY[]::text[])) AS opt
					                WHERE opt = 'security_invoker=true'
					             )
					        )`,
				);
				return {
					truncatable,
					definer: definer.rows.map((r: { fn: string }) => r.fn),
					views: unsafeViews.rows.map((r: { view_name: string }) => r.view_name),
				};
			});
			expect(gaps).toEqual({ truncatable: [], definer: [], views: [] });
		});

		it("describe_schema returns tables, keys and foreign keys", async () => {
			const tables = await describeSchemaForTenant(APP_ENV, { orgId: "test_a" });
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

		it("has HNSW indexes on the policy and product vector columns", async () => {
			const indexes = await testDb(async (client) => {
				const result = await client.query<{ indexname: string; indexdef: string }>(
					`SELECT indexname, indexdef
					   FROM pg_indexes
					  WHERE schemaname = 'sales'
					    AND indexname IN ('policy_passages_embedding_hnsw', 'products_description_embedding_hnsw')
					  ORDER BY indexname`,
				);
				return result.rows;
			});
			expect(indexes.map((row) => row.indexname)).toEqual([
				"policy_passages_embedding_hnsw",
				"products_description_embedding_hnsw",
			]);
			for (const index of indexes) {
				expect(index.indexdef).toMatch(/USING hnsw .*vector_cosine_ops/);
			}
		});

		it("answers questions from the signed-in company's rows only", async () => {
			const a = await answerBusinessQuestionForTenant(APP_ENV, { orgId: "test_a" }, "monthly_revenue", {});
			expect(a.rows).toEqual([
				{ month: "2025-01", revenue: 64, orders: 1 },
				{ month: "2025-02", revenue: 50, orders: 1 },
				{ month: "2025-03", revenue: 18, orders: 1 },
			]);
			const b = await answerBusinessQuestionForTenant(APP_ENV, { orgId: "test_b" }, "monthly_revenue", {});
			expect(b.rows).toEqual([{ month: "2025-01", revenue: 999, orders: 1 }]);
		});

		it("search_sales_policy cites the closest passages or abstains when nothing is close enough", async () => {
			const answered = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"How many days do customers have to return unused stock?",
			);
			expect(answered.abstained).toBe(false);
			expect(answered.passages[0]).toMatchObject({ title: "Return policy", line: 1 });
			expect(answered.passages[0]?.content).toContain("30 days");
			expect(answered.passages[0]?.similarity).toBeGreaterThanOrEqual(answered.threshold);
			expect(answered.passages.length).toBeLessThanOrEqual(3);
			expect(answered.message).toMatch(/Cite/);

			const offTopic = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"What is the capital city of France?",
			);
			expect(offTopic.abstained).toBe(true);
			expect(offTopic.passages).toEqual([]);
			expect(offTopic.message).toMatch(/do not cover/);
		});

		it("one company's search never returns another company's passage or product", async () => {
			const b = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_b" },
				"Org B Policy Sentinel returns allowed within",
			);
			expect(b.abstained).toBe(false);
			expect(b.passages[0]?.content).toContain("Org B Policy Sentinel");

			const a = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"Org B Policy Sentinel returns allowed within",
			);
			expectNoOtherOrg(a.passages);

			const productsA = await findProductsForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"protective gloves for handling chemicals",
			);
			expect(productsA.abstained).toBe(false);
			expect(productsA.products[0]?.name).toBe("Nitrile Gloves");
			expect(productsA.products[0]?.similarity).toBeGreaterThanOrEqual(productsA.threshold);
			expect(productsA.message).toMatch(/cite the product name/i);

			const bProduct = await findProductsForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_b" },
				"Secret Org B widget for sentinel tests",
			);
			expect(bProduct.abstained).toBe(false);
			expect(bProduct.products[0]?.name).toBe("B Only Widget");

			const aProducts = await findProductsForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"Secret Org B widget for sentinel tests",
			);
			expectNoOtherOrg(aProducts);
			expect(aProducts.products.map((product) => product.name)).not.toContain("B Only Widget");
		});

		it("add_policy_document replaces one company's document in one transaction", async () => {
			const saved = await addPolicyDocumentForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				{
					documentId: "returns",
					title: "Return policy",
					rules: [
						"Returns are accepted within 45 days with a receipt.",
						"Custom orders cannot be returned.",
					],
				},
			);
			expect(saved.passages).toBe(2);
			expect(saved.lines).toEqual([
				{ line: 1, content: "Returns are accepted within 45 days with a receipt." },
				{ line: 2, content: "Custom orders cannot be returned." },
			]);

			const a = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"Returns are accepted within 45 days with a receipt.",
			);
			expect(a.passages[0]?.content).toContain("45 days");
			expect(a.passages.some((passage) => passage.content.includes("30 days"))).toBe(false);

			const b = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_b" },
				"Org B Policy Sentinel returns allowed within",
			);
			expect(b.passages[0]?.content).toContain("Org B Policy Sentinel");

			// Embedding fails before the transaction: the old version stays live.
			const badAi = {
				run: async () => ({ data: [new Array(1023).fill(0)] }),
			};
			await expect(
				addPolicyDocumentForTenant(
					{ ...APP_ENV, AI: badAi },
					{ orgId: "test_a" },
					{
						documentId: "returns",
						title: "Return policy",
						rules: ["New rule that should not be saved."],
					},
				),
			).rejects.toThrow(/1023 dimensions/);
			const afterEmbedFailure = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"Returns are accepted within 45 days with a receipt.",
			);
			expect(afterEmbedFailure.passages[0]?.content).toContain("45 days");

			// A database failure halfway through rolls back the delete and inserts.
			await expect(
				appTenant("test_a", (client) =>
					replacePolicyDocument(
						client,
						"test_a",
						{
							documentId: "returns",
							title: "Return policy",
							rules: ["First new rule", "Second new rule"],
						},
						[testEmbedding("First new rule"), new Array(1023).fill(0)],
					),
				),
			).rejects.toThrow();
			const afterDbFailure = await searchSalesPolicyForTenant(
				RETRIEVAL_ENV,
				{ orgId: "test_a" },
				"Returns are accepted within 45 days with a receipt.",
			);
			expect(afterDbFailure.passages[0]?.content).toContain("45 days");
		});

		it("top_products uses line unit_price, not today's list_price", async () => {
			const top = await answerBusinessQuestionForTenant(APP_ENV, { orgId: "test_a" }, "top_products", {});
			expect(top.rows[0]).toEqual({ product: "Nitrile Gloves", units: 7, revenue: 69 });
			expect(top.rows[1]).toEqual({ product: "Packing Tape", units: 14, revenue: 63 });
		});

		it("handles parameterised and empty answers clearly", async () => {
			const cust = await answerBusinessQuestionForTenant(
				APP_ENV,
				{ orgId: "test_a" },
				"customer_revenue",
				{ customerName: "harbor hardware" },
			);
			expect(cust.rows).toEqual([{ customer: "Harbor Hardware", orders: 2, revenue: 82 }]);

			const prod = await answerBusinessQuestionForTenant(
				APP_ENV,
				{ orgId: "test_a" },
				"product_sales",
				{ productName: "Nitrile Gloves" },
			);
			expect(prod.rows).toEqual([
				{ product: "Nitrile Gloves", list_price: 10, units: 7, revenue: 69 },
			]);

			const unpaid = await answerBusinessQuestionForTenant(APP_ENV, { orgId: "test_a" }, "unpaid_orders", {});
			expect(unpaid.rows).toEqual([
				{ order_id: "SO-T2", customer: "Cedar Co", order_date: "2025-02-04", total: 50 },
			]);

			const none = await answerBusinessQuestionForTenant(
				APP_ENV,
				{ orgId: "test_a" },
				"customer_revenue",
				{ customerName: "Nobody" },
			);
			expect(none.rows).toEqual([]);
			expect(none.summary).toContain("no matching data");
		});

		it("compare_designs reports the flat sheet's anomalies and difference", async () => {
			const total = await compareDesignsForTenant(APP_ENV, { orgId: "test_a" }, "total_revenue");
			// Flat excludes the multi-product cell (SO-T1, 64); single cells total 50 + 18 = 68.
			// Normalized includes all lines: 132.
			expect(total.flat).toEqual([{ revenue: 68, lines: 2 }]);
			expect(total.normalized).toEqual([{ revenue: 132, lines: 4 }]);
			expect(total.anomalies.join(" ")).toContain("SO-T1");

			const city = await compareDesignsForTenant(APP_ENV, { orgId: "test_a" }, "revenue_by_city");
			expect(city.anomalies.join(" ")).toContain("Harbor Hardware");
			expect(city.anomalies.join(" ")).toContain("Portland, Seattle");
			// Normalized sees one city for Harbor; flat splits it across Portland and Seattle.
			expect(city.normalized).toEqual([
				{ city: "Portland", revenue: 82 },
				{ city: "Seattle", revenue: 50 },
			]);
		});

		it("list_orders pages newest first with a cursor and filters", async () => {
			const first = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, { limit: 2 });
			expect(first.orders).toEqual([
				{
					order_id: "SO-T3",
					order_date: "2025-03-01",
					customer: "Harbor Hardware",
					paid: true,
					lines: 1,
					total: 18,
				},
				{
					order_id: "SO-T2",
					order_date: "2025-02-04",
					customer: "Cedar Co",
					paid: false,
					lines: 1,
					total: 50,
				},
			]);
			expect(first.has_more).toBe(true);
			expect(first.next_cursor).toBeTruthy();

			const second = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, {
				limit: 2,
				cursor: first.next_cursor!,
			});
			expect(second.orders).toEqual([
				{
					order_id: "SO-T1",
					order_date: "2025-01-08",
					customer: "Harbor Hardware",
					paid: true,
					lines: 2,
					total: 64,
				},
			]);
			expect(second.has_more).toBe(false);
			expect(second.next_cursor).toBeNull();

			const byCustomer = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "harbor",
			});
			expect(byCustomer.orders.map((o) => o.order_id)).toEqual(["SO-T3", "SO-T1"]);

			const byProduct = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, {
				productName: "nitrile",
			});
			expect(byProduct.orders.map((o) => o.order_id)).toEqual(["SO-T2", "SO-T1"]);

			const byDate = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, {
				dateFrom: "2025-02-01",
				dateTo: "2025-02-28",
			});
			expect(byDate.orders.map((o) => o.order_id)).toEqual(["SO-T2"]);

			const otherOrg = await listOrdersForTenant(APP_ENV, { orgId: "test_b" }, {});
			expect(otherOrg.orders.map((o) => o.order_id)).toEqual(["SO-B1"]);
			expect(otherOrg.orders[0]?.total).toBe(999);

			await expect(
				listOrdersForTenant(APP_ENV, { orgId: "test_a" }, { cursor: "not-a-cursor" }),
			).rejects.toThrow(/Invalid cursor/);
		});

		it("get_sales_summary groups by month, product or customer per company", async () => {
			const byMonth = await getSalesSummaryForTenant(APP_ENV, { orgId: "test_a" }, "month");
			expect(byMonth.rows).toEqual([
				{ month: "2025-01", revenue: 64, orders: 1 },
				{ month: "2025-02", revenue: 50, orders: 1 },
				{ month: "2025-03", revenue: 18, orders: 1 },
			]);

			const topProduct = await getSalesSummaryForTenant(APP_ENV, { orgId: "test_a" }, "product", 1);
			expect(topProduct.rows).toEqual([{ product: "Nitrile Gloves", units: 7, revenue: 69 }]);

			const byCustomer = await getSalesSummaryForTenant(APP_ENV, { orgId: "test_a" }, "customer");
			expect(byCustomer.rows).toEqual([
				{ customer: "Harbor Hardware", orders: 2, revenue: 82 },
				{ customer: "Cedar Co", orders: 1, revenue: 50 },
			]);

			const otherOrg = await getSalesSummaryForTenant(APP_ENV, { orgId: "test_b" }, "product");
			expect(otherOrg.rows).toEqual([{ product: "Packing Tape", units: 100, revenue: 999 }]);
		});

		it("create_order saves the order and its lines with today's list prices", async () => {
			const outcome = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Harbor Hardware",
				orderDate: "2025-04-01",
				items: [
					{ productName: "Packing Tape", quantity: 2 },
					{ productName: "Nitrile Gloves", quantity: 1 },
				],
			});
			expect(outcome.ok).toBe(true);
			if (!outcome.ok) throw new Error(outcome.error);
			expect(outcome.order).toMatchObject({
				order_id: "SO-1001",
				order_date: "2025-04-01",
				customer: "Harbor Hardware",
				paid: false,
				total: 19,
				items: [
					{ line_no: 1, product: "Packing Tape", quantity: 2, unit_price: 4.5, line_total: 9 },
					{ line_no: 2, product: "Nitrile Gloves", quantity: 1, unit_price: 10, line_total: 10 },
				],
			});

			// Saved in the database and visible through the list tool, newest first.
			const listed = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, { limit: 1 });
			expect(listed.orders[0]).toMatchObject({
				order_id: "SO-1001",
				customer: "Harbor Hardware",
				paid: false,
				lines: 2,
				total: 19,
			});

			// The other company cannot see it.
			const other = await listOrdersForTenant(APP_ENV, { orgId: "test_b" }, {});
			expect(other.orders.map((o) => o.order_id)).toEqual(["SO-B1"]);
		});

		it("create_order rejects bad input without writing anything", async () => {
			const before = await testDb(async (client) => {
				const r = await client.query(
					"SELECT count(*)::int AS n FROM sales.orders WHERE org_id = 'test_a'",
				);
				return r.rows[0]!.n as number;
			});

			// This customer exists, but for another company: RLS hides it, so the
			// answer is the same "not found" as a name that does not exist at all.
			const otherOrgCustomer = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Other Org Customer",
				items: [{ productName: "Packing Tape", quantity: 1 }],
			});
			expect(otherOrgCustomer).toEqual({
				ok: false,
				error: expect.stringContaining("was not found for your company"),
			});

			const missingCustomer = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Nobody At All",
				items: [{ productName: "Packing Tape", quantity: 1 }],
			});
			expect(missingCustomer).toEqual({
				ok: false,
				error: expect.stringContaining("was not found for your company"),
			});

			const unknownProduct = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Harbor Hardware",
				items: [
					{ productName: "Packing Tape", quantity: 1 },
					{ productName: "B Only Widget", quantity: 1 },
				],
			});
			expect(unknownProduct).toEqual({
				ok: false,
				error: expect.stringContaining('Product "B Only Widget" was not found'),
			});

			const duplicate = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Harbor Hardware",
				items: [
					{ productName: "Packing Tape", quantity: 1 },
					{ productName: "packing tape", quantity: 2 },
				],
			});
			expect(duplicate).toEqual({
				ok: false,
				error: expect.stringContaining("appears more than once"),
			});

			const after = await testDb(async (client) => {
				const r = await client.query(
					"SELECT count(*)::int AS n FROM sales.orders WHERE org_id = 'test_a'",
				);
				return r.rows[0]!.n as number;
			});
			expect(after).toBe(before);
		});

		it("a failed transaction rolls back the whole order", async () => {
			const before = await testDb(async (client) => {
				const r = await client.query(
					"SELECT count(*)::int AS n FROM sales.orders WHERE org_id = 'test_a'",
				);
				return r.rows[0]!.n as number;
			});

			await expect(
				appTenant("test_a", async (client) => {
					const outcome = await createOrder(client, "test_a", {
						customerName: "Cedar Co",
						items: [{ productName: "Packing Tape", quantity: 1 }],
					});
					if (!outcome.ok) throw new Error(outcome.error);
					// Simulate a failure after the order insert, before commit.
					throw new Error("simulated failure after insert");
				}),
			).rejects.toThrow("simulated failure after insert");

			const after = await testDb(async (client) => {
				const r = await client.query(
					"SELECT count(*)::int AS n FROM sales.orders WHERE org_id = 'test_a'",
				);
				return r.rows[0]!.n as number;
			});
			expect(after).toBe(before);
		});

		it("query check: every tool query filters by org_id even when RLS is bypassed", async () => {
			// The owner role has BYPASSRLS, so row-level security hides nothing here.
			// A missing org_id filter would leak Org B's sentinel rows in this test.
			const leaked = await testDb(async (client) => {
				const who = await client.query(
					"SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user",
				);
				expect(who.rows[0]?.rolbypassrls).toBe(true);

				const problems: string[] = [];
				const check = (label: string, value: unknown) => {
					if (OTHER_ORG_MARKERS.test(JSON.stringify(value))) problems.push(label);
				};

				check("list_orders", await listOrders(client, "test_a", { limit: 50 }));
				for (const by of ["month", "product", "customer"] as const) {
					check(`get_sales_summary(${by})`, await getSalesSummary(client, "test_a", by));
				}
				for (const question of QUESTION_NAMES) {
					const params =
						question === "customer_revenue"
							? { customerName: "Other Org Customer" }
							: question === "product_sales"
								? { productName: "B Only Widget" }
								: {};
					check(
						`answer_business_question(${question})`,
						await runBusinessQuestion(client, "test_a", question, params),
					);
				}
				for (const design of ["total_revenue", "revenue_by_city"] as const) {
					check(`compare_designs(${design})`, await compareDesigns(client, "test_a", design));
				}
				const policyResult = await searchPolicyPassages(
					client,
					"test_a",
					"Org B Policy Sentinel returns",
					testEmbedding("Org B Policy Sentinel returns"),
					0,
				);
				check("search_sales_policy", policyResult.passages);
				check(
					"find_products",
					await searchProductDescriptions(
						client,
						"test_a",
						"Secret Org B widget",
						testEmbedding("Secret Org B widget"),
						0,
					),
				);
				// A write tool must not find another company's customer or product either.
				const otherCustomer = await createOrder(client, "test_a", {
					customerName: "Other Org Customer",
					items: [{ productName: "Packing Tape", quantity: 1 }],
				});
				if (otherCustomer.ok) problems.push("create_order found Other Org Customer");
				const otherProduct = await createOrder(client, "test_a", {
					customerName: "Harbor Hardware",
					items: [{ productName: "B Only Widget", quantity: 1 }],
				});
				if (otherProduct.ok) problems.push("create_order found B Only Widget");

				return problems;
			});
			expect(leaked).toEqual([]);
		});

		it("data matrix: acts as Org A through the connector role across every table and tool and finds no Org B rows", async () => {
			const businessTables = [
				"sales.customers",
				"sales.categories",
				"sales.products",
				"sales.orders",
				"sales.order_items",
				"sales.policy_documents",
				"sales.policy_passages",
				"staging.flat_sales",
			];

			// Every table, read as Org A: rows exist and every one belongs to Org A.
			for (const table of businessTables) {
				const rows = await appTenant("test_a", async (client) => {
					const result = await client.query(`SELECT org_id FROM ${table}`);
					return result.rows as Array<{ org_id: string }>;
				});
				expect(rows.length, `${table} should have Org A rows`).toBeGreaterThan(0);
				expect(rows.every((row) => row.org_id === "test_a"), table).toBe(true);
			}

			// Every table with no company set: RLS fails closed and returns nothing.
			await withDb(APP_ENV, async (client) => {
				await client.query("BEGIN");
				try {
					for (const table of businessTables) {
						const result = await client.query(`SELECT org_id FROM ${table}`);
						expect(result.rows.length, `${table} with no tenant set`).toBe(0);
					}
				} finally {
					await client.query("ROLLBACK");
				}
			});

			// Writes aimed at Org B are refused or affect nothing.
			await expect(
				appTenant("test_a", (client) =>
					client.query(
						`INSERT INTO sales.customers (org_id, customer_id, name, email, city)
						 VALUES ('test_b', 99, 'Injected Customer', 'x@example.com', 'Nowhere')`,
					),
				),
			).rejects.toThrow(/row-level security/i);
			const updated = await appTenant("test_a", (client) =>
				client.query("UPDATE sales.orders SET paid_on = '2025-01-01' WHERE org_id = 'test_b'"),
			);
			expect(updated.rowCount ?? 0).toBe(0);
			const deleted = await appTenant("test_a", (client) =>
				client.query("DELETE FROM sales.customers WHERE org_id = 'test_b'"),
			);
			expect(deleted.rowCount ?? 0).toBe(0);

			// Every tool, called as Org A through the same helper the tool handler uses.
			expectNoOtherOrg(await describeSchemaForTenant(APP_ENV, { orgId: "test_a" }));
			const orders = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, {});
			expectNoOtherOrg(orders);
			for (const by of ["month", "product", "customer"] as const) {
				expectNoOtherOrg(await getSalesSummaryForTenant(APP_ENV, { orgId: "test_a" }, by));
			}
			for (const question of QUESTION_NAMES) {
				const params =
					question === "customer_revenue"
						? { customerName: "Other Org Customer" }
						: question === "product_sales"
							? { productName: "B Only Widget" }
							: {};
				expectNoOtherOrg(
					await answerBusinessQuestionForTenant(APP_ENV, { orgId: "test_a" }, question, params),
				);
			}
			for (const design of ["total_revenue", "revenue_by_city"] as const) {
				expectNoOtherOrg(await compareDesignsForTenant(APP_ENV, { orgId: "test_a" }, design));
			}
			expectNoOtherOrg(
				(
					await searchSalesPolicyForTenant(
						RETRIEVAL_ENV,
						{ orgId: "test_a" },
						"Org B Policy Sentinel returns allowed within",
					)
				).passages,
			);
			expectNoOtherOrg(
				await findProductsForTenant(
					RETRIEVAL_ENV,
					{ orgId: "test_a" },
					"Secret Org B widget for sentinel tests",
				),
			);
			const otherCustomer = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Other Org Customer",
				items: [{ productName: "Packing Tape", quantity: 1 }],
			});
			expect(otherCustomer.ok).toBe(false);
			const otherProduct = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Harbor Hardware",
				items: [{ productName: "B Only Widget", quantity: 1 }],
			});
			expect(otherProduct.ok).toBe(false);

			const created = await createOrderForTenant(APP_ENV, { orgId: "test_a" }, {
				customerName: "Harbor Hardware",
				orderDate: "2025-05-01",
				orderId: "SO-9001",
				items: [{ productName: "Packing Tape", quantity: 1 }],
			});
			expect(created.ok).toBe(true);
			if (!created.ok) throw new Error(created.error);
			expect(created.order.customer).toBe("Harbor Hardware");
			expect(created.order.total).toBe(4.5);
			expectNoOtherOrg(created.order);

			const again = await listOrdersForTenant(APP_ENV, { orgId: "test_a" }, { limit: 1 });
			expect(again.orders[0]?.order_id).toBe("SO-9001");
			const other = await listOrdersForTenant(APP_ENV, { orgId: "test_b" }, {});
			expect(other.orders.map((o) => o.order_id)).toEqual(["SO-B1"]);
		});

		it("enforces company-scoped foreign keys (no pointing at another company's row)", async () => {
			// Org B has product 1 only; product 2 exists for Org A only.
			await expect(
				appTenant("test_b", (client) =>
					client.query(
						`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
						 VALUES ('test_b', 'SO-B1', 2, 2, 1, 10.00)`,
					),
				),
			).rejects.toThrow(/foreign key/i);

			// A duplicate customer name inside one company is refused by UNIQUE (org_id, name).
			await expect(
				appTenant("test_a", (client) =>
					client.query(
						`INSERT INTO sales.customers (org_id, customer_id, name, email, city)
						 VALUES ('test_a', 99, 'Harbor Hardware', 'x@example.com', 'Portland')`,
					),
				),
			).rejects.toThrow(/unique/i);
		});
	},
);
