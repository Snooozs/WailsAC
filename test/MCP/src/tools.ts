import { randomUUID } from "node:crypto";
import path from "node:path";
import { tmpdir } from "node:os";
import type { BridgeResult, BridgeSession } from "./session.js";
import { connectUrl, type Platform } from "./platform.js";
import type { LogTail } from "./logtail.js";

/**
 * The agent-facing surface.
 *
 * Split from index.ts so the behaviour is testable without an MCP transport. Two capabilities are
 * deliberately independent: launching, joining and reading the log work against a stock client,
 * while exec and state need the paired resource to be installed and running.
 */

const MAX_LUA_BYTES = 64 * 1024;
const MAX_CONSOLE_LINES = 500;

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
};

export type ToolDeps = {
  session: BridgeSession;
  platform: Platform;
  tail: LogTail;
  defaultEndpoint?: string;
};

function failure(error: string, detail?: string): { ok: false; error: string; detail?: string } {
  return detail === undefined ? { ok: false, error } : { ok: false, error, detail };
}

async function launchEndpoint(deps: ToolDeps, endpoint: unknown): Promise<unknown> {
  const target = typeof endpoint === "string" && endpoint.length > 0
    ? endpoint
    : deps.defaultEndpoint;
  if (!target) return failure("no_endpoint", "pass endpoint or set WAILS_MCP_ENDPOINT");
  let url: string;
  try {
    url = connectUrl(target);
  } catch (error) {
    return failure("invalid_endpoint", String(error));
  }
  try {
    await deps.platform.launch(url);
  } catch (error) {
    return failure("launch_failed", String(error));
  }
  return { ok: true, url };
}

async function runCommand(
  deps: ToolDeps,
  kind: "exec" | "state",
  body: string,
): Promise<BridgeResult | { ok: false; error: string }> {
  if (!deps.session.connected) return failure("bridge_not_connected");
  return deps.session.enqueue({ id: randomUUID(), kind, body });
}

export function createTools(deps: ToolDeps): ToolDefinition[] {
  return [
    {
      name: "fivem_launch",
      description:
        "Start the FiveM client and connect it to a server. Uses the configured default endpoint when none is given.",
      inputSchema: {
        type: "object",
        properties: { endpoint: { type: "string", description: "host:port, e.g. 127.0.0.1:30120" } },
      },
      handler: (args) => launchEndpoint(deps, args.endpoint),
    },
    {
      name: "fivem_join",
      description: "Connect an already running FiveM client to a server.",
      inputSchema: {
        type: "object",
        properties: { endpoint: { type: "string", description: "host:port" } },
        required: ["endpoint"],
      },
      handler: (args) => launchEndpoint(deps, args.endpoint),
    },
    {
      name: "fivem_status",
      description:
        "Whether the in-game bridge resource is connected, which client it belongs to, and whether the log is being followed.",
      inputSchema: { type: "object", properties: {} },
      handler: async () => ({
        bridgeConnected: deps.session.connected,
        client: deps.session.client,
        pendingCommands: deps.session.pendingCount,
        followingLog: deps.tail.following,
        // The file actually being followed, which is the newest one the tail resolved.
        logPath: deps.tail.path ?? (() => {
          try { return deps.platform.logPath(); } catch { return null; }
        })(),
      }),
    },
    {
      name: "fivem_exec",
      description:
        "Run a Lua snippet inside the game client and return its value. Requires the wails_testbridge resource.",
      inputSchema: {
        type: "object",
        properties: { lua: { type: "string", description: "Lua source; use `return` to get a value back" } },
        required: ["lua"],
      },
      handler: async (args) => {
        const lua = args.lua;
        if (typeof lua !== "string" || lua.length === 0) return failure("invalid_lua");
        if (Buffer.byteLength(lua, "utf8") > MAX_LUA_BYTES) return failure("lua_too_large");
        return runCommand(deps, "exec", lua);
      },
    },
    {
      name: "fivem_state",
      description:
        "Player id, coordinates, health, current vehicle and loaded resource count. Requires the wails_testbridge resource.",
      inputSchema: { type: "object", properties: {} },
      handler: async () => runCommand(deps, "state", ""),
    },
    {
      name: "fivem_console",
      description: "Recent CitizenFX.log lines from the game client, optionally filtered by a regular expression.",
      inputSchema: {
        type: "object",
        properties: {
          lines: { type: "number", description: `how many lines to return, max ${MAX_CONSOLE_LINES}` },
          pattern: { type: "string", description: "JavaScript regular expression source" },
        },
      },
      handler: async (args) => {
        const requested = typeof args.lines === "number" && Number.isFinite(args.lines)
          ? Math.max(1, Math.min(MAX_CONSOLE_LINES, Math.floor(args.lines)))
          : 100;
        if (args.pattern !== undefined) {
          if (typeof args.pattern !== "string") return failure("invalid_pattern");
          let pattern: RegExp;
          try {
            pattern = new RegExp(args.pattern);
          } catch (error) {
            return failure("invalid_pattern", String(error));
          }
          return { ok: true, lines: deps.tail.find(pattern, requested) };
        }
        return { ok: true, lines: deps.tail.lines(requested) };
      },
    },
    {
      name: "fivem_screenshot",
      description: "Capture the primary screen to a PNG file and return its path.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", description: "output file; defaults to a temp file" } },
      },
      handler: async (args) => {
        const target = typeof args.path === "string" && args.path.length > 0
          ? args.path
          : path.join(tmpdir(), `fivem-${Date.now()}.png`);
        try {
          await deps.platform.screenshot(target);
        } catch (error) {
          return failure("screenshot_failed", String(error));
        }
        return { ok: true, path: target };
      },
    },
  ];
}
