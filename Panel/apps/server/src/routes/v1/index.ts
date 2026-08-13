import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import type { GlobalStats } from "@wails/types";
import { serializeBan } from "../../serialize.js";

export const v1Router = Router({ caseSensitive: true });

// req.apiKey is attached by apiAuthMiddleware (mounted ahead of this router in index.ts) — every
// route below can assume it's present.

v1Router.post("/auth/verify", (req, res) => {
  const apiKey = req.apiKey!;
  res.json({
    valid: true,
    name: apiKey.name,
    licenseId: apiKey.licenseId,
    status: apiKey.status,
    hasPaidPlan: apiKey.paidHourlyLimit !== null && !!apiKey.paidPlanExpiresAt && apiKey.paidPlanExpiresAt > new Date(),
  });
});

v1Router.get("/keys/usage", (req, res) => {
  // The rate-limit headers set by apiAuthMiddleware already reflect this exact request's
  // window/remaining/reset - re-reading them here keeps this endpoint's numbers byte-identical
  // to what every other /v1 response already reports, instead of recomputing separately.
  res.json({
    usage: {
      limit: Number(res.get("X-RateLimit-Limit")),
      remaining: Number(res.get("X-RateLimit-Remaining")),
    },
    period: { resetAt: new Date(Number(res.get("X-RateLimit-Reset")) * 1000).toISOString() },
    lifetime: { lastUsedAt: req.apiKey!.lastUsedAt?.toISOString() ?? null },
  });
});

v1Router.get("/stats", async (_req, res) => {
  // Deliberately unscoped (unlike GET /api/stats/global, which scopes to the caller's own
  // licenses) - this is Wails' own platform-wide numbers, same spirit as the public Transparency
  // page (routes/public.ts), not a per-customer figure.
  const [onlineServers, playerAgg, totalServers, bansToday] = await Promise.all([
    db.serverInfo.count({ where: { isOnline: true } }),
    db.serverInfo.aggregate({ _sum: { playerCount: true }, where: { isOnline: true } }),
    db.license.count({ where: { isBanned: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }),
    db.ban.count({ where: { bannedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
  ]);

  const stats: GlobalStats = {
    onlineServers,
    onlinePlayers: playerAgg._sum.playerCount ?? 0,
    totalServers,
    totalBansToday: bansToday,
  };
  res.json(stats);
});

v1Router.get("/bans/recent", async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 20, 100);
  const now = new Date();
  const bans = await db.ban.findMany({
    where: {
      licenseId: req.apiKey!.licenseId,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    include: { player: true, identifiers: true },
    orderBy: { bannedAt: "desc" },
    take: limit,
  });
  // v1 API keys aren't tied to a Member/role - there's no admin-tier concept to check here, so
  // this always redacts, same as GET /player/:identifier below.
  res.json(bans.map((ban) => serializeBan(ban, false)));
});

const banSearchSchema = z.object({ q: z.string().min(1).max(100) });

v1Router.get("/bans/search", async (req, res) => {
  const parsed = banSearchSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_query", code: "INVALID_QUERY" });
  const now = new Date();

  const bans = await db.ban.findMany({
    where: {
      licenseId: req.apiKey!.licenseId,
      revokedAt: null,
      AND: [
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        { OR: [
          { reason: { contains: parsed.data.q, mode: "insensitive" } },
          { player: { playerName: { contains: parsed.data.q, mode: "insensitive" } } },
        ] },
      ],
    },
    include: { player: true, identifiers: true },
    orderBy: { bannedAt: "desc" },
    take: 50,
  });
  // See /bans/recent above - v1 always redacts, no admin-tier concept for API keys.
  res.json(bans.map((ban) => serializeBan(ban, false)));
});

v1Router.get("/player/search", async (req, res) => {
  const parsed = banSearchSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "invalid_query", code: "INVALID_QUERY" });

  const now = new Date();
  const players = await db.player.findMany({
    where: { licenseId: req.apiKey!.licenseId, playerName: { contains: parsed.data.q, mode: "insensitive" } },
    include: {
      identifiers: true,
      bans: {
        where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { id: true },
        take: 1,
      },
    },
    take: 50,
  });
  res.json(
    players.map((player) => ({
      id: player.id,
      playerName: player.playerName,
      isBanned: player.bans.length > 0,
      identifiers: player.identifiers.map((identifier) => ({ type: identifier.type, value: identifier.value })),
    }))
  );
});

// Cross-license lookup by any identifier value (Steam/Discord/license/etc) - PlayerIdentifier's
// @@index([type, value]) (schema.prisma) makes this a straightforward indexed lookup rather than
// a scan, even unscoped by license. Deliberately kept cross-license (a "has this identifier ever
// been flagged on ANY Wails-protected server" signal is the point), but the response is minimal
// by design: never another license's player identifiers (Steam/Discord/IP/HWID - PII of a player
// who may belong to a different, unrelated customer) or free-text ban reason (may contain another
// operator's private staff notes) - both were an unscoped cross-tenant PII leak before this fix.
v1Router.get("/player/:identifier", async (req, res) => {
  const matches = await db.playerIdentifier.findMany({
    where: { value: req.params.identifier },
    include: { player: { include: { bans: { orderBy: { bannedAt: "desc" } } } } },
  });
  if (matches.length === 0) return res.status(404).json({ error: "not_found", code: "NOT_FOUND" });

  const bans = matches.flatMap(({ player }) =>
    player.bans.map((ban) => ({ detectionType: ban.detectionType, bannedAt: ban.bannedAt.toISOString() }))
  );

  res.json({ identifier: req.params.identifier, everBanned: bans.length > 0, bans });
});
