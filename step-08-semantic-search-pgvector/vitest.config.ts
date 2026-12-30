import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Test database URLs are local secrets in the git-ignored .dev.vars file.
// Vite injects them as string constants so tests can reach a real Postgres.
function readDevVar(name: string, envName: string): string {
	try {
		const text = readFileSync(".dev.vars", "utf8");
		for (const rawLine of text.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;
			const eq = line.indexOf("=");
			if (eq === -1) continue;
			if (line.slice(0, eq).trim() === name) {
				return line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
			}
		}
	} catch {
		// No .dev.vars: DB tests skip.
	}
	return process.env[envName] ?? "";
}

export default defineConfig({
	// remoteBindings: false keeps tests off Cloudflare's network, so unit tests
	// and CI need no Cloudflare login; the deterministic embedder is used there.
	plugins: [cloudflareTest({ config: true, remoteBindings: false })],
	test: {
		// Tests reach a real Neon branch over the network, one connection per tool call.
		testTimeout: 120_000,
		hookTimeout: 120_000,
	},
	define: {
		__TEST_DATABASE_URL__: JSON.stringify(readDevVar("TEST_DATABASE_URL", "TEST_DATABASE_URL")),
		__TEST_APP_DATABASE_URL__: JSON.stringify(
			readDevVar("TEST_APP_DATABASE_URL", "TEST_APP_DATABASE_URL"),
		),
	},
});
