import type { Server } from "node:http";
import { generateKeyPairSync } from "node:crypto";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";

const { dbMock, redisStore, issuedSessions } = vi.hoisted(() => ({
  dbMock: {
    license: { findUnique: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    version: { findMany: vi.fn() },
  },
  issuedSessions: [] as Array<Record<string, unknown>>,
  redisStore: new Map<string, string>(),
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return {
      eval: vi.fn(async (script: string, keyCount: number, ...args: string[]) => {
        const keys = args.slice(0, keyCount);
        const argv = args.slice(keyCount);
        if (script.includes('redis.call("INCR", KEYS[1])')) return [1, 60_000];
        if (script.includes('local previous = redis.call("GET", KEYS[2])')) {
          const [pendingKey, indexKey] = keys;
          const [pendingPrefix, recordJson, , digest] = argv;
          const previous = redisStore.get(indexKey!);
          if (previous) redisStore.delete(`${pendingPrefix}${previous}`);
          redisStore.set(pendingKey!, recordJson!);
          redisStore.set(indexKey!, digest!);
          issuedSessions.push(JSON.parse(recordJson!) as Record<string, unknown>);
          return 1;
        }
        throw new Error("unsupported_redis_script");
      }),
      // Backs control-plane-crypto.ts's exchange storage (createControlPlaneKeyExchange /
      // openControlPlaneAuthRequest) — plain set/getdel, no Lua needed for a single-use record.
      set: vi.fn(async (key: string, value: string, ...opts: unknown[]) => {
        if (opts.includes("NX") && redisStore.has(key)) return null;
        redisStore.set(key, value);
        return "OK";
      }),
      getdel: vi.fn(async (key: string) => {
        const value = redisStore.get(key);
        if (value === undefined) return null;
        redisStore.delete(key);
        return value;
      }),
    };
  }),
}));
vi.mock("@wails/database", () => ({ db: dbMock }));

import {
  AUTH_CAPABILITIES,
  AUTH_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
} from "../auth-protocol.js";
import { authRouter } from "./auth.js";
import {
  decryptAuthResponse,
  encryptAuthRequest,
  exportPublicKeyBase64,
  generateClientKeyPair,
  randomRequestId,
  verifyAndDeriveMasterKey,
  type HttpEnvelope,
  type KeyExchangeResponseFields,
} from "../test-support/control-plane-client-sim.js";

const { publicKey: signingPublicKey, privateKey: signingPrivateKey } = generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

let httpServer: Server | null = null;

const license = {
  id: "license-1",
  ownerId: "owner-1",
  serverIp: "127.0.0.1",
  serverName: "Stored name",
  isBanned: false,
  expiresAt: null,
  policyRevision: 1,
  configuration: {},
  settings: {},
  gameplayProofEnabled: false,
};

