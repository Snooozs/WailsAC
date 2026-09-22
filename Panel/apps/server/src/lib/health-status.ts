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

function judgeHealthStatus(allPassed: boolean, warnCount: number): HealthStatus {
  if (!allPassed || warnCount >= UNHEALTHY_WARN_THRESHOLD) return "unhealthy";
  if (warnCount > 0) return "partial";
  return "healthy";
}

/** One query for as many licenses as needed instead of one per license - the admin server-health
 * list was calling computeHealthStatus per server, firing a separate devLogBatch query for each
 * of them. */
export async function getRecentWarnCounts(licenseIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (licenseIds.length === 0) return counts;

  const recentBatches = await db.devLogBatch.findMany({
    where: { licenseId: { in: licenseIds }, createdAt: { gte: new Date(Date.now() - RECENT_WINDOW_MS) } },
    select: { licenseId: true, severityCounts: true },
  });

  for (const batch of recentBatches) {
    const warn = (batch.severityCounts as Record<string, number> | null)?.warn ?? 0;
    counts.set(batch.licenseId, (counts.get(batch.licenseId) ?? 0) + warn);
  }
  return counts;
}

export async function computeHealthStatus(licenseId: string, checks: Record<string, boolean>): Promise<HealthStatus> {
  const allPassed = Object.values(checks).every(Boolean);
  const warnCount = (await getRecentWarnCounts([licenseId])).get(licenseId) ?? 0;
  return judgeHealthStatus(allPassed, warnCount);
}

/** Batched counterpart of computeHealthStatus for a whole server list - one devLogBatch query for
 * every license instead of one per license. */
export async function computeHealthStatuses(
  entries: { licenseId: string; checks: Record<string, boolean> }[]
): Promise<Map<string, HealthStatus>> {
  const warnCounts = await getRecentWarnCounts(entries.map((entry) => entry.licenseId));
  const statuses = new Map<string, HealthStatus>();
  for (const { licenseId, checks } of entries) {
    const allPassed = Object.values(checks).every(Boolean);
    statuses.set(licenseId, judgeHealthStatus(allPassed, warnCounts.get(licenseId) ?? 0));
  }
  return statuses;
}

export const HEALTH_STATUS_LABELS: Record<HealthStatus, string> = {
  healthy: "Fully Healthy",
  partial: "Partial Health",
  unhealthy: "Unhealthy",
};
