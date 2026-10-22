import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { Reader } from "maxmind";
import { GLOBE_BLUR_OFFSET_KM, isCountryCode } from "@wails/types";

/**
 * IP geolocation for the Globe page and the allowed-countries join check.
 *
 * Data is DB-IP "IP to City Lite" (CC BY 4.0, attribution is shown on the Globe page and in the
 * privacy text), shipped as the `@ip-location-db/dbip-city-mmdb` package and read from memory:
 * a lookup is a few microseconds and never leaves the process. The IP itself is not stored anywhere
 * by this module; callers keep only the country and a blurred point.
 */

type DbipRecord = {
  country_code?: unknown;
  latitude?: unknown;
  longitude?: unknown;
};

type DbipReader = { get(ip: string): unknown };
type Readers = { v4: DbipReader; v6: DbipReader };

export type GeoLocation = {
  /** ISO 3166-1 alpha-2, upper case. */
  country: string;
  /** City-level point from the database, or null when it carries only a country. */
  lat: number | null;
  lon: number | null;
};

let readers: Readers | null | undefined;

/** Test hook: replaces the database readers. `null` simulates a database that failed to load. */
export function setGeoReadersForTests(replacement: Readers | null | undefined): void {
  readers = replacement;
}

function loadReaders(): Readers | null {
  if (readers !== undefined) return readers;
  try {
    const directory = process.env.GEOIP_DB_DIR
      ?? path.dirname(require.resolve("@ip-location-db/dbip-city-mmdb/package.json"));
    // maxmind's own open() is async and openSync() was removed in v5; the Reader takes the file's
    // bytes directly, which keeps the first lookup synchronous.
    const open = (file: string) =>
      new Reader(readFileSync(path.join(directory, file))) as unknown as DbipReader;
    readers = { v4: open("dbip-city-ipv4.mmdb"), v6: open("dbip-city-ipv6.mmdb") };
  } catch (error) {
    // Everything built on this fails open (no dot on the Globe, no country restriction), so a missing
    // database degrades the feature instead of the ingress.
    console.error("[geo] GeoIP database could not be loaded", error);
    readers = null;
  }
  return readers;
}

/** Loads the database at boot, so the first join does not pay for reading ~130 MB and a missing file
 * shows up in the log right away instead of at the first join. Returns whether it loaded. */
export function warmGeoDatabase(): boolean {
  const loaded = loadReaders() !== null;
  if (loaded) console.log("[geo] GeoIP database loaded");
  return loaded;
}

/**
 * Turns whatever a roster or a connection hands over into one plain IP literal: an `ip:` identifier
 * prefix, brackets, a zone id, an IPv4-mapped IPv6 form and an IPv4 port are all accepted. Returns
 * null for anything that is not an IP.
 */
export function parseIp(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (value.startsWith("ip:")) value = value.slice(3);
  if (value.startsWith("[") && value.includes("]")) value = value.slice(1, value.indexOf("]"));
  const zone = value.indexOf("%");
  if (zone !== -1) value = value.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped) value = mapped[1]!;
  const withPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(value);
  if (withPort) value = withPort[1]!;
  return isIP(value) === 0 ? null : value;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Looks one IP up. Null means "unknown": a private or reserved address, an address the database
 * does not list, or a database that could not be loaded. */
export function lookupGeo(ip: string): GeoLocation | null {
  const loaded = loadReaders();
  if (!loaded) return null;
  const family = isIP(ip);
  if (family === 0) return null;
  let record: DbipRecord | null;
  try {
    record = (family === 6 ? loaded.v6 : loaded.v4).get(ip) as DbipRecord | null;
  } catch {
    return null;
  }
  if (!record || typeof record !== "object" || !isCountryCode(record.country_code)) return null;
  const lat = finiteNumber(record.latitude);
  const lon = finiteNumber(record.longitude);
  const hasPoint = lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    && !(lat === 0 && lon === 0);
  return {
    country: record.country_code,
    lat: hasPoint ? lat : null,
    lon: hasPoint ? lon : null,
  };
}

const KM_PER_DEGREE = 111.32;

/**
 * Moves a point by a deterministic offset of at most GLOBE_BLUR_OFFSET_KM, derived from the seed.
 * The area drawn around the result is larger than the offset, so the original point lies inside it
 * without being at its centre. Deterministic on purpose: the same player and IP always land on the
 * same spot, so reloading or re-joining many times cannot be averaged into the original point.
 */
export function blurPoint(lat: number, lon: number, seed: string): { lat: number; lon: number } {
  const digest = createHash("sha256").update(`wails-globe-blur:${seed}`).digest();
  const angle = (digest.readUInt32BE(0) / 0x1_0000_0000) * Math.PI * 2;
  // Square root keeps the offset uniform over the disc instead of crowding it around the centre.
  const distanceKm = Math.sqrt(digest.readUInt32BE(4) / 0x1_0000_0000) * GLOBE_BLUR_OFFSET_KM;
  const dLat = (distanceKm * Math.cos(angle)) / KM_PER_DEGREE;
  const cosLat = Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const dLon = (distanceKm * Math.sin(angle)) / (KM_PER_DEGREE * cosLat);
  let blurredLon = lon + dLon;
  if (blurredLon > 180) blurredLon -= 360;
  if (blurredLon < -180) blurredLon += 360;
  return {
    lat: Math.round(Math.max(-85, Math.min(85, lat + dLat)) * 10_000) / 10_000,
    lon: Math.round(blurredLon * 10_000) / 10_000,
  };
}
