import { Router } from "express";
import Redis from "ioredis";
import { z } from "zod";
import { db } from "@wails/database";
import {
  ALLOWED_COUNTRIES_MAX,
  GLOBE_RECENT_JOIN_WINDOW_MS,
  GLOBE_STATS_HOURS,
  globeGeoKey,
  globeJoinsKey,
  globeVpnKey,
  isCountryCode,
  toAllowedCountries,
  type GlobeGeoRecord,
  type GlobeJoinRecord,
  type GlobePlayer,
  type GlobeSnapshot,
  type GlobeStats,
  type LicenseSettings,
  type LivePlayerState,
} from "@wails/types";
import { getLicenseForPermission } from "../lib/license-access.js";
import { withLicenseSettingsDefaults } from "../lib/license-configuration.js";
import { updateLicenseWithPolicyRevision } from "../lib/license-policy.js";
import { publishCommittedPolicySnapshot } from "./licenses.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

export const globeRouter = Router({ caseSensitive: true });

const HOUR_MS = 3_600_000;

function parseGeo(raw: string | null | undefined): GlobeGeoRecord | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<GlobeGeoRecord>;
    if (
      !isCountryCode(value.c)
      || typeof value.la !== "number" || !Number.isFinite(value.la) || Math.abs(value.la) > 90
      || typeof value.lo !== "number" || !Number.isFinite(value.lo) || Math.abs(value.lo) > 180
    ) {
      return null;
    }
    return { c: value.c, la: value.la, lo: value.lo, t: typeof value.t === "number" ? value.t : 0 };
  } catch {
    return null;
  }
}

function parseJoin(raw: string): GlobeJoinRecord | null {
  try {
    const value = JSON.parse(raw) as Partial<GlobeJoinRecord>;
    if (typeof value.l !== "string" || value.l === "" || typeof value.n !== "string") return null;
    return { l: value.l, n: value.n, e: Number(value.e) || 0, b: typeof value.b === "string" ? value.b : "" };
  } catch {
    return null;
  }
}

async function liveRoster(licenseId: string): Promise<LivePlayerState[]> {
  const raw = await redis.get(`license:${licenseId}:live-players`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LivePlayerState[]) : [];
  } catch {
    return [];
  }
}

/**
 * Everything the Globe page draws, in one answer. Locations are the blurred points ingress-api
 * stored when the player joined (never an exact position, never an IP). A player is "online" while
 * the live roster lists their license; a recent join stays listed for GLOBE_RECENT_JOIN_WINDOW_MS
 * counted from the moment the Panel saw them on the game server, whether or not they have left.
 */
export async function buildGlobeSnapshot(
  licenseId: string,
  allowedCountries: string[],
  now = Date.now(),
): Promise<GlobeSnapshot> {
  const [roster, joinMembers] = await Promise.all([
    liveRoster(licenseId),
    redis.zrangebyscore(globeJoinsKey(licenseId), now - GLOBE_RECENT_JOIN_WINDOW_MS, "+inf", "WITHSCORES"),
  ]);

  // zrangebyscore WITHSCORES returns [member, score, member, score, ...]; a re-join keeps only its
  // newest entry because ingress-api removes the earlier one, but be safe and keep the latest.
  const joins = new Map<string, { name: string; joinedAt: number }>();
  for (let index = 0; index + 1 < joinMembers.length; index += 2) {
    const record = parseJoin(joinMembers[index]!);
    const joinedAt = Number(joinMembers[index + 1]);
    if (!record || !Number.isFinite(joinedAt)) continue;
    const previous = joins.get(record.l);
    if (!previous || previous.joinedAt < joinedAt) joins.set(record.l, { name: record.n, joinedAt });
  }

  const onlineByLicense = new Map(roster.map((player) => [player.license, player]));
  const licenses = [...new Set([...onlineByLicense.keys(), ...joins.keys()])];
  const [geoRaw, vpnRaw] = licenses.length === 0
    ? [[], []] as [Array<string | null>, Array<string | null>]
    : await Promise.all([
        redis.hmget(globeGeoKey(licenseId), ...licenses),
        redis.hmget(globeVpnKey(licenseId), ...licenses),
      ]);

  const players: GlobePlayer[] = [];
  licenses.forEach((license, index) => {
    const geo = parseGeo(geoRaw[index]);
    if (!geo) return;
    const live = onlineByLicense.get(license);
    const join = joins.get(license);
    const vpn = vpnRaw[index] === "1" ? true : vpnRaw[index] === "0" ? false : null;
    // An online player the Panel has no join for (it started after them) still gets a dot but is not
    // a recent join: joinedAt falls back to when the location was stored.
    const joinedAt = join?.joinedAt ?? geo.t;
    players.push({
      license,
      name: live?.name ?? join?.name ?? "Unknown",
      country: geo.c,
      lat: geo.la,
      lon: geo.lo,
      vpn,
      joinedAt,
      recent: Boolean(join),
      online: Boolean(live),
      ...(live
        ? {
            serverId: live.id,
            connectionEpoch: live.connectionEpoch,
            resourceBootId: live.resourceBootId,
          }
        : {}),
    });
  });
  players.sort((a, b) => b.joinedAt - a.joinedAt);

  // Drop location records of players who are neither online nor recent. They expire on their own
  // with the hash, so this only keeps a long-running server's hash from growing without bound.
  void pruneStaleGeo(licenseId, new Set(licenses));

  return { players, now, allowedCountries };
}

