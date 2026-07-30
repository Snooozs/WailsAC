import { Router } from "express";
import { z } from "zod";
import Redis from "ioredis";
import rateLimit from "express-rate-limit";
import { db } from "@wails/database";
import { generateSessionToken } from "@wails/crypto";
import {
  isValidWailsVersion,
  latestWailsVersion,
  toLicensePolicySnapshot,
} from "@wails/types";
import { resolveCallerIp } from "../lib/client-ip.js";
import { findLicenseByCallerIp } from "../lib/license-check.js";
import { resolveCallerRateLimitKey } from "../lib/rate-limit-key.js";
import { pendingSessionKey } from "../session-token.js";

export const authRouter = Router();

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);
const PENDING_SESSION_TTL_SECONDS = 300; // 5 minutes to open the WebSocket before the token dies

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
  keyGenerator: (req) => resolveCallerRateLimitKey(req),
});



const authSchema = z.object({
  version: z.string().trim().max(64).refine(isValidWailsVersion),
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
  // Keep the Panel's display name in sync with the real FXServer's sv_hostname — cosmetic only
  // (unlike serverIp, this isn't a trust boundary), so no reason to require manual Panel entry.
  if (parsed.data.serverName && parsed.data.serverName !== license.serverName) {
    license = await db.license.update({
      where: { id: license.id },
      data: { serverName: parsed.data.serverName },
    });
  }

  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { version: true },
  });
  const latest = latestWailsVersion(releases);
  const sessionToken = generateSessionToken();
  await redis.set(pendingSessionKey(sessionToken), license.id, "EX", PENDING_SESSION_TTL_SECONDS);
  const policy = toLicensePolicySnapshot(license);

  // Kept out of the strict auth JSON body so an ingress deployment can be rolled out before the
  // resource update without making older resources reject an otherwise valid auth response.
  // New resources use absence of this header as a deterministic legacy-evidence fallback.
  res.setHeader("X-Wails-Evidence-Upload", "one-shot-v1");
  res.json({
    serverName: license.serverName,
    ...policy,
    latestVersion: latest?.version ?? parsed.data.version,
    sessionToken,
  });
});
