import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

export const INGRESS_WS_MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;
export const INGRESS_ROUTINE_FRAME_MAX_BYTES = 512 * 1024;
// Retained temporarily for backend-first rolling compatibility with pre-digest resources. New
// SHA-256 integrity messages are independently capped at 16 KiB by ingress.js.
export const INGRESS_INTEGRITY_FRAME_MAX_BYTES = 2 * 1024 * 1024;
export const INGRESS_EVIDENCE_FRAME_MAX_BYTES = 16 * 1024;
export const INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES = 6 * 1024 * 1024;

const MESSAGE_TYPES_WITH_PAYLOAD = new Set([
  "heartbeat",
  "healthReport",
  "players",
  "playerState",
  "playerScreenshot",
  "ban",
  "unban",
  "logs",
  "devLogs",
  "blacklist",
  "webrtcClientEvent",
  "webrtcLivenessProbeRequest",
  "nativeWatch",
  "evidenceStart",
  "evidenceChunk",
  "evidenceFinalize",
  "evidenceUpload",
  "getUpdate",
  "proposeEventRoutes",
  "reportIntegrity",
  "checkSteamBan",
  "lookupCountry",
  "getBanEvidence",
  "ingameQuery",
] as const);
const MESSAGE_TYPES_WITHOUT_PAYLOAD = new Set(["getBans", "getPolicy"] as const);
const ALLOWED_ENVELOPE_KEYS = new Set(["type", "requestId", "payload"]);
const REQUEST_ID_PATTERN = /^[a-f0-9]{24}-[a-z0-9]+$/;

export type IncomingMessage = {
  requestId?: string;
} & (
  | { type: "heartbeat"; payload: unknown }
  | { type: "healthReport"; payload: unknown }
  | { type: "players"; payload: unknown }
  | { type: "playerState"; payload: unknown }
  | { type: "playerScreenshot"; payload: unknown }
  | { type: "ban"; payload: unknown }
  | { type: "unban"; payload: unknown }
  | { type: "logs"; payload: unknown }
  | { type: "devLogs"; payload: unknown }
  | { type: "blacklist"; payload: unknown }
  | { type: "webrtcClientEvent"; payload: unknown }
  | { type: "webrtcLivenessProbeRequest"; payload: unknown }
  | { type: "nativeWatch"; payload: unknown }
  | { type: "evidenceStart"; payload: unknown }
  | { type: "evidenceChunk"; payload: unknown }
  | { type: "evidenceFinalize"; payload: unknown }
  | { type: "evidenceUpload"; payload: unknown }
  | { type: "getBans" }
  | { type: "getPolicy" }
  | { type: "getUpdate"; payload: unknown }
  | { type: "proposeEventRoutes"; payload: unknown }
  | { type: "getEventRoutes" }
  | { type: "reportIntegrity"; payload: unknown }
  | { type: "checkSteamBan"; payload: unknown }
  | { type: "lookupCountry"; payload: unknown }
  | { type: "getBanEvidence"; payload: unknown }
  | { type: "ingameQuery"; payload: unknown }
);

export type IncomingMessageParseResult =
  | { ok: true; message: IncomingMessage }
  | {
      ok: false;
      error:
        | "invalid_json"
        | "invalid_message_envelope"
        | "invalid_message_type"
        | "invalid_request_id";
    };

/** The one non-update message an update-only session may send: a single warning line saying why
 * the resource cannot install its update (it cannot write its own files). server.lua's
 * UPDATE_NOTICE_CATEGORY must stay this exact string. */
export const UPDATE_ONLY_NOTICE_CATEGORY = "Resource update";

export function isUpdateOnlyNotice(message: IncomingMessage): boolean {
  if (message.type !== "logs" || !isPlainObject(message.payload)) return false;
  const logs = message.payload.logs;
  if (!Array.isArray(logs) || logs.length !== 1 || !isPlainObject(logs[0])) return false;
  return logs[0].category === UPDATE_ONLY_NOTICE_CATEGORY && logs[0].severity === "warning";
}

