// Measures retrieval on the fixed question set in evals/retrieval.json.
//
// Usage:
//   npm run eval:retrieval              # real model (Workers AI bge-m3)
//   npm run eval:retrieval -- --test   # deterministic test embedder, no network
//   npm run eval:retrieval -- --threshold 0.55
//
// The script embeds the sample policy passages and the questions with the same
// embedder the server uses, ranks the three nearest passages, applies the
// threshold, and reports:
//   - found in top three: the expected document and line came back above the threshold
//   - correct abstentions: an off-topic question had nothing above the threshold
// It exits non-zero if either number is below the required minimum.
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
	TEST_EMBEDDER_MODEL,
	testEmbeddings,
} from "../src/test-embedder.mjs";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1024;
const TOP_K = 3;
// Keep these in sync with src/retrieval.ts.
const REAL_MODEL_THRESHOLD = 0.57;
const TEST_EMBEDDER_THRESHOLD = 0.3;
const root = path.resolve(import.meta.dirname, "..");
const out = (message) => process.stdout.write(`${message}\n`);
const err = (message) => process.stderr.write(`${message}\n`);

async function readDevVars() {
	const vars = {};
	let text;
	try {
		text = await readFile(path.join(root, ".dev.vars"), "utf8");
	} catch {
		return vars;
	}
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) {
			continue;
		}
		const eq = line.indexOf("=");
		if (eq === -1) {
			continue;
		}
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		vars[key] = value;
	}
	return vars;
}

function parseArgs(argv) {
	const parsed = {};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--test") {
			parsed.test = true;
		} else if (arg === "--threshold") {
			const value = Number(argv[index + 1]);
			if (!Number.isFinite(value) || value < 0 || value > 1) {
				throw new Error("--threshold needs a number from 0 to 1.");
			}
			parsed.threshold = value;
			index++;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return parsed;
}

function validateVectors(vectors, expectedCount, model) {
	if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
		throw new Error(
			`Embedding model ${model} returned ${Array.isArray(vectors) ? vectors.length : "no"} vector(s) for ${expectedCount} input(s).`,
		);
	}
	for (const [index, vector] of vectors.entries()) {
		if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
			throw new Error(
				`Embedding model ${model} returned ${Array.isArray(vector) ? vector.length : "no"} dimensions at index ${index}; expected ${EMBEDDING_DIMENSIONS}.`,
			);
		}
		for (const value of vector) {
			if (typeof value !== "number" || !Number.isFinite(value)) {
				throw new Error(`Embedding model ${model} returned a non-finite value.`);
			}
		}
	}
	return vectors;
}

function makeWorkersAiEmbedder(accountId, apiToken) {
	if (!accountId || accountId.startsWith("PASTE") || !apiToken || apiToken.startsWith("PASTE")) {
		throw new Error(
			"WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN are required for Workers AI embeddings. Fill them in .dev.vars (git-ignored) or run with --test.",
		);
	}
	const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${EMBEDDING_MODEL}`;
	return async (texts) => {
		const all = [];
		const batchSize = 16;
		for (let start = 0; start < texts.length; start += batchSize) {
			const batch = texts.slice(start, start + batchSize);
			const response = await fetch(url, {
				method: "POST",
				headers: {
					authorization: `Bearer ${apiToken}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ text: batch }),
			});
			const body = await response.json().catch(() => null);
			if (!response.ok || !body?.success) {
				const detail =
					body?.errors?.map((error) => error.message).filter(Boolean).join("; ") ||
					`HTTP ${response.status}`;
				throw new Error(`Workers AI ${EMBEDDING_MODEL} call failed: ${detail}`);
			}
			const data = body?.result?.data;
			all.push(...validateVectors(data, batch.length, EMBEDDING_MODEL));
		}
		return all;
	};
}

function dot(a, b) {
	let sum = 0;
	for (let index = 0; index < a.length; index++) {
		sum += a[index] * b[index];
	}
	return sum;
}

function norm(vector) {
	return Math.sqrt(dot(vector, vector));
}

function cosineSimilarity(a, b) {
	const denom = norm(a) * norm(b);
	return denom === 0 ? 0 : dot(a, b) / denom;
}

function round(value) {
	return Math.round(value * 10_000) / 10_000;
}

function splitPassages(policySet) {
	const passages = [];
	for (const document of policySet.documents) {
		if (!document.id || !document.title || !Array.isArray(document.rules)) {
			throw new Error("Every policy document needs id, title and rules.");
		}
		for (const [index, raw] of document.rules.entries()) {
			const content = String(raw).trim();
			if (!content) {
				throw new Error(`Policy ${document.id} has an empty rule.`);
			}
			passages.push({
				documentId: document.id,
				title: document.title,
				line: index + 1,
				content,
			});
		}
	}
	return passages;
}

