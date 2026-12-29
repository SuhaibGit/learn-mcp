import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { env as workerEnv } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { createAuth, type WorkerEnv } from "./auth.ts";
import { withDb } from "./db.ts";
import { consentPage, signInPage } from "./pages.ts";
import {
	compareDesigns,
	describeSchema,
	QUESTION_NAMES,
	runBusinessQuestion,
	type CompareQuestion,
	type Row,
} from "./sales.ts";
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

const RowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));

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
	// DATABASE_URL is a Worker secret, so it is not in the generated binding type.
	return { DATABASE_URL: (workerEnv as unknown as WorkerEnv).DATABASE_URL };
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
		name: "learn-mcp-step-05",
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
				console.error("list_company_members failed", error);
				return errorResult(
					error instanceof Error
						? error.message
						: "Could not list company members right now because the auth store was unavailable. Try again.",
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
				requireTenant(extra);
				const tables = await withDb(databaseEnv(), (client) => describeSchema(client));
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
				console.error("describe_schema failed", error);
				return errorResult(
					error instanceof Error
						? error.message
						: "Could not describe the schema because the sales database was unavailable. Try again.",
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
				const result = await withDb(databaseEnv(), (client) =>
					runBusinessQuestion(client, tenant.orgId, question, {
						customerName: customer_name,
						productName: product_name,
					}),
				);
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
				console.error("answer_business_question failed", error);
				return errorResult(
					error instanceof Error
						? error.message
						: "Could not answer that business question because the sales database was unavailable. Try again.",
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
				const result = await withDb(databaseEnv(), (client) =>
					compareDesigns(client, tenant.orgId, question as CompareQuestion),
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
				console.error("compare_designs failed", error);
				return errorResult(
					error instanceof Error
						? error.message
						: "Could not compare the designs because the sales database was unavailable. Try again.",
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
