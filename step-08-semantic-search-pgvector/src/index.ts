import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
// @ts-ignore - cloudflare:workers module resolution
import { env as workerEnv } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { createAuth, type WorkerEnv } from "./auth.ts";
import { consentPage, signInPage } from "./pages.ts";
import { QUESTION_NAMES, type CompareQuestion, type Row, type SummaryBy } from "./sales.ts";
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
} from "./tool-db.ts";
import { policyDocumentSizeError } from "./retrieval.ts";
import type { EmbeddingAi } from "./embeddings.ts";
import { forTenant } from "./db.ts";
import {
	forbidden,
	getBearerToken,
	isAdmin,
	resolveTenant,
	tenantKey,
	unauthorized,
	type TenantContext,
} from "./tenant.ts";

const ListCompanyMembersInput = z.object({});

const CompanyMemberSchema = z.object({
	userId: z.string(),
	name: z.string().nullable(),
	email: z.string().nullable(),
	role: z.string(),
	createdAt: z.string(),
});

const ListCompanyMembersOutput = z.object({
	companyId: z.string(),
	members: z.array(CompanyMemberSchema),
	count: z.number().int(),
});

const RowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

const DescribeSchemaOutput = z.object({
	tables: z.array(
		z.object({
			schema: z.string(),
			name: z.string(),
			columns: z.array(
				z.object({
					name: z.string(),
					dataType: z.string(),
					nullable: z.boolean(),
					defaultValue: z.string().nullable(),
				}),
			),
			primaryKey: z.array(z.string()),
			foreignKeys: z.array(
				z.object({
					columns: z.array(z.string()),
					references: z.object({
						schema: z.string(),
						table: z.string(),
						columns: z.array(z.string()),
					}),
				}),
			),
		}),
	),
});

const AnswerBusinessQuestionInput = z.object({
	question: z
		.enum(QUESTION_NAMES)
		.describe(
			"One of ten named business questions. customer_revenue needs customer_name; product_sales needs product_name.",
		),
	customer_name: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.optional()
		.describe("Customer's name, required only when question is customer_revenue."),
	product_name: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.optional()
		.describe("Product's name, required only when question is product_sales."),
});

const AnswerBusinessQuestionOutput = z.object({
	question: z.string(),
	summary: z.string(),
	rows: z.array(RowSchema),
});

const isoDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2025-03-27.")
	.refine(
		(value) =>
			!Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
			new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value,
		"That date does not exist.",
	);

