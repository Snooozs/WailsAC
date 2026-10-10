import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { getLicenseForPermission, isLicenseAdminTier } from "../lib/license-access.js";
import { serializeBan } from "../serialize.js";
import { publishDownstreamEventRequired, publishLicenseEvent } from "../realtime/hub.js";
import { listLivePlayerTargets, type LivePlayerTarget } from "../lib/live-player-target.js";
import { getInternalEvidenceToken } from "@wails/crypto";
import { EVIDENCE_CAPTURE_ID_REGEX } from "@wails/types";

export const bansRouter = Router({ caseSensitive: true });

// MANAGE_BANS gates viewing too, not just creating/deleting - matches the old project's
// getBans.ts, which required the same permission (a member without it sees nothing here).
bansRouter.get("/licenses/:id/bans", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });
  const now = new Date();
  const bans = await db.ban.findMany({
    // Revocation is deliberately a soft delete so the historical ban remains in the DB,
    // but the active Bans view must never show a player as banned after an unban.
    where: {
      licenseId: license.id,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    include: { player: true, identifiers: true },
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

/** A ban row stops a player only at their next connect. Someone already on the server keeps
 * playing until the FXServer drops them, so every live connection that belongs to the banned
 * player is kicked now. The ban is committed before this runs. A failed read or dispatch is logged
 * and not turned into an error, because the ban itself stands. */
async function kickLiveBannedPlayers(licenseId: string, bannedIdentifiers: string[]): Promise<void> {
  let targets: LivePlayerTarget[];
  try {
    targets = await listLivePlayerTargets(licenseId);
  } catch (error) {
    console.error(`Failed to read live players for the ban kick on ${licenseId}`, error);
    return;
  }
  const banned = new Set(bannedIdentifiers);
  for (const target of targets) {
    if (!banned.has(target.playerLicense)) continue;
    try {
      await publishDownstreamEventRequired(licenseId, {
        type: "player:kick",
        serverId: target.playerId,
        playerLicense: target.playerLicense,
        connectionEpoch: target.connectionEpoch,
        resourceBootId: target.resourceBootId,
      });
    } catch (error) {
      console.error(`Failed to dispatch the ban kick for ${licenseId}/${target.playerId}`, error);
    }
  }
}

bansRouter.post("/licenses/:id/bans", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = createBanSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });

  const player = await db.player.findFirst({
    where: { id: parsed.data.playerId, licenseId: license.id },
    include: { identifiers: true },
  });
  if (!player) return res.status(404).json({ error: "player_not_found" });

  const ban = await db.$transaction(async (tx) => {
    return tx.ban.create({
      data: {
        licenseId: license.id,
        playerId: player.id,
        reason: parsed.data.reason,
        detectionType: "Manuell",
        appealDiscordUrl: license.appealDiscordUrl,
        bannedBy: req.user!.username,
        identifiers: {
          create: player.identifiers.map(({ type, value }) => ({ type, value })),
        },
      },
      include: { player: true, identifiers: true },
    });
  });

  await kickLiveBannedPlayers(license.id, player.identifiers.map((identifier) => identifier.value));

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

  if (ban.evidenceUrl) {
    const match = new RegExp(`/api/licenses/${ban.licenseId}/evidence/([^/?#]+)$`).exec(ban.evidenceUrl);
    const captureId = match?.[1] ? decodeURIComponent(match[1]) : null;
    const token = getInternalEvidenceToken();
    const ingressUrl = (process.env.INGRESS_URL ?? "http://localhost:3002").replace(/\/$/, "");
    if (!captureId || !EVIDENCE_CAPTURE_ID_REGEX.test(captureId) || !token) {
      return res.status(503).json({ error: "evidence_cleanup_not_configured" });
    }
    const cleanup = await fetch(`${ingressUrl}/evidence/${encodeURIComponent(ban.licenseId)}/${encodeURIComponent(captureId)}`, {
      method: "DELETE",
      headers: { "x-wails-evidence-token": token },
    });
    if (!cleanup.ok) return res.status(502).json({ error: "evidence_cleanup_failed" });
  }

  await db.$transaction(async (tx) => {
    await tx.ban.update({ where: { id: ban.id }, data: { revokedAt: new Date(), revokedBy: req.user!.username } });
  });

  publishLicenseEvent(ban.licenseId, "ban:deleted", { banId: ban.id });
  res.status(204).end();
});
