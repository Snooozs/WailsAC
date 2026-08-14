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
  parseInstallationIdentity,
  verifyAuthProof,
  type AuthProofFields,
  type IngressSessionMode,
} from "../auth-protocol.js";
import { resolveCallerIp } from "../lib/client-ip.js";
import { findLicenseByCallerIp, normalizeIp } from "../lib/license-check.js";
import { resolveCallerRateLimitKey } from "../lib/rate-limit-key.js";
import {
  hasActiveInstallationRotation,
  isUnenrolledInstallationIdentity,
  resolveInstallationEnrollmentMode,
} from "../installation-enrollment.js";
import { consumeRedisFixedWindow } from "../redis-rate-limit.js";
import { issuePendingSessionToken } from "../session-token.js";

export const authRouter = Router();

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
export const authRedis = new Redis(REDIS_URL);
const AUTH_CHALLENGE_TTL_SECONDS = 30;
const PENDING_SESSION_TTL_SECONDS = 45;
const AUTH_IP_LIMIT = 30;
const AUTH_LICENSE_LIMIT = 20;
const AUTH_FAILURE_LIMIT = 6;
const AUTH_RATE_WINDOW_MS = 60_000;
const BOOT_ID_PATTERN = /^[a-f0-9]{64}$/;
const KEY_ID_PATTERN = /^[a-f0-9]{64}$/;
const CHALLENGE_PATTERN = /^[a-f0-9]{64}$/;

const authIdentitySchema = z.object({
  version: z.string().trim().max(64).refine(isValidWailsVersion),
  protocolVersion: z.number().int().min(1).max(1_000),
  policySchemaVersion: z.number().int().min(1).max(1_000),
  bootId: z.string().regex(BOOT_ID_PATTERN),
  keyId: z.string().regex(KEY_ID_PATTERN),
  publicKey: z.string().min(1).max(128),
  serverName: z.string().trim().min(1).max(100).optional(),
}).strict();

const authProofSchema = authIdentitySchema.extend({
  challenge: z.string().regex(CHALLENGE_PATTERN),
  signature: z.string().min(1).max(128),
}).strict();

const legacyUpdateAuthSchema = z.object({
  version: z.string().trim().max(64).refine(isValidWailsVersion),
  serverName: z.string().trim().min(1).max(100).optional(),
}).strict();

type ChallengeRecord = AuthProofFields & {
  licenseId: string;
  callerIp: string;
  enrollmentMode: "existing" | "enroll" | "rotate";
  previousKeyId?: string;
};

function challengeKey(challenge: string): string {
  return `ingress:auth-challenge:${hashRedisIdentifier(challenge)}`;
}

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

  // Local development intentionally runs an unpackaged resource with AUTO_UPDATE disabled. The
  // matching integrity exemption is already decided from the license owner's database role; make
  // the update session follow that same server-owned trust boundary. Nothing in the auth payload,
  // resource files, environment, or server.cfg can request this exemption. Customer licenses stay
  // update-only until they run the latest signed release.
  const owner = await db.user.findUnique({ where: { id: ownerId }, select: { isAdmin: true } });
  return owner?.isAdmin ? "full" : "update_only";
}

const authJson = express.json({ limit: "8kb", strict: true });
authRouter.use(noStore);

authRouter.post("/auth/challenge", preparseRateLimit, authJson, async (req, res) => {
  const parsed = authIdentitySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  if (protocolError(res, parsed.data.protocolVersion, parsed.data.policySchemaVersion)) return;
  const identity = parseInstallationIdentity(parsed.data.publicKey, parsed.data.keyId);
  if (!identity) return res.status(400).json({ error: "invalid_installation_identity" });

  const resolved = await resolveLicense(req, res);
  if (!resolved) return;
  const mode = resolveInstallationEnrollmentMode(
    resolved.license,
    identity.keyId,
    identity.publicKey,
    new Date()
  );
  if (!mode.ok) {
    return res.status(mode.error === "installation_key_rotation_required" ? 409 : 403)
      .json({ error: mode.error });
  }

  const challenge = randomBytes(32).toString("hex");
  const record: ChallengeRecord = {
    challenge,
    version: parsed.data.version,
    protocolVersion: parsed.data.protocolVersion,
    policySchemaVersion: parsed.data.policySchemaVersion,
    bootId: parsed.data.bootId,
    keyId: identity.keyId,
    publicKey: identity.publicKey,
    ...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
    licenseId: resolved.license.id,
    callerIp: normalizeIp(resolved.callerIp)!,
    enrollmentMode: mode.mode,
    ...(mode.previousKeyId ? { previousKeyId: mode.previousKeyId } : {}),
  };
  await authRedis.set(
    challengeKey(challenge),
    JSON.stringify(record),
    "EX",
    AUTH_CHALLENGE_TTL_SECONDS,
    "NX"
  );
  res.json({
    challenge,
    expiresInSeconds: AUTH_CHALLENGE_TTL_SECONDS,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
  });
});

