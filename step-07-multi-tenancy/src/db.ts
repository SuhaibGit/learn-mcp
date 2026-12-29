import pg from "pg";
import {
	describeSchema,
	getSalesSummary,
	listOrders,
	createOrder,
	runBusinessQuestion,
	compareDesigns,
	type QuestionName,
	type CreateOrderInput,
	type ListOrdersInput,
	type SummaryBy,
	type CompareQuestion,
} from "./sales.ts";

// Database environment: holds a connection string used by withDb/forTenant.
export type DatabaseEnv = {
	DATABASE_URL: string;
};

// Opens one Postgres client for the request and always closes it.
export async function withDb<T>(
	env: DatabaseEnv,
	fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
	const client = new pg.Client({ connectionString: env.DATABASE_URL });
	let closed = false;
	client.on("error", (error) => {
		if (!closed) console.error("Postgres client error", error);
	});
	await client.connect();
	try {
		return await fn(client);
	} finally {
		closed = true;
		await client.end().catch((error) => {
			console.error("Postgres client close failed", error);
		});
	}
}

// Runs a tool's queries in one transaction with the company set for that transaction only.
export async function forTenant<T>(
	env: DatabaseEnv,
	ctx: { orgId: string; tier?: string },
	fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
	return withDb(env, async (client) => {
		await client.query("BEGIN");
		try {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
			const result = await fn(client);
			await client.query("COMMIT");
			return result;
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {});
			throw error;
		}
	});
}

// describeSchemaForTenant runs schema description in the context of the tenant.
export function describeSchemaForTenant(
	ctx: { orgId: string; tier: string },
) {
	return forTenant({ DATABASE_URL: "" }, ctx, (client) => describeSchema(client));
}

// listOrdersForTenant runs order listing in the context of the tenant.
export function listOrdersForTenant(
	ctx: { orgId: string; tier: string },
	input: ListOrdersInput,
) {
	return forTenant({ DATABASE_URL: "" }, ctx, (client) => listOrders(client, ctx.orgId, input));
}

// getSalesSummaryForTenant runs sales summary in the context of the tenant.
export function getSalesSummaryForTenant(
	ctx: { orgId: string; tier: string },
	by: SummaryBy,
	limit?: number,
) {
	return forTenant({ DATABASE_URL: "" }, ctx, (client) => getSalesSummary(client, ctx.orgId, by, limit));
}

// createOrderForTenant runs order creation in the context of the tenant.
export function createOrderForTenant(
	ctx: { orgId: string; tier: string },
	input: CreateOrderInput,
) {
	return forTenant({ DATABASE_URL: "" }, ctx, (client) => createOrder(client, ctx.orgId, input));
}

// answerBusinessQuestionForTenant runs business questions in the context of the tenant.
export function answerBusinessQuestionForTenant(
	ctx: { orgId: string; tier: string },
	question: QuestionName,
	params: { customerName?: string; productName?: string },
) {
	return forTenant({ DATABASE_URL: "" }, ctx, (client) =>
		runBusinessQuestion(client, ctx.orgId, question, params),
	);
}

// compareDesignsForTenant runs design comparison in the context of the tenant.
export function compareDesignsForTenant(
	ctx: { orgId: string; tier: string },
	question: CompareQuestion,
) {
	return forTenant({ DATABASE_URL: "" }, ctx, (client) => compareDesigns(client, ctx.orgId, question));
}