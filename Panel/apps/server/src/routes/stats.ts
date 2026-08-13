import { Router } from "express";
import { db } from "@wails/database";
import type { GlobalStats } from "@wails/types";
import { getAccessibleLicenseWhere } from "../lib/license-access.js";

export const statsRouter = Router({ caseSensitive: true });

statsRouter.get("/stats/global", async (req, res) => {
  // This normal dashboard endpoint stays scoped even for staff accounts. Dedicated /admin
  // endpoints provide global staff views where they are actually needed.
  const licenseWhere = await getAccessibleLicenseWhere(req.user!);

  const [onlineServers, playerAgg, totalServers, bansToday] = await Promise.all([
    db.serverInfo.count({ where: { isOnline: true, license: licenseWhere } }),
    db.serverInfo.aggregate({ _sum: { playerCount: true }, where: { isOnline: true, license: licenseWhere } }),
    db.license.count({
      where: {
        AND: [licenseWhere, { isBanned: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }],
      },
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
