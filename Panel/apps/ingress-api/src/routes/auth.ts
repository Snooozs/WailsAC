import { randomBytes } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import Redis from "ioredis";
import { db, type License } from "@wails/database";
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
import {
  createControlPlaneKeyExchange,
  deriveControlPlaneSessionKeys,
  isControlPlaneCryptoConfigured,
  looksLikeControlPlaneEnvelope,
  openControlPlaneAuthRequest,
  parseControlPlaneKeyExchangeRequest,
  sealControlPlaneAuthResponse,
} from "../control-plane-crypto.js";
import { resolveCallerIp } from "../lib/client-ip.js";
import { findLicenseByCallerIp, normalizeIp } from "../lib/license-check.js";
import { createLogThrottle, describeAuthRateLimitHit } from "../lib/diagnostic-log.js";
import { resolveCallerRateLimitKey } from "../lib/rate-limit-key.js";
import { consumeRedisFixedWindow } from "../redis-rate-limit.js";
import { issuePendingSessionToken } from "../session-token.js";

export const authRouter = Router();

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
export const authRedis = new Redis(REDIS_URL);
const PENDING_SESSION_TTL_SECONDS = 45;
const AUTH_IP_LIMIT = 30;
const AUTH_LICENSE_LIMIT = 20;
const AUTH_FAILURE_LIMIT = 6;
const AUTH_RATE_WINDOW_MS = 60_000;
// One operator line per limiter and key per window: a blocked server keeps knocking.
const shouldLogAuthRateLimit = createLogThrottle(AUTH_RATE_WINDOW_MS);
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

function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("Pragma", "no-cache");
  next();
}

function rateLimitKey(scope: string, value: string): string {
  return `ingress:rate:${scope}:${hashRedisIdentifier(value)}`;
}

/** Writes one JSON response for a request, plaintext or sealed inside a control-plane envelope —
 *  the only difference between the two auth branches below. Headers (rate-limit counters, the
 *  evidence-upload protocol marker) are never secret and stay outside the envelope either way. */
type Responder = (status: number, body: Record<string, unknown>) => void;

async function consumeRateLimit(
  res: Response,
  respond: Responder,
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
  // Which limiter tripped was invisible: a customer only saw "rate limit reached". The IP scopes
  // log a digest prefix, never the address.
  const digest = hashRedisIdentifier(value);
  if (shouldLogAuthRateLimit(`${scope}:${digest}`)) {
    console.warn(describeAuthRateLimitHit(scope, digest, scope === "auth-license" ? value : undefined));
  }
  res.setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1_000)));
  respond(429, { error: "rate_limited" });
  return false;
}

