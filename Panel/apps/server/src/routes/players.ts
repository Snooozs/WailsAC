import { Router } from "express";
import { db } from "@wails/database";
import { getLicenseForPermission } from "../lib/license-access.js";
import { serializePlayer } from "../serialize.js";

export const playersRouter = Router({ caseSensitive: true });

export const PLAYER_LIST_DEFAULT_LIMIT = 500;
export const PLAYER_LIST_MAX_LIMIT = 2000;

export function playerListLimit(requested: unknown): number {
  const parsed = typeof requested === "string" && /^\d{1,6}$/.test(requested) ? Number(requested) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1) return PLAYER_LIST_DEFAULT_LIMIT;
  return Math.min(parsed, PLAYER_LIST_MAX_LIMIT);
}

playersRouter.get("/licenses/:id/players", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const search = typeof req.query.search === "string" ? req.query.search : undefined;
  const now = new Date();
  const players = await db.player.findMany({
    take: playerListLimit(req.query.limit),
    where: {
      licenseId: license.id,
      ...(search
        ? {
            OR: [
              { playerName: { contains: search, mode: "insensitive" } },
              { identifiers: { some: { value: { contains: search, mode: "insensitive" } } } },
            ],
          }
        : {}),
    },
    include: {
      identifiers: true,
      bans: {
        where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { id: true },
        take: 1,
      },
    },
    orderBy: { lastJoin: "desc" },
  });
  res.json(players.map(serializePlayer));
});

playersRouter.get("/players/:id", async (req, res) => {
  const now = new Date();
  const player = await db.player.findUnique({
    where: { id: req.params.id },
    include: {
      identifiers: true,
      license: true,
      bans: {
        where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!player) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForPermission(player.licenseId, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(serializePlayer(player));
});
