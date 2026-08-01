import { Router } from "express";
import { z } from "zod";
import { db, type Permission as DbPermission } from "@wails/database";
import { getLicenseForOwnerOrPlatformAdmin } from "../lib/license-access.js";
import { isDiscordConfigured, lookupDiscordUser } from "../lib/discord.js";
import { serializeMember } from "../serialize.js";

export const membersRouter = Router();

const DISCORD_ID_REGEX = /^\d{15,21}$/;
// Member permissions are deliberately non-root. Role administration and arbitrary FXServer
// command execution are owner/platform-admin operations, so a compromised delegated member cannot
// turn one dashboard permission into full server control.
const PERMISSION_VALUES = ["ALL", "MANAGE_BANS", "PLAYERS_LOOKUP", "VIEW_LOGS", "CONFIGURATION"] as const;
const permissionsSchema = z.array(z.enum(PERMISSION_VALUES)).default([]);

membersRouter.get("/licenses/:id/discord/lookup/:discordId", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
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

// Membership changes define the authorization boundary itself. They are therefore restricted to
// the license owner or platform staff; delegated members may never mint stronger permissions.
membersRouter.get("/licenses/:id/members", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  const members = await db.member.findMany({ where: { licenseId: license.id }, orderBy: { addedAt: "asc" } });
  res.json(members.map(serializeMember));
});

const addMemberSchema = z.object({
  discordId: z.string().regex(DISCORD_ID_REGEX),
  displayName: z.string().min(1).max(100),
  permissions: permissionsSchema,
});

membersRouter.post("/licenses/:id/members", async (req, res) => {
  const license = await getLicenseForOwnerOrPlatformAdmin(req.params.id, req.user!);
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

  // The owner isn't a Member row, so this can only trip if the owner's own Discord account is
  // added as a "member" of their own license - harmless functionally, but confusing (a
  // permissions-limited "member" entry shadowing someone who already has full owner access).
  if (discordAccount?.userId === license.ownerId) {
    return res.status(400).json({ error: "cannot_add_owner" });
  }

  const member = await db.member.create({
    data: {
      licenseId: license.id,
      userId: discordAccount?.userId ?? null,
      discordId: parsed.data.discordId,
      displayName: parsed.data.displayName,
      permissions: parsed.data.permissions as DbPermission[],
    },
  });
  res.status(201).json(serializeMember(member));
});

const updateMemberPermissionsSchema = z.object({ permissions: permissionsSchema });

membersRouter.patch("/members/:id", async (req, res) => {
  const member = await db.member.findUnique({ where: { id: req.params.id } });
  if (!member) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForOwnerOrPlatformAdmin(member.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = updateMemberPermissionsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const updated = await db.member.update({
    where: { id: member.id },
    data: { permissions: parsed.data.permissions as DbPermission[] },
  });
  res.json(serializeMember(updated));
});

membersRouter.delete("/members/:id", async (req, res) => {
  const member = await db.member.findUnique({ where: { id: req.params.id } });
  if (!member) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForOwnerOrPlatformAdmin(member.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  await db.member.delete({ where: { id: member.id } });
  res.status(204).end();
});
