import Redis from "ioredis";
import { z } from "zod";
import { db, type License } from "@wails/database";
import {
  GLOBE_RECENT_JOIN_WINDOW_MS,
  globeGeoKey,
  globeJoinsKey,
  globeVpnKey,
  hasPermission,
  INGAME_BAN_REASON_MAX,
  INGAME_BANS_LIMIT,
  INGAME_GLOBE_PLAYER_LIMIT,
  INGAME_HISTORY_LIMIT,
  INGAME_LOG_MESSAGE_MAX,
  INGAME_LOGS_LIMIT,
  INGAME_LOOKUP_IDENTIFIER_LIMIT,
  INGAME_LOOKUP_LIMIT,
  INGAME_LOOKUP_QUERY_MAX,
  INGAME_LOOKUP_QUERY_MIN,
  INGAME_MAX_ADMINS,
  INGAME_STATS_DAYS,
  INGAME_TURN_KEY,
  ingameAvatar,
  isCountryCode,
  isIngameVisibleIdentifier,
  truncateUtf8Bytes,
  type IngameAdmin,
  type IngameBan,
  type IngameGlobePlayer,
  type IngameHistoryPlayer,
  type IngameLog,
  type IngameLookupPlayer,
  type IngameStats,
  type Permission,
} from "@wails/types";

type HandlerResult = { ok: true; data: unknown } | { ok: false; error: string };

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

const DISCORD_ID = /^\d{15,21}$/;
const DAY_MS = 86_400_000;

const querySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("admins") }).strict(),
  z.object({
    kind: z.literal("lookup"),
    query: z.string().trim().min(INGAME_LOOKUP_QUERY_MIN).max(INGAME_LOOKUP_QUERY_MAX),
  }).strict(),
  z.object({
    kind: z.literal("history"),
    query: z.string().trim().max(INGAME_LOOKUP_QUERY_MAX).optional(),
  }).strict(),
  z.object({
    kind: z.literal("logs"),
    severity: z.enum(["all", "info", "warning", "detection", "critical"]).optional(),
  }).strict(),
  z.object({
    kind: z.literal("bans"),
    query: z.string().trim().max(INGAME_LOOKUP_QUERY_MAX).optional(),
  }).strict(),
  z.object({ kind: z.literal("globe") }).strict(),
  z.object({ kind: z.literal("stats") }).strict(),
  z.object({ kind: z.literal("turn") }).strict(),
]);

function clip(value: string, maxBytes: number): string {
  return truncateUtf8Bytes(value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim(), maxBytes);
}

/** Who may open the in-game panel: the owner, plus every member with INGAME_PANEL whose account is
 * not banned. Matched in game by the `discord:` identifier, so a member without a Discord ID is
 * skipped. The resource re-checks each action against this list; this is only the source of it. */
async function loadAdmins(license: License): Promise<IngameAdmin[]> {
  const [owner, ownerAccount, members] = await Promise.all([
    db.user.findUnique({
      where: { id: license.ownerId },
      select: { username: true, name: true, image: true, isBanned: true },
    }),
    db.account.findFirst({ where: { userId: license.ownerId, providerId: "discord" }, select: { accountId: true } }),
    db.member.findMany({
      where: { licenseId: license.id, permissions: { has: "INGAME_PANEL" } },
      select: {
        discordId: true,
        displayName: true,
        permissions: true,
        user: {
          select: {
            username: true,
            image: true,
            isBanned: true,
            accounts: { where: { providerId: "discord" }, select: { accountId: true }, take: 1 },
          },
        },
      },
      orderBy: { addedAt: "asc" },
      take: INGAME_MAX_ADMINS,
    }),
  ]);

  const admins = new Map<string, IngameAdmin>();
  if (owner && !owner.isBanned && ownerAccount && DISCORD_ID.test(ownerAccount.accountId)) {
    // Name and picture as the Panel sidebar shows them: the username and User.image.
    admins.set(ownerAccount.accountId, {
      discordId: ownerAccount.accountId,
      name: clip(owner.username || owner.name?.trim() || "", 64) || "Owner",
      avatar: ingameAvatar(owner.image),
      bans: true,
      reasons: true,
    });
  }
  for (const member of members) {
    if (member.user?.isBanned) continue;
    const discordId = member.discordId ?? member.user?.accounts[0]?.accountId ?? null;
    if (!discordId || !DISCORD_ID.test(discordId) || admins.has(discordId)) continue;
    const permissions = member.permissions as Permission[];
    if (!hasPermission(permissions, "INGAME_PANEL")) continue;
    admins.set(discordId, {
      discordId,
      name: clip(member.user?.username || member.displayName, 64) || "Admin",
      avatar: ingameAvatar(member.user?.image),
      bans: hasPermission(permissions, "MANAGE_BANS"),
      reasons: hasPermission(permissions, "MANAGE_ADMINS"),
    });
  }
  return [...admins.values()].slice(0, INGAME_MAX_ADMINS);
}

