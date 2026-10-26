import { beforeEach, describe, expect, it, vi } from "vitest";
import type { License } from "@wails/database";

const { dbMock, redisStore } = vi.hoisted(() => ({
  dbMock: {
    user: { findUnique: vi.fn() },
    account: { findFirst: vi.fn() },
    member: { findMany: vi.fn() },
    player: { findMany: vi.fn(), count: vi.fn() },
    playerNote: { findMany: vi.fn() },
    serverLog: { findMany: vi.fn() },
    ban: { findMany: vi.fn(), count: vi.fn() },
    playerSession: { count: vi.fn() },
    serverMetrics: { findMany: vi.fn() },
  },
  redisStore: new Map<string, string>(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("ioredis", () => ({
  default: class {
    get = vi.fn(async (key: string) => redisStore.get(key) ?? null);
    zrangebyscore = vi.fn(async () => []);
    hmget = vi.fn(async (_key: string, ...fields: string[]) => fields.map(() => null));
  },
}));

import { handleIngameQuery } from "./ingame.js";

const license = { id: "license-1", ownerId: "owner-1" } as License;

beforeEach(() => {
  vi.clearAllMocks();
  redisStore.clear();
  dbMock.user.findUnique.mockResolvedValue({
    username: "snoozs",
    name: "Snoozs Display",
    image: "https://cdn.discordapp.com/avatars/111111111111111111/a_1b2c3d.png",
    isBanned: false,
  });
  dbMock.account.findFirst.mockResolvedValue({ accountId: "111111111111111111" });
  dbMock.member.findMany.mockResolvedValue([]);
});

describe("ingameQuery admins", () => {
  it("lists the owner with every flag and members by their in-game grant", async () => {
    dbMock.member.findMany.mockResolvedValue([
      { discordId: "222222222222222222", displayName: "Lena", permissions: ["INGAME_PANEL"], user: null },
      {
        discordId: "333333333333333333",
        displayName: "Kai",
        permissions: ["INGAME_PANEL", "MANAGE_BANS"],
        user: { username: "kai_staff", image: "https://evil.example/avatar.png", isBanned: false, accounts: [] },
      },
      {
        discordId: "444444444444444444",
        displayName: "Banned",
        permissions: ["INGAME_PANEL", "ALL"],
        user: { isBanned: true, accounts: [] },
      },
      // ALL alone never opens the in-game panel.
      { discordId: "555555555555555555", displayName: "Dashboard only", permissions: ["ALL"], user: null },
      { discordId: null, displayName: "No Discord", permissions: ["INGAME_PANEL"], user: { isBanned: false, accounts: [] } },
    ]);

    const result = await handleIngameQuery(license, { kind: "admins" });

    expect(result).toEqual({
      ok: true,
      data: {
        admins: [
          {
            discordId: "111111111111111111",
            name: "snoozs",
            avatar: "https://cdn.discordapp.com/avatars/111111111111111111/a_1b2c3d.png",
            bans: true,
            reasons: true,
          },
          { discordId: "222222222222222222", name: "Lena", avatar: null, bans: false, reasons: false },
          // The Panel username wins over the member display name; a non-Discord picture is dropped.
          { discordId: "333333333333333333", name: "kai_staff", avatar: null, bans: true, reasons: false },
        ],
      },
    });
    expect(dbMock.member.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { licenseId: "license-1", permissions: { has: "INGAME_PANEL" } },
    }));
  });

  it("falls back to the linked Discord account of a member row without a Discord ID", async () => {
    dbMock.member.findMany.mockResolvedValue([
      {
        discordId: null,
        displayName: "Linked",
        permissions: ["INGAME_PANEL", "ALL"],
        user: { isBanned: false, accounts: [{ accountId: "666666666666666666" }] },
      },
    ]);
    const result = await handleIngameQuery(license, { kind: "admins" });
    expect(result.ok && (result.data as { admins: unknown[] }).admins).toContainEqual(
      { discordId: "666666666666666666", name: "Linked", avatar: null, bans: true, reasons: true },
    );
  });

  it("leaves out a banned owner", async () => {
    dbMock.user.findUnique.mockResolvedValue({ username: "owner", name: null, isBanned: true });
    const result = await handleIngameQuery(license, { kind: "admins" });
    expect(result).toEqual({ ok: true, data: { admins: [] } });
  });
});

describe("ingameQuery input and privacy", () => {
  it("rejects unknown kinds, extra fields and short lookups", async () => {
    expect(await handleIngameQuery(license, { kind: "console" })).toEqual({ ok: false, error: "invalid_body" });
    expect(await handleIngameQuery(license, { kind: "admins", extra: 1 })).toEqual({ ok: false, error: "invalid_body" });
    expect(await handleIngameQuery(license, { kind: "lookup", query: "a" })).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.player.findMany).not.toHaveBeenCalled();
  });

  it("never returns IP identifiers in a lookup", async () => {
    dbMock.player.findMany.mockResolvedValue([{
      playerName: "Mike",
      playerLicense: "license:abc",
      firstJoin: new Date("2026-10-01T00:00:00Z"),
      lastJoin: new Date("2026-10-26T00:00:00Z"),
      playTimeSeconds: 7260,
      identifiers: [
        { type: "license", value: "license:abc" },
        { type: "ip", value: "ip:203.0.113.9" },
        { type: "discord", value: "discord:1" },
      ],
      bans: [{ detectionType: "NoClip", bannedAt: new Date("2026-10-02T00:00:00Z"), revokedAt: new Date(), expiresAt: null }],
    }]);
    dbMock.playerNote.findMany.mockResolvedValue([{ playerLicense: "license:abc", text: "Warned once" }]);

    const result = await handleIngameQuery(license, { kind: "lookup", query: "mik" });
    const player = result.ok ? (result.data as { players: Array<Record<string, unknown>> }).players[0] : null;
    expect(player?.identifiers).toEqual([
      { type: "license", value: "license:abc" },
      { type: "discord", value: "discord:1" },
    ]);
    expect(player?.playTimeMinutes).toBe(121);
    expect(player?.note).toBe("Warned once");
    expect(player?.bans).toEqual([{ detectionType: "NoClip", bannedAt: "2026-10-02T00:00:00.000Z", active: false }]);
  });

  it("hands out only the TURN credentials apps/server stored", async () => {
    expect(await handleIngameQuery(license, { kind: "turn" })).toEqual({ ok: true, data: { iceServers: [] } });
    redisStore.set("ingame:turn", JSON.stringify({ iceServers: [{ urls: ["turn:example:3478"], username: "u", credential: "c" }] }));
    expect(await handleIngameQuery(license, { kind: "turn" })).toEqual({
      ok: true,
      data: { iceServers: [{ urls: ["turn:example:3478"], username: "u", credential: "c" }] },
    });
  });
});

describe("ingameAvatar", () => {
  it("passes only Discord CDN avatar URLs", async () => {
    const { ingameAvatar } = await import("@wails/types");
    expect(ingameAvatar("https://cdn.discordapp.com/avatars/111111111111111111/a_1b2c3d.png")).toBe(
      "https://cdn.discordapp.com/avatars/111111111111111111/a_1b2c3d.png",
    );
    expect(ingameAvatar("https://cdn.discordapp.com/embed/avatars/3.png")).toBe("https://cdn.discordapp.com/embed/avatars/3.png");
    expect(ingameAvatar("https://cdn.discordapp.com/avatars/111111111111111111/a.png?size=64")).toBeNull();
    expect(ingameAvatar("http://cdn.discordapp.com/avatars/111111111111111111/a.png")).toBeNull();
    expect(ingameAvatar("https://cdn.discordapp.com.evil.example/avatars/1/a.png")).toBeNull();
    expect(ingameAvatar("https://wailsac.eu/uploads/a.png")).toBeNull();
    expect(ingameAvatar(null)).toBeNull();
  });
});
