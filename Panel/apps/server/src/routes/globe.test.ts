import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GLOBE_RECENT_JOIN_WINDOW_MS,
  GLOBE_STATS_HOURS,
  globeGeoKey,
  globeJoinsKey,
  globeVpnKey,
} from "@wails/types";

const {
  getLicenseForPermissionMock,
  updateLicenseMock,
  publishSnapshotMock,
  dbMock,
  redisMock,
} = vi.hoisted(() => ({
  getLicenseForPermissionMock: vi.fn(),
  updateLicenseMock: vi.fn(),
  publishSnapshotMock: vi.fn(),
  dbMock: {
    playerSession: { findMany: vi.fn() },
    ban: { findMany: vi.fn() },
    auditEvent: { findMany: vi.fn() },
  },
  redisMock: {
    get: vi.fn(),
    zrangebyscore: vi.fn(),
    hmget: vi.fn(),
    hkeys: vi.fn(),
    hdel: vi.fn(),
  },
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return redisMock;
  }),
}));
vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/license-access.js", () => ({ getLicenseForPermission: getLicenseForPermissionMock }));
vi.mock("../lib/license-policy.js", () => ({ updateLicenseWithPolicyRevision: updateLicenseMock }));
vi.mock("./licenses.js", () => ({ publishCommittedPolicySnapshot: publishSnapshotMock }));

import { buildGlobeSnapshot, globeRouter, loadGlobeStats } from "./globe.js";

let httpServer: Server | null = null;
let user: { id: string; username: string; email: string; isAdmin: boolean };

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use(globeRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (httpServer) {
    await new Promise<void>((resolve, reject) => {
      httpServer!.close((error) => (error ? reject(error) : resolve()));
    });
    httpServer = null;
  }
});

const BOOT = "b".repeat(64);
const NOW = Date.UTC(2026, 9, 22, 12, 30, 0);
const geo = (country: string, la: number, lo: number, t = NOW - 5_000) => JSON.stringify({ c: country, la, lo, t });
const joinMember = (license: string, name: string) => JSON.stringify({ l: license, n: name, e: 1, b: BOOT });
const live = (id: number, license: string, name: string) => ({
  id, license, name, connectionEpoch: 1, resourceBootId: BOOT,
  ping: 10, health: 100, armor: 0, heading: 0, position: { x: 0, y: 0, z: 0 }, status: "ON_FOOT",
});

beforeEach(() => {
  vi.clearAllMocks();
  user = { id: "owner-1", username: "owner", email: "o@example.test", isAdmin: false };
  getLicenseForPermissionMock.mockResolvedValue({ id: "lic-1", ownerId: "owner-1", settings: {}, members: [] });
  redisMock.get.mockResolvedValue(null);
  redisMock.zrangebyscore.mockResolvedValue([]);
  redisMock.hmget.mockResolvedValue([]);
  redisMock.hkeys.mockResolvedValue([]);
  redisMock.hdel.mockResolvedValue(0);
  dbMock.playerSession.findMany.mockResolvedValue([]);
  dbMock.ban.findMany.mockResolvedValue([]);
  dbMock.auditEvent.findMany.mockResolvedValue([]);
  updateLicenseMock.mockImplementation(async (_id: string, data: { settings: unknown }) => ({
    id: "lic-1", policyRevision: 2, ...data,
  }));
  publishSnapshotMock.mockResolvedValue(true);
});

