// Applies the numbered SQL files in db/migrations/ in order and records each
// one in schema_migrations, so every database applies each migration once.
// Runs on the developer's computer (never in the Worker), so the model can
// never run migrations. Reads DATABASE_URL from the environment first, then
// from the git-ignored .dev.vars file.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "db", "migrations");

async function readDevVars() {
	const vars = {};
	let text;
	try {
		text = await readFile(path.join(root, ".dev.vars"), "utf8");
	} catch {
		return vars;
	}
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		vars[key] = value;
	}
	return vars;
}

const connectionString = process.env.DATABASE_URL || (await readDevVars()).DATABASE_URL;
if (!connectionString) {
	console.error("DATABASE_URL is not set. Add it to .dev.vars or the environment.");
	process.exit(1);
}

const client = new pg.Client({ connectionString });
client.on("error", (error) => {
	console.error("Postgres client error", error);
});
await client.connect();

try {
	await client.query(`
		CREATE TABLE IF NOT EXISTS public.schema_migrations (
			version text PRIMARY KEY,
			applied_at timestamptz NOT NULL DEFAULT now()
		)
	`);

	let files = [];
	try {
		files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
	} catch {
		files = [];
	}

	const applied = new Set(
		(await client.query("SELECT version FROM public.schema_migrations")).rows.map((row) => row.version),
	);

	for (const file of files) {
		const version = file.replace(/\.sql$/, "");
		if (applied.has(version)) {
			console.log(`skip ${file} (already applied)`);
			continue;
		}
		const sql = await readFile(path.join(migrationsDir, file), "utf8");
		await client.query("BEGIN");
		try {
			await client.query(sql);
			await client.query("INSERT INTO public.schema_migrations (version) VALUES ($1)", [version]);
			await client.query("COMMIT");
			console.log(`applied ${file}`);
		} catch (error) {
			await client.query("ROLLBACK");
			throw new Error(`Migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
} finally {
	await client.end().catch(() => {});
}
