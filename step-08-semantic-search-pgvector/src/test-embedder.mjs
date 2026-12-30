// Deterministic stand-in for bge-m3, used by unit tests and CI.
// It is not a model: it hashes normalized words into 1,024 buckets so texts
// that share words get a higher cosine similarity, with no network needed.

export const TEST_EMBEDDER_MODEL = "test-lexicon-v1";
export const TEST_EMBEDDING_DIMENSIONS = 1024;

const STOP_WORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"been",
	"before",
	"by",
	"can",
	"do",
	"does",
	"for",
	"from",
	"had",
	"has",
	"have",
	"how",
	"if",
	"in",
	"is",
	"it",
	"its",
	"may",
	"must",
	"no",
	"not",
	"of",
	"on",
	"or",
	"our",
	"per",
	"shall",
	"should",
	"than",
	"that",
	"the",
	"their",
	"then",
	"there",
	"these",
	"this",
	"those",
	"to",
	"was",
	"we",
	"were",
	"what",
	"when",
	"where",
	"which",
	"who",
	"will",
	"with",
	"within",
	"you",
	"your",
]);

// A few obvious policy synonyms, so the test embedder can match questions
// that use a different everyday word from the rule.
const SYNONYMS = new Map([
	["refund", "return"],
	["refunds", "return"],
	["returned", "return"],
	["returns", "return"],
	["reimburse", "return"],
	["reimbursed", "return"],
	["reimbursement", "return"],
	["rebate", "discount"],
	["rebates", "discount"],
	["markdown", "discount"],
	["markdowns", "discount"],
	["invoice", "credit"],
	["invoices", "credit"],
	["payment", "credit"],
	["payments", "credit"],
	["damaged", "damage"],
	["defective", "damage"],
	["broken", "damage"],
	["faulty", "damage"],
	["days", "day"],
	["business", "day"],
	["customers", "customer"],
	["orders", "order"],
	["items", "item"],
	["products", "product"],
	["rules", "rule"],
	["sales", "sale"],
	["managers", "manager"],
	["approvals", "approval"],
	["approved", "approval"],
]);

function normalize(token) {
	if (SYNONYMS.has(token)) {
		return SYNONYMS.get(token);
	}
	if (token.length > 4 && token.endsWith("ies")) {
		return `${token.slice(0, -3)}y`;
	}
	if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
		return token.slice(0, -1);
	}
	return token;
}

function hash32(text) {
	let hash = 2_166_136_261;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16_777_619);
	}
	return hash >>> 0;
}

function tokensOf(text) {
	const words = (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
		.map(normalize)
		.filter((word) => !STOP_WORDS.has(word));
	if (words.length === 0) {
		const fallback = text.trim().toLowerCase() || "empty";
		return [fallback];
	}
	return words;
}

export function testEmbedding(text) {
	const vector = new Array(TEST_EMBEDDING_DIMENSIONS).fill(0);
	for (const token of tokensOf(text)) {
		const hash = hash32(token);
		const index = hash % TEST_EMBEDDING_DIMENSIONS;
		const sign = (hash >>> 16) & 1 ? -1 : 1;
		vector[index] += sign;
	}
	let norm = 0;
	for (const value of vector) {
		norm += value * value;
	}
	norm = Math.sqrt(norm);
	if (norm === 0) {
		// Should not happen because tokensOf always returns a token, but keep
		// every vector a unit vector even if the hash cancels out.
		vector[0] = 1;
		return vector;
	}
	for (let index = 0; index < vector.length; index++) {
		vector[index] /= norm;
	}
	return vector;
}

export function testEmbeddings(texts) {
	return texts.map((text) => testEmbedding(text));
}
