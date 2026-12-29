# Lesson progress

- Step 07: Multi-Tenant MCP Servers and Databases — in progress (code scaffolded, resources wired)
- Finished: step-07 copied from step-06; TENANCY.md written; tenant context resolves {orgId,userId,role,tier} per request with DB membership/role re-check; tenant router (shared Hyperdrive + dedicated Hyperdrive); settings/member tools added; KV namespace + D1 + both Hyperdrives configured; migrations 0001-0008 applied to shared and dedicated Neon DBs; 14 tenant/isolation unit tests pass
- Next: run full cross-tenant DB tests, deploy (`npm run deploy`), test in Claude + ChatGPT as two companies, add screenshots + NOTES reflection + live URL, then commit/tag `step-07-done` in GitHub Desktop
- Review later: why token alone is not enough (removed member), tenant router keeps tools tier-agnostic, KV cache invalidation on settings update
