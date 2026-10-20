import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, verifySecretHashMock } = vi.hoisted(() => ({
  dbMock: {
    aPIKey: { findUnique: vi.fn(), update: vi.fn() },
  },
  verifySecretHashMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("@wails/crypto", () => ({
  hashSecret: vi.fn().mockResolvedValue("dummy-hash"),
  verifySecretHash: verifySecretHashMock,
}));

import { apiAuthMiddleware } from "./api-auth.middleware.js";

const ACCESS_KEY = `wac_${"a1".repeat(16)}`;
const SECRET_KEY = `wsk_${"b2".repeat(24)}`;
const credentials = { "x-api-key": ACCESS_KEY, "x-api-secret": SECRET_KEY };

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(): Promise<string> {
  const app = express();
  // The test plays the reverse proxy: the client address comes from X-Forwarded-For.
  app.set("trust proxy", true);
  app.use(apiAuthMiddleware);
  app.get("/v1/test", (_req, res) => res.json({ ok: true }));
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

function activeKey(overrides: Record<string, unknown> = {}) {
  return {
    id: "key-1",
    status: "ACTIVE",
    secretKeyHash: "stored-hash",
    paidHourlyLimit: null,
    paidPlanExpiresAt: null,
    license: {
      isBanned: false,
      expiresAt: null,
      licenseType: "BASIC",
      createdAt: new Date(),
    },
    ...overrides,
  };
}

describe("public API key license state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifySecretHashMock.mockResolvedValue(true);
    dbMock.aPIKey.update.mockResolvedValue({});
    dbMock.aPIKey.findUnique.mockResolvedValue(activeKey({
      license: { isBanned: true, expiresAt: null, licenseType: "BASIC", createdAt: new Date() },
    }));
  });

  it("rejects a valid key belonging to a banned license", async () => {
    const response = await fetch(`${await startServer()}/v1/test`, { headers: credentials });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "LICENSE_BANNED", code: "LICENSE_BANNED" });
  });
});

describe("public API credential pre-checks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifySecretHashMock.mockResolvedValue(true);
    dbMock.aPIKey.update.mockResolvedValue({});
    dbMock.aPIKey.findUnique.mockResolvedValue(activeKey());
  });

  it("still lets a valid key through and counts nothing against its address", async () => {
    const base = await startServer();
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const response = await fetch(`${base}/v1/test`, {
        headers: { ...credentials, "x-forwarded-for": "198.51.100.10" },
      });
      expect(response.status).toBe(200);
    }
    expect(dbMock.aPIKey.findUnique).toHaveBeenCalledTimes(40);
  });

  it.each([
    ["an access key of the wrong shape", { "x-api-key": "access", "x-api-secret": SECRET_KEY }],
    ["a secret of the wrong shape", { "x-api-key": ACCESS_KEY, "x-api-secret": "secret" }],
    ["an upper-case access key", { "x-api-key": ACCESS_KEY.toUpperCase(), "x-api-secret": SECRET_KEY }],
    ["a key with a trailing character", { "x-api-key": `${ACCESS_KEY}0`, "x-api-secret": SECRET_KEY }],
    ["the two headers swapped", { "x-api-key": SECRET_KEY, "x-api-secret": ACCESS_KEY }],
  ])("turns away %s without a database lookup or a hash verification", async (_label, headers) => {
    const response = await fetch(`${await startServer()}/v1/test`, { headers });
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "INVALID_CREDENTIALS",
      code: "INVALID_CREDENTIALS",
    });
    expect(dbMock.aPIKey.findUnique).not.toHaveBeenCalled();
    expect(verifySecretHashMock).not.toHaveBeenCalled();
  });

  it("answers a missing header and an unknown key with their own codes", async () => {
    const base = await startServer();
    const missing = await fetch(`${base}/v1/test`, { headers: { "x-api-key": ACCESS_KEY } });
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toMatchObject({ code: "MISSING_CREDENTIALS" });

    dbMock.aPIKey.findUnique.mockResolvedValue(null);
    verifySecretHashMock.mockResolvedValue(false);
    const unknown = await fetch(`${base}/v1/test`, { headers: credentials });
    expect(unknown.status).toBe(401);
    await expect(unknown.json()).resolves.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(verifySecretHashMock).toHaveBeenCalledTimes(1);
  });

  it("stops a client that keeps failing before any database work, and only that client", async () => {
    const base = await startServer();
    dbMock.aPIKey.findUnique.mockResolvedValue(null);
    verifySecretHashMock.mockResolvedValue(false);

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await fetch(`${base}/v1/test`, {
        headers: { ...credentials, "x-forwarded-for": "203.0.113.50" },
      });
      expect(response.status).toBe(401);
    }
    expect(dbMock.aPIKey.findUnique).toHaveBeenCalledTimes(30);

    const blocked = await fetch(`${base}/v1/test`, {
      headers: { ...credentials, "x-forwarded-for": "203.0.113.50" },
    });
    expect(blocked.status).toBe(429);
    await expect(blocked.json()).resolves.toEqual({ error: "AUTH_RATE_LIMITED", code: "AUTH_RATE_LIMITED" });
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(dbMock.aPIKey.findUnique).toHaveBeenCalledTimes(30);

    dbMock.aPIKey.findUnique.mockResolvedValue(activeKey());
    verifySecretHashMock.mockResolvedValue(true);
    const otherClient = await fetch(`${base}/v1/test`, {
      headers: { ...credentials, "x-forwarded-for": "203.0.113.51" },
    });
    expect(otherClient.status).toBe(200);
  });

  it("counts format failures and missing headers too, since they are the cheap way to probe", async () => {
    const base = await startServer();
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await fetch(`${base}/v1/test`, { headers: { "x-forwarded-for": "203.0.113.60" } });
      await fetch(`${base}/v1/test`, {
        headers: { "x-api-key": "nope", "x-api-secret": "nope", "x-forwarded-for": "203.0.113.60" },
      });
    }
    const blocked = await fetch(`${base}/v1/test`, {
      headers: { ...credentials, "x-forwarded-for": "203.0.113.60" },
    });
    expect(blocked.status).toBe(429);
    expect(dbMock.aPIKey.findUnique).not.toHaveBeenCalled();
  });

  it("treats every address of one IPv6 /64 as one client", async () => {
    const base = await startServer();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await fetch(`${base}/v1/test`, {
        headers: { "x-api-key": "nope", "x-api-secret": "nope", "x-forwarded-for": `2001:db8:1:2::${attempt + 1}` },
      });
    }
    const blocked = await fetch(`${base}/v1/test`, {
      headers: { ...credentials, "x-forwarded-for": "2001:db8:1:2:ffff:ffff:ffff:ffff" },
    });
    expect(blocked.status).toBe(429);
    const elsewhere = await fetch(`${base}/v1/test`, {
      headers: { ...credentials, "x-forwarded-for": "2001:db8:1:3::1" },
    });
    expect(elsewhere.status).toBe(200);
  });

  it("does not count a valid key that is merely inactive, banned or expired as a failed login", async () => {
    const base = await startServer();
    dbMock.aPIKey.findUnique.mockResolvedValue(activeKey({ status: "SUSPENDED" }));
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const response = await fetch(`${base}/v1/test`, {
        headers: { ...credentials, "x-forwarded-for": "203.0.113.70" },
      });
      expect(response.status).toBe(403);
    }
  });
});
