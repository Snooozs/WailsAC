import { Router } from "express";
import { z } from "zod";
import Redis from "ioredis";
import { db } from "@wails/database";
import { generateSessionToken } from "@wails/crypto";
import { findLicenseByCallerIp } from "../lib/license-check.js";

export const authRouter = Router();

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);
const PENDING_SESSION_TTL_SECONDS = 300; // 5 minutes to open the WebSocket before the token dies

export function pendingSessionKey(token: string): string {
  return `ingress:pending-session:${token}`;
}

const authSchema = z.object({ version: z.string(), serverName: z.string().trim().min(1).max(100).optional() });

/**
 * Bootstrap step: no license key, no signature — the FiveM server just calls this from
 * whatever IP it has, and whichever License has that IP pinned (set once in the Panel) is the
 * one that gets authenticated. Issues a one-time session token; the caller must open the
 * ingress-api's WebSocket with it within 5 minutes, after which the token is the socket's
 * trust boundary for the rest of that connection's lifetime (see src/ws.ts).
 */
authRouter.post("/auth", async (req, res) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const check = await findLicenseByCallerIp(req.ip ?? "");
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

  const latest = await db.version.findFirst({ orderBy: { updatedAt: "desc" } });
  const sessionToken = generateSessionToken();
  await redis.set(pendingSessionKey(sessionToken), license.id, "EX", PENDING_SESSION_TTL_SECONDS);

  res.json({
    serverName: license.serverName,
    configuration: license.configuration,
    latestVersion: latest?.version ?? parsed.data.version,
    sessionToken,
  });
});