async function startServer(): Promise<string> {
  const app = express();
  app.use(authRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  const address = httpServer?.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

function authBody(overrides: Record<string, unknown> = {}) {
  return {
    version: "0.2.29",
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    bootId: "b".repeat(64),
    ...overrides,
  };
}

/** Drives the full two-step handshake against a real running instance of authRouter, exactly as
 *  ingress.js's connect() will: POST /auth/challenge, verify + derive the master key, encrypt the
 *  real auth body, POST /auth, decrypt whatever comes back (success or error — both are sealed). */
async function performControlPlaneAuth(
  baseUrl: string,
  body: Record<string, unknown>
): Promise<{ status: number; body: unknown }> {
  const clientKeyPair = generateClientKeyPair();
  const challengeRes = await fetch(`${baseUrl}/auth/challenge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      protocolVersion: AUTH_PROTOCOL_VERSION,
      requestId: randomRequestId(),
      clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
    }),
  });
  if (!challengeRes.ok) return { status: challengeRes.status, body: await challengeRes.json() };
  const challengeBody = await challengeRes.json() as KeyExchangeResponseFields & { signature: string };
  const masterKey = verifyAndDeriveMasterKey(signingPublicKey, challengeBody, clientKeyPair.privateKey);

  const requestEnvelope = encryptAuthRequest(masterKey, challengeBody.exchangeId, body);
  const authRes = await fetch(`${baseUrl}/auth`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestEnvelope),
  });
  const responseEnvelope = await authRes.json() as HttpEnvelope;
  const decrypted = decryptAuthResponse(masterKey, challengeBody.exchangeId, responseEnvelope);
  return decrypted;
}

beforeEach(() => {
  vi.clearAllMocks();
  redisStore.clear();
  issuedSessions.length = 0;
  process.env.CONTROL_PLANE_SIGNING_PRIVATE_KEY = signingPrivateKey;
  dbMock.license.findUnique.mockResolvedValue({ ...license });
  dbMock.license.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...license,
    ...data,
  }));
  dbMock.user.findUnique.mockResolvedValue({ isAdmin: false });
  dbMock.version.findMany.mockResolvedValue([{ version: "0.2.29" }]);
});

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

describe("control-plane key exchange endpoint", () => {
  it("returns a signed key-exchange response bound to the caller's IP-pinned license", async () => {
    const baseUrl = await startServer();
    const clientKeyPair = generateClientKeyPair();
    const response = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        protocolVersion: AUTH_PROTOCOL_VERSION,
        requestId: randomRequestId(),
        clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
      }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as KeyExchangeResponseFields & { signature: string };
    expect(body).toMatchObject({
      version: 1,
      protocolVersion: AUTH_PROTOCOL_VERSION,
      exchangeId: expect.stringMatching(/^[a-f0-9]{48}$/),
      serverPublicKey: expect.any(String),
      salt: expect.any(String),
      signature: expect.any(String),
    });
    // The signature must actually verify with the mirror client implementation — proves this
    // isn't just shape-matching but a real, checkable Ed25519 signature.
    expect(() => verifyAndDeriveMasterKey(signingPublicKey, body, clientKeyPair.privateKey)).not.toThrow();
  });

  it("rejects a caller IP with no matching license before doing any crypto work", async () => {
    dbMock.license.findUnique.mockResolvedValue(null);
    const baseUrl = await startServer();
    const clientKeyPair = generateClientKeyPair();
    const response = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        protocolVersion: AUTH_PROTOCOL_VERSION,
        requestId: randomRequestId(),
        clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
      }),
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: "no_license_for_ip" });
  });
});

describe("HTTP IP-based authentication (control-plane encrypted)", () => {
  it("issues a full v5 session from the caller IP without installation identity", async () => {
    const baseUrl = await startServer();
    const { status, body } = await performControlPlaneAuth(
      baseUrl,
      authBody({ serverName: "Live FXServer" })
    );

    expect(status).toBe(200);
    expect(body).toMatchObject({
      latestVersion: "0.2.29",
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      sessionMode: "full",
      capabilities: AUTH_CAPABILITIES,
      sessionToken: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(dbMock.license.findUnique).toHaveBeenCalledWith({
      where: { serverIp: "127.0.0.1" },
    });
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "license-1" },
      data: { serverName: "Live FXServer" },
    });
    expect(issuedSessions).toEqual([
      expect.objectContaining({
        licenseId: "license-1",
        callerIp: "127.0.0.1",
        bootId: "b".repeat(64),
        sessionMode: "full",
        controlPlane: expect.objectContaining({ version: 1 }),
      }),
    ]);
  });

  it("keeps an outdated customer in update-only mode", async () => {
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.29" }]);
    const baseUrl = await startServer();
    const { status, body } = await performControlPlaneAuth(baseUrl, authBody({ version: "0.2.28" }));

    expect(status).toBe(200);
    expect(body).toMatchObject({
      latestVersion: "0.2.29",
      sessionMode: "update_only",
    });
    expect(issuedSessions[0]).toMatchObject({ clientVersion: "0.2.28", sessionMode: "update_only" });
  });

  it("seals an error response (e.g. no matching license) the same way it seals success", async () => {
    const baseUrl = await startServer();
    const clientKeyPair = generateClientKeyPair();
    const challengeRes = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        protocolVersion: AUTH_PROTOCOL_VERSION,
        requestId: randomRequestId(),
        clientPublicKey: exportPublicKeyBase64(clientKeyPair.publicKey),
      }),
    });
    const challengeBody = await challengeRes.json() as KeyExchangeResponseFields & { signature: string };
    const masterKey = verifyAndDeriveMasterKey(signingPublicKey, challengeBody, clientKeyPair.privateKey);

    dbMock.license.findUnique.mockResolvedValue(null);
    const requestEnvelope = encryptAuthRequest(masterKey, challengeBody.exchangeId, authBody());
    const authRes = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(requestEnvelope),
    });
    // A missing license is still HTTP 200 at the transport level — the real status lives inside
    // the sealed envelope (see auth.ts's handleEncryptedAuth respond()).
    expect(authRes.status).toBe(200);
    const responseEnvelope = await authRes.json() as HttpEnvelope;
    const decrypted = decryptAuthResponse(masterKey, challengeBody.exchangeId, responseEnvelope);
    expect(decrypted).toMatchObject({ status: 403, body: { error: "no_license_for_ip" } });
  });
});

describe("control-plane downgrade protection", () => {
  it("rejects a plaintext body claiming the current protocol version", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody()),
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "control_plane_required" });
    expect(dbMock.license.findUnique).not.toHaveBeenCalled();
  });

  it("rejects invalid bodies and unsupported protocol versions", async () => {
    const baseUrl = await startServer();
    const malformed = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: "not-a-version" }),
    });
    expect(malformed.status).toBe(400);

    const unsupported = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody({ protocolVersion: 99 })),
    });
    expect(unsupported.status).toBe(426);
    await expect(unsupported.json()).resolves.toMatchObject({
      error: "protocol_upgrade_required",
      protocolVersion: AUTH_PROTOCOL_VERSION,
    });
  });

  it("self-heals a v4 (pre-control-plane) resource through the same 426 path as any older version", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody({ protocolVersion: 4 })),
    });
    expect(response.status).toBe(426);
    await expect(response.json()).resolves.toMatchObject({ error: "protocol_upgrade_required" });
  });
});

describe("legacy update-only self-heal (protocol v3, unencrypted by design)", () => {
  it("gives a v3 resource only a strictly newer update-only session", async () => {
    dbMock.version.findMany.mockResolvedValue([{ version: "0.2.29" }]);
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: "0.2.28" }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      latestVersion: "0.2.29",
      sessionToken: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(issuedSessions[0]).toMatchObject({
      protocolVersion: 3,
      policySchemaVersion: 0,
      sessionMode: "update_only",
      clientVersion: "0.2.28",
    });
    expect(issuedSessions[0]).not.toHaveProperty("controlPlane");
  });
});
