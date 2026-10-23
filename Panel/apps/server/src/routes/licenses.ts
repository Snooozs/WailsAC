import { Router, type Request } from "express";
import { z } from "zod";
import { canonicalizeIpAddress } from "@wails/crypto";
import { db, Prisma } from "@wails/database";
import {
  ALLOWED_COUNTRIES_MAX,
  BAN_SNAPSHOT_WIRE_LIMITS,
  BLOCKED_IPS_MAX,
  DEFAULT_LICENSE_CONFIGURATION,
  fitsUtf8Bytes,
  isCountryCode,
  isIpv4Address,
  isLegacyDetectionPolicy,
  legacyDetectionPolicyByteViolations,
  legacyDetectionPolicyCompatibilityErrors,
  latestWailsVersion,
  BYPASS_GROUP_LIMITS,
  LICENSE_WEBHOOK_SETTING_KEYS,
  OWNER_ONLY_LEGACY_POLICY_KEYS,
  OWNER_ONLY_LICENSE_SETTING_KEYS,
  RUNTIME_LICENSE_SETTINGS_DEFAULTS,
  RUNTIME_SETTING_WIRE_LIMITS,
  WEBHOOK_MASKED_VALUE,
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

// Owners may re-pin their server IP at most once per week. Platform admins are exempt.
const SERVER_IP_CHANGE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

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
  const includeAntiCrackReason = req.user!.isAdmin === true;
  res.json(licenses.map((license) => serializeLicense(license, { includeAntiCrackReason })));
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
  res.json({
    ...serializeLicense(license, { includeAntiCrackReason: req.user!.isAdmin === true }),
    viewerIsPlatformAdmin: req.user!.isAdmin === true,
    viewerIsOwner: license.ownerId === req.user!.id,
  });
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

// The server overview shows two numbers. Counting here spares it the full player list (every
// identifier of every player ever seen) and the full active ban list. Each count keeps the
// permission of the list it summarizes and is null without it.
licensesRouter.get("/licenses/:id/counts", async (req, res) => {
  const [playersLicense, bansLicense] = await Promise.all([
    getLicenseForPermission(req.params.id, req.user!, "PLAYERS_LOOKUP"),
    getLicenseForPermission(req.params.id, req.user!, "MANAGE_BANS"),
  ]);
  if (!playersLicense && !bansLicense) return res.status(404).json({ error: "not_found" });

  const now = new Date();
  const [knownPlayers, activeBans] = await Promise.all([
    playersLicense ? db.player.count({ where: { licenseId: playersLicense.id } }) : null,
    bansLicense
      ? db.ban.count({
          // Same filter as GET /licenses/:id/bans.
          where: {
            licenseId: bansLicense.id,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        })
      : null,
  ]);
  res.json({ knownPlayers, activeBans });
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

/** The resource counts UTF-8 bytes and discards a whole snapshot over one overlong string, so a
 * value that is short in characters but long in bytes is refused here, where it can be fixed. */
const BYTE_LIMIT_ISSUE = "exceeds_utf8_byte_limit";

/** `flatten()` keys a nested issue by its first path segment only, which on the policy route is
 * just `settings`; `issues` carries the full path of the field that was refused. */
function invalidBodyResponse(error: z.ZodError) {
  return {
    error: "invalid_body",
    details: error.flatten(),
    issues: error.issues.slice(0, 16).map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  };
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
    .refine((v) => fitsUtf8Bytes(v, BAN_SNAPSHOT_WIRE_LIMITS.appealUrlBytes), { message: BYTE_LIMIT_ISSUE })
    .refine((v) => v === "" || isDiscordInviteUrl(v), { message: "invalid_discord_url" })
    .optional(),
  gameplayProofEnabled: z.boolean().optional(),
});

function isMissingActiveDownstreamOwner(error: unknown, licenseId: string): boolean {
  return error instanceof Error
    && error.message === `no_active_downstream_owner:${licenseId}`;
}

/** Policy writes are durable in Postgres before this low-latency wake-up runs. An offline
 * ingress/resource therefore cannot turn an already-committed save into an HTTP failure: doing
 * so makes the dashboard invite a retry that merely creates another revision. The resource
 * reconciles the latest revision on its heartbeat/getPolicy path. Keep the missed immediate
 * delivery observable in both logs and the response header without misreporting the save. */
export async function publishCommittedPolicySnapshot(
  license: Parameters<typeof publishLicensePolicySnapshot>[0]
): Promise<boolean> {
  try {
    await publishLicensePolicySnapshot(license);
    return true;
  } catch (error) {
    console.error(
      `Policy revision ${license.policyRevision} for ${license.id} was committed; immediate delivery is deferred`,
      error
    );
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
  // A real change of the pinned IP (a new value OR clearing it) — a no-op resubmit of the same
  // value is not a change, so it neither consumes nor is blocked by the weekly limit.
  const serverIpChanging = nextServerIp !== undefined && nextServerIp !== license.serverIp;
  // Owners may change the pinned IP at most once every 7 days. Platform admins bypass this and do
  // not consume/record the cooldown. Clearing counts as a change too, so a clear-then-set pair
  // cannot slip two changes into one window.
  if (serverIpChanging && !req.user!.isAdmin && license.serverIpChangedAt) {
    const nextChangeAllowedAt = new Date(license.serverIpChangedAt.getTime() + SERVER_IP_CHANGE_COOLDOWN_MS);
    if (nextChangeAllowedAt > new Date()) {
      return res.status(429).json({
        error: "server_ip_change_rate_limited",
        nextChangeAllowedAt: nextChangeAllowedAt.toISOString(),
      });
    }
  }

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
        ...(serverIpChanging && !req.user!.isAdmin ? { serverIpChangedAt: new Date() } : {}),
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
      const delivered = await publishCommittedPolicySnapshot(updated);
      if (!delivered) res.setHeader("x-wails-policy-delivery", "deferred");
    }
    res.json(serializeLicense(updated, { includeAntiCrackReason: req.user!.isAdmin === true }));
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

/** The one structured setting value. Bounds match the resource-side validator deliberately: that
 * validator discards the entire policy snapshot on anything it will not accept, so a group this
 * API stores but the resource rejects would cost a server its whole policy rather than one
 * group. Strict, for the same reason - an unknown field would travel all the way to the wire. */
const bypassEntrySchema = z.string().min(1).max(BYPASS_GROUP_LIMITS.entryLength);

const bypassGroupSchema = z
  .object({
    // Panel-only, and optional so an entry written before this field still saves.
    kind: z.enum(["player", "group"]).optional(),
    name: z.string().min(1).max(BYPASS_GROUP_LIMITS.nameLength),
    enabled: z.boolean(),
    identifiers: z.array(bypassEntrySchema).max(BYPASS_GROUP_LIMITS.identifiersPerGroup),
    aceObjects: z.array(bypassEntrySchema).max(BYPASS_GROUP_LIMITS.aceObjectsPerGroup),
    detections: z.array(bypassEntrySchema).max(BYPASS_GROUP_LIMITS.detectionsPerGroup),
    allDetections: z.boolean(),
  })
  .strict();

const settingValueSchema = z.union([
  z.boolean(),
  z.number().finite(),
  z.string().max(2048),
  z.array(z.string().max(256)).max(256),
  z.custom((value) => isLegacyDetectionPolicy(value, { wireBytes: false }), "invalid_legacy_detection_policy"),
  z.array(bypassGroupSchema).max(BYPASS_GROUP_LIMITS.groups),
  z.null(),
]);
/** A dashboard bundle can legitimately be one deploy behind this API: a browser keeps its cached
 * chunks, and a rolling deploy updates web and server at different moments. The configuration page
 * merges its own shipped defaults into every save, so an older bundle keeps submitting a detection
 * or setting this build has since retired. Rejecting the whole request turned that ordinary skew
 * into a total "Could not save configuration" outage, for a value that was never persistable in
 * the first place: withLicenseConfigurationDefaults and withLicenseSettingsDefaults already drop
 * everything outside the shipped registry before it reaches Postgres. Strip the unknown keys
 * instead, keep them visible in the log, and let the response re-sync the caller. */
function stripUnknownKeys(known: ReadonlySet<string>, kind: string) {
  return (value: unknown): unknown => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
    const entries = Object.entries(value as Record<string, unknown>);
    const retired = entries.filter(([key]) => !known.has(key)).map(([key]) => key);
    if (retired.length === 0) return value;
    console.warn(
      `Ignoring unknown ${kind} key(s) from an outdated dashboard bundle: ${retired.join(", ")}`
    );
    return Object.fromEntries(entries.filter(([key]) => known.has(key)));
  };
}

const settingsRecordSchema = z
  .record(z.string().min(1).max(64), settingValueSchema)
  .superRefine((settings, ctx) => {
    if (settings.WailsConnectionLogs !== undefined && typeof settings.WailsConnectionLogs !== "boolean") {
      ctx.addIssue({ code: "custom", path: ["WailsConnectionLogs"], message: "Wails Connection Logs must be a boolean." });
    }
    if (settings.BanHologram !== undefined && typeof settings.BanHologram !== "boolean") {
      ctx.addIssue({ code: "custom", path: ["BanHologram"], message: "Ban hologram must be a boolean." });
    }
    if (settings.AntiESP !== undefined && typeof settings.AntiESP !== "boolean") {
      ctx.addIssue({ code: "custom", path: ["AntiESP"], message: "Anti ESP must be a boolean." });
    }
    // Every entry has to be one the resource accepts: a code it rejects costs a server its whole
    // policy snapshot, not just this list.
    if (settings.AllowedCountries !== undefined
      && (!Array.isArray(settings.AllowedCountries)
        || settings.AllowedCountries.length > ALLOWED_COUNTRIES_MAX
        || settings.AllowedCountries.some((code) => !isCountryCode(code)))) {
      ctx.addIssue({
        code: "custom",
        path: ["AllowedCountries"],
        message: "Allowed countries must be a list of two-letter upper-case country codes.",
      });
    }
    // Same reasoning: an address the resource rejects costs a server its whole policy snapshot.
    if (settings.BlockedIPs !== undefined
      && (!Array.isArray(settings.BlockedIPs)
        || settings.BlockedIPs.length > BLOCKED_IPS_MAX
        || settings.BlockedIPs.some((address) => typeof address !== "string" || !isIpv4Address(address.trim())))) {
      ctx.addIssue({
        code: "custom",
        path: ["BlockedIPs"],
        message: "Blocked IPs must be a list of IPv4 addresses such as 203.0.113.7.",
      });
    }
    if (settings.TeleportDetectionThreshold !== undefined
      && !z.number().int().min(1).max(5).safeParse(settings.TeleportDetectionThreshold).success) {
      ctx.addIssue({
        code: "custom",
        path: ["TeleportDetectionThreshold"],
        message: "Teleport detections before ban must be an integer from 1 to 5.",
      });
    }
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
    const tooLong = (path: Array<string | number>) =>
      ctx.addIssue({ code: "custom", path, message: BYTE_LIMIT_ISSUE });
    const { banMessageBytes, commandPrefixBytes, scriptEntryBytes } = RUNTIME_SETTING_WIRE_LIMITS;
    if (typeof settings.BanMessage === "string" && !fitsUtf8Bytes(settings.BanMessage.trim(), banMessageBytes)) {
      tooLong(["BanMessage"]);
    }
    if (typeof settings.CommandPrefix === "string"
      && !fitsUtf8Bytes(settings.CommandPrefix.trim(), commandPrefixBytes)) {
      tooLong(["CommandPrefix"]);
    }
    for (const key of ["IgnoredScripts", "ClientLoaderBlacklist"]) {
      const entries = settings[key];
      if (Array.isArray(entries)
        && entries.some((entry) => typeof entry === "string" && !fitsUtf8Bytes(entry.trim(), scriptEntryBytes))) {
        tooLong([key]);
      }
    }
    if (Array.isArray(settings.BypassGroups)) {
      settings.BypassGroups.forEach((group, index) => {
        if (!group || typeof group !== "object") return;
        const entry = group as Record<string, unknown>;
        if (typeof entry.name === "string" && !fitsUtf8Bytes(entry.name, BYPASS_GROUP_LIMITS.nameLength)) {
          tooLong(["BypassGroups", index, "name"]);
        }
        for (const listName of ["identifiers", "aceObjects", "detections"]) {
          const list = entry[listName];
          if (Array.isArray(list)
            && list.some((item) => typeof item === "string"
              && !fitsUtf8Bytes(item, BYPASS_GROUP_LIMITS.entryLength))) {
            tooLong(["BypassGroups", index, listName]);
          }
        }
      });
    }
    for (const key of legacyDetectionPolicyByteViolations(settings.LegacyDetectionPolicy)) {
      tooLong(["LegacyDetectionPolicy", key]);
    }
  });

const settingsSchemaV2 = z.preprocess(
  stripUnknownKeys(licenseSettingKeys, "license setting"),
  settingsRecordSchema
);

/** Settings that decide whether a live server prints staff diagnostics or rewrites its own files.
 * These are Wails-staff concerns, not customer ones: a license owner must not be able to switch
 * their server off auto-update or turn diagnostics on. They are therefore gated on `User.isAdmin`,
 * the global platform-admin role - deliberately NOT the per-license admin tier that gates ban
 * reasons, which every customer owner holds for their own license. */
const ADMIN_ONLY_SETTING_KEYS = ["DevMode", "AutoUpdate"] as const;

/** OWNER_ONLY_LICENSE_SETTING_KEYS and OWNER_ONLY_LEGACY_POLICY_KEYS (@wails/types) decide what a
 * delegated CONFIGURATION member cannot exempt themselves from or redirect. Detection toggles stay
 * editable by every member with CONFIGURATION. */
function callerManagesOwnerSettings(
  user: NonNullable<Request["user"]>,
  license: { ownerId: string },
): boolean {
  return user.isAdmin === true || license.ownerId === user.id;
}

/** A caller without owner rights is shown only whether a webhook is set, never the URL. The
 * dashboard may send that placeholder straight back, so it is also dropped from their writes. */
function settingsForViewer(settings: LicenseSettings, canManageOwnerSettings: boolean): LicenseSettings {
  if (canManageOwnerSettings) return settings;
  const redacted = { ...settings };
  for (const key of LICENSE_WEBHOOK_SETTING_KEYS) {
    const value = settings[key];
    redacted[key] = typeof value === "string" && value !== "" ? WEBHOOK_MASKED_VALUE : "";
  }
  return redacted;
}

function withoutWebhookValues(settings: unknown, canManageOwnerSettings: boolean): unknown {
  if (canManageOwnerSettings || !settings || typeof settings !== "object" || Array.isArray(settings)) {
    return settings;
  }
  const copy = { ...(settings as Record<string, unknown>) };
  for (const key of LICENSE_WEBHOOK_SETTING_KEYS) delete copy[key];
  return copy;
}

/** A non-admin may submit the whole settings object (the dashboard sends it wholesale), so the
 * restricted keys are restored from the stored row rather than rejected. Rejecting would make an
 * ordinary save fail for a field the user never saw. */
function preserveAdminOnlySettings(
  incoming: LicenseSettings,
  stored: LicenseSettings,
  callerIsPlatformAdmin: boolean,
  callerIsLicenseOwner: boolean,
): LicenseSettings {
  if (callerIsPlatformAdmin) return incoming;
  const preserved = { ...incoming } as LicenseSettings;
  for (const key of ADMIN_ONLY_SETTING_KEYS) {
    // A row written before these keys existed has no stored value; fall back to the shipped
    // default rather than writing `undefined` into the policy snapshot.
    preserved[key] = stored[key] ?? RUNTIME_LICENSE_SETTINGS_DEFAULTS[key];
  }
  if (!callerIsLicenseOwner) {
    const writable = preserved as Record<string, unknown>;
    for (const key of OWNER_ONLY_LICENSE_SETTING_KEYS) {
      // Keys without a stored value stay absent instead of being written as `undefined`.
      const storedValue = (stored as Record<string, unknown>)[key];
      if (storedValue === undefined) delete writable[key];
      else writable[key] = storedValue;
    }
    const incomingPolicy = incoming.LegacyDetectionPolicy as LegacyDetectionPolicy | undefined;
    const storedPolicy = stored.LegacyDetectionPolicy as LegacyDetectionPolicy | undefined;
    if (incomingPolicy && storedPolicy) {
      const policy = { ...incomingPolicy };
      for (const key of OWNER_ONLY_LEGACY_POLICY_KEYS) policy[key] = [...storedPolicy[key]];
      preserved.LegacyDetectionPolicy = policy;
    }
  }
  return preserved;
}

licensesRouter.get("/licenses/:id/settings", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });
  res.json(settingsForViewer(
    withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings),
    callerManagesOwnerSettings(req.user!, license),
  ));
});

