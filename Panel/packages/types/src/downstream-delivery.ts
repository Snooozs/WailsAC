/**
 * Internal Redis protocol used to prove that an ingress instance accepted a downstream command
 * for the currently-open FiveM socket. Redis' PUBLISH subscriber count cannot provide that
 * guarantee: every ingress instance subscribes globally, including instances that do not own the
 * target license's socket.
 */

export const DOWNSTREAM_DELIVERY_PROTOCOL = "wails-downstream-delivery-v2" as const;
export const DOWNSTREAM_ACK_PROTOCOL = "wails-downstream-ack-v1" as const;
export const DOWNSTREAM_ACK_CHANNEL_PREFIX = "wails:downstream:ack:";
export const INGRESS_SOCKET_OWNER_KEY_PREFIX = "ingress:socket-owner:";
export const INGRESS_SOCKET_OWNER_TAKEOVER_CHANNEL_PREFIX =
  "ingress:socket-owner-takeover:";

const DELIVERY_ID_PATTERN = /^[a-f0-9]{32}$/;
const LICENSE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ACK_CHANNEL_PATTERN = /^wails:downstream:ack:[a-f0-9]{32}$/;
const OWNER_GENERATION_PATTERN = /^[1-9][0-9]{0,18}$/;
const OWNER_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export type DownstreamSocketTarget = {
  generation: string;
  ownerToken: string;
};

export type DownstreamDeliveryMetadata = {
  id: string;
  ackChannel: string;
};

export type DownstreamDeliveryEnvelope = {
  protocol: typeof DOWNSTREAM_DELIVERY_PROTOCOL;
  delivery: DownstreamDeliveryMetadata;
  target: DownstreamSocketTarget;
  event: Record<string, unknown>;
};

export type DownstreamDeliveryAck = {
  protocol: typeof DOWNSTREAM_ACK_PROTOCOL;
  deliveryId: string;
  licenseId: string;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

export function isDownstreamDeliveryId(value: unknown): value is string {
  return typeof value === "string" && DELIVERY_ID_PATTERN.test(value);
}

export function isDownstreamLicenseId(value: unknown): value is string {
  return typeof value === "string" && LICENSE_ID_PATTERN.test(value);
}

export function isDownstreamAckChannel(value: unknown): value is string {
  return typeof value === "string" && ACK_CHANNEL_PATTERN.test(value);
}

export function isDownstreamSocketTarget(
  value: unknown
): value is DownstreamSocketTarget {
  return (
    isPlainRecord(value)
    && hasExactKeys(value, ["generation", "ownerToken"])
    && typeof value.generation === "string"
    && OWNER_GENERATION_PATTERN.test(value.generation)
    && typeof value.ownerToken === "string"
    && OWNER_TOKEN_PATTERN.test(value.ownerToken)
  );
}

export function ingressSocketOwnerKey(licenseId: string): string {
  if (!isDownstreamLicenseId(licenseId)) {
    throw new TypeError("invalid_downstream_license_id");
  }
  return `${INGRESS_SOCKET_OWNER_KEY_PREFIX}{${licenseId}}:lease`;
}

export function ingressSocketOwnerGenerationKey(licenseId: string): string {
  if (!isDownstreamLicenseId(licenseId)) {
    throw new TypeError("invalid_downstream_license_id");
  }
  return `${INGRESS_SOCKET_OWNER_KEY_PREFIX}{${licenseId}}:generation`;
}

export function ingressSocketOwnerTakeoverChannel(licenseId: string): string {
  if (!isDownstreamLicenseId(licenseId)) {
    throw new TypeError("invalid_downstream_license_id");
  }
  return `${INGRESS_SOCKET_OWNER_TAKEOVER_CHANNEL_PREFIX}${licenseId}`;
}

export function encodeIngressSocketOwner(
  target: DownstreamSocketTarget
): string {
  if (!isDownstreamSocketTarget(target)) {
    throw new TypeError("invalid_downstream_socket_target");
  }
  return `${target.generation}:${target.ownerToken}`;
}

export function parseIngressSocketOwner(
  value: unknown
): DownstreamSocketTarget | null {
  if (typeof value !== "string") return null;
  const separator = value.indexOf(":");
  if (separator < 1 || value.indexOf(":", separator + 1) !== -1) return null;
  const target = {
    generation: value.slice(0, separator),
    ownerToken: value.slice(separator + 1),
  };
  return isDownstreamSocketTarget(target) ? target : null;
}

export function parseDownstreamDeliveryEnvelope(
  value: unknown
): DownstreamDeliveryEnvelope | null {
  if (
    !isPlainRecord(value)
    || !hasExactKeys(value, ["protocol", "delivery", "target", "event"])
    || value.protocol !== DOWNSTREAM_DELIVERY_PROTOCOL
    || !isPlainRecord(value.delivery)
    || !hasExactKeys(value.delivery, ["id", "ackChannel"])
    || !isDownstreamDeliveryId(value.delivery.id)
    || !isDownstreamAckChannel(value.delivery.ackChannel)
    || !isDownstreamSocketTarget(value.target)
    || !isPlainRecord(value.event)
  ) {
    return null;
  }

  return {
    protocol: DOWNSTREAM_DELIVERY_PROTOCOL,
    delivery: {
      id: value.delivery.id,
      ackChannel: value.delivery.ackChannel,
    },
    target: value.target,
    event: value.event,
  };
}

export function parseDownstreamDeliveryAck(value: unknown): DownstreamDeliveryAck | null {
  if (
    !isPlainRecord(value)
    || !hasExactKeys(value, ["protocol", "deliveryId", "licenseId"])
    || value.protocol !== DOWNSTREAM_ACK_PROTOCOL
    || !isDownstreamDeliveryId(value.deliveryId)
    || !isDownstreamLicenseId(value.licenseId)
  ) {
    return null;
  }

  return {
    protocol: DOWNSTREAM_ACK_PROTOCOL,
    deliveryId: value.deliveryId,
    licenseId: value.licenseId,
  };
}
