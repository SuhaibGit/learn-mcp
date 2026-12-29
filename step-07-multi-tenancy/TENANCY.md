# TENANCY.md — Step 07 Multi-Tenant Architecture

## Decision record

**Context (Stockroom):** One deployment serves many small distributors on a shared plan, and one large retailer that insists on its own database and its own sign-in. A cross-tenant data leak would end the business.

## Isolation model comparison

| Model | Isolation | Cost | Migrations | Noisy neighbours | Backups/restore | Compliance |
|---|---|---|---|---|---|---|
| **1. Shared schema + row-level security (RLS)** | Logical isolation in one DB/schema. Every row has `org_id`; RLS policies enforce `USING/WITH CHECK` on `current_setting('app.tenant_id', true)`. Strong when RLS is forced and connector role has no `BYPASSRLS`. | Lowest: one DB, one connection pool, one set of tables. | Easiest: run one migration set once (shared DB). | Highest risk: one heavy tenant can affect others (mitigate with limits/rate limits; move heavy tenants to dedicated tier). | Simple (one DB), but restore is all-or-nothing unless using PITR/branching carefully. | Good for most SMBs; may not satisfy customers requiring physical/data-residency separation. |
| **2. Schema per tenant** | Better logical separation (separate schemas/namespaces). Still same DB cluster. | Medium: one DB but many schemas; more metadata/connection management. | Harder: run migrations per schema; drift risk. | Still shared DB resources. | Can restore per schema with more work; operationally trickier. | Sometimes acceptable, but still same database instance. |
| **3. Database (or Neon project/branch) per tenant** | Strongest isolation: separate database (separate credentials/config possible). | Highest: more DBs/configs/Hyperdrive configs; more ops overhead. | Hardest: run same migrations across every tenant DB; need automation. | Best isolation: noisy tenant contained to own DB. | Best per-tenant backup/restore story. | Best for enterprise/compliance/data residency demands. |

## Decision

- **Default (small distributors / shared plan):** **Option 1 — shared schema with row-level security (RLS)** on Neon, with `org_id` on every business row, `FORCE ROW LEVEL SECURITY`, per-transaction tenant setting via `set_config('app.tenant_id', $1, true)`, and a connector role without `BYPASSRLS`. Query caching remains off for tenant-scoped queries.
- **Enterprise tier (large retailer):** **Option 3 — dedicated Neon database per enterprise tenant**, behind its own Hyperdrive config. Same migrations applied to every tenant database. Used when a customer requires its own database/sign-in/isolation.
- **Not chosen as default:** Option 2 (schema per tenant) — middle ground, but adds migration/operational complexity without giving the full physical separation the enterprise customer asked for.

This matches Stockroom’s ask: one deployment serves many small distributors efficiently, while the large retailer gets its own database.

## Tenant context (resolved once per request)

Resolved from the **verified token only** (never from tool input):

```ts
{ orgId, userId, role, tier }
```

- `orgId`: from verified token claim (selected at connect/sign-in). A token speaks for one company.
- `userId`: from verified token `sub`.
- `role`: re-read from membership table on **every request** (so removal/demotion takes effect on next call).
- `tier`: from tenant record (`shared` or `dedicated`) to select the DB route.

**Rules:**
- No tool/resource/prompt accepts `org_id` or `user_id` as input.
- Membership decides which company’s data a call may touch; role decides what the call may do.
- A missing/invalid membership returns a clear 403-style error.

## Where company data is touched and how tenant context flows

| Place | Touches company data? | How tenant context is applied |
|---|---|---|
| **MCP tools** (`list_company_members`, `describe_schema`, `list_orders`, `get_sales_summary`, `create_order`, `answer_business_question`, `compare_designs`) | Yes (read/write business data; member admin actions) | Each handler gets tenant via `requireTenant()` (resolved per request). DB tools call `forTenant()` which sets `app.tenant_id` per transaction. Admin-only tools check `role`. No company/user IDs in inputs. |
| **Resources** | None currently exposed | If added later, resolve tenant from request/auth context; filter by `org_id`; return `cacheScope: "private"` when caller-dependent. |
| **Prompts** | None currently exposed | If added later, resolve tenant from request/auth context; never accept org/user as prompt arg. |
| **Auth (Better Auth + D1)** | Yes (users, sessions, orgs, members, roles) | Better Auth stores auth data in D1. Tenant is taken from verified token claims; membership/role looked up fresh from auth adapter on every request. |
| **Neon business DB (shared)** | Yes (all sales/business rows) | Access only through `forTenant()` transaction: `set_config('app.tenant_id', $1, true)` then queries. RLS enforces isolation. |
| **Neon business DB (dedicated, enterprise)** | Yes (enterprise tenant rows) | Tenant router selects dedicated Hyperdrive config/DB for `tier=dedicated`; same migrations and same `forTenant()`/RLS pattern applied. |
| **KV (per-company settings/cache)** | Yes (when used) | Keys must be built with `tenantKey(ctx, ...)` e.g. `org:<orgId>:settings`. Cache cleared on update. Never global keys for tenant data. |
| **Durable Objects (later)** | Yes (per-tenant/per-user state) | Names must be built with `tenantObjectName(ctx)` / tenant-scoped names (e.g. `org:<orgId>:user:<userId>`). |
| **Queues / Workflows / Tasks / Events (later)** | Yes (background work carries tenant data) | Every message/run/task/event carries `TenantEnvelope { orgId, userId, requestId }`; handler re-checks membership/role before touching data. |
| **Logs/observability** | Can leak if careless | Log only tool name, error name/code, request/tenant-safe IDs as needed; never log rows, secrets, SQL values, tokens, or PII. |

