import { z } from "zod";
import Redis from "ioredis";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { db, type License } from "@wails/database";
import {
  compareWailsVersions,
  EVIDENCE_CAPTURE_ID_REGEX,
  EVIDENCE_FILE_NAMES,
  latestWailsVersion,
} from "@wails/types";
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

/** Unsupported message types and schema errors are legitimate during a rolling deploy when a
 * newer resource reaches an older ingress image. Permanent bans require a stronger, unambiguous
 * signal; malformed JSON is handled separately in ws.ts. */
export const TAMPER_ERROR_CODES = new Set<string>(["integrity_invalid_body"]);

export function isTamperError(errorCode: string): boolean {
  return TAMPER_ERROR_CODES.has(errorCode);
}

/**
 * Single choke point for permanently blacklisting a license over an anti-crack trigger — called
 * both by the client's own self-report (handleBlacklist below) and by ws.ts's server-side
 * detections (malformed frame, session-token replay, IP mismatch). Kept
 * here rather than duplicated per call site so every trigger produces the identical DB write and
 * log line.
 */
export async function blacklistLicense(licenseId: string, reason: string): Promise<void> {
  await db.license.update({
    where: { id: licenseId },
    data: { isBanned: true, banReason: `Anti-Crack: ${reason}` },
  });
  console.warn(`[anti-crack] license ${licenseId} blacklisted: ${reason}`);
}

const heartbeatSchema = z.object({
  isOnline: z.boolean(),
  playerCount: z.number().int().min(0),
  maxSlots: z.number().int().min(1),
  version: z.string().trim().min(1).max(50),
});

export async function handleHeartbeat(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = heartbeatSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  const info = await db.serverInfo.upsert({
    where: { licenseId: license.id },
    create: { licenseId: license.id, ...parsed.data, lastActiveAt: new Date() },
    update: { ...parsed.data, lastActiveAt: new Date() },
  });

  publishLicenseEvent(license.id, "server:heartbeat", { info });
  return { ok: true };
}

const healthReportSchema = z.object({
  version: z.string().min(1).max(50),
  checks: z.record(z.string(), z.boolean()),
});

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

  await db.serverInfo.upsert({
    where: { licenseId: license.id },
    create: { licenseId: license.id, version: parsed.data.version, health: parsed.data.checks, lastActiveAt: new Date() },
    update: { version: parsed.data.version, health: parsed.data.checks, lastActiveAt: new Date() },
  });

  publishLicenseEvent(license.id, "server:health", {
    version: parsed.data.version,
    checks: parsed.data.checks,
    reportedAt: new Date().toISOString(),
  });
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
  speed: z.number().optional(),
  weapon: z.string().optional(),
  ammo: z.number().optional(),
  vehicle: z.object({ model: z.string().optional(), speed: z.number().optional(), health: z.number().optional() }).optional(),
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
  publishLicenseEvent(license.id, "players:live", { players: parsed.data.players });
  return { ok: true };
}

const reportBanSchema = z.object({
  playerLicense: z.string().min(1),
  playerName: z.string().min(1),
  identifiers: z.array(identifierSchema),
  reason: z.string().min(1),
  detectionType: z.string().min(1),
  evidenceUrl: z.string().url().optional(),
  ruleVersion: z.string().trim().min(1).max(64).optional(),
  evidenceHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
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
      ruleVersion: data.ruleVersion,
      evidenceHash: data.evidenceHash,
      appealDiscordUrl: license.appealDiscordUrl,
      bannedBy: "Wails Anticheat",
    },
    include: { player: { include: { identifiers: true } } },
  });

  publishLicenseEvent(license.id, "ban:created", { ban });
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
    publishLicenseEvent(license.id, "log:created", { log });
  }
  return { ok: true };
}

const blacklistSchema = z.object({ reason: z.string().min(1).max(200) });

/**
 * Anti-crack trigger: the FiveM server resource calls this when it detects tampering with
 * itself (native/hook checks, metatable checks, debugger-process detection - see server.lua's
 * reportServerTamper) or a player's client calls it for the same reason. Permanently bans the
 * license - intentionally irreversible for a real customer. Same admin-owned exemption as
 * handleReportIntegrity: an admin/dev actively testing locally trips these checks constantly
 * (a debugger genuinely open, a local environment that doesn't perfectly match a shipped build),
 * and that's expected, not an attack - see blacklistUnlessAdminOwned's own comment.
 */
