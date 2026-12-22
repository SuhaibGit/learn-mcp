# Step 03 notes: Resources and Prompts

Live server: https://learn-mcp-step-03.m-suhaib1906.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 1 · total 1
Defence video: not required for this step

## What I built and how to run it

This step kept the step 02 notes tools and added the other two MCP primitives to the same server:

- **Resources:** every saved note is now listed as a read-only resource under the `note://{id}` resource template. `resources/list` returns the saved notes, newest first, and `resources/read` returns a note as markdown (title, body and saved dates). Reading a missing note returns a clear "Note not found" error that points to `list_notes`.
- **Prompt:** one prompt named `summarize_notes` with an optional `tag` argument. Picking it returns a user message that tells the model to use `list_notes` and `get_note` (or the `note://` template) to summarize the notes, say so if nothing matches the tag, group the points by customer or theme, and call out follow-ups.
- **List-changed notifications:** after a note is created or deleted, the server calls `handler.notify.resourcesChanged()` so clients listening for resource list changes are told the list changed.

I copied step 02 into `step-03-resources-and-prompts/` following "Copying a step" in AGENTS.md. The Worker is `learn-mcp-step-03` with its own KV namespace `learn-mcp-step-03-notes` (bound as `NOTES` in `cloudflare.config.ts`), so steps 01 and 02 keep working separately.

Commands I ran inside `step-03-resources-and-prompts/`: `npm install`, `npm run typecheck`, `npx vp lint`, `npm test`, `npm run dev`, and `npx cf deploy`. The automated tests cover the tools, resource list/read, missing resource error and the prompt with and without a tag.

## My decisions

- I kept all four notes tools. The same data is reachable all three ways, because not every client shows resources or prompts the same way and tools are the fallback that works everywhere.
- I exposed notes as a resource template `note://{id}` instead of one static resource per note, because notes are created and deleted at runtime and a template lets a client read any note by its id as well as list the ones that exist.
- `resources/list` uses the note's title as the resource name, the saved time as the description, and `text/markdown` as the type. `resources/read` formats the same note as markdown so it reads well when attached to a chat.
- The `summarize_notes` prompt does not run the summary on the server. It returns a message template for the client to put in the chat, and the model then calls the notes tools or reads the resources. Notes do not have a `tag` field yet, so the tag is a topic focus the model checks against titles and text.
- The list-changed notification only reaches clients with an open `subscriptions/listen` stream on the same handler instance (the same Worker isolate), because `handler.notify` is an in-memory event bus for that instance. In a stateless Worker, the request that creates a note can run on a different isolate from the open listener, so the notification is not guaranteed to arrive across isolates. That is fine for this step because the host can call `resources/list` again whenever the user opens the attach menu, and tools remain the reliable path. A cluster-wide push would need Durable Objects or a shared pub/sub, which come in later steps.
- To watch the notification locally, I held a `subscriptions/listen` request open against `npm run dev` with `notifications: { resourcesListChanged: true }` and called `create_note` from a second request while it was open. The stream answered with `notifications/subscriptions/acknowledged` and then `notifications/resources/list_changed`.
- Modern protocol requests need the `Mcp-Method` header, and `tools/call`, `resources/read` and `prompts/get` also need `Mcp-Name` (the tool name, resource URI or prompt name). My first tests got a 400 from a missing `Mcp-Name`, which the error message explained clearly.
- I checked the live server with curl and the MCP Inspector CLI: `resources/templates/list` shows `note://{id}`, `resources/list` and `resources/read` return the saved note, and `prompts/list` and `prompts/get` return `summarize_notes` with its optional `tag` argument.
- I left note text as data, not instructions. A saved note can contain any text a customer wrote, so the server returns it as resource content and never treats it as a command.

## Prompts vs skills over MCP

MCP prompts are still in the spec and not removed, but few servers use them and MCP's maintainers say they have mostly fallen out of use. A prompt is chosen by the **user** from a menu or slash command, so the client has to remember to show it, and the client has to render and send its messages before the model can act.

A skill served over MCP (step 10) is different: it is a `skill://` resource that the **model** loads when it decides the task needs it, from the skill's description, without the user picking it in a menu. Skills also work across more clients because they travel as resource content the model reads, rather than relying on each host's prompt UI; and the server can update a skill without changing the client. So for reusable procedures, a skill is the better fit today, while `summarize_notes` stays a small prompt because this step is teaching the prompt primitive.

## Tool, resource or prompt?

Reviewing every feature in the server:

- `list_notes` is a **tool** because the model decides when it needs to see what notes exist, for example before reading, summarizing or deleting one.
- `get_note` is a **tool** because the model calls it on demand when it needs the full text of a note by id, and it returns a short text summary plus structured content. The `note://` resource holds the same text, so `get_note` could eventually be seen as a duplicate; I kept it because resources are controlled by the app or user and the model cannot rely on reading one itself.
- `create_note` is a **tool** because it is an action the model takes with user input, it changes stored data, and it is not read-only.
- `delete_note` is a **tool** because it is a destructive action with a confirmation-friendly annotation, which a resource must never be.
- Each saved note at `note://{id}` is a **resource** because it is read-only data at a stable address that the user or app chooses to attach to the conversation.
- `summarize_notes` is a **prompt** because it is a ready-made task the user starts on purpose, with an optional argument, rather than something the model should run by itself.
- `resources/list` and `resources/list_changed` are part of the resource capability, not separate features.

Nothing needs to move right now. If anything, a future search feature ("find notes mentioning Karachi") should be a new tool, because the model picks the search word at the moment it searches; a `note://search/{word}` template would be the wrong primitive.

## Client support

In Claude web the connector loaded and `create_note` worked. I ran `summarize_notes` from + → Plugins → Summarize notes, typed `pricing` in the tag box and sent it, and Claude replied with a summary of the pricing notes. Claude web didn't show resources in the + menu or when I tried typing @, so I couldn't attach the note there.

In ChatGPT it worked as a custom connector: it created a note called "ChatGPT test" and then listed my saved notes. I didn't see resources or prompts in the ChatGPT UI either.

So I checked the resources with the MCP Inspector. The Resources tab showed both notes and the `note://{id}` template, and opening "Pricing follow-up" returned the note text as markdown. The prompts tab had `summarize_notes` with the optional tag argument. Screenshots: `claude.png`, `chatgpt.png` and `Inspector.png`.

## Reflection

- What I learned: I learned the three MCP primitives and who controls each one: the model picks tools, the app or user attaches resources, and the user picks prompts, and I learned how resources and prompts are registered beside tools on the same server.
- What was hard, and how I got past it: Getting the modern protocol headers right for `resources/read`, `prompts/get` and `subscriptions/listen`, and checking that a create note really produced a list-changed event in the listen stream. I got past it by reading the SDK's error messages, using `Mcp-Name` when required, and holding a local listen stream open with curl while creating a note.
- What I will learn next on my own: How sign-in and per-user notes work with Better Auth and D1 in step 04, and how skills over MCP replace prompts for reusable procedures in step 10.
