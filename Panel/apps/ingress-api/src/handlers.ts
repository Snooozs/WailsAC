import { z } from "zod";
import Redis from "ioredis";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { reserveEvidenceUploadBudget } from "./evidence-budget.js";
import path from "node:path";
import { promisify } from "node:util";
import { db, type License } from "@wails/database";
import {
  EVENT_ROUTE_APPROVED_MAX,
  EVENT_ROUTE_EVENT_NAME_MAX,
  EVENT_ROUTE_PROPOSAL_MAX_BATCH,
  EVENT_ROUTE_RESOURCE_NAME_MAX,
  EVENT_ROUTE_SOURCE_FILE_MAX,
  type EventRoutesSnapshot,
} from "@wails/types";
import {
  BAN_SNAPSHOT_WIRE_LIMITS,
  compareWailsVersions,
  EVIDENCE_CAPTURE_ID_REGEX,
  latestWailsVersion,
  toRuntimeLicenseSettings,
  truncateUtf8Bytes,
} from "@wails/types";
import {
  SCREENSHOT_MAX_BASE64_CHARS,
  SCREENSHOT_MAX_JPEG_BYTES,
  SCREENSHOT_REDIS_TTL_SECONDS,
  screenshotImageKey,
  screenshotIndexKey,
  type ScreenshotStamp,
} from "@wails/types";
import { toBanSnapshotEntry, wireAppealUrl } from "./ban-snapshot.js";
import { publishLicenseEvent } from "./realtime.js";
import { recordGlobeJoin, recordPlayerGeo } from "./globe-store.js";
import { lookupGeo, parseIp } from "./lib/geo.js";
import {
  deleteEvidenceCapture,
  EVIDENCE_STORAGE_DIR,
  evidenceCaptureDirectory,
  evidenceFilePath,
  getEvidenceStore,
  offloadEvidenceCapture,
  readEvidenceFile,
} from "./evidence-store/index.js";

/**
 * One handler per WebSocket message `type`, all running on an already-authenticated socket
 * (see src/ws.ts) — no per-message signing, the open connection is the trust boundary for the
 * rest of its lifetime. Same DB logic that used to live in individual signed HTTP routes.
 */

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);
const STEAM_API_KEY = process.env.STEAM_API_KEY ?? "";

/** apps/server builds the identical key to read the snapshot back — see routes/live-players.ts. */
export function livePlayersKey(licenseId: string): string {
  return `license:${licenseId}:live-players`;
}

/**
 * The wire limit for one player's identifier list. It MUST NOT be lowered below what
 * server.lua's validateAdmissionIdentifiers accepts (64), and the resource caps its own list at
 * the same number - the three values are one contract.
 *
 * They were not. Admission accepted 64 while these schemas accepted 32, so a player whose client
 * reports enough hardware tokens (up to 8 account identifiers + N tokens + 3 client fingerprints,
 * so anything past N=21) joined normally and then failed EVERY payload about themselves with
 * invalid_body. That is not cosmetic: handleBan is rejected the same way, so their ban never
 * reaches the panel, while server.lua still enforces it locally through a reconciliation overlay
 * that only clears once an authoritative snapshot contains the identifier. It never does, and
 * unbanning in the panel cannot help because there is no ban there to revoke - the player is
 * locked out permanently, across restarts.
 */
export const MAX_PLAYER_IDENTIFIERS = 64;

const identifierSchema = z.object({
  type: z.enum(["STEAM", "DISCORD", "LICENSE", "LICENSE2", "FIVEM", "HWID", "IP", "XBL", "LIVE", "OTHER"]),
  value: z.string().min(1).max(512),
}).strict();

export type HandlerResult = { ok: true; data?: unknown } | { ok: false; error: string };

/** Handler-level schema errors are legitimate during a rolling deploy when a newer resource
 * reaches an older ingress image, so none currently trigger a permanent license ban. The
 * transport shell in ws.ts is separate: malformed JSON/envelopes close the authenticated socket
 * fail-closed, while only syntax-invalid JSON retains the explicit anti-crack blacklist. */
export const TAMPER_ERROR_CODES = new Set<string>();

export function isTamperError(errorCode: string): boolean {
  return TAMPER_ERROR_CODES.has(errorCode);
}

/**
 * Single choke point for permanently blacklisting a license over an anti-crack trigger — called
 * both by the client's own self-report (handleBlacklist below) and by ws.ts's server-side
 * detections (for example, a syntax-invalid authenticated frame). Kept
 * here rather than duplicated per call site so every trigger produces the identical DB write and
 * log line.
 */
export async function blacklistLicense(licenseId: string, reason: string): Promise<void> {
  await db.license.update({
    where: { id: licenseId },
    data: { isBanned: true, banReason: `Anti-Crack: ${reason}` },
  });
  console.warn(`[anti-crack] license ${licenseId} blacklisted: ${reason}`);
  publishLicenseEvent(licenseId, "security:anti_crack", {
    action: "BLACKLISTED",
    reason,
    detectedAt: new Date().toISOString(),
  });
}

// status columns only: health/securityCoverage are large JSON blobs no heartbeat consumer reads
const HEARTBEAT_INFO_SELECT = {
  licenseId: true,
  isOnline: true,
  playerCount: true,
  maxSlots: true,
  version: true,
  lastActiveAt: true,
  updatedAt: true,
} as const;

const heartbeatSchema = z.object({
  isOnline: z.boolean(),
  playerCount: z.number().int().min(0).max(4096),
  maxSlots: z.number().int().min(1).max(4096),
  version: z.string().min(1).max(64),
}).strict();

export async function handleHeartbeat(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = heartbeatSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const info = await db.serverInfo.upsert({
    where: { licenseId: license.id },
    create: { licenseId: license.id, ...parsed.data, lastActiveAt: new Date() },
    update: { ...parsed.data, lastActiveAt: new Date() },
    select: HEARTBEAT_INFO_SELECT,
  });

  publishLicenseEvent(license.id, "server:heartbeat", { info });
  return { ok: true };
}

const healthReportSchema = z.object({
  version: z.string().min(1).max(64),
  checks: z.record(
    z.string().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/),
    z.boolean()
  ).refine((checks) => Object.keys(checks).length <= 128),
  securityCoverage: z.object({
    version: z.literal(1),
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    totals: z.object({
      total: z.number().int().min(0).max(2048),
      instrumented: z.number().int().min(0).max(2048),
      ignored: z.number().int().min(0).max(2048),
      escrow: z.number().int().min(0).max(2048),
      unsupported: z.number().int().min(0).max(2048),
      failed: z.number().int().min(0).max(2048),
      dynamic: z.number().int().min(0).max(2048),
    }).strict(),
    truncated: z.boolean(),
    requiresAcknowledgement: z.boolean(),
    resources: z.array(z.object({
      name: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
      status: z.enum(["instrumented", "ignored", "escrow", "unsupported", "uninstalled", "failed"]),
      sourceHash: z.string().regex(/^(?:[0-9a-f]{64}|unavailable)$/),
      dynamicOutgoing: z.number().int().min(0).max(4096),
      dynamicHandlers: z.number().int().min(0).max(4096),
      truncated: z.boolean(),
      events: z.array(z.string().min(1).max(160).regex(/^[^\0\r\n]+$/)).max(16),
      criticalEvents: z.array(z.string().min(1).max(160).regex(/^[^\0\r\n]+$/)).max(16),
      requiresAcknowledgement: z.boolean(),
    }).strict()).max(96),
  }).strict().nullable().optional(),
}).strict();

/**
 * Server-side self-check telemetry (Wails/CLAUDE.md's invoker/anti-tamper hardening reporting
 * home) — `checks` is an OPEN map of named booleans the client extends over time, so this
 * deliberately does NOT enumerate/hardcode specific check names, only validates the shape
 * (string keys, boolean values). Stored as the latest snapshot on ServerInfo (mirrors
 * handleHeartbeat's upsert shape), not historized — same rationale as handleHeartbeat itself.
 */
export async function handleHealthReport(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = healthReportSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const securityCoverage = parsed.data.securityCoverage ?? undefined;
  await db.serverInfo.upsert({
    where: { licenseId: license.id },
    create: {
      licenseId: license.id,
      version: parsed.data.version,
      health: parsed.data.checks,
      ...(securityCoverage ? { securityCoverage } : {}),
      lastActiveAt: new Date(),
    },
    update: {
      version: parsed.data.version,
      health: parsed.data.checks,
      ...(securityCoverage ? { securityCoverage } : {}),
      lastActiveAt: new Date(),
    },
  });

  publishLicenseEvent(license.id, "server:health", {
    version: parsed.data.version,
    checks: parsed.data.checks,
    ...(securityCoverage ? { securityCoverage } : {}),
    reportedAt: new Date().toISOString(),
  });
  return { ok: true };
}

const playerUpsertSchema = z.object({
  playerLicense: z.string().min(1).max(256),
  playerName: z.string().min(1).max(128),
  identifiers: z.array(identifierSchema).min(1).max(MAX_PLAYER_IDENTIFIERS),
  // Accepted during rolling upgrades from older resources, but never trusted for accounting.
  playTimeMinutes: z.number().int().min(0).max(100_000_000).optional(),
}).strict();
/**
 * `invalid_body` is the only thing a rejected resource ever learns, and deliberately so - the
 * error code is matched on by server.lua and a richer one on the wire would be a schema of its
 * own. But it also meant nobody could tell WHICH field a payload got wrong: a server logging
 * `player identifier sync failed: invalid_body` on every join, while the ban carrying the same
 * identifier list went through fine, left no way to narrow it down at all.
 *
 * So the code on the wire stays exactly the same and the reason is logged here instead. Paths
 * and Zod's own messages only - never the submitted values, which are player identifiers.
 */
function logRejectedBody(handler: string, licenseId: string, error: z.ZodError): void {
  const detail = error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
  console.warn(`[ingress] ${handler} rejected payload from license ${licenseId}: ${detail}`);
}

const playersBatchSchema = z.object({
  players: z.array(playerUpsertSchema).max(32),
}).strict();

function isClientFingerprint(value: string): boolean {
  return /^(?:fid|sid|sid2):[0-9a-f]{64}$/.test(value);
}

async function findActiveBanIdentifierMatch(
  licenseId: string,
  identifiers: z.infer<typeof identifierSchema>[],
) {
  const values = [...new Set(identifiers.map((identifier) => identifier.value))];
  if (values.length === 0) return null;

  const candidates = await db.ban.findMany({
    where: {
      licenseId,
      revokedAt: null,
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        {
          OR: [
            { identifiers: { some: { value: { in: values } } } },
            { identifierAliases: { some: { value: { in: values } } } },
          ],
        },
      ],
    },
    select: {
      id: true,
      playerId: true,
      detectionType: true,
      appealDiscordUrl: true,
      identifiers: {
        where: { value: { in: values } },
        select: { value: true },
      },
      identifierAliases: {
        where: { value: { in: values } },
        select: { value: true },
      },
    },
  });

  const serverValues = new Set(values.filter((value) => !isClientFingerprint(value)));
  const clientValues = new Set(values.filter(isClientFingerprint));
  for (const candidate of candidates) {
    const matchedValues = new Set([
      ...candidate.identifiers.map((identifier) => identifier.value),
      ...candidate.identifierAliases.map((identifier) => identifier.value),
    ]);
    const serverMatch = [...serverValues].some((value) => matchedValues.has(value));
    const clientMatchCount = [...clientValues].filter((value) => matchedValues.has(value)).length;
    if (serverMatch || clientMatchCount >= 2) return candidate;
  }
  return null;
}

type PlayerIdentifierInput = z.infer<typeof identifierSchema>;

function identifierKey(identifier: { type: string; value: string }): string {
  return `${identifier.type}\u0000${identifier.value}`;
}