export async function handleBlacklist(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = blacklistSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };

  await blacklistUnlessAdminOwned(license, parsed.data.reason);
  return { ok: true };
}

const getUpdateSchema = z.object({ currentVersion: z.string().min(1) });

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
    where: { bundle: { isNot: null } },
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

const reportIntegrityFileSchema = z.object({
  path: z.string().min(1).max(200),
  content: z.string().max(12_000_000),
});
const reportIntegritySchema = z.object({
  version: z.string().min(1).max(50),
  files: z.array(reportIntegrityFileSchema).min(1).max(10),
});

const REQUIRED_INTEGRITY_PATHS = [
  "fxmanifest.lua",
  "stuff/client/client.lua",
  "stuff/server/server.lua",
  "stuff/server/ingress.js",
  "web/ui.html",
  "web/ui.js",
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
async function blacklistUnlessAdminOwned(license: License, reason: string): Promise<boolean> {
  const owner = await db.user.findUnique({ where: { id: license.ownerId }, select: { isAdmin: true } });
  if (owner?.isAdmin) {
    console.warn(`[anti-crack] integrity mismatch on admin-owned license ${license.id} (not blacklisted, dev testing assumed): ${reason}`);
    return true;
  }
  await blacklistLicense(license.id, reason);
  return false;
}

/**
 * Anti-crack: server.lua reports the raw content of a fixed set of security-critical resource
 * files (fxmanifest.lua, server.lua, ingress.js — see Wails/CLAUDE.md) at boot; compared here
 * directly against VersionBundle.files, the same signed reference the auto-updater already
 * stores for that exact version — no new table, no signature re-verification needed since the
 * comparison is against our own DB, not client-supplied trust. Missing reference data fails
 * closed; an admin-owned development license is the only server-side exemption.
 */
export async function handleReportIntegrity(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = reportIntegritySchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "integrity_invalid_body" };

  const version = await db.version.findUnique({
    where: { version: parsed.data.version },
    include: { bundle: true },
  });
  // A real client only ever reports a version string that was actually shipped (fxmanifest.lua's
  // version field, read via GetResourceMetadata - see Wails/CLAUDE.md). A version with no matching
  // Version row at all isn't "an old pre-bundle release" (the legitimate reason to skip below) -
  // it's fabricated, and a cracked client reporting one is the whole bypass this check exists to
  // catch: previously *any* unmatched version string (including a made-up one) silently skipped
  // the check forever, so a compromised client just had to lie about its version to never be
  // checked again.
  if (!version) {
    const exempt = await blacklistUnlessAdminOwned(license, `integrity check failed: unknown version "${parsed.data.version}"`);
    return { ok: true, data: { verified: false, ...(exempt ? { exempt: true } : {}) } };
  }
  if (!version.bundle) {
    const exempt = await blacklistUnlessAdminOwned(license, `integrity check failed: version "${parsed.data.version}" has no signed bundle`);
    return { ok: true, data: { verified: false, ...(exempt ? { exempt: true } : {}) } };
  }

  const reference = version.bundle.files as Array<{ path: string; contentBase64: string }>;
  const referenceByPath = new Map(reference.map((f) => [f.path, f.contentBase64]));
  const reportedByPath = new Map<string, string[]>();
  for (const file of parsed.data.files) {
    const entries = reportedByPath.get(file.path) ?? [];
    entries.push(file.content);
    reportedByPath.set(file.path, entries);
  }

  const mismatches: string[] = [];
  for (const path of REQUIRED_INTEGRITY_PATHS) {
    const reported = reportedByPath.get(path);
    const expectedBase64 = referenceByPath.get(path);
    if (!reported || reported.length !== 1 || expectedBase64 === undefined) {
      mismatches.push(path);
      continue;
    }
    const actualBase64 = Buffer.from(reported[0]!, "utf8").toString("base64");
    if (expectedBase64 !== actualBase64) mismatches.push(path);
  }

  // A legitimate resource reports exactly the fixed allow-list above. Unknown paths or duplicate
  // entries are included in the ban reason instead of being silently ignored.
  for (const [path, entries] of reportedByPath) {
    if (!REQUIRED_INTEGRITY_PATHS.includes(path as (typeof REQUIRED_INTEGRITY_PATHS)[number])) {
      mismatches.push(path);
    } else if (entries.length > 1 && !mismatches.includes(path)) {
      mismatches.push(path);
    }
  }

  if (mismatches.length > 0) {
    const exempt = await blacklistUnlessAdminOwned(license, `integrity check failed: ${mismatches.join(", ")}`);
    return { ok: true, data: { verified: false, ...(exempt ? { exempt: true } : {}) } };
  }
  return { ok: true, data: { verified: true } };
}

