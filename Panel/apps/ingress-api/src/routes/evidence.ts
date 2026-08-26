import { Router } from "express";
import { constantTimeEqual, getInternalEvidenceToken } from "@wails/crypto";
import { EVIDENCE_CONTENT_TYPES } from "@wails/types";
import { deleteEvidenceCapture, readEvidenceFile } from "../evidence-store/index.js";

export const evidenceRouter = Router();

evidenceRouter.get("/evidence/:licenseId/:captureId/:fileName", async (req, res) => {
  const token = getInternalEvidenceToken();
  const presented = req.get("x-wails-evidence-token");
  if (!token || !presented || !constantTimeEqual(presented, token)) {
    return res.status(403).json({ error: "forbidden" });
  }

  let body: Buffer | null;
  try {
    // Local disk first, remote store second - see evidence-store/index.ts. A store failure is a
    // 502 rather than a 404 so a Drive outage never looks like deleted evidence to the Panel.
    body = await readEvidenceFile(req.params.licenseId, req.params.captureId, req.params.fileName);
  } catch (error) {
    console.error(`Evidence read failed for ${req.params.licenseId}:${req.params.captureId}`, error);
    return res.status(502).json({ error: "evidence_unavailable" });
  }
  if (!body) return res.status(404).json({ error: "not_found" });

  const contentType = (EVIDENCE_CONTENT_TYPES as Record<string, string>)[req.params.fileName];
  res.setHeader("Content-Type", contentType ?? "application/octet-stream");
  res.setHeader("Content-Length", String(body.length));
  res.setHeader("Cache-Control", "private, no-store");
  res.send(body);
});

evidenceRouter.delete("/evidence/:licenseId/:captureId", async (req, res) => {
  const token = getInternalEvidenceToken();
  const presented = req.get("x-wails-evidence-token");
  if (!token || !presented || !constantTimeEqual(presented, token)) {
    return res.status(403).json({ error: "forbidden" });
  }
  try {
    const deleted = await deleteEvidenceCapture(req.params.licenseId, req.params.captureId);
    if (!deleted) return res.status(404).json({ error: "not_found" });
  } catch (error) {
    console.error(`Evidence delete failed for ${req.params.licenseId}:${req.params.captureId}`, error);
    return res.status(502).json({ error: "evidence_unavailable" });
  }
  res.status(204).end();
});
