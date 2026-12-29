import { createMcpHandler } from "agents/mcp/server";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { env as workerEnv } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { createAuth, type WorkerEnv } from "./auth.ts";
import { consentPage, signInPage } from "./pages.ts";
import {
	forbidden,
	getBearerToken,
	isAdmin,
	noteKey,
	notePrefix,
	resolveTenant,
	unauthorized,
	type TenantContext,
} from "./tenant.ts";

// Notes live in Workers KV. Every key is scoped by company and user so one tenant
// can never read another tenant's data.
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

const ListCompanyMembersInput = z.object({});

const CompanyMemberSchema = z.object({
	userId: z.string(),
	name: z.string().nullable(),
	email: z.string().nullable(),
	role: z.string(),
	createdAt: z.string(),
});

const ListCompanyMembersOutput = z.object({
	companyId: z.string(),
	members: z.array(CompanyMemberSchema),
	count: z.number().int(),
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

type AuthLike = ReturnType<typeof createAuth>;

type ToolExtra = {
	tenant?: TenantContext;
	auth?: AuthLike;
};

function errorResult(message: string) {
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: message }],
	};
}

function requireTenant(extra: ToolExtra | undefined): TenantContext {
	const tenant = extra?.tenant;
	if (!tenant) {
		throw unauthorized("Missing authenticated tenant context. Connect with a valid access token.");
	}
	return tenant;
}

function requireAuth(extra: ToolExtra | undefined): AuthLike {
	const auth = extra?.auth;
	if (!auth) {
		throw new Error("Missing auth context for this request.");
	}
	return auth;
}

