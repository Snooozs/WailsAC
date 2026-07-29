import type Redis from "ioredis";

const REDEEMED_SESSION_TTL_SECONDS = 300;
const SESSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const SESSION_PROTOCOL_PATTERN = /^wails-v3\.auth\.([a-f0-9]{64})$/;

export function isValidSessionToken(token: string): boolean {
  return SESSION_TOKEN_PATTERN.test(token);
}

export function pendingSessionKey(token: string): string {
  return `ingress:pending-session:${token}`;
}

export function redeemedSessionKey(token: string): string {
  return `ingress:redeemed-session:${token}`;
}

export type SessionTokenRedemption =
  | { status: "redeemed" }
  | { status: "replayed" }
  | { status: "license_mismatch" }
  | { status: "unknown" };

type SessionTokenRedis = Pick<Redis, "eval">;

const REDEEM_FOR_LICENSE_SCRIPT = `
local pending = redis.call("GET", KEYS[1])
if pending then
  if pending ~= ARGV[1] then
    return -1
  end
  redis.call("DEL", KEYS[1])
  redis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[2])
  return 1
end
local redeemed = redis.call("GET", KEYS[2])
if redeemed == ARGV[1] then
  return 2
end
if redeemed then
  return -1
end
return 0
`;

export function sessionTokenFromAuthorizationHeader(
  authorization: string | string[] | undefined
): string | null {
  if (typeof authorization !== "string") return null;
  const match = /^Bearer ([a-f0-9]{64})$/.exec(authorization);
  return match?.[1] ?? null;
}

export function sessionTokenFromProtocolHeader(
  protocolHeader: string | string[] | undefined
): { token: string; protocol: string } | null {
  if (typeof protocolHeader !== "string") return null;
  const match = SESSION_PROTOCOL_PATTERN.exec(protocolHeader);
  return match ? { token: match[1]!, protocol: protocolHeader } : null;
}

export type UpgradeSessionCredential = {
  token: string;
  protocol?: string;
};

/**
 * Node's `ws` client can carry an Authorization header, while the standards-compatible global
 * WebSocket API cannot. It can, however, carry one exact RFC subprotocol. Accept either transport
 * form, never both, and reject comma-separated/multiple protocol offers so ws cannot negotiate a
 * different protocol than the credential this authorization path inspected.
 */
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

/** Atomically consumes a pending token only when it belongs to the already IP-authorized license.
 * The Redis script keeps a mismatched caller from deleting the rightful server's pending token,
 * and records successful redemption in the same atomic operation for deterministic replay
 * rejection. */
export async function redeemSessionToken(
  redis: SessionTokenRedis,
  token: string,
  expectedLicenseId: string
): Promise<SessionTokenRedemption> {
  if (!isValidSessionToken(token) || !expectedLicenseId) return { status: "unknown" };

  const result = Number(await redis.eval(
    REDEEM_FOR_LICENSE_SCRIPT,
    2,
    pendingSessionKey(token),
    redeemedSessionKey(token),
    expectedLicenseId,
    String(REDEEMED_SESSION_TTL_SECONDS)
  ));
  if (result === 1) return { status: "redeemed" };
  if (result === 2) return { status: "replayed" };
  if (result === -1) return { status: "license_mismatch" };
  return { status: "unknown" };
}
