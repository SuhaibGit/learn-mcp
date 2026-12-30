import { readFileSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Local development (npm run dev) reaches the dev Neon branch through the
// Hyperdrive binding's local connection string. It is kept out of this file:
// set HYPERDRIVE_LOCAL_CONNECTION_STRING in the shell, or put TEST_DATABASE_URL
// in the git-ignored .dev.vars file.
function localDevConnectionString(): string | undefined {
	if (process.env.HYPERDRIVE_LOCAL_CONNECTION_STRING) {
		return process.env.HYPERDRIVE_LOCAL_CONNECTION_STRING;
	}
	try {
		const text = readFileSync(".dev.vars", "utf8");
		const match = text.match(/^TEST_DATABASE_URL=(.+)$/m);
		return match?.[1].trim().replace(/^['"]|['"]$/g, "");
	} catch {
		return undefined;
	}
}

const devConnectionString = localDevConnectionString();

export default defineConfig({
	worker: {
		name: "learn-mcp-step-08",
		// UTC date, as Cloudflare rejects a compatibility date ahead of UTC.
		compatibilityDate: "2026-12-30",
		entrypoint,
		env: {
			// Cloudflare D1 for auth data (users, sessions, clients).
			AUTH_DB: bindings.d1({ id: "80321ca5-4241-409b-a8f9-d0a821b8ebde" }),
			// Pooled Postgres connections to Neon. Query caching is disabled on
			// the Hyperdrive config because the cache key does not include the
			// company set for each transaction (app.tenant_id).
			HYPERDRIVE: bindings.hyperdrive({
				id: "9ebea62737284cfdb510b959a7b38fd6",
				dev: devConnectionString ? { connectionString: devConnectionString } : undefined,
			}),
			// Dedicated enterprise tenant database (separate Neon branch + Hyperdrive).
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "00855a97483f4a218c21e3581b3de542",
				dev: devConnectionString ? { connectionString: devConnectionString } : undefined,
			}),
			// Per-company settings cache (tenant-scoped keys).
			SETTINGS_KV: bindings.kv({ id: "f3b92f850b7a4e74a07c7ef7a9328b7b" }),
			// Workers AI, used for @cf/baai/bge-m3 embeddings.
			AI: bindings.ai(),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});