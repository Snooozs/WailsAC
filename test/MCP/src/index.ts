#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { BridgeSession } from "./session.js";
import { startBridge } from "./bridge.js";
import { createPlatform } from "./platform.js";
import { LogTail } from "./logtail.js";
import { createTools } from "./tools.js";

/**
 * Entry point. Refuses to start without an explicit development opt-in, because what it exposes is
 * arbitrary code execution inside the owner's game client.
 *
 * stdout belongs to the MCP transport - every diagnostic goes to stderr.
 */

function requireDevOptIn(): void {
  if (process.env.WAILS_MCP_DEV !== "1") {
    process.stderr.write(
      "refusing to start: set WAILS_MCP_DEV=1 to enable the FiveM test bridge.\n"
        + "It executes arbitrary Lua inside your game client and belongs on a test server only.\n",
    );
    process.exit(1);
  }
}

async function main(): Promise<void> {
  requireDevOptIn();

  const token = process.env.WAILS_MCP_TOKEN ?? randomBytes(24).toString("hex");
  if (!process.env.WAILS_MCP_TOKEN) {
    process.stderr.write(`generated bridge token: ${token}\nset wails_testbridge_token to this value.\n`);
  }

  const session = new BridgeSession();
  const platform = createPlatform();
  // Re-resolved on every poll: FiveM writes a new log file per launch, so the target changes
  // while this process stays up.
  const resolveLogPath = (): string | null => {
    if (process.env.WAILS_MCP_LOG) return process.env.WAILS_MCP_LOG;
    try {
      return platform.logPath();
    } catch {
      return null;
    }
  };
  const tail = new LogTail(resolveLogPath);
  const initialLogPath = resolveLogPath();
  if (initialLogPath !== null) {
    tail.start();
    process.stderr.write("following client log " + initialLogPath + "\n");
  } else {
    process.stderr.write("client log not resolved on this platform; fivem_console will stay empty.\n");
  }

  const port = Number(process.env.WAILS_MCP_PORT ?? 0);
  const bridge = await startBridge({ session, token, port: Number.isFinite(port) ? port : 0 });
  process.stderr.write(`bridge listening on http://127.0.0.1:${bridge.port}\n`);

  const tools = createTools({
    session,
    platform,
    tail,
    defaultEndpoint: process.env.WAILS_MCP_ENDPOINT,
  });

  const server = new Server(
    { name: "fivem-test-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = tools.find((entry) => entry.name === request.params.name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: "unknown_tool" }) }],
      };
    }
    const result = await tool.handler((request.params.arguments ?? {}) as Record<string, unknown>);
    return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
  });

  const shutdown = async () => {
    tail.stop();
    await bridge.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  process.stderr.write(`fivem-test-mcp failed to start: ${String(error)}\n`);
  process.exit(1);
});