function describeTop(top) {
	return top
		.map((passage) => `${passage.documentId}:${passage.line}=${passage.similarity.toFixed(3)}`)
		.join(", ");
}

const args = parseArgs(process.argv.slice(2));
const devVars = await readDevVars();
const get = (key) => process.env[key] || devVars[key] || "";
const embeddingMode =
	args.test || get("EMBEDDINGS") === "test" ? "test" : "workers-ai";
const embed =
	embeddingMode === "test"
		? async (texts) => testEmbeddings(texts)
		: makeWorkersAiEmbedder(get("WORKERS_AI_ACCOUNT_ID"), get("WORKERS_AI_API_TOKEN"));
const model = embeddingMode === "test" ? TEST_EMBEDDER_MODEL : EMBEDDING_MODEL;
const threshold =
	args.threshold ??
	(() => {
		const raw = get("RETRIEVAL_THRESHOLD");
		if (raw) {
			const value = Number(raw);
			if (Number.isFinite(value) && value >= 0 && value <= 1) {
				return value;
			}
		}
		return embeddingMode === "test" ? TEST_EMBEDDER_THRESHOLD : REAL_MODEL_THRESHOLD;
	})();

const evalSet = JSON.parse(
	await readFile(path.join(root, "evals", "retrieval.json"), "utf8"),
);
const policies = JSON.parse(
	await readFile(path.join(root, "data", "policies.json"), "utf8"),
);

if (!Array.isArray(evalSet.companies) || evalSet.companies.length === 0) {
	throw new Error("evals/retrieval.json needs a non-empty companies array.");
}

let found = 0;
let answerable = 0;
let correctAbstentions = 0;
let offTopic = 0;

for (const company of evalSet.companies) {
	const policySet = policies[company.policySet];
	if (!policySet) {
		throw new Error(`Unknown policy set in eval: ${company.policySet}`);
	}
	const passages = splitPassages(policySet);
	const passageVectors = await embed(passages.map((passage) => passage.content));
	const questionVectors = await embed(company.questions.map((item) => item.question));
	validateVectors(passageVectors, passages.length, model);
	validateVectors(questionVectors, company.questions.length, model);

	for (const [index, item] of company.questions.entries()) {
		const queryVector = questionVectors[index];
		const ranked = passages
			.map((passage, passageIndex) => ({
				...passage,
				similarity: round(
					cosineSimilarity(queryVector, passageVectors[passageIndex]),
				),
			}))
			.sort((a, b) => b.similarity - a.similarity)
			.slice(0, TOP_K);
		const aboveThreshold = ranked.filter(
			(passage) => passage.similarity >= threshold,
		);

		if (item.expected === "abstain") {
			offTopic++;
			const passed = aboveThreshold.length === 0;
			if (passed) {
				correctAbstentions++;
			}
			out(
				`${passed ? "PASS" : "FAIL"} ${item.id} (abstain): top ${describeTop(ranked)}`,
			);
			continue;
		}

		answerable++;
		const expected = item.expected;
		const exists = passages.some(
			(passage) =>
				passage.documentId === expected?.document &&
				passage.line === expected?.line,
		);
		if (!exists) {
			throw new Error(
				`${item.id} expects ${expected?.document}:${expected?.line}, which is not in policy set ${company.policySet}.`,
			);
		}
		const rank = ranked.findIndex(
			(passage) =>
				passage.documentId === expected.document &&
				passage.line === expected.line,
		);
		const match = rank === -1 ? undefined : ranked[rank];
		const passed =
			match !== undefined && match.similarity >= threshold;
		if (passed) {
			found++;
		}
		out(
			`${passed ? "PASS" : "FAIL"} ${item.id} (expect ${expected.document}:${expected.line}): ${
				match ? `rank ${rank + 1}, similarity ${match.similarity.toFixed(4)}` : "not in top three"
			}; top ${describeTop(ranked)}`,
		);
	}
}

out("");
out(`Model: ${model} (${embeddingMode === "test" ? "deterministic test embedder" : "real Workers AI model"})`);
out(`Threshold: ${threshold}`);
out(`Found in top three: ${found}/${answerable}`);
out(`Correct abstentions: ${correctAbstentions}/${offTopic}`);

if (found < answerable || correctAbstentions < offTopic) {
	err(
		`Retrieval eval failed: expected all ${answerable} answerable questions found and all ${offTopic} off-topic questions abstained.`,
	);
	process.exit(1);
}