licensesRouter.patch("/licenses/:id/settings", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "CONFIGURATION");
  if (!license) return res.status(404).json({ error: "not_found" });
  const canManageOwnerSettings = callerManagesOwnerSettings(req.user!, license);
  const parsed = settingsSchemaV2.safeParse(withoutWebhookValues(req.body, canManageOwnerSettings));
  if (!parsed.success) return res.status(400).json(invalidBodyResponse(parsed.error));
  const settings = preserveAdminOnlySettings(
    withLicenseSettingsDefaults(parsed.data as LicenseSettings),
    withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings),
    req.user!.isAdmin === true,
    license.ownerId === req.user!.id,
  );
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
  const delivered = await publishCommittedPolicySnapshot(updated);
  if (!delivered) res.setHeader("x-wails-policy-delivery", "deferred");
  res.json(settingsForViewer(
    withLicenseSettingsDefaults((updated.settings ?? {}) as LicenseSettings),
    canManageOwnerSettings,
  ));
});

const configurationKeys = new Set(Object.keys(DEFAULT_LICENSE_CONFIGURATION));
const configurationSchema = z.preprocess(
  stripUnknownKeys(configurationKeys, "detection"),
  z.record(z.string().min(1).max(64), z.boolean())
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

  const canManageOwnerSettings = callerManagesOwnerSettings(req.user!, license);
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? { ...req.body, settings: withoutWebhookValues(req.body.settings, canManageOwnerSettings) }
    : req.body;
  const parsed = policyUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return res.status(400).json(invalidBodyResponse(parsed.error));
  }

  const configuration = withLicenseConfigurationDefaults(parsed.data.configuration);
  const settings = preserveAdminOnlySettings(
    withLicenseSettingsDefaults(parsed.data.settings as LicenseSettings),
    withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings),
    req.user!.isAdmin === true,
    license.ownerId === req.user!.id,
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
    { configuration, settings },
    true
  );
  invalidateLicenseWebhookCache(license.id);
  const delivered = await publishCommittedPolicySnapshot(updated);
  if (!delivered) res.setHeader("x-wails-policy-delivery", "deferred");
  res.json({
    configuration: withLicenseConfigurationDefaults(updated.configuration as LicenseConfiguration),
    settings: settingsForViewer(
      withLicenseSettingsDefaults((updated.settings ?? {}) as LicenseSettings),
      canManageOwnerSettings,
    ),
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
  const delivered = await publishCommittedPolicySnapshot(updated);
  if (!delivered) res.setHeader("x-wails-policy-delivery", "deferred");
  res.json(configuration);
});
