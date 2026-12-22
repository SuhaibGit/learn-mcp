# Step 00 notes: Are You Ready? Readiness Check

## Tool versions

Checked on 22 December 2026 (Windows, PowerShell):

- `node`: v26.15.1 (upgraded from v24.14.1, which was too old for the MCP Inspector)
- `npm`: 11.5.1
- `git`: 2.47.0.windows.2
- `npx cf`: 1.3.0

## Readiness checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | To confirm in GitHub Desktop | Fork `SuhaibGit/learn-mcp` is cloned locally. Committing, tagging `step-00-done` and pushing are done by hand in GitHub Desktop. |
| 2. The terminal | Yes | `node`, `npm`, `git`, `npx cf` all run and print a version. |
| 3. Reading TypeScript | Yes | Answers below. |
| 4. HTTP, JSON and APIs | Yes | `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp` returned `HTTP/1.1 200 OK` with `Content-Type: application/json; charset=utf-8`; a missing repo would give 404. |
| 5. SQL basics | Yes | Answer below. |
| 6. Keeping secrets safe | Yes | `.dev.vars` and `.dev.vars.*` are ignored in `.gitignore`, with `.dev.vars.example` allowed. Rotation comes first after a leaked key. |
| 7. Working with Claude in a Claude project | Following the zero-cost route | Working with OpenCode and a free model, with the free plans of Cloudflare, Claude and ChatGPT. |

### Check 3: my TypeScript answers

1. It returns `{ ok: false, message: "sku and a positive whole quantity are required" }`. The quantity is 2.5, but the schema needs a whole number (`int()`), so `safeParse` fails before any request is made.
2. `fetch` returns a promise, so `await` waits for the response before the next line uses `res`.
3. It returns `{ ok: false, message: "Stock service answered 404" }`, because `res.ok` is false for anything outside 200 to 299.

### Check 5: my SQL answer

One row: `Karachi Foods | 500`. The `WHERE` clause drops order 12 (total 50) before grouping, so Lahore Traders has no orders left and does not appear. Karachi Foods' 300 and 200 add up to 500. `orders.customer_id` is a foreign key that points to the primary key `customers.id`.

## Reflection

- What I learned: The basics of reading TypeScript code and SQL queries, and how to check a remote MCP server from Claude and ChatGPT.
- What was hard, and how I got past it: Cloudflare login and the workers.dev subdomain setup, and finding the custom plugin in ChatGPT. I got past them by following the browser prompts and checking the dashboard and Plugins page.
- What I will learn next on my own: How to write clearer tool names, descriptions and input schemas in Step 02.
