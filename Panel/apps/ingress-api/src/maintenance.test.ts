import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, closeOpenPlayerSessionsMock } = vi.hoisted(() => ({
  dbMock: {
    serverInfo: { findMany: vi.fn(), updateMany: vi.fn() },
    ban: { groupBy: vi.fn(), count: vi.fn() },
    license: { count: vi.fn() },
    serverMetrics: { upsert: vi.fn(), deleteMany: vi.fn() },
    globalStats: { upsert: vi.fn(), deleteMany: vi.fn() },
    devLogBatch: { deleteMany: vi.fn() },
  },
  closeOpenPlayerSessionsMock: vi.fn(),
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return { set: vi.fn() };
  }),
}));
vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("./handlers.js", () => ({
  closeOpenPlayerSessions: closeOpenPlayerSessionsMock,
}));

import { runMaintenanceCycle } from "./maintenance.js";

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.serverInfo.findMany.mockResolvedValue([]);
  dbMock.serverInfo.updateMany.mockResolvedValue({ count: 0 });
  dbMock.ban.groupBy.mockResolvedValue([]);
  dbMock.ban.count.mockResolvedValue(0);
  dbMock.license.count.mockResolvedValue(0);
  dbMock.serverMetrics.upsert.mockResolvedValue({});
  dbMock.serverMetrics.deleteMany.mockResolvedValue({ count: 0 });
  dbMock.globalStats.upsert.mockResolvedValue({});
  dbMock.globalStats.deleteMany.mockResolvedValue({ count: 0 });
  dbMock.devLogBatch.deleteMany.mockResolvedValue({ count: 0 });
  closeOpenPlayerSessionsMock.mockResolvedValue(undefined);
});

describe("runMaintenanceCycle", () => {
  it("marks heartbeat-stale servers offline and closes their open sessions", async () => {
    const now = new Date("2026-07-26T22:30:00.000Z");
    const lastActiveAt = new Date("2026-07-26T22:28:00.000Z");
    dbMock.serverInfo.findMany.mockResolvedValueOnce([
      { licenseId: "lic-stale", lastActiveAt },
    ]);

    await runMaintenanceCycle(now, false);

    expect(closeOpenPlayerSessionsMock).toHaveBeenCalledWith(
      "lic-stale",
      "HEARTBEAT_TIMEOUT",
      lastActiveAt,
    );
    expect(dbMock.serverInfo.updateMany).toHaveBeenCalledWith({
      where: {
        licenseId: { in: ["lic-stale"] },
        isOnline: true,
        lastActiveAt: { lt: new Date("2026-07-26T22:29:15.000Z") },
      },
      data: { isOnline: false, playerCount: 0 },
    });
    expect(dbMock.serverMetrics.upsert).not.toHaveBeenCalled();
  });

  it("stores one hourly per-server/global snapshot and prunes old metric rows", async () => {
    const now = new Date("2026-07-26T22:35:00.000Z");
    dbMock.serverInfo.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { licenseId: "lic-online", isOnline: true, playerCount: 12 },
        { licenseId: "lic-offline", isOnline: false, playerCount: 9 },
      ]);
    dbMock.ban.groupBy.mockResolvedValue([
      { licenseId: "lic-online", _count: { licenseId: 3 } },
    ]);
    dbMock.license.count.mockResolvedValue(2);
    dbMock.ban.count.mockResolvedValue(4);

    await runMaintenanceCycle(now, true);

    const timestamp = new Date("2026-07-26T22:00:00.000Z");
    expect(dbMock.serverMetrics.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { licenseId_timestamp: { licenseId: "lic-online", timestamp } },
      create: expect.objectContaining({ playerCount: 12, banCount: 3 }),
    }));
    expect(dbMock.serverMetrics.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { licenseId_timestamp: { licenseId: "lic-offline", timestamp } },
      create: expect.objectContaining({ playerCount: 0, banCount: 0 }),
    }));
    expect(dbMock.globalStats.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { timestamp },
      create: expect.objectContaining({
        onlineServers: 1,
        onlinePlayers: 12,
        totalServers: 2,
        totalBansToday: 4,
      }),
    }));
    expect(dbMock.serverMetrics.deleteMany).toHaveBeenCalledTimes(1);
    expect(dbMock.globalStats.deleteMany).toHaveBeenCalledTimes(1);
    expect(dbMock.devLogBatch.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date("2026-07-12T22:35:00.000Z") } },
    });
  });

  it("does not prune dev logs on a presence-only cycle", async () => {
    await runMaintenanceCycle(new Date("2026-07-26T22:35:00.000Z"), false);
    expect(dbMock.devLogBatch.deleteMany).not.toHaveBeenCalled();
  });
});
