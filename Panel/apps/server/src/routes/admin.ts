import { Router } from "express";
import multer from "multer";
import AdmZip from "adm-zip";
import { z } from "zod";
import { db, Prisma } from "@wails/database";
import { generateRedemptionCode } from "@wails/crypto";
import {
  compareWailsVersions,
  isValidWailsVersion,
  latestWailsVersion,
  nextWailsPatchVersion,
  type ReleaseFile,
  type UpdateBundleFile,
} from "@wails/types";
import {
  serializeCoupon,
  serializeLicense,
  serializeRedemptionKey,
  serializeServerInfo,
  serializeUser,
  serializeVersion,
} from "../serialize.js";
import { getSystemMetrics } from "../lib/system-metrics.js";
import { getAccessibleLicenseWhere, getOwnedLicense } from "../lib/license-access.js";
import {
  invalidateLicensePermission,
  invalidateUserSecurity,
} from "../lib/permission-cache.js";
import { isUpdateSigningConfigured, signUpdateBundle } from "../lib/update-signing.js";
import { findUnobfuscatedLuaFiles } from "../lib/release-obfuscation.js";
import {
  publishDownstreamEvent,
  publishDownstreamEventRequired,
} from "../realtime/hub.js";
import { decryptDevLogBatch, isDevLogDecryptionConfigured } from "../lib/devlog-crypto.js";
import { computeHealthStatuses } from "../lib/health-status.js";
import {
  matchesLivePlayerTarget,
  resolveLivePlayerTarget,
} from "../lib/live-player-target.js";

export const adminRouter = Router({ caseSensitive: true });

adminRouter.get("/admin/system-metrics", async (_req, res) => {
  res.json(await getSystemMetrics());
});

adminRouter.get("/admin/ban-stats", async (_req, res) => {
  const [totalBansToday, totalBans] = await Promise.all([
    db.ban.count({ where: { bannedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
    // Ban rows are soft-revoked, so this remains the historical number of every ban ever issued.
    db.ban.count(),
  ]);

  res.json({ totalBansToday, totalBans });
});

adminRouter.get("/admin/servers/:licenseId/audit-events", async (req, res) => {
  const license = await getOwnedLicense(req.params.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const events = await db.auditEvent.findMany({
    where: { licenseId: license.id },
    orderBy: { createdAt: "desc" },
    take: 250,
  });
  res.json(events.map((event) => ({
    ...event,
    createdAt: event.createdAt.toISOString(),
  })));
});

// Server-health aggregate (Panel-computed, nothing new stored): joins every ServerInfo row with
// its License for a display name, compares each reported `version` against the latest uploaded
// Version once, and reduces `health` (the open self-check map from healthReport, see
// apps/ingress-api/src/handlers.ts's handleHealthReport) to a pass/fail summary. An empty checks
// map counts as passed (Object.values(...).every(Boolean) on `{}` is vacuously true) — a server
// that hasn't sent a healthReport yet isn't flagged as failing just for having nothing to report.
adminRouter.get("/admin/server-health", async (req, res) => {
  const licenseScope = req.user!.isAdmin ? {} : await getAccessibleLicenseWhere(req.user!);
  const [infos, releases] = await Promise.all([
    db.serverInfo.findMany({
      where: { license: licenseScope },
      include: { license: { select: { serverName: true } } },
    }),
    db.version.findMany({ where: { bundle: { isNot: null }, isActive: true }, select: { version: true } }),
  ]);

  const latest = latestWailsVersion(releases);
  const latestVersion = latest?.version ?? null;

  const infoChecks = infos.map((info) => ({
    licenseId: info.licenseId,
    checks: (info.health as Record<string, boolean> | null) ?? {},
  }));
  // Combined status (2026-07-24): also factors in recent devlog severityCounts - see
  // lib/health-status.ts. Never decrypts anything, only uses the plain severity counts. One
  // query for every server here instead of one per server (see computeHealthStatuses).
  const statuses = await computeHealthStatuses(infoChecks);

  const servers = infos.map((info) => {
    const checks = (info.health as Record<string, boolean> | null) ?? {};
    return {
      licenseId: info.licenseId,
      serverName: info.license.serverName,
      version: info.version,
      onLatest: info.version === latestVersion,
      checks,
      allPassed: Object.values(checks).every(Boolean),
      status: statuses.get(info.licenseId)!,
      playerCount: info.playerCount,
      lastActiveAt: (info.lastActiveAt ?? info.updatedAt).toISOString(),
    };
  });

  const total = servers.length;
  const onLatest = servers.filter((s) => s.onLatest).length;
  const allPassed = servers.filter((s) => s.allPassed).length;

  res.json({
    latestVersion,
    total,
    onLatest,
    outdated: total - onLatest,
    allPassed,
    failing: total - allPassed,
    servers,
  });
});

/**
 * Staff-only devlog batches (2026-07-24, user-requested) — decrypts on demand with
 * DEVLOG_PRIVATE_KEY (see lib/devlog-crypto.ts). Mounted on this same admin router, so it
 * inherits index.ts's `requireAuth, requireAdmin` chain — same reasoning as the native-watch
 * route above: a staff tool that must work on ANY license, and must NOT be reachable by that
 * license's own owner. The license owner NEVER sees this route or its content, only the combined
 * health status (see lib/health-status.ts), which uses severityCounts, never the decrypted
 * message text below.
 */
adminRouter.get("/admin/devlogs", async (req, res) => {
  if (!isDevLogDecryptionConfigured()) {
    return res.status(503).json({ error: "devlog_decryption_not_configured" });
  }

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const licenseId = typeof req.query.licenseId === "string" ? req.query.licenseId : undefined;
  const scope = req.query.scope === "PLAYER" ? "PLAYER" : req.query.scope === "SERVER" ? "SERVER" : undefined;

  const where: Prisma.DevLogBatchWhereInput = { ...(licenseId ? { licenseId } : {}), ...(scope ? { scope } : {}) };
  const [batches, totalCount] = await Promise.all([
    db.devLogBatch.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: { license: { select: { serverName: true } } },
    }),
    db.devLogBatch.count({ where }),
  ]);

  const decrypted = batches.map((batch) => {
    try {
      return {
        id: batch.id,
        licenseId: batch.licenseId,
        serverName: batch.license.serverName,
        severityCounts: batch.severityCounts,
        entryCount: batch.entryCount,
        createdAt: batch.createdAt.toISOString(),
        entries: decryptDevLogBatch(batch),
        decryptError: null as string | null,
      };
    } catch (err) {
      return {
        id: batch.id,
        licenseId: batch.licenseId,
        serverName: batch.license.serverName,
        severityCounts: batch.severityCounts,
        entryCount: batch.entryCount,
        createdAt: batch.createdAt.toISOString(),
        entries: [] as ReturnType<typeof decryptDevLogBatch>,
        decryptError: (err as Error).message,
      };
    }
  });

  res.json({ batches: decrypted, pagination: { totalCount, totalPages: Math.ceil(totalCount / limit) } });
});

adminRouter.get("/admin/redemption-keys", async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

  const where = {
    redeemedAt: null,
    ...(search ? { code: { contains: search, mode: "insensitive" as const } } : {}),
  };

  const [keys, totalCount] = await Promise.all([
    db.redemptionKey.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: { redeemedByUser: { select: { username: true } } },
    }),
    db.redemptionKey.count({ where }),
  ]);

  res.json({
    keys: keys.map(serializeRedemptionKey),
    pagination: { totalCount, totalPages: Math.ceil(totalCount / limit) },
  });
});

