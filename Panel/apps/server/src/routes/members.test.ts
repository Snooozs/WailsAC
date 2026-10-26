import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  dbMock,
  getLicenseMock,
  getExplicitStaffLicenseMock,
  lookupDiscordGuildUserMock,
  lookupDiscordUserMock,
  publishDownstreamEventRequiredMock,
} = vi.hoisted(() => ({
  dbMock: {
    member: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    account: { findFirst: vi.fn() },
  },
  getLicenseMock: vi.fn(),
  getExplicitStaffLicenseMock: vi.fn(),
  lookupDiscordGuildUserMock: vi.fn(),
  lookupDiscordUserMock: vi.fn(),
  publishDownstreamEventRequiredMock: vi.fn(),
}));

vi.mock("../lib/license-access.js", () => ({
  getLicenseForExplicitPlatformAdminMembership: getExplicitStaffLicenseMock,
  getLicenseForOwnerOrPlatformAdmin: getLicenseMock,
}));
vi.mock("../lib/discord.js", () => ({
  lookupDiscordGuildUser: lookupDiscordGuildUserMock,
  lookupDiscordUser: lookupDiscordUserMock,
}));
vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../realtime/hub.js", () => ({ publishDownstreamEventRequired: publishDownstreamEventRequiredMock }));

import { membersRouter } from "./members.js";

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(isAdmin = false): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: "user-1", username: "user", email: "user@example.test", isAdmin };
    next();
  });
  app.use(membersRouter);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("Discord member lookup scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.account.findFirst.mockResolvedValue(null);
    lookupDiscordUserMock.mockResolvedValue({
      id: "1263091979307454496",
      username: "target",
      displayName: "Target",
      avatar: null,
    });
    lookupDiscordGuildUserMock.mockResolvedValue({
      id: "1263091979307454496",
      username: "target",
      displayName: "Target",
      avatar: null,
    });
  });

  it("does not expose the legacy global lookup route", async () => {
    const response = await fetch(`${await startServer()}/discord/lookup/1263091979307454496`);
    expect(response.status).toBe(404);
    expect(lookupDiscordUserMock).not.toHaveBeenCalled();
  });

  it("checks owner/platform-admin scope before querying Discord", async () => {
    getLicenseMock.mockResolvedValue(null);
    const response = await fetch(`${await startServer()}/licenses/license-1/discord/lookup/1263091979307454496`);
    expect(response.status).toBe(404);
    expect(lookupDiscordUserMock).not.toHaveBeenCalled();
  });

  it("lets platform staff with explicit server permissions use the lookup", async () => {
    getLicenseMock.mockResolvedValue(null);
    getExplicitStaffLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });

    const response = await fetch(
      `${await startServer(true)}/licenses/license-1/discord/lookup?query=1263091979307454496`,
    );

    expect(response.status).toBe(200);
    expect(getExplicitStaffLicenseMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "user-1", isAdmin: true }),
    );
    expect(getLicenseMock).toHaveBeenCalled();
  });

  it("looks up a linked Wails account locally before calling Discord", async () => {
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    dbMock.account.findFirst.mockResolvedValue({
      accountId: "1263091979307454496",
      user: { username: "target", name: "Target User", image: "https://cdn.example/avatar.png" },
    });

    const response = await fetch(
      `${await startServer()}/licenses/license-1/discord/lookup?query=1263091979307454496`,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "1263091979307454496",
      username: "target",
      displayName: "Target User",
      avatar: "https://cdn.example/avatar.png",
    });
    expect(lookupDiscordUserMock).not.toHaveBeenCalled();
  });

  it("finds a linked Wails account by its exact Discord username", async () => {
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    dbMock.account.findFirst.mockResolvedValue({
      accountId: "1263091979307454496",
      user: { username: "target.user", name: "Target User", image: null },
    });

    const response = await fetch(`${await startServer()}/licenses/license-1/discord/lookup?query=Target.User`);

    expect(response.status).toBe(200);
    expect(dbMock.account.findFirst).toHaveBeenCalledWith({
      where: {
        providerId: "discord",
        user: { is: { username: { equals: "target.user", mode: "insensitive" } } },
      },
      select: {
        accountId: true,
        user: { select: { username: true, name: true, image: true } },
      },
    });
    expect(lookupDiscordGuildUserMock).not.toHaveBeenCalled();
  });

  it("falls back to an exact guild username lookup", async () => {
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    const response = await fetch(`${await startServer()}/licenses/license-1/discord/lookup?query=%40Target`);

    expect(response.status).toBe(200);
    expect(lookupDiscordGuildUserMock).toHaveBeenCalledWith("target");
    expect(lookupDiscordUserMock).not.toHaveBeenCalled();
  });

  it("keeps an exact Discord ID addable when its profile lookup fails", async () => {
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    lookupDiscordUserMock.mockRejectedValue(new Error("discord_api_401"));

    const response = await fetch(
      `${await startServer()}/licenses/license-1/discord/lookup?query=1263091979307454496`,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "1263091979307454496",
      username: "1263091979307454496",
      displayName: "Discord user 1263091979307454496",
      avatar: null,
    });
  });

  it("reports invalid bot authentication for username lookups", async () => {
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
    lookupDiscordGuildUserMock.mockRejectedValue(new Error("discord_api_401"));

    const response = await fetch(
      `${await startServer()}/licenses/license-1/discord/lookup?query=target`,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "discord_auth_failed" });
  });
});

