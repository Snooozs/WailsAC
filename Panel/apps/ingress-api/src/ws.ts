import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import Redis from "ioredis";
import { db, type License } from "@wails/database";
import { normalizeIp } from "./lib/license-check.js";
import { pendingSessionKey } from "./routes/auth.js";
import {
  handleBan,
  handleBlacklist,
  handleGetBans,
  handleHeartbeat,
  handleLogs,
  handlePlayers,
  handlePlayerState,
  handleWebrtcClientEvent,
  livePlayersKey,
  type HandlerResult,
} from "./handlers.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);
const downstreamSubscriber = new Redis(REDIS_URL);

const DOWNSTREAM_PREFIX = "license:";
const DOWNSTREAM_SUFFIX = ":downstream";

/** Currently-connected FiveM sockets, keyed by license id — lets a downstream event (browser ->
 *  FiveM, e.g. a WebRTC offer) reach the one open connection for that license. Populated on
 *  successful connect below, cleared on close. */
const fivemSockets = new Map<string, import("ws").WebSocket>();

downstreamSubscriber.psubscribe(`${DOWNSTREAM_PREFIX}*${DOWNSTREAM_SUFFIX}`).catch((err) => {
  console.error("Failed to subscribe to downstream channels", err);
});

downstreamSubscriber.on("pmessage", (_pattern, channel, message) => {
  if (!channel.startsWith(DOWNSTREAM_PREFIX) || !channel.endsWith(DOWNSTREAM_SUFFIX)) return;
  const licenseId = channel.slice(DOWNSTREAM_PREFIX.length, -DOWNSTREAM_SUFFIX.length);
  const ws = fivemSockets.get(licenseId);
  if (ws && ws.readyState === ws.OPEN) ws.send(message);
});

type IncomingMessage =
  | { type: "heartbeat"; payload: unknown }
  | { type: "players"; payload: unknown }
  | { type: "playerState"; payload: unknown }
  | { type: "ban"; payload: unknown }
  | { type: "logs"; payload: unknown }
  | { type: "blacklist"; payload: unknown }
  | { type: "webrtcClientEvent"; payload: unknown }
  | { type: "getBans" };

async function routeMessage(license: License, message: IncomingMessage): Promise<HandlerResult> {
  switch (message.type) {
    case "heartbeat":
      return handleHeartbeat(license, message.payload);
    case "players":
      return handlePlayers(license, message.payload);
    case "playerState":
      return handlePlayerState(license, message.payload);
    case "ban":
      return handleBan(license, message.payload);
    case "logs":
      return handleLogs(license, message.payload);
    case "blacklist":
      return handleBlacklist(license, message.payload);
    case "webrtcClientEvent":
      return handleWebrtcClientEvent(license, message.payload);
    case "getBans":
      return handleGetBans(license);
    default:
      return { ok: false, error: "unknown_message_type" };
  }
}

/**
 * The ingress-api's session layer: a FiveM server calls POST /auth (IP-pinned, no signature)
 * to get a one-time sessionToken, then must open this WebSocket within 5 minutes using it. Once
 * connected, the token is consumed — the socket itself is the credential for its whole
 * lifetime, no further signing needed per message. Closing the socket ends the session; the
 * FiveM client must re-auth to get a fresh token for a new connection (see Root-CLAUDE.md).
 */
export function attachIngressWebSocket(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "", "http://internal");
    if (url.pathname !== "/ws") return;

    const sessionToken = url.searchParams.get("sessionToken");
    if (!sessionToken) {
      socket.destroy();
      return;
    }

    const pendingLicenseId = await redis.get(pendingSessionKey(sessionToken));
    if (!pendingLicenseId) {
      socket.destroy(); // token unknown, expired, or already redeemed
      return;
    }

    // Token is single-use: whether the upgrade succeeds or not from here, it's spent.
    await redis.del(pendingSessionKey(sessionToken));

    const license = await db.license.findUnique({ where: { id: pendingLicenseId } });
    const callerIp = normalizeIp(req.socket.remoteAddress ?? "");
    const licenseIp = license?.serverIp ? normalizeIp(license.serverIp) : null;

    if (!license || license.isBanned || licenseIp !== callerIp) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      fivemSockets.set(license.id, ws);

      ws.send(
        JSON.stringify({
          type: "connected",
          serverName: license.serverName,
          configuration: license.configuration,
        })
      );

      ws.on("message", async (raw) => {
        let message: IncomingMessage;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          ws.send(JSON.stringify({ type: "error", error: "invalid_json" }));
          return;
        }

        const result = await routeMessage(license, message);
        if (result.ok) {
          ws.send(JSON.stringify({ type: `${message.type}:ack`, ...(result.data ? { data: result.data } : {}) }));
        } else {
          ws.send(JSON.stringify({ type: "error", error: result.error, for: message.type }));
        }
      });

      ws.on("close", () => {
        // Session lives exactly as long as the socket — a new connection always needs a fresh
        // /auth + sessionToken. Clean disconnect also clears the live-players snapshot right
        // away instead of waiting out its TTL (handlePlayerState's safety net for the unclean
        // case — crash, network drop — where this handler never runs).
        redis.del(livePlayersKey(license.id)).catch((err) => {
          console.error("Failed to clear live-players snapshot on disconnect", err);
        });
        if (fivemSockets.get(license.id) === ws) fivemSockets.delete(license.id);
      });
    });
  });
}
