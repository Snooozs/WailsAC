import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db, type Permission as DbPermission } from "@wails/database";
import { INGAME_REFRESH_PUSH_TYPE } from "@wails/types";
import {
  getLicenseForExplicitPlatformAdminMembership,
  getLicenseForOwnerOrPlatformAdmin,
} from "../lib/license-access.js";
import { invalidateLicensePermission } from "../lib/permission-cache.js";
import { publishDownstreamEventRequired } from "../realtime/hub.js";
import { lookupDiscordGuildUser, lookupDiscordUser, type DiscordUserPreview } from "../lib/discord.js";
import { serializeMember } from "../serialize.js";
import { noticeMemberChange } from "../lib/mail/notices.js";

export const membersRouter = Router({ caseSensitive: true });

const DISCORD_ID_REGEX = /^\d{15,21}$/;
const DISCORD_USERNAME_REGEX = /^[a-z0-9._]{2,32}$/i;
// No permission, ALL included, exempts anyone from a detection; that lives in BypassGroups.
// INGAME_PANEL opens the in-game admin menu and is never implied by ALL (see hasPermission).
const PERMISSION_VALUES = ["ALL", "MANAGE_BANS", "PLAYERS_LOOKUP", "VIEW_LOGS", "CONFIGURATION", "INGAME_PANEL"] as const;
const permissionsSchema = z.array(z.enum(PERMISSION_VALUES)).default([]);

const linkedDiscordAccountSelect = {
  accountId: true,
  user: { select: { username: true, name: true, image: true } },
} as const;

function normalizeDiscordQuery(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const query = value.trim().replace(/^@/, "");
  if (DISCORD_ID_REGEX.test(query)) return query;
  if (DISCORD_USERNAME_REGEX.test(query)) return query.toLowerCase();
  return null;
}

async function lookupLinkedDiscordUser(query: string): Promise<DiscordUserPreview | null> {
  const account = DISCORD_ID_REGEX.test(query)
    ? await db.account.findFirst({
        where: { providerId: "discord", accountId: query },
        select: linkedDiscordAccountSelect,
      })
    : await db.account.findFirst({
        where: {
          providerId: "discord",
          user: { is: { username: { equals: query, mode: "insensitive" } } },
        },
        select: linkedDiscordAccountSelect,
      });

  if (!account || !DISCORD_ID_REGEX.test(account.accountId)) return null;
  return {
    id: account.accountId,
    username: account.user.username,
    displayName: account.user.name?.trim() || account.user.username,
    avatar: account.user.image,
  };
}

async function getLicenseForMembershipManagement(
  licenseId: string,
  user: NonNullable<Request["user"]>,
) {
  const privilegedLicense = await getLicenseForOwnerOrPlatformAdmin(licenseId, user);
  if (privilegedLicense || !user.isAdmin) return privilegedLicense;
  return getLicenseForExplicitPlatformAdminMembership(licenseId, user);
}

/** The resource keeps its own copy of who may open the in-game panel; this asks it to fetch the new
 * list now instead of at its next periodic refresh. An offline server has nothing to update. */
function refreshIngameAdmins(licenseId: string): void {
  void Promise.resolve()
    .then(() => publishDownstreamEventRequired(licenseId, { type: INGAME_REFRESH_PUSH_TYPE }))
    .catch(() => undefined);
}

function discordLookupFailure(res: Response, error: unknown): void {
  const code = error instanceof Error ? error.message : "";
  if (code === "discord_not_configured") {
    res.status(503).json({ error: "discord_not_configured" });
    return;
  }
  if (code === "discord_guild_not_configured") {
    res.status(503).json({ error: "discord_guild_not_configured" });
    return;
  }
  if (code === "discord_api_401") {
    res.status(503).json({ error: "discord_auth_failed" });
    return;
  }
  if (code === "discord_api_403") {
    res.status(503).json({ error: "discord_guild_access_denied" });
    return;
  }
  if (code === "discord_api_429") {
    res.status(503).json({ error: "discord_rate_limited" });
    return;
  }
  console.error("Discord lookup failed:", error);
  res.status(502).json({ error: "discord_lookup_failed" });
}

