import { describe, expect, it } from "vitest";
import { resolveTenant } from "../src/tenant.ts";

function makeAuth(member: { role: string } | null) {
	return {
		$context: Promise.resolve({
			adapter: {
				findOne: async () => member,
			},
		}),
	} as any;
}

const claims = { sub: "user-1", org_id: "org-123" };

describe("resolveTenant", () => {
	it("resolves a current member from the verified token", async () => {
		const tenant = await resolveTenant(makeAuth({ role: "member" }), claims);
		expect(tenant).toEqual({ userId: "user-1", orgId: "org-123", role: "member", tier: "shared" });
	});

	it("rejects a removed member (no membership record)", async () => {
		await expect(resolveTenant(makeAuth(null), claims)).rejects.toThrow(
			/not a member of this company/i,
		);
	});

	it("reads current role so demotion takes effect", async () => {
		const tenant = await resolveTenant(makeAuth({ role: "member" }), claims);
		expect(tenant.role).toBe("member"); // was admin before demotion, DB now says member
	});

	it("rejects when token has no org_id", async () => {
		await expect(resolveTenant(makeAuth({ role: "member" }), { sub: "user-1" })).rejects.toThrow(
			/missing the selected company/i,
		);
	});
});