describe("buildGlobeSnapshot", () => {
  it("merges the live roster, the recent joins, the location and the VPN flag", async () => {
    redisMock.get.mockResolvedValue(JSON.stringify([live(5, "license:a", "Anna"), live(6, "license:b", "Ben")]));
    redisMock.zrangebyscore.mockResolvedValue([
      joinMember("license:a", "Anna"), String(NOW - 60_000),
      joinMember("license:c", "Cleo"), String(NOW - 120_000),
    ]);
    redisMock.hmget.mockImplementation(async (key: string, ...fields: string[]) => {
      const table: Record<string, Record<string, string>> = {
        [globeGeoKey("lic-1")]: {
          "license:a": geo("DE", 50.1, 8.6),
          "license:b": geo("US", 40.7, -74),
          "license:c": geo("FR", 48.8, 2.3),
        },
        [globeVpnKey("lic-1")]: { "license:a": "1", "license:c": "0" },
      };
      return fields.map((field) => table[key]?.[field] ?? null);
    });

    const snapshot = await buildGlobeSnapshot("lic-1", ["DE"], NOW);

    expect(snapshot.now).toBe(NOW);
    expect(snapshot.allowedCountries).toEqual(["DE"]);
    // Newest first. Ben has no join record, so his time is when his location was stored (5 s ago).
    expect(snapshot.players.map((player) => player.license)).toEqual(["license:b", "license:a", "license:c"]);
    const [ben, anna, cleo] = snapshot.players;
    expect(anna).toMatchObject({
      name: "Anna", country: "DE", lat: 50.1, lon: 8.6, vpn: true, online: true, recent: true,
      joinedAt: NOW - 60_000, serverId: 5, connectionEpoch: 1, resourceBootId: BOOT,
    });
    // Left the server but still inside the 15 minutes: listed, no live identity to act on.
    expect(cleo).toMatchObject({ name: "Cleo", online: false, recent: true, vpn: false });
    expect(cleo).not.toHaveProperty("serverId");
    // Online without a join the Panel recorded: a dot, but never a recent join, and an unknown VPN flag.
    expect(ben).toMatchObject({ name: "Ben", online: true, recent: false, vpn: null });
  });

  it("asks only for joins inside the window, counted from the server's clock", async () => {
    await buildGlobeSnapshot("lic-1", [], NOW);
    expect(redisMock.zrangebyscore).toHaveBeenCalledWith(
      globeJoinsKey("lic-1"),
      NOW - GLOBE_RECENT_JOIN_WINDOW_MS,
      "+inf",
      "WITHSCORES",
    );
  });

  it("leaves out anyone whose location is missing or malformed instead of guessing one", async () => {
    redisMock.get.mockResolvedValue(JSON.stringify([
      live(1, "license:a", "A"), live(2, "license:b", "B"), live(3, "license:c", "C"), live(4, "license:d", "D"),
    ]));
    redisMock.hmget.mockImplementation(async (key: string, ...fields: string[]) => {
      const table: Record<string, string> = key === globeGeoKey("lic-1")
        ? {
            "license:a": geo("DEU", 1, 1),
            "license:b": geo("DE", 95, 1),
            "license:c": "not json",
            "license:d": geo("DE", 50, 8),
          }
        : {};
      return fields.map((field) => table[field] ?? null);
    });

    const snapshot = await buildGlobeSnapshot("lic-1", [], NOW);

    expect(snapshot.players.map((player) => player.license)).toEqual(["license:d"]);
  });

  it("ignores a live roster that is not a list and a malformed join entry", async () => {
    redisMock.get.mockResolvedValue(JSON.stringify({ players: [] }));
    redisMock.zrangebyscore.mockResolvedValue(["garbage", String(NOW), JSON.stringify({ l: "", n: "x" }), String(NOW)]);

    const snapshot = await buildGlobeSnapshot("lic-1", [], NOW);

    expect(snapshot.players).toEqual([]);
    expect(redisMock.hmget).not.toHaveBeenCalled();
  });

  it("forgets locations of players who are neither online nor recent, at most once a minute", async () => {
    redisMock.hkeys.mockResolvedValue(["license:gone", "license:a"]);
    redisMock.get.mockResolvedValue(JSON.stringify([live(1, "license:a", "A")]));
    redisMock.hmget.mockResolvedValue([geo("DE", 50, 8), null]);

    await buildGlobeSnapshot("lic-prune", [], NOW);
    await new Promise((resolve) => setImmediate(resolve));
    await buildGlobeSnapshot("lic-prune", [], NOW);
    await new Promise((resolve) => setImmediate(resolve));

    expect(redisMock.hdel).toHaveBeenCalledWith(globeGeoKey("lic-prune"), "license:gone");
    expect(redisMock.hdel).toHaveBeenCalledWith(globeVpnKey("lic-prune"), "license:gone");
    expect(redisMock.hkeys).toHaveBeenCalledTimes(1);
  });
});

