import { Router } from "express";
import AdmZip from "adm-zip";
import { db } from "@wails/database";
import { compareWailsVersions, latestWailsVersion, type UpdateBundleFile } from "@wails/types";
import { serializeVersion } from "../serialize.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { hasActiveAccessibleLicense } from "../lib/license-access.js";

export const versionsRouter = Router({ caseSensitive: true });
/** The Download page lists the newest releases only; a newer one pushes the oldest off the list. */
export const DOWNLOAD_VERSIONS_SHOWN = 10;
const MAX_DOWNLOAD_FILES = 250;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_LIMIT = 5;
const DOWNLOAD_WINDOW_MS = 10 * 60_000;
const checkDownloadRate = createRateLimiter();

function isSafeResourcePath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.length > 240 || path.includes("\0")) return false;
  const normalized = path.replace(/\\/g, "/");
  return !normalized.startsWith("/")
    && !/^[A-Za-z]:/.test(normalized)
    && normalized.split("/").every((part) => Boolean(part) && part !== "." && part !== "..");
}

export async function hasResourceDownloadEntitlement(user: { id: string; isAdmin: boolean }): Promise<boolean> {
  if (user.isAdmin) return true;
  const license = await db.license.findFirst({
    where: {
      ownerId: user.id,
      isBanned: false,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: { id: true },
  });
  return license !== null;
}

versionsRouter.get("/versions", async (req, res) => {
  if (!(await hasActiveAccessibleLicense(req.user!))) {
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(403).json({ error: "active_license_required" });
  }
  const versions = await db.version.findMany({
    where: { bundle: { isNot: null } },
    include: { bundle: { select: { id: true } } },
  });
  versions.sort((a, b) => compareWailsVersions(b.version, a.version));
  // Only a view: older releases stay published, because a server still running one would otherwise
  // be reported as an unknown version.
  res.json(versions.slice(0, DOWNLOAD_VERSIONS_SHOWN).map(serializeVersion));
});

versionsRouter.get("/versions/download", async (req, res) => {
  if (!(await hasResourceDownloadEntitlement(req.user!))) {
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(403).json({ error: "active_license_required" });
  }
  const rate = checkDownloadRate(req.user!.id, DOWNLOAD_LIMIT, DOWNLOAD_WINDOW_MS);
  res.setHeader("X-RateLimit-Limit", String(rate.limit));
  res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
  res.setHeader("X-RateLimit-Reset", String(Math.ceil(rate.resetAt / 1000)));
  if (!rate.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000))));
    return res.status(429).json({ error: "download_rate_limited" });
  }
  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { id: true, version: true },
  });
  const latest = latestWailsVersion(releases);
  if (!latest) return res.status(404).json({ error: "no_release_available" });
  const bundle = await db.versionBundle.findUnique({ where: { versionId: latest.id } });
  if (!bundle) return res.status(404).json({ error: "no_release_available" });

  const files = bundle.files as UpdateBundleFile[];
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_DOWNLOAD_FILES) {
    return res.status(503).json({ error: "invalid_release_bundle" });
  }

  const zip = new AdmZip();
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  for (const file of files) {
    if (!file || !isSafeResourcePath(file.path) || typeof file.contentBase64 !== "string" || seenPaths.has(file.path)) {
      return res.status(503).json({ error: "invalid_release_bundle" });
    }
    const body = Buffer.from(file.contentBase64, "base64");
    totalBytes += body.length;
    if (totalBytes > MAX_DOWNLOAD_BYTES) {
      return res.status(503).json({ error: "invalid_release_bundle" });
    }
    seenPaths.add(file.path);
    zip.addFile(file.path, body);
  }

  const archive = zip.toBuffer();
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="Wails-v${latest.version}.zip"`);
  res.setHeader("Content-Length", archive.length);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(archive);
});
