import express from "express";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bansRouter } from "./bans.js";

const dbMock = vi.hoisted(() => ({
  player: { findFirst: vi.fn() },
  ban: { create: vi.fn() },
  $transaction: vi.fn(),
}));

const getLicenseForPermissionMock = vi.hoisted(() => vi.fn());
const listLivePlayerTargetsMock = vi.hoisted(() => vi.fn());
const publishDownstreamEventRequiredMock = vi.hoisted(() => vi.fn());
const publishLicenseEventMock = vi.hoisted(() => vi.fn());

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("@wails/crypto", () => ({ getInternalEvidenceToken: vi.fn(() => null) }));
vi.mock("../lib/license-access.js", () => ({
  getLicenseForPermission: getLicenseForPermissionMock,
  isLicenseAdminTier: vi.fn(() => false),
}));
vi.mock("../lib/live-player-target.js", () => ({
  listLivePlayerTargets: listLivePlayerTargetsMock,
}));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEventRequired: publishDownstreamEventRequiredMock,
  publishLicenseEvent: publishLicenseEventMock,
}));
vi.mock("../serialize.js", () => ({ serializeBan: vi.fn(() => ({ id: "ban-1" })) }));

const BANNED_LICENSE = "license:banned-player";
const OTHER_LICENSE = "license:someone-else";
const BOOT_ID = "a".repeat(64);

let httpServer: Server | null = null;

async function postBan(): Promise<Response> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: "staff-1", username: "staff", email: "staff@example.test", isAdmin: false };
    next();
  });
  app.use(bansRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return fetch(`http://127.0.0.1:${address.port}/licenses/license-1/bans`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId: "player-1", reason: "aimbot" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getLicenseForPermissionMock.mockResolvedValue({ id: "license-1", appealDiscordUrl: null });
  dbMock.player.findFirst.mockResolvedValue({
    id: "player-1",
    identifiers: [
      { type: "LICENSE", value: BANNED_LICENSE },
      { type: "IP", value: "198.51.100.1" },
    ],
  });
  dbMock.ban.create.mockResolvedValue({ id: "ban-1" });
  dbMock.$transaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
    callback({ ban: dbMock.ban })
  );
  publishDownstreamEventRequiredMock.mockResolvedValue(undefined);
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (!httpServer) return resolve();
    httpServer.close(() => resolve());
  });
  httpServer = null;
});

describe("manual ban kicks the live connection", () => {
  it("kicks only the connection that belongs to the banned player", async () => {
    listLivePlayerTargetsMock.mockResolvedValue([
      { playerId: 7, playerLicense: BANNED_LICENSE, connectionEpoch: 3, resourceBootId: BOOT_ID },
      { playerId: 9, playerLicense: OTHER_LICENSE, connectionEpoch: 4, resourceBootId: BOOT_ID },
    ]);

    const response = await postBan();

    expect(response.status).toBe(201);
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledTimes(1);
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "player:kick",
      serverId: 7,
      playerLicense: BANNED_LICENSE,
      connectionEpoch: 3,
      resourceBootId: BOOT_ID,
    });
  });

  it("keeps the ban when the live snapshot cannot be read", async () => {
    listLivePlayerTargetsMock.mockRejectedValue(new Error("redis_down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await postBan();

    expect(response.status).toBe(201);
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("keeps the ban when the kick cannot be dispatched", async () => {
    listLivePlayerTargetsMock.mockResolvedValue([
      { playerId: 7, playerLicense: BANNED_LICENSE, connectionEpoch: 3, resourceBootId: BOOT_ID },
    ]);
    publishDownstreamEventRequiredMock.mockRejectedValue(new Error("downstream_unavailable"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await postBan();

    expect(response.status).toBe(201);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
