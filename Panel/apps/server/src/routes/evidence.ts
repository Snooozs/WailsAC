import { Router, type Request } from "express";
import { z } from "zod";
import { getInternalEvidenceToken } from "@wails/crypto";
import { EVIDENCE_CAPTURE_ID_REGEX, EVIDENCE_FILE_NAMES } from "@wails/types";
import { getLicenseForPermission } from "../lib/license-access.js";

export const evidenceRouter = Router();

const captureIdSchema = z.string().regex(EVIDENCE_CAPTURE_ID_REGEX);
const fileNameSchema = z.enum(EVIDENCE_FILE_NAMES);
const INGRESS_URL = (process.env.INGRESS_URL ?? "http://localhost:3002").replace(/\/$/, "");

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
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Wails Evidence</title><style>body{margin:0;background:#0b0b0c;color:#eee;font:14px system-ui;padding:24px}main{max-width:980px;margin:auto}video,img{display:block;width:100%;max-width:960px;background:#000;margin:12px 0;border:1px solid #333}h1{font-size:18px}p{color:#aaa}</style></head><body><main><h1>Ban Evidence</h1><p>30 seconds before the event, plus a 2-second tail · 360p / 15 FPS</p><video controls preload="metadata"><source src="${base}/clip.webm" type="video/webm"></video><img src="${base}/screenshot.webp" alt="Screenshot at the time of the ban" onerror="this.remove()"></main></body></html>`);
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

  const body = Buffer.from(await upstream.arrayBuffer());
  res.setHeader("Content-Type", upstream.headers.get("content-type") ?? "application/octet-stream");
  res.setHeader("Content-Length", String(body.length));
  res.setHeader("Cache-Control", "private, no-store");
  res.send(body);
});
