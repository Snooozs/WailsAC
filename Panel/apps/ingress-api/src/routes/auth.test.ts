import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, redisMock, redisValues, issuedSessions } = vi.hoisted(() => ({
  dbMock: {
    license: { findUnique: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    version: { findMany: vi.fn() },
  },
  redisValues: new Map<string, string>(),
  issuedSessions: [] as Array<Record<string, unknown>>,
  redisMock: {
    set: vi.fn(),
    getdel: vi.fn(),
    eval: vi.fn(),
  },
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return redisMock;
  }),
}));
vi.mock("@wails/database", () => ({ db: dbMock }));

import {
  AUTH_CAPABILITIES,
  AUTH_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  canonicalAuthProofBytes,
  type AuthProofFields,
} from "../auth-protocol.js";
import { authRouter } from "./auth.js";

let httpServer: Server | null = null;

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

beforeEach(() => {
  vi.clearAllMocks();
  redisValues.clear();
  issuedSessions.length = 0;
  redisMock.set.mockImplementation(async (key: string, value: string) => {
    redisValues.set(key, value);
    return "OK";
  });
  redisMock.getdel.mockImplementation(async (key: string) => {
    const value = redisValues.get(key) ?? null;
    redisValues.delete(key);
    return value;
  });
  redisMock.eval.mockImplementation(async (script: string, keyCount: number, ...args: string[]) => {
    if (script.includes('redis.call("INCR", KEYS[1])')) return [1, 60_000];
    if (script.includes('local previous = redis.call("GET", KEYS[2])')) {
      const values = args.slice(keyCount);
      issuedSessions.push(JSON.parse(values[1]!) as Record<string, unknown>);
      return 1;
    }
    throw new Error("unsupported_redis_script");
  });
});

