# Step 02 notes: Designing Good Tools

Live server: https://learn-mcp-step-02.m-suhaib1906.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 0.5 · total 0.5
Defence video: not required for this step

## What I built and how to run it

This step replaced the demo `greet` and `get_time` tools with a small notes toolset backed by Cloudflare Workers KV.

The Worker is `learn-mcp-step-02`, deployed with its own KV namespace `learn-mcp-step-02-notes` (bound as `NOTES` in `cloudflare.config.ts`). Notes are stored under keys prefixed with `note:`, so the namespace stays tidy and every copy of the Worker can read the same data.

There are four tools:

- `list_notes` lists saved notes (newest first, without their full text). Read-only.
- `get_note` reads one note in full by its `id`. Read-only.
- `create_note` saves a new note with a short `title` (up to 120 characters) and `body` (up to 5000 characters).
- `delete_note` permanently deletes a note by its `id`. Marked destructive.

Commands I ran inside `step-02-tool-design/`: `npm install`, `npm run typecheck`, `npm test`, `npm run dev`, and `npx cf deploy`. I checked the local and live server with the MCP Inspector, then connected the live URL in Claude and ChatGPT.

## My decisions

- Notes live in KV instead of Worker memory. A Worker can run many copies at once, and memory is lost between requests, so a note saved in memory would disappear or only exist on one copy. KV is shared and survives restarts.
- Each tool has a tight Zod input schema (required fields, string length limits, `limit` between 1 and 100) and a description that tells the model when to use it.
- Each tool returns a short readable text summary plus `structuredContent` for clients that want structured data.
- Read tools are marked `readOnlyHint: true` and `delete_note` is marked `destructiveHint: true`, so hosts know which calls are safe and which change or remove data.
- Errors are returned as useful text (`isError: true`) with a next step, such as calling `list_notes` to find the right id, instead of throwing an opaque failure.
- The first ChatGPT test used "Add a reminder…", and ChatGPT used its own built-in reminder feature instead of `create_note`. I added "note or reminder" to the tool descriptions and changed the test prompts to talk about saving a note, so the model matches the notes tools.
- I kept a deliberately bad example (`docs/bad-tool-example.ts`) next to the good one and compared them in `tool-design-comparison.md`.

## Practice

Practice:

## Reflection

- What I learned: I learned how to describe tools for a model, using clear names, descriptions, input schemas, structured output and annotations, and how to store shared data in Workers KV.
- What was hard, and how I got past it: Making the tools return both a readable summary and structured content, and keeping errors helpful instead of confusing. I got past it by testing each tool with the Inspector and the automated tests.
- What I will learn next on my own: How to add richer output and more complex tool sets in the next steps, and how to choose good tool boundaries.
