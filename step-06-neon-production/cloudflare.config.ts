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
		name: "learn-mcp-step-06",
		// UTC date, as Cloudflare rejects a compatibility date ahead of UTC.
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			// Cloudflare D1 for auth data (users, sessions, clients).
			AUTH_DB: bindings.d1({ id: "0946453b-14f7-49e1-952d-06cc488d779c" }),
			// Pooled Postgres connections to Neon. Query caching is disabled on
			// the Hyperdrive config because the cache key does not include the
			// company set for each transaction (app.tenant_id).
			HYPERDRIVE: bindings.hyperdrive({
				id: "c4aebceff740406488ae61c9c70bafaf",
				dev: devConnectionString ? { connectionString: devConnectionString } : undefined,
			}),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
