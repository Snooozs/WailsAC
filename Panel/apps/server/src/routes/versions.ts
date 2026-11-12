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
/** Every file of the download sits in this folder, so any way of extracting the ZIP yields `Wails`. */
export const DOWNLOAD_RESOURCE_FOLDER = "Wails";
export const DOWNLOAD_GUIDE_FILE = "READ-ME-FIRST.txt";

export function downloadGuideText(version: string): string {
  const cfg = [
    "   add_ace resource.Wails command allow",
    "   add_unsafe_child_process_permission \"Wails\"",
    "   add_unsafe_worker_permission \"Wails\"",
    "   ensure Wails",
  ];
  // BOM: older Windows Notepad reads a file without one as ANSI and garbles the umlauts
  return "\uFEFF" + [
    `Wails Anticheat v${version} - installation`,
    "========================================",
    "",
    "1. Copy the folder \"Wails\" from this ZIP into the \"resources\" folder of your server.",
    "   The folder has to be named exactly Wails. Afterwards this file exists:",
    "      resources/Wails/fxmanifest.lua",
    "   Do not rename the folder and do not put it inside another folder named Wails.",
    "",
    "2. Open server.cfg and add these four lines:",
    "",
    ...cfg,
    "",
    "3. Restart the whole server (stop and start FXServer, or \"Restart Server\" in txAdmin).",
    "   Restarting only the resource is not enough.",
    "",
    "4. Read the server console. Wails says what is missing. If it prints an IP address, enter it at",
    "   https://wailsac.eu -> your server -> Server Details -> Server IP (without a port).",
    "   Wails then connects by itself. \"Anticheat started successfully.\" means you are done.",
    "",
    "Checklist at any time: type   wails status   into the server console.",
    "Needed: OneSync switched on, FXServer build 14317 or newer.",
    "Do not edit, rename or replace files inside the Wails folder. Updates install themselves.",
    "Guide: https://wailsac.eu/docs    Help: open a ticket on https://discord.gg/wails",
    "",
    "",
    "Deutsch",
    "=======",
    "",
    "1. Den Ordner \"Wails\" aus dieser ZIP in den Ordner \"resources\" deines Servers kopieren.",
    "   Der Ordner muss genau Wails heißen. Danach gibt es diese Datei:",
    "      resources/Wails/fxmanifest.lua",
    "   Den Ordner nicht umbenennen und nicht in einen zweiten Ordner Wails legen.",
    "",
    "2. server.cfg öffnen und diese vier Zeilen eintragen:",
    "",
    ...cfg,
    "",
    "3. Den ganzen Server neu starten (FXServer stoppen und starten, oder \"Restart Server\" in txAdmin).",
    "   Nur die Resource neu zu starten reicht nicht.",
    "",
    "4. Die Server-Konsole lesen. Wails sagt, was fehlt. Zeigt es eine IP-Adresse an, trage sie auf",
    "   https://wailsac.eu -> dein Server -> Server Details -> Server IP ein (ohne Port).",
    "   Wails verbindet sich dann von selbst. \"Anticheat started successfully.\" heißt: fertig.",
    "",
    "Checkliste jederzeit: in der Server-Konsole   wails status   eingeben.",
    "Nötig: OneSync eingeschaltet, FXServer-Build 14317 oder neuer.",
    "Dateien im Ordner Wails nicht bearbeiten, umbenennen oder ersetzen. Updates kommen von selbst.",
    "Anleitung: https://wailsac.eu/docs    Hilfe: Ticket auf https://discord.gg/wails",
    "",
  ].join("\r\n");
}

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
    zip.addFile(`${DOWNLOAD_RESOURCE_FOLDER}/${file.path}`, body);
  }
  zip.addFile(DOWNLOAD_GUIDE_FILE, Buffer.from(downloadGuideText(latest.version), "utf8"));

  const archive = zip.toBuffer();
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="Wails-v${latest.version}.zip"`);
  res.setHeader("Content-Length", archive.length);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(archive);
});