const pruneAt = new Map<string, number>();
async function pruneStaleGeo(licenseId: string, keep: Set<string>): Promise<void> {
  const last = pruneAt.get(licenseId) ?? 0;
  const now = Date.now();
  if (now - last < 60_000) return;
  pruneAt.set(licenseId, now);
  if (pruneAt.size > 4096) pruneAt.clear();
  try {
    const stale = (await redis.hkeys(globeGeoKey(licenseId))).filter((field) => !keep.has(field));
    if (stale.length === 0) return;
    await redis.hdel(globeGeoKey(licenseId), ...stale);
    await redis.hdel(globeVpnKey(licenseId), ...stale);
  } catch {
    // Housekeeping only; the next read tries again.
  }
}

globeRouter.get("/licenses/:id/globe", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const settings = withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings);
  const snapshot = await buildGlobeSnapshot(license.id, toAllowedCountries(settings.AllowedCountries));
  res.setHeader("Cache-Control", "private, no-store");
  res.json(snapshot);
});

const STATS_TTL_MS = 15_000;
const statsCache = new Map<string, { at: number; hourStart: number; value: GlobeStats }>();

/** Joins, bans and Panel kicks per hour over the last 24 hours, the last bar being the running hour.
 * Kicks are the ones a dashboard user issued from a live player card; the audit ledger is their only
 * record, so a kick the resource itself issues does not appear here. */
export async function loadGlobeStats(licenseId: string, now = Date.now()): Promise<GlobeStats> {
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const firstHour = currentHour - (GLOBE_STATS_HOURS - 1) * HOUR_MS;
  const since = new Date(firstHour);
  const kickAction = new RegExp(`^POST /api/licenses/${licenseId.replace(/[^A-Za-z0-9_-]/g, "")}/live-players/\\d+/kick$`);

  const [sessions, bans, audits] = await Promise.all([
    db.playerSession.findMany({
      where: { licenseId, joinedAt: { gte: since } },
      select: { joinedAt: true },
      take: 50_000,
    }),
    db.ban.findMany({
      where: { licenseId, bannedAt: { gte: since } },
      select: { bannedAt: true },
      take: 50_000,
    }),
    db.auditEvent.findMany({
      where: {
        licenseId,
        source: "PANEL",
        statusCode: 200,
        createdAt: { gte: since },
        action: { startsWith: `POST /api/licenses/${licenseId}/live-players/`, endsWith: "/kick" },
      },
      select: { createdAt: true, action: true },
      take: 50_000,
    }),
  ]);

  const hours = Array.from({ length: GLOBE_STATS_HOURS }, (_, index) => ({
    start: firstHour + index * HOUR_MS,
    players: 0,
    bans: 0,
    kicks: 0,
  }));
  const bucket = (at: Date) => {
    const index = Math.floor((at.getTime() - firstHour) / HOUR_MS);
    return index >= 0 && index < GLOBE_STATS_HOURS ? hours[index]! : null;
  };
  for (const session of sessions) {
    const entry = bucket(session.joinedAt);
    if (entry) entry.players += 1;
  }
  for (const ban of bans) {
    const entry = bucket(ban.bannedAt);
    if (entry) entry.bans += 1;
  }
  for (const audit of audits) {
    if (!kickAction.test(audit.action)) continue;
    const entry = bucket(audit.createdAt);
    if (entry) entry.kicks += 1;
  }

  return {
    hours,
    totals: {
      players: hours.reduce((sum, hour) => sum + hour.players, 0),
      bans: hours.reduce((sum, hour) => sum + hour.bans, 0),
      kicks: hours.reduce((sum, hour) => sum + hour.kicks, 0),
    },
  };
}

globeRouter.get("/licenses/:id/globe/stats", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP");
  if (!license) return res.status(404).json({ error: "not_found" });

  const now = Date.now();
  const hourStart = Math.floor(now / HOUR_MS) * HOUR_MS;
  const cached = statsCache.get(license.id);
  res.setHeader("Cache-Control", "private, no-store");
  if (cached && cached.hourStart === hourStart && now - cached.at < STATS_TTL_MS) {
    return res.json(cached.value);
  }
  const value = await loadGlobeStats(license.id, now);
  statsCache.set(license.id, { at: now, hourStart, value });
  if (statsCache.size > 2048) statsCache.clear();
  res.json(value);
});

const allowedCountriesSchema = z.object({
  countries: z.array(z.string().refine(isCountryCode, "invalid_country_code")).max(ALLOWED_COUNTRIES_MAX),
}).strict();

/**
 * Sets which countries may join. Empty clears the restriction. Owner or platform admin only (the
 * same boundary as every OWNER_ONLY setting): a delegated configuration member must not be able to
 * lock the owner's players out. Saved through the policy path, so it reaches the resource as one
 * committed, versioned snapshot - and only to resources new enough to know the key.
 */
globeRouter.put("/licenses/:id/globe/allowed-countries", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });
  if (req.user!.isAdmin !== true && license.ownerId !== req.user!.id) {
    return res.status(403).json({ error: "owner_only" });
  }

  const parsed = allowedCountriesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const stored = withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings);
  const allowedCountries = toAllowedCountries(parsed.data.countries);
  const updated = await updateLicenseWithPolicyRevision(
    license.id,
    { settings: { ...stored, AllowedCountries: allowedCountries } },
    true,
  );
  const delivered = await publishCommittedPolicySnapshot(updated);
  if (!delivered) res.setHeader("x-wails-policy-delivery", "deferred");
  res.json({ allowedCountries });
});
