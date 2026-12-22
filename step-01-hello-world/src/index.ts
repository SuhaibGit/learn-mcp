import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Zod 4 schemas give each tool its TypeScript types, runtime validation and
// JSON Schema for the model. Inputs and outputs are wrapped in z.object().
const GreetInput = z.object({
	name: z.string().trim().min(1).max(100).describe("The name of the person to greet."),
});

const GreetOutput = z.object({
	greeting: z.string(),
});

const GetTimeInput = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.optional()
		.describe("IANA time zone name, such as Asia/Karachi or America/New_York. Defaults to UTC."),
});

const GetTimeOutput = z.object({
	timezone: z.string(),
	iso: z.string(),
	formatted: z.string(),
});

function isValidTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

// The factory runs for every request, so each call gets its own McpServer.
// No request data is kept at module scope.
function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet",
			description:
				"Return a friendly greeting for a named person. Use this when the user asks you to greet someone or say hello to a name.",
			inputSchema: GreetInput,
			outputSchema: GreetOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const output = { greeting: `Hello, ${name}!` };
			return {
				content: [{ type: "text", text: output.greeting }],
				structuredContent: output,
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get current time",
			description:
				'Return the current date and time, optionally in a given IANA time zone (for example Asia/Karachi). Use this for questions such as "what time is it in Lahore?".',
			inputSchema: GetTimeInput,
			outputSchema: GetTimeOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const zone = timezone ?? "UTC";
			if (!isValidTimeZone(zone)) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Unknown time zone "${zone}". Use an IANA name such as Asia/Karachi, America/New_York or UTC.`,
						},
					],
				};
			}
			const now = new Date();
			const formatted = new Intl.DateTimeFormat("en-US", {
				timeZone: zone,
				dateStyle: "full",
				timeStyle: "long",
			}).format(now);
			const output = {
				timezone: zone,
				iso: now.toISOString(),
				formatted,
			};
			return {
				content: [{ type: "text", text: `${formatted} (${zone})` }],
				structuredContent: output,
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
