import type { NextFunction, Request, Response } from "express";
import { hashSecret, verifySecretHash } from "@wails/crypto";
import { db, type APIKey, type License } from "@wails/database";
import { computeDailyLimit } from "../lib/api-key-limits.js";
import { hasApiKeyShape } from "../lib/api-key-format.js";
import { createRateLimiter, rateLimitClientKey } from "../lib/rate-limit.js";

const checkApiRateLimit = createRateLimiter();

// Counts rejected credentials per client address. A request that gets as far as the database costs
// an Argon2 verification even for an invented key, so a client that keeps failing is turned away
// before that work. Valid requests never touch this counter.
const FAILED_AUTH_LIMIT = 30;
const FAILED_AUTH_WINDOW_MS = 10 * 60 * 1000;
const failedAuthByClient = createRateLimiter({ maxEntries: 50_000 });

// Verified on every request regardless of whether accessKey matched a real row, so "key doesn't
// exist" and "key exists but secret is wrong" cost the same and return the same code below -
// previously they were two different error codes (INVALID_KEY vs INVALID_SECRET) with two
// different timings (the second only ran argon2Verify), an oracle for enumerating valid access
// keys. Computed once at module load, not per-request.
const dummySecretHash = hashSecret("wails-dummy-secret-for-timing-parity-only-never-a-real-key");

declare module "express-serve-static-core" {
  interface Request {
    apiKey?: APIKey & { license: License };
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function fail(res: Response, status: number, code: string) {
  res.status(status).json({ error: code, code });
}

/**
 * Authenticates the public /v1 API via the x-api-key / x-api-secret header pair — see
 * api-keys.ts for where these are minted. This is the first code anywhere that ever reads
 * APIKey.status/expiresAt/lastUsedAt; before this middleware existed, the whole feature was UI +
 * schema with no actual gate behind it.
 */
export async function apiAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  const client = rateLimitClientKey(req.ip ?? req.socket.remoteAddress);
  const standing = failedAuthByClient.peek(client, FAILED_AUTH_LIMIT, FAILED_AUTH_WINDOW_MS);
  if (!standing.allowed) {
    res.set("Retry-After", String(Math.max(1, Math.ceil((standing.resetAt - Date.now()) / 1000))));
    return fail(res, 429, "AUTH_RATE_LIMITED");
  }
  const reject = (status: number, code: string) => {
    failedAuthByClient(client, FAILED_AUTH_LIMIT, FAILED_AUTH_WINDOW_MS);
    return fail(res, status, code);
  };

  const accessKey = req.get("x-api-key");
  const secretKey = req.get("x-api-secret");
  if (!accessKey || !secretKey) return reject(401, "MISSING_CREDENTIALS");
  if (!hasApiKeyShape(accessKey, secretKey)) return reject(401, "INVALID_CREDENTIALS");

  const apiKey = await db.aPIKey.findUnique({ where: { accessKey }, include: { license: true } });
  const secretOk = await verifySecretHash(secretKey, apiKey?.secretKeyHash ?? (await dummySecretHash));
  if (!apiKey || !secretOk) return reject(401, "INVALID_CREDENTIALS");

  if (apiKey.status !== "ACTIVE") return fail(res, 403, "KEY_INACTIVE");
  if (apiKey.license.isBanned) return fail(res, 403, "LICENSE_BANNED");
  if (apiKey.license.expiresAt && apiKey.license.expiresAt < new Date()) return fail(res, 403, "KEY_EXPIRED");

  const hasPaidPlan = apiKey.paidHourlyLimit !== null && !!apiKey.paidPlanExpiresAt && apiKey.paidPlanExpiresAt > new Date();
  const [limit, windowMs] = hasPaidPlan
    ? [apiKey.paidHourlyLimit!, HOUR_MS]
    : [computeDailyLimit(apiKey.license), DAY_MS];

  const rate = checkApiRateLimit(apiKey.id, limit, windowMs);
  res.set({
    "X-RateLimit-Limit": String(rate.limit),
    "X-RateLimit-Remaining": String(rate.remaining),
    "X-RateLimit-Reset": String(Math.ceil(rate.resetAt / 1000)),
  });
  if (!rate.allowed) return fail(res, 429, "RATE_LIMIT_EXCEEDED");

  db.aPIKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date() } }).catch((err) => {
    console.error("[api-auth] failed to update lastUsedAt:", err);
  });

  req.apiKey = apiKey;
  next();
}
