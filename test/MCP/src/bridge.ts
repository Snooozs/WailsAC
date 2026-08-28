import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { BridgeResult, BridgeSession, ClientInfo } from "./session.js";

/**
 * The loopback half of the bridge.
 *
 * The game client cannot open a socket from Lua, but its NUI page can `fetch()` localhost. So the
 * agent side listens and the game side polls. Everything here is deliberately small: three routes,
 * a constant-time token check, and a hard body cap.
 *
 * This process accepts code to run inside the owner's game client. It binds to 127.0.0.1 and
 * nothing else, and every request must carry the shared token.
 */

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_POLL_TIMEOUT_MS = 20_000;
const LOOPBACK = "127.0.0.1";

export type BridgeOptions = {
  session: BridgeSession;
  token: string;
  port?: number;
  pollTimeoutMs?: number;
};

export type RunningBridge = {
  port: number;
  address: string;
  close: () => Promise<void>;
};

function tokenMatches(presented: string | undefined, expected: string): boolean {
  if (typeof presented !== "string") return false;
  const left = Buffer.from(presented, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function validHello(value: unknown): value is Omit<ClientInfo, "at"> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.serverId === "number"
    && Number.isInteger(candidate.serverId)
    && typeof candidate.endpoint === "string"
    && candidate.endpoint.length <= 128;
}

function validResult(value: unknown): value is BridgeResult {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.ok === true) return true;
  return candidate.ok === false && typeof candidate.error === "string";
}

export async function startBridge(options: BridgeOptions): Promise<RunningBridge> {
  const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;

  const server = createServer((request, response) => {
    void (async () => {
      if (process.env.WAILS_MCP_TRACE === "1") {
        response.on("finish", () => {
          process.stderr.write("[trace] " + request.method + " " + request.url + " -> " + response.statusCode + String.fromCharCode(10));
        });
      }
      if (!tokenMatches(request.headers["x-wails-bridge-token"] as string | undefined, options.token)) {
        send(response, 403, { error: "forbidden" });
        return;
      }
      const url = new URL(request.url ?? "/", `http://${LOOPBACK}`);

      if (request.method === "GET" && url.pathname === "/commands") {
        const command = await options.session.take(pollTimeoutMs);
        if (!command) {
          send(response, 204);
          return;
        }
        send(response, 200, command);
        return;
      }

      if (request.method === "POST" && url.pathname === "/hello") {
        const raw = await readBody(request);
        if (raw === null) {
          send(response, 413, { error: "too_large" });
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          send(response, 400, { error: "invalid_body" });
          return;
        }
        if (!validHello(parsed)) {
          send(response, 400, { error: "invalid_body" });
          return;
        }
        options.session.noteHello({ ...parsed, at: Date.now() });
        send(response, 204);
        return;
      }

      if (request.method === "POST" && url.pathname === "/result") {
        const raw = await readBody(request);
        if (raw === null) {
          send(response, 413, { error: "too_large" });
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          send(response, 400, { error: "invalid_body" });
          return;
        }
        const candidate = parsed as { id?: unknown; result?: unknown };
        if (typeof candidate.id !== "string" || !validResult(candidate.result)) {
          send(response, 400, { error: "invalid_body" });
          return;
        }
        const accepted = options.session.complete(candidate.id, candidate.result);
        send(response, accepted ? 204 : 409);
        return;
      }

      send(response, 404, { error: "not_found" });
    })().catch(() => {
      if (!response.headersSent) send(response, 500, { error: "internal" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, LOOPBACK, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    address: address.address,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