async function lookupPlayers(license: License, query: string): Promise<IngameLookupPlayer[]> {
  const players = await db.player.findMany({
    where: {
      licenseId: license.id,
      OR: [
        { playerName: { contains: query, mode: "insensitive" } },
        { identifiers: { some: { value: { contains: query, mode: "insensitive" } } } },
      ],
    },
    include: {
      identifiers: { orderBy: { lastSeenAt: "desc" }, take: INGAME_LOOKUP_IDENTIFIER_LIMIT * 2 },
      bans: {
        select: { detectionType: true, bannedAt: true, revokedAt: true, expiresAt: true },
        orderBy: { bannedAt: "desc" },
        take: 10,
      },
    },
    orderBy: { lastJoin: "desc" },
    take: INGAME_LOOKUP_LIMIT,
  });
  const notes = players.length === 0
    ? []
    : await db.playerNote.findMany({
        where: { licenseId: license.id, playerLicense: { in: players.map((player) => player.playerLicense) } },
        select: { playerLicense: true, text: true },
      });
  const noteByLicense = new Map(notes.map((note) => [note.playerLicense, note.text]));
  const now = Date.now();
  return players.map((player) => ({
    name: clip(player.playerName, 64),
    license: player.playerLicense,
    identifiers: player.identifiers
      .filter((identifier) => isIngameVisibleIdentifier(identifier.type))
      .slice(0, INGAME_LOOKUP_IDENTIFIER_LIMIT)
      .map((identifier) => ({ type: identifier.type, value: clip(identifier.value, 128) })),
    firstJoin: player.firstJoin.toISOString(),
    lastJoin: player.lastJoin.toISOString(),
    playTimeMinutes: Math.floor(player.playTimeSeconds / 60),
    bans: player.bans.map((ban) => ({
      detectionType: clip(ban.detectionType, 64),
      bannedAt: ban.bannedAt.toISOString(),
      active: ban.revokedAt === null && (ban.expiresAt === null || ban.expiresAt.getTime() > now),
    })),
    note: noteByLicense.has(player.playerLicense) ? clip(noteByLicense.get(player.playerLicense)!, 256) : null,
  }));
}

async function loadHistory(license: License, query: string | undefined): Promise<IngameHistoryPlayer[]> {
  const now = new Date();
  const players = await db.player.findMany({
    where: {
      licenseId: license.id,
      ...(query
        ? {
            OR: [
              { playerName: { contains: query, mode: "insensitive" as const } },
              { identifiers: { some: { value: { contains: query, mode: "insensitive" as const } } } },
            ],
          }
        : {}),
    },
    select: {
      playerName: true,
      playerLicense: true,
      playTimeSeconds: true,
      firstJoin: true,
      lastJoin: true,
      bans: {
        where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { id: true },
        take: 1,
      },
    },
    orderBy: { lastJoin: "desc" },
    take: INGAME_HISTORY_LIMIT,
  });
  return players.map((player) => ({
    name: clip(player.playerName, 64),
    license: player.playerLicense,
    playTimeMinutes: Math.floor(player.playTimeSeconds / 60),
    firstJoin: player.firstJoin.toISOString(),
    lastJoin: player.lastJoin.toISOString(),
    banned: player.bans.length > 0,
  }));
}

