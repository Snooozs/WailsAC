import { Router } from "express";
import { db } from "@wails/database";
import { decryptDevLogBatch, isDevLogDecryptionConfigured, type DevLogEntry } from "../lib/devlog-crypto.js";
import { getOwnedLicense } from "../lib/license-access.js";

export const devlogsRouter = Router({ caseSensitive: true });

type AggregatedDevLogEntry = {
  id: string;
  severity: string;
  message: string;
  count: number;
  firstAtMs: number;
  lastAtMs: number;
  occurrenceAtMs: number[];
  player: { id: string; playerName: string; playerLicense: string } | null;
};

function aggregateEntries(
  batches: Array<{
    id: string;
    player: { id: string; playerName: string; playerLicense: string } | null;
    entries: DevLogEntry[];
  }>
): AggregatedDevLogEntry[] {
  const groups = new Map<string, AggregatedDevLogEntry>();

  for (const batch of batches) {
    for (const entry of batch.entries) {
      if (!entry || typeof entry.severity !== "string" || typeof entry.message !== "string" || !Number.isFinite(entry.atMs)) {
        continue;
      }

      // Do not merge a player message with the same text from another player. Server-scoped
      // messages have no player id, so repeated messages such as "banlist updated" collapse to
      // a single expandable record while retaining every timestamp below it.
      const playerId = batch.player?.id ?? "server";
      const key = `${playerId}\u0000${entry.severity}\u0000${entry.message}`;
      const existing = groups.get(key);

      if (existing) {
        existing.count += 1;
        existing.firstAtMs = Math.min(existing.firstAtMs, entry.atMs);
        existing.lastAtMs = Math.max(existing.lastAtMs, entry.atMs);
        existing.occurrenceAtMs.push(entry.atMs);
        continue;
      }

      groups.set(key, {
        id: key,
        severity: entry.severity,
        message: entry.message,
        count: 1,
        firstAtMs: entry.atMs,
        lastAtMs: entry.atMs,
        occurrenceAtMs: [entry.atMs],
        player: batch.player,
      });
    }
  }

  return [...groups.values()]
    .map((entry) => ({ ...entry, occurrenceAtMs: entry.occurrenceAtMs.sort((a, b) => b - a) }))
    .sort((a, b) => b.lastAtMs - a.lastAtMs);
}

/** Staff-only devlogs scoped to one server. The owner dashboard never reaches this route. */
devlogsRouter.get("/admin/servers/:id/devlogs", async (req, res) => {
  if (!req.user!.isAdmin) return res.status(403).json({ error: "forbidden" });
  if (!isDevLogDecryptionConfigured()) return res.status(503).json({ error: "devlog_decryption_not_configured" });
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const scope = req.query.scope === "PLAYER" ? "PLAYER" : "SERVER";
  const batches = await db.devLogBatch.findMany({
    where: { licenseId: req.params.id, scope },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { license: { select: { serverName: true } }, player: { select: { id: true, playerName: true, playerLicense: true } } },
  });

  const decryptedBatches = batches.flatMap((batch) => {
    try {
      return [{ id: batch.id, player: batch.player, entries: decryptDevLogBatch(batch) }];
    } catch {
      // A corrupt historical batch must not make the entire staff log unavailable. The encrypted
      // source stays intact for investigation, while readable batches still reach the admin UI.
      return [];
    }
  });

  res.json({
    serverName: batches[0]?.license.serverName ?? null,
    scope,
    entries: aggregateEntries(decryptedBatches),
  });
});
