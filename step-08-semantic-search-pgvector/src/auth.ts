import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./oauth-network.ts";

export type WorkerEnv = {
	AUTH_DB: D1Database;
	// Hyperdrive pools Postgres connections; its connectionString is the only
	// database credential the Worker holds (no connection string in secrets).
	HYPERDRIVE: Hyperdrive;
	HYPERDRIVE_ENTERPRISE?: Hyperdrive;
	SETTINGS_KV?: KVNamespace;
	// Workers AI binding for @cf/baai/bge-m3 embeddings.
	AI: Ai;
	// Set to "test" to use the deterministic test embedder (tests and CI).
	EMBEDDINGS?: string;
	// Optional similarity threshold override, 0 to 1.
	RETRIEVAL_THRESHOLD?: string;
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL?: string;
	// Comma-separated extra trusted origins for local testing (optional).
	TRUSTED_ORIGINS?: string;
};

export const MCP_RESOURCE_PATH = "/mcp";
export const LOGIN_PATH = "/sign-in";
export const CONSENT_PATH = "/consent";
export const ORG_CLAIM = "org_id";
export const ORG_ROLE_CLAIM = "org_role";

function trustedOrigins(env: WorkerEnv, requestUrl: URL): string[] {
	const origins = new Set<string>();
	origins.add(requestUrl.origin);
	// Local dev convenience.
	origins.add("http://localhost:8787");
	origins.add("http://127.0.0.1:8787");
	const extra = env.TRUSTED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
	for (const origin of extra) origins.add(origin);
	return [...origins];
}

export function createAuth(env: WorkerEnv, requestUrl: URL) {
	const baseURL = (env.BETTER_AUTH_URL || requestUrl.origin).replace(/\/$/, "");
	const resource = `${baseURL}${MCP_RESOURCE_PATH}`;

	return betterAuth({
		appName: "learn-mcp-step-08",
		baseURL,
		secret: env.BETTER_AUTH_SECRET,
		trustedOrigins: trustedOrigins(env, requestUrl),
		// Keep the JWT plugin's /token endpoint out of the way of the OAuth provider.
		disabledPaths: ["/token"],
		emailAndPassword: {
			enabled: true,
			// Bootcamp-friendly: no email delivery service; users sign up directly.
			requireEmailVerification: false,
		},
		database: env.AUTH_DB,
		plugins: [
			jwt({
				// Session JWTs share the signing key; do not set them as auth cookies.
				disableSettingJwtHeader: true,
			}),
			mcp({
				loginPage: LOGIN_PATH,
				consentPage: CONSENT_PATH,
				resource,
				// Strict replay handling: a rotated refresh token cannot be reused.
				refreshTokenReuseInterval: 0,
				allowPublicClientPrelogin: true,
				// Workers build auth per request with a fresh DB client; remember the resource seed.
				resourceSeedScope: "process",
				postLogin: {
					page: LOGIN_PATH,
					// On continuation, only continue once the session has an active organization.
					shouldRedirect: async (context) => {
						const active = (context.session as { activeOrganizationId?: string | null })
							.activeOrganizationId;
						return !active;
					},
					consentReferenceId: (context) => {
						const active = (context.session as { activeOrganizationId?: string | null })
							.activeOrganizationId;
						return active ?? undefined;
					},
				},
				customAccessTokenClaims: ({ referenceId }: { referenceId?: string }) => {
					// referenceId is the active organization chosen during /post-login.
					// It is stored with the consent and bound into the issued token.
					return referenceId ? { [ORG_CLAIM]: referenceId } : {};
				},
			}),
			cimd({
				fetchClientMetadataResource,
				// MCP 2026-07-28 profile (CIMD draft-00 requirements).
				metadataProfile: "mcp-2026-07-28",
			}),
			organization({
				creatorRole: "admin",
				// First sign-in users create their own personal company.
				allowUserToCreateOrganization: true,
			}),
		],
	});
}

export type Auth = ReturnType<typeof createAuth>;