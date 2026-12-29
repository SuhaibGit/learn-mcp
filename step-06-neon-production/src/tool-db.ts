import { forTenant, type DatabaseEnv, type TenantLike } from "./db.ts";
import {
	compareDesigns,
	createOrder,
	describeSchema,
	getSalesSummary,
	listOrders,
	runBusinessQuestion,
	type CompareQuestion,
	type CreateOrderInput,
	type ListOrdersInput,
	type QuestionName,
	type SummaryBy,
} from "./sales.ts";

// Every database-backed tool runs through one of these helpers, so every
// query is inside forTenant() with the verified company set per transaction.
// Tests call the same helpers to exercise the exact code path tools use.

export function describeSchemaForTenant(env: DatabaseEnv, tenant: TenantLike) {
	return forTenant(env, tenant, (client) => describeSchema(client));
}

export function listOrdersForTenant(
	env: DatabaseEnv,
	tenant: TenantLike,
	input: ListOrdersInput,
) {
	return forTenant(env, tenant, (client) => listOrders(client, tenant.orgId, input));
}

export function getSalesSummaryForTenant(
	env: DatabaseEnv,
	tenant: TenantLike,
	by: SummaryBy,
	limit?: number,
) {
	return forTenant(env, tenant, (client) => getSalesSummary(client, tenant.orgId, by, limit));
}

export function createOrderForTenant(
	env: DatabaseEnv,
	tenant: TenantLike,
	input: CreateOrderInput,
) {
	return forTenant(env, tenant, (client) => createOrder(client, tenant.orgId, input));
}

export function answerBusinessQuestionForTenant(
	env: DatabaseEnv,
	tenant: TenantLike,
	question: QuestionName,
	params: { customerName?: string; productName?: string },
) {
	return forTenant(env, tenant, (client) =>
		runBusinessQuestion(client, tenant.orgId, question, params),
	);
}

export function compareDesignsForTenant(
	env: DatabaseEnv,
	tenant: TenantLike,
	question: CompareQuestion,
) {
	return forTenant(env, tenant, (client) => compareDesigns(client, tenant.orgId, question));
}
