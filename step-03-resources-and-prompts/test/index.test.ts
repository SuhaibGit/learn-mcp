import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

const ENDPOINT = "https://example.com/mcp";
const PROTOCOL_VERSION = "2026-07-28";

const requestMeta = {
	"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": {
		name: "step-03-test",
		version: "1.0.0",
	},
};

interface RpcParams {
	name?: string;
	uri?: string;
	arguments?: Record<string, string | number>;
}

interface ToolContent {
	type: string;
	text?: string;
}

interface ToolResult<T> {
	result: {
		content?: Array<ToolContent>;
		structuredContent?: T;
		isError?: boolean;
	};
	error?: { code: number; message: string };
}

interface Note {
	id: string;
	title: string;
	body: string;
	createdAt: string;
	updatedAt: string;
}

interface NoteSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
}

interface ToolDefinition {
	name: string;
	description?: string;
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
	};
}

interface ResourceDefinition {
	uri: string;
	name: string;
	title?: string;
	description?: string;
	mimeType?: string;
}

interface ResourceTemplateDefinition {
	name: string;
	uriTemplate: string;
	title?: string;
	description?: string;
	mimeType?: string;
}

interface PromptDefinition {
	name: string;
	description?: string;
	arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

interface PromptResult {
	description?: string;
	messages: Array<{
		role: string;
		content: { type: string; text?: string };
	}>;
}

interface RpcError {
	code: number;
	message: string;
}

async function postRpcRaw<T>(
	method: string,
	params: RpcParams,
	options: { id?: number; name?: string } = {},
) {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"mcp-protocol-version": PROTOCOL_VERSION,
		"mcp-method": method,
	};
	if (options.name !== undefined) {
		headers["mcp-name"] = options.name;
	}

	const response = await exports.default.fetch(ENDPOINT, {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: options.id ?? 1,
			method,
			params: { ...params, _meta: requestMeta },
		}),
	});
	return { response, body: await response.json<T>() };
}

async function postRpc<T>(
	method: string,
	params: RpcParams,
	options: { id?: number; name?: string } = {},
) {
	const { response, body } = await postRpcRaw<T>(method, params, options);
	expect(response.status).toBe(200);
	return body;
}

async function callTool<T>(name: string, args: Record<string, string | number> = {}) {
	return postRpc<ToolResult<T>>("tools/call", { name, arguments: args }, { name });
}

