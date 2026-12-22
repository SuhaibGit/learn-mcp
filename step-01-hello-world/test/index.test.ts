import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

const ENDPOINT = "https://example.com/mcp";
const PROTOCOL_VERSION = "2026-07-28";

const requestMeta = {
	"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
	"io.modelcontextprotocol/clientCapabilities": {},
	"io.modelcontextprotocol/clientInfo": {
		name: "step-01-test",
		version: "1.0.0",
	},
};

interface RpcParams {
	name?: string;
	arguments?: Record<string, string>;
}

interface GreetResult {
	result: {
		structuredContent: { greeting: string };
	};
}

async function postRpc(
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
	expect(response.status).toBe(200);
	return response;
}

it("lists the greet and get_time tools", async () => {
	const response = await postRpc("tools/list", {});
	const body = await response.json<{
		result: { tools: Array<{ name: string }> };
	}>();
	expect(body.result.tools.map((tool) => tool.name).sort()).toEqual([
		"get_time",
		"greet",
	]);
});

it("keeps each concurrent greet response separate", async () => {
	const names = Array.from({ length: 20 }, (_, index) => `User ${index + 1}`);

	const responses = await Promise.all(
		names.map(async (name, index) => {
			const response = await postRpc(
				"tools/call",
				{ name: "greet", arguments: { name } },
				{ id: index + 1, name: "greet" },
			);
			return response.json<GreetResult>();
		}),
	);

	responses.forEach((body, index) => {
		expect(body.result.structuredContent.greeting).toBe(
			`Hello, ${names[index]}!`,
		);
	});
});
