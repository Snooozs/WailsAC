import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NetworkStats } from "@wails/types";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    serverInfo: { count: vi.fn(), aggregate: vi.fn() },
    ban: { count: vi.fn() },
  },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import { NETWORK_STATS_TTL_MS, resetNetworkStatsCache, statsRouter } from "./stats.js";

let httpServer: Server | null = null;
let baseUrl = "";

beforeEach(async () => {
  vi.clearAllMocks();
  resetNetworkStatsCache();
  dbMock.serverInfo.count.mockResolvedValue(2);
  dbMock.serverInfo.aggregate.mockResolvedValue({ _sum: { playerCount: 17 } });
  dbMock.ban.count.mockResolvedValue(5);

  const app = express();
  app.use(statsRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  vi.useRealTimers();
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => httpServer!.close((error) => (error ? reject(error) : resolve())));
  httpServer = null;
});

async function getStats(): Promise<NetworkStats> {
  const response = await fetch(`${baseUrl}/stats/global`);
  expect(response.status).toBe(200);
  return (await response.json()) as NetworkStats;
}

describe("network stats", () => {
  it("serves every dashboard from one set of counts per window", async () => {
    const first = await Promise.all([getStats(), getStats(), getStats()]);
    await getStats();

    expect(first[0]).toEqual({ onlineServers: 2, onlinePlayers: 17, totalBans: 5, totalBansToday: 5 });
    expect(dbMock.serverInfo.count).toHaveBeenCalledTimes(1);
    expect(dbMock.ban.count).toHaveBeenCalledTimes(2);
  });

  it("recounts once the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await getStats();
    dbMock.serverInfo.count.mockResolvedValue(3);
    vi.setSystemTime(Date.now() + NETWORK_STATS_TTL_MS + 1);

    expect((await getStats()).onlineServers).toBe(3);
    expect(dbMock.serverInfo.count).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed count", async () => {
    dbMock.serverInfo.count.mockRejectedValueOnce(new Error("db_down"));
    const failed = await fetch(`${baseUrl}/stats/global`);
    expect(failed.status).toBe(500);

    expect((await getStats()).onlineServers).toBe(2);
  });
});
