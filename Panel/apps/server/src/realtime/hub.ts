import type { IncomingMessage } from "node:http";
import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import Redis from "ioredis";
import { auth } from "../auth.js";
import { getOwnedLicense } from "../lib/license-access.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const CHANNEL_PREFIX = "license:";
const CHANNEL_SUFFIX = ":events";
const DOWNSTREAM_CHANNEL_SUFFIX = ":downstream";

const publisher = new Redis(REDIS_URL);
const subscriber = new Redis(REDIS_URL);

const localClients = new Map<string, Set<WebSocket>>();

function channelFor(licenseId: string): string {
  return `${CHANNEL_PREFIX}${licenseId}${CHANNEL_SUFFIX}`;
}

function licenseIdFromChannel(channel: string): string | null {
  if (!channel.startsWith(CHANNEL_PREFIX) || !channel.endsWith(CHANNEL_SUFFIX)) return null;
  return channel.slice(CHANNEL_PREFIX.length, -CHANNEL_SUFFIX.length);
}

/** Publish a live event for a license — fans out via Redis so any process (this server,
 *  other server instances, ingress-api) reaches every connected dashboard client.
 *
 *  Envelope is always `{ type, data }` — `type` is a trusted routing string the caller passes
 *  explicitly (never derived from client-controlled input), `data` is the payload. This shape
 *  makes it structurally impossible for a caller to spread client-controlled fields into the
 *  envelope's own routing slot. */
export function publishLicenseEvent(licenseId: string, type: string, data: unknown) {
  publisher.publish(channelFor(licenseId), JSON.stringify({ type, data })).catch((err) => {
    console.error("Failed to publish realtime event", err);
  });
}

/**
 * Opposite direction of publishLicenseEvent: browser -> FiveM server, for WebRTC signaling
 * (offer/ICE/start/stop) where the FiveM client needs to be pushed a message it didn't ask for.
 * apps/ingress-api subscribes to this channel and forwards to the specific FiveM WebSocket
 * connection for this license (see apps/ingress-api/src/ws.ts).
 */
export function publishDownstreamEvent(licenseId: string, event: Record<string, unknown>) {
  return publisher
    .publish(`${CHANNEL_PREFIX}${licenseId}${DOWNSTREAM_CHANNEL_SUFFIX}`, JSON.stringify(event))
    .catch((err): number => {
      console.error("Failed to publish downstream event", err);
      return 0;
    });
}

subscriber.psubscribe(`${CHANNEL_PREFIX}*${CHANNEL_SUFFIX}`).catch((err) => {
  console.error("Failed to subscribe to realtime channels", err);
});

subscriber.on("pmessage", (_pattern, channel, message) => {
  const licenseId = licenseIdFromChannel(channel);
  if (!licenseId) return;
  const clients = localClients.get(licenseId);
  if (!clients) return;
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
});

function headersFromUpgradeRequest(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  return headers;
}

export function attachRealtimeHub(server: Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req, socket, head) => {
    const url = new URL(req.url ?? "", "http://internal");
    if (url.pathname !== "/ws") return;

    const licenseId = url.searchParams.get("licenseId");
    if (!licenseId) {
      socket.destroy();
      return;
    }

    const session = await auth.api.getSession({ headers: headersFromUpgradeRequest(req) });
    if (!session?.user) {
      socket.destroy();
      return;
    }
    const user = session.user as typeof session.user & { isAdmin: boolean };
    const license = await getOwnedLicense(licenseId, { id: user.id, isAdmin: user.isAdmin ?? false } as never);
    if (!license) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!localClients.has(licenseId)) localClients.set(licenseId, new Set());
      localClients.get(licenseId)!.add(ws);

      ws.on("close", () => {
        localClients.get(licenseId)?.delete(ws);
      });
    });
  });
}
