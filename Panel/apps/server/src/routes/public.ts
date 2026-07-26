import { Router } from "express";
import { db } from "@wails/database";
import { serializeBan } from "../serialize.js";
import { createRateLimiter } from "../lib/rate-limit.js";

export const publicRouter = Router();

// Unauthenticated by design (the "Hall of Shame" transparency page, apps/web/app/cheaters) - keyed
// by IP since there's no session/API key here at all.
const checkPublicBansRate = createRateLimiter();

// Only the identifier type the public page actually displays (a masked Steam ID, see
// apps/web/app/cheaters/page.tsx) is ever fetched - IP/HWID/license/Discord/etc never leave the
// DB for this route. The Steam ID itself is masked server-side too (not just in the UI), so
// reading this endpoint's raw JSON directly can't recover it either.
publicRouter.get("/public/bans", async (req, res) => {
  const rate = checkPublicBansRate(req.ip ?? "unknown", 30, 60_000);
  if (!rate.allowed) return res.status(429).json({ error: "rate_limited" });

  const bans = await db.ban.findMany({
    where: { revokedAt: null },
    include: { player: { include: { identifiers: { where: { type: "STEAM" } } } } },
    orderBy: { bannedAt: "desc" },
    take: 60,
  });
  res.json(
    bans.map((ban) => {
      // Fully unauthenticated route - always redact, same as the v1 API's /bans endpoints.
      const serialized = serializeBan(ban, false);
      return {
        ...serialized,
        identifiers: serialized.identifiers.map((identifier) => ({ type: identifier.type, value: maskIdentifier(identifier.value) })),
      };
    })
  );
});

function maskIdentifier(value: string): string {
  const [prefix, rest] = value.split(":");
  if (!rest) return value;
  return `${prefix}:${rest.slice(0, 6)}…${rest.slice(-4)}`;
}
