import { Router } from "express";
import { db, type Prisma } from "@wails/database";
import {
  ADMIN_CUSTOMER_EXPIRING_DAYS,
  discordSnowflakeTime,
  type AdminCustomerDetail,
  type AdminCustomerList,
} from "@wails/types";
import { serializeLicense, serializeServerInfo } from "../serialize.js";
import { lookupDiscordProfile } from "../lib/discord.js";
import { serverCountry } from "../lib/server-country.js";
import {
  describeAuditEvent,
  findCustomerMatch,
  normalizeCustomerQuery,
  parseCustomerFilter,
  parseCustomerLimit,
} from "../lib/admin-customers.js";

export const adminCustomersRouter = Router({ caseSensitive: true });

const DAY_MS = 86_400_000;

/** License.ownerId is not a foreign key, so "customers with a server like this" is resolved in two steps. */
async function ownerIdsOf(where: Prisma.LicenseWhereInput): Promise<string[]> {
  const rows = await db.license.findMany({ where, select: { ownerId: true }, distinct: ["ownerId"] });
  return rows.map((row) => row.ownerId);
}

async function filterWhere(filter: ReturnType<typeof parseCustomerFilter>): Promise<Prisma.UserWhereInput> {
  const now = new Date();
  switch (filter) {
    case "online":
      return { id: { in: await ownerIdsOf({ serverInfo: { is: { isOnline: true } } }) } };
    case "withserver":
      return { id: { in: await ownerIdsOf({}) } };
    case "noserver":
      return { id: { notIn: await ownerIdsOf({}) } };
    case "expiring":
      return {
        id: {
          in: await ownerIdsOf({
            isBanned: false,
            expiresAt: { gt: now, lte: new Date(now.getTime() + ADMIN_CUSTOMER_EXPIRING_DAYS * DAY_MS) },
          }),
        },
      };
    case "suspended":
      return { OR: [{ isBanned: true }, { id: { in: await ownerIdsOf({ isBanned: true }) } }] };
    default:
      return {};
  }
}

async function readStats(): Promise<AdminCustomerList["stats"]> {
  const [customers, servers, serversOnline, suspendedOwners] = await Promise.all([
    db.user.count(),
    db.license.count(),
    db.serverInfo.count({ where: { isOnline: true } }),
    ownerIdsOf({ isBanned: true }),
  ]);
  const suspended = await db.user.count({ where: { OR: [{ isBanned: true }, { id: { in: suspendedOwners } }] } });
  return { customers, servers, serversOnline, suspended };
}

adminCustomersRouter.get("/admin/customers", async (req, res) => {
  const query = normalizeCustomerQuery(req.query.q);
  const filter = parseCustomerFilter(req.query.filter);
  const limit = parseCustomerLimit(req.query.limit);

  const searchOr: Prisma.UserWhereInput[] = [];
  if (query) {
    const licenseOwners = await ownerIdsOf({
      OR: [
        { serverName: { contains: query, mode: "insensitive" } },
        { licenseKey: { contains: query, mode: "insensitive" } },
        { serverIp: { contains: query } },
      ],
    });
    searchOr.push(
      { username: { contains: query, mode: "insensitive" } },
      { email: { contains: query, mode: "insensitive" } },
      { accounts: { some: { providerId: "discord", accountId: { contains: query } } } },
      { sessions: { some: { ipAddress: { contains: query } } } },
    );
    if (licenseOwners.length > 0) searchOr.push({ id: { in: licenseOwners } });
  }

  const where: Prisma.UserWhereInput = {
    AND: [searchOr.length > 0 ? { OR: searchOr } : {}, await filterWhere(filter)],
  };

  const [users, total, stats] = await Promise.all([
    db.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        username: true,
        email: true,
        image: true,
        isAdmin: true,
        isBanned: true,
        accounts: { where: { providerId: "discord" }, select: { accountId: true }, take: 1 },
      },
    }),
    db.user.count({ where }),
    readStats(),
  ]);

  const ids = users.map((user) => user.id);
  const [licenses, sessions] = await Promise.all([
    ids.length > 0
      ? db.license.findMany({
          where: { ownerId: { in: ids } },
          select: { ownerId: true, serverName: true, licenseKey: true, serverIp: true, isBanned: true },
        })
      : [],
    ids.length > 0 && query
      ? db.session.findMany({
          where: { userId: { in: ids }, ipAddress: { contains: query } },
          select: { userId: true, ipAddress: true },
          take: 500,
        })
      : [],
  ]);

  const body: AdminCustomerList = {
    customers: users.map((user) => {
      const servers = licenses.filter((license) => license.ownerId === user.id);
      const discordId = user.accounts[0]?.accountId ?? null;
      return {
        id: user.id,
        username: user.username,
        email: user.email,
        image: user.image,
        discordId,
        isAdmin: user.isAdmin,
        isBanned: user.isBanned,
        serverCount: servers.length,
        suspendedServerCount: servers.filter((server) => server.isBanned).length,
        matchedBy: findCustomerMatch(query, {
          discordId,
          username: user.username,
          email: user.email,
          servers,
          ips: sessions.flatMap((session) => (session.userId === user.id && session.ipAddress ? [session.ipAddress] : [])),
        }),
      };
    }),
    total,
    stats,
  };
  res.set("Cache-Control", "no-store");
  res.json(body);
});