async function loadLogs(license: License, severity: string | undefined): Promise<IngameLog[]> {
  const logs = await db.serverLog.findMany({
    where: {
      licenseId: license.id,
      ...(severity && severity !== "all" ? { severity: severity as "info" } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: INGAME_LOGS_LIMIT,
  });
  return logs.map((log) => ({
    severity: log.severity,
    category: clip(log.category, 64),
    message: clip(log.message, INGAME_LOG_MESSAGE_MAX),
    playerName: log.playerName ? clip(log.playerName, 64) : null,
    at: log.createdAt.toISOString(),
  }));
}

async function loadBans(license: License, query: string | undefined): Promise<{ bans: IngameBan[]; active: number }> {
  const now = new Date();
  const active = { licenseId: license.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  const [bans, count] = await Promise.all([
    db.ban.findMany({
      where: {
        ...active,
        ...(query
          ? {
              AND: [{
                OR: [
                  { player: { playerName: { contains: query, mode: "insensitive" as const } } },
                  { detectionType: { contains: query, mode: "insensitive" as const } },
                  { reason: { contains: query, mode: "insensitive" as const } },
                ],
              }],
            }
          : {}),
      },
      include: { player: { select: { playerName: true, playerLicense: true } }, identifiers: true },
      orderBy: { bannedAt: "desc" },
      take: INGAME_BANS_LIMIT,
    }),
    db.ban.count({ where: active }),
  ]);
  return {
    active: count,
    bans: bans.map((ban) => ({
      id: ban.id,
      playerName: clip(ban.player.playerName, 64),
      playerLicense: ban.player.playerLicense,
      detectionType: clip(ban.detectionType, 64),
      // The resource drops this again for an admin without the reasons flag.
      reason: clip(ban.reason, INGAME_BAN_REASON_MAX),
      bannedBy: ban.bannedBy ? clip(ban.bannedBy, 64) : null,
      bannedAt: ban.bannedAt.toISOString(),
      expiresAt: ban.expiresAt?.toISOString() ?? null,
      evidence: Boolean(ban.evidenceUrl),
      identifiers: ban.identifiers
        .filter((identifier) => isIngameVisibleIdentifier(identifier.type))
        .slice(0, 12)
        .map((identifier) => ({ type: identifier.type, value: clip(identifier.value, 128) })),
    })),
  };
}

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** The blurred join locations the Panel's Globe page shows, never an IP and never an exact position. */
async function loadGlobe(license: License): Promise<{ players: IngameGlobePlayer[]; joins24h: number }> {
  const now = Date.now();
  const [rosterRaw, joinMembers, joins24h] = await Promise.all([
    redis.get(`license:${license.id}:live-players`),
    redis.zrangebyscore(globeJoinsKey(license.id), now - GLOBE_RECENT_JOIN_WINDOW_MS, "+inf", "WITHSCORES"),
    db.playerSession.count({ where: { licenseId: license.id, joinedAt: { gte: new Date(now - DAY_MS) } } }),
  ]);
  const roster = parseJson<Array<{ license?: unknown; name?: unknown; id?: unknown }>>(rosterRaw) ?? [];
  const online = new Map<string, { name: string; id: number }>();
  for (const player of Array.isArray(roster) ? roster : []) {
    if (typeof player.license === "string" && typeof player.name === "string" && typeof player.id === "number") {
      online.set(player.license, { name: player.name, id: player.id });
    }
  }
  const joins = new Map<string, { name: string; joinedAt: number }>();
  for (let index = 0; index + 1 < joinMembers.length; index += 2) {
    const record = parseJson<{ l?: unknown; n?: unknown }>(joinMembers[index]);
    const joinedAt = Number(joinMembers[index + 1]);
    if (!record || typeof record.l !== "string" || typeof record.n !== "string" || !Number.isFinite(joinedAt)) continue;
    const previous = joins.get(record.l);
    if (!previous || previous.joinedAt < joinedAt) joins.set(record.l, { name: record.n, joinedAt });
  }
  const licenses = [...new Set([...online.keys(), ...joins.keys()])].slice(0, INGAME_GLOBE_PLAYER_LIMIT);
  if (licenses.length === 0) return { players: [], joins24h };
  const [geoRaw, vpnRaw] = await Promise.all([
    redis.hmget(globeGeoKey(license.id), ...licenses),
    redis.hmget(globeVpnKey(license.id), ...licenses),
  ]);
  const players: IngameGlobePlayer[] = [];
  licenses.forEach((playerLicense, index) => {
    const geo = parseJson<{ c?: unknown; la?: unknown; lo?: unknown; t?: unknown }>(geoRaw[index]);
    if (
      !geo
      || !isCountryCode(geo.c)
      || typeof geo.la !== "number" || !Number.isFinite(geo.la) || Math.abs(geo.la) > 90
      || typeof geo.lo !== "number" || !Number.isFinite(geo.lo) || Math.abs(geo.lo) > 180
    ) {
      return;
    }
    const live = online.get(playerLicense);
    const join = joins.get(playerLicense);
    players.push({
      license: playerLicense,
      name: clip(live?.name ?? join?.name ?? "Unknown", 64),
      country: geo.c,
      lat: geo.la,
      lon: geo.lo,
      vpn: vpnRaw[index] === "1" ? true : vpnRaw[index] === "0" ? false : null,
      joinedAt: join?.joinedAt ?? (typeof geo.t === "number" ? geo.t : 0),
      recent: Boolean(join),
      online: Boolean(live),
      ...(live ? { serverId: live.id } : {}),
    });
  });
  players.sort((a, b) => b.joinedAt - a.joinedAt);
  return { players, joins24h };
}

async function loadStats(license: License): Promise<IngameStats> {
  const now = Date.now();
  const since = new Date(now - INGAME_STATS_DAYS * DAY_MS);
  const dayAgo = new Date(now - DAY_MS);
  const activeWhere = {
    licenseId: license.id,
    revokedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(now) } }],
  };
  const [knownPlayers, activeBans, bans24h, joins24h, metrics] = await Promise.all([
    db.player.count({ where: { licenseId: license.id } }),
    db.ban.count({ where: activeWhere }),
    db.ban.count({ where: { licenseId: license.id, bannedAt: { gte: dayAgo } } }),
    db.playerSession.count({ where: { licenseId: license.id, joinedAt: { gte: dayAgo } } }),
    db.serverMetrics.findMany({
      where: { licenseId: license.id, timestamp: { gte: since } },
      select: { timestamp: true, playerCount: true, banCount: true },
      orderBy: { timestamp: "asc" },
      take: INGAME_STATS_DAYS * 24,
    }),
  ]);
  const days = new Map<string, { players: number; bans: number }>();
  for (const metric of metrics) {
    const day = metric.timestamp.toISOString().slice(0, 10);
    const entry = days.get(day) ?? { players: 0, bans: 0 };
    entry.players = Math.max(entry.players, metric.playerCount);
    entry.bans += metric.banCount;
    days.set(day, entry);
  }
  return {
    knownPlayers,
    activeBans,
    bans24h,
    joins24h,
    activity: [...days.entries()].map(([day, entry]) => ({ day, ...entry })),
  };
}

