import { Router } from "express";
import { db } from "@wails/database";
import { getLicenseForPermission, isLicenseAdminTier } from "../lib/license-access.js";
import { serializeLog } from "../serialize.js";

export const logsRouter = Router({ caseSensitive: true });

const VALID_SEVERITIES = new Set(["info", "warning", "detection", "critical"]);

logsRouter.get("/licenses/:id/logs", async (req, res) => {
  const license = await getLicenseForPermission(req.params.id, req.user!, "VIEW_LOGS");
  if (!license) return res.status(404).json({ error: "not_found" });

  const severity = typeof req.query.severity === "string" ? req.query.severity : undefined;
  const logs = await db.serverLog.findMany({
    where: {
      licenseId: license.id,
      ...(severity && VALID_SEVERITIES.has(severity) ? { severity: severity as never } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  // VIEW_LOGS alone only grants routine info/warning + category-level detection/critical
  // visibility; the detailed message text on those two severities needs MANAGE_ADMINS/owner too.
  const canSeeDetail = isLicenseAdminTier(license, req.user!.id);
  res.json(logs.map((log) => serializeLog(log, canSeeDetail)));
});