adminCustomersRouter.get("/admin/customers/:userId", async (req, res) => {
  const user = await db.user.findUnique({
    where: { id: req.params.userId },
    include: { accounts: { where: { providerId: "discord" }, select: { accountId: true }, take: 1 } },
  });
  if (!user) return res.status(404).json({ error: "not_found" });

  const now = new Date();
  const [licenses, recentSessions, openSessions, redeemedKeys] = await Promise.all([
    db.license.findMany({ where: { ownerId: user.id }, include: { serverInfo: true }, orderBy: { createdAt: "asc" } }),
    db.session.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 1,
      select: { createdAt: true, ipAddress: true },
    }),
    db.session.count({ where: { userId: user.id, expiresAt: { gt: now } } }),
    db.redemptionKey.count({ where: { redeemedByUserId: user.id } }),
  ]);

  const licenseIds = licenses.map((license) => license.id);
  const [banCounts, playerCounts, events] = await Promise.all([
    licenseIds.length > 0
      ? db.ban.groupBy({ by: ["licenseId"], where: { licenseId: { in: licenseIds } }, _count: { _all: true } })
      : [],
    licenseIds.length > 0
      ? db.player.groupBy({ by: ["licenseId"], where: { licenseId: { in: licenseIds } }, _count: { _all: true } })
      : [],
    db.auditEvent.findMany({
      where: {
        source: "PANEL",
        OR: [
          ...(licenseIds.length > 0 ? [{ licenseId: { in: licenseIds } }] : []),
          { action: { contains: `/admin/users/${user.id}` } },
          { action: { contains: `/admin/customers/${user.id}` } },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ]);

  const discordId = user.accounts[0]?.accountId ?? null;
  const discordTime = discordId ? discordSnowflakeTime(discordId) : null;
  const discord = discordId
    ? {
        id: discordId,
        createdAt: discordTime === null ? null : new Date(discordTime).toISOString(),
        ...(await lookupDiscordProfile(discordId)),
      }
    : null;

  const lastSession = recentSessions[0] ?? null;
  const serverNames = new Map(licenses.map((license) => [license.id, license.serverName]));
  const countFor = (rows: { licenseId: string; _count: { _all: number } }[], licenseId: string) =>
    rows.find((row) => row.licenseId === licenseId)?._count._all ?? 0;

  const body: AdminCustomerDetail = {
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      image: user.image,
      isAdmin: user.isAdmin,
      isBanned: user.isBanned,
      twoFactorEnabled: user.twoFactorEnabled,
      createdAt: user.createdAt.toISOString(),
    },
    discord,
    sessions: {
      open: openSessions,
      lastLoginAt: lastSession?.createdAt.toISOString() ?? null,
      lastLoginIp: lastSession?.ipAddress ?? null,
      lastLoginCountry: await serverCountry(lastSession?.ipAddress),
    },
    redeemedKeys,
    servers: licenses.map((license) => ({
      ...serializeLicense(license, { includeLicenseKey: true, includeAntiCrackReason: true }),
      serverInfo: license.serverInfo ? serializeServerInfo(license.serverInfo) : null,
      playerCount: countFor(playerCounts, license.id),
      banCount: countFor(banCounts, license.id),
    })),
    activity: events.map((event) => {
      const serverName = event.licenseId ? serverNames.get(event.licenseId) : undefined;
      const failed = event.statusCode !== null && event.statusCode >= 400;
      return {
        id: event.id,
        at: event.createdAt.toISOString(),
        actor: event.actorName,
        text: `${describeAuditEvent(event)}${serverName ? ` (${serverName})` : ""}${failed ? " (failed)" : ""}`,
        status: event.statusCode,
      };
    }),
  };

  // The profile shows personal data (email, login IP), so opening it leaves a trace of who looked. A
  // refresh of a profile that is already open (after an action) is not a second look.
  if (req.query.refresh !== "1") {
    void db.auditEvent
      .create({
        data: {
          source: "PANEL",
          action: `VIEW /api/admin/customers/${user.id}`,
          actorId: req.user!.id,
          actorName: req.user!.username,
          targetType: "customer",
          targetId: user.id,
          statusCode: 200,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent")?.slice(0, 1000) ?? null,
        },
      })
      .catch((error) => console.error("[audit] failed to persist customer lookup", error));
  }

  res.set("Cache-Control", "no-store");
  res.json(body);
});
