import { db } from "@wails/database";

/**
 * Combined 3-tier health status (2026-07-24, user-requested): replaces the raw "N/M checks
 * passed" badge with a friendlier, more informative status that also factors in the new
 * staff-only devlog stream (see apps/ingress-api/src/handlers.ts's handleDevLogs and
 * Wails/stuff/server/ingress.js's encryptDevLogBatch). Only DevLogBatch.severityCounts is used
 * here - that field is deliberately stored unencrypted precisely so this computation never needs
 * to decrypt anything. The actual log message content stays admin-only and is never part of this
 * status (which is shown to the license owner too, same as the checks badge always has been).
 */
export type HealthStatus = "healthy" | "partial" | "unhealthy";

const RECENT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const UNHEALTHY_WARN_THRESHOLD = 5;

export async function computeHealthStatus(licenseId: string, checks: Record<string, boolean>): Promise<HealthStatus> {
  const allPassed = Object.values(checks).every(Boolean);

  const recentBatches = await db.devLogBatch.findMany({
    where: { licenseId, createdAt: { gte: new Date(Date.now() - RECENT_WINDOW_MS) } },
    select: { severityCounts: true },
  });

  let warnCount = 0;
  for (const batch of recentBatches) {
    const counts = batch.severityCounts as Record<string, number> | null;
    warnCount += counts?.warn ?? 0;
  }

  if (!allPassed || warnCount >= UNHEALTHY_WARN_THRESHOLD) return "unhealthy";
  if (warnCount > 0) return "partial";
  return "healthy";
}

export const HEALTH_STATUS_LABELS: Record<HealthStatus, string> = {
  healthy: "Fully Healthy",
  partial: "Partial Health",
  unhealthy: "Unhealthy",
};