describe("HTTP installation authentication", () => {
  it("enrolls the first Ed25519 identity and gives an outdated admin-owned dev resource a full session", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const publicDer = publicKey.export({ format: "der", type: "spki" });
    const publicKeyBase64 = publicDer.toString("base64");
    const keyId = createHash("sha256").update(publicDer).digest("hex");
    const license = {
      id: "license-1",
      ownerId: "owner-admin",
      serverIp: "127.0.0.1",
      serverName: "Stored name",
      isBanned: false,
      expiresAt: null,
      installationPublicKey: null as string | null,
      installationKeyId: null as string | null,
      installationEnrolledAt: null as Date | null,
      installationEnrollmentExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      installationRotationPending: false,
    };
    dbMock.license.findUnique.mockImplementation(async () => license);
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: true });
    dbMock.license.updateMany.mockImplementation(async ({ data }: {
      data: Partial<typeof license>;
    }) => {
      Object.assign(license, data);
      return { count: 1 };
    });
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.3" }]);
    const app = express();
    app.use(authRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const common = {
      version: "0.2.2",
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      bootId: "b".repeat(64),
      keyId,
      publicKey: publicKeyBase64,
      serverName: "Live FXServer",
    };

    const challengeResponse = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(common),
    });
    expect(challengeResponse.status).toBe(200);
    expect(challengeResponse.headers.get("cache-control")).toContain("no-store");
    const challengeBody = await challengeResponse.json() as {
      challenge: string;
      protocolVersion: number;
      policySchemaVersion: number;
    };
    expect(challengeBody).toMatchObject({
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
    });
    expect(challengeBody.challenge).toMatch(/^[a-f0-9]{64}$/);

    const proof: AuthProofFields = { ...common, challenge: challengeBody.challenge };
    const signature = sign(null, canonicalAuthProofBytes(proof), privateKey).toString("base64");
    const authResponse = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...proof, signature }),
    });
    expect(authResponse.status).toBe(200);
    const authBody = await authResponse.json() as Record<string, unknown>;
    expect(authBody).toMatchObject({
      latestVersion: "0.2.3",
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      sessionMode: "full",
      capabilities: AUTH_CAPABILITIES,
    });
    expect(authBody.sessionToken).toMatch(/^[a-f0-9]{64}$/);
    expect(authBody).not.toHaveProperty("configuration");
    expect(authBody).not.toHaveProperty("settings");
    expect(authBody).not.toHaveProperty("licenseKey");
    expect(dbMock.license.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        installationKeyId: null,
        installationPublicKey: null,
        installationRotationPending: false,
        installationEnrollmentExpiresAt: { gt: expect.any(Date) },
      }),
      data: expect.objectContaining({
        installationKeyId: keyId,
        installationPublicKey: publicKeyBase64,
        installationRotationPending: false,
      }),
    }));
    expect(issuedSessions).toEqual([
      expect.objectContaining({
        licenseId: "license-1",
        callerIp: "127.0.0.1",
        installationKeyId: keyId,
        bootId: common.bootId,
        sessionMode: "full",
      }),
    ]);
    expect(dbMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: "owner-admin" },
      select: { isAdmin: true },
    });

    const replay = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...proof, signature }),
    });
    expect(replay.status).toBe(401);
    await expect(replay.json()).resolves.toEqual({ error: "auth_challenge_expired" });
  });

  it("keeps an outdated customer resource in the signed-update-only session", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const publicDer = publicKey.export({ format: "der", type: "spki" });
    const publicKeyBase64 = publicDer.toString("base64");
    const keyId = createHash("sha256").update(publicDer).digest("hex");
    const license = {
      id: "license-customer",
      ownerId: "owner-customer",
      serverIp: "127.0.0.1",
      serverName: "Customer server",
      isBanned: false,
      expiresAt: null,
      installationPublicKey: publicKeyBase64,
      installationKeyId: keyId,
      installationEnrolledAt: new Date(),
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    };
    dbMock.license.findUnique.mockImplementation(async () => license);
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: false });
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.3" }]);

    const app = express();
    app.use(authRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const common = {
      version: "0.2.2",
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      bootId: "c".repeat(64),
      keyId,
      publicKey: publicKeyBase64,
      serverName: "Customer server",
    };
    const challengeResponse = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(common),
    });
    expect(challengeResponse.status).toBe(200);
    const challengeBody = await challengeResponse.json() as { challenge: string };
    const proof: AuthProofFields = { ...common, challenge: challengeBody.challenge };
    const signature = sign(null, canonicalAuthProofBytes(proof), privateKey).toString("base64");
    const authResponse = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...proof, signature }),
    });
    expect(authResponse.status).toBe(200);
    await expect(authResponse.json()).resolves.toMatchObject({
      latestVersion: "0.2.3",
      sessionMode: "update_only",
    });
    expect(issuedSessions).toEqual([
      expect.objectContaining({
        licenseId: "license-customer",
        installationKeyId: keyId,
        clientVersion: "0.2.2",
        sessionMode: "update_only",
      }),
    ]);
  });

  it("gives an unenrolled v3 resource only a short signed-update migration session", async () => {
    const license = {
      id: "license-legacy",
      serverIp: "127.0.0.1",
      serverName: "Stored legacy name",
      isBanned: false,
      expiresAt: null,
      installationPublicKey: null,
      installationKeyId: null,
      installationEnrolledAt: null,
      installationEnrollmentExpiresAt: new Date(Date.now() + 60_000),
      installationRotationPending: false,
      policyRevision: 7,
      configuration: {},
      settings: {},
      gameplayProofEnabled: false,
    };
    dbMock.license.findUnique.mockImplementation(async () => license);
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.2" }]);
    const app = express();
    app.use(authRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(`http://127.0.0.1:${address.port}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: "0.2.1", serverName: "Untrusted display name" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      serverName: "Stored legacy name",
      policyRevision: 7,
      latestVersion: "0.2.2",
    });
    expect(body).not.toHaveProperty("protocolVersion");
    expect(body).not.toHaveProperty("sessionMode");
    expect(issuedSessions).toEqual([
      expect.objectContaining({
        licenseId: "license-legacy",
        callerIp: "127.0.0.1",
        installationKeyId: null,
        protocolVersion: 3,
        policySchemaVersion: 0,
        clientVersion: "0.2.1",
        sessionMode: "update_only",
      }),
    ]);
  });

  it("rejects legacy bootstrap without a newer release or after an identity is enrolled", async () => {
    const license = {
      id: "license-legacy",
      serverIp: "127.0.0.1",
      serverName: "Stored legacy name",
      isBanned: false,
      expiresAt: null,
      installationPublicKey: null as string | null,
      installationKeyId: null as string | null,
      installationEnrolledAt: null,
      installationEnrollmentExpiresAt: new Date(Date.now() + 60_000) as Date | null,
      installationRotationPending: false,
      policyRevision: 1,
      configuration: {},
      settings: {},
      gameplayProofEnabled: false,
    };
    dbMock.license.findUnique.mockImplementation(async () => license);
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.1" }]);
    const app = express();
    app.use(authRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    const url = `http://127.0.0.1:${address.port}/auth`;

    const notNewer = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: "0.2.1" }),
    });
    expect(notNewer.status).toBe(426);
    await expect(notNewer.json()).resolves.toEqual({ error: "protocol_upgrade_required" });

    license.installationKeyId = "a".repeat(64);
    license.installationPublicKey = "enrolled-key";
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.2" }]);
    const alreadyEnrolled = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: "0.2.1" }),
    });
    expect(alreadyEnrolled.status).toBe(403);
    await expect(alreadyEnrolled.json()).resolves.toEqual({ error: "installation_identity_mismatch" });
    expect(issuedSessions).toHaveLength(0);
  });

  it("rejects an unapproved replacement identity before issuing a challenge", async () => {
    const current = generateKeyPairSync("ed25519").publicKey.export({
      format: "der",
      type: "spki",
    });
    const replacement = generateKeyPairSync("ed25519").publicKey.export({
      format: "der",
      type: "spki",
    });
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-locked",
      serverIp: "127.0.0.1",
      serverName: "Locked server",
      isBanned: false,
      expiresAt: null,
      installationPublicKey: current.toString("base64"),
      installationKeyId: createHash("sha256").update(current).digest("hex"),
      installationEnrolledAt: new Date(),
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    });

    const app = express();
    app.use(authRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const response = await fetch(`http://127.0.0.1:${address.port}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: "0.2.3",
        protocolVersion: AUTH_PROTOCOL_VERSION,
        policySchemaVersion: POLICY_SCHEMA_VERSION,
        bootId: "d".repeat(64),
        keyId: createHash("sha256").update(replacement).digest("hex"),
        publicKey: replacement.toString("base64"),
      }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "installation_identity_mismatch",
    });
    expect(redisMock.set).not.toHaveBeenCalledWith(
      expect.stringContaining("ingress:auth-challenge:"),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything()
    );
    expect(issuedSessions).toHaveLength(0);
  });

  it("does not let a challenge issued before rotation mint a stale session", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const publicDer = publicKey.export({ format: "der", type: "spki" });
    const publicKeyBase64 = publicDer.toString("base64");
    const keyId = createHash("sha256").update(publicDer).digest("hex");
    const license = {
      id: "license-race",
      ownerId: "owner-race",
      serverIp: "127.0.0.1",
      serverName: "Race server",
      isBanned: false,
      expiresAt: null,
      installationPublicKey: publicKeyBase64,
      installationKeyId: keyId,
      installationEnrolledAt: new Date(),
      installationEnrollmentExpiresAt: null as Date | null,
      installationRotationPending: false,
    };
    dbMock.license.findUnique.mockImplementation(async () => license);

    const app = express();
    app.use(authRouter);
    await new Promise<void>((resolve, reject) => {
      httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    const address = httpServer!.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const common = {
      version: "0.2.3",
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      bootId: "e".repeat(64),
      keyId,
      publicKey: publicKeyBase64,
    };

    const challengeResponse = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(common),
    });
    expect(challengeResponse.status).toBe(200);
    const challenge = (await challengeResponse.json() as { challenge: string }).challenge;

    license.installationRotationPending = true;
    license.installationEnrollmentExpiresAt = new Date(Date.now() + 60_000);
    const proof: AuthProofFields = { ...common, challenge };
    const signature = sign(null, canonicalAuthProofBytes(proof), privateKey).toString("base64");
    const authResponse = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...proof, signature }),
    });

    expect(authResponse.status).toBe(409);
    await expect(authResponse.json()).resolves.toEqual({
      error: "installation_key_rotation_required",
    });
    expect(issuedSessions).toHaveLength(0);
  });
});
