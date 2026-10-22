/** Where a player joined from, shown on the Globe page. Ephemeral by design: the Panel keeps a blurred
 * point per connection in Redis for as long as the player is online or in the recent-joins window and
 * never writes a location to Postgres. The raw IP only passes through ingress-api during the lookup. */

/** A player stays in "Recent joins" for exactly this long, counted from the moment the Panel saw the
 * player on the game server, not from when a dashboard last loaded. */
export const GLOBE_RECENT_JOIN_WINDOW_MS = 15 * 60_000;

/** Radius of the area drawn around a player. The shown centre is moved by a deterministic offset
 * smaller than GLOBE_BLUR_OFFSET_KM, so the true point is somewhere inside the circle but never at
 * its centre. */
export const GLOBE_BLUR_RADIUS_KM = 5;
export const GLOBE_BLUR_OFFSET_KM = 3;

/** Hours shown by the statistics card. */
export const GLOBE_STATS_HOURS = 24;

/** First resource release that understands `AllowedCountries` and blocks joins from other countries.
 * Must be at least the version this change is actually published as (Regel Nr. 4: resource first,
 * Panel second); set too low, a resource that predates the key gets it on the wire and fails auth.
 * The dashboard also reads it to tell an owner that the block is not active yet on an older server. */
export const ALLOWED_COUNTRIES_SETTING_MIN_VERSION = "0.4.52";

/** At most this many countries can be allowed, which is more than ISO 3166-1 has. The resource
 * enforces the same limit, and one entry that it rejects costs a server its whole policy snapshot. */
export const ALLOWED_COUNTRIES_MAX = 256;

const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;

export function isCountryCode(value: unknown): value is string {
  return typeof value === "string" && COUNTRY_CODE_PATTERN.test(value);
}

/** Bounded normalisation of a stored or submitted country list: upper-case ISO 3166-1 alpha-2 codes,
 * each at most once, in a stable order. Anything else is dropped instead of rejected, because this
 * also runs on the auth and hot-update path. */
export function toAllowedCountries(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const codes = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const code = entry.trim().toUpperCase();
    if (isCountryCode(code)) codes.add(code);
    if (codes.size >= ALLOWED_COUNTRIES_MAX) break;
  }
  return [...codes].sort();
}

export type GlobePlayer = {
  license: string;
  name: string;
  /** ISO 3166-1 alpha-2, upper case. */
  country: string;
  /** Centre of the blurred area, degrees. Never the exact position. */
  lat: number;
  lon: number;
  /** null until the VPN lookup has answered (or if it failed). */
  vpn: boolean | null;
  /** Unix milliseconds the Panel first saw this connection on the game server. */
  joinedAt: number;
  /** True while the player is inside their recent-join window (15 minutes from joinedAt). Only the
   * Panel's own join record can make this true; a player it never saw join is never "recent". */
  recent: boolean;
  online: boolean;
  /** Present while online: the live identity of the connection, same tuple every live action binds. */
  serverId?: number;
  connectionEpoch?: number;
  resourceBootId?: string;
};

export type GlobeSnapshot = {
  players: GlobePlayer[];
  /** Server clock, so the browser can count the 15 minutes against the server and not its own. */
  now: number;
  /** Empty means every country may join. */
  allowedCountries: string[];
};

export type GlobeStatsHour = {
  /** Unix milliseconds of the start of the hour. */
  start: number;
  players: number;
  bans: number;
  kicks: number;
};

export type GlobeStats = {
  hours: GlobeStatsHour[];
  totals: { players: number; bans: number; kicks: number };
};

// apps/server reads what apps/ingress-api writes; they share no runtime code, so both build the
// Redis keys through these functions instead of repeating the template.
/** Hash: field = player license, value = JSON `GlobeGeoRecord`. */
export function globeGeoKey(licenseId: string): string {
  return `license:${licenseId}:globe:geo`;
}

/** Hash: field = player license, value = "1" (VPN) or "0". Absent while unknown. */
export function globeVpnKey(licenseId: string): string {
  return `license:${licenseId}:globe:vpn`;
}

/** Sorted set: score = join time in ms, member = JSON `GlobeJoinRecord`. Pruned to the recent window. */
export function globeJoinsKey(licenseId: string): string {
  return `license:${licenseId}:globe:joins`;
}

/** Hash of connections that already started their recent-join window, written by ingress-api only. */
export function globeSeenKey(licenseId: string): string {
  return `license:${licenseId}:globe:seen`;
}

/** Stored per player: country, blurred centre (degrees) and the time the record was written. */
export type GlobeGeoRecord = { c: string; la: number; lo: number; t: number };
/** One entry of the recent-joins set: license, display name and the connection it belongs to. The
 * connection (epoch + boot id) is what tells a real re-join apart from the panel merely seeing the
 * same still-connected player again after the ingress socket reconnected. */
export type GlobeJoinRecord = { l: string; n: string; e: number; b: string };