// Same result as upserting every identifier, in a fixed number of queries: a join burst sends up
// to MAX_PLAYER_IDENTIFIERS per player. An identifier repeated within one payload counts once.
async function recordPlayerIdentifiers(
  playerId: string,
  identifiers: PlayerIdentifierInput[],
  seenAt: Date,
): Promise<void> {
  const unique = [...new Map(identifiers.map((identifier) => [identifierKey(identifier), identifier])).values()];

  const known = await db.playerIdentifier.findMany({
    where: { playerId, OR: unique.map(({ type, value }) => ({ type, value })) },
    select: { type: true, value: true },
  });
  const knownKeys = new Set(known.map(identifierKey));
  const returning = unique.filter((identifier) => knownKeys.has(identifierKey(identifier)));
  const fresh = unique.filter((identifier) => !knownKeys.has(identifierKey(identifier)));

  // isCurrent is indexed, so every flip rewrites the row in all four indexes. An identifier that is
  // current now and returns now keeps its flag and is only bumped below; the old pass cleared it
  // here and set it again, two index rewrites per returning identifier on every join.
  await db.playerIdentifier.updateMany({
    where: {
      playerId,
      isCurrent: true,
      ...(returning.length > 0
        ? { NOT: { OR: returning.map(({ type, value }) => ({ type, value })) } }
        : {}),
    },
    data: { isCurrent: false },
  });
  if (returning.length > 0) {
    await db.playerIdentifier.updateMany({
      where: { playerId, OR: returning.map(({ type, value }) => ({ type, value })) },
      data: { lastSeenAt: seenAt, seenCount: { increment: 1 }, isCurrent: true },
    });
  }
  if (fresh.length > 0) {
    await db.playerIdentifier.createMany({
      data: fresh.map(({ type, value }) => ({
        playerId,
        type,
        value,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
        isCurrent: true,
      })),
      skipDuplicates: true,
    });
  }
}

export async function handlePlayers(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = playersBatchSchema.safeParse(payload);
  if (!parsed.success) {
    logRejectedBody("players", license.id, parsed.error);
    return { ok: false, error: "invalid_body" };
  }

  let banMatch: Awaited<ReturnType<typeof findActiveBanIdentifierMatch>> = null;
  for (const p of parsed.data.players) {
    const matchedBan = await findActiveBanIdentifierMatch(license.id, p.identifiers);
    const player = await db.player.upsert({
      where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: p.playerLicense } },
      create: {
        licenseId: license.id,
        playerName: p.playerName,
        playerLicense: p.playerLicense,
      },
      update: {
        playerName: p.playerName,
        lastJoin: new Date(),
      },
    });

    const seenAt = new Date();
    await recordPlayerIdentifiers(player.id, p.identifiers, seenAt);
    // Where the player joins from, for the Globe page. Display-only and best effort: it must not
    // delay or fail the roster sync, and the address is not kept.
    void recordPlayerGeo(redis, license.id, p.playerLicense, p.identifiers)
      .catch((error) => console.warn(`[globe] location record failed for ${license.id}`, error));

    if (matchedBan) {
      banMatch ??= matchedBan;
      const includeIpInBan = toRuntimeLicenseSettings(license.settings).BanIpAddress;
      for (const identifier of p.identifiers) {
        await db.playerIdentifier.upsert({
          where: {
            playerId_type_value: {
              playerId: matchedBan.playerId,
              type: identifier.type,
              value: identifier.value,
            },
          },
          create: {
            playerId: matchedBan.playerId,
            type: identifier.type,
            value: identifier.value,
            firstSeenAt: seenAt,
            lastSeenAt: seenAt,
          },
          update: { lastSeenAt: seenAt, seenCount: { increment: 1 } },
        });
        if (includeIpInBan || identifier.type !== "IP") {
          await db.banIdentifierAlias.upsert({
            where: {
              banId_type_value: {
                banId: matchedBan.id,
                type: identifier.type,
                value: identifier.value,
              },
            },
            create: {
              banId: matchedBan.id,
              type: identifier.type,
              value: identifier.value,
              firstSeenAt: seenAt,
              lastSeenAt: seenAt,
            },
            update: {
              lastSeenAt: seenAt,
              seenCount: { increment: 1 },
            },
          });
        }
      }
    }
  }

  return {
    ok: true,
    ...(banMatch ? {
      data: {
        banMatch: {
          banId: banMatch.id,
          detectionType: truncateUtf8Bytes(banMatch.detectionType, BAN_SNAPSHOT_WIRE_LIMITS.detectionTypeBytes),
          appealDiscordUrl: wireAppealUrl(banMatch.appealDiscordUrl),
        },
      },
    } : {}),
  };
}

const livePlayerSchema = z.object({
  id: z.number().int().min(1).max(65_535),
  license: z.string().min(1).max(256),
  name: z.string().min(1).max(128),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
  ping: z.number().int().min(0).max(60_000),
  fps: z.number().int().min(1).max(1_000).optional(),
  health: z.number().finite().min(0).max(10_000),
  armor: z.number().finite().min(0).max(10_000),
  heading: z.number().finite().min(-3_600).max(3_600),
  position: z.object({
    x: z.number().finite().min(-100_000).max(100_000),
    y: z.number().finite().min(-100_000).max(100_000),
    z: z.number().finite().min(-100_000).max(100_000),
  }).strict(),
  status: z.enum(["ON_FOOT", "IN_VEHICLE", "SWIMMING", "DEAD"]),
  speed: z.number().finite().min(0).max(10_000).optional(),
  weapon: z.string().max(128).optional(),
  ammo: z.number().int().min(0).max(2_147_483_647).optional(),
  vehicle: z.object({
    model: z.string().max(128).optional(),
    speed: z.number().finite().min(0).max(10_000).optional(),
    health: z.number().finite().min(-10_000).max(100_000).optional(),
  }).strict().optional(),
}).strict();
const playerStateBatchSchema = z.object({
  players: z.array(livePlayerSchema).max(512),
}).strict();

async function openPlayerSession(
  license: License,
  playerState: z.infer<typeof livePlayerSchema>,
): Promise<void> {
  const player = await db.player.upsert({
    where: {
      licenseId_playerLicense: {
        licenseId: license.id,
        playerLicense: playerState.license,
      },
    },
    create: {
      licenseId: license.id,
      playerLicense: playerState.license,
      playerName: playerState.name,
    },
    update: {
      playerName: playerState.name,
      lastJoin: new Date(),
    },
    select: { id: true },
  });
  const existing = await db.playerSession.findFirst({
    where: { playerId: player.id, leftAt: null },
    select: { id: true },
  });
  if (existing) return;
  try {
    await db.playerSession.create({
      data: { licenseId: license.id, playerId: player.id },
    });
  } catch (error) {
    // The partial unique index on open sessions is the final race guard. A repeated first live
    // snapshot may lose the create race but still represents the same already-open session.
    if (
      !error
      || typeof error !== "object"
      || !("code" in error)
      || (error as { code?: unknown }).code !== "P2002"
    ) {
      throw error;
    }
  }
}

async function closePlayerSessionByPlayerId(
  playerId: string,
  dropReason: string,
  leftAt = new Date(),
): Promise<void> {
  await db.$transaction(async (tx) => {
    const session = await tx.playerSession.findFirst({
      where: { playerId, leftAt: null },
      orderBy: { joinedAt: "desc" },
      select: { id: true, joinedAt: true },
    });
    if (!session) return;
    const durationSeconds = Math.max(
      0,
      Math.floor((leftAt.getTime() - session.joinedAt.getTime()) / 1000),
    );
    const closed = await tx.playerSession.updateMany({
      where: { id: session.id, leftAt: null },
      data: { leftAt, durationSeconds, dropReason: dropReason.slice(0, 200) },
    });
    if (closed.count === 1 && durationSeconds > 0) {
      await tx.player.update({
        where: { id: playerId },
        data: { playTimeSeconds: { increment: durationSeconds } },
      });
    }
  });
}

async function closePlayerSession(
  licenseId: string,
  playerLicense: string,
  dropReason: string,
): Promise<void> {
  const player = await db.player.findUnique({
    where: { licenseId_playerLicense: { licenseId, playerLicense } },
    select: { id: true },
  });
  if (player) await closePlayerSessionByPlayerId(player.id, dropReason);
}

export async function closeOpenPlayerSessions(
  licenseId: string,
  dropReason: string,
  leftAt = new Date(),
): Promise<void> {
  const sessions = await db.playerSession.findMany({
    where: { licenseId, leftAt: null },
    select: { playerId: true },
  });
  for (const session of sessions) {
    await closePlayerSessionByPlayerId(session.playerId, dropReason, leftAt);
  }
}

const LIVE_PLAYERS_TTL_SECONDS = 10; // ~5x the FiveM broadcast interval — safety net for a dead connection

// Keyed by the exact JSON we wrote, so a hit is only ever the validated result of that very string.
const LIVE_SNAPSHOT_CACHE_TTL_MS = 60_000;
const liveSnapshotCache = new Map<string, { raw: string; players: z.infer<typeof livePlayerSchema>[]; at: number }>();
let liveSnapshotCachePrunedAt = 0;

function rememberLiveSnapshot(
  licenseId: string,
  raw: string,
  players: z.infer<typeof livePlayerSchema>[],
  now: number,
): void {
  liveSnapshotCache.set(licenseId, { raw, players, at: now });
  if (now - liveSnapshotCachePrunedAt < LIVE_SNAPSHOT_CACHE_TTL_MS / 2) return;
  liveSnapshotCachePrunedAt = now;
  for (const [id, entry] of liveSnapshotCache) {
    if (now - entry.at > LIVE_SNAPSHOT_CACHE_TTL_MS) liveSnapshotCache.delete(id);
  }
}

export function resetLiveSnapshotCache(): void {
  liveSnapshotCache.clear();
  liveSnapshotCachePrunedAt = 0;
}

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

  let previousPlayers: z.infer<typeof livePlayerSchema>[] = [];
  const previousJson = await redis.get(livePlayersKey(license.id));
  const now = Date.now();
  const cached = liveSnapshotCache.get(license.id);
  if (previousJson && cached && cached.raw === previousJson) {
    previousPlayers = cached.players;
  } else if (previousJson) {
    try {
      const previous = playerStateBatchSchema.safeParse({ players: JSON.parse(previousJson) });
      if (previous.success) previousPlayers = previous.data.players;
    } catch {
      // A malformed/legacy ephemeral snapshot is safe to ignore; the new valid snapshot below
      // replaces it immediately and remains the source of truth.
    }
  }

  const snapshotJson = JSON.stringify(parsed.data.players);
  await redis.set(livePlayersKey(license.id), snapshotJson, "EX", LIVE_PLAYERS_TTL_SECONDS);
  rememberLiveSnapshot(license.id, snapshotJson, parsed.data.players, now);
  publishLicenseEvent(license.id, "players:live", { players: parsed.data.players });

  const previousByLicense = new Map(previousPlayers.map((player) => [player.license, player]));
  const currentByLicense = new Map(parsed.data.players.map((player) => [player.license, player]));
  for (const player of parsed.data.players) {
    if (!previousByLicense.has(player.license)) {
      await openPlayerSession(license, player);
      publishLicenseEvent(license.id, "player:joined", { player });
      // The Globe's 15 minutes start here, when the player is actually on the game server. A Redis
      // hiccup must never cost the roster update.
      await recordGlobeJoin(redis, license.id, player.license, player.name, {
        epoch: player.connectionEpoch,
        bootId: player.resourceBootId,
      }).catch((error) => console.warn(`[globe] join record failed for ${license.id}`, error));
    }
  }
  for (const player of previousPlayers) {
    if (!currentByLicense.has(player.license)) {
      await closePlayerSession(license.id, player.license, "LEFT_SERVER");
      publishLicenseEvent(license.id, "player:left", { player });
    }
  }
  return { ok: true };
}