const createRedemptionKeysSchema = z.object({
  duration: z.enum(["day", "week", "month", "3months", "lifetime"]),
  count: z.number().int().min(1).max(50).default(1),
});

const redemptionKeyDuration = {
  day: { licenseType: "TRIAL" as const, durationDays: 1 },
  week: { licenseType: "TRIAL" as const, durationDays: 7 },
  month: { licenseType: "TRIAL" as const, durationDays: 30 },
  "3months": { licenseType: "TRIAL" as const, durationDays: 90 },
  lifetime: { licenseType: "LIFETIME" as const, durationDays: null },
};

adminRouter.post("/admin/redemption-keys", async (req, res) => {
  const parsed = createRedemptionKeysSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const { count } = parsed.data;
  const selection = redemptionKeyDuration[parsed.data.duration];

  const keys = await db.$transaction(
    Array.from({ length: count }, () =>
      db.redemptionKey.create({
        data: { code: generateRedemptionCode(), ...selection },
        include: { redeemedByUser: { select: { username: true } } },
      })
    )
  );

  res.status(201).json(keys.map(serializeRedemptionKey));
});

adminRouter.delete("/admin/redemption-keys/:id", async (req, res) => {
  // The redeemedAt predicate makes deletion and redemption race-safe: a key that is redeemed
  // between the confirmation dialog and this request can no longer be removed.
  const deleted = await db.redemptionKey.deleteMany({
    where: { id: req.params.id, redeemedAt: null },
  });
  if (deleted.count === 1) return res.status(204).end();

  const key = await db.redemptionKey.findUnique({
    where: { id: req.params.id },
    select: { redeemedAt: true },
  });
  if (!key) return res.status(404).json({ error: "not_found" });
  return res.status(409).json({ error: "redemption_key_already_redeemed" });
});

adminRouter.get("/admin/coupons", async (_req, res) => {
  const coupons = await db.coupon.findMany({ orderBy: { createdAt: "desc" } });
  res.json(coupons.map(serializeCoupon));
});

adminRouter.patch("/admin/coupons/:id/toggle", async (req, res) => {
  const coupon = await db.coupon.findUnique({ where: { id: req.params.id } });
  if (!coupon) return res.status(404).json({ error: "not_found" });
  await db.coupon.update({ where: { id: coupon.id }, data: { isActive: !coupon.isActive } });
  res.status(204).end();
});

