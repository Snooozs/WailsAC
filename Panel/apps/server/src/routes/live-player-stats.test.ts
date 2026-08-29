import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  banFindManyMock,
  getLicenseForPermissionMock,
  isLicenseAdminTierMock,
  matchesLivePlayerTargetMock,
  playerFindUniqueMock,
  resolveLivePlayerTargetMock,
} = vi.hoisted(() => ({
  banFindManyMock: vi.fn(),
  getLicenseForPermissionMock: vi.fn(),
  isLicenseAdminTierMock: vi.fn(),
  matchesLivePlayerTargetMock: vi.fn(),
  playerFindUniqueMock: vi.fn(),
  resolveLivePlayerTargetMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({
  db: {
    player: { findUnique: playerFindUniqueMock },
    ban: { findMany: banFindManyMock },
  },
}));
vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return { get: vi.fn() };
  }),
}));
vi.mock("../lib/license-access.js", () => ({
  getLicenseForPermission: getLicenseForPermissionMock,
  isLicenseAdminTier: isLicenseAdminTierMock,
}));
vi.mock("../lib/live-player-target.js", () => ({
  matchesLivePlayerTarget: matchesLivePlayerTargetMock,
  resolveLivePlayerTarget: resolveLivePlayerTargetMock,
}));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEventRequired: vi.fn(),
}));

import { livePlayersRouter } from "./live-players.js";

const RESOURCE_BOOT_ID = "b".repeat(64);
let httpServer: Server | null = null;

async function startServer(): Promise<string> {
  const app = express();
  app.use((req, _res, next) => {
    req.user = {
      id: "member-1",
      username: "member",
      email: "member@example.test",
      isAdmin: false,
    };
    next();
  });
  app.use(livePlayersRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (httpServer) {
    await new Promise<void>((resolve, reject) => {
      httpServer!.close((error) => error ? reject(error) : resolve());
    });
    httpServer = null;
  }
});

describe("live-player stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseForPermissionMock.mockResolvedValue({
      id: "license-1",
      ownerId: "member-1",
      members: [],
    });
    isLicenseAdminTierMock.mockReturnValue(true);
    resolveLivePlayerTargetMock.mockResolvedValue({
      playerId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
    });
    matchesLivePlayerTargetMock.mockReturnValue(true);
    playerFindUniqueMock.mockResolvedValue({
      id: "player-1",
      playTimeSeconds: 7_500,
      identifiers: [
        { type: "LICENSE", value: "license:player" },
        { type: "IP", value: "ip:shared" },
      ],
      sessions: [],
    });
    banFindManyMock.mockResolvedValue([
      {
        id: "ban-own",
        licenseId: "license-1",
        reason: "Manual review details",
        detectionType: "Manual",
        bannedAt: new Date("2026-08-29T12:00:00.000Z"),
        expiresAt: null,
        revokedAt: null,
        identifiers: [{ value: "license:player" }],
        identifierAliases: [],
      },
      {
        id: "ban-global",
        licenseId: "license-2",
        reason: "Private note from another customer",
        detectionType: "NoClip",
        bannedAt: new Date("2026-08-28T12:00:00.000Z"),
        expiresAt: null,
        revokedAt: new Date("2026-08-28T13:00:00.000Z"),
        identifiers: [],
        identifierAliases: [{ value: "license:player" }],
      },
    ]);
  });

  it("returns exact local playtime and privacy-bounded global ban reasons", async () => {
    const baseUrl = await startServer();
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players/42/stats?${query}`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      globalBanCount: 2,
      playTimeSeconds: 7_500,
      recentBans: [
        {
          reason: "Manual review details",
          bannedAt: "2026-08-29T12:00:00.000Z",
          active: true,
        },
        {
          reason: "NoClip",
          bannedAt: "2026-08-28T12:00:00.000Z",
          active: false,
        },
      ],
    });
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "member-1" }),
      "PLAYERS_LOOKUP"
    );
    expect(banFindManyMock).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: expect.any(Array) }),
      orderBy: { bannedAt: "desc" },
    }));
  });

  it("does not reveal stats without player-lookup permission", async () => {
    getLicenseForPermissionMock.mockResolvedValueOnce(null);
    const baseUrl = await startServer();
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players/42/stats?${query}`);

    expect(response.status).toBe(404);
    expect(resolveLivePlayerTargetMock).not.toHaveBeenCalled();
    expect(playerFindUniqueMock).not.toHaveBeenCalled();
    expect(banFindManyMock).not.toHaveBeenCalled();
  });
});
