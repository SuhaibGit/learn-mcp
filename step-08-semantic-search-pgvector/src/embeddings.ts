import { TEST_EMBEDDER_MODEL, testEmbeddings } from "./test-embedder.mjs";

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

export type EmbeddingAi = {
	run: (model: string, input: { text: Array<string> }) => Promise<object>;
};

export type EmbeddingEnv = {
	AI?: EmbeddingAi;
	// Set to "test" in unit tests and CI to use the deterministic embedder.
	EMBEDDINGS?: string;
};

export class EmbeddingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EmbeddingError";
	}
}

export function activeEmbeddingModel(env: EmbeddingEnv): string {
	return env.EMBEDDINGS === "test" ? TEST_EMBEDDER_MODEL : EMBEDDING_MODEL;
}

function validateVectors(
	vectors: unknown,
	expectedCount: number,
	model: string,
): Array<Array<number>> {
	if (!Array.isArray(vectors)) {
		throw new EmbeddingError(`Embedding model ${model} returned no vector array.`);
	}
	if (vectors.length !== expectedCount) {
		throw new EmbeddingError(
			`Embedding model ${model} returned ${vectors.length} vector(s) for ${expectedCount} input(s).`,
		);
	}
	const result: Array<Array<number>> = [];
	for (const [index, vector] of vectors.entries()) {
		if (!Array.isArray(vector)) {
			throw new EmbeddingError(
				`Embedding model ${model} returned a non-array at index ${index}.`,
			);
		}
		if (vector.length !== EMBEDDING_DIMENSIONS) {
			throw new EmbeddingError(
				`Embedding model ${model} returned ${vector.length} dimensions at index ${index}; expected ${EMBEDDING_DIMENSIONS}.`,
			);
		}
		const clean: Array<number> = [];
		for (const [position, value] of vector.entries()) {
			if (typeof value !== "number" || !Number.isFinite(value)) {
				throw new EmbeddingError(
					`Embedding model ${model} returned a non-finite value at index ${index}, position ${position}.`,
				);
			}
			clean.push(value);
		}
		result.push(clean);
	}
	return result;
}

function vectorsFromResult(
	result: object,
	expectedCount: number,
	model: string,
): Array<Array<number>> {
	if (!("data" in result)) {
		throw new EmbeddingError(`Embedding model ${model} returned no vector array.`);
	}
	return validateVectors(result.data, expectedCount, model);
}

// One helper for every embedding call. It always checks the model's output
// shape, so a wrong dimension fails loudly instead of being stored or queried.
export async function embedTexts(
	env: EmbeddingEnv,
	texts: Array<string>,
): Promise<Array<Array<number>>> {
	if (texts.length === 0) {
		return [];
	}
	if (texts.some((text) => typeof text !== "string" || text.trim().length === 0)) {
		throw new EmbeddingError("Cannot embed empty text.");
	}
	const model = activeEmbeddingModel(env);
	if (env.EMBEDDINGS === "test") {
		return validateVectors(testEmbeddings(texts), texts.length, model);
	}
	if (!env.AI) {
		throw new EmbeddingError(
			"Workers AI binding is missing. Add the AI binding or set EMBEDDINGS=test for the deterministic test embedder.",
		);
	}

	const all: Array<Array<number>> = [];
	const batchSize = 32;
	for (let start = 0; start < texts.length; start += batchSize) {
		const batch = texts.slice(start, start + batchSize);
		let result: object;
		try {
			result = await env.AI.run(EMBEDDING_MODEL, { text: batch });
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new EmbeddingError(`Workers AI embedding call failed: ${detail}`);
		}
		all.push(...vectorsFromResult(result, batch.length, EMBEDDING_MODEL));
	}
	return all;
}

export async function embedText(env: EmbeddingEnv, text: string): Promise<Array<number>> {
	const [vector] = await embedTexts(env, [text]);
	if (!vector) {
		throw new EmbeddingError("Embedding call returned no vector.");
	}
	return vector;
}
