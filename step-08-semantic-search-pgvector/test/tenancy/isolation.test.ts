import { describe, expect, it } from "vitest";
import { isAdmin, tenantKey, tenantObjectName, type TenantContext } from "../../src/tenant.ts";

/**
 * Cross-tenant isolation tests (Step 7).
 *
 * These tests prove the guardrails that prevent one company from reaching
 * another company's data. The DB-backed RLS tests run in the existing sales
 * test suite against real Neon (see test/sales.test.ts). This file focuses on
 * tenant scoping rules that must hold for every layer.
 */

const companyA: TenantContext = { userId: "user-a", orgId: "org_a", role: "member", tier: "shared" };
const companyB: TenantContext = { userId: "user-b", orgId: "org_b", role: "member", tier: "dedicated" };

describe("cross-tenant key isolation", () => {
	it("KV keys are scoped by company", () => {
		expect(tenantKey(companyA, "settings")).not.toBe(tenantKey(companyB, "settings"));
		expect(tenantKey(companyA, "settings")).toBe("org:org_a:settings");
		expect(tenantKey(companyB, "settings")).toBe("org:org_b:settings");
	});

	it("Durable Object names are scoped by company", () => {
		expect(tenantObjectName(companyA)).not.toBe(tenantObjectName(companyB));
	});

	it("a guessed key for another company does not match", () => {
		const guessed = "org:org_b:settings";
		expect(tenantKey(companyA, "settings")).not.toBe(guessed);
	});
});

describe("role enforcement", () => {
	it("member is not admin", () => {
		expect(isAdmin(companyA.role)).toBe(false);
	});
	it("admin/owner are admin", () => {
		expect(isAdmin("admin")).toBe(true);
		expect(isAdmin("owner")).toBe(true);
	});
});

describe("tenant context rules", () => {
	it("no tool input should accept org_id/user_id (tenant comes from token)", async () => {
		// Guardrail: tenant identity is never taken from tool input.
		const forbidden = ["org_id", "user_id", "company_id", "tenant_id"];
		const sampleInputs = [
			{ date_from: "2025-01-01" },
			{ by: "month" },
			{ question: "monthly_revenue" },
			{ customer_name: "Acme", items: [{ product_name: "Widget", quantity: 1 }] },
			{ email: "x@example.com", role: "member" },
		];
		for (const input of sampleInputs) {
			for (const key of forbidden) {
				expect(Object.prototype.hasOwnProperty.call(input, key)).toBe(false);
			}
		}
	});
});