const playerScreenshotSchema = z.object({
  serverId: z.number().int().min(1).max(65_535),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
  jpeg: z.string().min(16).max(SCREENSHOT_MAX_BASE64_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

/** A JPEG starts with FF D8 FF and ends with FF D9. Anything else is not a picture the Panel will
 * store, whatever the client claims; the browser is only ever handed these bytes as image/jpeg. */
function isPlausibleJpeg(bytes: Buffer): boolean {
  return bytes.length >= 128
    && bytes.length <= SCREENSHOT_MAX_JPEG_BYTES
    && bytes[0] === 0xff
    && bytes[1] === 0xd8
    && bytes[2] === 0xff
    && bytes[bytes.length - 2] === 0xff
    && bytes[bytes.length - 1] === 0xd9;
}

async function currentLivePlayers(licenseId: string): Promise<z.infer<typeof livePlayerSchema>[]> {
  const raw = await redis.get(livePlayersKey(licenseId));
  if (!raw) return [];
  const cached = liveSnapshotCache.get(licenseId);
  if (cached && cached.raw === raw) return cached.players;
  try {
    const parsed = playerStateBatchSchema.safeParse({ players: JSON.parse(raw) });
    return parsed.success ? parsed.data.players : [];
  } catch {
    return [];
  }
}

/**
 * One in-game screenshot of one connected player (see Wails/web/ui.js). It is kept in Redis for a
 * couple of minutes and is never written to Postgres or to the evidence store: a screenshot is a
 * live aid for staff watching the Players page, not a record. Only the stamp goes out over the
 * realtime channel, the picture itself is fetched by the browser from apps/server. A frame for a
 * connection the roster does not currently list is dropped, because the roster is what binds a
 * numeric FiveM id to one player.
 */
export async function handlePlayerScreenshot(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = playerScreenshotSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const jpeg = Buffer.from(parsed.data.jpeg, "base64");
  if (!isPlausibleJpeg(jpeg)) return { ok: false, error: "invalid_image" };

  const players = await currentLivePlayers(license.id);
  const player = players.find((entry) => entry.id === parsed.data.serverId);
  if (
    !player
    || player.connectionEpoch !== parsed.data.connectionEpoch
    || player.resourceBootId !== parsed.data.resourceBootId
  ) {
    return { ok: false, error: "stale_player" };
  }

  const stamp: ScreenshotStamp = {
    serverId: parsed.data.serverId,
    connectionEpoch: parsed.data.connectionEpoch,
    resourceBootId: parsed.data.resourceBootId,
    at: Date.now(),
    bytes: jpeg.length,
  };
  const indexKey = screenshotIndexKey(license.id);
  await redis
    .multi()
    .set(screenshotImageKey(license.id, stamp), jpeg, "EX", SCREENSHOT_REDIS_TTL_SECONDS)
    .hset(indexKey, String(stamp.serverId), JSON.stringify(stamp))
    .expire(indexKey, SCREENSHOT_REDIS_TTL_SECONDS)
    .exec();
  publishLicenseEvent(license.id, "player:screenshot", { stamp });
  return { ok: true };
}

export async function clearPlayerScreenshots(licenseId: string): Promise<void> {
  await redis.del(screenshotIndexKey(licenseId));
}

const reportBanSchema = z.object({
  // New Wails resources allocate this before durable local staging so the same immutable receipt
  // survives offline replay. Optional keeps rolling upgrades and pre-existing spool records valid.
  banId: z.string().uuid().optional(),
  playerLicense: z.string().min(1).max(256),
  playerName: z.string().min(1).max(128),
  identifiers: z.array(identifierSchema).min(1).max(MAX_PLAYER_IDENTIFIERS),
  // New resources send the enforcement receipt separately so e.g. BanIpAddress=false can omit
  // IP without losing that identifier from the player's historical profile. Older resources
  // fall back to the full identifier list during a rolling upgrade.
  banIdentifiers: z.array(identifierSchema).min(1).max(MAX_PLAYER_IDENTIFIERS).optional(),
  reason: z.string().min(1).max(512),
  detectionType: z.string().min(1).max(128),
  evidenceUrl: z.string().url().max(2_048).optional(),
  ruleVersion: z.string().trim().min(1).max(64).optional(),
  evidenceHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  expiresAtUnix: z.number().int().positive().max(4_102_444_800).optional(),
}).strict();

type ReportBanData = z.infer<typeof reportBanSchema>;

async function findExistingBanReceipt(
  license: License,
  data: ReportBanData
): Promise<HandlerResult | null> {
  if (!data.banId) return null;
  const existing = await db.ban.findUnique({
    where: { id: data.banId },
    include: { player: true, identifiers: true },
  });
  if (!existing) return null;

  const expectedIdentifiers = new Set(
    (data.banIdentifiers ?? data.identifiers).map(({ type, value }) => `${type}\u0000${value}`)
  );
  const actualIdentifiers = new Set(
    existing.identifiers.map(({ type, value }) => `${type}\u0000${value}`)
  );
  const existingExpiry = existing.expiresAt
    ? Math.floor(existing.expiresAt.getTime() / 1000)
    : undefined;
  const matches = existing.licenseId === license.id
    && existing.player.playerLicense === data.playerLicense
    && existing.reason === data.reason
    && existing.detectionType === data.detectionType
    && (existing.evidenceUrl ?? undefined) === data.evidenceUrl
    && (existing.ruleVersion ?? undefined) === data.ruleVersion
    && (existing.evidenceHash ?? undefined) === data.evidenceHash
    && existingExpiry === data.expiresAtUnix
    && actualIdentifiers.size === expectedIdentifiers.size
    && [...expectedIdentifiers].every((identifier) => actualIdentifiers.has(identifier));
  if (!matches) return { ok: false, error: "ban_id_conflict" };
  return {
    ok: true,
    data: { banId: existing.id, appealDiscordUrl: wireAppealUrl(existing.appealDiscordUrl) },
  };
}

export async function handleBan(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = reportBanSchema.safeParse(payload);
  if (!parsed.success) {
    logRejectedBody("ban", license.id, parsed.error);
    return { ok: false, error: "invalid_body" };
  }
  const data = parsed.data;
  const existingReceipt = await findExistingBanReceipt(license, data);
  if (existingReceipt) return existingReceipt;
  const snapshotIdentifiers = [
    ...new Map(
      (data.banIdentifiers ?? data.identifiers).map((identifier) => [
        `${identifier.type}\u0000${identifier.value}`,
        identifier,
      ]),
    ).values(),
  ];

  const player = await db.player.upsert({
    where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: data.playerLicense } },
    create: {
      licenseId: license.id,
      playerName: data.playerName,
      playerLicense: data.playerLicense,
    },
    update: { playerName: data.playerName, lastJoin: new Date() },
  });

  // `playerJoining` normally persists these first, but a ban can arrive before that sync completes
  // (or from an older resource during a rolling deploy).  Upsert again at the ban choke point so
  // the ban record always covers the complete server-supplied identifier set, including HWID tokens.
  for (const identifier of data.identifiers) {
    const seenAt = new Date();
    await db.playerIdentifier.upsert({
      where: { playerId_type_value: { playerId: player.id, type: identifier.type, value: identifier.value } },
      create: {
        playerId: player.id,
        type: identifier.type,
        value: identifier.value,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
        isCurrent: true,
      },
      update: {
        lastSeenAt: seenAt,
        seenCount: { increment: 1 },
        isCurrent: true,
      },
    });
  }

  let ban;
  try {
    ban = await db.ban.create({
      data: {
        id: data.banId,
        licenseId: license.id,
        playerId: player.id,
        reason: data.reason,
        detectionType: data.detectionType,
        evidenceUrl: data.evidenceUrl,
        ruleVersion: data.ruleVersion,
        evidenceHash: data.evidenceHash,
        expiresAt: data.expiresAtUnix ? new Date(data.expiresAtUnix * 1000) : null,
        appealDiscordUrl: license.appealDiscordUrl,
        bannedBy: "Wails Anticheat",
        identifiers: { create: snapshotIdentifiers },
      },
      include: { player: true, identifiers: true, identifierAliases: true },
    });
  } catch (error) {
    // A crash after Postgres committed but before the ACK reached FXServer replays the same local
    // receipt. Resolve that race idempotently; every other database failure still propagates.
    const replayReceipt = await findExistingBanReceipt(license, data);
    if (replayReceipt) return replayReceipt;
    throw error;
  }

  publishLicenseEvent(license.id, "ban:created", { ban });
  return { ok: true, data: { banId: ban.id, appealDiscordUrl: wireAppealUrl(ban.appealDiscordUrl) } };
}

const unbanSchema = z.object({
  banId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
}).strict();

export async function handleUnban(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = unbanSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const ban = await db.ban.findUnique({
    where: { id: parsed.data.banId },
    include: { player: true },
  });
  if (!ban || ban.licenseId !== license.id || ban.revokedAt !== null) {
    return { ok: false, error: "ban_not_found" };
  }

  if (ban.evidenceUrl) {
    const match = /\/api\/licenses\/[^/]+\/evidence\/([^/?#]+)$/.exec(ban.evidenceUrl);
    let captureId: string | null = null;
    try {
      captureId = match?.[1] ? decodeURIComponent(match[1]) : null;
    } catch {
      captureId = null;
    }
    // Fail closed and leave the ban in place: a store outage must not revoke a ban while its
    // evidence is still stored. `wails unban` is safe to retry.
    let cleaned = false;
    try {
      cleaned = captureId ? await deleteEvidenceCapture(license.id, captureId) : false;
    } catch (error) {
      console.error(`Failed to delete evidence for ban ${ban.id}`, error);
      return { ok: false, error: "evidence_cleanup_failed" };
    }
    if (!cleaned) return { ok: false, error: "evidence_cleanup_failed" };
  }

  const revokedAt = new Date();
  const revoked = await db.ban.updateMany({
    where: { id: ban.id, licenseId: license.id, revokedAt: null },
    data: { revokedAt, revokedBy: "Wails Console" },
  });
  if (revoked.count !== 1) return { ok: false, error: "ban_not_found" };

  publishLicenseEvent(license.id, "ban:deleted", { banId: ban.id });
  return {
    ok: true,
    data: { banId: ban.id, playerName: ban.player.playerName },
  };
}

// Feeds server.lua's refreshBanList - the reconnect-rejection message shown to a still-banned
// player uses detectionType (a short category), never the full reason, so a cheat developer
// working out what specifically tripped detection can't read it straight off the kick/reconnect
// screen. reason is kept in the response too (harmless - server.lua never surfaces it to a
// player, see reportAndBanPlayer/refreshBanList) rather than narrowing the wire contract further.
// id/appealDiscordUrl feed the playerConnecting ban card (Ban ID + appeal button).
export async function handleGetBans(license: License): Promise<HandlerResult> {
  const now = new Date();
  const bans = await db.ban.findMany({
    where: {
      licenseId: license.id,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: {
      id: true,
      reason: true,
      detectionType: true,
      appealDiscordUrl: true,
      player: { select: { playerLicense: true } },
      identifiers: { select: { type: true, value: true } },
      identifierAliases: {
        select: { type: true, value: true },
        orderBy: { lastSeenAt: "desc" },
      },
    },
  });
  return { ok: true, data: bans.map(toBanSnapshotEntry) };
}

const checkSteamBanSchema = z.object({
  steamId64: z.string().min(1).max(32).regex(/^\d+$/),
}).strict();

// AntiSteamBan (server.lua) round-trips here rather than calling Steam directly from the
// distributed Lua resource: Steam's GetPlayerBans needs a registered API key, unlike AntiVPN's
// keyless ipinfo.app lookup, and that key must never ship inside every customer's FXServer.
export async function handleCheckSteamBan(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = checkSteamBanSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  if (!STEAM_API_KEY) return { ok: true, data: { vacBanned: false } };

  try {
    const response = await fetch(
      `https://api.steampowered.com/ISteamUser/GetPlayerBans/v1/?key=${STEAM_API_KEY}&steamids=${parsed.data.steamId64}`,
    );
    if (!response.ok) return { ok: true, data: { vacBanned: false } };
    const body = (await response.json()) as { players?: Array<{ VACBanned?: boolean }> };
    return { ok: true, data: { vacBanned: body.players?.[0]?.VACBanned === true } };
  } catch {
    // A down/slow Steam API must never become a connection outage - fail open to "not banned",
    // same direction server.lua's own hasActiveSteamBan already fails on any doubt.
    return { ok: true, data: { vacBanned: false } };
  }
}

const lookupCountrySchema = z.object({
  ip: z.string().min(2).max(64),
}).strict();

/**
 * Country of a connecting IP for the allowed-countries check in server.lua's playerConnecting.
 * Resolved here so the GeoIP database never ships inside every customer's FXServer. `country: null`
 * means "could not be determined" - a private address, one the database does not list, or a database
 * that did not load - and the resource lets such a player in: unknown is never a reason to refuse.
 */
export async function handleLookupCountry(_license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = lookupCountrySchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  const ip = parseIp(parsed.data.ip);
  return { ok: true, data: { country: ip ? (lookupGeo(ip)?.country ?? null) : null } };
}

const getBanEvidenceSchema = z.object({
  banId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
}).strict();

// On-demand by banId rather than threaded through the periodically-refreshed getBans snapshot /
// bannedIdentifiers cache: a screenshot is only ever needed the moment a banned identity actually
// tries to reconnect, so fetching it here is far cheaper than carrying image-adjacent data through
// a cache that refreshes for every ban regardless of whether anyone ever retries.
export async function handleGetBanEvidence(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = getBanEvidenceSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const ban = await db.ban.findUnique({ where: { id: parsed.data.banId } });
  if (!ban || ban.licenseId !== license.id || ban.revokedAt !== null || !ban.evidenceUrl) {
    return { ok: false, error: "not_found" };
  }

  // Same extraction as handleUnban above - don't reinvent it.
  const match = /\/api\/licenses\/[^/]+\/evidence\/([^/?#]+)$/.exec(ban.evidenceUrl);
  const captureId = match?.[1] ? decodeURIComponent(match[1]) : null;
  if (!captureId || !EVIDENCE_CAPTURE_ID_REGEX.test(captureId)) {
    return { ok: false, error: "not_found" };
  }

  const bytes = await readEvidenceFile(license.id, captureId, "screenshot.webp");
  if (!bytes) return { ok: false, error: "not_found" };

  return { ok: true, data: { imageBase64: bytes.toString("base64") } };
}

const logEntrySchema = z.object({
  severity: z.enum(["info", "warning", "detection", "critical"]),
  category: z.string().min(1).max(100),
  message: z.string().min(1).max(2_048),
  playerName: z.string().max(128).optional(),
}).strict();
const logsBatchSchema = z.object({
  logs: z.array(logEntrySchema).max(200),
}).strict();

export async function handleLogs(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = logsBatchSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  if (parsed.data.logs.length === 0) return { ok: true };

  const created = await db.serverLog.createManyAndReturn({
    data: parsed.data.logs.map((log) => ({ licenseId: license.id, ...log })),
  });
  for (const log of created) {
    publishLicenseEvent(license.id, "log:created", { log });
  }
  return { ok: true };
}

const base64EnvelopeField = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
const devLogsSchema = z.object({
  encryptedKey: base64EnvelopeField.min(1).max(4_096),
  iv: base64EnvelopeField.min(1).max(64),
  ciphertext: base64EnvelopeField.min(1).max(480_000),
  authTag: base64EnvelopeField.min(1).max(64),
  severityCounts: z.record(
    z.string().min(1).max(32).regex(/^[A-Za-z0-9_.:-]+$/),
    z.number().int().min(0).max(200)
  ).refine((counts) => Object.keys(counts).length <= 16),
  entryCount: z.number().int().min(1).max(200),
  scope: z.enum(["SERVER", "PLAYER"]).optional().default("SERVER"),
  playerLicense: z.string().min(1).max(256).optional(),
  playerName: z.string().min(1).max(128).optional(),
}).strict().superRefine((value, context) => {
  const severityTotal = Object.values(value.severityCounts)
    .reduce((total, count) => total + count, 0);
  if (severityTotal !== value.entryCount) {
    context.addIssue({
      code: "custom",
      path: ["severityCounts"],
      message: "severity counts must equal entryCount",
    });
  }
  const hasPlayerIdentity = Boolean(value.playerLicense && value.playerName);
  if ((value.scope === "PLAYER") !== hasPlayerIdentity) {
    context.addIssue({
      code: "custom",
      path: ["scope"],
      message: "player identity must be present exactly for PLAYER scope",
    });
  }
});

/**
 * Staff-only devlog batches (2026-07-24, user-requested). ingress.js already did the actual
 * RSA-OAEP+AES-256-GCM envelope encryption (see its own header comment for why that step lives
 * there and not in Lua) - this handler only validates the envelope shape and stores it as-is.
 * Deliberately does NOT decrypt here and does NOT publish a realtime event: unlike handleLogs,
 * this data must never reach the license owner's Panel session, and ingress-api has no reason to
 * hold the private key at all - decryption happens on demand in apps/server, gated to
 * User.isAdmin, when a Wails staffer actually opens the devlogs view. severityCounts stays
 * unencrypted specifically so a health-status computation can use it without decrypting anything.
 */
export async function handleDevLogs(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = devLogsSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  let playerId: string | undefined;
  if (parsed.data.scope === "PLAYER") {
    if (!parsed.data.playerLicense || !parsed.data.playerName) return { ok: false, error: "player_required" };
    // Player-scoped diagnostic batches may be the first reliable message we receive from a
    // connection. Upsert here rather than requiring an unrelated roster sync to have won a
    // timing race; this keeps the permanent player history and the devlog relation consistent.
    const player = await db.player.upsert({
      where: { licenseId_playerLicense: { licenseId: license.id, playerLicense: parsed.data.playerLicense } },
      create: { licenseId: license.id, playerLicense: parsed.data.playerLicense, playerName: parsed.data.playerName },
      update: { playerName: parsed.data.playerName, lastJoin: new Date() },
      select: { id: true },
    });
    playerId = player.id;
  }

  await db.devLogBatch.create({
    data: {
      licenseId: license.id,
      encryptedKey: parsed.data.encryptedKey,
      iv: parsed.data.iv,
      ciphertext: parsed.data.ciphertext,
      authTag: parsed.data.authTag,
      severityCounts: parsed.data.severityCounts,
      entryCount: parsed.data.entryCount,
      ...(parsed.data.scope === "PLAYER" ? { scope: "PLAYER", playerId } : {}),
    },
  });
  return { ok: true };
}

const blacklistSchema = z.object({
  reason: z.string().min(1).max(200),
}).strict();

/**
 * Anti-crack trigger: the FiveM server resource calls this when it detects tampering with
 * itself (native/hook checks, metatable checks, debugger-process detection - see server.lua's
 * reportServerTamper) or a player's client calls it for the same reason. Permanently bans the
 * license and drops the authenticated session - intentionally irreversible for a real customer.
 * The only exemption is DevMode, because a dev actively testing locally trips these checks
 * constantly (a debugger genuinely open, a local build that doesn't match a shipped one), and
 * that's expected rather than an attack - see blacklistUnlessDevMode's own comment.
 */
export async function handleBlacklist(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = blacklistSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const antiCrackEnforced = await blacklistUnlessDevMode(license, parsed.data.reason);
  return { ok: true, data: { antiCrackEnforced } };
}

const getUpdateSchema = z.object({
  currentVersion: z.string().min(1).max(64),
}).strict();

/**
 * Auto-updater (Batch 3 #7): the FiveM client reports its own version (read from
 * fxmanifest.lua's `version` field, see Wails/CLAUDE.md) at boot over this already-authenticated
 * socket; we compare against the latest uploaded Version+VersionBundle (see
 * apps/server/src/routes/admin.ts's bundle-upload endpoint) and hand back the signed bundle
 * as-is if it's newer — never re-signing here, the signature was produced once at upload time.
 * No version with a bundle yet, or the caller is already current -> `{ upToDate: true }`.
 * `invalid_body` is deliberately not a tamper error (see TAMPER_ERROR_CODES) — a client on an
 * old, pre-updater build simply won't send this message shape at all, and a mismatched schema
 * during a rollout is version skew, not an attack.
 */
export async function handleGetUpdate(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = getUpdateSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { id: true, version: true },
  });
  const latestRelease = latestWailsVersion(releases);

  if (!latestRelease || compareWailsVersions(latestRelease.version, parsed.data.currentVersion) <= 0) {
    return { ok: true, data: { upToDate: true } };
  }
  const latest = await db.version.findUnique({
    where: { id: latestRelease.id },
    include: { bundle: true },
  });
  if (!latest?.bundle) return { ok: true, data: { upToDate: true } };

  return {
    ok: true,
    data: {
      upToDate: false,
      bundle: {
        version: latest.version,
        files: latest.bundle.files,
        signature: latest.bundle.signature,
      },
    },
  };
}

const reportIntegrityDigestFileSchema = z.object({
  path: z.string().min(1).max(200),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
const reportIntegrityDigestSchema = z.object({
  protocol: z.literal("sha256-v1"),
  version: z.string().min(1).max(64),
  files: z.array(reportIntegrityDigestFileSchema).min(1).max(10),
}).strict();
const reportIntegrityLegacySchema = z.object({
  version: z.string().min(1).max(64),
  files: z.array(z.object({
    path: z.string().min(1).max(200),
    content: z.string().max(2_000_000),
  }).strict()).min(1).max(10),
}).strict();
const reportIntegritySchema = z.union([
  reportIntegrityDigestSchema,
  reportIntegrityLegacySchema,
]);

const LEGACY_REQUIRED_INTEGRITY_PATHS = [
  "fxmanifest.lua",
  "stuff/server/server.lua",
  "stuff/server/ingress.js",
] as const;

const TRANSPORT_V2_REQUIRED_INTEGRITY_PATHS = [
  ...LEGACY_REQUIRED_INTEGRITY_PATHS,
  "stuff/client/client.lua",
  "web/ui.html",
  // Was "web/secure-transport.js" — that file's code now lives inside ui.js (merged 2026-07-22),
  // so this entry moved with it rather than being dropped, keeping the browser-side transport
  // crypto code covered instead of silently going unchecked as a side effect of the merge.
  "web/ui.js",
] as const;

const AUTO_CLIENTLOADER_REQUIRED_INTEGRITY_PATHS = [
  ...TRANSPORT_V2_REQUIRED_INTEGRITY_PATHS,
  "stuff/clientloader/clientloader.lua",
  "stuff/shared/shared.lua",
  "stuff/shared/shared.js",
] as const;

/**
 * Blacklists on a real integrity mismatch, UNLESS the license belongs to a Wails admin/dev
 * account - an admin actively developing locally reports a mismatch on every edit (the file
 * really doesn't match the last uploaded bundle), and that's expected, not tampering. Gating on
 * License.ownerId -> User.isAdmin rather than anything client-supplied (a DEV flag in server.lua,
 * a flag in the report payload) means a cracked client can't just claim to be a dev build to
 * bypass this - the exemption is decided entirely server-side, from data the client never sees or
 * controls. Every OTHER license (i.e. every real customer) is still blacklisted exactly as before.
 */
async function exemptIntegrityForAdminOwned(
  license: License,
  reason: string
): Promise<boolean> {
  const owner = await db.user.findUnique({ where: { id: license.ownerId }, select: { isAdmin: true } });
  if (owner?.isAdmin) {
    console.warn(`[anti-crack] integrity mismatch on admin-owned license ${license.id} (not blacklisted, dev testing assumed): ${reason}`);
    publishLicenseEvent(license.id, "security:anti_crack", {
      action: "ADMIN_EXEMPTED",
      reason,
      detectedAt: new Date().toISOString(),
    });
    return true;
  }
  return false;
}

/**
 * The one escape hatch from a real anti-crack verdict is DevMode, not account role. A
 * platform admin's license is still a live installation - treating "owned by staff" as standing
 * consent made every admin-owned server permanently unenforceable, including any handed to a
 * customer. DevMode is admin-only-settable and deliberately explicit: somebody turned it on for
 * this license, so tripping the checks locally is expected. Everyone else - customer and staff
 * alike - gets the license banned, and ws.ts drops the authenticated session on the same verdict.
 *
 * This is only the mismatch path. `unavailableIntegrityReferenceVerdict` keeps the admin-owned
 * exemption, because a missing or older reference is "we cannot verify", not a crack signal.
 */
async function blacklistUnlessDevMode(license: License, reason: string): Promise<boolean> {
  const settings = toRuntimeLicenseSettings(license.settings);
  if (settings.DevMode === true) {
    console.warn(`[anti-crack] verdict suppressed on DevMode license ${license.id}: ${reason}`);
    publishLicenseEvent(license.id, "security:anti_crack", {
      // Wire value stays ADMIN_EXEMPTED: server.lua string-matches this exact verdict, so a
      // deployed fleet would fail closed into a resync loop the moment it saw a new token. The
      // condition behind the verdict changed; the protocol value did not.
      action: "ADMIN_EXEMPTED",
      reason,
      detectedAt: new Date().toISOString(),
    });
    return false;
  }
  await blacklistLicense(license.id, reason);
  return true;
}

async function unavailableIntegrityReferenceVerdict(
  license: License,
  verdict: "REFERENCE_MISSING" | "UPDATE_REQUIRED",
  reason: string,
  requiredVersion?: string
): Promise<HandlerResult> {
  if (await exemptIntegrityForAdminOwned(license, reason)) {
    return {
      ok: true,
      data: {
        verified: false,
        antiCrackEnforced: false,
        integrityVerdict: "ADMIN_EXEMPTED",
      },
    };
  }
  return {
    ok: true,
    data: {
      verified: false,
      antiCrackEnforced: false,
      integrityVerdict: verdict,
      ...(requiredVersion ? { requiredVersion } : {}),
    },
  };
}

/**
 * Anti-crack: server.lua reports SHA-256 digests for the fixed security-critical resource set at
 * boot. Expected digests are derived here from VersionBundle.files, the same immutable signed
 * reference used by the updater. A temporary legacy raw-content schema keeps backend-first rolling
 * deployment safe. Missing reference data and known older releases close the protection gate
 * without a false blacklist; only a real mismatch (or a fabricated version) becomes a verdict.
 */
const REFERENCE_DIGEST_CACHE_MAX = 4;
const referenceDigestCache = new Map<string, Map<string, string>>();

export function resetIntegrityReferenceCache(): void {
  referenceDigestCache.clear();
}

// A bundle is signed once and the signature covers its files, so the digests of one signature never
// change. Without a signature to key on nothing is cached and every report reads the bundle.
async function loadReferenceDigests(
  releaseId: string,
  probedSignature: string | null | undefined,
): Promise<Map<string, string> | null> {
  const probedKey = probedSignature ? `${releaseId}:${probedSignature}` : null;
  const cached = probedKey ? referenceDigestCache.get(probedKey) : undefined;
  if (cached) return cached;

  const release = await db.version.findUnique({
    where: { id: releaseId },
    select: { bundle: { select: { files: true, signature: true } } },
  });
  if (!release?.bundle) return null;
  const files = release.bundle.files as Array<{ path: string; contentBase64: unknown }>;
  const digests = new Map<string, string>();
  for (const file of files) {
    if (typeof file.contentBase64 !== "string") continue;
    digests.set(file.path, createHash("sha256").update(Buffer.from(file.contentBase64, "base64")).digest("hex"));
  }
  const signature = release.bundle.signature;
  if (typeof signature === "string" && signature.length > 0) {
    referenceDigestCache.set(`${releaseId}:${signature}`, digests);
    while (referenceDigestCache.size > REFERENCE_DIGEST_CACHE_MAX) {
      const oldest = referenceDigestCache.keys().next().value;
      if (oldest === undefined) break;
      referenceDigestCache.delete(oldest);
    }
  }
  return digests;
}

export async function handleReportIntegrity(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = reportIntegritySchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  // Release metadata for the whole history in one lean statement. Every boot and reconnect sends
  // this report, and a release bundle is megabytes of base64 per version: loading `bundle.files`
  // for every release made the cost of each report grow with the release history, while the
  // resource drops the socket when the verdict misses its 14s critical ack deadline
  // (ingress.js CRITICAL_ACK_TIMEOUT_MS). The one bundle this report is compared against is read
  // further down, only once the verdict depends on it. The same list still decides both "is this a
  // known release?" and which reference is currently accepted for protection, so a client-reported
  // row alone can't pin itself to a legacy/bundleless version and select a weaker path allow-list.
  const versions = await db.version.findMany({
    select: { id: true, version: true, isActive: true, bundle: { select: { id: true, signature: true } } },
  });
  const latestReference = latestWailsVersion(
    versions.filter((candidate) => candidate.isActive && candidate.bundle)
  );
  if (!latestReference) {
    return unavailableIntegrityReferenceVerdict(
      license,
      "REFERENCE_MISSING",
      "integrity reference missing: no active bundled release"
    );
  }

  const version = versions.find((candidate) => candidate.version === parsed.data.version);
  // A real client only ever reports a version string that was actually shipped (fxmanifest.lua's
  // version field, read via GetResourceMetadata - see AGENTS.md). Once a valid current reference
  // exists, a version with no matching Version row at all is fabricated and remains a real
  // anti-crack signal.
  if (!version) {
    const antiCrackEnforced = await blacklistUnlessDevMode(
      license,
      `integrity check failed: unknown version "${parsed.data.version}"`
    );
    return {
      ok: true,
      data: {
        verified: false,
        antiCrackEnforced,
        integrityVerdict: antiCrackEnforced ? "BLACKLISTED" : "ADMIN_EXEMPTED",
      },
    };
  }
  if (version.version !== latestReference.version) {
    return unavailableIntegrityReferenceVerdict(
      license,
      "UPDATE_REQUIRED",
      `integrity check requires current release ${latestReference.version}, reported ${version.version}`,
      latestReference.version
    );
  }

  // Path selection comes from the server-selected current reference, never from a client-chosen
  // legacy version string.
  const requiredIntegrityPaths: readonly string[] =
    compareWailsVersions(latestReference.version, "0.2.23") >= 0
      ? AUTO_CLIENTLOADER_REQUIRED_INTEGRITY_PATHS
      : compareWailsVersions(latestReference.version, "0.2.0") >= 0
        ? TRANSPORT_V2_REQUIRED_INTEGRITY_PATHS
        : LEGACY_REQUIRED_INTEGRITY_PATHS;

  const referenceDigests = await loadReferenceDigests(
    latestReference.id,
    latestReference.bundle?.signature,
  );
  if (!referenceDigests) {
    return unavailableIntegrityReferenceVerdict(
      license,
      "REFERENCE_MISSING",
      "integrity reference missing: no active bundled release"
    );
  }
  const reportedByPath = new Map<string, string[]>();
  for (const file of parsed.data.files) {
    const entries = reportedByPath.get(file.path) ?? [];
    entries.push("sha256" in file
      ? file.sha256
      : createHash("sha256")
          .update(file.content, "utf8")
          .digest("hex"));
    reportedByPath.set(file.path, entries);
  }

  const mismatches: string[] = [];
  for (const path of requiredIntegrityPaths) {
    const reported = reportedByPath.get(path);
    const expectedSha256 = referenceDigests.get(path);
    if (!reported || reported.length !== 1 || expectedSha256 === undefined) {
      mismatches.push(path);
      continue;
    }
    if (expectedSha256 !== reported[0]) mismatches.push(path);
  }

  // A legitimate resource reports exactly the fixed allow-list above. Unknown paths or duplicate
  // entries are included in the ban reason instead of being silently ignored.
  for (const [path, entries] of reportedByPath) {
    if (!requiredIntegrityPaths.includes(path)) {
      mismatches.push(path);
    } else if (entries.length > 1 && !mismatches.includes(path)) {
      mismatches.push(path);
    }
  }

  if (mismatches.length > 0) {
    const antiCrackEnforced = await blacklistUnlessDevMode(
      license,
      `integrity check failed: ${mismatches.join(", ")}`
    );
    return {
      ok: true,
      data: {
        verified: false,
        antiCrackEnforced,
        integrityVerdict: antiCrackEnforced ? "BLACKLISTED" : "ADMIN_EXEMPTED",
      },
    };
  }
  return {
    ok: true,
    data: {
      verified: true,
      antiCrackEnforced: false,
      integrityVerdict: "VERIFIED",
    },
  };
}

const nativeWatchChangeSchema = z.object({
  native: z.string().min(1).max(64),
  from: z.union([z.boolean(), z.number().finite(), z.string().max(512)]).nullable().optional(),
  to: z.union([z.boolean(), z.number().finite(), z.string().max(512)]),
  mismatch: z.boolean().optional(),
  mismatchDurationMs: z.number().finite().min(0).max(86_400_000).optional(),
}).strict();
const nativeWatchSchema = z.object({
  serverId: z.number().int().min(1).max(65_535),
  changes: z.array(nativeWatchChangeSchema).max(50),
  snapshot: z.boolean().optional(),
  snapshotStart: z.boolean().optional(),
}).strict();

/**
 * Wails-staff-only diagnostic feature (native value watcher, see apps/server/src/routes/admin.ts's
 * native-watch toggle) — reports a connected player's client-reported native value changes plus
 * any server/client OneSync cross-check mismatches (a lying/hooked native, logged only, never
 * banned here). `invalid_body` is deliberately not a tamper error (see TAMPER_ERROR_CODES) — this
 * is realtime-only telemetry, no DB write, so a schema mismatch during a rollout must never
 * blacklist the license.
 */
export async function handleNativeWatch(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = nativeWatchSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  const snapshot = parsed.data.snapshot === true;

  publishLicenseEvent(license.id, "player:nativeWatch", {
    serverId: parsed.data.serverId,
    changes: parsed.data.changes,
    reportedAt: new Date().toISOString(),
    ...(snapshot ? { snapshot: true, snapshotStart: parsed.data.snapshotStart === true } : {}),
  });
  return { ok: true };
}

const streamIdSchema = z.string().min(1).max(128);
const rtcAnswerSchema = z.object({
  type: z.literal("answer"),
  sdp: z.string().min(1).max(96 * 1024),
}).strict();
const rtcCandidateSchema = z.object({
  candidate: z.string().min(1).max(16_384),
  sdpMid: z.string().max(256).nullable().optional(),
  sdpMLineIndex: z.number().int().min(0).max(65_535).nullable().optional(),
  usernameFragment: z.string().max(256).nullable().optional(),
}).strict();
const webrtcClientEventSchema = z.discriminatedUnion("eventType", [
  z.object({
    eventType: z.literal("answer"),
    streamId: streamIdSchema,
    data: z.object({ streamId: streamIdSchema, answer: rtcAnswerSchema }).strict(),
  }).strict(),
  z.object({
    eventType: z.literal("ice_candidate"),
    streamId: streamIdSchema,
    data: z.object({ streamId: streamIdSchema, candidate: rtcCandidateSchema }).strict(),
  }).strict(),
  z.object({
    eventType: z.literal("stream_started"),
    streamId: streamIdSchema,
    data: z.object({ streamId: streamIdSchema }).strict(),
  }).strict(),
  z.object({
    eventType: z.literal("stream_stopped"),
    streamId: streamIdSchema,
    data: z.object({
      streamId: streamIdSchema,
      reason: z.string().min(1).max(256).optional(),
    }).strict(),
  }).strict(),
  z.object({
    eventType: z.literal("stream_error"),
    streamId: streamIdSchema,
    data: z.object({
      streamId: streamIdSchema,
      error: z.string().min(1).max(512),
    }).strict(),
  }).strict(),
]).refine((value) => value.streamId === value.data.streamId);

/**
 * FiveM -> browser leg of WebRTC signaling (the FiveM client answering a spectate request).
 * Just relays onto the normal license:{id}:events channel — same path the browser already
 * listens on for everything else (see apps/web/lib/use-live-channel.ts). The reverse leg
 * (browser -> FiveM: offer/ICE/start/stop) is a separate "downstream" channel, see ws.ts.
 */
export async function handleWebrtcClientEvent(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = webrtcClientEventSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  // publishLicenseEvent's envelope `type` is built from the validated discriminant. Every
  // event-specific `data` object is strict and the trusted outer `streamId` is spread last, so
  // neither routing field can be forged or shadowed by an unexpected client property.
  publishLicenseEvent(license.id, `webrtc:${parsed.data.eventType}`, {
    ...parsed.data.data,
    streamId: parsed.data.streamId,
  });
  return { ok: true };
}

const heartbeatWebrtcProbeRequestSchema = z.object({
  playerId: z.number().int().min(1).max(65_535),
  playerLicense: z.string().min(1).max(256),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
  // Generated by the FXServer and later matched there again before a connected signal can count.
  // This is a correlation value, not a credential, but a bounded opaque shape keeps Redis/WS
  // payloads from becoming an arbitrary-size relay.
  probeId: z.string().min(12).max(128),
}).strict();

/**
 * Server-owned request to start one short WebRTC liveness probe after a confirmed heartbeat miss.
 * Kept as a dedicated ingress message rather than an allowed `webrtcClientEvent` enum member so
 * an individual FiveM client can never forge a request that makes Panel browsers auto-spectate it.
 * The dashboard races to claim it; only the winning authorized browser starts the stream.
 */
export async function handleHeartbeatWebrtcProbeRequest(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = heartbeatWebrtcProbeRequestSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  publishLicenseEvent(license.id, "webrtc:heartbeat_liveness_probe_request", parsed.data);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Evidence uploads — a FiveM NUI keeps a small local ring buffer and sends it only when the
// server asks for a capture during a pending ban. Files are kept on ingress storage and are read
// through the authenticated Panel proxy, never exposed as a public static directory.
// ---------------------------------------------------------------------------

const EVIDENCE_PANEL_API_URL = (process.env.PANEL_API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const EVIDENCE_MAX_BYTES = 4 * 1024 * 1024;
const EVIDENCE_MAX_BASE64_CHARS = Math.ceil(EVIDENCE_MAX_BYTES / 3) * 4;
const EVIDENCE_CAPTURE_ID = EVIDENCE_CAPTURE_ID_REGEX;
const EVIDENCE_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const EVIDENCE_SHA256 = /^[a-f0-9]{64}$/;
const EVIDENCE_STARTED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// A single ban wave must not spawn an unbounded number of concurrent 4 MiB captures for one
// license. This cap bounds aggregate disk/memory pressure while still allowing a short burst.
const EVIDENCE_MAX_CONCURRENT_PER_LICENSE = 10;
const execFileAsync = promisify(execFile);

type PendingEvidenceUpload = {
  directory: string;
  clipPartPath: string;
  nextChunk: number;
  bytes: number;
  writeChain: Promise<void>;
  metadata: {
    captureId: string;
    playerId: number;
    playerName: string;
    playerLicense: string;
    detectionType: string;
    reason: string;
    mimeType: string;
    startedAt: string;
  };
};

const evidenceUploads = new Map<string, PendingEvidenceUpload>();
const gameplayProofDisabledLicenses = new Set<string>();

export function setGameplayProofEnabled(licenseId: string, enabled: boolean): void {
  if (enabled) gameplayProofDisabledLicenses.delete(licenseId);
  else gameplayProofDisabledLicenses.add(licenseId);
}

/** Read the current toggle for an already-open socket as well as the auth snapshot. Panel changes
 * are pushed live, but the DB check closes the race where a capture arrives on the old snapshot.
 * A missing field is treated as enabled for rolling-test fixtures; a real License always has the
 * non-null schema field. Query failures fail closed because evidence is optional. */
async function isGameplayProofEnabled(license: License): Promise<boolean> {
  // Keep this tolerant of older generated Prisma client types used during a rolling deploy.
  const snapshotEnabled = (license as unknown as { gameplayProofEnabled?: boolean }).gameplayProofEnabled;
  if (snapshotEnabled === false || gameplayProofDisabledLicenses.has(license.id)) return false;
  try {
    const current = await db.license.findUnique({
      where: { id: license.id },
      select: { gameplayProofEnabled: true },
    });
    if (current && typeof current.gameplayProofEnabled === "boolean") {
      setGameplayProofEnabled(license.id, current.gameplayProofEnabled);
      return current.gameplayProofEnabled;
    }
    return snapshotEnabled ?? true;
  } catch {
    return false;
  }
}

function evidenceKey(licenseId: string, captureId: string): string {
  return `${licenseId}:${captureId}`;
}

const evidenceStartSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  playerId: z.number().int().min(1).max(65_535),
  playerName: z.string().min(1).max(128),
  playerLicense: z.string().min(1).max(256),
  detectionType: z.string().min(1).max(128),
  reason: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(64),
}).strict();

const evidenceUploadSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  playerId: z.number().int().min(1).max(65_535),
  playerName: z.string().min(1).max(128),
  playerLicense: z.string().min(1).max(256),
  detectionType: z.string().min(1).max(128),
  reason: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(64),
  startedAt: z.string().min(20).max(64).regex(EVIDENCE_STARTED_AT),
  totalChunks: z.number().int().min(1).max(512),
  clipSha256: z.string().regex(EVIDENCE_SHA256),
  clipBase64: z.string().min(1).max(EVIDENCE_MAX_BASE64_CHARS).regex(EVIDENCE_BASE64),
}).strict();

type PersistedEvidenceMetadata = Omit<z.infer<typeof evidenceUploadSchema>, "clipBase64">;
const EVIDENCE_IMMUTABLE_METADATA_KEYS = [
  "captureId",
  "playerId",
  "playerName",
  "playerLicense",
  "detectionType",
  "reason",
  "mimeType",
  "startedAt",
  "totalChunks",
  "clipSha256",
] as const satisfies readonly (keyof PersistedEvidenceMetadata)[];

/** Counts captures currently tracked for this license (evidenceUploads keys are `${licenseId}:${captureId}`). */
function countActiveCaptures(licenseId: string): number {
  let count = 0;
  const prefix = `${licenseId}:`;
  for (const key of evidenceUploads.keys()) {
    if (key.startsWith(prefix)) count += 1;
  }
  return count;
}

export async function handleEvidenceStart(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = evidenceStartSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  if (!(await isGameplayProofEnabled(license))) return { ok: false, error: "gameplay_proof_disabled" };
  const key = evidenceKey(license.id, parsed.data.captureId);
  if (evidenceUploads.has(key)) return { ok: false, error: "capture_exists" };
  if (countActiveCaptures(license.id) >= EVIDENCE_MAX_CONCURRENT_PER_LICENSE) {
    return { ok: false, error: "too_many_concurrent_captures" };
  }

  const directory = path.join(EVIDENCE_STORAGE_DIR, license.id, parsed.data.captureId);
  await mkdir(path.dirname(directory), { recursive: true });
  try {
    // Atomic, cross-process collision guard. `recursive: true` would silently reopen a completed
    // capture directory and let a reused id overwrite its partial file while an old screenshot
    // task or cleanup timer still references the same path.
    await mkdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { ok: false, error: "capture_exists" };
    }
    throw error;
  }
  const clipPartPath = path.join(directory, "clip.webm.part");
  try {
    await writeFile(clipPartPath, Buffer.alloc(0), { flag: "wx" });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  const capture: PendingEvidenceUpload = {
    directory,
    clipPartPath,
    nextChunk: 0,
    bytes: 0,
    writeChain: Promise.resolve(),
    metadata: { ...parsed.data, startedAt: new Date().toISOString() },
  };
  evidenceUploads.set(key, capture);
  // Abandoned capture (client crash, dropped connection, the finalize/give-up timeout race) must
  // not leak disk space forever — this previously only cleared the in-memory bookkeeping entry
  // and left the directory + partial clip file on disk permanently. `force: true` makes this a
  // no-op if the directory was already removed by a (hypothetically) successful finalize that
  // raced this same timeout.
  const cleanupTimer = setTimeout(() => {
    // Capture ids are server-generated and should be unique, but bind cleanup to this exact
    // object anyway: a delayed timer from a finalized capture must never delete a newer upload
    // that reused the same key.
    if (evidenceUploads.get(key) !== capture) return;
    evidenceUploads.delete(key);
    rm(directory, { recursive: true, force: true }).catch((err) => {
      console.error(`Failed to clean up abandoned evidence capture ${key}`, err);
    });
  }, 60_000);
  cleanupTimer.unref();
  return { ok: true };
}

const evidenceChunkSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  chunkIndex: z.number().int().nonnegative(),
  // Matches server.lua's own chunk-size gate: ui.js's EVIDENCE_UPLOAD_CHUNK_BYTES (2KB raw,
  // shrunk 2026-07-22 to fit under Secure Transport v2's AES-GCM+envelope overhead - see ui.js)
  // base64-encodes to ~2732 chars max, chosen to stay well under FXServer's reliable-network-
  // event size ceiling once wrapped in the encrypted transport frame.
  chunkBase64: z.string().min(1).max(4_000).regex(EVIDENCE_BASE64),
}).strict();

export async function handleEvidenceChunk(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = evidenceChunkSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  if (gameplayProofDisabledLicenses.has(license.id)) return { ok: false, error: "gameplay_proof_disabled" };
  const key = evidenceKey(license.id, parsed.data.captureId);
  const capture = evidenceUploads.get(key);
  if (!capture) return { ok: false, error: "invalid_capture_state" };
  if (parsed.data.chunkIndex !== capture.nextChunk) return { ok: false, error: "invalid_capture_state" };

  const chunk = Buffer.from(parsed.data.chunkBase64, "base64");
  if (chunk.length === 0 || capture.bytes + chunk.length > EVIDENCE_MAX_BYTES) {
    return { ok: false, error: "evidence_too_large" };
  }
  capture.nextChunk += 1;
  capture.bytes += chunk.length;
  capture.writeChain = capture.writeChain.then(() => appendFile(capture.clipPartPath, chunk));
  try {
    await capture.writeChain;
  } catch {
    if (evidenceUploads.get(key) === capture) {
      evidenceUploads.delete(key);
      await rm(capture.directory, { recursive: true, force: true }).catch(() => {});
    }
    return { ok: false, error: "evidence_write_failed" };
  }
  return { ok: true };
}

const evidenceFinalizeSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  // One MiB / 2KiB chunks = 512. Keep this aligned with the client and FXServer gates.
  totalChunks: z.number().int().min(0).max(512),
}).strict();