const ListOrdersInput = z.object({
	date_from: isoDate.optional().describe("Include orders on or after this date (YYYY-MM-DD)."),
	date_to: isoDate.optional().describe("Include orders on or before this date (YYYY-MM-DD)."),
	customer_name: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.optional()
		.describe("Only orders whose customer name contains this text (case-insensitive)."),
	product_name: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.optional()
		.describe("Only orders that include a product whose name contains this text (case-insensitive)."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.optional()
		.describe("Page size, 1 to 50 (default 20)."),
	cursor: z
		.string()
		.max(300)
		.optional()
		.describe("next_cursor from the previous page. Omit for the first page."),
});

const OrderRowSchema = z.object({
	order_id: z.string(),
	order_date: z.string(),
	customer: z.string(),
	paid: z.boolean(),
	lines: z.number().int(),
	total: z.number(),
});

const ListOrdersOutput = z.object({
	orders: z.array(OrderRowSchema),
	next_cursor: z.string().nullable(),
	has_more: z.boolean(),
	summary: z.string(),
});

const GetSalesSummaryInput = z.object({
	by: z
		.enum(["month", "product", "customer"])
		.describe("Group totals by month, product, or customer."),
	limit: z
		.number()
		.int()
		.min(1)
		.max(25)
		.optional()
		.describe("For product or customer, how many top rows to return (1 to 25, default 10)."),
});

const GetSalesSummaryOutput = z.object({
	by: z.string(),
	summary: z.string(),
	rows: z.array(RowSchema),
});

const CreateOrderItemInputSchema = z.object({
	product_name: z.string().trim().min(1).max(120).describe("Product name as shown in the catalog."),
	quantity: z.number().int().min(1).max(100000).describe("Whole units, 1 or more."),
});

const CreateOrderInput = z.object({
	customer_name: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.describe("Name of an existing customer of this company."),
	order_date: isoDate.optional().describe("YYYY-MM-DD; defaults to today (UTC)."),
	order_id: z
		.string()
		.trim()
		.regex(/^SO-[0-9]+$/, "Use the form SO-1031.")
		.optional()
		.describe("Optional order id like SO-1031; leave out to let the server pick the next one."),
	items: z
		.array(CreateOrderItemInputSchema)
		.min(1)
		.max(50)
		.describe("One entry per product; do not repeat a product."),
});

const CreatedOrderItemSchema = z.object({
	line_no: z.number().int(),
	product: z.string(),
	quantity: z.number().int(),
	unit_price: z.number(),
	line_total: z.number(),
});

const CreateOrderOutputSchema = z.object({
	order_id: z.string(),
	order_date: z.string(),
	customer: z.string(),
	paid: z.boolean(),
	items: z.array(CreatedOrderItemSchema),
	total: z.number(),
	summary: z.string(),
});

const SearchSalesPolicyInput = z.object({
	question: z
		.string()
		.trim()
		.min(3)
		.max(500)
		.describe(
			"The user's policy question in their own words, for example: Can I offer a 15% discount without asking anyone?",
		),
});

const PolicyPassageSchema = z.object({
	document_id: z.string(),
	title: z.string(),
	line: z.number().int(),
	content: z.string(),
	similarity: z.number(),
});

const SearchSalesPolicyOutput = z.object({
	question: z.string(),
	abstained: z.boolean(),
	threshold: z.number(),
	passages: z.array(PolicyPassageSchema),
	message: z.string(),
});

const FindProductsInput = z.object({
	query: z
		.string()
		.trim()
		.min(2)
		.max(200)
		.describe(
			"Describe what the product is or does in everyday words, for example: something to protect fragile items during shipping.",
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(10)
		.optional()
		.describe("Maximum products to return, 1 to 10 (default 5)."),
});

const ProductMatchSchema = z.object({
	product_id: z.string(),
	name: z.string(),
	description: z.string(),
	similarity: z.number(),
});

const FindProductsOutput = z.object({
	query: z.string(),
	abstained: z.boolean(),
	threshold: z.number(),
	products: z.array(ProductMatchSchema),
	message: z.string(),
});

const AddPolicyDocumentInput = z.object({
	document_id: z
		.string()
		.trim()
		.regex(
			/^[a-z0-9][a-z0-9_-]{0,63}$/,
			"Use lowercase letters, numbers, hyphens or underscores, up to 64 characters.",
		)
		.describe("A short stable id for this policy document, for example returns or discounts."),
	title: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe("Title shown in citations, for example Return policy."),
	rules: z
		.array(z.string().trim().min(1).max(1000))
		.min(1)
		.max(200)
		.describe(
			"One entry per numbered rule. Each rule is stored as one searchable passage with its own line number (up to 40 rules and 12,000 characters per document).",
		),
});

const AddPolicyDocumentOutput = z.object({
	document_id: z.string(),
	title: z.string(),
	passages: z.number().int(),
	lines: z.array(z.object({ line: z.number().int(), content: z.string() })),
	message: z.string(),
});

const WRITE_ANNOTATIONS = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: false,
};

const CompareDesignsInput = z.object({
	question: z
		.enum(["total_revenue", "revenue_by_city"])
		.describe(
			"Question to run against both the flat staging.flat_sales sheet and the normalized sales tables.",
		),
});

const CompareDesignsOutput = z.object({
	question: z.string(),
	flat: z.array(RowSchema),
	normalized: z.array(RowSchema),
	differences: z.array(RowSchema),
	anomalies: z.array(z.string()),
});

type AuthLike = ReturnType<typeof createAuth>;

type ToolExtra = {
	tenant?: TenantContext;
	auth?: AuthLike;
};

const READ_ONLY_ANNOTATIONS = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

function errorResult(message: string) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: message }],
	};
}

function requireTenant(extra: ToolExtra | undefined): TenantContext {
	const tenant = extra?.tenant;
	if (!tenant) {
		throw unauthorized("Missing authenticated tenant context. Connect with a valid access token.");
	}
	return tenant;
}

function requireAuth(extra: ToolExtra | undefined): AuthLike {
	const auth = extra?.auth;
	if (!auth) {
		throw new Error("Missing auth context for this request.");
	}
	return auth;
}

