import { Router } from "express";
import { z } from "zod";
import Redis from "ioredis";
import rateLimit from "express-rate-limit";
import { db } from "@wails/database";
import { generateSessionToken } from "@wails/crypto";
import { latestWailsVersion } from "@wails/types";
import { resolveCallerIp } from "../lib/client-ip.js";
import { findLicenseByCallerIp } from "../lib/license-check.js";

export const authRouter = Router();

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);
const PENDING_SESSION_TTL_SECONDS = 300; // 5 minutes to open the WebSocket before the token dies
// Anti-Crack: how long a spent token's licenseId stays around under redeemedSessionKey purely so
// ws.ts can recognize a REUSE of that same (already single-use) token as a replay attempt and
// blacklist the license, instead of the reuse silently looking identical to "unknown token".
export const REDEEMED_SESSION_TTL_SECONDS = 300;
export const ACTIVE_SESSION_TTL_SECONDS = 60;

// /auth is unauthenticated by design (no license key, no signature — see module docblock below)
// and does a DB lookup per call, so it's an easy target for a request flood. Keyed on req.ip,
// which stays trustworthy because trust proxy is deliberately off (see index.ts) — no reason to
// pass a custom keyGenerator. Limit is per IP, not global, so one noisy caller can't lock out
// every legitimate FXServer.
const authRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

export function pendingSessionKey(token: string): string {
  return `ingress:pending-session:${token}`;
}

export function pendingLicenseSessionKey(licenseId: string): string {
  return `ingress:pending-license-session:${licenseId}`;
}

export function activeSessionKey(licenseId: string): string {
  return `ingress:active-session:${licenseId}`;
}

/** Anti-Crack: written by ws.ts right after a token is redeemed (pendingSessionKey deleted), so a
 *  later WS upgrade attempt with the SAME token can be told apart from a token that was simply
 *  never valid — see ws.ts's upgrade handler. */
export function redeemedSessionKey(token: string): string {
  return `ingress:redeemed-session:${token}`;
}

const authSchema = z.object({
  version: z.string().trim().min(1).max(50),
  serverName: z.string().trim().min(1).max(100).optional(),
});

/**
 * Bootstrap step: no license key, no signature — the FiveM server just calls this from
 * whatever IP it has, and whichever License has that IP pinned (set once in the Panel) is the
 * one that gets authenticated. Issues a one-time session token; the caller must open the
 * ingress-api's WebSocket with it within 5 minutes, after which the token is the socket's
 * trust boundary for the rest of that connection's lifetime (see src/ws.ts).
 */
authRouter.post("/auth", authRateLimiter, async (req, res) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const check = await findLicenseByCallerIp(resolveCallerIp(req));
  if (!check.ok) {
    return res.status(check.status).json({ error: check.error, ...(check.callerIp ? { callerIp: check.callerIp } : {}) });
  }

  let license = check.license;
  if (await redis.exists(activeSessionKey(license.id))) {
    return res.status(409).json({ error: "active_session_exists" });
  }
  // Keep the Panel's display name in sync with the real FXServer's sv_hostname — cosmetic only
  // (unlike serverIp, this isn't a trust boundary), so no reason to require manual Panel entry.
  if (parsed.data.serverName && parsed.data.serverName !== license.serverName) {
    license = await db.license.update({
      where: { id: license.id },
      data: { serverName: parsed.data.serverName },
    });
  }

  const releases = await db.version.findMany({
    where: { bundle: { isNot: null } },
    select: { version: true },
  });
  const latest = latestWailsVersion(releases);
  const sessionToken = generateSessionToken();
  // Exactly one pending token per license. A second /auth call atomically invalidates the older
  // token instead of leaving several independently redeemable credentials alive for five minutes.
  await redis.eval(
    `local previous = redis.call('GET', KEYS[1])
     if previous then redis.call('DEL', ARGV[1] .. previous) end
     redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[4])
     redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
     return 1`,
    2,
    pendingLicenseSessionKey(license.id),
    pendingSessionKey(sessionToken),
    "ingress:pending-session:",
    sessionToken,
    license.id,
    String(PENDING_SESSION_TTL_SECONDS)
  );

  res.json({
    serverName: license.serverName,
    configuration: license.configuration,
    latestVersion: latest?.version ?? parsed.data.version,
    sessionToken,
  });
});
