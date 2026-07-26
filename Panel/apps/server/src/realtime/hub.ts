import type { IncomingMessage } from "node:http";
import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import Redis from "ioredis";
import { auth } from "../auth.js";
import { observeLicenseDiscordEvent } from "../lib/discord-webhooks.js";
import { getOwnedLicense, isLicenseAdmin } from "../lib/license-access.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const CHANNEL_PREFIX = "license:";
const CHANNEL_SUFFIX = ":events";
const DOWNSTREAM_CHANNEL_SUFFIX = ":downstream";

const publisher = new Redis(REDIS_URL);
const subscriber = new Redis(REDIS_URL);

// Value is this connection's own admin-tier decision (see isLicenseAdmin), resolved once at
// upgrade time - a single Redis publish fans out to every member regardless of role, so
// reason/detail redaction has to happen per-recipient here, not at publish time (see the
// pmessage handler below).
const localClients = new Map<string, Map<WebSocket, boolean>>();

const REDACTED_LOG_SEVERITIES = new Set(["detection", "critical"]);
const REDACTED_LOG_MESSAGE = "Details nur für Panel-Admins sichtbar";

/** Reshapes a `{type, data}` envelope for a viewer without admin-tier access, stripping the
 *  free-text ban reason / detailed detection log message. Everything else in the envelope
 *  (detectionType, category, severity, etc.) is left untouched - only these two known fields ever
 *  carry admin-only detail. Returns the input unchanged for every other event type. */
function redactForNonAdmin(envelope: { type: string; data: unknown }): { type: string; data: unknown } {
  if (envelope.type === "ban:created" && envelope.data && typeof envelope.data === "object" && "ban" in envelope.data) {
    const ban = (envelope.data as { ban: unknown }).ban;
    if (ban && typeof ban === "object" && "reason" in ban) {
      return { ...envelope, data: { ...envelope.data, ban: { ...ban, reason: null } } };
    }
  }
  if (envelope.type === "log:created" && envelope.data && typeof envelope.data === "object" && "log" in envelope.data) {
    const log = (envelope.data as { log: unknown }).log;
    if (log && typeof log === "object" && "severity" in log && "message" in log && REDACTED_LOG_SEVERITIES.has((log as { severity: unknown }).severity as string)) {
      return { ...envelope, data: { ...envelope.data, log: { ...log, message: REDACTED_LOG_MESSAGE } } };
    }
  }
  return envelope;
}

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
  publisher
    .publish(`${CHANNEL_PREFIX}${licenseId}${DOWNSTREAM_CHANNEL_SUFFIX}`, JSON.stringify(event))
    .catch((err) => {
      console.error("Failed to publish downstream event", err);
    });
}

subscriber.psubscribe(`${CHANNEL_PREFIX}*${CHANNEL_SUFFIX}`).catch((err) => {
  console.error("Failed to subscribe to realtime channels", err);
});

subscriber.on("pmessage", (_pattern, channel, message) => {
  const licenseId = licenseIdFromChannel(channel);
  if (!licenseId) return;

  // Parsing every message is new cost this handler didn't pay before (a plain string passthrough
  // was enough while every recipient got the identical payload) - necessary now that redaction is
  // per-recipient, but this channel only ever carries dashboard-rate events (bans, logs, player
  // snapshots), not a hot path, so it's not worth optimizing away.
  let envelope: { type: string; data: unknown } | null = null;
  let redacted: { type: string; data: unknown } | null = null;
  let redactedJson: string | null = null;
  try {
    envelope = JSON.parse(message);
    void observeLicenseDiscordEvent(licenseId, envelope!).catch((error) => {
      console.error("[discord-webhook] failed to process license event", error);
    });
  } catch {
    // Malformed JSON should never happen (we're the only publisher) - fail open to the raw
    // string rather than silently dropping a legitimate event over a parsing quirk.
  }

  const clients = localClients.get(licenseId);
  if (!clients) return;

  for (const [client, canSeeReason] of clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (canSeeReason || !envelope) {
      client.send(message);
      continue;
    }
    if (!redactedJson) {
      redacted = redactForNonAdmin(envelope);
      redactedJson = redacted === envelope ? message : JSON.stringify(redacted);
    }
    client.send(redactedJson);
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
    const typedUser = { id: user.id, isAdmin: user.isAdmin ?? false } as never;
    const license = await getOwnedLicense(licenseId, typedUser);
    if (!license) {
      socket.destroy();
      return;
    }
    // Resolved once per connection, not per message - see redactForNonAdmin/localClients above.
    const canSeeReason = await isLicenseAdmin(licenseId, typedUser);

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!localClients.has(licenseId)) localClients.set(licenseId, new Map());
      localClients.get(licenseId)!.set(ws, canSeeReason);

      ws.on("close", () => {
        localClients.get(licenseId)?.delete(ws);
      });
    });
  });
}
