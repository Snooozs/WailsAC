import { db } from "@wails/database";
import { mailConfig } from "./config.js";
import { queueUserMail } from "./notices.js";

/** The automatic mails that come from a scan instead of a request: license reminders, server
 * alerts and the weekly digest. Every scan is idempotent through the mail's dedupe key, so two
 * containers during a deploy, or a restart mid-scan, queue each mail once. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const OFFLINE_AFTER_MS = 15 * MINUTE;
// An outage older than this was there before anyone could have been told; no mail for it.
const OFFLINE_LOOKBACK_MS = 6 * HOUR;
// Many servers dropping at the same moment is the panel's side (a deploy, an ingress restart), not
// theirs. Their owners would all get a mail for something they can't fix.
const MASS_EVENT_WINDOW_MS = 2 * MINUTE;
const MASS_EVENT_SERVERS = 5;
const PROTECTION_LOOKBACK_MS = 30 * MINUTE;
const PROTECTION_MASS_WINDOW_MS = 10 * MINUTE;
const ENDED_NOTICE_WINDOW_MS = 3 * DAY;

export type ExpiryStage = "7d" | "1d" | "ended";

export function expiryStage(expiresAt: Date, now: Date): ExpiryStage | null {
  const remaining = expiresAt.getTime() - now.getTime();
  if (remaining <= 0) return remaining > -ENDED_NOTICE_WINDOW_MS ? "ended" : null;
  if (remaining <= DAY) return "1d";
  if (remaining <= 7 * DAY) return "7d";
  return null;
}

/** Drops every timestamp that has MASS_EVENT_SERVERS or more neighbours within `windowMs`. */
export function withoutMassEvents<T>(items: T[], at: (item: T) => number, windowMs: number, threshold: number): T[] {
  const times = items.map(at).sort((a, b) => a - b);
  return items.filter((item) => {
    const time = at(item);
    let count = 0;
    for (const other of times) if (Math.abs(other - time) <= windowMs) count += 1;
    return count < threshold;
  });
}

export async function scanLicenseExpiry(now = new Date()): Promise<void> {
  const licenses = await db.license.findMany({
    where: {
      isBanned: false,
      expiresAt: { gt: new Date(now.getTime() - ENDED_NOTICE_WINDOW_MS), lte: new Date(now.getTime() + 7 * DAY) },
    },
    select: { id: true, serverName: true, licenseType: true, expiresAt: true, ownerId: true },
  });
  for (const license of licenses) {
    if (!license.expiresAt) continue;
    const stage = expiryStage(license.expiresAt, now);
    if (!stage) continue;
    await queueUserMail({
      userId: license.ownerId,
      template: "license_expiry",
      data: {
        serverName: license.serverName,
        licenseId: license.id,
        licenseType: license.licenseType,
        expiresAt: license.expiresAt.toISOString(),
        stage,
      },
      // The expiry is part of the key: an extended license gets its reminders again for the new date.
      dedupeKey: `license-expiry:${license.id}:${stage}:${license.expiresAt.toISOString()}`,
      licenseId: license.id,
    });
  }
}

async function mailedRecently(licenseId: string, template: string, now: Date): Promise<boolean> {
  const recent = await db.mailMessage.findFirst({
    where: { licenseId, category: template, createdAt: { gte: new Date(now.getTime() - DAY) } },
    select: { id: true },
  });
  return recent !== null;
}

export async function scanServerOffline(now = new Date()): Promise<void> {
  const offline = await db.serverInfo.findMany({
    where: {
      isOnline: false,
      lastActiveAt: { lte: new Date(now.getTime() - OFFLINE_AFTER_MS), gte: new Date(now.getTime() - OFFLINE_LOOKBACK_MS) },
    },
    select: {
      licenseId: true,
      lastActiveAt: true,
      license: { select: { serverName: true, ownerId: true, isBanned: true, expiresAt: true } },
    },
  });
  const candidates = withoutMassEvents(offline, (entry) => entry.lastActiveAt!.getTime(), MASS_EVENT_WINDOW_MS, MASS_EVENT_SERVERS);
  for (const entry of candidates) {
    const { license } = entry;
    if (license.isBanned || (license.expiresAt && license.expiresAt <= now)) continue;
    if (await mailedRecently(entry.licenseId, "server_offline", now)) continue;
    await queueUserMail({
      userId: license.ownerId,
      template: "server_offline",
      data: {
        serverName: license.serverName,
        licenseId: entry.licenseId,
        lastSeenAt: entry.lastActiveAt!.toISOString(),
        minutes: Math.floor((now.getTime() - entry.lastActiveAt!.getTime()) / MINUTE),
      },
      dedupeKey: `server-offline:${entry.licenseId}:${entry.lastActiveAt!.toISOString()}`,
      licenseId: entry.licenseId,
    });
  }
}

/** The resource writes "Protection gate" into the console when it closes its gate. The text is the
 * customer-safe one the console already shows every team member. */
export async function scanProtectionNotices(now = new Date()): Promise<void> {
  const logs = await db.serverLog.findMany({
    where: { category: "Protection gate", createdAt: { gte: new Date(now.getTime() - PROTECTION_LOOKBACK_MS) } },
    orderBy: { createdAt: "desc" },
    distinct: ["licenseId"],
    select: { id: true, licenseId: true, message: true, createdAt: true, license: { select: { serverName: true, ownerId: true, isBanned: true, expiresAt: true } } },
  });
  const candidates = withoutMassEvents(logs, (entry) => entry.createdAt.getTime(), PROTECTION_MASS_WINDOW_MS, MASS_EVENT_SERVERS);
  for (const log of candidates) {
    const { license } = log;
    // An ended or suspended license closes the gate on purpose; the expiry mail already said so.
    if (license.isBanned || (license.expiresAt && license.expiresAt <= now)) continue;
    if (await mailedRecently(log.licenseId, "protection_paused", now)) continue;
    await queueUserMail({
      userId: license.ownerId,
      template: "protection_paused",
      data: { serverName: license.serverName, licenseId: log.licenseId, at: log.createdAt.toISOString(), message: log.message },
      dedupeKey: `protection-paused:${log.id}`,
      licenseId: log.licenseId,
    });
  }
}

