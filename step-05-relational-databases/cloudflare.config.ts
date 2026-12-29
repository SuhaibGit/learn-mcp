import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		// UTC date, as Cloudflare rejects a compatibility date ahead of UTC.
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			// Cloudflare D1 for auth data (users, sessions, clients).
			// Business sales data lives in Neon Postgres via DATABASE_URL (a secret).
			AUTH_DB: bindings.d1({ id: "7387f20b-caf0-41a6-8f3e-9e798ea81c90" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});

