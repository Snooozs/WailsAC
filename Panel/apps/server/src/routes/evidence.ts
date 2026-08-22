import { Router, type Request } from "express";
import { z } from "zod";
import { getInternalEvidenceToken } from "@wails/crypto";
import { EVIDENCE_CAPTURE_ID_REGEX, EVIDENCE_FILE_NAMES } from "@wails/types";
import { getLicenseForPermission, isLicenseAdminTier } from "../lib/license-access.js";

export const evidenceRouter = Router({ caseSensitive: true });

const captureIdSchema = z.string().regex(EVIDENCE_CAPTURE_ID_REGEX);
const fileNameSchema = z.enum(EVIDENCE_FILE_NAMES);
const INGRESS_URL = (process.env.INGRESS_URL ?? "http://localhost:3002").replace(/\/$/, "");

// Gated to MANAGE_BANS — same bar bans.ts uses to view the ban list at all (see its "MANAGE_BANS
// gates viewing too, not just creating/deleting" comment). Evidence is ban detail, so a member who
// can't even see the ban list must not be able to view/download its clip, screenshot, or manifest
// either. Previously gated only by getOwnedLicense (plain membership, no permission check) - any
// invited member with zero granted permissions could open the WS, receive ban:created's
// un-redacted evidenceUrl, and fetch the evidence directly, bypassing this exact permission bar.
async function getAuthorizedEvidence(req: Request) {
  const licenseId = typeof req.params.id === "string" ? req.params.id : "";
  const license = await getLicenseForPermission(licenseId, req.user!, "MANAGE_BANS");
  if (!license) return null;
  const captureId = captureIdSchema.safeParse(typeof req.params.captureId === "string" ? req.params.captureId : "");
  if (!captureId.success) return null;
  return { license, captureId: captureId.data };
}

evidenceRouter.get("/licenses/:id/evidence/:captureId", async (req, res) => {
  const authorized = await getAuthorizedEvidence(req);
  if (!authorized) return res.status(404).json({ error: "not_found" });
  if (!getInternalEvidenceToken()) return res.status(503).json({ error: "evidence_not_configured" });

  const base = `/api/licenses/${encodeURIComponent(authorized.license.id)}/evidence/${encodeURIComponent(authorized.captureId)}`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Wails Evidence</title><style>body{margin:0;background:#0b0b0c;color:#eee;font:14px system-ui;padding:24px}main{max-width:1280px;margin:auto}video,img{display:block;width:100%;max-width:1280px;background:#000;margin:12px 0;border:1px solid #333}h1{font-size:18px}p{color:#aaa}</style></head><body><main><h1>Ban Evidence</h1><p>3 seconds before the event, plus a 2-second tail · 360p / 10 FPS · confirmed WebP frame</p><video controls preload="metadata"><source src="${base}/clip.webm" type="video/webm"></video><img src="${base}/screenshot.webp" alt="Screenshot derived from the confirmed ban clip"></main></body></html>`);
});

evidenceRouter.get("/licenses/:id/evidence/:captureId/:fileName", async (req, res) => {
  const authorized = await getAuthorizedEvidence(req);
  if (!authorized) return res.status(404).json({ error: "not_found" });
  const fileName = fileNameSchema.safeParse(req.params.fileName);
  const token = getInternalEvidenceToken();
  if (!fileName.success) return res.status(404).json({ error: "not_found" });
  if (!token) return res.status(503).json({ error: "evidence_not_configured" });

  const upstream = await fetch(
    `${INGRESS_URL}/evidence/${encodeURIComponent(authorized.license.id)}/${encodeURIComponent(authorized.captureId)}/${fileName.data}`,
    { headers: { "x-wails-evidence-token": token } }
  );
  if (!upstream.ok) return res.status(upstream.status === 403 ? 502 : 404).json({ error: "not_found" });

  let body = Buffer.from(await upstream.arrayBuffer());
  // manifest.json carries the same free-text detection reason as Ban.reason (server.lua's
  // evidenceStart payload sets it, ingress-api spreads it straight into the file - see
  // handleEvidenceStart/handleEvidenceFinalize). MANAGE_BANS alone only buys category-level
  // visibility elsewhere in this codebase (serializeBan/redactForNonAdmin gate the actual reason
  // text behind the stricter owner-or-MANAGE_ADMINS tier) - mirror that here instead of handing
  // every MANAGE_BANS holder the raw reason through this second, previously-unredacted path.
  if (fileName.data === "manifest.json" && !isLicenseAdminTier(authorized.license, req.user!.id)) {
    try {
      const manifest = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      if ("reason" in manifest) manifest.reason = null;
      body = Buffer.from(JSON.stringify(manifest));
    } catch {
      // Malformed manifest from upstream - fail closed by refusing to serve it rather than
      // risking an unredacted reason slipping through unparsed.
      return res.status(502).json({ error: "invalid_manifest" });
    }
  }
  res.setHeader("Content-Type", upstream.headers.get("content-type") ?? "application/octet-stream");
  res.setHeader("Content-Length", String(body.length));
  res.setHeader("Cache-Control", "private, no-store");
  res.send(body);
});
