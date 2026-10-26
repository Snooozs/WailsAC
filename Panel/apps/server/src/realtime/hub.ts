import type { IncomingMessage } from "node:http";
import type { Server } from "node:http";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import Redis from "ioredis";
import {
  DOWNSTREAM_ACK_CHANNEL_PREFIX,
  DOWNSTREAM_DELIVERY_PROTOCOL,
  hasPermission,
  ingressSocketOwnerKey,
  isDownstreamLicenseId,
  parseIngressSocketOwner,
  parseDownstreamDeliveryAck,
  type Permission,
} from "@wails/types";
import { auth } from "../auth.js";
import { observeLicenseDiscordEvent } from "../lib/discord-webhooks.js";
import { getRealtimeLicenseAccess } from "../lib/license-access.js";
import { isTrustedWebOrigin } from "../lib/trusted-origins.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const CHANNEL_PREFIX = "license:";
const CHANNEL_SUFFIX = ":events";
const DOWNSTREAM_CHANNEL_SUFFIX = ":downstream";
const REALTIME_ACCESS_REVALIDATE_INTERVAL_MS = 5_000;
const REALTIME_MAX_PAYLOAD_BYTES = 1_024;
const MAX_DOWNSTREAM_EVENT_BYTES = 128 * 1_024;
const MAX_PENDING_DOWNSTREAM_ACKS = 512;
export const DOWNSTREAM_ACK_TIMEOUT_MS = 3_000;

const PUBLISH_REQUIRED_TO_OWNER_SCRIPT = `
local owner = redis.call("GET", KEYS[1])
if not owner then
  return { 0, "" }
end
local separator = string.find(owner, ":", 1, true)
if not separator then
  return { -1, owner }
end
local generation = string.sub(owner, 1, separator - 1)
local ownerToken = string.sub(owner, separator + 1)
if string.len(generation) < 1
    or string.len(generation) > 19
    or not string.match(generation, "^[1-9][0-9]*$")
    or string.len(ownerToken) ~= 64
    or not string.match(ownerToken, "^[a-f0-9]+$") then
  return { -1, owner }
end
local message = ARGV[2] .. generation .. ARGV[3] .. ownerToken .. ARGV[4]
local subscribers = redis.call("PUBLISH", ARGV[1], message)
return { subscribers, owner }
`;

const publisher = new Redis(REDIS_URL);
const subscriber = new Redis(REDIS_URL);
const downstreamAckSubscriber = new Redis(REDIS_URL);
const downstreamAckChannel =
  `${DOWNSTREAM_ACK_CHANNEL_PREFIX}${randomBytes(16).toString("hex")}`;

const REQUIRED_DOWNSTREAM_TYPES = new Set([
  "session:invalidate",
  "webrtc:start_stream_request",
  "webrtc:offer",
  "webrtc:ice_candidate_remote",
  "webrtc:stop_stream",
  "player:ban",
  "player:kick",
  "player:message",
  "player:watchNatives",
  "screenshot:lease",
  "console:execute",
  "license_watermark",
  "ingame:refresh",
]);
const BEST_EFFORT_DOWNSTREAM_TYPES = new Set([
  "configuration:update",
  "session:invalidate",
]);

