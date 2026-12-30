import type pg from "pg";
import type { EmbeddingEnv } from "./embeddings.ts";

// Thresholds tuned against evals/retrieval.json in Prompt 7. With bge-m3 the
// highest off-topic score was 0.472 and the lowest correct answer 0.681, so
// 0.57 sits near the middle of that gap. The test embedder's gap is 0.154 to
// 0.401, so 0.3 fits it. RETRIEVAL_THRESHOLD can override either without a
// code change.
export const REAL_MODEL_THRESHOLD = 0.57;
export const TEST_EMBEDDER_THRESHOLD = 0.3;
export const POLICY_TOP_K = 3;
export const PRODUCT_TOP_K = 5;

// Limits for an admin-written policy document. They keep one document small
// enough to embed cheaply and search quickly, and give a clear error when a
// document is too large.
export const MAX_POLICY_RULES = 40;
export const MAX_POLICY_RULE_CHARS = 500;
export const MAX_POLICY_DOCUMENT_CHARS = 12_000;

export function policyDocumentSizeError(rules: Array<string>): string | null {
	if (rules.length === 0) {
		return "A policy document needs at least one rule.";
	}
	if (rules.length > MAX_POLICY_RULES) {
		return `Document is too large: it has ${rules.length} rules; the maximum is ${MAX_POLICY_RULES}. Split it into smaller documents.`;
	}
	let total = 0;
	for (const [index, raw] of rules.entries()) {
		const rule = raw.trim();
		if (rule.length === 0) {
			return `Rule ${index + 1} is empty. Every rule needs some text.`;
		}
		if (rule.length > MAX_POLICY_RULE_CHARS) {
			return `Document is too large: rule ${index + 1} has ${rule.length} characters; each rule can have at most ${MAX_POLICY_RULE_CHARS}.`;
		}
		total += rule.length;
	}
	if (total > MAX_POLICY_DOCUMENT_CHARS) {
		return `Document is too large: it has ${total} characters; the maximum is ${MAX_POLICY_DOCUMENT_CHARS}. Split it into smaller documents.`;
	}
	return null;
}

export type RetrievalEnv = EmbeddingEnv & {
	RETRIEVAL_THRESHOLD?: string;
};

export function retrievalThreshold(env: RetrievalEnv): number {
	const raw = env.RETRIEVAL_THRESHOLD?.trim();
	if (raw) {
		const value = Number(raw);
		if (Number.isFinite(value) && value >= 0 && value <= 1) {
			return value;
		}
	}
	return env.EMBEDDINGS === "test" ? TEST_EMBEDDER_THRESHOLD : REAL_MODEL_THRESHOLD;
}

export type PolicyPassageMatch = {
	document_id: string;
	title: string;
	line: number;
	content: string;
	similarity: number;
};

export type PolicySearchResult = {
	question: string;
	abstained: boolean;
	threshold: number;
	passages: Array<PolicyPassageMatch>;
	message: string;
};

export type ProductMatch = {
	product_id: string;
	name: string;
	description: string;
	similarity: number;
};

export type ProductSearchResult = {
	query: string;
	abstained: boolean;
	threshold: number;
	products: Array<ProductMatch>;
	message: string;
};

export type PolicyDocumentInput = {
	documentId: string;
	title: string;
	rules: Array<string>;
};

export type PolicyDocumentResult = {
	document_id: string;
	title: string;
	passages: number;
	lines: Array<{ line: number; content: string }>;
	message: string;
};

function vectorLiteral(vector: Array<number>): string {
	return `[${vector.join(",")}]`;
}

function roundSimilarity(value: unknown): number {
	return Math.round(Number(value) * 10_000) / 10_000;
}