/** Two narrow large-frame exceptions exist: boot integrity and the confirmed one-shot evidence
 * upload. Every routine message remains capped at 512 KiB; legacy evidence chunks keep their
 * still-smaller dedicated ceiling. */
export function incomingMessageFrameLimit(message: IncomingMessage): number {
  if (message.type === "reportIntegrity") return INGRESS_INTEGRITY_FRAME_MAX_BYTES;
  if (message.type === "evidenceUpload") return INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES;
  if (
    message.type === "evidenceStart"
    || message.type === "evidenceChunk"
    || message.type === "evidenceFinalize"
  ) {
    return INGRESS_EVIDENCE_FRAME_MAX_BYTES;
  }
  return INGRESS_ROUTINE_FRAME_MAX_BYTES;
}

export function isIncomingMessageFrameSizeAllowed(
  message: IncomingMessage,
  rawBytes: number
): boolean {
  return Number.isSafeInteger(rawBytes)
    && rawBytes >= 0
    && rawBytes <= incomingMessageFrameLimit(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Validates the routing envelope before ws.ts reads even `type` or `requestId`. Handler-specific
 * zod schemas remain responsible for payload contents and may reject version skew without closing
 * the session; malformed routing envelopes instead fail the authenticated socket closed. */
export function parseIncomingMessage(raw: string): IncomingMessageParseResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!isPlainObject(value)) {
    return { ok: false, error: "invalid_message_envelope" };
  }
  if (Object.keys(value).some((key) => !ALLOWED_ENVELOPE_KEYS.has(key))) {
    return { ok: false, error: "invalid_message_envelope" };
  }
  if (typeof value.type !== "string") {
    return { ok: false, error: "invalid_message_type" };
  }

  const hasPayload = Object.prototype.hasOwnProperty.call(value, "payload");
  const hasPayloadType = MESSAGE_TYPES_WITH_PAYLOAD.has(
    value.type as (typeof MESSAGE_TYPES_WITH_PAYLOAD extends Set<infer T> ? T : never)
  );
  const hasNoPayloadType = MESSAGE_TYPES_WITHOUT_PAYLOAD.has(
    value.type as (typeof MESSAGE_TYPES_WITHOUT_PAYLOAD extends Set<infer T> ? T : never)
  );
  if (!hasPayloadType && !hasNoPayloadType) {
    return { ok: false, error: "invalid_message_type" };
  }
  if ((hasPayloadType && !hasPayload) || (hasNoPayloadType && hasPayload)) {
    return { ok: false, error: "invalid_message_envelope" };
  }

  if (
    value.requestId !== undefined
    && (
      typeof value.requestId !== "string"
      || value.requestId.length < 26
      || value.requestId.length > 80
      || !REQUEST_ID_PATTERN.test(value.requestId)
    )
  ) {
    return { ok: false, error: "invalid_request_id" };
  }
  if (value.type === "evidenceUpload" && value.requestId === undefined) {
    return { ok: false, error: "invalid_request_id" };
  }
  return { ok: true, message: value as IncomingMessage };
}

type RequestHandlerResult =
  | { ok: true; data?: unknown }
  | { ok: false; error: string };

/** Fire-and-forget frames deliberately have no requestId and therefore must never receive an
 * ACK/error envelope. ingress.js treats any response without a known requestId as a protocol
 * violation, so returning null here is part of the wire contract, not merely an optimization. */
export function createRequestResponse(
  message: IncomingMessage,
  result: RequestHandlerResult
): Record<string, unknown> | null {
  if (!message.requestId) return null;
  if (result.ok) {
    return {
      type: `${message.type}:ack`,
      requestId: message.requestId,
      ...(result.data !== undefined ? { data: result.data } : {}),
    };
  }
  return {
    type: "error",
    error: result.error,
    for: message.type,
    requestId: message.requestId,
  };
}

