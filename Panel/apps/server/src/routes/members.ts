import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { getOwnedLicense } from "../lib/license-access.js";
import { isDiscordConfigured, lookupDiscordUser } from "../lib/discord.js";
import { serializeMember } from "../serialize.js";

export const membersRouter = Router();

const DISCORD_ID_REGEX = /^\d{15,21}$/;

membersRouter.get("/discord/lookup/:discordId", async (req, res) => {
  if (!DISCORD_ID_REGEX.test(req.params.discordId)) return res.status(400).json({ error: "invalid_discord_id" });
  if (!isDiscordConfigured()) return res.status(503).json({ error: "discord_not_configured" });

  try {
    const user = await lookupDiscordUser(req.params.discordId);
    if (!user) return res.status(404).json({ error: "discord_user_not_found" });
    res.json(user);
  } catch (error) {
    console.error("Discord lookup failed:", error);
    res.status(502).json({ error: "discord_lookup_failed" });
  }
});

membersRouter.get("/licenses/:id/members", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const members = await db.member.findMany({ where: { licenseId: license.id }, orderBy: { addedAt: "asc" } });
  res.json(members.map(serializeMember));
});

const addMemberSchema = z.object({
  discordId: z.string().regex(DISCORD_ID_REGEX),
  displayName: z.string().min(1).max(100),
});

membersRouter.post("/licenses/:id/members", async (req, res) => {
  const license = await getOwnedLicense(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = addMemberSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const existing = await db.member.findFirst({
    where: { licenseId: license.id, discordId: parsed.data.discordId },
  });
  if (existing) return res.status(409).json({ error: "already_member" });

  const discordAccount = await db.account.findFirst({
    where: { providerId: "discord", accountId: parsed.data.discordId },
    select: { userId: true },
  });

  const member = await db.member.create({
    data: {
      licenseId: license.id,
      userId: discordAccount?.userId ?? null,
      discordId: parsed.data.discordId,
      displayName: parsed.data.displayName,
      permissions: [],
    },
  });
  res.status(201).json(serializeMember(member));
});

membersRouter.delete("/members/:id", async (req, res) => {
  const member = await db.member.findUnique({ where: { id: req.params.id }, include: { license: true } });
  if (!member) return res.status(404).json({ error: "not_found" });
  const license = await getOwnedLicense(member.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  await db.member.delete({ where: { id: member.id } });
  res.status(204).end();
});
