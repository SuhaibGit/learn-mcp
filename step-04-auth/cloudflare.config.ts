import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		// UTC date, as Cloudflare rejects a compatibility date ahead of UTC.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// One KV namespace for this step's notes, so earlier steps keep working.
			// TODO: create the step-04 notes KV namespace and paste its id.
			NOTES: bindings.kv({ id: "58eb5cbed20f4a5fbaccf65150320a96" }),
			// Cloudflare D1 for auth data (users, sessions, clients).
			// TODO: create the step-04 auth D1 database and paste its id.
			AUTH_DB: bindings.d1({ id: "b45adc50-fba3-4040-9d1c-fecf86ced744" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});