const createCouponSchema = z.object({
  code: z.string().min(1).max(50),
  discountType: z.enum(["PERCENTAGE", "FIXED"]),
  discountAmount: z.number().int().positive(),
  maxUses: z.number().int().positive().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  validLatestVersions: z.array(z.string().min(1).max(50)).max(20).optional(),
});

adminRouter.post("/admin/coupons", async (req, res) => {
  const parsed = createCouponSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const code = parsed.data.code.toUpperCase().trim();
  const existing = await db.coupon.findUnique({ where: { code } });
  if (existing) return res.status(409).json({ error: "code_taken" });

  const coupon = await db.coupon.create({
    data: {
      code,
      discountType: parsed.data.discountType,
      discountAmount: parsed.data.discountAmount,
      maxUses: parsed.data.maxUses ?? null,
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
      validLatestVersions: parsed.data.validLatestVersions ?? [],
    },
  });
  res.status(201).json(serializeCoupon(coupon));
});

adminRouter.delete("/admin/coupons/:id", async (req, res) => {
  const coupon = await db.coupon.findUnique({ where: { id: req.params.id } });
  if (!coupon) return res.status(404).json({ error: "not_found" });
  await db.coupon.delete({ where: { id: coupon.id } });
  res.status(204).end();
});

const upsertVersionSchema = z.object({
  version: z.string().min(1).max(50).refine(isValidWailsVersion),
  changelog: z.string().min(1),
});

adminRouter.get("/admin/versions", async (_req, res) => {
  const versions = await db.version.findMany({ include: { bundle: { select: { id: true } } } });
  versions.sort((a, b) => compareWailsVersions(b.version, a.version));
  res.json(versions.map(serializeVersion));
});

// "Rollback" is a roll-forward. A resource only pulls a strictly newer version (handleGetUpdate)
// and the integrity check accepts only the newest active one, so re-activating an older row would
// leave every server that already updated hard-locked on UPDATE_REQUIRED with nothing on offer.
// The old files are republished under the next patch number instead, which every server can take.
adminRouter.post("/admin/versions/:version/rollback", async (req, res) => {
  if (!isUpdateSigningConfigured()) {
    return res.status(500).json({ error: "signing_key_not_configured" });
  }
  const target = await db.version.findUnique({ where: { version: req.params.version }, include: { bundle: true } });
  if (!target) return res.status(404).json({ error: "not_found" });
  if (!target.bundle) return res.status(400).json({ error: "version_not_published" });
  const latest = await latestPublishedRelease();
  if (latest?.id === target.id) return res.status(409).json({ error: "already_current" });

  const result = await publishNextPatch(
    target.bundle.files as UpdateBundleFile[],
    [],
    [],
    `Roll forward to ${target.version}`
  );
  if (!result.ok) return res.status(result.status).json(result.body);
  res.status(201).json({ version: result.version, rolledForwardFrom: target.version });
});

adminRouter.delete("/admin/versions/:version", async (req, res) => {
  const version = await db.version.findUnique({ where: { version: req.params.version }, include: { bundle: true } });
  if (!version) return res.status(404).json({ error: "not_found" });
  // A published version may still be running on customer servers. Without its row the integrity
  // check reads the reported string as fabricated and blacklists the license (handleReportIntegrity).
  if (version.bundle) return res.status(409).json({ error: "published_version" });
  await db.version.delete({ where: { id: version.id } });
  res.status(204).end();
});

adminRouter.post("/admin/versions", async (req, res) => {
  const parsed = upsertVersionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const version = await db.version.upsert({
    where: { version: parsed.data.version },
    create: { version: parsed.data.version, changelog: parsed.data.changelog },
    update: { changelog: parsed.data.changelog },
    include: { bundle: { select: { id: true } } },
  });
  res.status(201).json(serializeVersion(version));
});

const MAX_RELEASE_SIZE = 100 * 1024 * 1024;
const MAX_RELEASE_FILES = 250;
// The binding limit on a release is the resource, not this endpoint. Wails/stuff/server/ingress.js
// caps the inbound WebSocket frame (MAX_INGRESS_WS_MESSAGE_BYTES) and the bundle's base64 budget
// (MAX_UPDATE_BUNDLE_BASE64_BYTES); Wails/stuff/server/server.lua caps the decoded bytes
// (UPDATE_LIMITS). A release published past any of those is undeliverable: every server that pulls
// it loses its socket inside the boot update preflight and loops on "signed update preflight
// unavailable", and it cannot self-heal, because the fix can only travel over that same path. So
// refuse here, at publish time, where it is still one HTTP error instead of a fleet outage. These
// three numbers mirror the resource-side constants and must be kept equal to them.
const RESOURCE_MAX_BUNDLE_BASE64_BYTES = 24 * 1024 * 1024;
const RESOURCE_MAX_BUNDLE_DECODED_BYTES = 18 * 1024 * 1024;
const RESOURCE_MAX_BUNDLE_FILE_DECODED_BYTES = 12 * 1024 * 1024;
const REQUIRED_RELEASE_FILES = [
  "fxmanifest.lua",
  "stuff/server/ingress.js",
  "stuff/server/server.lua",
  "stuff/client/client.lua",
  "stuff/clientloader/clientloader.lua",
  "stuff/shared/shared.lua",
  "stuff/shared/shared.js",
  "web/ui.html",
  "web/ui.js",
] as const;
const releaseFileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: MAX_RELEASE_FILES },
});

