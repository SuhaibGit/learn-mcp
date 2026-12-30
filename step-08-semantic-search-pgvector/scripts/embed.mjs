// Loads the two sample policy sets and embeds policy passages and product
// descriptions for two companies. Run on your computer, never in the Worker.
//
// Usage:
//   npm run embed
//   npm run embed -- --org-standard <org_id> --org-conservative <org_id>
//
// Reads DATABASE_URL, WORKERS_AI_ACCOUNT_ID, WORKERS_AI_API_TOKEN and the two
// company IDs from environment variables or the git-ignored .dev.vars file.
// Set EMBEDDINGS=test (or pass --test) to use the deterministic test embedder
// with no network call and no API token.
import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import {
	TEST_EMBEDDER_MODEL,
	testEmbeddings,
} from "../src/test-embedder.mjs";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1024;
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
	const out = {};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--test") {
			out.test = true;
		} else if (arg === "--org-standard" || arg === "--org-conservative") {
			const value = argv[index + 1];
			if (!value) {
				throw new Error(`${arg} needs a company id.`);
			}
			out[arg === "--org-standard" ? "orgStandard" : "orgConservative"] = value;
			index++;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return out;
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
			"WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN are required for Workers AI embeddings. Fill them in .dev.vars (git-ignored) or set EMBEDDINGS=test.",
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

function splitPolicyDocuments(policySet) {
	const documents = [];
	for (const document of policySet.documents) {
		if (!document.id || !document.title || !Array.isArray(document.rules)) {
			throw new Error("Every policy document needs id, title and rules.");
		}
		const passages = document.rules.map((content, index) => {
			if (typeof content !== "string" || content.trim().length === 0) {
				throw new Error(`Policy ${document.id} has an empty rule.`);
			}
			return { documentId: document.id, line: index + 1, content: content.trim() };
		});
		if (passages.length === 0) {
			throw new Error(`Policy ${document.id} has no rules.`);
		}
		documents.push({ id: document.id, title: document.title, passages });
	}
	return documents;
}

function vectorLiteral(vector) {
	return `[${vector.join(",")}]`;
}

const args = parseArgs(process.argv.slice(2));
const devVars = await readDevVars();
const get = (key) => process.env[key] || devVars[key] || "";
const connectionString = get("DATABASE_URL");
const orgStandard = args.orgStandard || get("POLICY_ORG_STANDARD");
const orgConservative = args.orgConservative || get("POLICY_ORG_CONSERVATIVE");
const embeddingMode = args.test ? "test" : get("EMBEDDINGS") || "workers-ai";

if (!connectionString) {
	err("DATABASE_URL is not set. Add it to .dev.vars or the environment.");
	process.exit(1);
}
if (!orgStandard || !orgConservative) {
	err(
		"Set POLICY_ORG_STANDARD and POLICY_ORG_CONSERVATIVE in .dev.vars, or pass --org-standard <id> --org-conservative <id>.",
	);
	process.exit(1);
}
if (orgStandard === orgConservative) {
	err("Choose two different companies for the two policy sets.");
	process.exit(1);
}

const embed =
	embeddingMode === "test"
		? async (texts) => testEmbeddings(texts)
		: makeWorkersAiEmbedder(get("WORKERS_AI_ACCOUNT_ID"), get("WORKERS_AI_API_TOKEN"));
const model =
	embeddingMode === "test" ? TEST_EMBEDDER_MODEL : EMBEDDING_MODEL;

const policies = JSON.parse(
	await readFile(path.join(root, "data", "policies.json"), "utf8"),
);
const companies = [
	{ key: "standard", orgId: orgStandard, policySet: policies.standard },
	{ key: "conservative", orgId: orgConservative, policySet: policies.conservative },
];

for (const company of companies) {
	if (!company.policySet) {
		throw new Error(`Missing policy set: ${company.key}`);
	}
}

const client = new pg.Client({ connectionString });
client.on("error", (error) => err(`Postgres client error: ${error.message}`));
await client.connect();

try {
	for (const company of companies) {
		const documents = splitPolicyDocuments(company.policySet);
		const passages = documents.flatMap((document) =>
			document.passages.map((passage) => ({ ...passage, title: document.title })),
		);

		await client.query("BEGIN");
		try {
			await client.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);

			const products = (
				await client.query(
					`SELECT product_id, description
					   FROM sales.products
					  WHERE org_id = $1 AND description IS NOT NULL
					  ORDER BY product_id`,
					[company.orgId],
				)
			).rows;

			const passageVectors = await embed(passages.map((passage) => passage.content));
			const productVectors = await embed(products.map((product) => product.description));
			validateVectors(passageVectors, passages.length, model);
			validateVectors(productVectors, products.length, model);

			for (const document of documents) {
				await client.query(
					`INSERT INTO sales.policy_documents (org_id, document_id, title, updated_at)
					 VALUES ($1, $2, $3, now())
					 ON CONFLICT (org_id, document_id)
					 DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
					[company.orgId, document.id, document.title],
				);
				await client.query(
					`DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2`,
					[company.orgId, document.id],
				);
				for (const passage of document.passages) {
					const vector = passageVectors[
						passages.findIndex(
							(item) =>
								item.documentId === passage.documentId && item.line === passage.line,
						)
					];
					await client.query(
						`INSERT INTO sales.policy_passages
						   (org_id, document_id, line, content, embedding)
						 VALUES ($1, $2, $3, $4, $5::vector)`,
						[
							company.orgId,
							document.id,
							passage.line,
							passage.content,
							vectorLiteral(vector),
						],
					);
				}
			}

			for (const [index, product] of products.entries()) {
				await client.query(
					`UPDATE sales.products
					    SET description_embedding = $3::vector
					  WHERE org_id = $1 AND product_id = $2`,
					[company.orgId, product.product_id, vectorLiteral(productVectors[index])],
				);
			}

			await client.query("COMMIT");
			out(
				`${company.key} (${company.orgId}): ${passages.length} policy passage(s) across ${documents.length} document(s), ${products.length} product description(s), model ${model}`,
			);
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {});
			throw error;
		}
	}
} finally {
	await client.end().catch(() => {});
}
