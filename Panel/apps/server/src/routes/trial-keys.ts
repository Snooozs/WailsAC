import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { generateRedemptionCode } from "@wails/crypto";

// Free trial campaign: the Discord bot mints a short-lived TRIAL redemption code per button click.
// Every trial license ends at the same fixed moment, whenever it was redeemed. Nothing here
// touches a running server: an expired trial license simply stops authenticating, like any other.
export const TRIAL_REDEEM_WINDOW_MS = 60 * 60 * 1000;
export const TRIAL_LICENSES_PER_DISCORD_USER = 3;
const DEFAULT_CAMPAIGN_ENDS_AT = "2026-12-31T23:59:59+01:00";

export const trialKeysRouter = Router({ caseSensitive: true });

const trialKeySchema = z.object({ discordId: z.string().regex(/^\d{16,22}$/) });

function campaignEndsAt(): Date | null {
  const parsed = new Date(process.env.TRIAL_CAMPAIGN_ENDS_AT?.trim() || DEFAULT_CAMPAIGN_ENDS_AT);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

// The bot is the only caller. A dedicated shared secret instead of a /v1 API key, because any
// customer can mint a /v1 key and must not be able to mint trial licenses with it.
export function requireTrialBotSecret(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.TRIAL_KEY_BOT_SECRET?.trim();
  if (!expected || expected.length < 32) {
    return res.status(503).json({ error: "trial_keys_not_configured" });
  }
  const provided = req.get("x-trial-key-secret") ?? "";
  if (!timingSafeEqual(digest(provided), digest(expected))) {
    return res.status(401).json({ error: "invalid_credentials" });
  }
  next();
}

function serializeTrialKey(
  key: { code: string; redeemBy: Date | null; licenseExpiresAt: Date | null },
  redeemedCount: number,
) {
  return {
    code: key.code,
    redeemBy: key.redeemBy?.toISOString() ?? null,
    licenseExpiresAt: key.licenseExpiresAt?.toISOString() ?? null,
    remaining: Math.max(0, TRIAL_LICENSES_PER_DISCORD_USER - redeemedCount),
  };
}

trialKeysRouter.post("/trial-keys", requireTrialBotSecret, async (req, res) => {
  const parsed = trialKeySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { discordId } = parsed.data;

  const endsAt = campaignEndsAt();
  if (!endsAt) return res.status(503).json({ error: "trial_keys_not_configured" });
  const now = new Date();
  if (now >= endsAt) return res.status(410).json({ error: "campaign_ended" });

  const result = await db.$transaction(async (tx) => {
    // Serializes clicks of the same Discord user, so two parallel clicks can neither both pass the
    // limit nor both create a pending key.
    // Wrapped in a subquery: pg_advisory_xact_lock returns void, which Prisma cannot deserialize.
    await tx.$queryRaw`SELECT 1 AS "locked" FROM (SELECT pg_advisory_xact_lock(hashtext(${`trial:${discordId}`}))) AS "trialLock"`;

    const redeemedCount = await tx.redemptionKey.count({
      where: { discordId, redeemedAt: { not: null } },
    });
    if (redeemedCount >= TRIAL_LICENSES_PER_DISCORD_USER) {
      return { status: 429 as const, body: { error: "trial_limit_reached", limit: TRIAL_LICENSES_PER_DISCORD_USER } };
    }

    // A second click while a code is still redeemable returns that code, so a user never holds
    // more than one open code at a time.
    const pending = await tx.redemptionKey.findFirst({
      where: { discordId, redeemedAt: null, redeemBy: { gt: now } },
      orderBy: { createdAt: "desc" },
    });
    if (pending) return { status: 200 as const, body: serializeTrialKey(pending, redeemedCount) };

    const redeemBy = new Date(Math.min(now.getTime() + TRIAL_REDEEM_WINDOW_MS, endsAt.getTime()));
    const created = await tx.redemptionKey.create({
      data: {
        code: generateRedemptionCode(),
        licenseType: "TRIAL",
        discordId,
        redeemBy,
        licenseExpiresAt: endsAt,
      },
    });
    return { status: 201 as const, body: serializeTrialKey(created, redeemedCount) };
  });

  res.status(result.status).json(result.body);
});
