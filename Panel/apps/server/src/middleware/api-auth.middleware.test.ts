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

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(): Promise<string> {
  const app = express();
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

describe("public API key license state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifySecretHashMock.mockResolvedValue(true);
    dbMock.aPIKey.findUnique.mockResolvedValue({
      id: "key-1",
      status: "ACTIVE",
      paidHourlyLimit: null,
      paidPlanExpiresAt: null,
      license: {
        isBanned: true,
        expiresAt: null,
        licenseType: "BASIC",
        createdAt: new Date(),
      },
    });
  });

  it("rejects a valid key belonging to a banned license", async () => {
    const response = await fetch(`${await startServer()}/v1/test`, {
      headers: { "x-api-key": "access", "x-api-secret": "secret" },
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "LICENSE_BANNED", code: "LICENSE_BANNED" });
  });
});
