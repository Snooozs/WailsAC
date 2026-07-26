import { Router } from "express";
import { db } from "@wails/database";
import { decryptDevLogBatch, isDevLogDecryptionConfigured } from "../lib/devlog-crypto.js";

export const devlogsRouter = Router();

/** Staff-only devlogs scoped to one server. The owner dashboard never reaches this route. */
devlogsRouter.get("/admin/servers/:id/devlogs", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });
  if (!isDevLogDecryptionConfigured()) return res.status(503).json({ error: "devlog_decryption_not_configured" });

  const scope = req.query.scope === "PLAYER" ? "PLAYER" : "SERVER";
  const batches = await db.devLogBatch.findMany({
    where: { licenseId: req.params.id, scope },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { license: { select: { serverName: true } }, player: { select: { id: true, playerName: true, playerLicense: true } } },
  });

  res.json({
    serverName: batches[0]?.license.serverName ?? null,
    scope,
    batches: batches.map((batch) => ({
      id: batch.id,
      licenseId: batch.licenseId,
      scope: batch.scope,
      player: batch.player,
      severityCounts: batch.severityCounts,
      entryCount: batch.entryCount,
      createdAt: batch.createdAt.toISOString(),
      entries: decryptDevLogBatch(batch),
    })),
  });
});
