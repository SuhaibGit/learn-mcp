import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { fetchClientMetadataResource } from "../src/oauth-network.ts";
import { createAuth, type WorkerEnv } from "../src/auth.ts";
import { isAdmin, noteKey, notePrefix, resolveTenant } from "../src/tenant.ts";
import migrationSql from "../migrations/0001_better_auth.sql?raw";

const BASE = "https://example.com";
const RESOURCE = `${BASE}/mcp`;

type Json = Record<string, unknown>;

async function applyMigrations() {
	// D1 exec supports multiple statements.
	await env.AUTH_DB.exec(migrationSql);
}

async function postJson(path: string, body: unknown, cookie?: string) {
	const headers: Record<string, string> = { "content-type": "application/json", "origin": BASE };
	if (cookie) headers.cookie = cookie;
	const res = await exports.default.fetch(`${BASE}${path}`, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	const data = (await res.json().catch(() => ({}))) as Json;
	const setCookie = res.headers.get("set-cookie") ?? undefined;
	return { res, data, setCookie };
}

function mergeCookies(...cookies: Array<string | undefined>): string {
	const map = new Map<string, string>();
	for (const raw of cookies) {
		if (!raw) continue;
		// set-cookie may be folded; handle first cookie only.
		const first = raw.split(/,(?=[^;]+=[^;]+)/)[0] ?? raw;
		const part = first.split(";")[0] ?? first;
		const eq = part.indexOf("=");
		if (eq > 0) map.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
	}
	return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

describe("step-04 auth MCP server", () => {
	beforeAll(async () => {
		(env as unknown as { BETTER_AUTH_SECRET: string }).BETTER_AUTH_SECRET =
			"test-secret-at-least-32-characters-long";
		(env as unknown as { BETTER_AUTH_URL: string }).BETTER_AUTH_URL = BASE;
		await applyMigrations();
	});

	it("returns 401 + protected-resource metadata for unauthenticated /mcp", async () => {
		const res = await exports.default.fetch(`${BASE}/mcp`, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});
		expect(res.status).toBe(401);
		const www = res.headers.get("www-authenticate") ?? "";
		expect(www.toLowerCase()).toContain("bearer");
		expect(www).toContain("resource_metadata=");
	});

	it("serves OAuth protected resource metadata", async () => {
		const res = await exports.default.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Json;
		expect(body.resource).toBe(RESOURCE);
	});

	it("creates a real user session and personal company data in D1", async () => {
		const signUp = await postJson("/api/auth/sign-up/email", {
			name: "Alice",
			email: "alice@example.com",
			password: "password123",
		});
		expect(signUp.res.ok).toBe(true);
		const cookie = mergeCookies(signUp.setCookie);
		expect(cookie.length).toBeGreaterThan(0);

		const created = await postJson(
			"/api/auth/organization/create",
			{ name: "Alice Co", slug: "alice-co", keepCurrentActiveOrganization: false },
			cookie,
		);
		expect(created.res.ok).toBe(true);
	});

	it("scopes note keys by company and user (no cross-user reads)", async () => {
		const orgA = "org_a";
		const orgB = "org_b";
		const userA = "user_a";
		const userB = "user_b";

		await env.NOTES.put(
			noteKey(orgA, userA, "n1"),
			JSON.stringify({ id: "n1", title: "A", body: "secret-a", createdAt: "t", updatedAt: "t" }),
		);
		await env.NOTES.put(
			noteKey(orgA, userB, "n1"),
			JSON.stringify({ id: "n1", title: "B", body: "secret-b", createdAt: "t", updatedAt: "t" }),
		);
		await env.NOTES.put(
			noteKey(orgB, userA, "n1"),
			JSON.stringify({ id: "n1", title: "C", body: "secret-c", createdAt: "t", updatedAt: "t" }),
		);

		const a = (await env.NOTES.get(noteKey(orgA, userA, "n1"), "json")) as Json | null;
		const b = (await env.NOTES.get(noteKey(orgA, userB, "n1"), "json")) as Json | null;
		const c = (await env.NOTES.get(noteKey(orgB, userA, "n1"), "json")) as Json | null;
		expect(a?.body).toBe("secret-a");
		expect(b?.body).toBe("secret-b");
		expect(c?.body).toBe("secret-c");

		const listedA = await env.NOTES.list({ prefix: notePrefix(orgA, userA) });
		expect(listedA.keys.map((k) => k.name)).toEqual([noteKey(orgA, userA, "n1")]);
	});

	it("rejects non-admin roles for the admin-only tool decision", () => {
		expect(isAdmin("admin")).toBe(true);
		expect(isAdmin("owner")).toBe(true);
		expect(isAdmin("member")).toBe(false);
	});

	it("resolves tenant only for a real member and reads role fresh", async () => {
		const testEnv = env as unknown as WorkerEnv;
		const auth = createAuth(testEnv, new URL(BASE));

		const now = new Date().toISOString();
		await env.AUTH_DB.prepare(
			`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
		)
			.bind("u_member", "Member", "member@example.com", 0, now, now)
			.run();
		await env.AUTH_DB.prepare(
			`INSERT INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`,
		)
			.bind("org_1", "Org 1", "org-1", now)
			.run();
		await env.AUTH_DB.prepare(
			`INSERT INTO "member" (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
		)
			.bind("m_1", "org_1", "u_member", "member", now)
			.run();

		const tenant = await resolveTenant(auth, { sub: "u_member", org_id: "org_1" });
		expect(tenant).toEqual({ userId: "u_member", orgId: "org_1", role: "member" });

		await expect(
			resolveTenant(auth, { sub: "u_member", org_id: "org_other" }),
		).rejects.toMatchObject({ status: 403 });
	});
});

describe("CIMD fetchClientMetadataResource", () => {
	it("rejects redirect responses (301/302/303/307/308)", async () => {
		for (const status of [301, 302, 303, 307, 308]) {
			const originalFetch = globalThis.fetch;
			globalThis.fetch = (async () =>
				new Response(null, {
					status,
					headers: { location: "https://evil.example.com/meta.json" },
				})) as typeof fetch;
			try {
				const res = await fetchClientMetadataResource("https://client.example.com/oauth.json", {
					redirect: "manual",
					headers: { accept: "application/json" },
				});
				// The transport must return the redirect unfollowed (not follow it).
				// The CIMD plugin rejects redirected responses.
				expect([301, 302, 303, 307, 308]).toContain(res.status);
				expect(res.status).toBe(status);
			} finally {
				globalThis.fetch = originalFetch;
			}
		}
	});

	it("allows 304 Not Modified responses through (for revalidation)", async () => {
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response(null, {
				status: 304,
				headers: { etag: '"abc"' },
			})) as typeof fetch;
		try {
			const res = await fetchClientMetadataResource("https://client.example.com/oauth.json", {
				redirect: "manual",
				headers: { accept: "application/json", "if-none-match": '"abc"' },
			});
			expect(res.status).toBe(304);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});


