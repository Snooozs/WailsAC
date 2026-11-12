import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  banFindManyMock,
  getLicenseForPermissionMock,
  isLicenseAdminTierMock,
  matchesLivePlayerTargetMock,
  noteDeleteManyMock,
  noteFindManyMock,
  noteUpsertMock,
  playerFindUniqueMock,
  resolveLivePlayerTargetMock,
  serverCountryMock,
} = vi.hoisted(() => ({
  banFindManyMock: vi.fn(),
  getLicenseForPermissionMock: vi.fn(),
  isLicenseAdminTierMock: vi.fn(),
  matchesLivePlayerTargetMock: vi.fn(),
  noteDeleteManyMock: vi.fn(),
  noteFindManyMock: vi.fn(),
  noteUpsertMock: vi.fn(),
  playerFindUniqueMock: vi.fn(),
  resolveLivePlayerTargetMock: vi.fn(),
  serverCountryMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({
  db: {
    player: { findUnique: playerFindUniqueMock },
    ban: { findMany: banFindManyMock },
    playerNote: {
      findMany: noteFindManyMock,
      upsert: noteUpsertMock,
      deleteMany: noteDeleteManyMock,
    },
  },
}));
vi.mock("../lib/server-country.js", () => ({
  serverCountry: serverCountryMock,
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

async function startServer(userId = "member-1"): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      id: userId,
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
        license: { serverIp: "198.51.100.10" },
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
        license: { serverIp: "203.0.113.9" },
        identifiers: [],
        identifierAliases: [{ value: "license:player" }],
      },
    ]);
    serverCountryMock.mockImplementation(async (ip: string | null) =>
      ip === "198.51.100.10" ? "DE" : ip === "203.0.113.9" ? "US" : null,
    );
    noteFindManyMock.mockResolvedValue([]);
  });

  it("returns exact local playtime, privacy-bounded global ban reasons and the ban server country", async () => {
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
          country: "DE",
        },
        {
          reason: "NoClip",
          bannedAt: "2026-08-28T12:00:00.000Z",
          active: false,
          country: "US",
        },
      ],
      notes: [],
      canEditNote: true,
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

  it("returns this server's note first and other servers' notes with only a country", async () => {
    noteFindManyMock.mockResolvedValue([
      {
        id: "note-foreign",
        licenseId: "license-2",
        playerLicense: "license:player",
        text: "Cheats with a menu, banned twice",
        authorName: "other-staff",
        updatedAt: new Date("2026-10-20T10:00:00.000Z"),
        license: { serverIp: "203.0.113.9" },
      },
      {
        id: "note-foreign-duplicate",
        licenseId: "license-2",
        playerLicense: "steam:abc",
        text: "older note of the same server",
        authorName: "other-staff",
        updatedAt: new Date("2026-10-19T10:00:00.000Z"),
        license: { serverIp: "203.0.113.9" },
      },
      {
        id: "note-own-other-key",
        licenseId: "license-1",
        playerLicense: "steam:abc",
        text: "belongs to another player record",
        authorName: "member",
        updatedAt: new Date("2026-10-18T10:00:00.000Z"),
        license: { serverIp: "198.51.100.10" },
      },
      {
        id: "note-own",
        licenseId: "license-1",
        playerLicense: "license:player",
        text: "Warned about boosting",
        authorName: "member",
        updatedAt: new Date("2026-10-17T10:00:00.000Z"),
        license: { serverIp: "198.51.100.10" },
      },
    ]);
    const baseUrl = await startServer();
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players/42/stats?${query}`);
    const body = (await response.json()) as Record<string, any>;

    expect(response.status).toBe(200);
    expect(body.notes).toEqual([
      {
        id: "note-own",
        text: "Warned about boosting",
        updatedAt: "2026-10-17T10:00:00.000Z",
        own: true,
        author: "member",
        country: "DE",
      },
      {
        id: "note-foreign",
        text: "Cheats with a menu, banned twice",
        updatedAt: "2026-10-20T10:00:00.000Z",
        own: false,
        author: null,
        country: "US",
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("other-staff");
    expect(noteFindManyMock).toHaveBeenCalledWith(expect.objectContaining({
      where: { playerLicense: { in: expect.arrayContaining(["license:player"]) } },
    }));
  });

  it("reports that staff without ban permission cannot edit the note", async () => {
    getLicenseForPermissionMock.mockImplementation(async (_id: string, _user: unknown, permission: string) =>
      permission === "PLAYERS_LOOKUP" ? { id: "license-1", ownerId: "member-1", members: [] } : null,
    );
    const baseUrl = await startServer();
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players/42/stats?${query}`);

    expect(((await response.json()) as Record<string, any>).canEditNote).toBe(false);
  });

  it("lists at most ten bans and keeps the count of all of them", async () => {
    banFindManyMock.mockResolvedValue(
      Array.from({ length: 14 }, (_, index) => ({
        id: `ban-${index}`,
        licenseId: "license-2",
        reason: "private",
        detectionType: "NoClip",
        bannedAt: new Date(Date.UTC(2026, 7, 29 - index)),
        expiresAt: null,
        revokedAt: null,
        license: { serverIp: null },
        identifiers: [{ value: "license:player" }],
        identifierAliases: [],
      })),
    );
    const baseUrl = await startServer();
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const body = (await (await fetch(`${baseUrl}/licenses/license-1/live-players/42/stats?${query}`)).json()) as Record<string, any>;

    expect(body.globalBanCount).toBe(14);
    expect(body.recentBans).toHaveLength(10);
    expect(body.recentBans[0].country).toBeNull();
  });
});