function normalizeReleasePath(input: string): string | null {
  let normalized = input.replace(/\\/g, "/").replace(/^\.\//, "");
  if (normalized.startsWith("Wails/")) normalized = normalized.slice("Wails/".length);
  if (
    !normalized ||
    normalized.length > 240 ||
    normalized.includes("\0") ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    return null;
  }
  return normalized;
}

function releaseFileInfo(files: UpdateBundleFile[]): ReleaseFile[] {
  return [...files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => ({ path: file.path, size: Buffer.byteLength(file.contentBase64, "base64") }));
}

function stampManifestVersion(files: UpdateBundleFile[], version: string): UpdateBundleFile[] | null {
  const manifest = files.find((file) => file.path === "fxmanifest.lua");
  if (!manifest) return null;
  const source = Buffer.from(manifest.contentBase64, "base64").toString("utf8");
  const pattern = /^(\s*version\s+)(['"])[^'"\r\n]+\2/m;
  if (!pattern.test(source)) return null;
  const stamped = source.replace(pattern, (_match, prefix: string, quote: string) => `${prefix}${quote}${version}${quote}`);
  return files.map((file) =>
    file.path === "fxmanifest.lua"
      ? { ...file, contentBase64: Buffer.from(stamped, "utf8").toString("base64") }
      : file
  );
}

adminRouter.get("/admin/versions/:version/files", async (req, res) => {
  const version = await db.version.findUnique({
    where: { version: req.params.version },
    include: { bundle: true },
  });
  if (!version) return res.status(404).json({ error: "not_found" });
  const files = (version.bundle?.files as UpdateBundleFile[] | undefined) ?? [];
  res.json(releaseFileInfo(files));
});

const uploadReleaseFieldsSchema = z.object({
  paths: z.string().transform((value, context) => {
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed) || !parsed.every((path) => typeof path === "string")) throw new Error();
      return parsed as string[];
    } catch {
      context.addIssue({ code: "custom", message: "invalid_paths" });
      return z.NEVER;
    }
  }),
  replaceAll: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
});

type PublishReleaseResult =
  | { ok: true; files: UpdateBundleFile[] }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Shared publish path for both the explicit-version upload endpoint and the one-click hotfix
 * endpoint below. Always creates a brand-new VersionBundle (never upserts/overwrites an existing
 * one) — every published version is immutable from here on, see the comment on the explicit
 * upload route for why: a resource already running a version string trusts its content never
 * changes underneath it, and mutating a published bundle in place is exactly what let a real
 * device get falsely integrity-banned (updater saw "same version, nothing to pull" while the
 * integrity-check reference silently drifted).
 */
