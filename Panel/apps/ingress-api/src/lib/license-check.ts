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
 * Shared gate for both the HTTP /auth bootstrap and the WebSocket upgrade. There's no license
 * key sent by the client at all anymore, let alone a shared secret — the caller's source IP
 * *is* the credential: whichever License has this exact serverIp (unique in the schema) is the
 * one that gets authenticated, provided it's not banned/expired. No IP pinned to any license =
 * no match = rejected. See Root-CLAUDE.md for why (customer sets the IP once in the Panel,
 * nothing to configure on the FiveM server beyond that).
 */
export async function findLicenseByCallerIp(callerIp: string): Promise<LicenseCheckResult> {
  const normalized = normalizeIp(callerIp);
  if (!normalized) {
    return { ok: false, status: 403, error: "no_license_for_ip", callerIp: "unknown" };
  }

  const candidates = await db.license.findMany({ where: { serverIp: { not: null } } });
  const matches = candidates.filter(
    (candidate) =>
      candidate.serverIp !== null
      && normalizeIp(candidate.serverIp) === normalized
  );

  if (matches.length === 0) {
    return {
      ok: false,
      status: 403,
      error: "no_license_for_ip",
      callerIp: displayIp(callerIp),
    };
  }
  // Older rows can predate canonical writes and the database's raw-string unique constraint.
  // Picking the first semantic match would authenticate and route commands under an arbitrary
  // license, so ambiguity is an operator-visible fail-closed state.
  if (matches.length !== 1) {
    console.error(
      `Ambiguous license IP pin for ${normalized}: ${matches.map((match) => match.id).join(", ")}`
    );
    return {
      ok: false,
      status: 403,
      error: "ambiguous_license_for_ip",
      callerIp: displayIp(callerIp),
    };
  }

  const license = matches[0]!;
  if (license.isBanned) return { ok: false, status: 403, error: "license_banned" };
  if (license.expiresAt && license.expiresAt < new Date()) {
    return { ok: false, status: 403, error: "license_expired" };
  }
  return { ok: true, license };
}