const nativeWatchChangeSchema = z.object({
  native: z.string().min(1).max(64),
  from: z.union([z.boolean(), z.number(), z.string()]).nullable().optional(),
  to: z.union([z.boolean(), z.number(), z.string()]),
  mismatch: z.boolean().optional(),
  mismatchDurationMs: z.number().optional(),
});
const nativeWatchSchema = z.object({
  serverId: z.number().int(),
  changes: z.array(nativeWatchChangeSchema).max(50),
});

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

  publishLicenseEvent(license.id, "player:nativeWatch", {
    serverId: parsed.data.serverId,
    changes: parsed.data.changes,
    reportedAt: new Date().toISOString(),
  });
  return { ok: true };
}

const webrtcStreamIdSchema = z.string().uuid();
const webrtcCandidateSchema = z
  .object({
    candidate: z.string().max(8192),
    sdpMLineIndex: z.number().int().min(0).max(65535).nullable().optional(),
    sdpMid: z.string().max(256).nullable().optional(),
    usernameFragment: z.string().max(256).nullable().optional(),
  })
  .strict();
const webrtcClientEventSchema = z.discriminatedUnion("eventType", [
  z
    .object({
      eventType: z.literal("answer"),
      streamId: webrtcStreamIdSchema,
      data: z
        .object({
          streamId: webrtcStreamIdSchema,
          answer: z.object({ type: z.literal("answer"), sdp: z.string().min(1).max(60000) }).strict(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      eventType: z.literal("ice_candidate"),
      streamId: webrtcStreamIdSchema,
      data: z.object({ streamId: webrtcStreamIdSchema, candidate: webrtcCandidateSchema }).strict(),
    })
    .strict(),
  z
    .object({
      eventType: z.literal("stream_started"),
      streamId: webrtcStreamIdSchema,
      data: z.object({ streamId: webrtcStreamIdSchema }).strict(),
    })
    .strict(),
  z
    .object({
      eventType: z.literal("stream_stopped"),
      streamId: webrtcStreamIdSchema,
      data: z.object({ streamId: webrtcStreamIdSchema, reason: z.string().max(128).optional() }).strict(),
    })
    .strict(),
  z
    .object({
      eventType: z.literal("stream_error"),
      streamId: webrtcStreamIdSchema,
      data: z.object({ streamId: webrtcStreamIdSchema, error: z.string().min(1).max(256) }).strict(),
    })
    .strict(),
]);

/**
 * FiveM -> browser leg of WebRTC signaling (the FiveM client answering a spectate request).
 * Just relays onto the normal license:{id}:events channel — same path the browser already
 * listens on for everything else (see apps/web/lib/use-live-channel.ts). The reverse leg
 * (browser -> FiveM: offer/ICE/start/stop) is a separate "downstream" channel, see ws.ts.
 */
export async function handleWebrtcClientEvent(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = webrtcClientEventSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  if (parsed.data.data.streamId !== parsed.data.streamId) return { ok: false, error: "invalid_body" };
  if (parsed.data.eventType === "stream_stopped" || parsed.data.eventType === "stream_error") {
    const key = `license:${license.id}:webrtc-stream:${parsed.data.streamId}`;
    const authorization = await redis.get(key);
    await redis.del(key);
    if (authorization) {
      try {
        const record = JSON.parse(authorization) as { playerId?: unknown };
        if (typeof record.playerId === "number" && Number.isInteger(record.playerId)) {
          await redis.zrem(`license:${license.id}:webrtc-streams:${record.playerId}`, parsed.data.streamId);
        }
      } catch {
        // Corrupt/expired authorization is already removed above; the sorted-set TTL is the fallback cleanup.
      }
    }
  }

  // Both routing slots and the event-specific payload were already normalized by server.lua and
  // are revalidated here. Strict schemas prevent a compromised client from smuggling unrelated
  // realtime fields through the WebRTC channel.
  publishLicenseEvent(license.id, `webrtc:${parsed.data.eventType}`, {
    ...parsed.data.data,
    streamId: parsed.data.streamId,
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Evidence uploads — a FiveM NUI keeps a small local ring buffer and sends it only when the
// server asks for a capture during a pending ban. Files are kept on ingress storage and are read
// through the authenticated Panel proxy, never exposed as a public static directory.
// ---------------------------------------------------------------------------

const EVIDENCE_STORAGE_DIR = path.resolve(process.env.EVIDENCE_STORAGE_DIR ?? path.join(process.cwd(), "data", "evidence"));
const EVIDENCE_PANEL_API_URL = (process.env.PANEL_API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const EVIDENCE_MAX_BYTES = 8 * 1024 * 1024;
const EVIDENCE_CAPTURE_ID = EVIDENCE_CAPTURE_ID_REGEX;
const EVIDENCE_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const EVIDENCE_FILES = new Set<string>(EVIDENCE_FILE_NAMES);
// No aggregate cap existed before — a single ban wave hitting many players at once could spawn
// unbounded concurrent up-to-8MB captures for one license. Small enough to bound worst-case disk/
// memory use, generous enough that legitimate simultaneous bans (rare) aren't rejected.
const EVIDENCE_MAX_CONCURRENT_PER_LICENSE = 10;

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

function evidenceKey(licenseId: string, captureId: string): string {
  return `${licenseId}:${captureId}`;
}

const evidenceStartSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  playerId: z.number().int().nonnegative(),
  playerName: z.string().min(1).max(128),
  playerLicense: z.string().min(1).max(256),
  detectionType: z.string().min(1).max(128),
  reason: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(64),
});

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
  const key = evidenceKey(license.id, parsed.data.captureId);
  if (evidenceUploads.has(key)) return { ok: false, error: "capture_exists" };
  if (countActiveCaptures(license.id) >= EVIDENCE_MAX_CONCURRENT_PER_LICENSE) {
    return { ok: false, error: "too_many_concurrent_captures" };
  }

  const directory = path.join(EVIDENCE_STORAGE_DIR, license.id, parsed.data.captureId);
  const clipPartPath = path.join(directory, "clip.webm.part");
  const initialization = mkdir(directory, { recursive: true })
    .then(() => writeFile(clipPartPath, Buffer.alloc(0)));
  const capture: PendingEvidenceUpload = {
    directory,
    clipPartPath,
    nextChunk: 0,
    bytes: 0,
    writeChain: initialization,
    metadata: { ...parsed.data, startedAt: new Date().toISOString() },
  };

  // Reserve the capture id and per-license slot before awaiting filesystem I/O. Otherwise two
  // concurrent start frames can both pass the checks above and initialize the same upload.
  evidenceUploads.set(key, capture);
  try {
    await initialization;
  } catch {
    if (evidenceUploads.get(key) === capture) evidenceUploads.delete(key);
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    return { ok: false, error: "evidence_write_failed" };
  }
  // Abandoned capture (client crash, dropped connection, the finalize/give-up timeout race) must
  // not leak disk space forever — this previously only cleared the in-memory bookkeeping entry
  // and left the directory + partial clip file on disk permanently. `force: true` makes this a
  // no-op if the directory was already removed by a (hypothetically) successful finalize that
  // raced this same timeout.
  setTimeout(() => {
    if (!evidenceUploads.delete(key)) return;
    rm(directory, { recursive: true, force: true }).catch((err) => {
      console.error(`Failed to clean up abandoned evidence capture ${key}`, err);
    });
  }, 60_000);
  return { ok: true };
}

const evidenceChunkSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  chunkIndex: z.number().int().nonnegative(),
  // Matches server.lua's own chunk-size gate: ui.js's EVIDENCE_UPLOAD_CHUNK_BYTES (4KB raw)
  // base64-encodes to ~5464 chars max, chosen to stay well under FXServer's reliable-network-
  // event size ceiling (the previous 18KB/25000 pairing was already over it, kicking the player
  // on the first chunk of every capture before anything ever reached here).
  chunkBase64: z.string().min(1).max(8_000).regex(EVIDENCE_BASE64),
});

export async function handleEvidenceChunk(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = evidenceChunkSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  const key = evidenceKey(license.id, parsed.data.captureId);
  const capture = evidenceUploads.get(key);
  if (!capture || parsed.data.chunkIndex !== capture.nextChunk) return { ok: false, error: "invalid_capture_state" };

  const chunk = Buffer.from(parsed.data.chunkBase64, "base64");
  if (chunk.length === 0 || capture.bytes + chunk.length > EVIDENCE_MAX_BYTES) return { ok: false, error: "evidence_too_large" };
  capture.nextChunk += 1;
  capture.bytes += chunk.length;
  capture.writeChain = capture.writeChain.then(() => appendFile(capture.clipPartPath, chunk));
  try {
    await capture.writeChain;
  } catch {
    evidenceUploads.delete(key);
    return { ok: false, error: "evidence_write_failed" };
  }
  return { ok: true };
}

const evidenceFinalizeSchema = z.object({
  captureId: z.string().regex(EVIDENCE_CAPTURE_ID),
  // 8MB EVIDENCE_MAX_BYTES / 4KB chunks = 2048 max (see evidenceChunkSchema's comment); 2100
  // leaves a small margin, matching server.lua's totalChunks gate.
  totalChunks: z.number().int().min(0).max(2100),
  // The screenshot is a single downscaled 160x90 WebP thumbnail at quality 0.65 (ui.js's
  // canvasScreenshotBase64) - the original full-resolution screenshot (with a 30000/550000-char
  // ceiling) was still large enough, bundled with totalChunks/mimeType/captureId in the same
  // finalize event, to silently hit the same reliable-network-event overflow the chunk-size fix
  // addressed - this is what was actually dropping every capture's evidence even after chunking
  // worked, invisibly (client.lua's NUI callback acks success unconditionally either way, and a
  // dropped event leaves no server-side trace since it never arrives). Matches server.lua's own
  // screenshotBase64 gate.
  screenshotBase64: z.string().max(8_000).regex(EVIDENCE_BASE64),
});

export async function handleEvidenceFinalize(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = evidenceFinalizeSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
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
    await rename(capture.clipPartPath, clipPath);
    const screenshot = parsed.data.screenshotBase64 ? Buffer.from(parsed.data.screenshotBase64, "base64") : Buffer.alloc(0);
    if (screenshot.length > 0) await writeFile(path.join(capture.directory, "screenshot.webp"), screenshot);
    const evidenceHash = createHash("sha256")
      .update("wails-evidence-v1\0")
      .update(await readFile(clipPath))
      .update("\0")
      .update(screenshot)
      .digest("hex");
    await writeFile(path.join(capture.directory, "manifest.json"), JSON.stringify({
      ...capture.metadata,
      completedAt: new Date().toISOString(),
      videoBytes: capture.bytes,
      totalChunks: capture.nextChunk,
      screenshotAvailable: screenshot.length > 0,
      evidenceHash,
    }, null, 2));

    return {
      ok: true,
      data: {
        evidenceUrl: `${EVIDENCE_PANEL_API_URL}/api/licenses/${license.id}/evidence/${parsed.data.captureId}`,
        evidenceHash,
      },
    };
  } catch {
    return { ok: false, error: "evidence_finalize_failed" };
  } finally {
    evidenceUploads.delete(key);
  }
}

export function getEvidenceFilePath(licenseId: string, captureId: string, fileName: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(licenseId) || !EVIDENCE_CAPTURE_ID.test(captureId) || !EVIDENCE_FILES.has(fileName)) return null;
  return path.join(EVIDENCE_STORAGE_DIR, licenseId, captureId, fileName);
}
