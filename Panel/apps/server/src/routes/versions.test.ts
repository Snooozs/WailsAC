import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, hasActiveAccessibleLicenseMock } = vi.hoisted(() => ({
  hasActiveAccessibleLicenseMock: vi.fn(),
  dbMock: {
    license: { findFirst: vi.fn() },
    version: { findMany: vi.fn() },
    versionBundle: { findUnique: vi.fn() },
  },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/license-access.js", () => ({
  hasActiveAccessibleLicense: hasActiveAccessibleLicenseMock,
}));

import { versionsRouter } from "./versions.js";

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(isAdmin = false, userId = "user-1"): Promise<string> {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: userId, username: "user", email: "user@example.test", isAdmin };
    next();
  });
  app.use(versionsRouter);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("resource download entitlement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.license.findFirst.mockResolvedValue(null);
    hasActiveAccessibleLicenseMock.mockResolvedValue(true);
    dbMock.version.findMany.mockResolvedValue([{ id: "version-1", version: "0.2.21" }]);
    dbMock.versionBundle.findUnique.mockResolvedValue({
      files: [{ path: "fxmanifest.lua", contentBase64: Buffer.from("version '0.2.21'").toString("base64") }],
    });
  });

  it("does not disclose release history to an account without an active accessible license", async () => {
    hasActiveAccessibleLicenseMock.mockResolvedValue(false);
    const response = await fetch(`${await startServer()}/versions`);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ error: "active_license_required" });
    expect(dbMock.version.findMany).not.toHaveBeenCalled();
  });

  it("denies an authenticated account without an active owned license", async () => {
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "active_license_required" });
    expect(dbMock.version.findMany).not.toHaveBeenCalled();
  });

  it("serves the archive when an active owned license exists", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(dbMock.license.findFirst).toHaveBeenCalledWith({
      where: {
        ownerId: "user-1",
        isBanned: false,
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      },
      select: { id: true },
    });
  });

  it("refuses a stored release containing an archive traversal path", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    dbMock.versionBundle.findUnique.mockResolvedValue({
      files: [{ path: "../outside.lua", contentBase64: Buffer.from("payload").toString("base64") }],
    });
    const response = await fetch(`${await startServer()}/versions/download`);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "invalid_release_bundle" });
  });

  it("rate-limits repeated archive generation per entitled user", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer(false, "download-flood-user");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await fetch(`${baseUrl}/versions/download`)).status).toBe(200);
    }
    const limited = await fetch(`${baseUrl}/versions/download`);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    await expect(limited.json()).resolves.toEqual({ error: "download_rate_limited" });
  });
});