/** Derives the ban-detail thumbnail from the clip's own first frame instead of the client
 * capturing and uploading a second client-controlled file. Evidence completion awaits the
 * bounded scheduler below, so a successful upload acknowledgement guarantees both files exist. */
class EvidenceMediaUnprocessableError extends Error {
  constructor(cause: unknown) {
    super("evidence_media_unprocessable", { cause });
    this.name = "EvidenceMediaUnprocessableError";
  }
}

function isInvalidEvidenceMediaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; stderr?: unknown; message?: unknown };
  if (candidate.code === "ENOENT" || candidate.code === "EACCES") return false;
  const diagnostic = [candidate.message, candidate.stderr]
    .filter((value): value is string => typeof value === "string")
    .join("\n");
  return /(?:EBML header parsing failed|invalid data found when processing input|could not find codec parameters|error opening input|file ended prematurely)/i
    .test(diagnostic);
}

/**
 * The resource tells the Panel where the player was put into the solo session by appending
 * `;wails-iso=<ms>` to the evidence mimeType: the milliseconds from the start of the clip to that
 * moment (pre-roll clips only; every other clip carries none and keeps its first frame). The mimeType
 * is only length-checked on every hop and never interpreted, so no protocol field was added; an older
 * Panel stores the string and ignores the parameter. Parsed strictly, because it is client-supplied.
 */