async function loadTurn(): Promise<{ iceServers: unknown[] }> {
  const stored = parseJson<{ iceServers?: unknown }>(await redis.get(INGAME_TURN_KEY));
  return { iceServers: Array.isArray(stored?.iceServers) ? stored!.iceServers.slice(0, 4) : [] };
}

/**
 * Data for the in-game admin panel. The resource only asks after it saw an `ingame:refresh` push on
 * this socket, which an older ingress-api never sends: an unknown message type closes the socket, so
 * that push is the capability handshake. Every answer is scoped to the authenticated license; the
 * resource decides which admin sees what (bans, reasons) from the admin list this also serves.
 */
export async function handleIngameQuery(license: License, payload: unknown): Promise<HandlerResult> {
  const parsed = querySchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  const query = parsed.data;
  switch (query.kind) {
    case "admins":
      return { ok: true, data: { admins: await loadAdmins(license) } };
    case "lookup":
      return { ok: true, data: { players: await lookupPlayers(license, query.query) } };
    case "history":
      return { ok: true, data: { players: await loadHistory(license, query.query || undefined) } };
    case "logs":
      return { ok: true, data: { logs: await loadLogs(license, query.severity) } };
    case "bans":
      return { ok: true, data: await loadBans(license, query.query || undefined) };
    case "globe":
      return { ok: true, data: await loadGlobe(license) };
    case "stats":
      return { ok: true, data: await loadStats(license) };
    case "turn":
      return { ok: true, data: await loadTurn() };
  }
}
