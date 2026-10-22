import { Router } from "express";
import { z } from "zod";
import Redis from "ioredis";
import { db } from "@wails/database";
import {
  LIVE_PLAYER_BAN_LIST_LIMIT,
  LIVE_PLAYER_NOTES_FOREIGN_LIMIT,
  PLAYER_NOTE_MAX_RAW_LENGTH,
  PLAYER_NOTE_PROBLEM_TEXT,
  checkPlayerNote,
  type LivePlayerNote,
  type LivePlayerStats,
} from "@wails/types";
import { getLicenseForPermission, isLicenseAdminTier } from "../lib/license-access.js";
import {
  matchesLivePlayerTarget,
  resolveLivePlayerTarget,
} from "../lib/live-player-target.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { serverCountry } from "../lib/server-country.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

export const livePlayersRouter = Router({ caseSensitive: true });

/** Same key convention as apps/ingress-api/src/handlers.ts's livePlayersKey() — kept as a
 *  literal template here rather than a shared import since the two apps don't share runtime
 *  code, only the `packages/types` wire shape. */
livePlayersRouter.get("/licenses/:id/live-players", async (req, res) => {
  const license = await getLicenseForPermission(
    req.params.id,
    req.user!,
    "PLAYERS_LOOKUP"
  );
  if (!license) return res.status(404).json({ error: "not_found" });

  const raw = await redis.get(`license:${license.id}:live-players`);
  res.json(raw ? JSON.parse(raw) : []);
});