const EVIDENCE_ISOLATION_PARAMETER = /;wails-iso=(\d{1,6})$/;
const EVIDENCE_ISOLATION_MAX_MS = 30_000;

export function evidenceScreenshotOffsetMs(mimeType: unknown): number {
  if (typeof mimeType !== "string") return 0;
  const match = EVIDENCE_ISOLATION_PARAMETER.exec(mimeType);
  if (!match) return 0;
  const offsetMs = Number(match[1]);
  return Number.isSafeInteger(offsetMs) && offsetMs > 0 && offsetMs <= EVIDENCE_ISOLATION_MAX_MS
    ? offsetMs
    : 0;
}

/** The frame at the isolation moment, falling back to the first frame when the offset lies outside
 * the clip or cannot be decoded: a screenshot of the wrong second beats no screenshot at all. */
async function extractEvidenceScreenshot(
  clipPath: string,
  screenshotPath: string,
  offsetMs: number
): Promise<void> {
  if (offsetMs > 0) {
    try {
      await extractFirstFrameScreenshot(clipPath, screenshotPath, offsetMs);
      const screenshot = await stat(screenshotPath);
      if (screenshot.isFile() && screenshot.size > 0) return;
    } catch {}
    await rm(screenshotPath, { force: true }).catch(() => {});
  }
  await extractFirstFrameScreenshot(clipPath, screenshotPath, 0);
}