async function publishRelease(
  version: { id: string; version: string },
  existingFiles: UpdateBundleFile[],
  uploaded: Express.Multer.File[],
  paths: string[]
): Promise<PublishReleaseResult> {
  const merged = new Map(existingFiles.map((file) => [file.path, file]));
  uploaded.forEach((file, index) => {
    const path = paths[index]!;
    if (path.endsWith("OBFUSCATION-TODO.txt")) return;
    merged.set(path, { path, contentBase64: file.buffer.toString("base64") });
  });
  // server.lua's validateUpdateFiles takes exactly these paths and rejects the whole bundle on any
  // other one, so an extra file (web/logo.png, THIRD-PARTY-NOTICES.txt from a full dist upload)
  // made every server fail its boot preflight with "signed update preflight unavailable". Such a
  // file can never reach a server over the updater anyway; drop it before signing.
  const resourceAccepted = new Set<string>(REQUIRED_RELEASE_FILES);
  for (const path of [...merged.keys()]) {
    if (!resourceAccepted.has(path)) merged.delete(path);
  }
  let files = [...merged.values()].sort((a, b) => a.path.localeCompare(b.path));
  const missingRequired = REQUIRED_RELEASE_FILES.filter((path) => !merged.has(path));
  if (missingRequired.length > 0) {
    return { ok: false, status: 400, body: { error: "incomplete_release", missing: missingRequired } };
  }
  const stamped = stampManifestVersion(files, version.version);
  if (!stamped) return { ok: false, status: 400, body: { error: "invalid_fxmanifest_version" } };
  files = stamped;
  const unobfuscatedLuaFiles = findUnobfuscatedLuaFiles(files);
  if (unobfuscatedLuaFiles.length > 0) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "unobfuscated_lua_files",
        files: unobfuscatedLuaFiles,
        message: "Protect all Lua files except fxmanifest.lua with Luraph.",
      },
    };
  }
  const totalSize = files.reduce((total, file) => total + Buffer.byteLength(file.contentBase64, "base64"), 0);
  if (files.length === 0) return { ok: false, status: 400, body: { error: "empty_release" } };
  if (files.length > MAX_RELEASE_FILES || totalSize > MAX_RELEASE_SIZE) {
    return { ok: false, status: 413, body: { error: "release_too_large" } };
  }
  const encodedSize = files.reduce((total, file) => total + Buffer.byteLength(file.contentBase64, "utf8"), 0);
  const oversizedFiles = files
    .filter((file) => Buffer.byteLength(file.contentBase64, "base64") > RESOURCE_MAX_BUNDLE_FILE_DECODED_BYTES)
    .map((file) => file.path);
  if (
    oversizedFiles.length > 0
    || totalSize > RESOURCE_MAX_BUNDLE_DECODED_BYTES
    || encodedSize > RESOURCE_MAX_BUNDLE_BASE64_BYTES
  ) {
    return {
      ok: false,
      status: 413,
      body: {
        error: "bundle_exceeds_resource_limits",
        message:
          "This bundle is larger than a running Wails resource can receive over the update socket. "
          + "Publishing it would leave every server unable to complete its boot update preflight.",
        encodedBytes: encodedSize,
        encodedLimit: RESOURCE_MAX_BUNDLE_BASE64_BYTES,
        decodedBytes: totalSize,
        decodedLimit: RESOURCE_MAX_BUNDLE_DECODED_BYTES,
        oversizedFiles,
      },
    };
  }

  const signature = signUpdateBundle(version.version, files);
  await db.versionBundle.create({ data: { versionId: version.id, files, signature } });
  await db.version.update({ where: { id: version.id }, data: { updatedAt: new Date() } });
  return { ok: true, files };
}

async function latestPublishedRelease(excludeId?: string, withBundle = false) {
  const latest = latestWailsVersion(
    await db.version.findMany({
      where: { bundle: { isNot: null }, isActive: true, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: { id: true, version: true },
    })
  );
  if (!latest) return undefined;
  const bundle = withBundle ? await db.versionBundle.findUnique({ where: { versionId: latest.id } }) : null;
  return { ...latest, bundle };
}

type PublishNextResult =
  | { ok: true; version: string; files: UpdateBundleFile[] }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * Publishes `existingFiles` (plus optional uploaded overrides) as the next patch after the HIGHEST
 * published version, active or not: a server can still run a version that an older rollback
 * deactivated, and it only ever updates to something strictly newer. Shared by the hotfix and
 * roll-forward endpoints.
 */
async function publishNextPatch(
  existingFiles: UpdateBundleFile[],
  uploaded: Express.Multer.File[],
  paths: string[],
  changelog: string
): Promise<PublishNextResult> {
  const highest = latestWailsVersion(
    await db.version.findMany({ where: { bundle: { isNot: null } }, select: { version: true } })
  );
  const next = highest ? nextWailsPatchVersion(highest.version) : null;
  if (!next) return { ok: false, status: 400, body: { error: "invalid_current_version" } };
  if (await db.version.findUnique({ where: { version: next } })) {
    return { ok: false, status: 409, body: { error: "next_version_exists", version: next } };
  }

  const version = await db.version.create({ data: { version: next, changelog } });
  const result = await publishRelease(version, existingFiles, uploaded, paths);
  if (!result.ok) {
    // Otherwise a failed publish leaves a bundleless draft on exactly the number a retry needs.
    await db.version.delete({ where: { id: version.id } });
    return result;
  }
  return { ok: true, version: next, files: result.files };
}

/**
 * One-click hotfix publish: admin uploads just the changed file(s), the Panel assigns the next
 * patch version itself (no manual version-number entry) and publishes it as a normal new,
 * immutable release seeded from the current latest published release. This is the deliberate
 * alternative to letting an already-published version's content change in place — same practical
 * effect (a fix reaches every server without hand-picking a version string), but every server
 * still sees a genuinely new version to pull, so the updater and the integrity check never
 * disagree about what "this version" contains.
 *
 * Registered BEFORE "/admin/versions/:version/files": Express takes the first match, and behind
 * it the literal "hotfix" segment was read as a version number, so every hotfix answered 404.
 */
adminRouter.post(
  "/admin/versions/hotfix/files",
  releaseFileUpload.array("files", MAX_RELEASE_FILES),
  async (req, res) => {
    if (!isUpdateSigningConfigured()) {
      return res.status(500).json({ error: "signing_key_not_configured" });
    }
    const latest = await latestPublishedRelease(undefined, true);
    if (!latest?.bundle) return res.status(400).json({ error: "no_published_version" });

    const parsed = uploadReleaseFieldsSchema.safeParse(req.body);
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!parsed.success || uploaded.length === 0 || parsed.data.paths.length !== uploaded.length) {
      return res.status(400).json({ error: "invalid_upload" });
    }
    const normalizedPaths = parsed.data.paths.map(normalizeReleasePath);
    if (normalizedPaths.some((path) => path === null)) {
      return res.status(400).json({ error: "invalid_file_path" });
    }
    const paths = normalizedPaths as string[];
    if (new Set(paths).size !== paths.length) {
      return res.status(400).json({ error: "duplicate_file_path" });
    }

    const result = await publishNextPatch(
      (latest.bundle.files as UpdateBundleFile[]) ?? [],
      uploaded,
      paths,
      `Hotfix for ${latest.version}`
    );
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(201).json({ version: result.version, files: releaseFileInfo(result.files) });
  }
);

