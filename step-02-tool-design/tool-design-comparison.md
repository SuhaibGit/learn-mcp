# Bad vs good tool design

Compare `doStuff` in `docs/bad-tool-example.ts` with `create_note` in `src/index.ts`.

| | Bad: `doStuff` | Good: `create_note` |
| --- | --- | --- |
| Name | `doStuff` says nothing about notes, saving or customers. | `create_note` uses the word the user says ("note") and the action ("create"). |
| Description | Missing, so the model has only the name to go on. | Says when to use it (write down, add or save a note after a customer call) and what it needs. |
| Input schema | `data: z.any()` accepts anything, so bad calls are not caught. | Requires `title` (1 to 120 characters) and `body` (1 to 5000 characters) with descriptions for each field. |
| Output | One text string, no structure. | A text summary plus structured content (`id`, `title`, `body`, `createdAt`, `updatedAt`). |
| Annotations | None, so the host cannot tell it writes data. | `readOnlyHint: false`, `destructiveHint: false`, so the host knows it saves data but does not delete anything. |
| Errors | Whatever `String(data)` produces. | Validation errors from Zod and clear "notes store unavailable" messages. |

For a request like "Add a note that Ali at Karachi Foods wants a price list on Friday", the model can match `create_note`'s name and description to the request and fill in two clear fields. `doStuff` gives it no clue that the tool is about notes, and `data` gives it no shape to fill in, so it is less likely to pick the tool or pass the right arguments. The same idea applies to the other three tools: `list_notes`, `get_note` and `delete_note` each name one job and say when to use it.