async function extractFirstFrameScreenshot(
  clipPath: string,
  screenshotPath: string,
  offsetMs = 0
): Promise<void> {
  // -ss after -i: accurate, and a live-recorded WebM has no cue index to seek by anyway. The
  // screenshot path has to stay the last argument.
  const seek = offsetMs > 0 ? ["-ss", (offsetMs / 1000).toFixed(3)] : [];
  try {
    await execFileAsync("ffmpeg", ["-y", "-i", clipPath, ...seek, "-frames:v", "1", "-q:v", "95", screenshotPath], {
      timeout: 10_000,
    });
  } catch (error) {
    // A disconnect-finalized WebM can legitimately end without its closing container metadata.
    // FFmpeg may still decode and write the requested first frame before returning a premature-EOF
    // exit code. That immutable frame is valid evidence; accept it instead of discarding both the
    // partial video and its already-durable ban solely because the process exit was non-zero.
    try {
      const screenshot = await stat(screenshotPath);
      if (screenshot.isFile() && screenshot.size > 0) return;
    } catch {}
    // An authenticated clip can be byte-complete and hash-correct while still being an invalid or
    // truncated WebM. Retrying those exact immutable bytes can never succeed. Mark only FFmpeg's
    // explicit input/decode diagnostics as permanent; missing binaries, timeouts and filesystem
    // failures remain retryable infrastructure errors.
    if (isInvalidEvidenceMediaError(error)) {
      throw new EvidenceMediaUnprocessableError(error);
    }
    throw error;
  }
}