adminRouter.post(
  "/admin/versions/:version/files",
  releaseFileUpload.array("files", MAX_RELEASE_FILES),
  async (req, res) => {
    if (!isUpdateSigningConfigured()) {
      return res.status(500).json({ error: "signing_key_not_configured" });
    }
    const routeVersion = typeof req.params.version === "string" ? req.params.version : undefined;
    if (!routeVersion) return res.status(400).json({ error: "invalid_version" });
    const version = await db.version.findUnique({
      where: { version: routeVersion },
      include: { bundle: true },
    });
    if (!version) return res.status(404).json({ error: "not_found" });
    // Published (has a signed bundle) versions are immutable from here on — see publishRelease's
    // comment for why. Cut a new version instead (or use the hotfix endpoint below, which does
    // that for you).
    if (version.bundle) {
      return res.status(409).json({
        error: "version_already_published",
        hint: "this version already has a signed bundle and can't be modified — publish a new version instead",
      });
    }

    const parsed = uploadReleaseFieldsSchema.safeParse(req.body);
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (!parsed.success || uploaded.length === 0 || parsed.data.paths.length !== uploaded.length) {
      return res.status(400).json({ error: "invalid_upload" });
    }

    const normalizedPaths = parsed.data.paths.map(normalizeReleasePath);
    if (normalizedPaths.some((path) => path === null)) {
      return res.status(400).json({ error: "invalid_file_path" });
    }
    const paths = normalizedPaths as string[];
    if (new Set(paths).size !== paths.length) {
      return res.status(400).json({ error: "duplicate_file_path" });
    }

    // A new version starts as a copy of the latest published release unless explicitly told to
    // replace everything (e.g. the very first-ever release, with nothing to inherit from) — lets
    // an admin publish a normal patch by uploading only the changed file(s), while the signed
    // updater still receives a complete, integrity-checkable resource snapshot.
    let existing: UpdateBundleFile[] = [];
    if (!parsed.data.replaceAll) {
      const previous = await latestPublishedRelease(version.id, true);
      existing = (previous?.bundle?.files as UpdateBundleFile[] | undefined) ?? [];
    }

    const result = await publishRelease(version, existing, uploaded, paths);
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(201).json(releaseFileInfo(result.files));
  }
);

const deleteReleaseFilesSchema = z.object({ paths: z.array(z.string()).min(1).max(MAX_RELEASE_FILES) });

// Deleting files from a version only ever makes sense pre-publish (still drafting a release with
// no bundle yet) — once a bundle exists the same immutability rule as the upload endpoint below
// applies, see that comment for why. So this either no-ops (nothing to delete) or 409s; the
// actual file-removal/re-signing path only ever ran for a published bundle and is now dead, so
// it's removed rather than left unreachable.
adminRouter.delete("/admin/versions/:version/files", async (req, res) => {
  const parsed = deleteReleaseFilesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const version = await db.version.findUnique({
    where: { version: req.params.version },
    include: { bundle: true },
  });
  if (!version) return res.status(404).json({ error: "not_found" });
  if (!version.bundle) return res.json([]);
  return res.status(409).json({
    error: "version_already_published",
    hint: "this version already has a signed bundle and can't be modified — publish a new version instead",
  });
});

// Auto-updater (Batch 3 #7): admin uploads the deploy-ready `dist/Wails/` folder as a ZIP, we
// unzip it in memory, base64 every file, sign the whole set with the server-held Ed25519 key,
// and store version+bundle together — apps/ingress-api's getUpdate handler later serves this
// unchanged over the authenticated FiveM WebSocket, never re-signing or re-deriving it.
const bundleUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

adminRouter.post("/admin/versions/bundle", (_req, res) => {
  res.status(410).json({ error: "zip_upload_retired" });
});

const uploadBundleFieldsSchema = z.object({
  version: z.string().min(1).max(50).refine(isValidWailsVersion),
  changelog: z.string().min(1),
});

