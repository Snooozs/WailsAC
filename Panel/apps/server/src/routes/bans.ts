import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { getLicenseForPermission, isLicenseAdminTier } from "../lib/license-access.js";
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
  // MANAGE_BANS alone only grants category-level visibility; the free-text reason (detection
  // internals, or another operator's private staff notes) additionally needs MANAGE_ADMINS/owner.
  const canSeeReason = isLicenseAdminTier(license, req.user!.id);
  res.json(bans.map((ban) => serializeBan(ban, canSeeReason)));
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

  // WS fan-out always carries the full reason - one publish reaches every connected member
  // regardless of role, so per-recipient redaction happens in the hub itself (see
  // realtime/hub.ts), not here. The HTTP response to *this* caller still respects their own tier.
  publishLicenseEvent(license.id, "ban:created", { ban: serializeBan(ban, true) });
  res.status(201).json(serializeBan(ban, isLicenseAdminTier(license, req.user!.id)));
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