type PendingDownstreamAck = {
  licenseId: string;
  resolve: (acceptedSockets: number) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const pendingDownstreamAcks = new Map<string, PendingDownstreamAck>();
let downstreamAckSubscribed = false;
let downstreamAckSubscription: Promise<void> | null = null;

type RealtimeUser = Parameters<typeof getRealtimeLicenseAccess>[1];
type RealtimeEnvelope = { type: string; data: unknown };
type RealtimeAccess = Awaited<ReturnType<typeof getRealtimeLicenseAccess>>;
type RealtimeClientState = {
  licenseId: string;
  user: RealtimeUser;
  ws: WebSocket;
  fullAccess: boolean;
  permissions: Permission[];
  canSeeReason: boolean;
  platformAdmin: boolean;
  lastValidatedAt: number;
  validationPromise: Promise<boolean> | null;
  validationTimer: NodeJS.Timeout;
};

const localClients = new Map<string, Map<WebSocket, RealtimeClientState>>();

const REDACTED_LOG_SEVERITIES = new Set(["detection", "critical"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function parseRealtimeEnvelope(message: string): RealtimeEnvelope | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const keys = Object.keys(parsed);
  if (
    keys.length !== 2
    || !keys.includes("type")
    || !keys.includes("data")
    || typeof parsed.type !== "string"
    || parsed.type.length < 1
    || parsed.type.length > 64
    || !/^[a-zA-Z0-9:_-]+$/.test(parsed.type)
  ) {
    return null;
  }
  return { type: parsed.type, data: parsed.data };
}
const REDACTED_LOG_MESSAGE = "Details nur für Panel-Admins sichtbar";

/** Reshapes a `{type, data}` envelope for a viewer without admin-tier access, stripping the
 *  free-text ban reason / detailed detection log message. Everything else in the envelope
 *  (detectionType, category, severity, etc.) is left untouched - only these two known fields ever
 *  carry admin-only detail. Returns the input unchanged for every other event type. */
export function redactForNonAdmin(envelope: RealtimeEnvelope): RealtimeEnvelope {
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

export function attachRealtimeRawSocketErrorGuard(
  socket: Duplex,
  onError: (error: Error) => void = (error) => {
    console.warn("Raw realtime upgrade socket error", error);
  }
): () => void {
  const handler = (error: Error) => {
    onError(error);
    if (!socket.destroyed) socket.destroy();
  };
  socket.on("error", handler);
  return () => socket.off("error", handler);
}

export async function runRealtimeUpgradeSafely(
  socket: Duplex,
  operation: () => Promise<void>
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    console.error("Realtime WebSocket upgrade failed", error);
    if (!socket.destroyed) socket.destroy();
  }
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function serializeDownstreamEvent(
  licenseId: string,
  event: Record<string, unknown>,
  allowedTypes: ReadonlySet<string>
): string {
  if (
    !isDownstreamLicenseId(licenseId)
    || !isPlainRecord(event)
    || typeof event.type !== "string"
    || !allowedTypes.has(event.type)
  ) {
    throw new Error(`invalid_downstream_event:${licenseId}`);
  }

  let message: string;
  try {
    message = JSON.stringify(event);
  } catch {
    throw new Error(`invalid_downstream_event:${licenseId}`);
  }
  if (Buffer.byteLength(message, "utf8") > MAX_DOWNSTREAM_EVENT_BYTES) {
    throw new Error(`downstream_event_too_large:${licenseId}`);
  }
  return message;
}

function ensureDownstreamAckSubscription(): Promise<void> {
  if (downstreamAckSubscribed) return Promise.resolve();
  if (downstreamAckSubscription) return downstreamAckSubscription;

  const subscription = downstreamAckSubscriber.subscribe(downstreamAckChannel)
    .then(() => {
      downstreamAckSubscribed = true;
    })
    .finally(() => {
      if (downstreamAckSubscription === subscription && !downstreamAckSubscribed) {
        downstreamAckSubscription = null;
      }
    });
  downstreamAckSubscription = subscription;
  return subscription;
}

function rejectPendingDownstreamAck(deliveryId: string, error: Error): void {
  const pending = pendingDownstreamAcks.get(deliveryId);
  if (!pending) return;
  pendingDownstreamAcks.delete(deliveryId);
  clearTimeout(pending.timer);
  pending.reject(error);
}

/** Exposed for focused protocol tests; production calls this through the one process-wide Redis
 * message listener below. Exact channel/id/license matching prevents unrelated ACKs from settling
 * a command. */
export function acceptDownstreamDeliveryAck(channel: string, message: string): boolean {
  if (channel !== downstreamAckChannel) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return false;
  }
  const ack = parseDownstreamDeliveryAck(parsed);
  if (!ack) return false;

  const pending = pendingDownstreamAcks.get(ack.deliveryId);
  if (!pending || pending.licenseId !== ack.licenseId) return false;
  pendingDownstreamAcks.delete(ack.deliveryId);
  clearTimeout(pending.timer);
  pending.resolve(1);
  return true;
}

downstreamAckSubscriber.on("message", (channel, message) => {
  acceptDownstreamDeliveryAck(channel, message);
});

/**
 * Fire-and-forget path for Postgres-authoritative policy wake-ups and administrative session
 * invalidation. Its callers intentionally do not claim that a FiveM socket received anything.
 */
export function publishDownstreamEvent(licenseId: string, event: Record<string, unknown>) {
  void publishDownstreamWakeupRequired(licenseId, event).catch((err) => {
    console.error("Failed to publish downstream wake-up", err);
  });
}

/** Awaits Redis acceptance only. This is appropriate for DB-authoritative configuration changes:
 * ingress reloads the current snapshot from Postgres, while heartbeat reconciliation remains the
 * fallback if the low-latency wake-up is lost. */
export async function publishDownstreamWakeupRequired(
  licenseId: string,
  event: Record<string, unknown>
): Promise<number> {
  const message = serializeDownstreamEvent(licenseId, event, BEST_EFFORT_DOWNSTREAM_TYPES);
  const subscribers = await publisher.publish(
    `${CHANNEL_PREFIX}${licenseId}${DOWNSTREAM_CHANNEL_SUFFIX}`,
    message
  );
  if (subscribers < 1) {
    throw new Error(`no_downstream_subscriber:${licenseId}`);
  }
  return subscribers;
}

/**
 * Publishes a command in a correlation envelope and resolves only after ingress accepted it for
 * the currently-open socket belonging to this exact license. A global Redis subscriber count is
 * not delivery proof because ingress instances subscribe even when they do not own that socket.
 */
export async function publishDownstreamEventRequired(
  licenseId: string,
  event: Record<string, unknown>
): Promise<number> {
  const serializedEvent = serializeDownstreamEvent(
    licenseId,
    event,
    REQUIRED_DOWNSTREAM_TYPES
  );
  await ensureDownstreamAckSubscription();
  if (pendingDownstreamAcks.size >= MAX_PENDING_DOWNSTREAM_ACKS) {
    throw new Error("downstream_ack_capacity_exceeded");
  }

  let deliveryId = randomBytes(16).toString("hex");
  while (pendingDownstreamAcks.has(deliveryId)) {
    deliveryId = randomBytes(16).toString("hex");
  }
  const envelopePrefix = `{"protocol":${JSON.stringify(DOWNSTREAM_DELIVERY_PROTOCOL)},"delivery":${JSON.stringify({
    id: deliveryId,
    ackChannel: downstreamAckChannel,
  })},"target":{"generation":"`;
  const envelopeMiddle = `","ownerToken":"`;
  const envelopeSuffix = `"},"event":${serializedEvent}}`;
  const maximumEnvelopeBytes = Buffer.byteLength(
    `${envelopePrefix}${"9".repeat(19)}${envelopeMiddle}${"a".repeat(64)}${envelopeSuffix}`,
    "utf8"
  );
  if (maximumEnvelopeBytes > MAX_DOWNSTREAM_EVENT_BYTES) {
    throw new Error(`downstream_event_too_large:${licenseId}`);
  }

  let resolveAck!: (acceptedSockets: number) => void;
  let rejectAck!: (error: Error) => void;
  const ackPromise = new Promise<number>((resolve, reject) => {
    resolveAck = resolve;
    rejectAck = reject;
  });
  const timer = setTimeout(() => {
    rejectPendingDownstreamAck(
      deliveryId,
      new Error(`downstream_delivery_timeout:${licenseId}`)
    );
  }, DOWNSTREAM_ACK_TIMEOUT_MS);
  timer.unref();
  pendingDownstreamAcks.set(deliveryId, {
    licenseId,
    resolve: resolveAck,
    reject: rejectAck,
    timer,
  });

  try {
    const result = await publisher.eval(
      PUBLISH_REQUIRED_TO_OWNER_SCRIPT,
      1,
      ingressSocketOwnerKey(licenseId),
      `${CHANNEL_PREFIX}${licenseId}${DOWNSTREAM_CHANNEL_SUFFIX}`,
      envelopePrefix,
      envelopeMiddle,
      envelopeSuffix
    );
    if (
      !Array.isArray(result)
      || result.length !== 2
      || typeof result[1] !== "string"
      || !parseIngressSocketOwner(result[1])
    ) {
      rejectPendingDownstreamAck(
        deliveryId,
        new Error(`no_active_downstream_owner:${licenseId}`)
      );
      return ackPromise;
    }
    const subscribers = Number(result[0]);
    if (subscribers < 1) {
      rejectPendingDownstreamAck(
        deliveryId,
        new Error(`no_downstream_subscriber:${licenseId}`)
      );
    }
  } catch (error) {
    rejectPendingDownstreamAck(
      deliveryId,
      error instanceof Error ? error : new Error("downstream_publish_failed")
    );
  }

  return ackPromise;
}

subscriber.psubscribe(`${CHANNEL_PREFIX}*${CHANNEL_SUFFIX}`).catch((err) => {
  console.error("Failed to subscribe to realtime channels", err);
});

export function resolveRealtimeViewerAccess(
  licenseId: string,
  user: RealtimeUser
): Promise<NonNullable<RealtimeAccess> | null> {
  return getRealtimeLicenseAccess(licenseId, user);
}

export function canReceiveRealtimeEvent(
  access: Pick<RealtimeClientState, "fullAccess" | "permissions" | "canSeeReason"> & {
    platformAdmin?: boolean;
  },
  eventType: string
): boolean {
  // Anti-crack detail is about the customer's own installation: staff only, owner included or not.
  if (eventType.startsWith("security:")) return access.platformAdmin === true;
  if (access.fullAccess) return true;
  if (eventType.startsWith("ban:")) {
    return hasPermission(access.permissions, "MANAGE_BANS");
  }
  if (eventType.startsWith("log:")) {
    return hasPermission(access.permissions, "VIEW_LOGS");
  }
  if (
    eventType === "players:live"
    || eventType === "player:screenshot"
    || eventType === "player:joined"
    || eventType === "player:left"
    || eventType.startsWith("webrtc:")
  ) {
    return hasPermission(access.permissions, "PLAYERS_LOOKUP");
  }
  if (eventType === "player:nativeWatch") {
    return access.canSeeReason;
  }
  if (eventType.startsWith("server:")) {
    return hasPermission(access.permissions, "ANY");
  }
  // New event families are owner/admin-only until their permission contract is explicit.
  return false;
}

async function revalidateRealtimeClient(
  state: RealtimeClientState,
  force = false
): Promise<boolean> {
  const now = Date.now();
  const elapsed = now - state.lastValidatedAt;
  if (!force && elapsed >= 0 && elapsed < REALTIME_ACCESS_REVALIDATE_INTERVAL_MS) {
    return true;
  }
  if (state.validationPromise) return state.validationPromise;

  const validation = (async () => {
    try {
      const access = await resolveRealtimeViewerAccess(state.licenseId, state.user);
      if (!access) {
        if (state.ws.readyState === WebSocket.OPEN) {
          state.ws.close(1008, "license_access_revoked");
        }
        return false;
      }
      state.fullAccess = access.fullAccess;
      state.permissions = [...access.permissions];
      state.canSeeReason = access.canSeeReason;
      state.platformAdmin = access.platformAdmin;
      state.lastValidatedAt = Date.now();
      return true;
    } catch (error) {
      console.error(
        `Failed to revalidate realtime access for ${state.licenseId}/${state.user.id}`,
        error
      );
      if (state.ws.readyState === WebSocket.OPEN) {
        state.ws.close(1011, "access_revalidation_failed");
      }
      return false;
    }
  })().finally(() => {
    if (state.validationPromise === validation) state.validationPromise = null;
  });
  state.validationPromise = validation;
  return validation;
}

function removeRealtimeClient(state: RealtimeClientState): void {
  clearInterval(state.validationTimer);
  const clients = localClients.get(state.licenseId);
  clients?.delete(state.ws);
  if (clients?.size === 0) localClients.delete(state.licenseId);
}

const LIVE_ROSTER_ENVELOPE_PREFIX = '{"type":"players:live","data":';

export function isUnobservedLiveRoster(message: string, hasLocalAudience: boolean): boolean {
  return !hasLocalAudience && message.startsWith(LIVE_ROSTER_ENVELOPE_PREFIX);
}

async function deliverRealtimeMessage(
  channel: string,
  message: string
): Promise<void> {
  const licenseId = licenseIdFromChannel(channel);
  if (!licenseId) return;
  if (isUnobservedLiveRoster(message, localClients.has(licenseId))) return;
  const envelope = parseRealtimeEnvelope(message);
  if (!envelope) {
    console.warn(`Dropped malformed realtime envelope for license ${licenseId}`);
    return;
  }

  void observeLicenseDiscordEvent(licenseId, envelope).catch((error) => {
    console.error("[discord-webhook] failed to process license event", error);
  });

  const clients = localClients.get(licenseId);
  if (!clients) return;
  let redactedJson: string | null = null;

  await Promise.all([...clients.values()].map(async (state) => {
    if (state.ws.readyState !== WebSocket.OPEN) return;
    if (!(await revalidateRealtimeClient(state))) return;
    if (state.ws.readyState !== WebSocket.OPEN) return;
    if (!canReceiveRealtimeEvent(state, envelope.type)) return;

    const payload = state.canSeeReason
      ? message
      : redactedJson ??= JSON.stringify(redactForNonAdmin(envelope));
    try {
      state.ws.send(payload);
    } catch (error) {
      console.warn("Failed to send realtime event", error);
      state.ws.terminate();
    }
  }));
}

subscriber.on("pmessage", (_pattern, channel, message) => {
  void deliverRealtimeMessage(channel, message).catch((error) => {
    console.error("Failed to deliver realtime message", error);
  });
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
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: REALTIME_MAX_PAYLOAD_BYTES,
  });

  server.on("upgrade", (req, socket, head) => {
    const releaseRawSocketGuard = attachRealtimeRawSocketErrorGuard(socket);
    void runRealtimeUpgradeSafely(socket, async () => {
      const rejectUpgrade = () => {
        releaseRawSocketGuard();
        socket.destroy();
      };

      const url = new URL(req.url ?? "", "http://internal");
      if (url.pathname !== "/ws") {
        rejectUpgrade();
        return;
      }
      if (!isTrustedWebOrigin(req.headers.origin)) {
        rejectUpgrade();
        return;
      }

      const licenseId = url.searchParams.get("licenseId");
      if (!licenseId || !/^[A-Za-z0-9_-]{1,128}$/.test(licenseId)) {
        rejectUpgrade();
        return;
      }

      const session = await auth.api.getSession({ headers: headersFromUpgradeRequest(req) });
      if (!session?.user) {
        rejectUpgrade();
        return;
      }
      const user = session.user as typeof session.user & { isAdmin?: boolean };
      const typedUser = {
        ...user,
        isAdmin: user.isAdmin ?? false,
      } as RealtimeUser;
      const access = await resolveRealtimeViewerAccess(licenseId, typedUser);
      if (!access) {
        rejectUpgrade();
        return;
      }

      releaseRawSocketGuard();
      wss.handleUpgrade(req, socket, head, (ws) => {
        let state!: RealtimeClientState;
        const validationTimer = setInterval(() => {
          void revalidateRealtimeClient(state, true);
        }, REALTIME_ACCESS_REVALIDATE_INTERVAL_MS);
        validationTimer.unref();
        state = {
          licenseId,
          user: typedUser,
          ws,
          fullAccess: access.fullAccess,
          permissions: [...access.permissions],
          canSeeReason: access.canSeeReason,
          platformAdmin: access.platformAdmin,
          lastValidatedAt: Date.now(),
          validationPromise: null,
          validationTimer,
        };

        if (!localClients.has(licenseId)) localClients.set(licenseId, new Map());
        localClients.get(licenseId)!.set(ws, state);

        ws.on("message", () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1008, "server_push_only");
          }
        });
        ws.on("error", (error) => {
          console.warn("Realtime WebSocket error", error);
          removeRealtimeClient(state);
          ws.terminate();
        });
        ws.on("close", () => {
          removeRealtimeClient(state);
        });
      });
    });
  });
}
