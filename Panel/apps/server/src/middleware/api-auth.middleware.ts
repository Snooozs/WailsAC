import type { NextFunction, Request, Response } from "express";
import { verifySecretHash } from "@wails/crypto";
import { db, type APIKey, type License } from "@wails/database";
import { computeDailyLimit } from "../lib/api-key-limits.js";
import { createRateLimiter } from "../lib/rate-limit.js";

const checkApiRateLimit = createRateLimiter();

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
  const accessKey = req.get("x-api-key");
  const secretKey = req.get("x-api-secret");
  if (!accessKey || !secretKey) return fail(res, 401, "MISSING_CREDENTIALS");

  const apiKey = await db.aPIKey.findUnique({ where: { accessKey }, include: { license: true } });
  if (!apiKey) return fail(res, 401, "INVALID_KEY");

  const secretOk = await verifySecretHash(secretKey, apiKey.secretKeyHash);
  if (!secretOk) return fail(res, 401, "INVALID_SECRET");

  if (apiKey.status !== "ACTIVE") return fail(res, 403, "KEY_INACTIVE");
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