authRouter.post("/auth", preparseRateLimit, authJson, async (req, res) => {
  const parsed = authProofSchema.safeParse(req.body);
  if (!parsed.success) {
    const legacy = legacyUpdateAuthSchema.safeParse(req.body);
    if (!legacy.success) return res.status(400).json({ error: "invalid_body" });

    // A v3 resource cannot perform the new key proof yet, but cutting it off would also cut it
    // off from the signed updater that installs v4. Permit exactly one migration capability:
    // an unbound IP-pinned installation may obtain a short update-only socket for a strictly newer
    // signed bundle. It receives no normal message capability and this path becomes impossible
    // as soon as the v4 key enrolls automatically on its first successful proof.
    const resolved = await resolveLicense(req, res);
    if (!resolved) return;
    if (!isUnenrolledInstallationIdentity(resolved.license)) {
      return res.status(403).json({ error: "installation_identity_mismatch" });
    }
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
      callerIp: normalizeIp(resolved.callerIp)!,
      installationKeyId: null,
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
  const identity = parseInstallationIdentity(parsed.data.publicKey, parsed.data.keyId);
  if (!identity) return res.status(400).json({ error: "invalid_installation_identity" });

  const resolved = await resolveLicense(req, res);
  if (!resolved) return;
  const rawChallenge = await authRedis.getdel(challengeKey(parsed.data.challenge));
  if (!rawChallenge) return res.status(401).json({ error: "auth_challenge_expired" });

  let challenge: ChallengeRecord;
  try {
    challenge = JSON.parse(rawChallenge) as ChallengeRecord;
  } catch {
    return res.status(401).json({ error: "auth_challenge_invalid" });
  }
  const proofFields: AuthProofFields = {
    challenge: parsed.data.challenge,
    version: parsed.data.version,
    protocolVersion: parsed.data.protocolVersion,
    policySchemaVersion: parsed.data.policySchemaVersion,
    bootId: parsed.data.bootId,
    keyId: parsed.data.keyId,
    publicKey: parsed.data.publicKey,
    ...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
  };
  const callerIp = normalizeIp(resolved.callerIp);
  if (
    !callerIp
    || challenge.licenseId !== resolved.license.id
    || challenge.callerIp !== callerIp
    || challenge.challenge !== proofFields.challenge
    || challenge.version !== proofFields.version
    || challenge.protocolVersion !== proofFields.protocolVersion
    || challenge.policySchemaVersion !== proofFields.policySchemaVersion
    || challenge.bootId !== proofFields.bootId
    || challenge.keyId !== proofFields.keyId
    || challenge.publicKey !== proofFields.publicKey
    || (challenge.serverName ?? "") !== (proofFields.serverName ?? "")
    || !verifyAuthProof(proofFields, parsed.data.signature, identity)
  ) {
    if (!await consumeRateLimit(res, "auth-proof-failure", resolved.license.id, AUTH_FAILURE_LIMIT)) {
      return;
    }
    return res.status(403).json({ error: "installation_proof_rejected" });
  }

  const now = new Date();
  if (challenge.enrollmentMode === "enroll") {
    const update = await db.license.updateMany({
      where: {
        id: resolved.license.id,
        installationKeyId: null,
        installationPublicKey: null,
        installationRotationPending: false,
        installationEnrollmentExpiresAt: { gt: now },
      },
      data: {
        installationKeyId: identity.keyId,
        installationPublicKey: identity.publicKey,
        installationEnrolledAt: now,
        installationEnrollmentExpiresAt: null,
        installationRotationPending: false,
      },
    });
    if (update.count !== 1) {
      return res.status(409).json({ error: "installation_enrollment_state_changed" });
    }
  } else if (challenge.enrollmentMode === "rotate") {
    if (!challenge.previousKeyId) {
      return res.status(409).json({ error: "installation_enrollment_state_changed" });
    }
    const update = await db.license.updateMany({
      where: {
        id: resolved.license.id,
        installationKeyId: challenge.previousKeyId,
        installationRotationPending: true,
        installationEnrollmentExpiresAt: { gt: now },
      },
      data: {
        installationKeyId: identity.keyId,
        installationPublicKey: identity.publicKey,
        installationEnrolledAt: now,
        installationEnrollmentExpiresAt: null,
        installationRotationPending: false,
      },
    });
    if (update.count !== 1) {
      return res.status(409).json({ error: "installation_enrollment_state_changed" });
    }
  } else {
    // Re-evaluate against the fresh row loaded for the proof request. A rotation window may have
    // opened after the challenge was issued; such a stale challenge must not mint a session.
    const currentMode = resolveInstallationEnrollmentMode(
      resolved.license,
      identity.keyId,
      identity.publicKey,
      now
    );
    if (!currentMode.ok || currentMode.mode !== "existing") {
      const error = currentMode.ok
        ? "installation_enrollment_state_changed"
        : currentMode.error;
      return res.status(error === "installation_key_rotation_required" ? 409 : 403)
        .json({ error });
    }
  }

  const license = await db.license.findUnique({ where: { id: resolved.license.id } });
  if (
    !license
    || license.installationKeyId !== identity.keyId
    || license.installationPublicKey !== identity.publicKey
    || hasActiveInstallationRotation(license, now)
  ) return res.status(403).json({ error: "installation_identity_mismatch" });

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
  await issuePendingSessionToken(authRedis, sessionToken, {
    licenseId: license.id,
    callerIp,
    installationKeyId: identity.keyId,
    bootId: parsed.data.bootId,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    clientVersion: parsed.data.version,
    sessionMode,
    ...(parsed.data.serverName ? { serverName: parsed.data.serverName } : {}),
  }, PENDING_SESSION_TTL_SECONDS);

  res.setHeader("X-Wails-Evidence-Upload", "one-shot-v1");
  res.json({
    sessionToken,
    latestVersion,
    protocolVersion: AUTH_PROTOCOL_VERSION,
    policySchemaVersion: POLICY_SCHEMA_VERSION,
    sessionMode,
    capabilities: AUTH_CAPABILITIES,
  });
});
