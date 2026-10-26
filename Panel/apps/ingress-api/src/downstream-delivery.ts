import {
  DOWNSTREAM_ACK_PROTOCOL,
  type DownstreamDeliveryMetadata,
  type DownstreamSocketTarget,
  parseDownstreamDeliveryEnvelope,
} from "@wails/types";

const ALLOWED_DOWNSTREAM_TYPES = new Set([
  "session:invalidate",
  "configuration:update",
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
  "ingame:refresh",
]);

// Configuration is a Postgres-authoritative wake-up hint, not a socket command. It deliberately
// remains on the raw/best-effort path and must never produce a delivery acknowledgement.
const ACKNOWLEDGEABLE_DOWNSTREAM_TYPES = new Set([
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
  "ingame:refresh",
]);
const RAW_DOWNSTREAM_TYPES = new Set([
  "configuration:update",
  "session:invalidate",
]);

export type DecodedDownstreamMessage = {
  event: Record<string, unknown> & { type: string };
  forwardMessage: string;
  delivery: DownstreamDeliveryMetadata | null;
  target: DownstreamSocketTarget | null;
};

export type DownstreamSocketLike = {
  readyState: number;
  OPEN: number;
  send: (message: string, callback: (error?: Error) => void) => void;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Decodes either a raw DB-authoritative wake-up or the strict delivery envelope used for commands
 * that require a socket-specific ACK. The wrapper is always stripped before anything reaches the
 * FiveM socket.
 */
export function decodeDownstreamMessage(message: string): DecodedDownstreamMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return null;
  }

  const envelope = parseDownstreamDeliveryEnvelope(parsed);
  if (
    !envelope
    && isPlainRecord(parsed)
    && (
      Object.prototype.hasOwnProperty.call(parsed, "protocol")
      || Object.prototype.hasOwnProperty.call(parsed, "delivery")
      || Object.prototype.hasOwnProperty.call(parsed, "target")
      || Object.prototype.hasOwnProperty.call(parsed, "event")
    )
  ) {
    // A malformed delivery wrapper must not be reinterpreted as a raw configuration/invalidation
    // message merely because an attacker or buggy publisher also supplied a top-level `type`.
    return null;
  }
  const event = envelope?.event ?? parsed;
  if (
    !isPlainRecord(event)
    || typeof event.type !== "string"
    || !ALLOWED_DOWNSTREAM_TYPES.has(event.type)
  ) {
    return null;
  }
  if (envelope) {
    if (!ACKNOWLEDGEABLE_DOWNSTREAM_TYPES.has(event.type)) return null;
  } else if (!RAW_DOWNSTREAM_TYPES.has(event.type)) {
    return null;
  }

  return {
    event: event as Record<string, unknown> & { type: string },
    forwardMessage: JSON.stringify(event),
    delivery: envelope?.delivery ?? null,
    target: envelope?.target ?? null,
  };
}

export function encodeDownstreamDeliveryAck(
  delivery: DownstreamDeliveryMetadata,
  licenseId: string
): string {
  return JSON.stringify({
    protocol: DOWNSTREAM_ACK_PROTOCOL,
    deliveryId: delivery.id,
    licenseId,
  });
}

/**
 * Queues a frame only on the caller's current open socket and reports acceptance only after the
 * WebSocket send callback succeeds. The second ownership check closes the reconnect race where an
 * old socket was current when send started but got superseded before it accepted the frame.
 */
export function sendToCurrentDownstreamSocket(
  socket: DownstreamSocketLike,
  message: string,
  isCurrent: () => boolean,
  onAccepted: () => void,
  onError: (error: unknown) => void
): boolean {
  if (!isCurrent() || socket.readyState !== socket.OPEN) return false;

  try {
    socket.send(message, (error) => {
      if (error) {
        onError(error);
        return;
      }
      if (isCurrent()) onAccepted();
    });
    return true;
  } catch (error) {
    onError(error);
    return false;
  }
}