describe("GET /licenses/:id/globe", () => {
  it("needs the live-roster permission and answers 404 without it", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const base = await startServer();

    const response = await fetch(`${base}/licenses/lic-1/globe`);

    expect(response.status).toBe(404);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith("lic-1", expect.anything(), "PLAYERS_LOOKUP");
    expect(redisMock.get).not.toHaveBeenCalled();
  });

  it("returns the snapshot with the stored allowed countries, uncached", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "lic-1", ownerId: "owner-1", members: [], settings: { AllowedCountries: ["us", "DE"] },
    });
    const base = await startServer();

    const response = await fetch(`${base}/licenses/lic-1/globe`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = (await response.json()) as { players: unknown[]; allowedCountries: string[] };
    expect(body.players).toEqual([]);
    expect(body.allowedCountries).toEqual(["DE", "US"]);
  });
});

describe("loadGlobeStats", () => {
  const HOUR = 3_600_000;
  const currentHour = Math.floor(NOW / HOUR) * HOUR;

  it("buckets joins, bans and panel kicks per hour with the running hour last", async () => {
    dbMock.playerSession.findMany.mockResolvedValue([
      { joinedAt: new Date(NOW - 10 * 60_000) },
      { joinedAt: new Date(NOW - 20 * 60_000) },
      { joinedAt: new Date(currentHour - 23 * HOUR) },
      { joinedAt: new Date(currentHour - 24 * HOUR - 1) },
    ]);
    dbMock.ban.findMany.mockResolvedValue([{ bannedAt: new Date(currentHour - HOUR + 5) }]);
    dbMock.auditEvent.findMany.mockResolvedValue([
      { createdAt: new Date(NOW - 1_000), action: "POST /api/licenses/lic-1/live-players/12/kick" },
      { createdAt: new Date(NOW - 2_000), action: "POST /api/licenses/lic-1/live-players/12/ban" },
      { createdAt: new Date(NOW - 3_000), action: "POST /api/licenses/lic-1/live-players/x/kick" },
    ]);

    const stats = await loadGlobeStats("lic-1", NOW);

    expect(stats.hours).toHaveLength(GLOBE_STATS_HOURS);
    expect(stats.hours[GLOBE_STATS_HOURS - 1]!.start).toBe(currentHour);
    expect(stats.hours[0]!.start).toBe(currentHour - 23 * HOUR);
    expect(stats.hours[GLOBE_STATS_HOURS - 1]).toMatchObject({ players: 2, bans: 0, kicks: 1 });
    expect(stats.hours[GLOBE_STATS_HOURS - 2]).toMatchObject({ bans: 1 });
    expect(stats.hours[0]).toMatchObject({ players: 1 });
    expect(stats.totals).toEqual({ players: 3, bans: 1, kicks: 1 });
  });

  it("reads only this license's rows from the first hour on", async () => {
    await loadGlobeStats("lic-1", NOW);
    const since = new Date(currentHour - 23 * HOUR);
    expect(dbMock.playerSession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { licenseId: "lic-1", joinedAt: { gte: since } },
    }));
    expect(dbMock.ban.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { licenseId: "lic-1", bannedAt: { gte: since } },
    }));
    expect(dbMock.auditEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        licenseId: "lic-1",
        source: "PANEL",
        statusCode: 200,
        action: { startsWith: "POST /api/licenses/lic-1/live-players/", endsWith: "/kick" },
      }),
    }));
  });
});

