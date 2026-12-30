import { describe, expect, it } from "vite-plus/test";
import {
	MAX_POLICY_DOCUMENT_CHARS,
	MAX_POLICY_RULES,
	MAX_POLICY_RULE_CHARS,
	policyDocumentSizeError,
} from "../src/retrieval.ts";

describe("policy document size limits", () => {
	it("accepts a normal document and rejects an empty one", () => {
		expect(policyDocumentSizeError(["Rule one.", "Rule two."])).toBeNull();
		expect(policyDocumentSizeError([])).toMatch(/at least one rule/);
		expect(policyDocumentSizeError(["   "])).toMatch(/empty/);
	});

	it("rejects too many rules, a too-long rule and a too-long document", () => {
		const tooMany = Array.from({ length: MAX_POLICY_RULES + 1 }, (_, index) => `Rule ${index}`);
		expect(policyDocumentSizeError(tooMany)).toMatch(/too large.*maximum is 40/);

		const longRule = "x".repeat(MAX_POLICY_RULE_CHARS + 1);
		expect(policyDocumentSizeError([longRule])).toMatch(/too large.*at most 500/);

		const longDocument = Array.from(
			{ length: Math.ceil(MAX_POLICY_DOCUMENT_CHARS / 400) + 1 },
			() => "y".repeat(400),
		);
		expect(longDocument.length).toBeLessThanOrEqual(MAX_POLICY_RULES);
		expect(policyDocumentSizeError(longDocument)).toMatch(/too large.*maximum is 12000/);
	});
});