## Helpers (to be used by later steps)

- `tenantKey(ctx, ...parts)` → `org:<orgId>:...` for KV/cache keys
- `tenantObjectName(ctx)` → `org:<orgId>:...` for Durable Object names
- `TenantEnvelope { orgId, userId, requestId }` for queue messages, Workflow params, tasks, events

## Test plan (cross-tenant suite)

`test/tenancy/` will include two companies (one shared-tier, one dedicated-tier) and attempts that must fail:
- Guessed order IDs across companies
- Resource/URI access across companies
- KV key access across companies (tenant-scoped keys)
- Query with WHERE clause removed (RLS must still block)
- Switching/acting as a company the user doesn’t belong to
- Access after member removal / demotion

Results will be recorded here after tests run.

## Invitation / member lifecycle notes (Prompt 5)

- `list_my_companies` lists memberships but does **not** switch the active company (token speaks for one company; reconnect to switch).
- `invite_member` and `remove_member` are admin-only and check the caller's current role from the DB on every request.
- The server sends no invitation email. An invitation should be accepted only by a signed-in user whose verified email matches the invited email (enforced on the acceptance page/flow). This limit is recorded here as required by the step.
- `remove_member` removes the membership row; because tenant/role is re-checked on every request, the removed member loses access on the next call.

## DB mapping (configured)

- **Shared tier (default):** Hyperdrive `7a8584c20f9c448c9c561f5696a44b1a` (`learn-mcp-step-07-db`, caching disabled) for shared Neon branch/db.
- **Dedicated enterprise tier:** Hyperdrive `739c39e75d2646baa3c80b7f53c76550` (`learn-mcp-step-07-enterprise-db`, caching disabled) for dedicated Neon DB/branch.
- **Routing:** `src/index.ts` `databaseEnv()` picks `HYPERDRIVE_ENTERPRISE` when `tenant.tier === "dedicated"`, otherwise shared `HYPERDRIVE`. Tenant tier defaults to `shared` unless a `sales.tenants` row marks the org as `dedicated`.
- **Migrations applied:** `0001`–`0008` applied to both shared and dedicated databases.

## Test results

### Automated tests (local)

- `test/tenant.test.ts` — tenantKey/tenantObjectName helpers + no org/user id in tool inputs (4 tests)
- `test/tenant-access.test.ts` — resolveTenant rejects removed member, reads current role, rejects missing org claim (4 tests)
- `test/tenancy/isolation.test.ts` — cross-tenant key isolation (KV/DO names), role enforcement, tenant-context rules (6 tests)

Command run:

```powershell
$env:HYPERDRIVE_LOCAL_CONNECTION_STRING="postgres://x:x@localhost:5432/x"; npx vitest run test/tenant.test.ts test/tenant-access.test.ts test/tenancy/isolation.test.ts
```

Result: **3 test files passed, 14 tests passed**.

### Manual cross-tenant checks (deployed)

Deployed MCP URL: `https://learn-mcp-step-07.m-suhaib1906.workers.dev/mcp`

- **Company A** (`MrBwgY9daZWDraBz83PAQG2c6CETFeEc`, admin): signed in, listed settings/orders, updated settings successfully (admin action), seeded demo data (categories/customers/products/orders/order_items/flat_sales copied for this org).
- **Company B** (`KlDy7wvC5ThjUTITZr2mB0vSq25SBaGk`, admin, different company): connected as a different company.
  - `list_orders` (no filter) returned no rows.
  - `list_orders` filtered by company A customer `Harbor Hardware` returned no rows.
  - `list_orders` filtered by company A product `Industrial Degreaser` returned no rows.
  - `get_sales_summary` by customer did not return company A data.
- Screenshots saved: `claude.png`, `chatgpt.png`.

### Evidence still to capture (if you have it)

- A non-admin member receiving a clear 403-style refusal for an admin-only tool (e.g. `update_company_settings`).
- Explicit confirmation of which tested company was routed to shared vs dedicated tier (both DB configs exist; routing is by tenant tier).
- Full DB-backed tenancy suite cases from the README (guessed order IDs/resources across companies, query with WHERE removed still blocked by RLS, access after removal/demotion, switching to a company the user doesn’t belong to) as automated evidence.
