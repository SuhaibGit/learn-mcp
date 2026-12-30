import { describe, expect, it } from "vite-plus/test";
import {
	EMBEDDING_DIMENSIONS,
	EMBEDDING_MODEL,
	EmbeddingError,
	embedText,
	embedTexts,
} from "../src/embeddings.ts";
import type { EmbeddingEnv } from "../src/embeddings.ts";
import {
	REAL_MODEL_THRESHOLD,
	TEST_EMBEDDER_THRESHOLD,
	retrievalThreshold,
} from "../src/retrieval.ts";
import {
	TEST_EMBEDDER_MODEL,
	TEST_EMBEDDING_DIMENSIONS,
	testEmbedding,
} from "../src/test-embedder.mjs";

function cosine(a: Array<number>, b: Array<number>): number {
	let dot = 0;
	for (let index = 0; index < a.length; index++) {
		dot += a[index] * b[index];
	}
	return dot;
}

describe("embed helper", () => {
	it("uses the deterministic test embedder when EMBEDDINGS=test and returns 1,024 numbers", async () => {
		const env: EmbeddingEnv = { EMBEDDINGS: "test" };
		const vectors = await embedTexts(env, ["Returns are accepted within 30 days."]);
		expect(vectors).toHaveLength(1);
		expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
		expect(vectors[0]).toEqual(testEmbedding("Returns are accepted within 30 days."));
		expect(TEST_EMBEDDING_DIMENSIONS).toBe(1024);
		expect(TEST_EMBEDDER_MODEL).toBe("test-lexicon-v1");
	});

	it("is deterministic and gives higher similarity to shared policy words", async () => {
		const env: EmbeddingEnv = { EMBEDDINGS: "test" };
		const sentence = "Customers may return damaged goods within 90 days.";
		const [a, b, c] = await embedTexts(env, [
			sentence,
			"Returns for damaged or defective goods are allowed within 90 days.",
			"What is the capital city of France?",
		]);
		expect(a).toEqual(testEmbedding(sentence));
		const [again] = await embedTexts(env, [sentence]);
		expect(a).toEqual(again);
		expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
		expect(cosine(a, b)).toBeGreaterThan(0.4);
	});

	it("calls @cf/baai/bge-m3 through the AI binding and returns its vectors", async () => {
		const calls: Array<{ model: string; texts: Array<string> }> = [];
		const fakeVector = Array.from({ length: 1024 }, (_, index) => index / 1024);
		const ai = {
			run: async (model: string, input: { text: Array<string> }) => {
				calls.push({ model, texts: input.text });
				return { data: input.text.map(() => fakeVector) };
			},
		};
		const vectors = await embedTexts({ AI: ai }, ["first rule", "second rule"]);
		expect(calls).toEqual([
			{ model: EMBEDDING_MODEL, texts: ["first rule", "second rule"] },
		]);
		expect(vectors).toHaveLength(2);
		expect(vectors[0]).toEqual(fakeVector);
	});

	it("fails loudly when the model returns the wrong number of dimensions", async () => {
		const ai = {
			run: async () => ({ data: [new Array(1023).fill(0)] }),
		};
		await expect(embedText({ AI: ai }, "rule")).rejects.toThrow(EmbeddingError);
		await expect(embedText({ AI: ai }, "rule")).rejects.toThrow(/1023 dimensions.*1024/);
	});

	it("fails loudly when the model returns a different number of vectors", async () => {
		const ai = {
			run: async () => ({ data: [] }),
		};
		await expect(embedTexts({ AI: ai }, ["one", "two"])).rejects.toThrow(/0 vector.*2 input/);
	});

	it("fails loudly when the model returns a non-finite value or no data", async () => {
		const badValue = new Array(1024).fill(0);
		badValue[5] = Number.NaN;
		const nanAi = {
			run: async () => ({ data: [badValue] }),
		};
		await expect(embedText({ AI: nanAi }, "rule")).rejects.toThrow(/non-finite/);

		const emptyAi = { run: async () => ({}) };
		await expect(embedText({ AI: emptyAi }, "rule")).rejects.toThrow(/no vector array/);
	});

	it("reports a missing AI binding and empty text clearly", async () => {
		await expect(embedText({}, "rule")).rejects.toThrow(/AI binding is missing/);
		await expect(embedText({ EMBEDDINGS: "test" }, "   ")).rejects.toThrow(/empty text/);
	});
});

describe("retrieval threshold", () => {
	it("uses 0.57 for the real model and 0.3 for the test embedder", () => {
		expect(retrievalThreshold({})).toBe(REAL_MODEL_THRESHOLD);
		expect(retrievalThreshold({ EMBEDDINGS: "test" })).toBe(TEST_EMBEDDER_THRESHOLD);
		expect(REAL_MODEL_THRESHOLD).toBe(0.57);
		expect(TEST_EMBEDDER_THRESHOLD).toBe(0.3);
	});

	it("accepts a valid override and ignores invalid ones", () => {
		expect(retrievalThreshold({ RETRIEVAL_THRESHOLD: "0.62" })).toBe(0.62);
		expect(retrievalThreshold({ EMBEDDINGS: "test", RETRIEVAL_THRESHOLD: "1" })).toBe(1);
		expect(retrievalThreshold({ EMBEDDINGS: "test", RETRIEVAL_THRESHOLD: "nope" })).toBe(
			TEST_EMBEDDER_THRESHOLD,
		);
		expect(retrievalThreshold({ RETRIEVAL_THRESHOLD: "1.5" })).toBe(REAL_MODEL_THRESHOLD);
		expect(retrievalThreshold({ RETRIEVAL_THRESHOLD: "-0.1" })).toBe(REAL_MODEL_THRESHOLD);
	});
});
