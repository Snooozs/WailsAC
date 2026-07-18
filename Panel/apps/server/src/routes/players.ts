import { Router } from "express";
import { db } from "@wails/database";
import { getLicenseForPermission } from "../lib/license-access.js";
import { serializePlayer } from "../serialize.js";

export const playersRouter = Router();

playersRouter.get("/licenses/:id/players", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const search = typeof req.query.search === "string" ? req.query.search : undefined;
  const players = await db.player.findMany({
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
    include: { identifiers: true },
    orderBy: { lastJoin: "desc" },
  });
  res.json(players.map(serializePlayer));
});

playersRouter.get("/players/:id", async (req, res) => {
  const player = await db.player.findUnique({
    where: { id: req.params.id },
    include: { identifiers: true, license: true },
  });
  if (!player) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForPermission(player.licenseId, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(serializePlayer(player));
});
