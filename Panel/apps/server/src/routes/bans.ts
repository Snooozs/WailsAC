import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { getLicenseForPermission } from "../lib/license-access.js";
import { serializeBan } from "../serialize.js";
import { publishLicenseEvent } from "../realtime/hub.js";

export const bansRouter = Router();

// MANAGE_BANS gates viewing too, not just creating/deleting - matches the old project's
// getBans.ts, which required the same permission (a member without it sees nothing here).
bansRouter.get("/licenses/:id/bans", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });
  const bans = await db.ban.findMany({
    where: { licenseId: license.id },
    include: { player: { include: { identifiers: true } } },
    orderBy: { bannedAt: "desc" },
  });
  res.json(bans.map(serializeBan));
});

const createBanSchema = z.object({
  playerId: z.string().min(1),
  reason: z.string().min(1).max(500),
});

bansRouter.post("/licenses/:id/bans", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = createBanSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });

  const player = await db.player.findFirst({ where: { id: parsed.data.playerId, licenseId: license.id } });
  if (!player) return res.status(404).json({ error: "player_not_found" });

  const ban = await db.$transaction(async (tx) => {
    await tx.player.update({ where: { id: player.id }, data: { isBanned: true } });
    return tx.ban.create({
      data: {
        licenseId: license.id,
        playerId: player.id,
        reason: parsed.data.reason,
        detectionType: "Manuell",
        appealDiscordUrl: license.appealDiscordUrl,
        bannedBy: req.user!.username,
      },
      include: { player: { include: { identifiers: true } } },
    });
  });

  const serialized = serializeBan(ban);
  publishLicenseEvent(license.id, "ban:created", { ban: serialized });
  res.status(201).json(serialized);
});

bansRouter.delete("/bans/:id", async (req, res) => {
  const ban = await db.ban.findUnique({ where: { id: req.params.id }, include: { license: true } });
  if (!ban) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForPermission(ban.licenseId, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  await db.$transaction(async (tx) => {
    await tx.ban.delete({ where: { id: ban.id } });
    await tx.player.update({ where: { id: ban.playerId }, data: { isBanned: false } });
  });

  publishLicenseEvent(ban.licenseId, "ban:deleted", { banId: ban.id });
  res.status(204).end();
});
