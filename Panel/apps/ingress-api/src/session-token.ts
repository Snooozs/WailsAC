import type Redis from "ioredis";
import {
  AUTH_PROTOCOL_VERSION,
  LEGACY_UPDATE_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  hashRedisIdentifier,
  type IngressSessionMode,
} from "./auth-protocol.js";
import {
  isControlPlaneSessionKeys,
  type ControlPlaneSessionKeys,
} from "./control-plane-crypto.js";

const REDEEMED_SESSION_TTL_SECONDS = 300;
const SESSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const SESSION_PROTOCOL_PATTERN = new RegExp(
  `^wails-v(${LEGACY_UPDATE_PROTOCOL_VERSION}|${AUTH_PROTOCOL_VERSION})\\.auth\\.([a-f0-9]{64})$`
);
const BOOT_ID_PATTERN = /^[a-f0-9]{64}$/;

export type PendingSessionRecord = {
  licenseId: string;
  callerIp: string;
  bootId: string;
  protocolVersion: number;
  policySchemaVersion: number;
  clientVersion: string;
  sessionMode: IngressSessionMode;
  serverName?: string;
  // Present exactly when protocolVersion === AUTH_PROTOCOL_VERSION (a session that completed the
  // control-plane key exchange at /auth). Absent for a LEGACY_UPDATE_PROTOCOL_VERSION session,
  // which never runs the exchange at all — see control-plane-crypto.ts's module comment for why a
  // raw update-only bootstrap has no key to encrypt with in the first place. ws.ts's upgrade
  // handler enforces the presence/absence invariant itself; isPendingSessionRecord below only
  // validates the shape of whatever is there.
  controlPlane?: ControlPlaneSessionKeys;
};

export function isValidSessionToken(token: string): boolean {
  return SESSION_TOKEN_PATTERN.test(token);
}

function sessionTokenDigest(token: string): string {
  return hashRedisIdentifier(token);
}

export function pendingSessionKey(token: string): string {
  return `ingress:pending-session:${sessionTokenDigest(token)}`;
}

export function pendingSessionIndexKey(licenseId: string, bootId: string): string {
  return `ingress:pending-session-index:${hashRedisIdentifier(`${licenseId}\n${bootId}`)}`;
}

export function redeemedSessionKey(token: string): string {
  return `ingress:redeemed-session:${sessionTokenDigest(token)}`;
}

function isPendingSessionRecord(value: unknown): value is PendingSessionRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).every((key) => new Set([
    "licenseId",
    "callerIp",
    "bootId",
    "protocolVersion",
    "policySchemaVersion",
    "clientVersion",
    "sessionMode",
    "serverName",
    "controlPlane",
  ]).has(key))
    && (record.controlPlane === undefined || isControlPlaneSessionKeys(record.controlPlane))
    && typeof record.licenseId === "string"
    && record.licenseId.length >= 1
    && record.licenseId.length <= 128
    && typeof record.callerIp === "string"
    && record.callerIp.length >= 1
    && record.callerIp.length <= 64
    && typeof record.bootId === "string"
    && BOOT_ID_PATTERN.test(record.bootId)
    && typeof record.clientVersion === "string"
    && record.clientVersion.length >= 1
    && record.clientVersion.length <= 64
    && (
      (
        record.protocolVersion === AUTH_PROTOCOL_VERSION
        && record.policySchemaVersion === POLICY_SCHEMA_VERSION
        && (record.sessionMode === "full" || record.sessionMode === "update_only")
      )
      || (
        record.protocolVersion === LEGACY_UPDATE_PROTOCOL_VERSION
        && record.policySchemaVersion === 0
        && record.sessionMode === "update_only"
      )
    )
    && (record.serverName === undefined
      || (typeof record.serverName === "string"
        && record.serverName.length >= 1
        && record.serverName.length <= 100));
}

type SessionTokenRedis = Pick<Redis, "eval">;

const ISSUE_SESSION_SCRIPT = `
local previous = redis.call("GET", KEYS[2])
if previous then
  redis.call("DEL", ARGV[1] .. previous)
end
redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[3])
redis.call("SET", KEYS[2], ARGV[4], "EX", ARGV[3])
return 1
`;

