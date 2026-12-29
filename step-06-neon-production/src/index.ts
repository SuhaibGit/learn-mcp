import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { env as workerEnv } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { createAuth, type WorkerEnv } from "./auth.ts";
import { consentPage, signInPage } from "./pages.ts";
import { QUESTION_NAMES, type CompareQuestion, type Row, type SummaryBy } from "./sales.ts";
import {
	answerBusinessQuestionForTenant,
	compareDesignsForTenant,
	createOrderForTenant,
	describeSchemaForTenant,
	getSalesSummaryForTenant,
	listOrdersForTenant,
} from "./tool-db.ts";
import {
	forbidden,
	getBearerToken,
	isAdmin,
	resolveTenant,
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

function databaseEnv(): { DATABASE_URL: string } {
	// Every connection goes through Hyperdrive, which pools connections to Neon.
	// In production the binding supplies the pooled connection string; locally
	// it uses the dev branch connection string from cloudflare.config.ts.
	return { DATABASE_URL: workerEnv.HYPERDRIVE.connectionString };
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
		name: "learn-mcp-step-06",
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
				const tables = await describeSchemaForTenant(databaseEnv(), tenant);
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
				const result = await listOrdersForTenant(databaseEnv(), tenant, {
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
					databaseEnv(),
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
				const outcome = await createOrderForTenant(databaseEnv(), tenant, {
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
				const result = await answerBusinessQuestionForTenant(databaseEnv(), tenant, question, {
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
					databaseEnv(),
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
