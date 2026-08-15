import { randomBytes } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import Redis from "ioredis";
import { db } from "@wails/database";
import { generateSessionToken } from "@wails/crypto";
import {
  compareWailsVersions,
  isValidWailsVersion,
  latestWailsVersion,
  toLicensePolicySnapshot,
} from "@wails/types";
import {
  AUTH_CAPABILITIES,
  AUTH_PROTOCOL_VERSION,
  LEGACY_UPDATE_PROTOCOL_VERSION,
  POLICY_SCHEMA_VERSION,
  SUPPORTED_AUTH_PROTOCOL_VERSIONS,
  SUPPORTED_POLICY_SCHEMA_VERSIONS,
  hashRedisIdentifier,
  type IngressSessionMode,
} from "../auth-protocol.js";
import { resolveCallerIp } from "../lib/client-ip.js";
import { findLicenseByCallerIp, normalizeIp } from "../lib/license-check.js";
import { resolveCallerRateLimitKey } from "../lib/rate-limit-key.js";
import { consumeRedisFixedWindow } from "../redis-rate-limit.js";
import { issuePendingSessionToken } from "../session-token.js";
import { isInstallableUpdateRelease } from "../update-release-contract.js";

export const authRouter = Router();

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
export const authRedis = new Redis(REDIS_URL);
const PENDING_SESSION_TTL_SECONDS = 45;
const AUTH_IP_LIMIT = 30;
const AUTH_LICENSE_LIMIT = 20;
const AUTH_FAILURE_LIMIT = 6;
const AUTH_RATE_WINDOW_MS = 60_000;
const BOOT_ID_PATTERN = /^[a-f0-9]{64}$/;

const authSchema = z.object({
  version: z.string().trim().max(64).refine(isValidWailsVersion),
  protocolVersion: z.number().int().min(1).max(1_000),
  policySchemaVersion: z.number().int().min(1).max(1_000),
  bootId: z.string().regex(BOOT_ID_PATTERN),
  serverName: z.string().trim().min(1).max(100).optional(),
}).passthrough();

const legacyUpdateAuthSchema = z.object({
  version: z.string().trim().max(64).refine(isValidWailsVersion),
  serverName: z.string().trim().min(1).max(100).optional(),
}).strict();

// Existing v4 resources call the former two-step endpoint before POST /auth. Keep a stateless
// compatibility response for that rolling-update window; no key, signature, challenge record or
// database binding is read or created. New resources call POST /auth directly.
const LEGACY_PROOF_CAPABILITIES = Object.freeze([
  "installation-ed25519-v1",
  ...AUTH_CAPABILITIES,
]);

function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("Pragma", "no-cache");
  next();
}

function rateLimitKey(scope: string, value: string): string {
  return `ingress:rate:${scope}:${hashRedisIdentifier(value)}`;
}

async function consumeRateLimit(
  res: Response,
  scope: string,
  value: string,
  limit: number
): Promise<boolean> {
  const result = await consumeRedisFixedWindow(
    authRedis,
    rateLimitKey(scope, value),
    limit,
    AUTH_RATE_WINDOW_MS
  );
  res.setHeader("RateLimit-Limit", String(limit));
  res.setHeader("RateLimit-Remaining", String(result.remaining));
  if (result.allowed) return true;
  res.setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1_000)));
  res.status(429).json({ error: "rate_limited" });
  return false;
}

async function preparseRateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!await consumeRateLimit(
      res,
      "auth-ip",
      resolveCallerRateLimitKey(req),
      AUTH_IP_LIMIT
    )) return;
    next();
  } catch {
    res.status(503).json({ error: "service_unavailable" });
  }
}

function protocolError(res: Response, protocolVersion: number, policySchemaVersion: number): boolean {
  if (
    protocolVersion === AUTH_PROTOCOL_VERSION
    && policySchemaVersion === POLICY_SCHEMA_VERSION
  ) return false;
  res.status(426).json({
    error: protocolVersion !== AUTH_PROTOCOL_VERSION
      ? "protocol_upgrade_required"
      : "policy_schema_upgrade_required",
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    supportedProtocolVersions: SUPPORTED_AUTH_PROTOCOL_VERSIONS,
    supportedPolicySchemaVersions: SUPPORTED_POLICY_SCHEMA_VERSIONS,
  });
  return true;
}

