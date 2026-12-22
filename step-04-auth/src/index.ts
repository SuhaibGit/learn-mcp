import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

// Notes live in Workers KV, so every copy of the Worker can read them and they
// survive between requests. Keys are prefixed to keep the namespace tidy.
const NOTE_PREFIX = "note:";

const NoteSchema = z.object({
	id: z.string(),
	title: z.string(),
	body: z.string(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

const NoteSummarySchema = z.object({
	id: z.string(),
	title: z.string(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

const ListNotesInput = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(100)
		.default(50)
		.describe("Maximum number of notes to return, from 1 to 100. Defaults to 50."),
});

const ListNotesOutput = z.object({
	notes: z.array(NoteSummarySchema),
	count: z.number().int(),
});

const GetNoteInput = z.object({
	id: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The id of the note to read, as returned by list_notes or create_note."),
});

const CreateNoteInput = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(120)
		.describe("A short title for the note, such as a customer name and topic."),
	body: z.string().trim().min(1).max(5000).describe("The full text of the note to save."),
});

const DeleteNoteInput = z.object({
	id: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The id of the note to delete, as returned by list_notes."),
});

const DeleteNoteOutput = z.object({
	id: z.string(),
	title: z.string(),
	deleted: z.boolean(),
});

const SummarizeNotesInput = z.object({
	tag: z
		.string()
		.trim()
		.min(1)
		.max(60)
		.optional()
		.describe("Optional tag or topic to focus the summary on, such as a customer or product name."),
});

type Note = z.infer<typeof NoteSchema>;

function errorResult(message: string) {
	return {
		isError: true,
		content: [{ type: "text" as const, text: message }],
	};
}

async function readNote(id: string): Promise<Note | null> {
	const raw: unknown = await env.NOTES.get(`${NOTE_PREFIX}${id}`, "json");
	const parsed = NoteSchema.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

function toSummary(note: Note) {
	return {
		id: note.id,
		title: note.title,
		createdAt: note.createdAt,
		updatedAt: note.updatedAt,
	};
}

function noteUri(id: string) {
	return `note://${id}`;
}

function noteAsMarkdown(note: Note) {
	const updated = note.updatedAt === note.createdAt ? "" : `, updated ${note.updatedAt}`;
	return `# ${note.title}\n\n${note.body}\n\n_Saved ${note.createdAt}${updated}._\n`;
}

const READ_ONLY_ANNOTATIONS = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

// The factory runs for every request, so each call gets its own McpServer.
// Notes are kept in KV, never in module scope.
function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-03",
		version: "1.0.0",
	});

	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List saved account notes and reminders, newest first, without their full text. Use this when the user asks what notes or reminders exist, wants to see recent ones, or needs an id before reading or deleting it.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ limit }) => {
			try {
				const listed = await env.NOTES.list({
					prefix: NOTE_PREFIX,
					limit,
				});
				const notes: Array<Note> = [];
				for (const key of listed.keys) {
					const id = key.name.slice(NOTE_PREFIX.length);
					const note = await readNote(id);
					if (note) {
						notes.push(note);
					}
				}
				notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
				const summaries = notes.slice(0, limit).map(toSummary);
				const text =
					summaries.length === 0
						? "No notes saved yet. Use create_note to add one."
						: `Found ${summaries.length} note${summaries.length === 1 ? "" : "s"}:\n${summaries
								.map((note) => `- ${note.id}: ${note.title} (${note.createdAt})`)
								.join("\n")}`;
				return {
					content: [{ type: "text", text }],
					structuredContent: {
						notes: summaries,
						count: summaries.length,
					},
				};
			} catch (error) {
				console.error("list_notes failed", error);
				return errorResult(
					"Could not list notes right now because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Get note",
			description:
				"Read one saved account note or reminder in full by its id. Use this after list_notes, or when the user gives a note id, to get its title, body and dates.",
			inputSchema: GetNoteInput,
			outputSchema: NoteSchema,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ id }) => {
			try {
				const note = await readNote(id);
				if (!note) {
					return errorResult(
						`Note not found: no note has id "${id}". Call list_notes to see the saved notes and their ids.`,
					);
				}
				return {
					content: [
						{
							type: "text",
							text: `${note.title}\n\n${note.body}\n\n(note ${note.id}, created ${note.createdAt})`,
						},
					],
					structuredContent: note,
				};
			} catch (error) {
				console.error("get_note failed", error);
				return errorResult(
					"Could not read that note right now because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"create_note",
		{
			title: "Create note",
			description:
				"Save a new account note or reminder. Use this when the user asks to write down, add, save or note something, such as a reminder or a follow-up after a customer call. Requires a short title and the full note text.",
			inputSchema: CreateNoteInput,
			outputSchema: NoteSchema,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ title, body }) => {
			const now = new Date().toISOString();
			const note: Note = {
				id: crypto.randomUUID(),
				title,
				body,
				createdAt: now,
				updatedAt: now,
			};
			try {
				await env.NOTES.put(`${NOTE_PREFIX}${note.id}`, JSON.stringify(note));
				// Tell any clients with an open subscriptions/listen stream on this
				// handler instance that the resource list changed.
				handler.notify.resourcesChanged();
				return {
					content: [
						{
							type: "text",
							text: `Created note "${note.title}" with id ${note.id}.`,
						},
					],
					structuredContent: note,
				};
			} catch (error) {
				console.error("create_note failed", error);
				return errorResult(
					"Could not save the note because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete note",
			description:
				"Permanently delete a saved account note or reminder by its id. Use this only when the user explicitly asks to delete or remove a note. This cannot be undone, so confirm the id first with list_notes if needed.",
			inputSchema: DeleteNoteInput,
			outputSchema: DeleteNoteOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			try {
				const note = await readNote(id);
				if (!note) {
					return errorResult(
						`Note not found: no note has id "${id}", so nothing was deleted. Call list_notes to see the saved notes and their ids.`,
					);
				}
				await env.NOTES.delete(`${NOTE_PREFIX}${id}`);
				handler.notify.resourcesChanged();
				return {
					content: [
						{
							type: "text",
							text: `Deleted note "${note.title}" with id ${id}.`,
						},
					],
					structuredContent: {
						id,
						title: note.title,
						deleted: true,
					},
				};
			} catch (error) {
				console.error("delete_note failed", error);
				return errorResult(
					"Could not delete the note because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	// The same notes, exposed as read-only resources. The app or user decides
	// when to attach a note; the model does not browse resources by itself.
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			list: async () => {
				try {
					const listed = await env.NOTES.list({ prefix: NOTE_PREFIX });
					const notes: Array<Note> = [];
					for (const key of listed.keys) {
						const note = await readNote(key.name.slice(NOTE_PREFIX.length));
						if (note) {
							notes.push(note);
						}
					}
					notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
					return {
						resources: notes.map((note) => ({
							uri: noteUri(note.id),
							name: note.title,
							title: note.title,
							description: `Saved note from ${note.createdAt}`,
							mimeType: "text/markdown",
						})),
					};
				} catch (error) {
					console.error("resources/list failed", error);
					return { resources: [] };
				}
			},
		}),
		{
			title: "Account note",
			description: "A saved account note, readable as markdown at note://{id}.",
			mimeType: "text/markdown",
		},
		async (uri, { id }) => {
			const noteId = String(id);
			const note = await readNote(noteId);
			if (!note) {
				throw new ResourceNotFoundError(
					uri.href,
					`Note not found: no note has id "${noteId}". Call list_notes to see the saved notes and their ids.`,
				);
			}
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						text: noteAsMarkdown(note),
					},
				],
			};
		},
	);

	// Prompts are picked by the user, not the model. This one is a message
	// template that tells the model which tools and resources to use.
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize notes",
			description:
				"Ask the model to summarize the saved account notes, optionally focusing on one tag or topic. The model reads the notes with the notes tools or note:// resources.",
			argsSchema: SummarizeNotesInput,
		},
		({ tag }) => {
			const focus = tag ? `about or tagged "${tag}"` : "";
			const text = [
				`Summarize our saved account notes${tag ? ` ${focus}` : ""}.`,
				"Start with list_notes to see what exists, then read the relevant notes with get_note or the note:// resource template.",
				tag
					? `If no notes match "${tag}", say so instead of guessing.`
					: "If no notes are saved, say so.",
				"Group the main points by customer or theme, mention each note's title, and call out open follow-ups.",
			].join(" ");
			return {
				messages: [
					{
						role: "user",
						content: { type: "text", text },
					},
				],
			};
		},
	);

	return server;
}

// Created once at module level. It holds no request data; the factory builds a
// fresh MCP server for every request.
const handler = createMcpHandler(createServer);

export default {
	fetch(request, env, ctx) {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler;
