import { Router } from "express";
import { db } from "@wails/database";
import type { NetworkStats } from "@wails/types";

export const statsRouter = Router({ caseSensitive: true });

// Network-wide on purpose (owner decision 2026-10-03): every signed-in user sees the same totals
// across all Wails servers. Only counts leave this route, never a license, server or player.
statsRouter.get("/stats/global", async (_req, res) => {
  const [onlineServers, playerAgg, totalBans, bansToday] = await Promise.all([
    db.serverInfo.count({ where: { isOnline: true } }),
    db.serverInfo.aggregate({ _sum: { playerCount: true }, where: { isOnline: true } }),
    // Ban rows are soft-revoked, so this stays the number of every ban ever issued.
    db.ban.count(),
    db.ban.count({ where: { bannedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  ]);

  const stats: NetworkStats = {
    onlineServers,
    onlinePlayers: playerAgg._sum.playerCount ?? 0,
    totalBans,
    totalBansToday: bansToday,
  };
  res.json(stats);
});
