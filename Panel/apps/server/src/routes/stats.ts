import { Router } from "express";
import { db } from "@wails/database";
import type { NetworkStats } from "@wails/types";

export const statsRouter = Router({ caseSensitive: true });

async function loadNetworkStats(): Promise<NetworkStats> {
  const [onlineServers, playerAgg, totalBans, bansToday] = await Promise.all([
    db.serverInfo.count({ where: { isOnline: true } }),
    db.serverInfo.aggregate({ _sum: { playerCount: true }, where: { isOnline: true } }),
    // Ban rows are soft-revoked, so this stays the number of every ban ever issued.
    db.ban.count(),
    db.ban.count({ where: { bannedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  ]);

  return {
    onlineServers,
    onlinePlayers: playerAgg._sum.playerCount ?? 0,
    totalBans,
    totalBansToday: bansToday,
  };
}

// Every signed-in dashboard polls this every 30 s and the answer is the same for everyone, so
// one set of counts per window serves all of them. Concurrent misses share one query.
export const NETWORK_STATS_TTL_MS = 15_000;
let cachedStats: { value: NetworkStats; expiresAt: number } | null = null;
let pendingStats: Promise<NetworkStats> | null = null;

export function resetNetworkStatsCache() {
  cachedStats = null;
  pendingStats = null;
}

async function getNetworkStats(): Promise<NetworkStats> {
  if (cachedStats && cachedStats.expiresAt > Date.now()) return cachedStats.value;
  pendingStats ??= loadNetworkStats()
    .then((value) => {
      cachedStats = { value, expiresAt: Date.now() + NETWORK_STATS_TTL_MS };
      return value;
    })
    .finally(() => {
      pendingStats = null;
    });
  return pendingStats;
}

// Network-wide on purpose (owner decision 2026-10-03): every signed-in user sees the same totals
// across all Wails servers. Only counts leave this route, never a license, server or player.
statsRouter.get("/stats/global", async (_req, res) => {
  res.json(await getNetworkStats());
});
