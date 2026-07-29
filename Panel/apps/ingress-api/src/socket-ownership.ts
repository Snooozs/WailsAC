import { randomBytes } from "node:crypto";
import type Redis from "ioredis";
import {
  encodeIngressSocketOwner,
  ingressSocketOwnerGenerationKey,
  ingressSocketOwnerKey,
  ingressSocketOwnerTakeoverChannel,
  isDownstreamLicenseId,
  parseIngressSocketOwner,
  type DownstreamSocketTarget,
} from "@wails/types";

export const SOCKET_OWNERSHIP_LEASE_TTL_MS = 15_000;
export const SOCKET_OWNERSHIP_RENEW_INTERVAL_MS = 5_000;

type OwnershipRedis = Pick<Redis, "eval" | "get">;

export type SocketOwnership = DownstreamSocketTarget & {
  licenseId: string;
  value: string;
};

const ACQUIRE_SCRIPT = `
local generation = redis.call("INCR", KEYS[2])
local owner = tostring(generation) .. ":" .. ARGV[1]
redis.call("SET", KEYS[1], owner, "PX", ARGV[2])
redis.call("PUBLISH", ARGV[3], owner)
return owner
`;

const RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then
  return 0
end
redis.call("PEXPIRE", KEYS[1], ARGV[2])
return 1
`;

const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then
  return 0
end
redis.call("DEL", KEYS[1])
return 1
`;

const PUBLISH_IF_CURRENT_SCRIPT = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then
  return 0
end
return redis.call("PUBLISH", ARGV[2], ARGV[3])
`;

function ownershipFromValue(
  licenseId: string,
  value: unknown
): SocketOwnership {
  const target = parseIngressSocketOwner(value);
  if (!target || typeof value !== "string") {
    throw new Error("invalid_socket_ownership_response");
  }
  return { licenseId, ...target, value };
}

export async function acquireSocketOwnership(
  redis: OwnershipRedis,
  licenseId: string,
  ownerToken = randomBytes(32).toString("hex"),
  leaseTtlMs = SOCKET_OWNERSHIP_LEASE_TTL_MS
): Promise<SocketOwnership> {
  if (
    !isDownstreamLicenseId(licenseId)
    || !/^[a-f0-9]{64}$/.test(ownerToken)
    || !Number.isSafeInteger(leaseTtlMs)
    || leaseTtlMs < 1_000
    || leaseTtlMs > 120_000
  ) {
    throw new TypeError("invalid_socket_ownership_request");
  }
  const value = await redis.eval(
    ACQUIRE_SCRIPT,
    2,
    ingressSocketOwnerKey(licenseId),
    ingressSocketOwnerGenerationKey(licenseId),
    ownerToken,
    String(leaseTtlMs),
    ingressSocketOwnerTakeoverChannel(licenseId)
  );
  return ownershipFromValue(licenseId, value);
}

export async function isSocketOwnershipCurrent(
  redis: OwnershipRedis,
  ownership: SocketOwnership
): Promise<boolean> {
  return await redis.get(ingressSocketOwnerKey(ownership.licenseId)) === ownership.value;
}

export async function enforceSocketOwnership(
  redis: OwnershipRedis,
  ownership: SocketOwnership,
  onLost: (reason: unknown) => void
): Promise<boolean> {
  try {
    if (await isSocketOwnershipCurrent(redis, ownership)) return true;
    onLost("owner_mismatch");
  } catch (error) {
    onLost(error);
  }
  return false;
}

export async function renewSocketOwnership(
  redis: OwnershipRedis,
  ownership: SocketOwnership,
  leaseTtlMs = SOCKET_OWNERSHIP_LEASE_TTL_MS
): Promise<boolean> {
  const result = Number(await redis.eval(
    RENEW_SCRIPT,
    1,
    ingressSocketOwnerKey(ownership.licenseId),
    ownership.value,
    String(leaseTtlMs)
  ));
  return result === 1;
}

export async function releaseSocketOwnership(
  redis: OwnershipRedis,
  ownership: SocketOwnership
): Promise<boolean> {
  const result = Number(await redis.eval(
    RELEASE_SCRIPT,
    1,
    ingressSocketOwnerKey(ownership.licenseId),
    ownership.value
  ));
  return result === 1;
}

export async function publishIfSocketOwnerCurrent(
  redis: OwnershipRedis,
  ownership: SocketOwnership,
  channel: string,
  message: string
): Promise<number> {
  const result = Number(await redis.eval(
    PUBLISH_IF_CURRENT_SCRIPT,
    1,
    ingressSocketOwnerKey(ownership.licenseId),
    ownership.value,
    channel,
    message
  ));
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new Error("invalid_owner_publish_response");
  }
  return result;
}

export function socketOwnershipMatchesTarget(
  ownership: SocketOwnership,
  target: DownstreamSocketTarget
): boolean {
  return (
    ownership.generation === target.generation
    && ownership.ownerToken === target.ownerToken
    && ownership.value === encodeIngressSocketOwner({
      generation: target.generation,
      ownerToken: target.ownerToken,
    })
  );
}
