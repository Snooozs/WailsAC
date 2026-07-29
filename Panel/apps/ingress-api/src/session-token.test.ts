import { describe, expect, it, vi } from "vitest";

import {
  isValidSessionToken,
  pendingSessionKey,
  redeemSessionToken,
  redeemedSessionKey,
  sessionCredentialFromUpgradeHeaders,
  sessionTokenFromAuthorizationHeader,
  sessionTokenFromProtocolHeader,
} from "./session-token.js";

const VALID_TOKEN = "a".repeat(64);

function inMemoryRedis(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    client: {
      eval: vi.fn(async (
        _script: string,
        _keyCount: number,
        pendingKey: string,
        redeemedKey: string,
        expectedLicenseId: string
      ) => {
        const pending = values.get(pendingKey);
        if (pending) {
          if (pending !== expectedLicenseId) return -1;
          values.delete(pendingKey);
          values.set(redeemedKey, expectedLicenseId);
          return 1;
        }
        const redeemed = values.get(redeemedKey);
        if (redeemed === expectedLicenseId) return 2;
        return redeemed ? -1 : 0;
      }),
    },
  };
}

describe("single-use ingress session tokens", () => {
  it("allows only one of two concurrent redemptions to obtain the license context", async () => {
    const token = VALID_TOKEN;
    const redis = inMemoryRedis({ [pendingSessionKey(token)]: "license-1" });

    const results = await Promise.all([
      redeemSessionToken(redis.client as never, token, "license-1"),
      redeemSessionToken(redis.client as never, token, "license-1"),
    ]);

    expect(results.filter((result) => result.status === "redeemed")).toHaveLength(1);
    expect(results.filter((result) => result.status === "replayed")).toHaveLength(1);
    expect(redis.client.eval).toHaveBeenCalledTimes(2);
    expect(redis.values.has(pendingSessionKey(token))).toBe(false);
    expect(redis.values.get(redeemedSessionKey(token))).toBe("license-1");
  });

  it("does not authorize a token that was never issued", async () => {
    const redis = inMemoryRedis({});
    await expect(
      redeemSessionToken(redis.client as never, VALID_TOKEN, "license-1")
    ).resolves.toEqual({ status: "unknown" });
  });

  it("does not consume a valid token from a caller bound to another license", async () => {
    const redis = inMemoryRedis({
      [pendingSessionKey(VALID_TOKEN)]: "license-victim",
    });
    await expect(
      redeemSessionToken(redis.client as never, VALID_TOKEN, "license-attacker")
    ).resolves.toEqual({ status: "license_mismatch" });
    expect(redis.values.get(pendingSessionKey(VALID_TOKEN))).toBe("license-victim");
  });

  it("rejects malformed tokens before constructing or looking up Redis keys", async () => {
    const redis = inMemoryRedis({});
    for (const token of [
      "",
      "a".repeat(63),
      "a".repeat(65),
      "A".repeat(64),
      "g".repeat(64),
      `${"a".repeat(64)}:suffix`,
    ]) {
      expect(isValidSessionToken(token)).toBe(false);
      await expect(
        redeemSessionToken(redis.client as never, token, "license-1")
      ).resolves.toEqual({ status: "unknown" });
    }
    expect(redis.client.eval).not.toHaveBeenCalled();
  });

  it("propagates a Redis redemption failure to the upgrade safety wrapper", async () => {
    const redis = inMemoryRedis({});
    redis.client.eval.mockRejectedValueOnce(new Error("redis unavailable"));
    await expect(
      redeemSessionToken(redis.client as never, VALID_TOKEN, "license-1")
    ).rejects.toThrow("redis unavailable");
  });

  it("accepts only an exact Bearer header and never a query-style value", () => {
    expect(sessionTokenFromAuthorizationHeader(`Bearer ${VALID_TOKEN}`)).toBe(VALID_TOKEN);
    expect(sessionTokenFromAuthorizationHeader(VALID_TOKEN)).toBeNull();
    expect(sessionTokenFromAuthorizationHeader(`bearer ${VALID_TOKEN}`)).toBeNull();
    expect(sessionTokenFromAuthorizationHeader([`Bearer ${VALID_TOKEN}`])).toBeNull();
  });

  it("accepts one exact WebSocket subprotocol for standards-compatible clients", () => {
    const protocol = `wails-v3.auth.${VALID_TOKEN}`;
    expect(sessionTokenFromProtocolHeader(protocol)).toEqual({
      token: VALID_TOKEN,
      protocol,
    });
    expect(sessionTokenFromProtocolHeader(`${protocol}, chat`)).toBeNull();
    expect(sessionTokenFromProtocolHeader([protocol])).toBeNull();
    expect(sessionTokenFromProtocolHeader(`wails-v2.auth.${VALID_TOKEN}`)).toBeNull();
  });

  it("accepts exactly one credential transport and rejects ambiguous upgrades", () => {
    const authorization = `Bearer ${VALID_TOKEN}`;
    const protocol = `wails-v3.auth.${VALID_TOKEN}`;
    expect(sessionCredentialFromUpgradeHeaders(authorization, undefined)).toEqual({
      token: VALID_TOKEN,
    });
    expect(sessionCredentialFromUpgradeHeaders(undefined, protocol)).toEqual({
      token: VALID_TOKEN,
      protocol,
    });
    expect(sessionCredentialFromUpgradeHeaders(authorization, protocol)).toBeNull();
    expect(sessionCredentialFromUpgradeHeaders(authorization, "chat")).toBeNull();
    expect(sessionCredentialFromUpgradeHeaders("Basic bad", protocol)).toBeNull();
    expect(sessionCredentialFromUpgradeHeaders(undefined, undefined)).toBeNull();
  });
});
