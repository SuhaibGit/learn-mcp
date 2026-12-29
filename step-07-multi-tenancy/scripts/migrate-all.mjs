import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";

// Runs the same numbered migrations across every tenant database.
// Usage:
//   node scripts/migrate-all.mjs
//
// Reads DATABASE_URLS from env (comma-separated) or from a local gitignored file
// ./tenant-databases.local.json with shape: { "databases": ["postgres://...", ...] }
// Never commit connection strings.

function loadUrls() {
  const fromEnv = process.env.TENANT_DATABASE_URLS;
  if (fromEnv) {
    return fromEnv.split(",").map((s) => s.trim()).filter(Boolean);
  }
  const localPath = path.resolve(process.cwd(), "tenant-databases.local.json");
  try {
    const raw = readFileSync(localPath, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.databases)) return parsed.databases.filter(Boolean);
  } catch {
    // fall through
  }
  throw new Error(
    "No tenant database URLs found. Set TENANT_DATABASE_URLS (comma-separated) or create tenant-databases.local.json with {\"databases\":[...]} (gitignored)."
  );
}

const urls = loadUrls();
console.log(`Running migrations for ${urls.length} tenant database(s)...`);

for (let i = 0; i < urls.length; i++) {
  const url = urls[i];
  console.log(`\n[${i + 1}/${urls.length}] Applying migrations...`);
  execSync("node scripts/migrate.mjs", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url },
  });
}

console.log("\nAll tenant migrations applied.");