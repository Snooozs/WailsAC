import { createHash } from "node:crypto";
import type Redis from "ioredis";
import {
  GLOBE_RECENT_JOIN_WINDOW_MS,
  globeGeoKey,
  globeJoinsKey,
  globeSeenKey,
  globeVpnKey,
  type GlobeGeoRecord,
  type GlobeJoinRecord,
} from "@wails/types";
import { blurPoint, lookupGeo, parseIp } from "./lib/geo.js";
import { lookupVpn } from "./lib/vpn-check.js";

/**
 * What the Globe page shows is written here when a player joins and read back by apps/server.
 * Everything is ephemeral Redis state: a blurred point per player for as long as it can matter, and
 * never an IP. The IP is read from the roster sync, turned into a country plus a blurred point,
 * and dropped.
 */

const GEO_HASH_TTL_SECONDS = 24 * 60 * 60;
const GEO_HASH_MAX_FIELDS = 4096;
const JOINS_MAX_ENTRIES = 1024;
/** Which connections already started their window. A connection needs only to be remembered for as
 * long as a player can stay online, so two days; the cap keeps a very busy server's set bounded. */
const SEEN_TTL_SECONDS = 48 * 60 * 60;
const SEEN_MAX_FIELDS = 8192;
/** VPN answers are per address and do not depend on the license, so one answer serves every server.
 * The key is a digest of the address, so Redis never holds a readable IP. */
const VPN_CACHE_TTL_SECONDS = 6 * 60 * 60;

function vpnCacheKey(ip: string): string {
  return `globe:vpn:${createHash("sha256").update(ip).digest("hex").slice(0, 32)}`;
}

export type RosterIdentifier = { type: string; value: string };

function connectingIp(identifiers: RosterIdentifier[]): string | null {
  for (const identifier of identifiers) {
    if (identifier.type !== "IP") continue;
    const ip = parseIp(identifier.value);
    if (ip) return ip;
  }
  return null;
}

/**
 * Stores where a player is joining from. Called on every roster sync of that player (they happen at
 * join and again once client fingerprints are known), so it is idempotent and cheap: the lookup is
 * in memory and the VPN answer comes from a cache after the first time.
 */
export async function recordPlayerGeo(
  redis: Redis,
  licenseId: string,
  playerLicense: string,
  identifiers: RosterIdentifier[],
  now = Date.now(),
): Promise<void> {
  const ip = connectingIp(identifiers);
  if (!ip) return;

  const geoKey = globeGeoKey(licenseId);
  const vpnKey = globeVpnKey(licenseId);
  const geo = lookupGeo(ip);
  if (!geo || geo.lat === null || geo.lon === null) {
    // Never keep a previous connection's location for a player whose new address cannot be placed.
    await Promise.all([redis.hdel(geoKey, playerLicense), redis.hdel(vpnKey, playerLicense)]);
    return;
  }

  if (await redis.hlen(geoKey) >= GEO_HASH_MAX_FIELDS && !(await redis.hexists(geoKey, playerLicense))) return;

  const blurred = blurPoint(geo.lat, geo.lon, `${licenseId}:${ip}`);
  const record: GlobeGeoRecord = { c: geo.country, la: blurred.lat, lo: blurred.lon, t: now };
  await redis.hset(geoKey, playerLicense, JSON.stringify(record));
  await redis.expire(geoKey, GEO_HASH_TTL_SECONDS);

  const cached = await redis.get(vpnCacheKey(ip));
  if (cached === "1" || cached === "0") {
    await redis.hset(vpnKey, playerLicense, cached);
    await redis.expire(vpnKey, GEO_HASH_TTL_SECONDS);
    return;
  }
  // Unknown until the lookup answers; never carry over the answer for an earlier address.
  await redis.hdel(vpnKey, playerLicense);
  void resolveVpn(redis, licenseId, playerLicense, ip).catch(() => undefined);
}

async function resolveVpn(redis: Redis, licenseId: string, playerLicense: string, ip: string): Promise<void> {
  const verdict = await lookupVpn(ip);
  if (verdict === null) return;
  const value = verdict ? "1" : "0";
  await redis.set(vpnCacheKey(ip), value, "EX", VPN_CACHE_TTL_SECONDS);
  // Skip a player who has left (and been pruned) while the lookup was running.
  if (!(await redis.hexists(globeGeoKey(licenseId), playerLicense))) return;
  const vpnKey = globeVpnKey(licenseId);
  await redis.hset(vpnKey, playerLicense, value);
  await redis.expire(vpnKey, GEO_HASH_TTL_SECONDS);
}

/**
 * Starts the player's 15 minutes in "Recent joins". Called when the Panel first sees the player on
 * the game server, so the window is counted from the player's own join and not from any dashboard
 * clock. A re-join replaces the earlier entry instead of listing the player twice.
 */
export async function recordGlobeJoin(
  redis: Redis,
  licenseId: string,
  playerLicense: string,
  playerName: string,
  connection: { epoch: number; bootId: string },
  now = Date.now(),
): Promise<void> {
  // The same connection seen again (the ingress socket reconnected, or the live snapshot expired
  // for a few seconds, while the player stayed on the server) keeps its original join time instead
  // of starting another 15 minutes.
  const seenKey = globeSeenKey(licenseId);
  const seenField = `${playerLicense}|${connection.epoch}|${connection.bootId}`;
  if ((await redis.hsetnx(seenKey, seenField, String(now))) === 0) return;
  await redis.pexpire(seenKey, SEEN_TTL_SECONDS * 1000);
  if ((await redis.hlen(seenKey)) > SEEN_MAX_FIELDS) {
    await redis.del(seenKey);
    await redis.hset(seenKey, seenField, String(now));
    await redis.pexpire(seenKey, SEEN_TTL_SECONDS * 1000);
  }

  const key = globeJoinsKey(licenseId);
  const cutoff = now - GLOBE_RECENT_JOIN_WINDOW_MS;
  const existing = await redis.zrangebyscore(key, cutoff, "+inf");
  const replaced: string[] = [];
  for (const member of existing) {
    try {
      if ((JSON.parse(member) as Partial<GlobeJoinRecord>).l === playerLicense) replaced.push(member);
    } catch {
      // A malformed entry ages out with the window.
    }
  }
  const entry: GlobeJoinRecord = {
    l: playerLicense,
    n: playerName.slice(0, 64),
    e: connection.epoch,
    b: connection.bootId,
  };
  const pipeline = redis.multi();
  if (replaced.length > 0) pipeline.zrem(key, ...replaced);
  pipeline.zremrangebyscore(key, "-inf", `(${cutoff}`);
  pipeline.zadd(key, now, JSON.stringify(entry));
  pipeline.zremrangebyrank(key, 0, -(JOINS_MAX_ENTRIES + 1));
  pipeline.pexpire(key, GLOBE_RECENT_JOIN_WINDOW_MS * 2);
  await pipeline.exec();
}
