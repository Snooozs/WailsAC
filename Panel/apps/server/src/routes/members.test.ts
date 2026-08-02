import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, getLicenseMock, lookupDiscordUserMock } = vi.hoisted(() => ({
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
  lookupDiscordUserMock: vi.fn(),
}));

vi.mock("../lib/license-access.js", () => ({
  getLicenseForOwnerOrPlatformAdmin: getLicenseMock,
}));
vi.mock("../lib/discord.js", () => ({
  isDiscordConfigured: () => true,
  lookupDiscordUser: lookupDiscordUserMock,
}));
vi.mock("@wails/database", () => ({ db: dbMock }));

import { membersRouter } from "./members.js";

let server: Server | null = null;
afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: "user-1", username: "user", email: "user@example.test", isAdmin: false };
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
    lookupDiscordUserMock.mockResolvedValue({ id: "1263091979307454496", username: "target" });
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