export function createIngressWebSocketServer(): WebSocketServer {
  return new WebSocketServer({
    noServer: true,
    maxPayload: INGRESS_WS_MAX_PAYLOAD_BYTES,
  });
}

/** RFC 6455 1012 "Service Restart": tells every connected FXServer that the panel is being updated,
 * so the resource can say so instead of reporting a lost connection. The close frame is not
 * authenticated, so the resource treats it as log wording only, never as a trust signal. */
export const PANEL_UPDATE_CLOSE_CODE = 1012;
export const PANEL_UPDATE_CLOSE_REASON = "panel_update";

export function closeSocketsForPanelUpdate(wss: WebSocketServer): number {
  let closed = 0;
  for (const ws of wss.clients) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    try {
      ws.close(PANEL_UPDATE_CLOSE_CODE, PANEL_UPDATE_CLOSE_REASON);
      closed += 1;
    } catch {
      ws.terminate();
    }
  }
  return closed;
}

/** Every accepted socket gets an Error listener immediately. OPEN sockets receive a controlled
 * 1011 close; protocol errors already in CLOSING retain their specific RFC close code. */
export function attachWebSocketErrorCleanup(
  ws: WebSocket,
  onError: (error: Error) => void = (error) => {
    console.warn("Ingress WebSocket transport error", error);
  }
): void {
  ws.on("error", (error) => {
    onError(error);
    // Receiver-level protocol failures (including maxPayload) have already entered CLOSING and
    // selected their RFC close code (1009 for oversized data); do not replace that with 1006.
    if (ws.readyState === WebSocket.OPEN) ws.close(1011, "transport_error");
    else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
  });
}

/** Reject codes an upgrade may be refused with. These reach the FiveM resource verbatim in the
 * `X-Wails-Upgrade-Rejected` header, so they are part of the client contract - do not rename one
 * without updating ingress.js's mapping. */
export const UPGRADE_REJECT_STATUS = {
  invalid_upgrade_target: 404,
  missing_session_credential: 401,
  upgrade_rate_limited: 429,
  no_license_for_ip: 403,
  license_banned: 403,
  license_expired: 403,
  session_token_rejected: 403,
  session_binding_rejected: 403,
  concurrent_boot_active: 409,
  upgrade_failed: 500,
} as const;

export type UpgradeRejectReason = keyof typeof UPGRADE_REJECT_STATUS;

const UPGRADE_REJECT_TEXT: Record<number, string> = {
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  429: "Too Many Requests",
  500: "Internal Server Error",
};

/**
 * Answers a refused upgrade with a real HTTP response before destroying the socket.
 *
 * Destroying without writing anything makes every rejection indistinguishable from an outage:
 * Caddy and Cloudflare both synthesize a bare `502 Bad Gateway` when the upstream closes without
 * responding, so the resource logged "license server is unavailable" for what was really a
 * transient, self-healing refusal.
 *
 * The reason is echoed in a header AND a JSON body because an intermediary may strip unknown
 * headers. Nothing here is secret: every reason is only reachable by a caller that already knows
 * the corresponding fact (its own IP, its own redeemed token), and POST /auth already returns the
 * same license-state codes.
 */
export function rejectIngressUpgrade(
  socket: Pick<Duplex, "destroyed" | "destroy"> & { write?: (chunk: string) => unknown },
  reason: UpgradeRejectReason,
  retryAfterSeconds?: number
): void {
  if (socket.destroyed) return;
  const status = UPGRADE_REJECT_STATUS[reason];
  // Reasons are compile-time constants; this only guarantees no header can ever be split even if
  // a future caller passes something dynamic.
  const safeReason = reason.replace(/[^a-z0-9_-]/gi, "").slice(0, 64) || "upgrade_failed";
  const body = JSON.stringify({ error: safeReason });
  const headers = [
    "HTTP/1.1 " + status + " " + (UPGRADE_REJECT_TEXT[status] ?? "Error"),
    "Connection: close",
    "Content-Type: application/json",
    "Content-Length: " + Buffer.byteLength(body),
    "X-Wails-Upgrade-Rejected: " + safeReason,
  ];
  if (Number.isInteger(retryAfterSeconds) && (retryAfterSeconds as number) > 0) {
    headers.push("Retry-After: " + Math.min(retryAfterSeconds as number, 3600));
  }
  try {
    socket.write?.(headers.join("\r\n") + "\r\n\r\n" + body);
  } catch {
    // A socket that died mid-write still has to be destroyed below.
  }
  socket.destroy();
}