const banLivePlayerSchema = z.object({
  reason: z.string().trim().min(1).max(300),
  playerLicense: z.string().min(1).max(256),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const kickLivePlayerSchema = banLivePlayerSchema.omit({ reason: true });
const messageLivePlayerSchema = kickLivePlayerSchema.extend({
  message: z.string().trim().min(1).max(300).refine(
    (value) => !/[\u0000-\u001F\u007F]/.test(value),
    { message: "control_characters_not_allowed" },
  ),
}).strict();
const livePlayerStatsQuerySchema = z.object({
  playerLicense: z.string().min(1).max(256),
  connectionEpoch: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const playerNoteBodySchema = kickLivePlayerSchema.extend({
  text: z.string().max(PLAYER_NOTE_MAX_RAW_LENGTH),
}).strict();

// Notes are shown to other customers, so writing them is bounded per staff member.
const noteWriteLimiter = createRateLimiter({ maxEntries: 5_000 });
const NOTE_WRITES_PER_WINDOW = 20;
const NOTE_WRITE_WINDOW_MS = 10 * 60_000;

function isClientFingerprint(value: string): boolean {
  return /^(?:fid|sid|sid2):[0-9a-f]{64}$/.test(value);
}

livePlayersRouter.get("/licenses/:id/live-players/:serverId/stats", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = livePlayerStatsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_query" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  const player = await db.player.findUnique({
    where: {
      licenseId_playerLicense: {
        licenseId: license.id,
        playerLicense: target.playerLicense,
      },
    },
    select: {
      id: true,
      playTimeSeconds: true,
      identifiers: {
        where: { isCurrent: true },
        select: { type: true, value: true },
      },
      sessions: {
        where: { leftAt: null },
        orderBy: { joinedAt: "desc" },
        take: 1,
        select: { joinedAt: true },
      },
    },
  });
  if (!player) return res.status(404).json({ error: "player_not_found" });

  // IP-only matches are too weak for a global history view (shared households/VPN exits). A
  // stable server identifier is enough; compositor fingerprints require two independent values,
  // matching the existing ban-enforcement threshold.
  const stableValues = new Set([
    target.playerLicense,
    ...player.identifiers
      .filter((identifier) => identifier.type !== "IP" && !isClientFingerprint(identifier.value))
      .map((identifier) => identifier.value),
  ]);
  const fingerprintValues = new Set(
    player.identifiers
      .filter((identifier) => isClientFingerprint(identifier.value))
      .map((identifier) => identifier.value),
  );
  const matchValues = [...new Set([...stableValues, ...fingerprintValues])];

  const candidates = matchValues.length === 0 ? [] : await db.ban.findMany({
    where: {
      OR: [
        { identifiers: { some: { value: { in: matchValues } } } },
        { identifierAliases: { some: { value: { in: matchValues } } } },
      ],
    },
    select: {
      id: true,
      licenseId: true,
      reason: true,
      detectionType: true,
      bannedAt: true,
      expiresAt: true,
      revokedAt: true,
      license: { select: { serverIp: true } },
      identifiers: {
        where: { value: { in: matchValues } },
        select: { value: true },
      },
      identifierAliases: {
        where: { value: { in: matchValues } },
        select: { value: true },
      },
    },
    orderBy: { bannedAt: "desc" },
  });

  const matchedBans = candidates.filter((ban) => {
    const matchedValues = new Set([
      ...ban.identifiers.map((identifier) => identifier.value),
      ...ban.identifierAliases.map((identifier) => identifier.value),
    ]);
    return [...stableValues].some((value) => matchedValues.has(value))
      || [...fingerprintValues].filter((value) => matchedValues.has(value)).length >= 2;
  });
  const now = new Date();
  const openSessionSeconds = player.sessions[0]
    ? Math.max(0, Math.floor((now.getTime() - player.sessions[0].joinedAt.getTime()) / 1_000))
    : 0;
  const canSeeOwnServerReason = isLicenseAdminTier(license, req.user!.id);
  // Only the newest bans are listed; older ones stay in the database and in globalBanCount.
  const listedBans = matchedBans.slice(0, LIVE_PLAYER_BAN_LIST_LIMIT);
  const banCountries = await Promise.all(listedBans.map((ban) => serverCountry(ban.license.serverIp)));

  const noteRows = await db.playerNote.findMany({
    where: { playerLicense: { in: [...stableValues] } },
    select: {
      id: true,
      licenseId: true,
      playerLicense: true,
      text: true,
      authorName: true,
      updatedAt: true,
      license: { select: { serverIp: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
  });
  const seenNoteLicenses = new Set<string>();
  const noteSources = noteRows.filter((row) => {
    if (row.licenseId === license.id && row.playerLicense !== target.playerLicense) return false;
    if (seenNoteLicenses.has(row.licenseId)) return false;
    seenNoteLicenses.add(row.licenseId);
    return true;
  });
  const ownNoteSource = noteSources.find((row) => row.licenseId === license.id);
  const foreignNoteSources = noteSources
    .filter((row) => row.licenseId !== license.id)
    .slice(0, LIVE_PLAYER_NOTES_FOREIGN_LIMIT);
  const notes: LivePlayerNote[] = await Promise.all(
    [...(ownNoteSource ? [ownNoteSource] : []), ...foreignNoteSources].map(async (row) => {
      const own = row.licenseId === license.id;
      return {
        id: row.id,
        text: row.text,
        updatedAt: row.updatedAt.toISOString(),
        own,
        author: own ? row.authorName : null,
        country: await serverCountry(row.license.serverIp),
      };
    }),
  );
  const canEditNote = (await getLicenseForPermission(license.id, req.user!, "MANAGE_BANS")) !== null;

  const stats: LivePlayerStats = {
    globalBanCount: matchedBans.length,
    playTimeSeconds: Math.max(0, player.playTimeSeconds) + openSessionSeconds,
    recentBans: listedBans.map((ban, index) => ({
      reason: ban.licenseId === license.id && canSeeOwnServerReason
        ? ban.reason
        : ban.detectionType,
      bannedAt: ban.bannedAt.toISOString(),
      active: ban.revokedAt === null && (ban.expiresAt === null || ban.expiresAt > now),
      country: banCountries[index] ?? null,
    })),
    notes,
    canEditNote,
  };
  res.json(stats);
});

/** Saves this server's note about the exact live player selected in the Panel. The note is keyed by
 * the player's license on this server, replaces an earlier note of this server, and is shown (text and
 * country only) on every server that sees the same player. Same live-connection binding as ban and
 * kick, so an old browser card can never write onto a different player after a source id is reused. */
livePlayersRouter.put("/licenses/:id/live-players/:serverId/note", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = playerNoteBodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const checked = checkPlayerNote(parsed.data.text);
  if (!checked.ok) {
    return res.status(400).json({
      error: "invalid_note",
      problem: checked.problem,
      message: PLAYER_NOTE_PROBLEM_TEXT[checked.problem],
    });
  }

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  const limit = noteWriteLimiter(`note:${req.user!.id}`, NOTE_WRITES_PER_WINDOW, NOTE_WRITE_WINDOW_MS);
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1_000))));
    return res.status(429).json({ error: "rate_limited" });
  }

  const player = await db.player.findUnique({
    where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: target.playerLicense } },
    select: { id: true },
  });
  if (!player) return res.status(404).json({ error: "player_not_found" });

  await db.playerNote.upsert({
    where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: target.playerLicense } },
    create: {
      licenseId: license.id,
      playerLicense: target.playerLicense,
      text: checked.text,
      authorName: req.user!.username,
    },
    update: { text: checked.text, authorName: req.user!.username },
  });
  res.json({ ok: true });
});

