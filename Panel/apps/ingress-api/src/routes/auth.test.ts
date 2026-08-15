import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, redisMock, issuedSessions } = vi.hoisted(() => ({
  dbMock: {
    license: { findUnique: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    version: { findMany: vi.fn() },
  },
  issuedSessions: [] as Array<Record<string, unknown>>,
  redisMock: { eval: vi.fn() },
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
} from "../auth-protocol.js";
import { authRouter } from "./auth.js";
import { UPDATE_RUNTIME_PATHS } from "../update-release-contract.js";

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

const installableRelease = (version: string) => ({
  version,
  bundle: {
    files: UPDATE_RUNTIME_PATHS.map((path) => ({ path, contentBase64: "" })),
  },
});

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

beforeEach(() => {
  vi.clearAllMocks();
  issuedSessions.length = 0;
  dbMock.license.findUnique.mockResolvedValue({ ...license });
  dbMock.license.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...license,
    ...data,
  }));
  dbMock.user.findUnique.mockResolvedValue({ isAdmin: false });
  dbMock.version.findMany.mockResolvedValue([installableRelease("0.2.29")]);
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

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

describe("HTTP IP-based authentication", () => {
  it("issues a full v4 session from the caller IP without installation identity", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody({ serverName: "Live FXServer" })),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toMatchObject({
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
      }),
    ]);
    expect(issuedSessions[0]).not.toHaveProperty("installationKeyId");
  });

  it("keeps an outdated customer in update-only mode", async () => {
    dbMock.version.findMany.mockResolvedValue([installableRelease("0.2.29")]);
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody({ version: "0.2.28" })),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      latestVersion: "0.2.29",
      sessionMode: "update_only",
    });
    expect(issuedSessions[0]).toMatchObject({ clientVersion: "0.2.28", sessionMode: "update_only" });
  });

  it("does not force update-only mode for a published bundle the installed updater cannot consume", async () => {
    dbMock.version.findMany.mockResolvedValue([
      installableRelease("0.2.37"),
      {
        ...installableRelease("0.2.38"),
        bundle: {
          files: [
            ...installableRelease("0.2.38").bundle.files,
            { path: "THIRD-PARTY-NOTICES.txt", contentBase64: "" },
          ],
        },
      },
    ]);
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody({ version: "0.2.37" })),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      latestVersion: "0.2.37",
      sessionMode: "full",
    });
    expect(issuedSessions[0]).toMatchObject({
      clientVersion: "0.2.37",
      sessionMode: "full",
    });
  });

  it("keeps the former challenge endpoint stateless during the rolling update", async () => {
    const baseUrl = await startServer();
    const challengeResponse = await fetch(`${baseUrl}/auth/challenge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody()),
    });
    expect(challengeResponse.status).toBe(200);
    await expect(challengeResponse.json()).resolves.toMatchObject({
      challenge: expect.stringMatching(/^[a-f0-9]{64}$/),
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
    });

    const response = await fetch(`${baseUrl}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(authBody({
        keyId: "not-checked",
        publicKey: "not-stored",
        challenge: "not-consumed",
        signature: "not-verified",
      })),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { capabilities: string[] };
    expect(body.capabilities).toContain("installation-ed25519-v1");
    expect(dbMock.license.update).not.toHaveBeenCalled();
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

  it("gives a v3 resource only a strictly newer update-only session", async () => {
    dbMock.version.findMany.mockResolvedValue([installableRelease("0.2.29")]);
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
  });
});
