import { Router } from "express";
import { z } from "zod";
import { db, Prisma } from "@wails/database";
import {
  latestWailsVersion,
  toRuntimeLicenseSettings,
  type LicenseConfiguration,
  type LicenseSettings,
} from "@wails/types";
import { getAccessibleLicenseWhere, getLicenseForPermission, getOwnedLicense } from "../lib/license-access.js";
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
import { publishDownstreamEvent } from "../realtime/hub.js";
import { serializeLicense, serializeServerInfo, serializeServerMetric } from "../serialize.js";

export const licensesRouter = Router();

licensesRouter.get("/licenses", async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const baseWhere = req.user!.isAdmin ? {} : await getAccessibleLicenseWhere(req.user!);
  const licenses = await db.license.findMany({
    where: {
      ...baseWhere,
      ...(search
        ? { OR: [{ serverName: { contains: search, mode: "insensitive" as const } }, { licenseKey: { contains: search, mode: "insensitive" as const } }] }
        : {}),
    },
    orderBy: { createdAt: "desc" },
  });
  res.json(licenses.map(serializeLicense));
});

licensesRouter.get("/licenses/server-info", async (req, res) => {
  const licenseWhere = req.user!.isAdmin ? {} : await getAccessibleLicenseWhere(req.user!);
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
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

function isValidIp(value: string): boolean {
  if (IPV4_RE.test(value)) return value.split(".").every((octet) => Number(octet) <= 255);
  return value.includes(":") && IPV6_RE.test(value);
}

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
    .refine((v) => v === "" || isValidIp(v), { message: "invalid_ip" })
    .optional(),
  appealDiscordUrl: z
    .string()
    .trim()
    .refine((v) => v === "" || isDiscordInviteUrl(v), { message: "invalid_discord_url" })
    .optional(),
  gameplayProofEnabled: z.boolean().optional(),
});

licensesRouter.patch("/licenses/:id", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body", details: parsed.error.flatten() });

  const nextServerIp = parsed.data.serverIp !== undefined ? parsed.data.serverIp || null : undefined;
  const ipChanged = nextServerIp !== undefined && nextServerIp !== license.serverIp;

  try {
    const updated = await db.license.update({
      where: { id: license.id },
      data: {
        ...(parsed.data.serverName !== undefined ? { serverName: parsed.data.serverName } : {}),
        ...(nextServerIp !== undefined ? { serverIp: nextServerIp } : {}),
        ...(parsed.data.appealDiscordUrl !== undefined
          ? { appealDiscordUrl: parsed.data.appealDiscordUrl || null }
          : {}),
        ...(parsed.data.gameplayProofEnabled !== undefined
          ? { gameplayProofEnabled: parsed.data.gameplayProofEnabled }
          : {}),
      },
    });
    // The old IP's server may still have an open ingress WebSocket, authenticated against a
    // now-stale in-memory copy of this license (the session is never re-checked against the DB
    // after connect - see apps/ingress-api/src/ws.ts). Without this, it would keep running on the
    // old IP indefinitely alongside whatever now legitimately connects from the new one.
    if (ipChanged) {
      publishDownstreamEvent(license.id, { type: "session:invalidate", reason: "server_ip_changed" });
    }
    // Gameplay-proof is consumed by the already-connected FiveM server process. Push the changed
    // value over the existing downstream channel immediately; otherwise the server would keep the
    // value it received during its last auth handshake until a reconnect.
    if (parsed.data.gameplayProofEnabled !== undefined) {
      publishDownstreamEvent(license.id, {
        type: "configuration:update",
        gameplayProofEnabled: updated.gameplayProofEnabled,
      });
    }
    res.json(serializeLicense(updated));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return res.status(409).json({ error: "ip_already_in_use" });
    }
    throw err;
  }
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
  const updated = await db.license.update({ where: { id: license.id }, data: { settings } });
  invalidateLicenseWebhookCache(license.id);
  publishDownstreamEvent(license.id, {
    type: "configuration:update",
    runtimeSettings: toRuntimeLicenseSettings(updated.settings),
  });
  res.json(withLicenseSettingsDefaults((updated.settings ?? {}) as LicenseSettings));
});

const configurationSchema = z.record(z.string(), z.boolean());

licensesRouter.patch("/licenses/:id/configuration", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = configurationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const configuration = withLicenseConfigurationDefaults(parsed.data);
  await db.license.update({
    where: { id: license.id },
    data: { configuration },
  });
  // The authenticated FiveM WebSocket already carries gameplay-proof/runtime-setting updates.
  // Publish detection toggles over that same ordered downstream channel so connected servers do not
  // retain the configuration from their last auth handshake until a resource restart/reconnect.
  publishDownstreamEvent(license.id, {
    type: "configuration:update",
    configuration,
  });
  res.json(configuration);
});