function databaseEnv(tenant: TenantContext): { DATABASE_URL: string } {
	// Tenant router: shared tier uses shared Hyperdrive; dedicated uses its own.
	// Tools call this helper and never know which tier/database is used.
	if (tenant.tier === "dedicated") {
		const enterprise = (workerEnv as any).HYPERDRIVE_ENTERPRISE;
		if (enterprise?.connectionString) {
			return { DATABASE_URL: enterprise.connectionString };
		}
	}
	return { DATABASE_URL: workerEnv.HYPERDRIVE.connectionString };
}

function retrievalEnv(tenant: TenantContext) {
	const bindings = workerEnv as unknown as WorkerEnv;
	return {
		...databaseEnv(tenant),
		// The generated Env type and our test-friendly EmbeddingAi shape describe
		// the same run() binding; the helper re-checks the real output at runtime.
		AI: workerEnv.AI as unknown as EmbeddingAi,
		EMBEDDINGS: bindings.EMBEDDINGS,
		RETRIEVAL_THRESHOLD: bindings.RETRIEVAL_THRESHOLD,
	};
}

// Log only the error type and database code, never messages, SQL values or rows.
function logToolError(tool: string, error: unknown) {
	const name = error instanceof Error ? error.name : typeof error;
	const code =
		error !== null && typeof error === "object" && "code" in error
			? String((error as { code: unknown }).code)
			: undefined;
	console.error(`${tool} failed`, { name, code });
}

function rowsToText(rows: Row[]): string {
	if (rows.length === 0) return "(no rows)";
	return rows
		.map((row) =>
			Object.entries(row)
				.map(([key, value]) => `${key}: ${value === null ? "—" : String(value)}`)
				.join(", "),
		)
		.join("\n");
}