/** Removes this server's note about the selected live player. Notes of other servers are never touched. */
livePlayersRouter.delete("/licenses/:id/live-players/:serverId/note", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = livePlayerStatsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_query" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  await db.playerNote.deleteMany({
    where: { licenseId: license.id, playerLicense: target.playerLicense },
  });
  res.json({ ok: true });
});

/**
 * Bans a currently-connected player straight off the live list — same downstream channel
 * remote console uses (license:{id}:downstream -> apps/ingress-api -> the license's open
 * FiveM WebSocket). The FXServer-side anticheat already handles `wails:push:player:ban`
 * ({ type: "player:ban", serverId, reason }): records the ban in the Panel, drops the
 * player, and blocks rejoin. `serverId` is the FXServer server-side player id (from
 * LivePlayerState.id), not a Player/Ban record id — it only identifies who to drop right now.
 */
livePlayersRouter.post("/licenses/:id/live-players/:serverId/ban", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = banLivePlayerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "player:ban",
      serverId: target.playerId,
      playerLicense: target.playerLicense,
      connectionEpoch: target.connectionEpoch,
      resourceBootId: target.resourceBootId,
      reason: parsed.data.reason,
    });
  } catch (error) {
    console.error(`Failed to dispatch live ban for ${license.id}/${target.playerId}`, error);
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});

/** Kicks the exact live connection selected in the Panel without creating a ban. The complete
 * connection identity is revalidated immediately before publishing so an old browser card cannot
 * hit a different player after FXServer reuses the numeric server id. */
livePlayersRouter.post("/licenses/:id/live-players/:serverId/kick", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = kickLivePlayerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "player:kick",
      serverId: target.playerId,
      playerLicense: target.playerLicense,
      connectionEpoch: target.connectionEpoch,
      resourceBootId: target.resourceBootId,
    });
  } catch (error) {
    console.error(`Failed to dispatch live kick for ${license.id}/${target.playerId}`, error);
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});

/** Sends a private in-game chat message to the exact live connection selected in Multistream.
 * The FXServer delivers it only to this player; it is never published as a server-wide chat
 * message. */
livePlayersRouter.post("/licenses/:id/live-players/:serverId/message", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const serverId = Number(req.params.serverId);
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 65_535) {
    return res.status(400).json({ error: "invalid_server_id" });
  }

  const parsed = messageLivePlayerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const target = await resolveLivePlayerTarget(license.id, serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "player:message",
      serverId: target.playerId,
      playerLicense: target.playerLicense,
      connectionEpoch: target.connectionEpoch,
      resourceBootId: target.resourceBootId,
      sender: req.user!.username,
      message: parsed.data.message,
    });
  } catch (error) {
    console.error(`Failed to dispatch live message for ${license.id}/${target.playerId}`, error);
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});
