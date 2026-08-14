import { Router } from "express";
import { z } from "zod";
import { canonicalizeIpAddress } from "@wails/crypto";
import { db, Prisma } from "@wails/database";
import {
  DEFAULT_LICENSE_CONFIGURATION,
  isLegacyDetectionPolicy,
  legacyDetectionPolicyCompatibilityErrors,
  latestWailsVersion,
  type LicenseConfiguration,
  type LicenseSettings,
  type LegacyDetectionPolicy,
} from "@wails/types";
import {
  getAccessibleLicenseWhere,
  getLicenseForOwnerOrPlatformAdmin,
  getLicenseForPermission,
  getOwnedLicense,
} from "../lib/license-access.js";
import { withLicenseConfigurationDefaults } from "../lib/license-configuration.js";
import { computeHealthStatus } from "../lib/health-status.js";
import {
  invalidateLicenseWebhookCache,
  isDiscordWebhookUrl,
  isLicenseWebhookSetting,
} from "../lib/discord-webhooks.js";
import {
  defaultLicenseConfiguration,
  defaultLicenseSettings,
  licenseSettingKeys,
  withLicenseSettingsDefaults,
} from "../lib/license-configuration.js";
import {
  publishLicensePolicySnapshot,
  updateLicenseWithPolicyRevision,
} from "../lib/license-policy.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";
import { serializeLicense, serializeServerInfo, serializeServerMetric } from "../serialize.js";

export const licensesRouter = Router({ caseSensitive: true });

licensesRouter.get("/licenses", async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const baseWhere = await getAccessibleLicenseWhere(req.user!);
  const licenses = await db.license.findMany({
    // `baseWhere` itself contains an OR (owner/member/temporary staff access). Spreading a
    // search OR beside it used to overwrite that authorization OR completely, turning the
    // search parameter into a cross-tenant IDOR. Keep authorization and search as independent
    // AND operands so no filter supplied by the caller can replace the tenant boundary.
    where: search
      ? {
          AND: [
            baseWhere,
            { serverName: { contains: search, mode: "insensitive" as const } },
          ],
        }
      : baseWhere,
    orderBy: { createdAt: "desc" },
  });
  res.json(licenses.map((license) => serializeLicense(license)));
});

licensesRouter.get("/licenses/server-info", async (req, res) => {
  const licenseWhere = await getAccessibleLicenseWhere(req.user!);
  const infos = await db.serverInfo.findMany({
    where: { license: licenseWhere },
    orderBy: { licenseId: "asc" },
  });
  res.json(infos.map(serializeServerInfo));
});

licensesRouter.get("/licenses/:id", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(serializeLicense(license));
});

licensesRouter.get("/licenses/:id/info", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const info = await db.serverInfo.findUnique({ where: { licenseId: license.id } });
  if (!info) return res.status(404).json({ error: "not_found" });
  res.json(serializeServerInfo(info));
});

// Per-license counterpart to /admin/server-health's aggregate row — same `onLatest`/`allPassed`
// computation, scoped to one license (owner-or-admin, matching every other /licenses/:id route
// here) instead of every server in the DB. `checks` mirrors ServerInfo.health as reported by the
// FiveM client's healthReport message (apps/ingress-api/src/handlers.ts's handleHealthReport).
licensesRouter.get("/licenses/:id/health", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(404).json({ error: "not_found" });
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const info = await db.serverInfo.findUnique({ where: { licenseId: license.id } });
  if (!info) return res.status(404).json({ error: "not_found" });

  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { version: true },
  });
  const latest = latestWailsVersion(releases);
  const latestVersion = latest?.version ?? null;
  const checks = (info.health as Record<string, boolean> | null) ?? {};

  res.json({
    licenseId: info.licenseId,
    version: info.version,
    onLatest: info.version === latestVersion,
    checks,
    allPassed: Object.values(checks).every(Boolean),
    // Combined status (2026-07-24), same computation as /admin/server-health - see
    // lib/health-status.ts. Uses only devlog severityCounts, never decrypts message content:
    // the license owner sees this status, same as the checks badge always has been, but never
    // the underlying devlog detail (staff-only, see /admin/devlogs).
    status: await computeHealthStatus(info.licenseId, checks),
    lastActiveAt: (info.lastActiveAt ?? info.updatedAt).toISOString(),
  });
});

