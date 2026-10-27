import type { Server } from "node:http";
import express from "express";
import type { AdminCustomerDetail, AdminCustomerList } from "@wails/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, lookupDiscordProfileMock, serverCountryMock } = vi.hoisted(() => ({
  dbMock: {
    user: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    license: { findMany: vi.fn(), count: vi.fn() },
    serverInfo: { count: vi.fn() },
    session: { findMany: vi.fn(), count: vi.fn() },
    redemptionKey: { count: vi.fn() },
    ban: { groupBy: vi.fn() },
    player: { groupBy: vi.fn() },
    auditEvent: { findMany: vi.fn(), create: vi.fn() },
  },
  lookupDiscordProfileMock: vi.fn(),
  serverCountryMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/discord.js", () => ({ lookupDiscordProfile: lookupDiscordProfileMock }));
vi.mock("../lib/server-country.js", () => ({ serverCountry: serverCountryMock }));

import { adminCustomersRouter } from "./admin-customers.js";

let httpServer: Server | null = null;

async function startServer(): Promise<string> {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: "admin-1", username: "admin", email: "admin@example.test", isAdmin: true };
    next();
  });
  app.use(adminCustomersRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

const user = (overrides: Record<string, unknown> = {}) => ({
  id: "user-1",
  username: "alpha",
  email: "alpha@example.test",
  image: null,
  isAdmin: false,
  isBanned: false,
  accounts: [{ accountId: "1263091979307454496" }],
  ...overrides,
});

const licenseRow = (overrides: Record<string, unknown> = {}) => ({
  ownerId: "user-1",
  serverName: "Alpha Roleplay",
  licenseKey: "KEY-ONE",
  serverIp: "203.0.113.7",
  isBanned: false,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.user.findMany.mockResolvedValue([user()]);
  dbMock.user.count.mockResolvedValue(1);
  dbMock.license.findMany.mockResolvedValue([]);
  dbMock.license.count.mockResolvedValue(0);
  dbMock.serverInfo.count.mockResolvedValue(0);
  dbMock.session.findMany.mockResolvedValue([]);
  dbMock.session.count.mockResolvedValue(0);
  dbMock.redemptionKey.count.mockResolvedValue(0);
  dbMock.ban.groupBy.mockResolvedValue([]);
  dbMock.player.groupBy.mockResolvedValue([]);
  dbMock.auditEvent.findMany.mockResolvedValue([]);
  dbMock.auditEvent.create.mockResolvedValue({ id: "audit-1" });
  serverCountryMock.mockResolvedValue(null);
  lookupDiscordProfileMock.mockResolvedValue({
    status: "ok",
    displayName: "Alpha",
    username: "alpha",
    avatarUrl: null,
    bannerUrl: null,
    accentColor: null,
    badges: [],
    joinedGuildAt: null,
    boostingSince: null,
    roles: [{ id: "r1", name: "Customer", color: "#2ecc71" }],
  });
});

describe("GET /admin/customers", () => {
  it("lists customers with server counts and global stats", async () => {
    dbMock.license.findMany.mockImplementation(async (args: { select?: Record<string, boolean>; distinct?: string[] }) =>
      args.distinct ? [{ ownerId: "user-1" }] : [licenseRow(), licenseRow({ serverName: "Alpha Two", licenseKey: "KEY-TWO", isBanned: true })],
    );
    dbMock.user.count.mockResolvedValueOnce(12).mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    dbMock.license.count.mockResolvedValue(30);
    dbMock.serverInfo.count.mockResolvedValue(7);

    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/admin/customers`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as AdminCustomerList;
    expect(body.customers).toEqual([
      {
        id: "user-1",
        username: "alpha",
        email: "alpha@example.test",
        image: null,
        discordId: "1263091979307454496",
        isAdmin: false,
        isBanned: false,
        serverCount: 2,
        suspendedServerCount: 1,
        matchedBy: null,
      },
    ]);
    expect(body.stats).toMatchObject({ servers: 30, serversOnline: 7 });
    expect(body.total).toBeGreaterThanOrEqual(1);
    expect(dbMock.session.findMany).not.toHaveBeenCalled();
  });

  it("searches usernames, e-mails, Discord IDs, customer IPs and servers", async () => {
    dbMock.license.findMany.mockImplementation(async (args: { distinct?: string[] }) =>
      args.distinct ? [{ ownerId: "user-1" }] : [licenseRow()],
    );

    const baseUrl = await startServer();
    await fetch(`${baseUrl}/admin/customers?q=${encodeURIComponent("  roleplay ")}`);

    const where = dbMock.user.findMany.mock.calls[0]![0].where;
    const search = where.AND[0].OR;
    expect(search).toEqual(
      expect.arrayContaining([
        { username: { contains: "roleplay", mode: "insensitive" } },
        { email: { contains: "roleplay", mode: "insensitive" } },
        { accounts: { some: { providerId: "discord", accountId: { contains: "roleplay" } } } },
        { sessions: { some: { ipAddress: { contains: "roleplay" } } } },
        { id: { in: ["user-1"] } },
      ]),
    );
    const licenseSearch = dbMock.license.findMany.mock.calls.find(([args]) => args.distinct && args.where.OR)![0].where.OR;
    expect(licenseSearch).toEqual([
      { serverName: { contains: "roleplay", mode: "insensitive" } },
      { licenseKey: { contains: "roleplay", mode: "insensitive" } },
      { serverIp: { contains: "roleplay" } },
    ]);
  });

  it("says which field a result matched", async () => {
    dbMock.license.findMany.mockImplementation(async (args: { distinct?: string[] }) =>
      args.distinct ? [{ ownerId: "user-1" }] : [licenseRow()],
    );
    const baseUrl = await startServer();

    const byServer = (await (await fetch(`${baseUrl}/admin/customers?q=roleplay`)).json()) as AdminCustomerList;
    expect(byServer.customers[0]?.matchedBy).toEqual({ field: "Server name", value: "Alpha Roleplay" });

    dbMock.session.findMany.mockResolvedValue([{ userId: "user-1", ipAddress: "198.51.100.20" }, { userId: "other", ipAddress: "198.51.100.21" }]);
    const byIp = (await (await fetch(`${baseUrl}/admin/customers?q=198.51.100`)).json()) as AdminCustomerList;
    expect(byIp.customers[0]?.matchedBy).toEqual({ field: "Customer IP", value: "198.51.100.20" });
    expect(dbMock.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: { in: ["user-1"] }, ipAddress: { contains: "198.51.100" } } }),
    );
  });

  it("filters suspended customers by account or by suspended server", async () => {
    dbMock.license.findMany.mockImplementation(async (args: { distinct?: string[] }) =>
      args.distinct ? [{ ownerId: "user-9" }] : [],
    );
    const baseUrl = await startServer();

    await fetch(`${baseUrl}/admin/customers?filter=suspended`);

    const where = dbMock.user.findMany.mock.calls[0]![0].where;
    expect(where.AND[1]).toEqual({ OR: [{ isBanned: true }, { id: { in: ["user-9"] } }] });
    const ownerQuery = dbMock.license.findMany.mock.calls.find(([args]) => args.distinct && args.where.isBanned === true);
    expect(ownerQuery).toBeDefined();
  });

  it("filters customers without a server and expiring servers", async () => {
    dbMock.license.findMany.mockImplementation(async (args: { distinct?: string[] }) =>
      args.distinct ? [{ ownerId: "user-2" }] : [],
    );
    const baseUrl = await startServer();

    await fetch(`${baseUrl}/admin/customers?filter=noserver`);
    expect(dbMock.user.findMany.mock.calls[0]![0].where.AND[1]).toEqual({ id: { notIn: ["user-2"] } });

    await fetch(`${baseUrl}/admin/customers?filter=expiring`);
    const expiring = dbMock.license.findMany.mock.calls
      .map(([args]) => args)
      .find((args) => args.distinct && args.where.expiresAt);
    expect(expiring.where.isBanned).toBe(false);
    expect(expiring.where.expiresAt.gt).toBeInstanceOf(Date);
    const spanDays = (expiring.where.expiresAt.lte.getTime() - expiring.where.expiresAt.gt.getTime()) / 86_400_000;
    expect(Math.round(spanDays)).toBe(14);
  });

  it("falls back to all customers for an unknown filter and caps the limit", async () => {
    const baseUrl = await startServer();

    await fetch(`${baseUrl}/admin/customers?filter=nonsense&limit=100000`);

    const args = dbMock.user.findMany.mock.calls[0]![0];
    expect(args.where.AND[1]).toEqual({});
    expect(args.take).toBe(100);
  });

  it("does not select password hashes or tokens", async () => {
    const baseUrl = await startServer();

    await fetch(`${baseUrl}/admin/customers`);

    const select = dbMock.user.findMany.mock.calls[0]![0].select;
    expect(Object.keys(select).sort()).toEqual(["accounts", "email", "id", "image", "isAdmin", "isBanned", "username"]);
    expect(select.accounts).toEqual({ where: { providerId: "discord" }, select: { accountId: true }, take: 1 });
  });
});

describe("GET /admin/customers/:userId", () => {
  const now = new Date("2026-10-20T12:00:00.000Z");
  const dbLicense = {
    id: "license-1",
    ownerId: "user-1",
    licenseKey: "KEY-ONE",
    serverName: "Alpha Roleplay",
    serverIp: "203.0.113.7",
    bannerUrl: null,
    appealDiscordUrl: null,
    licenseType: "MONTHLY",
    expiresAt: new Date("2026-11-20T12:00:00.000Z"),
    isBanned: false,
    banReason: null,
    gameplayProofEnabled: false,
    policyRevision: 3,
    createdAt: now,
    serverInfo: {
      licenseId: "license-1",
      isOnline: true,
      playerCount: 12,
      maxSlots: 64,
      version: "0.4.80",
      lastActiveAt: now,
      updatedAt: now,
      securityCoverage: null,
    },
  };

  beforeEach(() => {
    dbMock.user.findUnique.mockResolvedValue({
      ...user(),
      twoFactorEnabled: true,
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    });
    dbMock.license.findMany.mockResolvedValue([dbLicense]);
    dbMock.session.findMany.mockResolvedValue([{ createdAt: now, ipAddress: "198.51.100.20" }]);
    dbMock.session.count.mockResolvedValue(2);
    dbMock.redemptionKey.count.mockResolvedValue(1);
    dbMock.ban.groupBy.mockResolvedValue([{ licenseId: "license-1", _count: { _all: 4 } }]);
    dbMock.player.groupBy.mockResolvedValue([{ licenseId: "license-1", _count: { _all: 321 } }]);
    serverCountryMock.mockResolvedValue("DE");
  });

  it("answers 404 for an unknown account without touching Discord", async () => {
    dbMock.user.findUnique.mockResolvedValue(null);
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/admin/customers/missing`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(lookupDiscordProfileMock).not.toHaveBeenCalled();
    expect(dbMock.auditEvent.create).not.toHaveBeenCalled();
  });

  it("returns the whole profile from real records", async () => {
    dbMock.auditEvent.findMany.mockResolvedValue([
      {
        id: "audit-2",
        createdAt: new Date("2026-10-19T10:00:00.000Z"),
        actorName: "admin",
        action: "POST /api/admin/licenses/license-1/reset-ip",
        licenseId: "license-1",
        statusCode: 200,
        metadata: {},
      },
      {
        id: "audit-1",
        createdAt: new Date("2026-10-18T10:00:00.000Z"),
        actorName: "admin",
        action: "POST /api/admin/users/user-1/toggle-ban",
        licenseId: null,
        statusCode: 500,
        metadata: {},
      },
    ]);
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/admin/customers/user-1`);

    expect(response.status).toBe(200);
    const body = (await response.json()) as AdminCustomerDetail;
    expect(body.user).toEqual({
      id: "user-1",
      username: "alpha",
      email: "alpha@example.test",
      image: null,
      isAdmin: false,
      isBanned: false,
      twoFactorEnabled: true,
      createdAt: "2026-01-02T03:04:05.000Z",
    });
    expect(body.discord).toMatchObject({
      id: "1263091979307454496",
      status: "ok",
      displayName: "Alpha",
      roles: [{ id: "r1", name: "Customer", color: "#2ecc71" }],
    });
    expect(body.discord?.createdAt).toBe(new Date(Number(BigInt("1263091979307454496") >> 22n) + 1_420_070_400_000).toISOString());
    expect(body.sessions).toEqual({
      open: 2,
      lastLoginAt: now.toISOString(),
      lastLoginIp: "198.51.100.20",
      lastLoginCountry: "DE",
    });
    expect(body.redeemedKeys).toBe(1);
    expect(body.servers).toHaveLength(1);
    expect(body.servers[0]).toMatchObject({
      id: "license-1",
      licenseKey: "KEY-ONE",
      serverName: "Alpha Roleplay",
      playerCount: 321,
      banCount: 4,
      serverInfo: { isOnline: true, playerCount: 12, maxSlots: 64 },
    });
    expect(body.activity).toEqual([
      { id: "audit-2", at: "2026-10-19T10:00:00.000Z", actor: "admin", text: "Server IP reset (Alpha Roleplay)", status: 200 },
      { id: "audit-1", at: "2026-10-18T10:00:00.000Z", actor: "admin", text: "Account suspension toggled (failed)", status: 500 },
    ]);
    expect(serverCountryMock).toHaveBeenCalledWith("198.51.100.20");
  });

  it("only reads panel activity of this customer's servers and account", async () => {
    const baseUrl = await startServer();

    await fetch(`${baseUrl}/admin/customers/user-1`);

    expect(dbMock.auditEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          source: "PANEL",
          OR: [
            { licenseId: { in: ["license-1"] } },
            { action: { contains: "/admin/users/user-1" } },
            { action: { contains: "/admin/customers/user-1" } },
          ],
        },
        take: 30,
      }),
    );
  });

  it("leaves a trace that staff opened the profile", async () => {
    const baseUrl = await startServer();

    await fetch(`${baseUrl}/admin/customers/user-1`, { headers: { "user-agent": "vitest" } });

    expect(dbMock.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(dbMock.auditEvent.create.mock.calls[0]![0].data).toMatchObject({
      source: "PANEL",
      action: "VIEW /api/admin/customers/user-1",
      actorId: "admin-1",
      actorName: "admin",
      targetType: "customer",
      targetId: "user-1",
      statusCode: 200,
      userAgent: "vitest",
    });
  });

  it("does not count a refresh of an open profile as another look", async () => {
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/admin/customers/user-1?refresh=1`);

    expect(response.status).toBe(200);
    expect(dbMock.auditEvent.create).not.toHaveBeenCalled();
  });

  it("still answers when the trace cannot be written", async () => {
    dbMock.auditEvent.create.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/admin/customers/user-1`);

    expect(response.status).toBe(200);
  });

  it("does not call Discord for an account without a linked Discord login", async () => {
    dbMock.user.findUnique.mockResolvedValue({
      ...user({ accounts: [] }),
      twoFactorEnabled: false,
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
    });
    const baseUrl = await startServer();

    const body = (await (await fetch(`${baseUrl}/admin/customers/user-1`)).json()) as AdminCustomerDetail;

    expect(body.discord).toBeNull();
    expect(lookupDiscordProfileMock).not.toHaveBeenCalled();
  });

  it("handles a customer without servers or logins", async () => {
    dbMock.license.findMany.mockResolvedValue([]);
    dbMock.session.findMany.mockResolvedValue([]);
    const baseUrl = await startServer();

    const body = (await (await fetch(`${baseUrl}/admin/customers/user-1`)).json()) as AdminCustomerDetail;

    expect(body.servers).toEqual([]);
    expect(body.sessions).toMatchObject({ lastLoginAt: null, lastLoginIp: null });
    expect(dbMock.ban.groupBy).not.toHaveBeenCalled();
    expect(dbMock.player.groupBy).not.toHaveBeenCalled();
  });

  it("never returns session tokens, password hashes or OAuth tokens", async () => {
    const baseUrl = await startServer();

    const text = await (await fetch(`${baseUrl}/admin/customers/user-1`)).text();

    expect(text).not.toMatch(/accessToken|refreshToken|idToken|password|"token"/i);
    const userArgs = dbMock.user.findUnique.mock.calls[0]![0];
    expect(userArgs.include.accounts.select).toEqual({ accountId: true });
    expect(dbMock.session.findMany.mock.calls[0]![0].select).toEqual({ createdAt: true, ipAddress: true });
  });
});
