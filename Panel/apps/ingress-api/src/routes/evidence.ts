import { readFile, rm } from "node:fs/promises";
import { Router } from "express";
import { constantTimeEqual, getInternalEvidenceToken } from "@wails/crypto";
import { EVIDENCE_CONTENT_TYPES } from "@wails/types";
import { getEvidenceDirectoryPath, getEvidenceFilePath } from "../handlers.js";

export const evidenceRouter = Router();

evidenceRouter.get("/evidence/:licenseId/:captureId/:fileName", async (req, res) => {
  const token = getInternalEvidenceToken();
  const presented = req.get("x-wails-evidence-token");
  if (!token || !presented || !constantTimeEqual(presented, token)) {
    return res.status(403).json({ error: "forbidden" });
  }

  const filePath = getEvidenceFilePath(req.params.licenseId, req.params.captureId, req.params.fileName);
  if (!filePath) return res.status(404).json({ error: "not_found" });

  try {
    const body = await readFile(filePath);
    const contentType = (EVIDENCE_CONTENT_TYPES as Record<string, string>)[req.params.fileName];
    res.setHeader("Content-Type", contentType ?? "application/octet-stream");
    res.setHeader("Content-Length", String(body.length));
    res.setHeader("Cache-Control", "private, no-store");
    res.send(body);
  } catch {
    res.status(404).json({ error: "not_found" });
  }
});

evidenceRouter.delete("/evidence/:licenseId/:captureId", async (req, res) => {
  const token = getInternalEvidenceToken();
  const presented = req.get("x-wails-evidence-token");
  if (!token || !presented || !constantTimeEqual(presented, token)) {
    return res.status(403).json({ error: "forbidden" });
  }
  const directory = getEvidenceDirectoryPath(req.params.licenseId, req.params.captureId);
  if (!directory) return res.status(404).json({ error: "not_found" });
  await rm(directory, { recursive: true, force: true });
  res.status(204).end();
});