describe("live-player notes", () => {
  const target = {
    playerLicense: "license:player",
    connectionEpoch: 7,
    resourceBootId: RESOURCE_BOOT_ID,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1", ownerId: "member-1", members: [] });
    resolveLivePlayerTargetMock.mockResolvedValue({ playerId: 42, ...target });
    matchesLivePlayerTargetMock.mockReturnValue(true);
    playerFindUniqueMock.mockResolvedValue({ id: "player-1" });
    noteUpsertMock.mockResolvedValue({});
    noteDeleteManyMock.mockResolvedValue({ count: 1 });
  });

  async function putNote(baseUrl: string, text: string) {
    return fetch(`${baseUrl}/licenses/license-1/live-players/42/note`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...target, text }),
    });
  }

  it("saves one normalised note per server and player", async () => {
    const baseUrl = await startServer("writer-save");
    const response = await putNote(baseUrl, "  Uses   a menu\n and boosts  ");

    expect(response.status).toBe(200);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "writer-save" }),
      "MANAGE_BANS",
    );
    expect(noteUpsertMock).toHaveBeenCalledWith({
      where: { licenseId_playerLicense: { licenseId: "license-1", playerLicense: "license:player" } },
      create: {
        licenseId: "license-1",
        playerLicense: "license:player",
        text: "Uses a menu and boosts",
        authorName: "member",
      },
      update: { text: "Uses a menu and boosts", authorName: "member" },
    });
  });

  it.each([
    ["", "empty"],
    ["x".repeat(201), "too_long"],
    ["join discord.gg/abcd now", "link"],
    ["see https://example.test", "link"],
    ["what a f u c k e r", "profanity"],
    ["sch3iße player", "profanity"],
    ["zero\u200Bwidth", "control_characters"],
  ])("rejects %j as %s without touching the database", async (text, problem) => {
    const baseUrl = await startServer("writer-reject");
    const response = await putNote(baseUrl, text);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ error: "invalid_note", problem });
    expect(noteUpsertMock).not.toHaveBeenCalled();
  });

  it("refuses a stale player target and an unknown player", async () => {
    const baseUrl = await startServer("writer-stale");
    matchesLivePlayerTargetMock.mockReturnValueOnce(false);
    expect((await putNote(baseUrl, "fine")).status).toBe(409);

    playerFindUniqueMock.mockResolvedValueOnce(null);
    expect((await putNote(baseUrl, "fine")).status).toBe(404);
    expect(noteUpsertMock).not.toHaveBeenCalled();
  });

  it("refuses staff without ban permission and unknown body fields", async () => {
    const baseUrl = await startServer("writer-forbidden");
    getLicenseForPermissionMock.mockResolvedValueOnce(null);
    expect((await putNote(baseUrl, "fine")).status).toBe(404);

    const extra = await fetch(`${baseUrl}/licenses/license-1/live-players/42/note`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...target, text: "fine", licenseId: "license-2" }),
    });
    expect(extra.status).toBe(400);
    expect(noteUpsertMock).not.toHaveBeenCalled();
  });

  it("limits how often one staff member can write notes", async () => {
    const baseUrl = await startServer("writer-flood");
    for (let index = 0; index < 20; index += 1) {
      expect((await putNote(baseUrl, `note ${index}`)).status).toBe(200);
    }
    const limited = await putNote(baseUrl, "one too many");

    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(noteUpsertMock).toHaveBeenCalledTimes(20);
  });

  it("deletes only this server's note", async () => {
    const baseUrl = await startServer("writer-delete");
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players/42/note?${query}`, {
      method: "DELETE",
    });

    expect(response.status).toBe(200);
    expect(noteDeleteManyMock).toHaveBeenCalledWith({
      where: { licenseId: "license-1", playerLicense: "license:player" },
    });
  });

  it("does not delete on a stale target", async () => {
    const baseUrl = await startServer("writer-delete-stale");
    matchesLivePlayerTargetMock.mockReturnValueOnce(false);
    const query = new URLSearchParams({
      playerLicense: "license:player",
      connectionEpoch: "7",
      resourceBootId: RESOURCE_BOOT_ID,
    });
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players/42/note?${query}`, {
      method: "DELETE",
    });

    expect(response.status).toBe(409);
    expect(noteDeleteManyMock).not.toHaveBeenCalled();
  });
});