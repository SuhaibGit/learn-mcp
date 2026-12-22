# Step 01 notes: Hello, MCP server

Live server: https://learn-mcp-step-01.m-suhaib1906.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 0.25 · total 0.25 (under 15 minutes for setup and screenshots)
Defence video: not required for this step

## What I built and how to run it

This step is my first remote MCP server. It runs on Cloudflare Workers and serves `/mcp`.

The handler is created once with `createMcpHandler` from `agents/mcp/server`. Its factory builds a new `McpServer` for every request, so two requests never share one server object.

There are two tools:

- `greet` takes a name and returns a greeting.
- `get_time` takes an optional time zone and returns the current time.

I used `npm install`, `npm run typecheck` and `npm test` while building. `npm run dev` runs it locally, and `npx cf deploy` deploys it. I tested it with the MCP Inspector, then connected the live URL in Claude and ChatGPT.

## My decisions

- I used the free route: a free model in OpenCode to write the code, and the free plans of Cloudflare, Claude and ChatGPT to host and test it.
- I kept one handler at module level and a fresh server per request. If the server were created once at module level, concurrent requests could share it and mix up their replies.
- I named the Worker `learn-mcp-step-01` and used its own `workers.dev` URL.
- I tested the deployed server with the Inspector before opening Claude and ChatGPT.

## Practice

Practice:

## Reflection

- What I learned: I learned how to deploy a remote MCP server on Cloudflare Workers and connect it to Claude and ChatGPT as a custom connector and plugin.
- What was hard, and how I got past it: The Cloudflare sign-in and workers.dev subdomain setup, and finding the custom plugin in ChatGPT. I got past it by following the dashboard prompts and checking the Plugins page.
- What I will learn next on my own: How to design clearer tools, descriptions and schemas with Zod in Step 02.
