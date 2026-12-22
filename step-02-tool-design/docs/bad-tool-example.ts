// Deliberately bad example for comparison with create_note in src/index.ts.
// This file is not imported by the server. It shows a vague name, no
// description, a loose schema, no structured output and no annotations.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNoteTool(server: McpServer) {
	server.registerTool(
		"doStuff",
		{
			inputSchema: z.object({ data: z.any() }),
		},
		async ({ data }) => ({
			content: [{ type: "text", text: String(data) }],
		}),
	);
}