async function markManifestScreenshotAvailable(directory: string): Promise<void> {
  const manifestPath = path.join(directory, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.screenshotAvailable = true;
  const temporaryPath = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(manifest, null, 2), { flag: "wx" });
    await rename(temporaryPath, manifestPath);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => {});
  }
}

export type EvidenceScreenshotJob = {
  key: string;
  directory: string;
  clipPath: string;
  screenshotPath: string;
  /** From the evidence mimeType, see evidenceScreenshotOffsetMs. Absent = first frame. */
  offsetMs?: number;
};

type QueuedEvidenceScreenshotJob = {
  job: EvidenceScreenshotJob;
  resolve: () => void;
  reject: (error: unknown) => void;
};

/** A process-global two-worker FIFO prevents outage replay from spawning one ffmpeg process per
 * persisted capture at once. Each caller receives a completion Promise: the Evidence ACK and the
 * later Ban write must not outrun screenshot.webp or expose a half-ready Panel record. */
export function createEvidenceScreenshotScheduler(
  worker: (job: EvidenceScreenshotJob) => Promise<void>
): (job: EvidenceScreenshotJob) => Promise<void> {
  const maxPendingJobs = 256;
  const pending: QueuedEvidenceScreenshotJob[] = [];
  let activeWorkers = 0;

  const drain = (): void => {
    while (activeWorkers < 2) {
      const queued = pending.shift();
      if (!queued) return;
      activeWorkers += 1;
      void Promise.resolve()
        .then(() => worker(queued.job))
        .then(queued.resolve, (error) => {
          console.error(`Evidence screenshot extraction failed for ${queued.job.key}`, error);
          queued.reject(error);
        })
        .finally(() => {
          activeWorkers -= 1;
          drain();
        });
    }
  };

  return (job) => {
    return new Promise<void>((resolve, reject) => {
      if (pending.length >= maxPendingJobs) {
        reject(new Error(`evidence_screenshot_queue_full:${job.key}`));
        return;
      }
      pending.push({ job, resolve, reject });
      drain();
    });
  };
}

const scheduleEvidenceScreenshot = createEvidenceScreenshotScheduler(async (job) => {
  await extractEvidenceScreenshot(job.clipPath, job.screenshotPath, job.offsetMs ?? 0);
  const screenshot = await readFile(job.screenshotPath);
  if (screenshot.length < 1) {
    throw new Error(`evidence_screenshot_empty:${job.key}`);
  }
  await markManifestScreenshotAvailable(job.directory);
});

type PersistedEvidenceInspection =
  | { status: "missing" }
  | { status: "conflict" }
  | { status: "match"; data: { evidenceUrl: string; evidenceHash: string; screenshotReady: true } };

function evidenceHashes(clip: Buffer): { clipSha256: string; evidenceHash: string } {
  return {
    clipSha256: createHash("sha256").update(clip).digest("hex"),
    evidenceHash: createHash("sha256")
      .update("wails-evidence-v1\0")
      .update(clip)
      .digest("hex"),
  };
}

function evidenceResponseData(
  licenseId: string,
  captureId: string,
  evidenceHash: string
): { evidenceUrl: string; evidenceHash: string; screenshotReady: true } {
  return {
    evidenceUrl: `${EVIDENCE_PANEL_API_URL}/api/licenses/${licenseId}/evidence/${captureId}`,
    evidenceHash,
    screenshotReady: true,
  };
}

/**
 * Same idempotency question as inspectPersistedEvidence, asked of the remote store.
 *
 * Reached only once the local copy is gone, which on a drive-backed host is the normal state for
 * anything already uploaded: a resource replaying the same capture after a reconnect must get the
 * original URL back instead of writing a second copy.
 *
 * The clip's bytes are not re-hashed here - only the manifest is fetched. It carries the same
 * immutable metadata plus both hashes, and it is written last, so a capture that has one was
 * verified byte for byte on the way in. Downloading megabytes to re-prove that on every retry
 * would spend the outage budget on the one path that only runs during an outage.
 */
async function inspectRemoteEvidence(
  licenseId: string,
  expectedMetadata: PersistedEvidenceMetadata,
  expectedEvidenceHash: string
): Promise<PersistedEvidenceInspection> {
  const store = getEvidenceStore();
  if (!store) return { status: "missing" };
  // A store outage must propagate: reporting "missing" here would send the resource down the
  // upload path again and duplicate a capture that is already safely stored.
  const manifestBytes = await store.get(licenseId, expectedMetadata.captureId, "manifest.json");
  if (!manifestBytes) return { status: "missing" };

  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    return { status: "conflict" };
  }
  const manifestRecord =
    manifest !== null && typeof manifest === "object" && !Array.isArray(manifest)
      ? manifest as Record<string, unknown>
      : null;
  if (
    !manifestRecord
    || EVIDENCE_IMMUTABLE_METADATA_KEYS.some((key) => manifestRecord[key] !== expectedMetadata[key])
    || manifestRecord.screenshotAvailable !== true
    || manifestRecord.evidenceHash !== expectedEvidenceHash
  ) {
    return { status: "conflict" };
  }
  return {
    status: "match",
    data: evidenceResponseData(licenseId, expectedMetadata.captureId, expectedEvidenceHash),
  };
}

async function inspectPersistedEvidence(
  licenseId: string,
  directory: string,
  expectedMetadata: PersistedEvidenceMetadata,
  expectedEvidenceHash: string
): Promise<PersistedEvidenceInspection> {
  try {
    const [clip, manifestJson, screenshot] = await Promise.all([
      readFile(path.join(directory, "clip.webm")),
      readFile(path.join(directory, "manifest.json"), "utf8"),
      readFile(path.join(directory, "screenshot.webp")),
    ]);
    const persistedHashes = evidenceHashes(clip);
    const manifest: unknown = JSON.parse(manifestJson);
    const manifestRecord =
      manifest !== null && typeof manifest === "object" && !Array.isArray(manifest)
        ? manifest as Record<string, unknown>
        : null;
    if (
      !manifestRecord
      || EVIDENCE_IMMUTABLE_METADATA_KEYS.some(
        (key) => manifestRecord[key] !== expectedMetadata[key]
      )
      || manifestRecord.videoBytes !== clip.length
      || manifestRecord.screenshotAvailable !== true
      || screenshot.length < 1
      || manifestRecord.evidenceHash !== expectedEvidenceHash
      || persistedHashes.clipSha256 !== expectedMetadata.clipSha256
      || persistedHashes.evidenceHash !== expectedEvidenceHash
    ) {
      return { status: "conflict" };
    }
    return {
      status: "match",
      data: evidenceResponseData(
        licenseId,
        expectedMetadata.captureId,
        expectedEvidenceHash
      ),
    };
  } catch (error) {
    if (error instanceof SyntaxError) return { status: "conflict" };
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try {
      await stat(directory);
      // A directory with only one file (or an old .part upload) is reserved and must never be
      // replaced by a one-shot retry using the same captureId.
      return { status: "conflict" };
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === "ENOENT") {
        return inspectRemoteEvidence(licenseId, expectedMetadata, expectedEvidenceHash);
      }
      throw statError;
    }
  }
}

/** Persist a complete locally-spooled capture in one confirmed request. A staging directory in
 * the same parent is renamed into place only after both files are complete. The final directory
 * is immutable: a retry with the same captureId succeeds only when every attribution field and
 * the clip's raw/domain-separated hashes match what is already on disk. */
