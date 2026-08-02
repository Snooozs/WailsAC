import { describe, expect, it, vi } from "vitest";

import {
  isValidSessionToken,
  issuePendingSessionToken,
  pendingSessionIndexKey,
  pendingSessionKey,
  redeemSessionToken,
  redeemedSessionKey,
  sessionCredentialFromUpgradeHeaders,
  sessionTokenFromAuthorizationHeader,
  sessionTokenFromProtocolHeader,
  type PendingSessionRecord,
} from "./session-token.js";

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);
const BOOT_ID = "c".repeat(64);

function session(licenseId = "license-1"): PendingSessionRecord {
  return {
    licenseId,
    callerIp: "203.0.113.10",
    installationKeyId: "d".repeat(64),
    bootId: BOOT_ID,
    protocolVersion: 4,
    policySchemaVersion: 1,
    clientVersion: "0.2.0",
    sessionMode: "full",
    serverName: "Test server",
  };
}

function inMemoryRedis() {
  const values = new Map<string, string>();
  return {
    values,
    client: {
      eval: vi.fn(async (script: string, keyCount: number, ...args: string[]) => {
        const keys = args.slice(0, keyCount);
        const argv = args.slice(keyCount);
        if (script.includes('local previous = redis.call("GET", KEYS[2])')) {
          const [pendingKey, indexKey] = keys;
          const [pendingPrefix, recordJson, , digest] = argv;
          const previous = values.get(indexKey!);
          if (previous) values.delete(`${pendingPrefix}${previous}`);
          values.set(pendingKey!, recordJson!);
          values.set(indexKey!, digest!);
          return 1;
        }
        if (script.includes("cjson.decode")) {
          const [pendingKey, redeemedKey] = keys;
          const [expectedLicenseId] = argv;
          const pending = values.get(pendingKey!);
          if (pending) {
            const decoded = JSON.parse(pending) as PendingSessionRecord;
            if (decoded.licenseId !== expectedLicenseId) return [-1];
            values.delete(pendingKey!);
            values.set(redeemedKey!, expectedLicenseId!);
            return [1, pending];
          }
          const redeemed = values.get(redeemedKey!);
          if (redeemed === expectedLicenseId) return [2];
          return redeemed ? [-1] : [0];
        }
        throw new Error("unsupported_script");
      }),
    },
  };
}

describe("single-use ingress session tokens", () => {
  it("keeps only one pending token per license and resource boot", async () => {
    const redis = inMemoryRedis();
    await issuePendingSessionToken(redis.client as never, TOKEN_A, session(), 45);
    await issuePendingSessionToken(redis.client as never, TOKEN_B, session(), 45);

    expect(redis.values.has(pendingSessionKey(TOKEN_A))).toBe(false);
    expect(redis.values.has(pendingSessionKey(TOKEN_B))).toBe(true);
    expect(redis.values.get(pendingSessionIndexKey("license-1", BOOT_ID))).toBeDefined();
    expect(pendingSessionKey(TOKEN_A)).not.toContain(TOKEN_A);
    expect(redeemedSessionKey(TOKEN_A)).not.toContain(TOKEN_A);
  });

  it("allows only one of two concurrent redemptions to obtain the bound context", async () => {
    const redis = inMemoryRedis();
    await issuePendingSessionToken(redis.client as never, TOKEN_A, session(), 45);
    const results = await Promise.all([
      redeemSessionToken(redis.client as never, TOKEN_A, "license-1"),
      redeemSessionToken(redis.client as never, TOKEN_A, "license-1"),
    ]);

    expect(results.filter((result) => result.status === "redeemed")).toHaveLength(1);
    expect(results.filter((result) => result.status === "replayed")).toHaveLength(1);
    expect(results.find((result) => result.status === "redeemed")).toEqual({
      status: "redeemed",
      session: session(),
    });
  });

  it("does not consume a valid token from a caller bound to another license", async () => {
    const redis = inMemoryRedis();
    await issuePendingSessionToken(redis.client as never, TOKEN_A, session("license-victim"), 45);
    await expect(
      redeemSessionToken(redis.client as never, TOKEN_A, "license-attacker")
    ).resolves.toEqual({ status: "license_mismatch" });
    expect(redis.values.has(pendingSessionKey(TOKEN_A))).toBe(true);
  });

  it("rejects malformed tokens before Redis", async () => {
    const redis = inMemoryRedis();
    for (const token of ["", "a".repeat(63), "A".repeat(64), "g".repeat(64)]) {
      expect(isValidSessionToken(token)).toBe(false);
      await expect(
        redeemSessionToken(redis.client as never, token, "license-1")
      ).resolves.toEqual({ status: "unknown" });
    }
    expect(redis.client.eval).not.toHaveBeenCalled();
  });

  it("accepts exact v4 and migration-only v3 header credentials and rejects ambiguity", () => {
    const authorization = `Bearer ${TOKEN_A}`;
    const protocol = `wails-v4.auth.${TOKEN_A}`;
    expect(sessionTokenFromAuthorizationHeader(authorization)).toBe(TOKEN_A);
    expect(sessionTokenFromProtocolHeader(protocol)).toEqual({
      token: TOKEN_A,
      protocol,
      protocolVersion: 4,
    });
    const legacyProtocol = `wails-v3.auth.${TOKEN_A}`;
    expect(sessionTokenFromProtocolHeader(legacyProtocol)).toEqual({
      token: TOKEN_A,
      protocol: legacyProtocol,
      protocolVersion: 3,
    });
    expect(sessionTokenFromProtocolHeader(`wails-v2.auth.${TOKEN_A}`)).toBeNull();
    expect(sessionCredentialFromUpgradeHeaders(authorization, undefined)).toEqual({ token: TOKEN_A });
    expect(sessionCredentialFromUpgradeHeaders(undefined, protocol)).toEqual({
      token: TOKEN_A,
      protocol,
      protocolVersion: 4,
    });
    expect(sessionCredentialFromUpgradeHeaders(authorization, protocol)).toBeNull();
  });

  it("allows protocol v3 only as a keyless update-only migration session", async () => {
    const redis = inMemoryRedis();
    const legacySession: PendingSessionRecord = {
      licenseId: "license-1",
      callerIp: "203.0.113.10",
      installationKeyId: null,
      bootId: BOOT_ID,
      protocolVersion: 3,
      policySchemaVersion: 0,
      clientVersion: "0.2.1",
      sessionMode: "update_only",
    };
    await expect(
      issuePendingSessionToken(redis.client as never, TOKEN_A, legacySession, 45)
    ).resolves.toBeUndefined();
    await expect(
      issuePendingSessionToken(
        redis.client as never,
        TOKEN_B,
        { ...legacySession, sessionMode: "full" },
        45
      )
    ).rejects.toThrow("invalid_pending_session");
  });
});