adminRouter.post("/admin/versions/bundle", bundleUpload.single("bundle"), async (req, res) => {
  // Retired in favour of the path-safe file manager above. Keep the route temporarily so older
  // panel tabs receive an explicit response instead of retrying a no-longer-supported ZIP flow.
  return res.status(410).json({ error: "zip_upload_retired" });
  /* c8 ignore start -- compatibility code below will be removed after the rollout window */
  if (!isUpdateSigningConfigured()) {
    return res.status(500).json({ error: "signing_key_not_configured" });
  }
  if (!req.file) return res.status(400).json({ error: "missing_bundle_file" });

  const parsed = uploadBundleFieldsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { version, changelog } = parsed.data!;

  let zip: AdmZip;
  try {
    zip = new AdmZip(req.file!.buffer);
  } catch {
    return res.status(400).json({ error: "invalid_zip" });
  }

  const files: UpdateBundleFile[] = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    // ZIPs created on Windows can use backslash separators — normalize to the forward-slash
    // resource-relative paths the FiveM client (Wails/) actually expects.
    const path = entry.entryName.replace(/\\/g, "/");
    if (path.endsWith("OBFUSCATION-TODO.txt")) continue;
    files.push({ path, contentBase64: entry.getData().toString("base64") });
  }

  if (files.length === 0) return res.status(400).json({ error: "empty_bundle" });

  const signature = signUpdateBundle(version, files);

  const versionRecord = await db.version.upsert({
    where: { version },
    create: { version, changelog },
    update: { changelog },
  });

  await db.versionBundle.upsert({
    where: { versionId: versionRecord.id },
    create: { versionId: versionRecord.id, files, signature },
    update: { files, signature },
  });

  res.status(201).json(serializeVersion(versionRecord));
  /* c8 ignore stop */
});

adminRouter.get("/admin/users", async (_req, res) => {
  const users = await db.user.findMany({ orderBy: { createdAt: "desc" } });
  res.json(users.map(serializeUser));
});

adminRouter.patch("/admin/users/:id/toggle-ban", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "not_found" });
  if (user.id === req.user!.id) return res.status(400).json({ error: "cannot_ban_self" });
  const banning = !user.isBanned;
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { isBanned: banning } }),
    ...(banning ? [db.session.deleteMany({ where: { userId: user.id } })] : []),
    ...(banning ? [db.temporaryServerAccess.deleteMany({ where: { userId: user.id } })] : []),
  ]);
  invalidateUserSecurity(user.id);
  res.status(204).end();
});

adminRouter.patch("/admin/users/:id/toggle-admin", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "not_found" });
  if (user.id === req.user!.id) return res.status(400).json({ error: "cannot_demote_self" });
  const promoting = !user.isAdmin;
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { isAdmin: promoting } }),
    ...(!promoting ? [db.session.deleteMany({ where: { userId: user.id } })] : []),
    ...(!promoting ? [db.temporaryServerAccess.deleteMany({ where: { userId: user.id } })] : []),
  ]);
  invalidateUserSecurity(user.id);
  res.status(204).end();
});

adminRouter.delete("/admin/users/:id", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "not_found" });
  if (user.id === req.user!.id) return res.status(400).json({ error: "cannot_delete_self" });

  // License.ownerId isn't a real FK (a license outlives its owner's account by design, e.g. for
  // ownership transfer), so deleting a user with active licenses would silently orphan their
  // servers instead of failing loudly — block it explicitly and make the admin deal with the
  // licenses first (transfer or ban) rather than losing track of them.
  const ownedLicenseCount = await db.license.count({ where: { ownerId: user.id } });
  if (ownedLicenseCount > 0) return res.status(409).json({ error: "user_has_licenses" });

  await db.user.delete({ where: { id: user.id } });
  invalidateUserSecurity(user.id);
  res.status(204).end();
});

adminRouter.get("/admin/licenses", async (_req, res) => {
  const licenses = await db.license.findMany({
    include: { serverInfo: true },
    orderBy: { createdAt: "desc" },
  });
  res.json(
    licenses.map((license) => ({
      ...serializeLicense(license, {
        includeLicenseKey: true,
        includeAntiCrackReason: true,
      }),
      serverInfo: license.serverInfo ? serializeServerInfo(license.serverInfo) : null,
    }))
  );
});

const toggleLicenseBanSchema = z.object({ banReason: z.string().trim().min(3).max(500).optional() });

adminRouter.patch("/admin/licenses/:id/toggle-ban", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = toggleLicenseBanSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const banning = !license.isBanned;
  if (banning && !parsed.data.banReason) return res.status(400).json({ error: "ban_reason_required" });
  await db.license.update({
    where: { id: license.id },
    data: { isBanned: banning, banReason: banning ? parsed.data.banReason! : null },
  });
  invalidateLicensePermission(license.id);
  // A currently-open ingress WebSocket was authenticated before the ban and is never re-checked
  // against the DB afterward (see apps/ingress-api/src/ws.ts) - without this it would keep running
  // right through the ban until it happened to disconnect on its own.
  if (banning) {
    publishDownstreamEvent(license.id, { type: "session:invalidate", reason: "license_banned" });
  }
  res.status(204).end();
});