// The caller supplies the verified orgId and the already-embedded question.
// This runs inside forTenant(), so RLS is set to the same company as the
// explicit org_id filter, and the company never comes from tool input.
export async function searchPolicyPassages(
	client: pg.Client,
	orgId: string,
	question: string,
	queryVector: Array<number>,
	threshold: number,
	limit: number = POLICY_TOP_K,
): Promise<PolicySearchResult> {
	const vector = vectorLiteral(queryVector);
	const result = await client.query<{
		document_id: string;
		title: string;
		line: number;
		content: string;
		similarity: number;
	}>(
		`SELECT p.document_id,
		        d.title,
		        p.line,
		        p.content,
		        1 - (p.embedding <=> $2::vector) AS similarity
		   FROM sales.policy_passages p
		   JOIN sales.policy_documents d
		     ON d.org_id = p.org_id AND d.document_id = p.document_id
		  WHERE p.org_id = $1
		  ORDER BY p.embedding <=> $2::vector
		  LIMIT $3`,
		[orgId, vector, limit],
	);

	const nearest = result.rows.map((row) => ({
		document_id: row.document_id,
		title: row.title,
		line: Number(row.line),
		content: row.content,
		similarity: roundSimilarity(row.similarity),
	}));
	const passages = nearest.filter((passage) => passage.similarity >= threshold);
	const abstained = passages.length === 0;

	return {
		question,
		abstained,
		threshold,
		passages,
		message: abstained
			? "The company's policy documents do not cover this question. Tell the user the policies don't cover it and suggest asking a person; do not guess."
			: "Answer only from these policy passages. Cite each one by document title and line number, for example: Discount policy, line 2. If they do not answer the question, say the policies don't cover it.",
	};
}

export async function searchProductDescriptions(
	client: pg.Client,
	orgId: string,
	query: string,
	queryVector: Array<number>,
	threshold: number,
	limit: number = PRODUCT_TOP_K,
): Promise<ProductSearchResult> {
	const result = await client.query<{
		product_id: string;
		name: string;
		description: string;
		similarity: number;
	}>(
		`SELECT product_id,
		        name,
		        description,
		        1 - (description_embedding <=> $2::vector) AS similarity
		   FROM sales.products
		  WHERE org_id = $1
		    AND description IS NOT NULL
		    AND description_embedding IS NOT NULL
		  ORDER BY description_embedding <=> $2::vector
		  LIMIT $3`,
		[orgId, vectorLiteral(queryVector), limit],
	);

	const nearest = result.rows.map((row) => ({
		product_id: row.product_id,
		name: row.name,
		description: row.description,
		similarity: roundSimilarity(row.similarity),
	}));
	const products = nearest.filter((product) => product.similarity >= threshold);
	const abstained = products.length === 0;

	return {
		query,
		abstained,
		threshold,
		products,
		message: abstained
			? "No products match that description for this company. Tell the user you could not find a matching product; do not invent one."
			: "Use these product descriptions and cite the product name when you answer.",
	};
}

// Replaces one policy document for the signed-in company. The caller must
// already be inside forTenant() (so RLS is set and a failure rolls back the
// delete and every insert together).
export async function replacePolicyDocument(
	client: pg.Client,
	orgId: string,
	input: PolicyDocumentInput,
	vectors: Array<Array<number>>,
): Promise<PolicyDocumentResult> {
	const rules = input.rules.map((rule) => rule.trim());
	await client.query(
		`INSERT INTO sales.policy_documents (org_id, document_id, title, updated_at)
		 VALUES ($1, $2, $3, now())
		 ON CONFLICT (org_id, document_id)
		 DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
		[orgId, input.documentId, input.title],
	);
	await client.query(
		`DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2`,
		[orgId, input.documentId],
	);
	const lines: Array<{ line: number; content: string }> = [];
	for (const [index, content] of rules.entries()) {
		const line = index + 1;
		const vector = vectors[index];
		if (!vector) {
			throw new Error(`Missing embedding for rule ${line}.`);
		}
		await client.query(
			`INSERT INTO sales.policy_passages
			   (org_id, document_id, line, content, embedding)
			 VALUES ($1, $2, $3, $4, $5::vector)`,
			[orgId, input.documentId, line, content, vectorLiteral(vector)],
		);
		lines.push({ line, content });
	}
	return {
		document_id: input.documentId,
		title: input.title,
		passages: lines.length,
		lines,
		message: `Saved "${input.title}" with ${lines.length} passage${lines.length === 1 ? "" : "s"}. Search can now cite it by document title and line number.`,
	};
}
