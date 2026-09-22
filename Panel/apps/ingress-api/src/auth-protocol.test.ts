import { describe, expect, it } from "vitest";
import {
  AUTH_CAPABILITIES,
  AUTH_PROTOCOL_VERSION,
  LEGACY_UPDATE_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  hashRedisIdentifier,
} from "./auth-protocol.js";

describe("IP-pinned ingress authentication protocol", () => {
  it("advertises the control-plane-encrypted direct-auth protocol", () => {
    expect(AUTH_PROTOCOL_VERSION).toBe(5);
    expect(LEGACY_UPDATE_PROTOCOL_VERSION).toBe(3);
    expect(POLICY_SCHEMA_VERSION).toBe(1);
    expect(AUTH_CAPABILITIES).toEqual([
      "policy-over-websocket-v1",
      "signed-update-only-v1",
      "evidence-one-shot-v1",
      "control-plane-crypto-v1",
    ]);
  });

  it("hashes Redis identifiers deterministically without returning the source value", () => {
    const source = "sensitive-session-token";
    const digest = hashRedisIdentifier(source);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toContain(source);
    expect(hashRedisIdentifier(source)).toBe(digest);
  });
});
