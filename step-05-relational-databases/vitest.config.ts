import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// The test database URL is a local secret in the git-ignored .dev.vars file.
// Vite injects it as a string constant so tests can reach a real Postgres.
function readTestDatabaseUrl(): string {
	try {
		const text = readFileSync(".dev.vars", "utf8");
		for (const rawLine of text.split(/\r?\n/)) {
			const line = rawLine.trim();
			if (!line || line.startsWith("#")) continue;
			const eq = line.indexOf("=");
			if (eq === -1) continue;
			if (line.slice(0, eq).trim() === "TEST_DATABASE_URL") {
				return line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
			}
		}
	} catch {
		// No .dev.vars: DB tests skip.
	}
	return process.env.TEST_DATABASE_URL ?? "";
}

export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
	define: {
		__TEST_DATABASE_URL__: JSON.stringify(readTestDatabaseUrl()),
	},
});
