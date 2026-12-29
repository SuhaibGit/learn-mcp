# Step 07 notes

Live MCP URL (after deploy): https://learn-mcp-step-07.m-suhaib1906.workers.dev/mcp

## Prompt 1: Copy step 6 code into step 7 and set up as new step

What I built:
- Copied step 06 source code, config and scripts into step-07-multi-tenancy/
- Set up the step to deploy as learn-mcp-step-07 with its own resources
- Earlier steps (00-06) remain deployed and graded independently
- Updated cloudflare.config.ts: worker name to learn-mcp-step-07, compatibilityDate to 2026-12-30
- Updated package.json: name to learn-mcp-step-07
- Updated tenant.ts: added TenantTier type, tier resolution from membership, tenantKey/tenantObjectName helpers, TenantEnvelope type
- Updated db.ts: added databaseEnvForTenant router function for shared/dedicated tiers
- Updated auth.ts: added ORG_CLAIM constant and proper type exports
- Updated index.ts: wired tenant context through MCP server, added databaseEnvForTenant calls in all tool handlers
- Updated tool-db.ts: updated function signatures to use new db.ts helpers
- Added @ts-ignore pragmas where needed for verbatimModuleSyntax compatibility

Next step: follow prompts 2-8 to complete the multi-tenant architecture.

## Reflection (fill in before tagging)

- What I learned: I learned how multi-tenancy works: how one MCP server can serve multiple companies while keeping each company’s data separate, and how membership/roles control who is allowed to access data inside a company.
- What was hard and how I got past it: It was hard to test with a different member because there was no proper invitation email flow. I got past it by creating/using another account and testing access between two companies.
- What I will learn next on my own: I will learn how semantic search works with pgvector and embeddings.