import Redis from "ioredis";
import { db, type Prisma } from "@wails/database";
import { closeOpenPlayerSessions } from "./handlers.js";
import { deleteEvidenceCapture, getEvidenceStore } from "./evidence-store/index.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:56379";
const redis = new Redis(REDIS_URL);

const MAINTENANCE_INTERVAL_MS = 60_000;
const PRESENCE_TIMEOUT_MS = 45_000;
const METRIC_BUCKET_MS = 60 * 60_000;
const RETENTION_MS = 90 * 86_400_000;
// Owner decision 2026-10-03. Dev logs were never pruned and had grown to two thirds of the
// database; nothing reads them beyond a recent window (health status, staff log view).
const DEV_LOG_RETENTION_MS = 14 * 86_400_000;
const EVIDENCE_SWEEP_INTERVAL_MS = 60 * 60_000;
// Long enough that a capture still being handed to the store is never mistaken for an orphan:
// the upload is queued the moment the local commit lands, and the backlog only grows past this
// during an outage, where the local copy - not the remote one - is what is waiting.
const EVIDENCE_SWEEP_MIN_AGE_MS = 15 * 60_000;

function floorToBucket(now: Date, bucketMs: number): Date {
  return new Date(Math.floor(now.getTime() / bucketMs) * bucketMs);
}

/**
 * Repairs stale online state and, once per hour, records bounded historical snapshots.
 *
 * Heartbeat remains the fast path. This job is the crash/network-partition safety net for cases
 * where a WebSocket close handler never runs (process kill, host failure, broken TCP path).
 */
export async function runMaintenanceCycle(now = new Date(), snapshotMetrics = true): Promise<void> {
  const staleCutoff = new Date(now.getTime() - PRESENCE_TIMEOUT_MS);
  const staleServers = await db.serverInfo.findMany({
    where: { isOnline: true, lastActiveAt: { lt: staleCutoff } },
    select: { licenseId: true, lastActiveAt: true },
  });

  for (const server of staleServers) {
    await closeOpenPlayerSessions(
      server.licenseId,
      "HEARTBEAT_TIMEOUT",
      server.lastActiveAt ?? staleCutoff,
    );
  }
  if (staleServers.length > 0) {
    await db.serverInfo.updateMany({
      where: {
        licenseId: { in: staleServers.map((server) => server.licenseId) },
        isOnline: true,
        lastActiveAt: { lt: staleCutoff },
      },
      data: { isOnline: false, playerCount: 0 },
    });
  }

  if (!snapshotMetrics) return;

  const metricTimestamp = floorToBucket(now, METRIC_BUCKET_MS);
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const activeBanWhere: Prisma.BanWhereInput = {
    revokedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };

  const [servers, banCounts, totalServers, totalBansToday] = await Promise.all([
    db.serverInfo.findMany({
      select: { licenseId: true, isOnline: true, playerCount: true },
    }),
    db.ban.groupBy({
      by: ["licenseId"],
      where: activeBanWhere,
      _count: { licenseId: true },
    }),
    db.license.count({
      where: {
        isBanned: false,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    }),
    db.ban.count({ where: { bannedAt: { gte: dayStart } } }),
  ]);

  const banCountByLicense = new Map(
    banCounts.map((entry) => [entry.licenseId, entry._count.licenseId]),
  );
  for (const server of servers) {
    await db.serverMetrics.upsert({
      where: {
        licenseId_timestamp: {
          licenseId: server.licenseId,
          timestamp: metricTimestamp,
        },
      },
      create: {
        licenseId: server.licenseId,
        timestamp: metricTimestamp,
        playerCount: server.isOnline ? server.playerCount : 0,
        banCount: banCountByLicense.get(server.licenseId) ?? 0,
      },
      update: {
        playerCount: server.isOnline ? server.playerCount : 0,
        banCount: banCountByLicense.get(server.licenseId) ?? 0,
      },
    });
  }

  const onlineServers = servers.filter((server) => server.isOnline);
  const onlinePlayers = onlineServers.reduce((sum, server) => sum + server.playerCount, 0);
  await db.globalStats.upsert({
    where: { timestamp: metricTimestamp },
    create: {
      timestamp: metricTimestamp,
      onlineServers: onlineServers.length,
      onlinePlayers,
      totalServers,
      totalBansToday,
    },
    update: {
      onlineServers: onlineServers.length,
      onlinePlayers,
      totalServers,
      totalBansToday,
    },
  });

  const retentionCutoff = new Date(now.getTime() - RETENTION_MS);
  await Promise.all([
    db.serverMetrics.deleteMany({ where: { timestamp: { lt: retentionCutoff } } }),
    db.globalStats.deleteMany({ where: { timestamp: { lt: retentionCutoff } } }),
    db.devLogBatch.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - DEV_LOG_RETENTION_MS) } },
    }),
  ]);
}

