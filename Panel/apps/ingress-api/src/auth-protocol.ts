import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

export const AUTH_PROTOCOL_VERSION = 4;
// Protocol v3 is accepted only as a tightly-scoped, IP-pinned bootstrap for downloading a
// strictly newer signed resource for an installation that has not enrolled its first identity.
// It is never a normal control-plane session and is intentionally omitted from the supported list.
export const LEGACY_UPDATE_PROTOCOL_VERSION = 3;
export const POLICY_SCHEMA_VERSION = 1;
export const SUPPORTED_AUTH_PROTOCOL_VERSIONS = Object.freeze([AUTH_PROTOCOL_VERSION]);
export const SUPPORTED_POLICY_SCHEMA_VERSIONS = Object.freeze([POLICY_SCHEMA_VERSION]);
export const AUTH_CAPABILITIES = Object.freeze([
  "installation-ed25519-v1",
  "policy-over-websocket-v1",
  "signed-update-only-v1",
  "evidence-one-shot-v1",
]);

export type IngressSessionMode = "full" | "update_only";

export type InstallationIdentity = {
  publicKey: string;
  keyId: string;
  keyObject: KeyObject;
};

export type AuthProofFields = {
  challenge: string;
  version: string;
  protocolVersion: number;
  policySchemaVersion: number;
  bootId: string;
  keyId: string;
  publicKey: string;
  serverName?: string;
};

function canonicalBase64(value: string, maxBytes: number): Buffer | null {
  if (
    value.length < 1
    || value.length > Math.ceil(maxBytes / 3) * 4
    || value.length % 4 !== 0
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.length <= maxBytes && decoded.toString("base64") === value
    ? decoded
    : null;
}

export function parseInstallationIdentity(
  publicKey: string,
  claimedKeyId: string
): InstallationIdentity | null {
  if (!/^[a-f0-9]{64}$/.test(claimedKeyId)) return null;
  const der = canonicalBase64(publicKey, 64);
  if (!der) return null;
  try {
    const keyObject = createPublicKey({ key: der, format: "der", type: "spki" });
    if (keyObject.asymmetricKeyType !== "ed25519") return null;
    const canonicalDer = keyObject.export({ format: "der", type: "spki" });
    if (!Buffer.isBuffer(canonicalDer) || !timingSafeEqual(canonicalDer, der)) return null;
    const keyId = createHash("sha256").update(canonicalDer).digest("hex");
    if (!timingSafeEqual(Buffer.from(keyId, "hex"), Buffer.from(claimedKeyId, "hex"))) {
      return null;
    }
    return { publicKey, keyId, keyObject };
  } catch {
    return null;
  }
}

export function canonicalAuthProofBytes(fields: AuthProofFields): Buffer {
  return Buffer.from(JSON.stringify({
    purpose: "wails-ingress-auth-v4",
    challenge: fields.challenge,
    version: fields.version,
    protocolVersion: fields.protocolVersion,
    policySchemaVersion: fields.policySchemaVersion,
    bootId: fields.bootId,
    keyId: fields.keyId,
    publicKey: fields.publicKey,
    serverName: fields.serverName ?? "",
  }), "utf8");
}

export function verifyAuthProof(
  fields: AuthProofFields,
  signature: string,
  identity: InstallationIdentity
): boolean {
  const signatureBytes = canonicalBase64(signature, 64);
  if (!signatureBytes || signatureBytes.length !== 64) return false;
  try {
    return verify(null, canonicalAuthProofBytes(fields), identity.keyObject, signatureBytes);
  } catch {
    return false;
  }
}

export function hashRedisIdentifier(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
