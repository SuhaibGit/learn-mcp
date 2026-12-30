import { forTenant } from "./db.ts";
import type { DatabaseEnv } from "./db.ts";
import { embedText, embedTexts } from "./embeddings.ts";
import {
	policyDocumentSizeError,
	retrievalThreshold,
	replacePolicyDocument,
	searchPolicyPassages,
	searchProductDescriptions,
} from "./retrieval.ts";
import type {
	PolicyDocumentInput,
	PolicyDocumentResult,
	ProductSearchResult,
	PolicySearchResult,
	RetrievalEnv,
} from "./retrieval.ts";
import {
	compareDesigns,
	createOrder,
	describeSchema,
	getSalesSummary,
	listOrders,
	runBusinessQuestion,
} from "./sales.ts";
import type {
	CompareQuestion,
	CreateOrderInput,
	ListOrdersInput,
	QuestionName,
	SummaryBy,
} from "./sales.ts";

// Every database-backed tool runs through one of these helpers, so every
// query is inside forTenant() with the verified company set per transaction.
// Tests call the same helpers to exercise the exact code path tools use.

export function describeSchemaForTenant(env: DatabaseEnv, tenant: { orgId: string; tier?: string }) {
	return forTenant(env, tenant, (client) => describeSchema(client));
}

export function listOrdersForTenant(
	env: DatabaseEnv,
	tenant: { orgId: string; tier?: string },
	input: ListOrdersInput,
) {
	return forTenant(env, tenant, (client) => listOrders(client, tenant.orgId, input));
}

export function getSalesSummaryForTenant(
	env: DatabaseEnv,
	tenant: { orgId: string; tier?: string },
	by: SummaryBy,
	limit?: number,
) {
	return forTenant(env, tenant, (client) => getSalesSummary(client, tenant.orgId, by, limit));
}

export function createOrderForTenant(
	env: DatabaseEnv,
	tenant: { orgId: string; tier?: string },
	input: CreateOrderInput,
) {
	return forTenant(env, tenant, (client) => createOrder(client, tenant.orgId, input));
}

export function answerBusinessQuestionForTenant(
	env: DatabaseEnv,
	tenant: { orgId: string; tier?: string },
	question: QuestionName,
	params: { customerName?: string; productName?: string },
) {
	return forTenant(env, tenant, (client) =>
		runBusinessQuestion(client, tenant.orgId, question, params),
	);
}

export function compareDesignsForTenant(
	env: DatabaseEnv,
	tenant: { orgId: string; tier?: string },
	question: CompareQuestion,
) {
	return forTenant(env, tenant, (client) => compareDesigns(client, tenant.orgId, question));
}

// The question is embedded before the transaction opens, then the nearest
// passages are read inside forTenant() so RLS is set for the same company.
export async function searchSalesPolicyForTenant(
	env: DatabaseEnv & RetrievalEnv,
	tenant: { orgId: string; tier?: string },
	question: string,
): Promise<PolicySearchResult> {
	const queryVector = await embedText(env, question);
	const threshold = retrievalThreshold(env);
	return forTenant(env, tenant, (client) =>
		searchPolicyPassages(client, tenant.orgId, question, queryVector, threshold),
	);
}

export async function findProductsForTenant(
	env: DatabaseEnv & RetrievalEnv,
	tenant: { orgId: string; tier?: string },
	query: string,
	limit?: number,
): Promise<ProductSearchResult> {
	const queryVector = await embedText(env, query);
	const threshold = retrievalThreshold(env);
	return forTenant(env, tenant, (client) =>
		searchProductDescriptions(client, tenant.orgId, query, queryVector, threshold, limit),
	);
}

// Embed every rule before opening the transaction: if embedding fails, no
// write happens and the previous document version stays live. The replace
// itself runs in one transaction, so a failed insert rolls back the delete.
export async function addPolicyDocumentForTenant(
	env: DatabaseEnv & RetrievalEnv,
	tenant: { orgId: string; tier?: string },
	input: PolicyDocumentInput,
): Promise<PolicyDocumentResult> {
	const rules = input.rules.map((rule) => rule.trim());
	const sizeError = policyDocumentSizeError(rules);
	if (sizeError) {
		throw new Error(sizeError);
	}
	const vectors = await embedTexts(env, rules);
	return forTenant(env, tenant, (client) =>
		replacePolicyDocument(client, tenant.orgId, { ...input, rules }, vectors),
	);
}
