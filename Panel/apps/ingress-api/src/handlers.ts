import { z } from "zod";
import Redis from "ioredis";
import { db, type License } from "@wails/database";
import { publishLicenseEvent } from "./realtime.js";

/**
 * One handler per WebSocket message `type`, all running on an already-authenticated socket
 * (see src/ws.ts) — no per-message signing, the open connection is the trust boundary for the
 * rest of its lifetime. Same DB logic that used to live in individual signed HTTP routes.
 */

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

/** apps/server builds the identical key to read the snapshot back — see routes/live-players.ts. */
export function livePlayersKey(licenseId: string): string {
  return `license:${licenseId}:live-players`;
}

const identifierSchema = z.object({
  type: z.enum(["STEAM", "DISCORD", "LICENSE", "HWID", "IP", "XBL", "LIVE"]),
  value: z.string(),
});

export type HandlerResult = { ok: true; data?: unknown } | { ok: false; error: string };

const heartbeatSchema = z.object({
  isOnline: z.boolean(),
  playerCount: z.number().int().min(0),
  maxSlots: z.number().int().min(1),
  version: z.string(),
});

export async function handleHeartbeat(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = heartbeatSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const info = await db.serverInfo.upsert({
    where: { licenseId: license.id },
    create: { licenseId: license.id, ...parsed.data, lastActiveAt: new Date() },
    update: { ...parsed.data, lastActiveAt: new Date() },
  });

  publishLicenseEvent(license.id, { type: "server:heartbeat", info });
  return { ok: true };
}

const playerUpsertSchema = z.object({
  playerLicense: z.string().min(1),
  playerName: z.string().min(1),
  identifiers: z.array(identifierSchema),
  playTimeMinutes: z.number().int().min(0).default(0),
});
const playersBatchSchema = z.object({ players: z.array(playerUpsertSchema).max(200) });

export async function handlePlayers(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = playersBatchSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  for (const p of parsed.data.players) {
    const player = await db.player.upsert({
      where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: p.playerLicense } },
      create: {
        licenseId: license.id,
        playerName: p.playerName,
        playerLicense: p.playerLicense,
        playTimeMinutes: p.playTimeMinutes,
        identifiers: { create: p.identifiers },
      },
      update: {
        playerName: p.playerName,
        lastJoin: new Date(),
        playTimeMinutes: { increment: p.playTimeMinutes },
      },
    });

    for (const identifier of p.identifiers) {
      await db.playerIdentifier.upsert({
        where: { playerId_type_value: { playerId: player.id, type: identifier.type, value: identifier.value } },
        create: { playerId: player.id, type: identifier.type, value: identifier.value },
        update: {},
      });
    }
  }

  return { ok: true };
}

const livePlayerSchema = z.object({
  id: z.number().int(),
  license: z.string().min(1),
  name: z.string().min(1),
  ping: z.number().int().min(0),
  health: z.number().min(0),
  armor: z.number().min(0),
  heading: z.number(),
  position: z.object({ x: z.number(), y: z.number(), z: z.number() }),
  status: z.enum(["ON_FOOT", "IN_VEHICLE", "SWIMMING", "DEAD"]),
});
const playerStateBatchSchema = z.object({ players: z.array(livePlayerSchema).max(512) });

const LIVE_PLAYERS_TTL_SECONDS = 10; // ~5x the FiveM broadcast interval — safety net for a dead connection

/**
 * Ephemeral "who's online right now" snapshot — unlike handlePlayers (historical roster,
 * Postgres), this is latest-state-only and lives in Redis with a short TTL so a crashed/dropped
 * FiveM server naturally stops showing stale positions within a few seconds, instead of writing
 * every tick to Postgres for data nobody needs historically. See ws.ts's close handler for the
 * clean-disconnect counterpart (explicit delete, doesn't wait out the TTL).
 */
export async function handlePlayerState(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = playerStateBatchSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  await redis.set(livePlayersKey(license.id), JSON.stringify(parsed.data.players), "EX", LIVE_PLAYERS_TTL_SECONDS);
  publishLicenseEvent(license.id, { type: "players:live", players: parsed.data.players });
  return { ok: true };
}

const reportBanSchema = z.object({
  playerLicense: z.string().min(1),
  playerName: z.string().min(1),
  identifiers: z.array(identifierSchema),
  reason: z.string().min(1),
  detectionType: z.string().min(1),
  evidenceUrl: z.string().url().optional(),
});

export async function handleBan(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = reportBanSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  const data = parsed.data;

  const player = await db.player.upsert({
    where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: data.playerLicense } },
    create: {
      licenseId: license.id,
      playerName: data.playerName,
      playerLicense: data.playerLicense,
      isBanned: true,
      identifiers: { create: data.identifiers },
    },
    update: { isBanned: true },
  });

  const ban = await db.ban.create({
    data: {
      licenseId: license.id,
      playerId: player.id,
      reason: data.reason,
      detectionType: data.detectionType,
      evidenceUrl: data.evidenceUrl,
      bannedBy: "Wails Anticheat",
    },
    include: { player: { include: { identifiers: true } } },
  });

  publishLicenseEvent(license.id, { type: "ban:created", ban });
  return { ok: true, data: { banId: ban.id } };
}

export async function handleGetBans(license: License): Promise<HandlerResult> {
  const bans = await db.ban.findMany({
    where: { licenseId: license.id },
    include: { player: { include: { identifiers: true } } },
  });
  return {
    ok: true,
    data: bans.map((b) => ({
      playerLicense: b.player.playerLicense,
      identifiers: b.player.identifiers.map((i) => ({ type: i.type, value: i.value })),
      reason: b.reason,
    })),
  };
}

const logEntrySchema = z.object({
  severity: z.enum(["info", "warning", "detection", "critical"]),
  category: z.string().min(1),
  message: z.string().min(1),
  playerName: z.string().optional(),
});
const logsBatchSchema = z.object({ logs: z.array(logEntrySchema).max(200) });

export async function handleLogs(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = logsBatchSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const created = await db.$transaction(
    parsed.data.logs.map((log) => db.serverLog.create({ data: { licenseId: license.id, ...log } }))
  );
  for (const log of created) {
    publishLicenseEvent(license.id, { type: "log:created", log });
  }
  return { ok: true };
}

const blacklistSchema = z.object({ reason: z.string().min(1).max(200) });

/**
 * Anti-crack trigger: the FiveM client calls this when it detects tampering with itself.
 * Permanently bans the license — intentionally irreversible from the client side.
 */
export async function handleBlacklist(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = blacklistSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  await db.license.update({
    where: { id: license.id },
    data: { isBanned: true, banReason: `Anti-Crack: ${parsed.data.reason}` },
  });
  return { ok: true };
}

const webrtcClientEventSchema = z.object({
  eventType: z.enum(["answer", "ice_candidate", "stream_started", "stream_stopped"]),
  streamId: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

/**
 * FiveM -> browser leg of WebRTC signaling (the FiveM client answering a spectate request).
 * Just relays onto the normal license:{id}:events channel — same path the browser already
 * listens on for everything else (see apps/web/lib/use-live-channel.ts). The reverse leg
 * (browser -> FiveM: offer/ICE/start/stop) is a separate "downstream" channel, see ws.ts.
 */
export async function handleWebrtcClientEvent(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = webrtcClientEventSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  publishLicenseEvent(license.id, {
    type: `webrtc:${parsed.data.eventType}`,
    streamId: parsed.data.streamId,
    ...parsed.data.data,
  });
  return { ok: true };
}
