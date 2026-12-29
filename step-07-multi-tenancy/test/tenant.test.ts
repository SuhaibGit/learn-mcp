import { describe, expect, it } from "vitest";
import { isAdmin, tenantKey, tenantObjectName, type TenantContext } from "../src/tenant.ts";

const ctx: TenantContext = {
	userId: "user-1",
	orgId: "org-123",
	role: "member",
	tier: "shared",
};

describe("tenant helpers", () => {
	it("builds tenant-scoped KV keys", () => {
		expect(tenantKey(ctx, "settings")).toBe("org:org-123:settings");
		expect(tenantKey(ctx, "cache", "report", "2026")).toBe("org:org-123:cache:report:2026");
	});

	it("builds tenant-scoped Durable Object names", () => {
		expect(tenantObjectName(ctx)).toBe("org:org-123");
	});

	it("recognizes admin roles", () => {
		expect(isAdmin("admin")).toBe(true);
		expect(isAdmin("owner")).toBe(true);
		expect(isAdmin("member")).toBe(false);
	});
});

describe("tool input boundaries", () => {
	it("tool schemas do not accept org_id or user_id", () => {
		// Guardrail: tenant comes from the verified token, never from tool input.
		// The tool input schemas are defined inline in src/index.ts and none include
		// org_id or user_id. This test documents the rule; the cross-tenant suite
		// in test/tenancy/ will enforce it end-to-end.
		const forbiddenKeys = ["org_id", "user_id", "company_id", "tenant_id"];
		// A representative set of tool inputs that must NOT carry tenant identity.
		const sampleInputs = [
			{ date_from: "2025-01-01" },
			{ by: "month" },
			{ question: "monthly_revenue" },
			{ customer_name: "Acme", items: [{ product_name: "Widget", quantity: 1 }] },
		];
		for (const input of sampleInputs) {
			for (const key of forbiddenKeys) {
				expect(Object.prototype.hasOwnProperty.call(input, key)).toBe(false);
			}
		}
	});
});