it("lists the four notes tools with annotations", async () => {
	const body = await postRpc<{ result: { tools: Array<ToolDefinition> } }>("tools/list", {});
	const tools = new Map(body.result.tools.map((tool) => [tool.name, tool]));
	expect([...tools.keys()].sort()).toEqual([
		"create_note",
		"delete_note",
		"get_note",
		"list_notes",
	]);
	expect(tools.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
	expect(tools.get("get_note")?.annotations?.readOnlyHint).toBe(true);
	expect(tools.get("delete_note")?.annotations?.destructiveHint).toBe(true);
	expect(tools.get("create_note")?.annotations?.readOnlyHint).toBe(false);
});

it("creates, lists, gets and deletes a note through KV", async () => {
	const title = `Call with Ali ${crypto.randomUUID()}`;
	const created = await callTool<Note>("create_note", {
		title,
		body: "Wants a price list on Friday.",
	});
	const note = created.result.structuredContent;
	expect(created.result.isError).toBeUndefined();
	expect(note?.title).toBe(title);
	expect(note?.id).toBeTruthy();

	const listed = await callTool<{ notes: Array<NoteSummary>; count: number }>("list_notes", {
		limit: 100,
	});
	expect(listed.result.structuredContent?.notes.map((item) => item.id)).toContain(note?.id);

	const fetched = await callTool<Note>("get_note", { id: note?.id ?? "" });
	expect(fetched.result.structuredContent?.body).toBe("Wants a price list on Friday.");

	const deleted = await callTool<{ id: string; title: string; deleted: boolean }>("delete_note", {
		id: note?.id ?? "",
	});
	expect(deleted.result.structuredContent).toEqual({
		id: note?.id,
		title,
		deleted: true,
	});

	const missing = await callTool<Note>("get_note", { id: note?.id ?? "" });
	expect(missing.result.isError).toBe(true);
	expect(missing.result.content?.[0]?.text).toContain("Note not found");
});

it("returns a clear error when a note does not exist", async () => {
	const missing = await callTool<Note>("get_note", { id: "does-not-exist" });
	expect(missing.result.isError).toBe(true);
	expect(missing.result.content?.[0]?.text).toContain("list_notes");

	const deleted = await callTool<{ deleted: boolean }>("delete_note", {
		id: "does-not-exist",
	});
	expect(deleted.result.isError).toBe(true);
	expect(deleted.result.content?.[0]?.text).toContain("nothing was deleted");
});

it("rejects invalid input before touching KV", async () => {
	const badCreate = await callTool<Note>("create_note", { title: "   " });
	expect(badCreate.result?.isError === true || badCreate.error !== undefined).toBe(true);

	const badLimit = await callTool<{ notes: Array<NoteSummary> }>("list_notes", {
		limit: 500,
	});
	expect(badLimit.result?.isError === true || badLimit.error !== undefined).toBe(true);
});

it("keeps concurrent creates separate in KV", async () => {
	const titles = Array.from(
		{ length: 10 },
		(_, index) => `Concurrent note ${index + 1} ${crypto.randomUUID()}`,
	);
	const results = await Promise.all(
		titles.map(async (title, index) => {
			const body = await callTool<Note>("create_note", {
				title,
				body: `Body for note ${index + 1}`,
			});
			return body.result.structuredContent;
		}),
	);
	const ids = new Set<string>();
	for (const note of results) {
		expect(note).toBeDefined();
		if (note) {
			ids.add(note.id);
		}
	}
	expect(ids.size).toBe(10);

	const listed = await callTool<{ notes: Array<NoteSummary>; count: number }>("list_notes", {
		limit: 100,
	});
	const listedIds = new Set(listed.result.structuredContent?.notes.map((note) => note.id));
	for (const id of ids) {
		expect(listedIds.has(id)).toBe(true);
	}
});

it("lists each note as a resource and reads it back as markdown", async () => {
	const title = `Attach me ${crypto.randomUUID()}`;
	const created = await callTool<Note>("create_note", {
		title,
		body: "Renewal is due in March.",
	});
	const note = created.result.structuredContent;
	expect(note?.id).toBeTruthy();
	const uri = `note://${note?.id}`;

	const listed = await postRpc<{ result: { resources: Array<ResourceDefinition> } }>(
		"resources/list",
		{},
	);
	const resource = listed.result.resources.find((item) => item.uri === uri);
	expect(resource?.name).toBe(title);
	expect(resource?.mimeType).toBe("text/markdown");

	const templates = await postRpc<{
		result: { resourceTemplates: Array<ResourceTemplateDefinition> };
	}>("resources/templates/list", {});
	const template = templates.result.resourceTemplates.find(
		(item) => item.uriTemplate === "note://{id}",
	);
	expect(template?.name).toBe("note");

	const read = await postRpc<{
		result: { contents: Array<{ uri: string; mimeType: string; text?: string }> };
	}>("resources/read", { uri }, { name: uri });
	const content = read.result.contents[0];
	expect(content?.uri).toBe(uri);
	expect(content?.mimeType).toBe("text/markdown");
	expect(content?.text).toContain(title);
	expect(content?.text).toContain("Renewal is due in March.");

	await callTool("delete_note", { id: note?.id ?? "" });
	const afterDelete = await postRpc<{ result: { resources: Array<ResourceDefinition> } }>(
		"resources/list",
		{},
	);
	expect(afterDelete.result.resources.some((item) => item.uri === uri)).toBe(false);
});

it("returns a clear error when reading a missing note resource", async () => {
	const missingId = crypto.randomUUID();
	const { response, body } = await postRpcRaw<{ result?: unknown; error?: RpcError }>(
		"resources/read",
		{ uri: `note://${missingId}` },
		{ name: `note://${missingId}` },
	);
	const failed = response.status !== 200 || body.error !== undefined;
	expect(failed).toBe(true);
	if (body.error) {
		expect(body.error.message).toContain("Note not found");
		expect(body.error.message).toContain("list_notes");
	}
});

it("lists the summarize_notes prompt and fills in its optional tag", async () => {
	const prompts = await postRpc<{ result: { prompts: Array<PromptDefinition> } }>(
		"prompts/list",
		{},
	);
	const prompt = prompts.result.prompts.find((item) => item.name === "summarize_notes");
	expect(prompt?.description).toBeTruthy();
	const tagArgument = prompt?.arguments?.find((item) => item.name === "tag");
	expect(tagArgument).toBeDefined();
	expect(tagArgument?.required).toBeFalsy();

	const general = await postRpc<{ result: PromptResult }>(
		"prompts/get",
		{ name: "summarize_notes" },
		{ name: "summarize_notes" },
	);
	const generalText = general.result.messages[0]?.content.text ?? "";
	expect(generalText).toContain("saved account notes");
	expect(generalText).toContain("list_notes");
	expect(generalText).toContain("note://");

	const focused = await postRpc<{ result: PromptResult }>(
		"prompts/get",
		{
			name: "summarize_notes",
			arguments: { tag: "pricing" },
		},
		{ name: "summarize_notes" },
	);
	const focusedText = focused.result.messages[0]?.content.text ?? "";
	expect(focusedText).toContain('"pricing"');
	expect(focusedText).toContain("note://");
});