adminRouter.delete("/admin/licenses/:id", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });
  const [playerCount, banCount] = await Promise.all([
    db.player.count({ where: { licenseId: license.id } }),
    db.ban.count({ where: { licenseId: license.id } }),
  ]);
  if (playerCount > 0 || banCount > 0) {
    return res.status(409).json({ error: "server_has_history", playerCount, banCount });
  }
  await db.license.delete({ where: { id: license.id } });
  invalidateLicensePermission(license.id);
  res.status(204).end();
});

adminRouter.post("/admin/licenses/:id/reset-ip", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });

  await db.$transaction([
    db.license.update({ where: { id: license.id }, data: { serverIp: null } }),
    db.serverLog.create({
      data: {
        licenseId: license.id,
        severity: "warning",
        category: "ADMIN",
        message: `Server IP reset by admin ${req.user!.username}`,
      },
    }),
  ]);
  invalidateLicensePermission(license.id);
  // Same reasoning as toggle-ban above: an already-open session was authenticated against the old
  // pinned IP and is never re-checked afterward.
  if (license.serverIp) {
    publishDownstreamEvent(license.id, { type: "session:invalidate", reason: "server_ip_reset" });
  }
  res.status(204).end();
});

const DURATION_DAYS: Record<"day" | "week" | "month" | "3months", number> = {
  day: 1,
  week: 7,
  month: 30,
  "3months": 90,
};

const modifyDurationSchema = z.object({
  action: z.enum(["add", "remove"]),
  unit: z.enum(["day", "week", "month", "3months", "lifetime"]),
});

adminRouter.post("/admin/licenses/:id/modify-duration", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = modifyDurationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { action, unit } = parsed.data;

  if (unit === "lifetime") {
    // "Remove lifetime" has no sensible target date — an admin undoing a lifetime grant should
    // pick a concrete new expiry via "add" afterwards instead of us guessing one.
    if (action === "remove") return res.status(400).json({ error: "cannot_remove_lifetime" });
    await db.license.update({ where: { id: license.id }, data: { expiresAt: null, licenseType: "LIFETIME" } });
    invalidateLicensePermission(license.id);
    return res.status(204).end();
  }

  if (license.expiresAt === null) return res.status(409).json({ error: "license_is_lifetime" });

  const days = DURATION_DAYS[unit];
  if (days === undefined) return res.status(400).json({ error: "invalid_unit" });
  const base = action === "add" && license.expiresAt < new Date() ? new Date() : license.expiresAt;
  const deltaMs = days * 86_400_000 * (action === "add" ? 1 : -1);
  const newExpiresAt = new Date(base.getTime() + deltaMs);

  await db.license.update({ where: { id: license.id }, data: { expiresAt: newExpiresAt } });
  invalidateLicensePermission(license.id);
  res.status(204).end();
});

const nativeWatchSchema = z.object({
  serverId: z.number().int().min(1).max(65_535),
  playerLicense: z.string().min(1).max(256),
  connectionEpoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  resourceBootId: z.string().regex(/^[a-f0-9]{64}$/),
  enabled: z.boolean(),
}).strict();

/**
 * Wails-staff-only diagnostic toggle (native value watcher, see Wails/CLAUDE.md) — mounted under
 * this same admin router as everything else here, so it inherits index.ts's
 * `requireAuth, requireAdmin` chain. It additionally uses the regular dashboard scope: staff
 * must first grant themselves a temporary window for this exact customer server in the admin
 * panel. The requireAdmin mount still prevents an ordinary owner from guessing this URL.
 */
adminRouter.post("/admin/licenses/:licenseId/native-watch", async (req, res) => {
  const parsed = nativeWatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const license = await getOwnedLicense(req.params.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const target = await resolveLivePlayerTarget(license.id, parsed.data.serverId);
  if (
    !target
    || !matchesLivePlayerTarget(target, {
      playerId: parsed.data.serverId,
      playerLicense: parsed.data.playerLicense,
      connectionEpoch: parsed.data.connectionEpoch,
      resourceBootId: parsed.data.resourceBootId,
    })
  ) {
    return res.status(409).json({ error: "stale_player_target" });
  }

  try {
    await publishDownstreamEventRequired(license.id, {
      type: "player:watchNatives",
      serverId: target.playerId,
      playerLicense: target.playerLicense,
      connectionEpoch: target.connectionEpoch,
      resourceBootId: target.resourceBootId,
      enabled: parsed.data.enabled,
    });
  } catch (error) {
    console.error(`Failed to dispatch native-watch for ${license.id}/${target.playerId}`, error);
    return res.status(503).json({ error: "downstream_unavailable" });
  }
  res.json({ ok: true });
});
