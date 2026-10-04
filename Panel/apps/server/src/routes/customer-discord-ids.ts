import { Router } from "express";
import { db } from "@wails/database";
import { requireTrialBotSecret } from "./trial-keys.js";

// The Discord bot keeps the customer role on exactly the Discord accounts this returns: the
// account a user signed in with, for as long as that user owns a license they can still use.
// Expired, banned or deleted licenses and banned panel accounts drop out on the next sync.
export const customerDiscordIdsRouter = Router({ caseSensitive: true });

export async function customerDiscordIds(now = new Date()): Promise<string[]> {
  const licenses = await db.license.findMany({
    where: { isBanned: false, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    select: { ownerId: true },
    distinct: ["ownerId"],
  });
  if (licenses.length === 0) return [];
  const accounts = await db.account.findMany({
    where: {
      providerId: "discord",
      userId: { in: licenses.map((license) => license.ownerId) },
      user: { isBanned: false },
    },
    select: { accountId: true },
  });
  return [...new Set(accounts.map((account) => account.accountId).filter((id) => /^\d{16,22}$/.test(id)))].sort();
}

// Same shared secret as /internal/trial-keys: the bot is the only caller of both.
customerDiscordIdsRouter.get("/customer-discord-ids", requireTrialBotSecret, async (_req, res) => {
  res.json({ discordIds: await customerDiscordIds() });
});
