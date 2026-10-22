// PROPOSAL ONLY. This file is not part of the Panel, is not imported by anything and has never been run.
// It shows how the pure code of this experiment would sit in `apps/server/src/routes/exports.ts`, using helpers the
// Panel already has (`getLicenseForPermission`, `isLicenseAdminTier`, `serializeBan`, `serializeLog`, `createRateLimiter`).
//
// Why POST: the audit middleware (`discordAuditMiddleware`) records only POST, PUT, PATCH and DELETE. A bulk read of
// player identifiers is exactly what an owner wants in the activity log, and a POST is recorded without changing the
// middleware. The request body (dataset, range, columns) is stored, the file is not.
import { Router } from "express";
import { db } from "@wails/database";
import { getLicenseForPermission, isLicenseAdminTier } from "../lib/license-access.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { serializeBan, serializeLog } from "../serialize.js";
import { contentType, exportChunks, exportFileName, MAX_ROWS, parseExportRequest } from "../lib/export.js"; // src/export.ts of the experiment
import { BAN_ORDER, LOG_ORDER, banWhere, logWhere } from "../lib/export-where.js"; // src/where.ts of the experiment

export const exportsRouter = Router({ caseSensitive: true });

const checkExportRate = createRateLimiter();
const EXPORTS_PER_LICENSE_PER_HOUR = 6;

exportsRouter.post("/licenses/:id/exports", async (req, res) => {
  // The permission depends on the dataset, so it is read from the body first. An unreadable body is a 400 before any
  // license lookup; a wrong dataset cannot reach the other permission.
  const dataset = typeof req.body?.dataset === "string" ? req.body.dataset : "";
  const permission = dataset === "bans" ? "MANAGE_BANS" : dataset === "logs" ? "VIEW_LOGS" : null;
  if (!permission) return res.status(400).json({ error: "invalid_dataset", field: "dataset" });

  const license = await getLicenseForPermission(req.params.id, req.user!, permission);
  if (!license) return res.status(404).json({ error: "not_found" });

  const viewer = { adminTier: isLicenseAdminTier(license, req.user!.id) };
  const parsed = parseExportRequest(req.body, viewer);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error, field: parsed.field });
  const request = parsed.request;

  const rate = checkExportRate(`${license.id}`, EXPORTS_PER_LICENSE_PER_HOUR, 60 * 60_000);
  if (!rate.allowed) return res.status(429).json({ error: "rate_limited", retryAt: new Date(rate.resetAt).toISOString() });

  const now = new Date();
  // The row count is known before the first byte: a file that would be cut off is refused instead of cut off.
  const total = request.dataset === "bans"
    ? await db.ban.count({ where: banWhere(license.id, request, now) })
    : await db.serverLog.count({ where: logWhere(license.id, request) });
  if (total > MAX_ROWS) return res.status(413).json({ error: "too_many_rows", total, max: MAX_ROWS });

  const signal = { aborted: false };
  res.on("close", () => { if (!res.writableFinished) signal.aborted = true; });
  res.status(200);
  res.setHeader("Content-Type", contentType(request.format));
  // The file name is built from the server name (free text) and goes through the same cleaner the tests attack.
  res.setHeader("Content-Disposition", `attachment; filename="${exportFileName(license.serverName ?? "server", request, now)}"`);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Export-Rows", String(total));

  const read = request.dataset === "bans"
    ? async (cursor: { at: string; id: string } | null, take: number) =>
        (await db.ban.findMany({
          where: banWhere(license.id, request, now, cursor),
          include: { player: true, identifiers: true },
          orderBy: [...BAN_ORDER],
          take,
        })).map((ban) => serializeBan(ban, viewer.adminTier))
    : async (cursor: { at: string; id: string } | null, take: number) =>
        (await db.serverLog.findMany({
          where: logWhere(license.id, request, cursor),
          orderBy: [...LOG_ORDER],
          take,
        })).map((log) => serializeLog(log, viewer.adminTier));

  try {
    for await (const chunk of exportChunks({ request, now, read: read as never, signal })) {
      if (signal.aborted) break;
      // Back-pressure: wait for the socket to drain instead of buffering a hundred thousand rows.
      if (!res.write(chunk)) await new Promise<void>((resolve) => { res.once("drain", resolve); res.once("close", resolve); });
    }
  } catch (error) {
    // Headers are already sent: the only honest signal left is to cut the connection so the browser shows a failed download.
    console.error(`Export failed for ${license.id}`, error);
    res.destroy();
    return;
  }
  res.end();
});