async function handleDiscordLookup(req: Request<{ id: string }>, res: Response, rawQuery: unknown): Promise<void> {
  const license = await getLicenseForMembershipManagement(req.params.id, req.user!);
  if (!license) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const query = normalizeDiscordQuery(rawQuery);
  if (!query) {
    res.status(400).json({ error: "invalid_discord_query" });
    return;
  }

  try {
    // Linked Wails accounts are authoritative enough for dashboard membership and keep working
    // during a Discord outage or bot-token rotation. Unknown usernames still require Discord;
    // an exact numeric ID is already the authorization boundary and only needs a cosmetic lookup.
    const linkedUser = await lookupLinkedDiscordUser(query);
    let user = linkedUser;
    if (!user && DISCORD_ID_REGEX.test(query)) {
      try {
        user = await lookupDiscordUser(query);
      } catch (error) {
        console.warn("Discord ID profile lookup failed; accepting the exact ID:", error);
      }
      user ??= { id: query, username: query, displayName: `Discord user ${query}`, avatar: null };
    } else if (!user) {
      user = await lookupDiscordGuildUser(query);
    }
    if (!user) {
      res.status(404).json({ error: "discord_user_not_found" });
      return;
    }
    res.json(user);
  } catch (error) {
    discordLookupFailure(res, error);
  }
}

membersRouter.get("/licenses/:id/discord/lookup", async (req, res) => {
  await handleDiscordLookup(req, res, req.query.query);
});

// Compatibility for older web builds while a rolling panel deploy is in progress.
membersRouter.get("/licenses/:id/discord/lookup/:discordId", async (req, res) => {
  await handleDiscordLookup(req, res, req.params.discordId);
});

// Membership changes define the authorization boundary itself. They are therefore restricted to
// the license owner or platform staff with explicit server access; ordinary delegated members may
// never mint stronger permissions.
membersRouter.get("/licenses/:id/members", async (req, res) => {
  const license = await getLicenseForMembershipManagement(req.params.id, req.user!);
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
  const license = await getLicenseForMembershipManagement(req.params.id, req.user!);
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

  // The check above is not atomic: two parallel requests can both pass it. The unique index on
  // (licenseId, discordId) makes the second create fail, and that is the same answer as the check.
  let member;
  try {
    member = await db.member.create({
      data: {
        licenseId: license.id,
        userId: discordAccount?.userId ?? null,
        discordId: parsed.data.discordId,
        displayName: parsed.data.displayName,
        permissions: parsed.data.permissions as DbPermission[],
      },
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === "P2002") {
      return res.status(409).json({ error: "already_member" });
    }
    throw error;
  }
  invalidateLicensePermission(license.id, discordAccount?.userId ?? undefined);
  refreshIngameAdmins(license.id);
  noticeMemberChange({ license, member, actor: req.user!, change: "added" });
  res.status(201).json(serializeMember(member));
});

const updateMemberPermissionsSchema = z.object({ permissions: permissionsSchema });

membersRouter.patch("/members/:id", async (req, res) => {
  const member = await db.member.findUnique({ where: { id: req.params.id } });
  if (!member) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForMembershipManagement(member.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = updateMemberPermissionsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const updated = await db.member.update({
    where: { id: member.id },
    data: { permissions: parsed.data.permissions as DbPermission[] },
  });
  invalidateLicensePermission(member.licenseId, member.userId ?? undefined);
  refreshIngameAdmins(member.licenseId);
  const before = [...member.permissions].sort().join(",");
  if ([...updated.permissions].sort().join(",") !== before) {
    noticeMemberChange({ license, member: updated, actor: req.user!, change: "updated" });
  }
  res.json(serializeMember(updated));
});

membersRouter.delete("/members/:id", async (req, res) => {
  const member = await db.member.findUnique({ where: { id: req.params.id } });
  if (!member) return res.status(404).json({ error: "not_found" });
  const license = await getLicenseForMembershipManagement(member.licenseId, req.user!);
  if (!license) return res.status(404).json({ error: "not_found" });
  await db.member.delete({ where: { id: member.id } });
  invalidateLicensePermission(member.licenseId, member.userId ?? undefined);
  refreshIngameAdmins(member.licenseId);
  noticeMemberChange({ license, member, actor: req.user!, change: "removed" });
  res.status(204).end();
});