/**
 * Deletes stored captures that no live ban refers to any more.
 *
 * Evidence is kept for exactly as long as its ban exists (owner decision, 2026-08-26) - there is
 * no time-based expiry. Revoking a ban already deletes the capture inline, so this is the safety
 * net for the two paths that leak: an upload that completed after its ban failed to commit, and a
 * ban row removed without going through the unban handler.
 */
export async function sweepOrphanedEvidence(now = new Date()): Promise<number> {
  const store = getEvidenceStore();
  if (!store) return 0;

  let removed = 0;
  for (const capture of await store.list()) {
    if (now.getTime() - capture.createdAt.getTime() < EVIDENCE_SWEEP_MIN_AGE_MS) continue;
    const ban = await db.ban.findFirst({
      where: {
        licenseId: capture.licenseId,
        revokedAt: null,
        evidenceUrl: { endsWith: `/evidence/${capture.captureId}` },
      },
      select: { id: true },
    });
    if (ban) continue;
    await deleteEvidenceCapture(capture.licenseId, capture.captureId);
    removed += 1;
  }
  if (removed > 0) console.log(`Evidence orphan sweep removed ${removed} capture(s)`);
  return removed;
}

async function scheduledCycle(): Promise<void> {
  const now = new Date();
  const minuteBucket = Math.floor(now.getTime() / MAINTENANCE_INTERVAL_MS);
  const lock = await redis.set(
    `ingress:maintenance:${minuteBucket}`,
    process.pid.toString(),
    "PX",
    MAINTENANCE_INTERVAL_MS - 5_000,
    "NX",
  );
  if (lock !== "OK") return;

  const metricBucket = Math.floor(now.getTime() / METRIC_BUCKET_MS);
  const snapshotLock = await redis.set(
    `ingress:metrics:${metricBucket}`,
    process.pid.toString(),
    "PX",
    METRIC_BUCKET_MS * 2,
    "NX",
  );
  await runMaintenanceCycle(now, snapshotLock === "OK");

  const sweepBucket = Math.floor(now.getTime() / EVIDENCE_SWEEP_INTERVAL_MS);
  const sweepLock = await redis.set(
    `ingress:evidence-sweep:${sweepBucket}`,
    process.pid.toString(),
    "PX",
    EVIDENCE_SWEEP_INTERVAL_MS * 2,
    "NX",
  );
  if (sweepLock === "OK") {
    // Never fatal to the cycle: presence repair and metrics must keep running through a store
    // outage.
    await sweepOrphanedEvidence(now).catch((error: unknown) => {
      console.error("Evidence orphan sweep failed", error);
    });
  }
}

export function startIngressMaintenance(): void {
  const run = () => {
    scheduledCycle().catch((error) => {
      console.error("Ingress maintenance cycle failed", error);
    });
  };
  run();
  const timer = setInterval(run, MAINTENANCE_INTERVAL_MS);
  timer.unref();
}
