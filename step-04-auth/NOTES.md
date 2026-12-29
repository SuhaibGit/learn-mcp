# Step 04 notes: Adding Authorization with Better Auth and D1

Live server: https://learn-mcp-step-04.m-suhaib1906.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 20 min · total 20 min
Defence video: https://drive.google.com/file/d/1iHm78eYwvDD1y3xVxpDFI-12_dHasb4u/view?usp=sharing

## What I built and how to run it

This step added OAuth sign-in to the notes MCP server using Better Auth with D1, so only signed-in users can use the tools.

- The Worker is `learn-mcp-step-04` with its own D1 auth database and KV notes namespace.
- `/mcp` is protected: requests without a valid bearer token get a 401 and OAuth discovery metadata.
- After sign-in, Better Auth issues a token for this MCP server. The server reads the user (`sub`) and company (`org_id`) from the token claims, then checks membership in the D1/member table on every request.
- Notes are stored in KV under keys scoped by company and user: `org:<orgId>:user:<userId>:note:<noteId>`, so one user cannot read another user's notes.

Commands I ran inside `step-04-auth/`: `npm install`, `npm run typecheck`, `npm test`, `npx cf deploy`.

## My decisions

- I used Better Auth as the OAuth/authorization server and D1 for auth data, as the step requires.
- I kept tenant identity from the verified token/membership lookup, never from tool input.
- I scoped note storage and listing by both `orgId` and `userId` from the trusted tenant context.
- I changed the empty `list_notes` message to: "No notes found for this account yet. Use create_note to save your first reminder or follow-up." so the response is clearer about where notes are stored and what to do next.

## Practice

Practice:

## Reflection

- What I learned: In Step 04 I learned how to protect an MCP server with OAuth sign-in, and how the server uses the signed-in user's token to know who is calling.
- What was hard, and how I got past it: The hardest part was the sign-in and consent flow in Claude. Sometimes the allow page showed "fetch failed" or ERR_QUIC_PROTOCOL_ERROR. I got past it by checking that the live server was up, trying again, and removing and adding the connector until it worked.
- What I will learn next on my own: Next I want to learn how to store the notes in Neon Postgres and design proper tables in Step 05, and later how row-level security keeps each company's data separate.