/** Berlin wall-clock parts of an instant. */
export function berlinParts(date: Date): { year: number; month: number; day: number; weekday: number; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday ?? "") + 1;
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), weekday, hour: Number(parts.hour) };
}

function berlinOffsetMs(instant: number): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", timeZoneName: "longOffset" })
    .formatToParts(new Date(instant))
    .find((part) => part.type === "timeZoneName")?.value ?? "GMT+01:00";
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!match) return 0;
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * HOUR + Number(match[3]) * MINUTE);
}

/** The instant Berlin's clock shows midnight of that calendar day. */
export function berlinMidnight(year: number, month: number, day: number): Date {
  const guess = Date.UTC(year, month - 1, day);
  return new Date(guess - berlinOffsetMs(guess));
}

/** Monday 00:00 (Berlin) of the week before the one `now` is in, and Monday 00:00 of this week. */
export function previousBerlinWeek(now: Date): { from: Date; to: Date } {
  const { year, month, day, weekday } = berlinParts(now);
  const thisMonday = new Date(Date.UTC(year, month - 1, day - (weekday - 1)));
  const to = berlinMidnight(thisMonday.getUTCFullYear(), thisMonday.getUTCMonth() + 1, thisMonday.getUTCDate());
  const lastMonday = new Date(thisMonday.getTime() - 7 * DAY);
  const from = berlinMidnight(lastMonday.getUTCFullYear(), lastMonday.getUTCMonth() + 1, lastMonday.getUTCDate());
  return { from, to };
}

export async function scanWeeklyDigest(now = new Date()): Promise<void> {
  const { weekday, hour } = berlinParts(now);
  if (weekday !== 1 || hour < 8) return;
  const { from, to } = previousBerlinWeek(now);
  const subscribers = await db.emailPreference.findMany({ where: { weeklyDigest: true }, select: { userId: true } });
  for (const { userId } of subscribers) {
    const licenses = await db.license.findMany({
      where: { ownerId: userId, isBanned: false },
      select: { id: true, serverName: true, expiresAt: true, serverInfo: { select: { isOnline: true } } },
      orderBy: { createdAt: "asc" },
      take: 20,
    });
    if (licenses.length === 0) continue;
    const ids = licenses.map((license) => license.id);
    const [joins, players, bans] = await Promise.all([
      db.playerSession.groupBy({ by: ["licenseId"], where: { licenseId: { in: ids }, joinedAt: { gte: from, lt: to } }, _count: { _all: true } }),
      db.playerSession.groupBy({ by: ["licenseId", "playerId"], where: { licenseId: { in: ids }, joinedAt: { gte: from, lt: to } } }),
      db.ban.groupBy({ by: ["licenseId"], where: { licenseId: { in: ids }, bannedAt: { gte: from, lt: to } }, _count: { _all: true } }),
    ]);
    await queueUserMail({
      userId,
      template: "weekly_digest",
      data: {
        from: from.toISOString(),
        to: new Date(to.getTime() - 1).toISOString(),
        servers: licenses.map((license) => ({
          name: license.serverName,
          online: license.serverInfo?.isOnline ?? false,
          joins: joins.find((row) => row.licenseId === license.id)?._count._all ?? 0,
          uniquePlayers: players.filter((row) => row.licenseId === license.id).length,
          bans: bans.find((row) => row.licenseId === license.id)?._count._all ?? 0,
          expiresAt: license.expiresAt?.toISOString() ?? null,
        })),
      },
      dedupeKey: `weekly-digest:${userId}:${from.toISOString().slice(0, 10)}`,
    });
  }
}

/** Automatic mail and machine mail don't need to live forever. Mail people wrote stays until
 * someone deletes it in the panel. */
export async function applyMailRetention(now = new Date()): Promise<void> {
  await db.mailMessage.deleteMany({ where: { direction: "OUTBOUND", kind: "SYSTEM", status: "SENT", createdAt: { lt: new Date(now.getTime() - 365 * DAY) } } });
  await db.mailMessage.deleteMany({ where: { direction: "INBOUND", isSpam: true, createdAt: { lt: new Date(now.getTime() - 30 * DAY) } } });
  await db.mailMessage.deleteMany({ where: { direction: "INBOUND", kind: { in: ["REPORT", "BOUNCE"] }, createdAt: { lt: new Date(now.getTime() - 90 * DAY) } } });
}

function every(intervalMs: number, name: string, run: () => Promise<void>): NodeJS.Timeout {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await run();
    } catch (error) {
      console.error(`[mail] ${name} failed`, error);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  // Give the server a moment after boot before the first scan.
  setTimeout(() => void tick(), 30_000).unref();
  return timer;
}

export function startMailScheduler(): () => void {
  const config = mailConfig();
  const timers: NodeJS.Timeout[] = [every(6 * HOUR, "mail retention", () => applyMailRetention())];
  if (config.automatic && config.mailboxes.noreply) {
    timers.push(
      every(MINUTE, "server alert scan", async () => {
        await scanServerOffline();
        await scanProtectionNotices();
      }),
      every(10 * MINUTE, "license reminder scan", () => scanLicenseExpiry()),
      every(10 * MINUTE, "weekly digest scan", () => scanWeeklyDigest()),
    );
  }
  return () => timers.forEach((timer) => clearInterval(timer));
}
