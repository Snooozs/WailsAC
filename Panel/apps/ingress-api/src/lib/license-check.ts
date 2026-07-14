import { db, type License } from "@wails/database";

const LOOPBACK_ALIASES = new Set(["::1", "127.0.0.1"]);

/** Strips the "::ffff:" prefix Node adds to IPv4 addresses seen over a dual-stack socket —
 *  this is the form to actually show a human (e.g. "set this in the Panel"), as opposed to
 *  normalizeIp()'s further loopback-collapsing, which is only for comparison. */
export function displayIp(ip: string): string {
  return ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
}

/** Same as displayIp(), plus treats the IPv4/IPv6 loopback spellings as the same address —
 *  matters for local dev, where different HTTP clients (curl, Node's fetch, FiveM's own
 *  client) don't all resolve "localhost" to the same one. Comparison-only, never display this. */
export function normalizeIp(ip: string): string {
  const stripped = displayIp(ip);
  return LOOPBACK_ALIASES.has(stripped) ? "loopback" : stripped;
}

export type LicenseCheckResult =
  | { ok: true; license: License }
  | { ok: false; status: number; error: string; callerIp?: string };

/**
 * Shared gate for both the HTTP /auth bootstrap and the WebSocket upgrade. There's no license
 * key sent by the client at all anymore, let alone a shared secret — the caller's source IP
 * *is* the credential: whichever License has this exact serverIp (unique in the schema) is the
 * one that gets authenticated, provided it's not banned/expired. No IP pinned to any license =
 * no match = rejected. See Root-CLAUDE.md for why (customer sets the IP once in the Panel,
 * nothing to configure on the FiveM server beyond that).
 */
export async function findLicenseByCallerIp(callerIp: string): Promise<LicenseCheckResult> {
  const normalized = normalizeIp(callerIp);

  const candidates = await db.license.findMany({ where: { serverIp: { not: null } } });
  const license = candidates.find((l) => l.serverIp && normalizeIp(l.serverIp) === normalized);

  if (!license) return { ok: false, status: 403, error: "no_license_for_ip", callerIp: displayIp(callerIp) };
  if (license.isBanned) return { ok: false, status: 403, error: "license_banned" };
  if (license.expiresAt && license.expiresAt < new Date()) {
    return { ok: false, status: 403, error: "license_expired" };
  }
  return { ok: true, license };
}