/** This ingress server owns no other upgrade endpoint. Explicitly destroy every non-/ws upgrade
 * instead of returning from EventEmitter's callback and leaving the raw socket half-open. */
export function claimIngressUpgrade(
  socket: Pick<Duplex, "destroyed" | "destroy"> & { write?: (chunk: string) => unknown },
  requestUrl: string | undefined
): URL | null {
  let url: URL;
  try {
    url = new URL(requestUrl ?? "", "http://internal");
  } catch {
    rejectIngressUpgrade(socket, "invalid_upgrade_target");
    return null;
  }
  if (url.pathname !== "/ws" || url.search !== "") {
    rejectIngressUpgrade(socket, "invalid_upgrade_target");
    return null;
  }
  return url;
}

export const INGRESS_LIVENESS_PING_INTERVAL_MS = 15_000;
export const INGRESS_LIVENESS_MISSED_PING_LIMIT = 2;

/**
 * Terminates a socket whose peer stopped answering pings.
 *
 * Without this there is no dead-peer detection at all: an FXServer that vanished without a TCP
 * FIN (hard kill, crash, or a Cloudflare edge still holding the origin connection open) leaves a
 * socket object that looks OPEN forever. The ownership renewal timer then keeps re-extending that
 * license's lease every 5s, and the machine's next boot - which carries a fresh resourceBootId -
 * is refused with `concurrent_boot_active` for as long as the corpse survives. Observed in
 * production as ~62s of continuous refusal per restart.
 */
export function attachWebSocketLiveness(
  ws: Pick<WebSocket, "on" | "ping" | "terminate" | "readyState">,
  onDead: () => void = () => {},
  intervalMs = INGRESS_LIVENESS_PING_INTERVAL_MS,
  missedLimit = INGRESS_LIVENESS_MISSED_PING_LIMIT
): () => void {
  let missed = 0;
  const timer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (missed >= missedLimit) {
      stop();
      onDead();
      try {
        ws.terminate();
      } catch {
        // Already gone; the close handler still runs its own cleanup.
      }
      return;
    }
    missed += 1;
    try {
      ws.ping();
    } catch {
      // A failed ping counts as a miss; the next tick escalates.
    }
  }, intervalMs);
  timer.unref();
  const stop = () => clearInterval(timer);
  ws.on("pong", () => {
    missed = 0;
  });
  ws.on("close", stop);
  return stop;
}


export const INCUMBENT_PROBE_TIMEOUT_MS = 2_000;

type ProbeableSocket = Pick<
  WebSocket,
  "readyState" | "ping" | "terminate" | "once" | "off"
>;

/**
 * Challenges the incumbent socket of a license whose next boot was just refused, and reports
 * whether the lease is now worth re-acquiring.
 *
 * `acquireSocketOwnership` is oldest-wins on purpose, but the overwhelmingly common cause of a
 * refusal is the one case that guard was never meant to cover: the same machine restarted and the
 * previous boot's socket is a corpse no FIN ever arrived for. `attachWebSocketLiveness` finds that
 * on its own, but only after up to INGRESS_LIVENESS_PING_INTERVAL_MS *
 * INGRESS_LIVENESS_MISSED_PING_LIMIT - which is why every restart cost the operator ~15-30s of
 * `previous_session_active`, spread over a handful of full /auth + upgrade attempts that each
 * burned a single-use session token for nothing.
 *
 * A freshly authenticated boot for the same license, arriving from the same pinned IP, is the
 * earliest evidence available that the incumbent may be gone. Spend it inside the refused upgrade:
 * ping now, and on silence terminate the corpse so the caller can retry the acquisition in the
 * same request rather than sending the resource away to reconnect later.
 *
 * Resolves false - keep refusing - when the incumbent answers, which is exactly the genuine
 * second-concurrent-boot case this guard exists for, and when the incumbent is not held by this
 * instance at all (that socket still falls back to its own instance's liveness timer).
 */
