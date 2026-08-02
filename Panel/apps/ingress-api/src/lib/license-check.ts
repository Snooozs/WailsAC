import { canonicalizeIpAddress } from "@wails/crypto";
import { db, type License } from "@wails/database";

/** Strips the "::ffff:" prefix Node adds to IPv4 addresses seen over a dual-stack socket —
 *  this is the form to actually show a human (e.g. "set this in the Panel"), as opposed to
 *  normalizeIp()'s further loopback-collapsing, which is only for comparison. */
export function displayIp(ip: string): string {
  return canonicalizeIpAddress(ip) ?? "unknown";
}

/** Same as displayIp(), plus treats the IPv4/IPv6 loopback spellings as the same address —
 *  matters for local dev, where different HTTP clients (curl, Node's fetch, FiveM's own
 *  client) don't all resolve "localhost" to the same one. Comparison-only, never display this. */
export function normalizeIp(ip: string): string | null {
  return canonicalizeIpAddress(ip);
}

export type LicenseCheckResult =
  | { ok: true; license: License }
  | { ok: false; status: number; error: string; callerIp?: string };

/**
 * Shared license selector for HTTP bootstrap and the WebSocket upgrade. No license key or shared
 * secret is sent by the resource: the canonical source IP selects one unique eligible License,
 * then the auth protocol separately requires proof from that License's enrolled installation key.
 * An IP match by itself is therefore never a completed authentication.
 */
export async function findLicenseByCallerIp(callerIp: string): Promise<LicenseCheckResult> {
  const normalized = normalizeIp(callerIp);
  if (!normalized) {
    return { ok: false, status: 403, error: "no_license_for_ip", callerIp: "unknown" };
  }

  const license = await db.license.findUnique({ where: { serverIp: normalized } });
  if (!license) {
    return {
      ok: false,
      status: 403,
      error: "no_license_for_ip",
      callerIp: displayIp(callerIp),
    };
  }
  if (license.isBanned) return { ok: false, status: 403, error: "license_banned" };
  if (license.expiresAt && license.expiresAt < new Date()) {
    return { ok: false, status: 403, error: "license_expired" };
  }
  return { ok: true, license };
}
