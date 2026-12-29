# Step 06 notes

Live MCP URL (after deploy): https://learn-mcp-step-06.m-suhaib1906.workers.dev/mcp

## Prompt 6: row-level security, forTenant, and the planted bugs

What I built:
- `db/migrations/0006_rls.sql`: `ENABLE` + `FORCE ROW LEVEL SECURITY` on every business table (`sales.customers/categories/products/orders/order_items` and `staging.flat_sales`) with one `tenant_isolation` policy for all roles: `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`. No tenant set => `current_setting` returns NULL => condition is NULL => fail closed (no rows visible, no writes). `REVOKE TRUNCATE` from `app_connector` and the owner (RLS does not apply to TRUNCATE).
- `src/db.ts` `forTenant(ctx, fn)`: opens a transaction, runs `set_config('app.tenant_id', $1, true)` with the company from the verified token, runs the tool queries, commits/rolls back. `true` makes it transaction-local so a pooled connection never keeps the last company.
- `src/tool-db.ts`: every DB-backed tool goes through `forTenant` (same code path used by handlers and tests).
- `src/index.ts`: every tool uses the tenant from `requireTenant(extra)`; logs only error name/code (no rows/messages/SQL values).
- `scripts/seed.mjs`: sets `app.tenant_id` to `demo` to read sample rows, then to the target org to write (works with FORCE RLS on the owner).

Which check catches which bug (planted, then removed):

| Planted bug | What it breaks | Caught by | Why |
|---|---|---|---|
| 1. `customers` policy `WITH CHECK (true)` | Would allow inserting a row tagged with another company's `org_id` | **Data matrix** (failed: the cross-org INSERT was accepted instead of rejected by RLS) | The data matrix acts as Org A through the connector role and tries a write aimed at Org B; RLS WITH CHECK is the guard it exercises. |
| 2. `list_orders` query run outside `forTenant` (used `withDb`, no tenant set) | No `app.tenant_id` set for the transaction | **Data matrix** (failed: listing/reading as Org A returned nothing / behaved as "no tenant") | With no tenant set the policy fails closed, so the tool can't see Org A's own rows either; the matrix notices the tool no longer works for the real tenant. |
| 3. `list_orders` SQL missing the real `org_id` filter (`WHERE (o.org_id = $1 OR TRUE) ...`) | Query would return every company's rows if RLS were bypassed | **Query check** caught it (`['list_orders']` leaked Org B markers); **data matrix did NOT catch it** (it passed) | The data matrix runs through `forTenant` as `app_connector` (NOBYPASSRLS) so RLS still hides Org B rows even when the SQL is wrong. The query check runs the same tool queries as the owner role which has BYPASSRLS, so only the SQL's own `org_id` filter protects the data — and the missing filter leaks. |

Why RLS is still needed even though every tool already filters by `org_id`:
- The `org_id` filter in SQL is one line a future change can forget; RLS is a second, independent guard enforced by Postgres on every query/write, so a missing WHERE cannot leak data.
- The query check proves the SQL filter matters when RLS is bypassed; the data matrix proves RLS blocks cross-tenant reads/writes under the real connector role. Together they cover the bug the other misses.

Lesson 19.10 gaps closed:
- Identical "not found" for a customer/product that is missing vs belongs to another company (RLS hides the other company's row, so the lookup returns nothing either way; tested).
- No SECURITY DEFINER functions, no views/materialized views without `security_invoker` exposed to `app_connector` (checked).
- `TRUNCATE` revoked from connector and owner; RLS does not govern TRUNCATE (checked).
- Errors/logs: `logToolError` logs only error name + pg code; tool responses return generic/recoverable messages, never rows or SQL values.

## Reflection (fill in before tagging)
- What I learned: I learned that transactions roll back entirely on failure, and row‑level security limits a company to only its own data rows.
- What was hard and how I got past it:The real‑Postgres tests were tricky; running them a few times and checking the error messages helped me get past the failures.
- What I will learn next on my own: Now I understand tenant isolation; next I’ll learn multi‑tenancy (step 07).
