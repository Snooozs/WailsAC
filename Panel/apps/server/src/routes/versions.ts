import { Router } from "express";
import AdmZip from "adm-zip";
import { db } from "@wails/database";
import { compareWailsVersions, latestWailsVersion, type UpdateBundleFile } from "@wails/types";
import { serializeVersion } from "../serialize.js";

export const versionsRouter = Router();

versionsRouter.get("/versions", async (_req, res) => {
  const versions = await db.version.findMany({
    where: { bundle: { isNot: null } },
    include: { bundle: { select: { id: true } } },
  });
  versions.sort((a, b) => compareWailsVersions(b.version, a.version));
  res.json(versions.map(serializeVersion));
});

versionsRouter.get("/versions/download", async (_req, res) => {
  const releases = await db.version.findMany({
    where: { bundle: { isNot: null }, isActive: true },
    select: { id: true, version: true },
  });
  const latest = latestWailsVersion(releases);
  if (!latest) return res.status(404).json({ error: "no_release_available" });
  const bundle = await db.versionBundle.findUnique({ where: { versionId: latest.id } });
  if (!bundle) return res.status(404).json({ error: "no_release_available" });

  const zip = new AdmZip();
  for (const file of bundle.files as UpdateBundleFile[]) {
    zip.addFile(file.path, Buffer.from(file.contentBase64, "base64"));
  }

  const archive = zip.toBuffer();
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="Wails-v${latest.version}.zip"`);
  res.setHeader("Content-Length", archive.length);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(archive);
});