// The factory runs for every request, so each call gets its own McpServer.
// Data lives in Neon, never in module scope.
function createServer(ctx: { authInfo?: { extra?: Record<string, unknown> } }): McpServer {
	const extra = (ctx.authInfo?.extra ?? undefined) as ToolExtra | undefined;
	const server = new McpServer({
		name: "learn-mcp-step-08",
		version: "1.0.0",
	});

	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the members of the signed-in user's active company, including their roles. Admin-only: use this when an admin asks who is in their company or needs to review member roles.",
			inputSchema: ListCompanyMembersInput,
			outputSchema: ListCompanyMembersOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			try {
				const tenant = requireTenant(extra);
				if (!isAdmin(tenant.role)) {
					// Clear 403-style error: the caller is signed in but not allowed.
					return errorResult(
						"Forbidden: only company admins can list company members. Your role does not allow this action.",
					);
				}
				const auth = requireAuth(extra);
				const ctx = await auth.$context;
				const members = await ctx.adapter.findMany<{
					id: string;
					userId: string;
					role: string;
					createdAt: Date | string;
				}>({
					model: "member",
					where: [{ field: "organizationId", value: tenant.orgId }],
				});

				const rows: Array<z.infer<typeof CompanyMemberSchema>> = [];
				for (const member of members) {
					const user = await ctx.adapter.findOne<{ id: string; name?: string | null; email?: string | null }>({
						model: "user",
						where: [{ field: "id", value: member.userId }],
					});
					rows.push({
						userId: member.userId,
						name: user?.name ?? null,
						email: user?.email ?? null,
						role: member.role,
						createdAt:
							member.createdAt instanceof Date
								? member.createdAt.toISOString()
								: String(member.createdAt),
					});
				}

				return {
					content: [
						{
							type: "text",
							text:
								rows.length === 0
									? `No members found for company ${tenant.orgId}.`
									: `Company ${tenant.orgId} has ${rows.length} member${rows.length === 1 ? "" : "s"}:\n${rows
											.map((m) => `- ${m.name ?? m.email ?? m.userId} (${m.role})`)
											.join("\n")}`,
						},
					],
					structuredContent: {
						companyId: tenant.orgId,
						members: rows,
						count: rows.length,
					},
				};
			} catch (error) {
				logToolError("list_company_members", error);
				return errorResult(
					"Could not list company members right now because the auth store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"describe_schema",
		{
			title: "Describe sales schema",
			description:
				"Show the sales database design for the signed-in user's company: every table in the sales and staging schemas, its columns and data types, primary keys and foreign keys. Use this when the user asks how the data is organized, what tables or columns exist, why the design is normalized, or before answering a question about where a fact lives.",
			inputSchema: z.object({}),
			outputSchema: DescribeSchemaOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			try {
				const tenant = requireTenant(extra);
				const tables = await describeSchemaForTenant(databaseEnv(tenant), tenant);
				const lines = tables.map((table) => {
					const pk = table.primaryKey.length > 0 ? ` PK (${table.primaryKey.join(", ")})` : "";
					const fks = table.foreignKeys
						.map(
							(fk) =>
								` FK (${fk.columns.join(", ")}) -> ${fk.references.table}(${fk.references.columns.join(", ")})`,
						)
						.join("");
					return `- ${table.schema}.${table.name}: ${table.columns
						.map((col) => `${col.name} ${col.dataType}${col.nullable ? "" : " NOT NULL"}`)
						.join(", ")}${pk}${fks}`;
				});
				return {
					content: [
						{
							type: "text",
							text: `Sales schema (${tables.length} table${tables.length === 1 ? "" : "s"}):\n${lines.join("\n")}`,
						},
					],
					structuredContent: { tables },
				};
			} catch (error) {
				logToolError("describe_schema", error);
				return errorResult(
					"Could not describe the schema because the sales database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"list_orders",
		{
			title: "List orders",
			description:
				"List the signed-in user's company's orders, newest first, one small page at a time. Filter by date range (date_from, date_to), customer name (customer_name), or a product the order contains (product_name). Returns each order with its date, customer, paid status, line count and total, plus next_cursor and has_more. To get the next page, call again with the same filters and cursor set to the previous next_cursor. Use this instead of asking for all orders at once.",
			inputSchema: ListOrdersInput,
			outputSchema: ListOrdersOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ date_from, date_to, customer_name, product_name, limit, cursor }) => {
			try {
				const tenant = requireTenant(extra);
				const result = await listOrdersForTenant(databaseEnv(tenant), tenant, {
					dateFrom: date_from,
					dateTo: date_to,
					customerName: customer_name,
					productName: product_name,
					limit,
					cursor,
				});
				return {
					content: [
						{
							type: "text",
							text: `${result.summary}\n${rowsToText(result.orders)}${
								result.next_cursor ? `\nnext_cursor: ${result.next_cursor}` : ""
							}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				if (error instanceof Error && error.message.startsWith("Invalid cursor")) {
					return errorResult(error.message);
				}
				logToolError("list_orders", error);
				return errorResult(
					"Could not list orders because the sales database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"get_sales_summary",
		{
			title: "Get sales summary",
			description:
				"Summarise the signed-in user's company's sales totals grouped by month (revenue and order count), product (top products by units and revenue), or customer (top customers by orders and revenue). Results are limited to fit the model's context. Use this for questions like 'how did we do each month', 'top products' or 'top customers'.",
			inputSchema: GetSalesSummaryInput,
			outputSchema: GetSalesSummaryOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ by, limit }) => {
			try {
				const tenant = requireTenant(extra);
				const result = await getSalesSummaryForTenant(
					databaseEnv(tenant),
					tenant,
					by as SummaryBy,
					limit,
				);
				return {
					content: [
						{
							type: "text",
							text: `${result.summary}\n${rowsToText(result.rows)}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				logToolError("get_sales_summary", error);
				return errorResult(
					"Could not summarise sales because the sales database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"create_order",
		{
			title: "Create order",
			description:
				"Create a new unpaid order for the signed-in user's company. Give an existing customer name and one or more items (product name and whole quantity). Prices come from each product's current list_price and are copied onto the order lines; the model never supplies prices. The order and all its lines are saved together in one transaction, so either everything is saved or nothing is. Returns a clear error naming a missing customer or product so you can correct and retry.",
			inputSchema: CreateOrderInput,
			outputSchema: CreateOrderOutputSchema,
			annotations: WRITE_ANNOTATIONS,
		},
		async ({ customer_name, order_date, order_id, items }) => {
			try {
				const tenant = requireTenant(extra);
				const outcome = await createOrderForTenant(databaseEnv(tenant), tenant, {
					customerName: customer_name,
					orderDate: order_date,
					orderId: order_id,
					items: items.map((item) => ({
						productName: item.product_name,
						quantity: item.quantity,
					})),
				});
				if (!outcome.ok) {
					return errorResult(outcome.error);
				}
				const { order } = outcome;
				const lines = order.items
					.map(
						(item) =>
							`- ${item.line_no}. ${item.product} x ${item.quantity} @ ${item.unit_price.toFixed(2)} = ${item.line_total.toFixed(2)}`,
					)
					.join("\n");
				return {
					content: [
						{
							type: "text",
							text: `${order.summary}\n${lines}`,
						},
					],
					structuredContent: order,
				};
			} catch (error) {
				logToolError("create_order", error);
				return errorResult(
					"Could not create the order because the sales database was unavailable or the order id was already taken. Check the details and try again.",
				);
			}
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a business question",
			description:
				"Answer one of ten named sales questions for the signed-in user's company using fixed, reviewed SQL: monthly_revenue, top_products (top 5 by revenue), top_customers (top 5), revenue_by_category, orders_per_month, average_order_value, sales_by_city, customer_revenue (needs customer_name), product_sales (needs product_name), or unpaid_orders. Use this for questions about revenue, sales, orders and customers. It never accepts free-form SQL.",
			inputSchema: AnswerBusinessQuestionInput,
			outputSchema: AnswerBusinessQuestionOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ question, customer_name, product_name }) => {
			try {
				const tenant = requireTenant(extra);
				if (question === "customer_revenue" && !customer_name) {
					return errorResult(
						"customer_revenue needs customer_name. Pass the customer's name, for example 'Harbor Hardware', or choose another question.",
					);
				}
				if (question === "product_sales" && !product_name) {
					return errorResult(
						"product_sales needs product_name. Pass the product's name, for example 'Packing Tape', or choose another question.",
					);
				}
				const result = await answerBusinessQuestionForTenant(databaseEnv(tenant), tenant, question, {
					customerName: customer_name,
					productName: product_name,
				});
				return {
					content: [
						{
							type: "text",
							text: `${result.summary}\n${rowsToText(result.rows)}`,
						},
					],
					structuredContent: {
						question,
						summary: result.summary,
						rows: result.rows,
					},
				};
			} catch (error) {
				logToolError("answer_business_question", error);
				return errorResult(
					"Could not answer that business question because the sales database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare flat and normalized designs",
			description:
				"Run the same question against the old flat spreadsheet (staging.flat_sales) and the normalized 3NF sales tables for the signed-in user's company, and report the differences and the anomalies the flat design causes. Questions: total_revenue or revenue_by_city. Use this when the user asks why the design was normalized or what goes wrong with the spreadsheet.",
			inputSchema: CompareDesignsInput,
			outputSchema: CompareDesignsOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ question }) => {
			try {
				const tenant = requireTenant(extra);
				const result = await compareDesignsForTenant(
					databaseEnv(tenant),
					tenant,
					question as CompareQuestion,
				);
				const anomalyText =
					result.anomalies.length === 0
						? "No anomalies found."
						: result.anomalies.map((a) => `- ${a}`).join("\n");
				return {
					content: [
						{
							type: "text",
							text: `Compare (${question}):\nFlat sheet:\n${rowsToText(result.flat)}\nNormalized tables:\n${rowsToText(result.normalized)}\nDifferences:\n${rowsToText(result.differences)}\nAnomalies:\n${anomalyText}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				logToolError("compare_designs", error);
				return errorResult(
					"Could not compare the designs because the sales database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"search_sales_policy",
		{
			title: "Search sales policies",
			description:
				"Search the signed-in user's company sales policies (discounts, returns, credit terms) by meaning. Returns up to three closest policy rules with document title, line number and similarity score. Use this for questions about company policy rules. Always cite the document title and line number (for example: Return policy, line 1) for every rule you use. If the tool returns abstained: true, tell the user the policies don't cover the question; do not guess from general knowledge. Read-only.",
			inputSchema: SearchSalesPolicyInput,
			outputSchema: SearchSalesPolicyOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ question }) => {
			try {
				const tenant = requireTenant(extra);
				const result = await searchSalesPolicyForTenant(retrievalEnv(tenant), tenant, question);
				const text = result.abstained
					? result.message
					: `${result.message}\n${result.passages
							.map(
								(passage) =>
									`- ${passage.title}, line ${passage.line}: ${passage.content} (similarity ${passage.similarity})`,
							)
							.join("\n")}`;
				return {
					content: [{ type: "text", text }],
					structuredContent: result,
				};
			} catch (error) {
				logToolError("search_sales_policy", error);
				return errorResult(
					"Could not search the sales policies right now because the search service or database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"find_products",
		{
			title: "Find products",
			description:
				"Search the signed-in user's company product catalog by meaning using product descriptions. Use this when the user describes what they need in everyday words rather than giving an exact product name. Returns matching products with product name, description and similarity score. Cite the product name you use. If the tool returns abstained: true, say you could not find a matching product; do not invent one. Read-only.",
			inputSchema: FindProductsInput,
			outputSchema: FindProductsOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ query, limit }) => {
			try {
				const tenant = requireTenant(extra);
				const result = await findProductsForTenant(retrievalEnv(tenant), tenant, query, limit);
				const text = result.abstained
					? result.message
					: `${result.message}\n${result.products
							.map(
								(product) =>
									`- ${product.name}: ${product.description} (similarity ${product.similarity})`,
							)
							.join("\n")}`;
				return {
					content: [{ type: "text", text }],
					structuredContent: result,
				};
			} catch (error) {
				logToolError("find_products", error);
				return errorResult(
					"Could not search products right now because the search service or database was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"add_policy_document",
		{
			title: "Add or replace a policy document",
			description:
				"Admin-only. Add a company policy document or replace its previous version. Each rule in rules becomes one searchable passage with its own line number, and the passages are embedded with @cf/baai/bge-m3 before the old version is replaced in one transaction. Limits: 40 rules per document, 500 characters per rule and 12,000 characters total. Members are refused. Use only when an admin asks to add or update a company policy.",
			inputSchema: AddPolicyDocumentInput,
			outputSchema: AddPolicyDocumentOutput,
			annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true },
		},
		async ({ document_id, title, rules }) => {
			try {
				const tenant = requireTenant(extra);
				if (!isAdmin(tenant.role)) {
					return errorResult(
						"Forbidden: only company admins can add or replace policy documents. Your role does not allow this action.",
					);
				}
				const trimmedRules = rules.map((rule) => rule.trim());
				const sizeError = policyDocumentSizeError(trimmedRules);
				if (sizeError) {
					return errorResult(sizeError);
				}
				const result = await addPolicyDocumentForTenant(retrievalEnv(tenant), tenant, {
					documentId: document_id,
					title: title.trim(),
					rules: trimmedRules,
				});
				return {
					content: [{ type: "text", text: result.message }],
					structuredContent: result,
				};
			} catch (error) {
				logToolError("add_policy_document", error);
				return errorResult(
					"Could not save the policy document because embedding or the database was unavailable. The previous version, if any, was kept. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List companies the signed-in user belongs to. To work in a different company, reconnect and pick that company; this tool does not switch the active company for the current token.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				companies: z.array(z.object({ id: z.string(), name: z.string(), role: z.string() })),
				note: z.string(),
			}),
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			try {
				const tenant = requireTenant(extra);
				const auth = requireAuth(extra);
				const ctx = await auth.$context;
				const members = await ctx.adapter.findMany<{ organizationId: string; role: string }>({
					model: "member",
					where: [{ field: "userId", value: tenant.userId }],
				});
				const companies = [] as Array<{ id: string; name: string; role: string }>;
				for (const m of members) {
					const org = await ctx.adapter.findOne<{ id: string; name?: string | null }>({
						model: "organization",
						where: [{ field: "id", value: m.organizationId }],
					});
					companies.push({ id: m.organizationId, name: org?.name ?? m.organizationId, role: m.role });
				}
				return {
					content: [{ type: "text", text: companies.length ? `You belong to ${companies.length} company(ies). Reconnect to work in a different company.` : "No companies found." }],
					structuredContent: { companies, note: "To work in another company, reconnect and pick that company. The token speaks for one company." },
				};
			} catch (error) {
				logToolError("list_my_companies", error);
				return errorResult("Could not list companies right now. Try again.");
			}
		},
	);

	const CompanySettingsSchema = z.object({
		currency: z.string().min(1).max(10),
		fiscal_year_start_month: z.number().int().min(1).max(12),
		sales_threshold: z.number().min(0),
	});

	server.registerTool(
		"get_company_settings",
		{
			title: "Get company settings",
			description: "Get the active company's settings (currency, fiscal year start month, sales threshold).",
			inputSchema: z.object({}),
			outputSchema: CompanySettingsSchema,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			try {
				const tenant = requireTenant(extra);
				const cacheKey = tenantKey(tenant, "settings");
				const kv = (workerEnv as any).SETTINGS_KV;
				if (kv) {
					const cached = await kv.get(cacheKey, "json");
					if (cached) return { content: [{ type: "text", text: `Settings: ${JSON.stringify(cached)}` }], structuredContent: cached as any };
				}
				const row = await forTenant(databaseEnv(tenant), tenant, async (client) => {
					await client.query(`INSERT INTO sales.company_settings (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`, [tenant.orgId]);
					const r = await client.query(`SELECT currency, fiscal_year_start_month, sales_threshold FROM sales.company_settings WHERE org_id=$1`, [tenant.orgId]);
					return r.rows[0];
				});
				const settings = {
					currency: String(row?.currency ?? "USD"),
					fiscal_year_start_month: Number(row?.fiscal_year_start_month ?? 1),
					sales_threshold: Number(row?.sales_threshold ?? 0),
				};
				if (kv) await kv.put(cacheKey, JSON.stringify(settings));
				return { content: [{ type: "text", text: `Settings: ${JSON.stringify(settings)}` }], structuredContent: settings };
			} catch (error) {
				logToolError("get_company_settings", error);
				return errorResult("Could not load company settings. Try again.");
			}
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			title: "Update company settings",
			description: "Admin-only. Update the active company's settings (currency, fiscal year start month, sales threshold).",
			inputSchema: CompanySettingsSchema,
			outputSchema: CompanySettingsSchema,
			annotations: WRITE_ANNOTATIONS,
		},
		async ({ currency, fiscal_year_start_month, sales_threshold }) => {
			try {
				const tenant = requireTenant(extra);
				if (!isAdmin(tenant.role)) {
					return errorResult("Forbidden: only company admins can update company settings. Your role does not allow this action.");
				}
				const settings = { currency, fiscal_year_start_month, sales_threshold };
				await forTenant(databaseEnv(tenant), tenant, async (client) => {
					await client.query(
						`INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at)
						 VALUES ($1,$2,$3,$4,now())
						 ON CONFLICT (org_id) DO UPDATE SET currency=EXCLUDED.currency, fiscal_year_start_month=EXCLUDED.fiscal_year_start_month, sales_threshold=EXCLUDED.sales_threshold, updated_at=now()`,
						[tenant.orgId, currency, fiscal_year_start_month, sales_threshold],
					);
				});
				const kv = (workerEnv as any).SETTINGS_KV;
				if (kv) await kv.delete(tenantKey(tenant, "settings"));
				return { content: [{ type: "text", text: `Settings updated: ${JSON.stringify(settings)}` }], structuredContent: settings };
			} catch (error) {
				logToolError("update_company_settings", error);
				return errorResult("Could not update company settings. Try again.");
			}
		},
	);

	server.registerTool(
		"invite_member",
		{
			title: "Invite member",
			description: "Admin-only. Invite a person to the active company by email. The server sends no email; the invitee must accept on a signed-in page and their verified email must match the invitation.",
			inputSchema: z.object({ email: z.string().email(), role: z.enum(["member", "admin"]).default("member") }),
			outputSchema: z.object({ invited: z.boolean(), email: z.string(), role: z.string(), companyId: z.string() }),
			annotations: WRITE_ANNOTATIONS,
		},
		async ({ email, role }) => {
			try {
				const tenant = requireTenant(extra);
				if (!isAdmin(tenant.role)) return errorResult("Forbidden: only company admins can invite members. Your role does not allow this action.");
				const auth = requireAuth(extra);
				const ctx = await auth.$context;
				// Write through adapter inside tenant context; do not trust client-supplied org.
				await ctx.adapter.create({
					model: "invitation",
					data: {
						id: crypto.randomUUID(),
						organizationId: tenant.orgId,
						email: email.toLowerCase(),
						role,
						status: "pending",
						expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
						inviterId: tenant.userId,
						createdAt: new Date(),
					},
				});
				return { content: [{ type: "text", text: `Invitation created for ${email} as ${role}. They must accept on the signed-in page with a matching verified email.` }], structuredContent: { invited: true, email, role, companyId: tenant.orgId } };
			} catch (error) {
				logToolError("invite_member", error);
				return errorResult("Could not create invitation. Try again.");
			}
		},
	);

	server.registerTool(
		"remove_member",
		{
			title: "Remove member",
			description: "Admin-only. Remove a member from the active company by email. The removed member loses access on their next request.",
			inputSchema: z.object({ email: z.string().email().describe("Email of the member to remove from this company.") }),
			outputSchema: z.object({ removed: z.boolean(), email: z.string(), companyId: z.string() }),
			annotations: { ...WRITE_ANNOTATIONS, destructiveHint: true },
		},
		async ({ email }) => {
			try {
				const tenant = requireTenant(extra);
				if (!isAdmin(tenant.role)) return errorResult("Forbidden: only company admins can remove members. Your role does not allow this action.");
				const auth = requireAuth(extra);
				const ctx = await auth.$context;
				const user = await ctx.adapter.findOne<{ id: string; email?: string | null }>({
					model: "user",
					where: [{ field: "email", value: email.toLowerCase() }],
				});
				if (!user) return errorResult("No member with that email was found in this company.");
				const member = await ctx.adapter.findOne<{ id: string }>({
					model: "member",
					where: [
						{ field: "organizationId", value: tenant.orgId },
						{ field: "userId", value: user.id },
					],
				});
				if (!member) return errorResult("No member with that email was found in this company.");
				await ctx.adapter.delete({ model: "member", where: [{ field: "id", value: member.id }] });
				return { content: [{ type: "text", text: `Removed ${email} from company ${tenant.orgId}. They will lose access on their next request.` }], structuredContent: { removed: true, email, companyId: tenant.orgId } };
			} catch (error) {
				logToolError("remove_member", error);
				return errorResult("Could not remove member. Try again.");
			}
		},
	);

	return server;
}

// Created once at module level. It holds no request data; the factory builds a
// fresh MCP server for every request.
const mcpHandler = createMcpHandler(createServer, { legacy: "reject" });

function isMcpPath(pathname: string): boolean {
	return pathname === "/mcp" || pathname === "/mcp/";
}

export default {
	async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const auth = createAuth(env, url);

		// Public sign-in / consent pages used by the OAuth flow.
		if (request.method === "GET" && (url.pathname === "/sign-in" || url.pathname === "/sign-in/")) {
			return signInPage();
		}
		if (request.method === "GET" && (url.pathname === "/consent" || url.pathname === "/consent/")) {
			return consentPage();
		}

		// Better Auth endpoints (OAuth, discovery, sign-in, org, etc.).
		if (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/")) {
			return auth.handler(request);
		}
		// Also serve well-known OAuth discovery paths that Better Auth exposes outside /api/auth.
		if (url.pathname.startsWith("/.well-known/")) {
			return auth.handler(request);
		}

		if (!isMcpPath(url.pathname)) {
			return new Response("Not found", { status: 404 });
		}

		// Protect /mcp: require a valid, audience-bound access token, return 401 + discovery
		// metadata when missing/invalid, and pass verified claims to the handler.
		const resource = `${(env.BETTER_AUTH_URL || url.origin).replace(/\/$/, "")}/mcp`;
		const protectedHandler = requireMcpAuth(
			auth,
			async (authedRequest: Request, claims: JWTPayload) => {
				const tenant = await resolveTenant(auth, claims);
				const token = getBearerToken(authedRequest);
				if (!token) {
					throw unauthorized("Missing bearer token.");
				}
				return mcpHandler.fetch(authedRequest, {
					authInfo: {
						token,
						clientId: String(claims.azp ?? claims.client_id ?? "unknown"),
						scopes:
							typeof claims.scope === "string"
								? claims.scope.split(" ").filter(Boolean)
								: [],
						expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
						resource: new URL(resource),
						extra: {
							tenant,
							auth,
						},
					},
				});
			},
			{ resource },
		);

		return protectedHandler(request);
	},
} satisfies ExportedHandler<WorkerEnv>;