licensesRouter.get("/licenses/:id/metrics", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const metrics = await db.serverMetrics.findMany({
    where: {
      licenseId: license.id,
      timestamp: { gte: new Date(Date.now() - 30 * 86_400_000) },
    },
    orderBy: { timestamp: "desc" },
    take: 30 * 24,
  });
  res.json(metrics.reverse().map(serializeServerMetric));
});

// Plain IPv4/IPv6 address, no port — this is the source IP the ingress-api sees on incoming
// requests from the FiveM server, not a game-port-qualified address.
function isDiscordInviteUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:") return false;
    if (hostname === "discord.gg" || hostname === "www.discord.gg") return url.pathname.length > 1;
    return (hostname === "discord.com" || hostname === "www.discord.com") && url.pathname.startsWith("/invite/");
  } catch {
    return false;
  }
}

const settingsSchema = z.object({
  serverName: z.string().min(1).max(64).optional(),
  serverIp: z
    .string()
    .trim()
    .max(64)
    .refine((value) => value === "" || canonicalizeIpAddress(value) !== null, {
      message: "invalid_ip",
    })
    .transform((value) => value === "" ? "" : canonicalizeIpAddress(value)!)
    .optional(),
  appealDiscordUrl: z
    .string()
    .trim()
    .refine((v) => v === "" || isDiscordInviteUrl(v), { message: "invalid_discord_url" })
    .optional(),
  gameplayProofEnabled: z.boolean().optional(),
});

function isMissingActiveDownstreamOwner(error: unknown, licenseId: string): boolean {
  return error instanceof Error
    && error.message === `no_active_downstream_owner:${licenseId}`;
}

const INSTALLATION_ENROLLMENT_WINDOW_MS = 5 * 60_000;
const installationEnrollmentSchema = z.object({
  rotate: z.boolean(),
}).strict();

type InstallationIdentityStatusSource = {
  installationKeyId: string | null;
  installationPublicKey: string | null;
  installationEnrolledAt: Date | null;
  installationEnrollmentExpiresAt: Date | null;
  installationRotationPending: boolean;
};

function serializeInstallationIdentityStatus(license: InstallationIdentityStatusSource) {
  const hasKeyId = Boolean(license.installationKeyId);
  const hasPublicKey = Boolean(license.installationPublicKey);
  return {
    state: hasKeyId === hasPublicKey
      ? hasKeyId ? "enrolled" as const : "unenrolled" as const
      : "inconsistent" as const,
    enrolledAt: license.installationEnrolledAt?.toISOString() ?? null,
    enrollmentExpiresAt: license.installationEnrollmentExpiresAt?.toISOString() ?? null,
    rotationPending: license.installationRotationPending,
  };
}

async function invalidateInstallationSession(licenseId: string, reason: string): Promise<boolean> {
  try {
    await publishDownstreamEventRequired(licenseId, {
      type: "session:invalidate",
      reason,
    });
    return true;
  } catch (error) {
    // No owner means the server is offline, so there is no live session to revoke. The database
    // state remains authoritative for every future HTTP challenge and WebSocket upgrade.
    if (isMissingActiveDownstreamOwner(error, licenseId)) return true;
    console.error(`Failed to invalidate installation session for ${licenseId}`, error);
    return false;
  }
}

