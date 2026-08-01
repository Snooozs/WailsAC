import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, getPermanentAccessibleLicenseWhereMock } = vi.hoisted(() => ({
  dbMock: {
    license: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    temporaryServerAccess: {
      findFirst: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
  getPermanentAccessibleLicenseWhereMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/license-access.js", () => ({
  getPermanentAccessibleLicenseWhere: getPermanentAccessibleLicenseWhereMock,
}));

import { adminAccessRouter } from "./admin-access.js";

let httpServer: Server | null = null;

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      id: "admin-1",
      username: "admin",
      email: "admin@example.test",
      isAdmin: true,
    };
    next();
  });
  app.use(adminAccessRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => error ? reject(error) : resolve());
  });
  httpServer = null;
});

describe("temporary admin server access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPermanentAccessibleLicenseWhereMock.mockResolvedValue({ ownerId: "admin-1" });
    dbMock.license.findUnique.mockResolvedValue({ id: "license-1", serverName: "Customer server" });
    dbMock.license.findFirst.mockResolvedValue(null);
    dbMock.temporaryServerAccess.findFirst.mockResolvedValue(null);
    dbMock.temporaryServerAccess.upsert.mockResolvedValue({ id: "temporary-1" });
    dbMock.temporaryServerAccess.deleteMany.mockResolvedValue({ count: 1 });
  });

  it("keeps a customer server hidden before access is granted", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/admin/licenses/license-1/temporary-access`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      licenseId: "license-1",
      serverName: "Customer server",
      hasPermanentAccess: false,
      hasDashboardAccess: false,
      temporaryAccessExpiresAt: null,
    });
  });

  it("creates a scoped 30-minute access window", async () => {
    const before = Date.now();
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/admin/licenses/license-1/temporary-access`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ minutes: 30 }),
    });
    const after = Date.now();

    expect(response.status).toBe(201);
    const body = await response.json() as { hasDashboardAccess: boolean; temporaryAccessExpiresAt: string };
    const expiresAtMs = new Date(body.temporaryAccessExpiresAt).getTime();
    expect(body.hasDashboardAccess).toBe(true);
    expect(expiresAtMs).toBeGreaterThanOrEqual(before + 30 * 60_000);
    expect(expiresAtMs).toBeLessThanOrEqual(after + 30 * 60_000);

    const upsert = dbMock.temporaryServerAccess.upsert.mock.calls[0]?.[0];
    expect(upsert).toMatchObject({
      where: { userId_licenseId: { userId: "admin-1", licenseId: "license-1" } },
      create: { userId: "admin-1", licenseId: "license-1" },
    });
    expect(upsert.create.expiresAt).toEqual(upsert.update.expiresAt);
    expect(upsert.create.expiresAt.getTime()).toBe(expiresAtMs);
  });

  it("rejects unsupported access durations", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/admin/licenses/license-1/temporary-access`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ minutes: 120 }),
    });

    expect(response.status).toBe(400);
    expect(dbMock.temporaryServerAccess.upsert).not.toHaveBeenCalled();
  });

  it("does not create a temporary row when permanent access already exists", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/admin/licenses/license-1/temporary-access`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ minutes: 15 }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "permanent_access_exists" });
    expect(dbMock.temporaryServerAccess.upsert).not.toHaveBeenCalled();
  });

  it("revokes only the current admin's access to the selected server", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/admin/licenses/license-1/temporary-access`, {
      method: "DELETE",
    });

    expect(response.status).toBe(204);
    expect(dbMock.temporaryServerAccess.deleteMany).toHaveBeenCalledWith({
      where: { userId: "admin-1", licenseId: "license-1" },
    });
  });
});
