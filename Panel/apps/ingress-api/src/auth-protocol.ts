import { createHash } from "node:crypto";

// v5: the /auth handshake and every WebSocket frame after it are wrapped in the
// control-plane-crypto.ts layer (X25519 ECDH, Ed25519-signed by the server, AES-256-GCM). A
// plaintext request claiming protocolVersion 5 is never valid — see auth.ts's CONTROL_PLANE_ONLY
// guard — only the encrypted envelope may speak it. A v4 resource (still plaintext) gets 426
// protocol_upgrade_required exactly as any older version always has, self-heals via the existing
// legacy update-only path, and comes back speaking v5 once it has downloaded the new bundle.
export const AUTH_PROTOCOL_VERSION = 5;
// Protocol v3 remains a tightly-scoped, IP-pinned bootstrap for downloading a strictly newer
// signed resource. It is never a normal control-plane session and is intentionally omitted from
// the supported list.
export const LEGACY_UPDATE_PROTOCOL_VERSION = 3;
export const POLICY_SCHEMA_VERSION = 1;
export const SUPPORTED_AUTH_PROTOCOL_VERSIONS = Object.freeze([AUTH_PROTOCOL_VERSION]);
export const SUPPORTED_POLICY_SCHEMA_VERSIONS = Object.freeze([POLICY_SCHEMA_VERSION]);
export const AUTH_CAPABILITIES = Object.freeze([
  "policy-over-websocket-v1",
  "signed-update-only-v1",
  "evidence-one-shot-v1",
  "control-plane-crypto-v1",
]);

export type IngressSessionMode = "full" | "update_only";

export function hashRedisIdentifier(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
