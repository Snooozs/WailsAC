import { Router } from "express";
import { db } from "@wails/database";
import type { GlobalStats } from "@wails/types";

export const statsRouter = Router();

statsRouter.get("/stats/global", async (req, res) => {
  // Shared by the regular dashboard (wants only the caller's own servers) and the admin
  // overview (wants genuinely site-wide numbers) — scope by ownership unless the caller is
  // admin, rather than always summing across every license in the DB regardless of owner.
  const ownerId = req.user!.isAdmin ? undefined : req.user!.id;
  const licenseWhere = ownerId ? { ownerId } : undefined;

  const [onlineServers, playerAgg, totalServers, bansToday] = await Promise.all([
    db.serverInfo.count({ where: { isOnline: true, license: licenseWhere } }),
    db.serverInfo.aggregate({ _sum: { playerCount: true }, where: { license: licenseWhere } }),
    db.license.count({
      where: { isBanned: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }], ownerId },
    }),
    db.ban.count({ where: { bannedAt: { gte: new Date(Date.now() - 86_400_000) }, license: licenseWhere } }),
  ]);

  const stats: GlobalStats = {
    onlineServers,
    onlinePlayers: playerAgg._sum.playerCount ?? 0,
    totalServers,
    totalBansToday: bansToday,
  };
  res.json(stats);
});
