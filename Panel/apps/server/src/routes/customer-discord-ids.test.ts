import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type License = { ownerId: string; isBanned: boolean; expiresAt: Date | null };
type Account = { userId: string; providerId: string; accountId: string; userBanned: boolean };

const { licenses, accounts, dbMock } = vi.hoisted(() => {
  const licenses: License[] = [];
  const accounts: Account[] = [];
  const dbMock = {
    license: {
      findMany: vi.fn(async ({ where }: any) => {
        const now: Date = where.OR[1].expiresAt.gt;
        const usable = licenses.filter((license) =>
          license.isBanned === where.isBanned && (license.expiresAt === null || license.expiresAt > now));
        return [...new Set(usable.map((license) => license.ownerId))].map((ownerId) => ({ ownerId }));
      }),
    },
    account: {
      findMany: vi.fn(async ({ where }: any) =>
        accounts
          .filter((account) => account.providerId === where.providerId
            && where.userId.in.includes(account.userId)
            && account.userBanned === where.user.isBanned)
          .map((account) => ({ accountId: account.accountId }))),
    },
  };
  return { licenses, accounts, dbMock };
});

vi.mock("@wails/database", () => ({ db: dbMock }));

import { customerDiscordIds, customerDiscordIdsRouter } from "./customer-discord-ids.js";

const NOW = new Date("2026-10-04T12:00:00Z");
const SECRET = "s".repeat(40);

beforeEach(() => {
  licenses.length = 0;
  accounts.length = 0;
});

describe("customerDiscordIds", () => {
  it("returns the Discord account of every owner with a usable license, once", async () => {
    licenses.push(
      { ownerId: "lifetime", isBanned: false, expiresAt: null },
      { ownerId: "monthly", isBanned: false, expiresAt: new Date("2026-11-01T00:00:00Z") },
      { ownerId: "monthly", isBanned: false, expiresAt: null },
      { ownerId: "expired", isBanned: false, expiresAt: new Date("2026-10-01T00:00:00Z") },
      { ownerId: "suspended", isBanned: true, expiresAt: null },
      { ownerId: "banned-user", isBanned: false, expiresAt: null },
      { ownerId: "password-only", isBanned: false, expiresAt: null },
    );
    accounts.push(
      { userId: "lifetime", providerId: "discord", accountId: "100000000000000001", userBanned: false },
      { userId: "monthly", providerId: "discord", accountId: "100000000000000002", userBanned: false },
      { userId: "expired", providerId: "discord", accountId: "100000000000000003", userBanned: false },
      { userId: "suspended", providerId: "discord", accountId: "100000000000000004", userBanned: false },
      { userId: "banned-user", providerId: "discord", accountId: "100000000000000005", userBanned: true },
      { userId: "password-only", providerId: "credential", accountId: "password-only", userBanned: false },
    );
    expect(await customerDiscordIds(NOW)).toEqual(["100000000000000001", "100000000000000002"]);
  });

  it("returns nothing without any usable license", async () => {
    licenses.push({ ownerId: "expired", isBanned: false, expiresAt: new Date("2026-10-01T00:00:00Z") });
    expect(await customerDiscordIds(NOW)).toEqual([]);
  });
});

describe("GET /internal/customer-discord-ids", () => {
  let server: Server;
  let base: string;
  const previousSecret = process.env.TRIAL_KEY_BOT_SECRET;

  beforeEach(async () => {
    process.env.TRIAL_KEY_BOT_SECRET = SECRET;
    const app = express();
    app.use("/internal", customerDiscordIdsRouter);
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(async () => {
    process.env.TRIAL_KEY_BOT_SECRET = previousSecret;
    await new Promise((resolve) => server.close(resolve));
  });

  it("refuses a caller without the bot secret", async () => {
    const response = await fetch(`${base}/internal/customer-discord-ids`, { headers: { "x-trial-key-secret": "wrong" } });
    expect(response.status).toBe(401);
  });

  it("answers the bot", async () => {
    licenses.push({ ownerId: "lifetime", isBanned: false, expiresAt: null });
    accounts.push({ userId: "lifetime", providerId: "discord", accountId: "100000000000000001", userBanned: false });
    const response = await fetch(`${base}/internal/customer-discord-ids`, { headers: { "x-trial-key-secret": SECRET } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ discordIds: ["100000000000000001"] });
  });
});