export async function handleEvidenceUpload(
  license: License,
  payload: unknown
): Promise<HandlerResult> {
  const parsed = evidenceUploadSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  if (!(await isGameplayProofEnabled(license))) {
    return { ok: false, error: "gameplay_proof_disabled" };
  }

  let clip: Buffer;
  try {
    clip = Buffer.from(parsed.data.clipBase64, "base64");
  } catch {
    return { ok: false, error: "invalid_body" };
  }
  if (clip.length < 1 || clip.toString("base64") !== parsed.data.clipBase64) {
    clip.fill(0);
    return { ok: false, error: "invalid_body" };
  }
  if (clip.length > EVIDENCE_MAX_BYTES) {
    clip.fill(0);
    return { ok: false, error: "evidence_too_large" };
  }
  if (!reserveEvidenceUploadBudget(license.id, clip.length)) {
    clip.fill(0);
    return { ok: false, error: "evidence_budget_exceeded" };
  }

  const hashes = evidenceHashes(clip);
  if (hashes.clipSha256 !== parsed.data.clipSha256) {
    clip.fill(0);
    return { ok: false, error: "evidence_hash_mismatch" };
  }

  const metadata: PersistedEvidenceMetadata = {
    captureId: parsed.data.captureId,
    playerId: parsed.data.playerId,
    playerName: parsed.data.playerName,
    playerLicense: parsed.data.playerLicense,
    detectionType: parsed.data.detectionType,
    reason: parsed.data.reason,
    mimeType: parsed.data.mimeType,
    startedAt: parsed.data.startedAt,
    totalChunks: parsed.data.totalChunks,
    clipSha256: parsed.data.clipSha256,
  };
  const licenseDirectory = path.join(EVIDENCE_STORAGE_DIR, license.id);
  const directory = path.join(licenseDirectory, parsed.data.captureId);
  let stagingDirectory: string | null = null;
  try {
    await mkdir(licenseDirectory, { recursive: true });
    const existing = await inspectPersistedEvidence(
      license.id,
      directory,
      metadata,
      hashes.evidenceHash
    );
    if (existing.status === "match") return { ok: true, data: existing.data };
    if (existing.status === "conflict") return { ok: false, error: "evidence_conflict" };

    stagingDirectory = await mkdtemp(path.join(licenseDirectory, `.${parsed.data.captureId}-`));
    const clipPath = path.join(stagingDirectory, "clip.webm");
    const manifestPath = path.join(stagingDirectory, "manifest.json");
    await writeFile(clipPath, clip, { flag: "wx" });
    await writeFile(manifestPath, JSON.stringify({
      ...metadata,
      completedAt: new Date().toISOString(),
      videoBytes: clip.length,
      screenshotAvailable: false,
      evidenceHash: hashes.evidenceHash,
    }, null, 2), { flag: "wx" });

    const stagingClipPath = path.join(stagingDirectory, "clip.webm");
    const stagingScreenshotPath = path.join(stagingDirectory, "screenshot.webp");
    await scheduleEvidenceScreenshot({
      key: evidenceKey(license.id, parsed.data.captureId),
      directory: stagingDirectory,
      clipPath: stagingClipPath,
      screenshotPath: stagingScreenshotPath,
      offsetMs: evidenceScreenshotOffsetMs(parsed.data.mimeType),
    });

    try {
      await rename(stagingDirectory, directory);
      stagingDirectory = null;
      // Durable locally from here on. The remote hand-off is deliberately after this point and
      // unawaited: the resource is waiting on this ack to finalize a ban, and a third party's
      // availability must never sit in that path.
      offloadEvidenceCapture(license.id, parsed.data.captureId);
    } catch (renameError) {
      const concurrent = await inspectPersistedEvidence(
        license.id,
        directory,
        metadata,
        hashes.evidenceHash
      );
      if (concurrent.status === "match") return { ok: true, data: concurrent.data };
      if (concurrent.status === "conflict") {
        return { ok: false, error: "evidence_conflict" };
      }
      throw renameError;
    }

    return {
      ok: true,
      data: evidenceResponseData(license.id, parsed.data.captureId, hashes.evidenceHash),
    };
  } catch (error) {
    if (error instanceof EvidenceMediaUnprocessableError) {
      // `evidence_conflict` is intentionally reused for rolling-resource compatibility: deployed
      // Wails versions already classify it as a permanent evidence-only failure, remove the
      // unusable local clip, and still commit the already-durable ban without evidence.
      console.warn(
        `Rejected unprocessable evidence upload ${evidenceKey(license.id, parsed.data.captureId)}`
      );
      return { ok: false, error: "evidence_conflict" };
    }
    console.error(
      `Failed to persist evidence upload ${evidenceKey(license.id, parsed.data.captureId)}`,
      error
    );
    return { ok: false, error: "evidence_write_failed" };
  } finally {
    clip.fill(0);
    if (stagingDirectory) {
      await rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function handleEvidenceFinalize(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = evidenceFinalizeSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  if (!(await isGameplayProofEnabled(license))) return { ok: false, error: "gameplay_proof_disabled" };
  const key = evidenceKey(license.id, parsed.data.captureId);
  const capture = evidenceUploads.get(key);
  if (!capture || parsed.data.totalChunks !== capture.nextChunk) return { ok: false, error: "invalid_capture_state" };
  if (parsed.data.totalChunks === 0) {
    // A near-empty capture (e.g. a ban within the first ~30s of a session, before the client's
    // ring buffer had time to fill) is not useful evidence — finalizing it anyway would produce a
    // Ban record with a valid-looking evidenceUrl pointing at nothing. Reject and clean up rather
    // than silently accepting it as a normal successful upload.
    evidenceUploads.delete(key);
    await rm(capture.directory, { recursive: true, force: true }).catch(() => {});
    return { ok: false, error: "evidence_empty" };
  }

  try {
    await capture.writeChain;
    const clipPath = path.join(capture.directory, "clip.webm");
    const screenshotPath = path.join(capture.directory, "screenshot.webp");
    await rename(capture.clipPartPath, clipPath);

    // The video is the sole source of truth for the tamper-evidence hash — the screenshot below
    // is a Panel-UI convenience derived from it, not independently uploaded evidence.
    const evidenceHash = createHash("sha256")
      .update("wails-evidence-v1\0")
      .update(await readFile(clipPath))
      .digest("hex");

    await writeFile(path.join(capture.directory, "manifest.json"), JSON.stringify({
      ...capture.metadata,
      completedAt: new Date().toISOString(),
      videoBytes: capture.bytes,
      totalChunks: capture.nextChunk,
      screenshotAvailable: false, // flipped before this finalize operation acknowledges success
      evidenceHash,
    }, null, 2));

    const evidenceDirectory = capture.directory;
    await scheduleEvidenceScreenshot({
      key,
      directory: evidenceDirectory,
      clipPath,
      screenshotPath,
      offsetMs: evidenceScreenshotOffsetMs(capture.metadata.mimeType),
    });
    offloadEvidenceCapture(license.id, parsed.data.captureId);

    return {
      ok: true,
      data: {
        evidenceUrl: `${EVIDENCE_PANEL_API_URL}/api/licenses/${license.id}/evidence/${parsed.data.captureId}`,
        evidenceHash,
        screenshotReady: true,
      },
    };
  } catch {
    if (evidenceUploads.get(key) === capture) {
      await rm(capture.directory, { recursive: true, force: true }).catch(() => {});
    }
    return { ok: false, error: "evidence_finalize_failed" };
  } finally {
    if (evidenceUploads.get(key) === capture) evidenceUploads.delete(key);
  }
}

export function getEvidenceFilePath(licenseId: string, captureId: string, fileName: string): string | null {
  return evidenceFilePath(licenseId, captureId, fileName);
}

export function getEvidenceDirectoryPath(licenseId: string, captureId: string): string | null {
  return evidenceCaptureDirectory(licenseId, captureId);
}

// --- Event route approvals -------------------------------------------------------------------

const eventRouteSchema = z.object({
  resource: z.string().min(1).max(EVENT_ROUTE_RESOURCE_NAME_MAX),
  runtime: z.enum(["lua", "js"]),
  direction: z.enum(["OUTGOING", "HANDLER", "RPC_OUTGOING", "RPC_HANDLER"]),
  eventName: z.string().min(1).max(EVENT_ROUTE_EVENT_NAME_MAX),
  sourceFile: z.string().max(EVENT_ROUTE_SOURCE_FILE_MAX),
  sourceLine: z.number().int().min(0).max(10_000_000),
}).strict();

const proposeEventRoutesSchema = z.object({
  routes: z.array(eventRouteSchema).min(1).max(EVENT_ROUTE_PROPOSAL_MAX_BATCH),
}).strict();

/**
 * Records routes the shared instrumentation observed a resource actually use.
 *
 * These are proposals, never authorization. The observing hook runs inside the proposing
 * resource's own VM, so a resource an attacker already controls can propose whatever it likes -
 * exactly the circularity that makes a runtime-learned catalog worthless as a trust root. Nothing
 * here grants anything; a route only becomes enforceable after an owner approves it in the panel.
 *
 * Re-observing a route therefore only bumps counters. It can never move REJECTED back to PENDING,
 * which would let a resource re-ask until an owner tires of the prompt.
 */
export async function handleProposeEventRoutes(
  license: License,
  payload: unknown
): Promise<HandlerResult> {
  const parsed = proposeEventRoutesSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const now = new Date();
  let recorded = 0;
  for (const route of parsed.data.routes) {
    await db.eventRoute.upsert({
      where: {
        licenseId_resource_runtime_direction_eventName_sourceFile_sourceLine: {
          licenseId: license.id,
          resource: route.resource,
          runtime: route.runtime,
          direction: route.direction,
          eventName: route.eventName,
          sourceFile: route.sourceFile,
          sourceLine: route.sourceLine,
        },
      },
      create: {
        licenseId: license.id,
        resource: route.resource,
        runtime: route.runtime,
        direction: route.direction,
        eventName: route.eventName,
        sourceFile: route.sourceFile,
        sourceLine: route.sourceLine,
        firstSeenAt: now,
        lastSeenAt: now,
      },
      update: { observedCount: { increment: 1 }, lastSeenAt: now },
    });
    recorded += 1;
  }
  return { ok: true, data: { recorded } };
}

/**
 * Hands back the owner-approved routes plus the resources switched to strict enforcement.
 *
 * Deliberately its own message instead of a field on the policy snapshot: the resource validates
 * runtimeSettings fail-closed on unknown keys and on key count, so an additive policy field would
 * make every already-deployed resource reject the whole snapshot and close its protection gate.
 * An older resource simply never calls this and is unaffected.
 */
export async function handleGetEventRoutes(license: License): Promise<HandlerResult> {
  const [row, approved, strict] = await Promise.all([
    db.license.findUnique({
      where: { id: license.id },
      select: { eventRoutesRevision: true },
    }),
    db.eventRoute.findMany({
      where: { licenseId: license.id, status: "APPROVED" },
      select: {
        resource: true,
        runtime: true,
        direction: true,
        eventName: true,
        sourceFile: true,
        sourceLine: true,
      },
      orderBy: [{ resource: "asc" }, { eventName: "asc" }],
      take: EVENT_ROUTE_APPROVED_MAX,
    }),
    db.eventRouteStrictResource.findMany({
      where: { licenseId: license.id },
      select: { resource: true },
      orderBy: { resource: "asc" },
    }),
  ]);
  if (!row) return { ok: false, error: "license_not_found" };

  const snapshot: EventRoutesSnapshot = {
    revision: row.eventRoutesRevision,
    approved: approved.map((route) => ({
      resource: route.resource,
      runtime: route.runtime as "lua" | "js",
      direction: route.direction,
      eventName: route.eventName,
      sourceFile: route.sourceFile,
      sourceLine: route.sourceLine,
    })),
    // A resource with no approved routes yet must not be handed strict enforcement: it would
    // block every route it has, so drop it from the list rather than trusting the owner to
    // sequence the two decisions correctly.
    strictResources: strict
      .map((entry) => entry.resource)
      .filter((resource) => approved.some((route) => route.resource === resource)),
  };
  return { ok: true, data: snapshot };
}

