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
  "reportIntegrity",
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
  | { type: "reportIntegrity"; payload: unknown }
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

/** This ingress server owns no other upgrade endpoint. Explicitly destroy every non-/ws upgrade
 * instead of returning from EventEmitter's callback and leaving the raw socket half-open. */
export function claimIngressUpgrade(
  socket: { destroy(error?: Error): unknown },
  requestUrl: string | undefined
): URL | null {
  let url: URL;
  try {
    url = new URL(requestUrl ?? "", "http://internal");
  } catch {
    socket.destroy();
    return null;
  }
  if (url.pathname !== "/ws" || url.search !== "") {
    socket.destroy();
    return null;
  }
  return url;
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
  socket: { destroyed: boolean; destroy(error?: Error): unknown },
  operation: () => Promise<void>,
  onError: (error: unknown) => void = (error) => {
    console.error("Ingress WebSocket upgrade failed", error);
  }
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    onError(error);
    if (!socket.destroyed) socket.destroy();
  }
}