licensesRouter.patch("/licenses/:id", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  if (parsed.data.serverIp !== undefined) {
    const pinOwner = await getLicenseForOwnerOrPlatformAdmin(
      req.params.id,
      req.user!
    );
    if (!pinOwner) {
      return res.status(403).json({ error: "server_ip_owner_required" });
    }
  }

  const nextServerIp = parsed.data.serverIp !== undefined ? parsed.data.serverIp || null : undefined;
  // Re-attempt invalidation when a submitted pin already equals the committed value. A previous
  // request can commit the DB change and then fail delivery; treating the retry as a no-op would
  // let that real delivery failure be bypassed by clicking Save twice.
  const previousIpSessionNeedsInvalidation = license.serverIp !== null && nextServerIp !== undefined;

  try {
    if (nextServerIp) {
      const existingPin = await db.license.findUnique({
        where: { serverIp: nextServerIp },
        select: { id: true },
      });
      if (existingPin && existingPin.id !== license.id) {
        return res.status(409).json({ error: "ip_already_in_use" });
      }
    }

    const policyChanged = parsed.data.gameplayProofEnabled !== undefined;
    const updated = await updateLicenseWithPolicyRevision(
      license.id,
      {
        ...(parsed.data.serverName !== undefined ? { serverName: parsed.data.serverName } : {}),
        ...(nextServerIp !== undefined ? { serverIp: nextServerIp } : {}),
        ...(parsed.data.appealDiscordUrl !== undefined
          ? { appealDiscordUrl: parsed.data.appealDiscordUrl || null }
          : {}),
        ...(parsed.data.gameplayProofEnabled !== undefined
          ? { gameplayProofEnabled: parsed.data.gameplayProofEnabled }
          : {}),
      },
      policyChanged
    );
    // The old IP's server may still have an open ingress WebSocket, authenticated against a
    // now-stale in-memory copy of this license (the session is never re-checked against the DB
    // after connect - see apps/ingress-api/src/ws.ts). Without this, it would keep running on the
    // old IP indefinitely alongside whatever now legitimately connects from the new one.
    if (previousIpSessionNeedsInvalidation) {
      try {
        await publishDownstreamEventRequired(license.id, {
          type: "session:invalidate",
          reason: "server_ip_changed",
        });
      } catch (error) {
        // An offline server has no stale socket to revoke. That is the successful terminal state,
        // not a delivery failure: the DB pin is already authoritative and a future connection is
        // authenticated against the new IP. Active-owner delivery failures still fail closed.
        if (!isMissingActiveDownstreamOwner(error, license.id)) {
          // The DB pin is already authoritative and ingress revalidates it independently every
          // 15 seconds. Still report that immediate revocation was not delivered; silently
          // returning success here would overstate the trust-boundary change.
          console.error(`Failed to invalidate active session for ${license.id}`, error);
          return res.status(503).json({ error: "session_invalidation_failed" });
        }
      }
    }
    if (policyChanged) {
      try {
        await publishLicensePolicySnapshot(updated);
      } catch (error) {
        // The database commit is authoritative and heartbeat/getPolicy reconciliation will still
        // converge. Report the failed low-latency wake-up so the caller never mistakes it for a
        // fully delivered live update.
        console.error(`Failed to publish policy revision ${updated.policyRevision} for ${license.id}`, error);
        return res.status(503).json({
          error: "policy_publish_failed",
          policyRevision: updated.policyRevision,
        });
      }
    }
    res.json(serializeLicense(updated));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return res.status(409).json({ error: "ip_already_in_use" });
    }
    throw err;
  }
});

licensesRouter.get("/licenses/:id/installation-enrollment", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(serializeInstallationIdentityStatus(license));
});

licensesRouter.post("/licenses/:id/installation-enrollment", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const parsed = installationEnrollmentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const hasKeyId = Boolean(license.installationKeyId);
  const hasPublicKey = Boolean(license.installationPublicKey);
  if (hasKeyId !== hasPublicKey) {
    return res.status(409).json({ error: "installation_identity_inconsistent" });
  }
  const enrolled = hasKeyId && hasPublicKey;
  if (enrolled !== parsed.data.rotate) {
    return res.status(409).json({
      error: enrolled
        ? "installation_already_enrolled"
        : "installation_not_enrolled",
    });
  }

  const updated = await db.license.update({
    where: { id: license.id },
    data: {
      installationEnrollmentExpiresAt: new Date(
        Date.now() + INSTALLATION_ENROLLMENT_WINDOW_MS
      ),
      installationRotationPending: parsed.data.rotate,
    },
  });
  if (!(await invalidateInstallationSession(
    license.id,
    parsed.data.rotate ? "installation_rotation_opened" : "installation_enrollment_opened"
  ))) {
    return res.status(503).json({ error: "session_invalidation_failed" });
  }
  res.json(serializeInstallationIdentityStatus(updated));
});

licensesRouter.delete("/licenses/:id/installation-enrollment", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const updated = await db.license.update({
    where: { id: license.id },
    data: {
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    },
  });
  if (!(await invalidateInstallationSession(license.id, "installation_enrollment_closed"))) {
    return res.status(503).json({ error: "session_invalidation_failed" });
  }
  res.json(serializeInstallationIdentityStatus(updated));
});

licensesRouter.get("/licenses/:id/configuration", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(withLicenseConfigurationDefaults(license.configuration as LicenseConfiguration));
});

const settingValueSchema = z.union([
  z.boolean(),
  z.number().finite(),
  z.string().max(2048),
  z.array(z.string().max(256)).max(256),
  z.custom((value) => isLegacyDetectionPolicy(value), "invalid_legacy_detection_policy"),
  z.null(),
]);
const settingsSchemaV2 = z
  .record(z.string().min(1).max(64), settingValueSchema)
  .refine(
    (settings) => Object.keys(settings).every((key) => licenseSettingKeys.has(key)),
    { message: "unknown_setting" }
  )
  .superRefine((settings, ctx) => {
    for (const [key, value] of Object.entries(settings)) {
      if (!isLicenseWebhookSetting(key)) continue;
      if (typeof value !== "string" || (value !== "" && !isDiscordWebhookUrl(value))) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "invalid_discord_webhook_url",
        });
      }
    }
  });

