import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		// UTC date, as Cloudflare rejects a compatibility date ahead of UTC.
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			// One KV namespace for this step's notes, so earlier steps keep working.
			NOTES: bindings.kv({ id: "6f7f5be9d28942aa9e765fc7a6819974" }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