describe("dashboard members never grant a runtime bypass", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "owner-1" });
  });

  it("rejects the removed BYPASS permission when adding a member", async () => {
    const response = await fetch(`${await startServer()}/licenses/license-1/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        discordId: "1263091979307454496",
        displayName: "target",
        permissions: ["BYPASS"],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
    expect(dbMock.member.findFirst).not.toHaveBeenCalled();
    expect(dbMock.member.create).not.toHaveBeenCalled();
  });

  it("rejects the removed BYPASS permission when editing a member", async () => {
    dbMock.member.findUnique.mockResolvedValue({ id: "member-1", licenseId: "license-1" });
    const response = await fetch(`${await startServer()}/members/member-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permissions: ["BYPASS"] }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_body" });
    expect(dbMock.member.update).not.toHaveBeenCalled();
  });
});

describe("adding a member under a parallel race", () => {
  const body = JSON.stringify({ discordId: "123456789012345678", displayName: "helper", permissions: [] });
  const created = {
    id: "member-1",
    licenseId: "license-1",
    userId: null,
    discordId: "123456789012345678",
    displayName: "helper",
    permissions: [],
    addedAt: new Date("2026-10-10T00:00:00Z"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "user-1" });
    dbMock.member.findFirst.mockResolvedValue(null);
    dbMock.account.findFirst.mockResolvedValue(null);
  });

  it("creates the member when the unique index accepts the row", async () => {
    dbMock.member.create.mockResolvedValue(created);
    const response = await fetch(`${await startServer()}/licenses/license-1/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(201);
  });

  it("answers 409 already_member when a parallel request won the unique index", async () => {
    // The pre-check passed for both requests; the database refused the second insert.
    dbMock.member.create.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    const response = await fetch(`${await startServer()}/licenses/license-1/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "already_member" });
  });

  it("keeps other database errors as server errors", async () => {
    dbMock.member.create.mockRejectedValue(new Error("connection lost"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await fetch(`${await startServer()}/licenses/license-1/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(500);
    consoleError.mockRestore();
  });
});

describe("in-game panel permission", () => {
  const created = {
    id: "member-1",
    licenseId: "license-1",
    userId: null,
    discordId: "123456789012345678",
    displayName: "helper",
    permissions: ["INGAME_PANEL"],
    addedAt: new Date("2026-10-26T00:00:00Z"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseMock.mockResolvedValue({ id: "license-1", ownerId: "user-1" });
    dbMock.member.findFirst.mockResolvedValue(null);
    dbMock.account.findFirst.mockResolvedValue(null);
    publishDownstreamEventRequiredMock.mockResolvedValue(1);
  });

  it("accepts INGAME_PANEL next to ALL and asks the server to reload its admin list", async () => {
    dbMock.member.create.mockResolvedValue({ ...created, permissions: ["ALL", "INGAME_PANEL"] });
    const response = await fetch(`${await startServer()}/licenses/license-1/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        discordId: "123456789012345678",
        displayName: "helper",
        permissions: ["ALL", "INGAME_PANEL"],
      }),
    });
    expect(response.status).toBe(201);
    expect(dbMock.member.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ permissions: ["ALL", "INGAME_PANEL"] }),
    }));
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", { type: "ingame:refresh" });
  });

  it("refreshes the admin list after a permission change and after a removal", async () => {
    dbMock.member.findUnique.mockResolvedValue({ ...created, userId: null });
    dbMock.member.update.mockResolvedValue(created);
    dbMock.member.delete.mockResolvedValue(created);
    const base = await startServer();

    const patched = await fetch(`${base}/members/member-1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permissions: ["INGAME_PANEL", "MANAGE_BANS"] }),
    });
    expect(patched.status).toBe(200);
    const removed = await fetch(`${base}/members/member-1`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledTimes(2);
  });

  it("still answers when the server is offline and the refresh cannot be delivered", async () => {
    dbMock.member.create.mockResolvedValue(created);
    publishDownstreamEventRequiredMock.mockRejectedValue(new Error("no_downstream_owner"));
    const response = await fetch(`${await startServer()}/licenses/license-1/members`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ discordId: "123456789012345678", displayName: "helper", permissions: ["INGAME_PANEL"] }),
    });
    expect(response.status).toBe(201);
  });
});