const REDEEM_FOR_LICENSE_SCRIPT = `
local pending = redis.call("GET", KEYS[1])
if pending then
  local ok, decoded = pcall(cjson.decode, pending)
  if not ok or type(decoded) ~= "table" or decoded.licenseId ~= ARGV[1] then
    return {-1}
  end
  redis.call("DEL", KEYS[1])
  redis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[2])
  return {1, pending}
end
local redeemed = redis.call("GET", KEYS[2])
if redeemed == ARGV[1] then
  return {2}
end
if redeemed then
  return {-1}
end
return {0}
`;

export async function issuePendingSessionToken(
  redis: SessionTokenRedis,
  token: string,
  record: PendingSessionRecord,
  ttlSeconds: number
): Promise<void> {
  if (
    !isValidSessionToken(token)
    || !isPendingSessionRecord(record)
    || !Number.isSafeInteger(ttlSeconds)
    || ttlSeconds < 15
    || ttlSeconds > 120
  ) throw new TypeError("invalid_pending_session");
  const digest = sessionTokenDigest(token);
  await redis.eval(
    ISSUE_SESSION_SCRIPT,
    2,
    pendingSessionKey(token),
    pendingSessionIndexKey(record.licenseId, record.bootId),
    "ingress:pending-session:",
    JSON.stringify(record),
    String(ttlSeconds),
    digest
  );
}

export type SessionTokenRedemption =
  | { status: "redeemed"; session: PendingSessionRecord }
  | { status: "replayed" }
  | { status: "license_mismatch" }
  | { status: "unknown" };

export function sessionTokenFromAuthorizationHeader(
  authorization: string | string[] | undefined
): string | null {
  if (typeof authorization !== "string") return null;
  const match = /^Bearer ([a-f0-9]{64})$/.exec(authorization);
  return match?.[1] ?? null;
}

export function sessionTokenFromProtocolHeader(
  protocolHeader: string | string[] | undefined
): { token: string; protocol: string; protocolVersion: number } | null {
  if (typeof protocolHeader !== "string") return null;
  const match = SESSION_PROTOCOL_PATTERN.exec(protocolHeader);
  return match ? {
    token: match[2]!,
    protocol: protocolHeader,
    protocolVersion: Number(match[1]),
  } : null;
}

export type UpgradeSessionCredential = {
  token: string;
  protocol?: string;
  protocolVersion?: number;
};

export function sessionCredentialFromUpgradeHeaders(
  authorization: string | string[] | undefined,
  protocolHeader: string | string[] | undefined
): UpgradeSessionCredential | null {
  const hasAuthorizationHeader = authorization !== undefined;
  const hasProtocolHeader = protocolHeader !== undefined;
  if (hasAuthorizationHeader === hasProtocolHeader) return null;
  const authorizationToken = sessionTokenFromAuthorizationHeader(authorization);
  const protocolCredential = sessionTokenFromProtocolHeader(protocolHeader);
  if (authorizationToken) return { token: authorizationToken };
  return protocolCredential ?? null;
}

export async function redeemSessionToken(
  redis: SessionTokenRedis,
  token: string,
  expectedLicenseId: string
): Promise<SessionTokenRedemption> {
  if (!isValidSessionToken(token) || !expectedLicenseId) return { status: "unknown" };

  const raw = await redis.eval(
    REDEEM_FOR_LICENSE_SCRIPT,
    2,
    pendingSessionKey(token),
    redeemedSessionKey(token),
    expectedLicenseId,
    String(REDEEMED_SESSION_TTL_SECONDS)
  );
  if (!Array.isArray(raw) || raw.length < 1) return { status: "unknown" };
  const status = Number(raw[0]);
  if (status === 1 && typeof raw[1] === "string") {
    try {
      const session: unknown = JSON.parse(raw[1]);
      if (isPendingSessionRecord(session)) return { status: "redeemed", session };
    } catch {
      return { status: "unknown" };
    }
    return { status: "unknown" };
  }
  if (status === 2) return { status: "replayed" };
  if (status === -1) return { status: "license_mismatch" };
  return { status: "unknown" };
}