licensesRouter.get("/licenses/:id/settings", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings));
});

licensesRouter.patch("/licenses/:id/settings", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });
  const parsed = settingsSchemaV2.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  const settings = withLicenseSettingsDefaults(parsed.data as LicenseSettings);
  const configuration = withLicenseConfigurationDefaults(
    license.configuration as LicenseConfiguration
  );
  const compatibilityErrors = legacyDetectionPolicyCompatibilityErrors(
    configuration,
    settings.LegacyDetectionPolicy as LegacyDetectionPolicy
  );
  if (compatibilityErrors.length > 0) {
    return res.status(400).json({
      error: "legacy_policy_incompatible",
      details: compatibilityErrors,
    });
  }
  const updated = await updateLicenseWithPolicyRevision(
    license.id,
    { settings },
    true
  );
  invalidateLicenseWebhookCache(license.id);
  try {
    await publishLicensePolicySnapshot(updated);
  } catch (error) {
    console.error(`Failed to publish policy revision ${updated.policyRevision} for ${license.id}`, error);
    return res.status(503).json({
      error: "policy_publish_failed",
      policyRevision: updated.policyRevision,
    });
  }
  res.json(withLicenseSettingsDefaults((updated.settings ?? {}) as LicenseSettings));
});

const configurationKeys = new Set(Object.keys(DEFAULT_LICENSE_CONFIGURATION));
const configurationSchema = z
  .record(z.string().min(1).max(64), z.boolean())
  .refine(
    (configuration) => Object.keys(configuration).every((key) => configurationKeys.has(key)),
    { message: "unknown_detection" }
  );

const policyUpdateSchema = z.object({
  configuration: configurationSchema,
  settings: settingsSchemaV2,
}).strict();

/** Configuration toggles and their editable legacy lists form one policy. Saving them through
 * one route prevents a valid final state from being rejected because one of the two older,
 * separate endpoints observed an invalid intermediate state. */
licensesRouter.patch("/licenses/:id/policy", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = policyUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });
  }

  const configuration = withLicenseConfigurationDefaults(parsed.data.configuration);
  const settings = withLicenseSettingsDefaults(parsed.data.settings as LicenseSettings);
  const compatibilityErrors = legacyDetectionPolicyCompatibilityErrors(
    configuration,
    settings.LegacyDetectionPolicy as LegacyDetectionPolicy
  );
  if (compatibilityErrors.length > 0) {
    return res.status(400).json({
      error: "legacy_policy_incompatible",
      details: compatibilityErrors,
    });
  }

  const updated = await updateLicenseWithPolicyRevision(
    license.id,
    { configuration, settings },
    true
  );
  invalidateLicenseWebhookCache(license.id);
  try {
    await publishLicensePolicySnapshot(updated);
  } catch (error) {
    console.error(`Failed to publish policy revision ${updated.policyRevision} for ${license.id}`, error);
    return res.status(503).json({
      error: "policy_publish_failed",
      policyRevision: updated.policyRevision,
    });
  }
  res.json({
    configuration: withLicenseConfigurationDefaults(updated.configuration as LicenseConfiguration),
    settings: withLicenseSettingsDefaults((updated.settings ?? {}) as LicenseSettings),
  });
});

licensesRouter.patch("/licenses/:id/configuration", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = configurationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const configuration = withLicenseConfigurationDefaults(parsed.data);
  const settings = withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings);
  const compatibilityErrors = legacyDetectionPolicyCompatibilityErrors(
    configuration,
    settings.LegacyDetectionPolicy as LegacyDetectionPolicy
  );
  if (compatibilityErrors.length > 0) {
    return res.status(400).json({
      error: "legacy_policy_incompatible",
      details: compatibilityErrors,
    });
  }
  const updated = await updateLicenseWithPolicyRevision(
    license.id,
    { configuration },
    true
  );
  try {
    await publishLicensePolicySnapshot(updated);
  } catch (error) {
    console.error(`Failed to publish policy revision ${updated.policyRevision} for ${license.id}`, error);
    return res.status(503).json({
      error: "policy_publish_failed",
      policyRevision: updated.policyRevision,
    });
  }
  res.json(configuration);
});