describe("GET /licenses/:id/globe/stats", () => {
  it("answers 404 without the permission", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const base = await startServer();
    expect((await fetch(`${base}/licenses/lic-1/globe/stats`)).status).toBe(404);
  });

  it("serves a recent answer from memory instead of querying again", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "lic-cache", ownerId: "owner-1", members: [] });
    const base = await startServer();

    const first = await fetch(`${base}/licenses/lic-cache/globe/stats`);
    const second = await fetch(`${base}/licenses/lic-cache/globe/stats`);

    expect(first.status).toBe(200);
    expect(await second.json()).toEqual(await first.json());
    expect(dbMock.playerSession.findMany).toHaveBeenCalledTimes(1);
  });
});

describe("PUT /licenses/:id/globe/allowed-countries", () => {
  const put = (base: string, body: unknown) => fetch(`${base}/licenses/lic-1/globe/allowed-countries`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  it("stores the normalised list through the policy path and publishes the snapshot", async () => {
    getLicenseForPermissionMock.mockResolvedValue({
      id: "lic-1", ownerId: "owner-1", members: [], settings: { AntiVPN: false, EnableBans: false },
    });
    const base = await startServer();

    const response = await put(base, { countries: ["US", "DE", "DE"] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ allowedCountries: ["DE", "US"] });
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith("lic-1", expect.anything(), "CONFIGURATION");
    const [id, data, policyChanged] = updateLicenseMock.mock.calls[0]!;
    expect(id).toBe("lic-1");
    expect(policyChanged).toBe(true);
    expect(data.settings).toMatchObject({ AllowedCountries: ["DE", "US"], AntiVPN: false, EnableBans: false });
    expect(publishSnapshotMock).toHaveBeenCalledTimes(1);
  });

  it("clears the restriction with an empty list", async () => {
    const base = await startServer();
    const response = await put(base, { countries: [] });
    expect(response.status).toBe(200);
    expect(updateLicenseMock.mock.calls[0]![1].settings.AllowedCountries).toEqual([]);
  });

  it("is owner or platform admin only: a delegated configuration member cannot lock players out", async () => {
    user = { id: "member-1", username: "m", email: "m@example.test", isAdmin: false };
    const base = await startServer();

    const response = await put(base, { countries: ["DE"] });

    expect(response.status).toBe(403);
    expect(updateLicenseMock).not.toHaveBeenCalled();
    expect(publishSnapshotMock).not.toHaveBeenCalled();
  });

  it("lets a platform admin with access save it", async () => {
    user = { id: "admin-1", username: "a", email: "a@example.test", isAdmin: true };
    const base = await startServer();
    expect((await put(base, { countries: ["DE"] })).status).toBe(200);
  });

  it("answers 404 without configuration access", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const base = await startServer();
    expect((await put(base, { countries: ["DE"] })).status).toBe(404);
  });

  it("rejects anything the resource would reject, before it is stored", async () => {
    const base = await startServer();
    for (const body of [
      { countries: ["de"] },
      { countries: ["DEU"] },
      { countries: [1] },
      { countries: "DE" },
      { countries: ["DE"], extra: true },
      {},
      { countries: Array.from({ length: 257 }, (_, index) => `${String.fromCharCode(65 + (index % 26))}${String.fromCharCode(65 + Math.floor(index / 26) % 26)}`) },
    ]) {
      expect((await put(base, body)).status).toBe(400);
    }
    expect(updateLicenseMock).not.toHaveBeenCalled();
  });

  it("reports a deferred delivery instead of failing the save", async () => {
    publishSnapshotMock.mockResolvedValue(false);
    const base = await startServer();
    const response = await put(base, { countries: ["DE"] });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-wails-policy-delivery")).toBe("deferred");
  });
});