export function createIncumbentProbe(
  lookup: (licenseId: string) => ProbeableSocket | undefined,
  timeoutMs = INCUMBENT_PROBE_TIMEOUT_MS,
  onTerminate: (licenseId: string) => void = (licenseId) => {
    console.warn(
      `[ingress-auth] terminating unresponsive incumbent socket for license ${licenseId} (refused boot probe)`
    );
  }
): (licenseId: string) => Promise<boolean> {
  // One probe per license at a time: a reconnect loop retrying every few seconds must join the
  // running probe instead of stacking deadlines against the same socket.
  const inFlight = new Map<string, Promise<boolean>>();

  return (licenseId: string) => {
    const running = inFlight.get(licenseId);
    if (running) return running;

    const incumbent = lookup(licenseId);
    if (!incumbent || incumbent.readyState !== WebSocket.OPEN) {
      return Promise.resolve(false);
    }

    const probe = new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (reclaimed: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        incumbent.off("pong", onPong);
        inFlight.delete(licenseId);
        resolve(reclaimed);
      };
      const onPong = () => finish(false);
      incumbent.once("pong", onPong);

      const deadline = setTimeout(() => {
        // Superseded or closed while we waited - the lease is on its way out either way.
        if (lookup(licenseId) !== incumbent) return finish(true);
        onTerminate(licenseId);
        try {
          incumbent.terminate();
        } catch {
          // Already gone; the close handler still releases the lease.
        }
        finish(true);
      }, timeoutMs);

      try {
        incumbent.ping();
      } catch {
        // A ping that cannot even be written is already a dead peer; the deadline reaps it.
      }
    });

    inFlight.set(licenseId, probe);
    return probe;
  };
}


/** Guards the raw Duplex while Redis/DB/IP authorization awaits. `handleUpgrade` installs ws's
 * own transport handlers only after those awaits, so an earlier socket Error would otherwise be
 * an unhandled EventEmitter error. The returned release transfers ownership immediately before
 * handleUpgrade. */
export function attachRawUpgradeErrorGuard(
  socket: Pick<Duplex, "destroyed" | "destroy" | "once" | "off">,
  onError: (error: Error) => void = (error) => {
    console.warn("Raw ingress upgrade socket error", error);
  }
): () => void {
  let active = true;
  const release = () => {
    if (!active) return;
    active = false;
    socket.off("error", handleError);
    socket.off("close", handleClose);
  };
  const handleError = (error: Error) => {
    onError(error);
    if (!socket.destroyed) socket.destroy();
    release();
  };
  const handleClose = () => {
    release();
  };
  socket.once("error", handleError);
  socket.once("close", handleClose);
  return release;
}

/** Node EventEmitter does not observe a Promise returned by an async `upgrade` listener. Keeping
 * the full Redis/DB/IP authorization path inside this wrapper prevents rejections from escaping as
 * unhandled promises and guarantees the raw socket cannot remain half-open. */
export async function runUpgradeSafely(
  socket: Pick<Duplex, "destroyed" | "destroy"> & { write?: (chunk: string) => unknown },
  operation: () => Promise<void>,
  onError: (error: unknown) => void = (error) => {
    console.error("Ingress WebSocket upgrade failed", error);
  }
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    onError(error);
    // Genuinely unexpected: answer 500 rather than closing mute, so the caller can tell a server
    // fault apart from an outage. Expected refusals answer their own status before reaching here.
    if (!socket.destroyed) rejectIngressUpgrade(socket, "upgrade_failed");
  }
}