async function resolveLicense(req: Request, res: Response) {
  const callerIp = resolveCallerIp(req);
  const check = await findLicenseByCallerIp(callerIp);
  if (!check.ok) {
    const failureKey = normalizeIp(callerIp) ?? resolveCallerRateLimitKey(req);
    if (!await consumeRateLimit(res, "auth-failure", failureKey, AUTH_FAILURE_LIMIT)) return null;
    res.status(check.status).json({
      error: check.error,
      ...(check.callerIp ? { callerIp: check.callerIp } : {}),
    });
    return null;
  }
  if (!await consumeRateLimit(res, "auth-license", check.license.id, AUTH_LICENSE_LIMIT)) {
    return null;
  }
  return { callerIp, license: check.license };
}

async function resolveAuthenticatedSessionMode(
  ownerId: string,
  updateRequired: boolean
): Promise<IngressSessionMode> {
  if (!updateRequired) return "full";
  const owner = await db.user.findUnique({ where: { id: ownerId }, select: { isAdmin: true } });
  return owner?.isAdmin ? "full" : "update_only";
}

const authJson = express.json({ limit: "8kb", strict: true });
authRouter.use(noStore);

authRouter.post("/auth/challenge", preparseRateLimit, authJson, async (req, res) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  if (protocolError(res, parsed.data.protocolVersion, parsed.data.policySchemaVersion)) return;
  const resolved = await resolveLicense(req, res);
  if (!resolved) return;
  res.json({
    challenge: randomBytes(32).toString("hex"),
    expiresInSeconds: 30,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
  });
});

authRouter.post("/auth", preparseRateLimit, authJson, async (req, res) => {
  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) {
    const legacy = legacyUpdateAuthSchema.safeParse(req.body);
    if (!legacy.success) return res.status(400).json({ error: "invalid_body" });

    const resolved = await resolveLicense(req, res);
    if (!resolved) return;
    const releases = await db.version.findMany({
      where: { bundle: { isNot: null }, isActive: true },
      select: { version: true, bundle: { select: { files: true } } },
    });
    const latest = latestWailsVersion(releases.filter(isInstallableUpdateRelease));
    if (!latest || compareWailsVersions(latest.version, legacy.data.version) <= 0) {
      return res.status(426).json({ error: "protocol_upgrade_required" });
    }

    const sessionToken = generateSessionToken();
    await issuePendingSessionToken(authRedis, sessionToken, {
      licenseId: resolved.license.id,
      callerIp: normalizeIp(resolved.callerIp)!,
      bootId: randomBytes(32).toString("hex"),
      protocolVersion: LEGACY_UPDATE_PROTOCOL_VERSION,
      policySchemaVersion: 0,
      clientVersion: legacy.data.version,
      sessionMode: "update_only",
    }, PENDING_SESSION_TTL_SECONDS);
    const policy = toLicensePolicySnapshot(resolved.license);
    res.setHeader("X-Wails-Evidence-Upload", "one-shot-v1");
    return res.json({
      serverName: resolved.license.serverName,
      ...policy,
      latestVersion: latest.version,
      sessionToken,
    });
  }
  if (protocolError(res, parsed.data.protocolVersion, parsed.data.policySchemaVersion)) return;

  const resolved = await resolveLicense(req, res);
  if (!resolved) return;
  const callerIp = normalizeIp(resolved.callerIp);
  if (!callerIp) return res.status(403).json({ error: "no_license_for_ip" });

  let license = resolved.license;
  if (parsed.data.serverName && parsed.data.serverName !== license.serverName) {
    license = await db.license.update({
      where: { id: license.id },
      data: { serverName: parsed.data.serverName },
    });
  }

  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { version: true, bundle: { select: { files: true } } },
  });
  const latest = latestWailsVersion(releases.filter(isInstallableUpdateRelease));
  const updateRequired = Boolean(
    latest && compareWailsVersions(latest.version, parsed.data.version) > 0
  );
  const latestVersion = updateRequired ? latest!.version : parsed.data.version;
  const sessionMode = await resolveAuthenticatedSessionMode(license.ownerId, updateRequired);
  const sessionToken = generateSessionToken();
  await issuePendingSessionToken(authRedis, sessionToken, {
    licenseId: license.id,
    callerIp,
    bootId: parsed.data.bootId,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    clientVersion: parsed.data.version,
    sessionMode,
    ...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
  }, PENDING_SESSION_TTL_SECONDS);

  const legacyProofPayload = typeof req.body?.signature === "string"
    && typeof req.body?.keyId === "string"
    && typeof req.body?.publicKey === "string";
  res.setHeader("X-Wails-Evidence-Upload", "one-shot-v1");
  res.json({
    sessionToken,
    latestVersion,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    sessionMode,
    capabilities: legacyProofPayload ? LEGACY_PROOF_CAPABILITIES : AUTH_CAPABILITIES,
  });
});