async function readNote(tenant: TenantContext, id: string): Promise<Note | null> {
	const raw: unknown = await workerEnv.NOTES.get(noteKey(tenant.orgId, tenant.userId, id), "json");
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
function createServer(ctx: { authInfo?: { extra?: Record<string, unknown> } }): McpServer {
	const extra = (ctx.authInfo?.extra ?? undefined) as ToolExtra | undefined;
	const server = new McpServer({
		name: "learn-mcp-step-04",
		version: "1.0.0",
	});

	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"List the signed-in user's saved account notes and reminders, newest first, without their full text. Use this when the user asks what notes or reminders exist, wants to see recent ones, or needs an id before reading or deleting it.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ limit }) => {
			try {
				const tenant = requireTenant(extra);
				const listed = await workerEnv.NOTES.list({
					prefix: notePrefix(tenant.orgId, tenant.userId),
					limit,
				});
				const notes: Array<Note> = [];
				for (const key of listed.keys) {
					const id = key.name.slice(notePrefix(tenant.orgId, tenant.userId).length);
					const note = await readNote(tenant, id);
					if (note) {
						notes.push(note);
					}
				}
				notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
				const summaries = notes.slice(0, limit).map(toSummary);
				const text =
					summaries.length === 0
						? "No notes found for this account yet. Use create_note to save your first reminder or follow-up."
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
					error instanceof Error
						? error.message
						: "Could not list notes right now because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"get_note",
		{
			title: "Get note",
			description:
				"Read one saved account note or reminder in full by its id for the signed-in user. Use this after list_notes, or when the user gives a note id, to get its title, body and dates.",
			inputSchema: GetNoteInput,
			outputSchema: NoteSchema,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ id }) => {
			try {
				const tenant = requireTenant(extra);
				const note = await readNote(tenant, id);
				if (!note) {
					return errorResult(
						`Note not found: no note has id "${id}" for this signed-in user. Call list_notes to see the saved notes and their ids.`,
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
					error instanceof Error
						? error.message
						: "Could not read that note right now because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"create_note",
		{
			title: "Create note",
			description:
				"Save a new account note or reminder for the signed-in user. Use this when the user asks to write down, add, save or note something, such as a reminder or a follow-up after a customer call. Requires a short title and the full note text.",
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
			try {
				const tenant = requireTenant(extra);
				const note: Note = {
					id: crypto.randomUUID(),
					title,
					body,
					createdAt: now,
					updatedAt: now,
				};
				await workerEnv.NOTES.put(
					noteKey(tenant.orgId, tenant.userId, note.id),
					JSON.stringify(note),
				);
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
					error instanceof Error
						? error.message
						: "Could not save the note because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"delete_note",
		{
			title: "Delete note",
			description:
				"Permanently delete a saved account note or reminder by its id for the signed-in user. Use this only when the user explicitly asks to delete or remove a note. This cannot be undone, so confirm the id first with list_notes if needed.",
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
				const tenant = requireTenant(extra);
				const note = await readNote(tenant, id);
				if (!note) {
					return errorResult(
						`Note not found: no note has id "${id}" for this signed-in user, so nothing was deleted. Call list_notes to see the saved notes and their ids.`,
					);
				}
				await workerEnv.NOTES.delete(noteKey(tenant.orgId, tenant.userId, id));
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
					error instanceof Error
						? error.message
						: "Could not delete the note because the notes store was unavailable. Try again.",
				);
			}
		},
	);

	server.registerTool(
		"list_company_members",
		{
			title: "List company members",
			description:
				"List the members of the signed-in user's active company, including their roles. Admin-only: use this when an admin asks who is in their company or needs to review member roles.",
			inputSchema: ListCompanyMembersInput,
			outputSchema: ListCompanyMembersOutput,
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async () => {
			try {
				const tenant = requireTenant(extra);
				if (!isAdmin(tenant.role)) {
					// Clear 403-style error: the caller is signed in but not allowed.
					return errorResult(
						"Forbidden: only company admins can list company members. Your role does not allow this action.",
					);
				}
				const auth = requireAuth(extra);
				const ctx = await auth.$context;
				const members = await ctx.adapter.findMany<{
					id: string;
					userId: string;
					role: string;
					createdAt: Date | string;
				}>({
					model: "member",
					where: [{ field: "organizationId", value: tenant.orgId }],
				});

				const rows: Array<z.infer<typeof CompanyMemberSchema>> = [];
				for (const member of members) {
					const user = await ctx.adapter.findOne<{ id: string; name?: string | null; email?: string | null }>({
						model: "user",
						where: [{ field: "id", value: member.userId }],
					});
					rows.push({
						userId: member.userId,
						name: user?.name ?? null,
						email: user?.email ?? null,
						role: member.role,
						createdAt:
							member.createdAt instanceof Date
								? member.createdAt.toISOString()
								: String(member.createdAt),
					});
				}

				return {
					content: [
						{
							type: "text",
							text:
								rows.length === 0
									? `No members found for company ${tenant.orgId}.`
									: `Company ${tenant.orgId} has ${rows.length} member${rows.length === 1 ? "" : "s"}:\n${rows
											.map((m) => `- ${m.name ?? m.email ?? m.userId} (${m.role})`)
											.join("\n")}`,
						},
					],
					structuredContent: {
						companyId: tenant.orgId,
						members: rows,
						count: rows.length,
					},
				};
			} catch (error) {
				console.error("list_company_members failed", error);
				return errorResult(
					error instanceof Error
						? error.message
						: "Could not list company members right now because the auth store was unavailable. Try again.",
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
					const tenant = requireTenant(extra);
					const listed = await workerEnv.NOTES.list({
						prefix: notePrefix(tenant.orgId, tenant.userId),
					});
					const notes: Array<Note> = [];
					for (const key of listed.keys) {
						const note = await readNote(
							tenant,
							key.name.slice(notePrefix(tenant.orgId, tenant.userId).length),
						);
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
			const tenant = requireTenant(extra);
			const noteId = String(id);
			const note = await readNote(tenant, noteId);
			if (!note) {
				throw new ResourceNotFoundError(
					uri.href,
					`Note not found: no note has id "${noteId}" for this signed-in user. Call list_notes to see the saved notes and their ids.`,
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

	// Prompts are picked by the user, not the model.
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize notes",
			description:
				"Ask the model to summarize the signed-in user's saved account notes, optionally focusing on one tag or topic. The model reads the notes with the notes tools or note:// resources.",
			argsSchema: SummarizeNotesInput,
		},
		({ tag }) => {
			const text = [
				`Summarize our saved account notes${tag ? ` about or tagged "${tag}"` : ""}.`,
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
const mcpHandler = createMcpHandler(createServer, { legacy: "reject" });

function isMcpPath(pathname: string): boolean {
	return pathname === "/mcp" || pathname === "/mcp/";
}

export default {
	async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const auth = createAuth(env, url);

		// Public sign-in / consent pages used by the OAuth flow.
		if (request.method === "GET" && (url.pathname === "/sign-in" || url.pathname === "/sign-in/")) {
			return signInPage();
		}
		if (request.method === "GET" && (url.pathname === "/consent" || url.pathname === "/consent/")) {
			return consentPage();
		}

		// Better Auth endpoints (OAuth, discovery, sign-in, org, etc.).
		if (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/")) {
			return auth.handler(request);
		}
		// Also serve well-known OAuth discovery paths that Better Auth exposes outside /api/auth.
		if (url.pathname.startsWith("/.well-known/")) {
			return auth.handler(request);
		}

		if (!isMcpPath(url.pathname)) {
			return new Response("Not found", { status: 404 });
		}

		// Protect /mcp: require a valid, audience-bound access token, return 401 + discovery
		// metadata when missing/invalid, and pass verified claims to the handler.
		const resource = `${(env.BETTER_AUTH_URL || url.origin).replace(/\/$/, "")}/mcp`;
		const protectedHandler = requireMcpAuth(
			auth,
			async (authedRequest: Request, claims: JWTPayload) => {
				const tenant = await resolveTenant(auth, claims);
				const token = getBearerToken(authedRequest);
				if (!token) {
					throw unauthorized("Missing bearer token.");
				}
				return mcpHandler.fetch(authedRequest, {
					authInfo: {
						token,
						clientId: String(claims.azp ?? claims.client_id ?? "unknown"),
						scopes:
							typeof claims.scope === "string"
								? claims.scope.split(" ").filter(Boolean)
								: [],
						expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
						resource: new URL(resource),
						extra: {
							tenant,
							auth,
						},
					},
				});
			},
			{ resource },
		);

		return protectedHandler(request);
	},
} satisfies ExportedHandler<WorkerEnv>;