async function preparseRateLimit(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!await consumeRateLimit(
      res,
      (status, body) => res.status(status).json(body),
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

/** Shared by every auth path (plaintext /auth/challenge, the legacy update-only fallback, and the
 *  decrypted control-plane body) — `respond` is how each of those wants its own error shape sent:
 *  a direct `res.json` for the plaintext callers, a sealed envelope for the encrypted one. */
async function resolveLicense(
  req: Request,
  res: Response,
  respond: Responder,
  callerIp: string
): Promise<{ callerIp: string; license: License } | null> {
  const check = await findLicenseByCallerIp(callerIp);
  if (!check.ok) {
    const failureKey = normalizeIp(callerIp) ?? resolveCallerRateLimitKey(req);
    if (!await consumeRateLimit(res, respond, "auth-failure", failureKey, AUTH_FAILURE_LIMIT)) return null;
    respond(check.status, {
      error: check.error,
      ...(check.callerIp ? { callerIp: check.callerIp } : {}),
    });
    return null;
  }
  if (!await consumeRateLimit(res, respond, "auth-license", check.license.id, AUTH_LICENSE_LIMIT)) {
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

// The control-plane envelope's ciphertext (up to control-plane-crypto.ts's MAX_HTTP_CIPHERTEXT_BYTES,
// base64-expanded) is comfortably larger than the ~200-byte plaintext auth body it wraps ever needs
// to be, but still small — this is a login handshake, not a data channel. 8kb was fine for the old
// plain body; 16kb leaves headroom for the envelope without opening a real payload-size gap.
const authJson = express.json({ limit: "16kb", strict: true });
authRouter.use(noStore);

authRouter.post("/auth/challenge", preparseRateLimit, authJson, async (req, res) => {
  const respond: Responder = (status, body) => res.status(status).json(body);
  if (!isControlPlaneCryptoConfigured()) {
    return respond(503, { error: "control_plane_unavailable" });
  }
  const request = parseControlPlaneKeyExchangeRequest(req.body, AUTH_PROTOCOL_VERSION);
  if (!request) return respond(400, { error: "invalid_body" });

  const callerIp = normalizeIp(resolveCallerIp(req));
  if (!callerIp) return respond(403, { error: "no_license_for_ip", callerIp: "unknown" });
  const resolved = await resolveLicense(req, res, respond, callerIp);
  if (!resolved) return;

  try {
    const response = await createControlPlaneKeyExchange(authRedis, callerIp, request);
    respond(200, response);
  } catch (error) {
    console.error("[control-plane] failed to create key exchange", error);
    respond(503, { error: "control_plane_unavailable" });
  }
});

/**
 * The one encrypted round trip of the handshake. Every response on this path — success AND every
 * error — goes back sealed in the same envelope: once a caller has proven it can encrypt a
 * request, replying in plaintext would both be undecryptable to it and would leak whichever of
 * "rate limited" / "no license for this IP" / "you need to update" applied, over a channel this
 * whole layer exists to keep opaque to an on-path observer.
 */
async function handleEncryptedAuth(req: Request, res: Response): Promise<void> {
  const callerIp = normalizeIp(resolveCallerIp(req));
  if (!callerIp) {
    res.status(400).json({ error: "invalid_body" });
    return;
  }

  const opened = await openControlPlaneAuthRequest(authRedis, callerIp, req.body);
  if (!opened) {
    // No master key was ever recovered here — an expired/unknown/replayed exchange, a caller-IP
    // mismatch against the one the exchange was bound to, or a corrupt ciphertext. There is
    // nothing to encrypt a response with, so this one answer is necessarily plaintext; it reveals
    // only "the handshake itself didn't work", the same as any other connection failure.
    res.status(400).json({ error: "control_plane_exchange_invalid" });
    return;
  }
  const { context } = opened;
  let responded = false;
  const respond: Responder = (status, body) => {
    if (responded) return;
    responded = true;
    try {
      const envelope = sealControlPlaneAuthResponse(context, status, body);
      res.status(200).json(envelope);
    } catch (error) {
      console.error("[control-plane] failed to seal /auth response", error);
      if (!res.headersSent) res.status(500).json({ error: "internal_error" });
    }
  };

  try {
    const parsed = authSchema.safeParse(opened.body);
    if (!parsed.success || parsed.data.protocolVersion !== AUTH_PROTOCOL_VERSION) {
      respond(400, { error: "invalid_body" });
      return;
    }
    if (parsed.data.policySchemaVersion !== POLICY_SCHEMA_VERSION) {
      respond(426, {
        error: "policy_schema_upgrade_required",
        protocolVersion: AUTH_PROTOCOL_VERSION,
        policySchemaVersion: POLICY_SCHEMA_VERSION,
        supportedProtocolVersions: SUPPORTED_AUTH_PROTOCOL_VERSIONS,
        supportedPolicySchemaVersions: SUPPORTED_POLICY_SCHEMA_VERSIONS,
      });
      return;
    }

    const resolved = await resolveLicense(req, res, respond, callerIp);
    if (!resolved) return;

    let license = resolved.license;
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
    const updateRequired = Boolean(
      latest && compareWailsVersions(latest.version, parsed.data.version) > 0
    );
    const latestVersion = updateRequired ? latest!.version : parsed.data.version;
    const sessionMode = await resolveAuthenticatedSessionMode(license.ownerId, updateRequired);
    const sessionToken = generateSessionToken();
    // deriveControlPlaneSessionKeys must run before respond() zeroes context.masterKey below —
    // both read the same buffer, neither mutates it, order between them only matters relative to
    // the zeroing in the finally block.
    const controlPlane = deriveControlPlaneSessionKeys(context);
    await issuePendingSessionToken(authRedis, sessionToken, {
      licenseId: license.id,
      callerIp,
      bootId: parsed.data.bootId,
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      clientVersion: parsed.data.version,
      sessionMode,
      ...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
      controlPlane,
    }, PENDING_SESSION_TTL_SECONDS);

    res.setHeader("X-Wails-Evidence-Upload", "one-shot-v1");
    respond(200, {
      sessionToken,
      latestVersion,
      protocolVersion: AUTH_PROTOCOL_VERSION,
      policySchemaVersion: POLICY_SCHEMA_VERSION,
      sessionMode,
      capabilities: AUTH_CAPABILITIES,
    });
  } catch (error) {
    console.error("[control-plane] /auth handler failed", error);
    respond(500, { error: "internal_error" });
  } finally {
    context.masterKey.fill(0);
  }
}

authRouter.post("/auth", preparseRateLimit, authJson, async (req, res) => {
  if (looksLikeControlPlaneEnvelope(req.body)) {
    return handleEncryptedAuth(req, res);
  }

  const parsed = authSchema.safeParse(req.body);
  if (!parsed.success) {
    const legacy = legacyUpdateAuthSchema.safeParse(req.body);
    if (!legacy.success) return res.status(400).json({ error: "invalid_body" });

    const respond: Responder = (status, body) => res.status(status).json(body);
    const callerIp = normalizeIp(resolveCallerIp(req));
    if (!callerIp) return respond(403, { error: "no_license_for_ip", callerIp: "unknown" });
    const resolved = await resolveLicense(req, res, respond, callerIp);
    if (!resolved) return;
    const releases = await db.version.findMany({
      where: { bundle: { isNot: null }, isActive: true },
      select: { version: true },
    });
    const latest = latestWailsVersion(releases);
    if (!latest || compareWailsVersions(latest.version, legacy.data.version) <= 0) {
      return res.status(426).json({ error: "protocol_upgrade_required" });
    }

    const sessionToken = generateSessionToken();
    await issuePendingSessionToken(authRedis, sessionToken, {
      licenseId: resolved.license.id,
      callerIp,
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

  // The current protocol version may only ever arrive through the encrypted envelope handled
  // above — never as a plain body, even one that is otherwise well-formed. A plaintext request
  // claiming it is either a downgrade attempt or a build that skipped the key exchange; treating
  // it as legitimate would make the whole control-plane layer optional for an attacker who simply
  // declines to use it. protocolError() below cannot catch this case on its own: it only compares
  // protocolVersion against the constant, and this is the one value where they match.
  if (parsed.data.protocolVersion === AUTH_PROTOCOL_VERSION) {
    return res.status(400).json({ error: "control_plane_required" });
  }
  // Every other protocolVersion is answered by protocolError's existing 426, which drives the
  // resource's own self-healing legacy-update path — unchanged from before this file's crypto
  // layer existed.
  protocolError(res, parsed.data.protocolVersion, parsed.data.policySchemaVersion);
});
