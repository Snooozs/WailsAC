import { createHash } from "node:crypto";

export const AUTH_PROTOCOL_VERSION = 4;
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
]);

export type IngressSessionMode = "full" | "update_only";

export function hashRedisIdentifier(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
