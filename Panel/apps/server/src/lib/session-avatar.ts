import { db } from "@wails/database";
import { lookupDiscordUser } from "./discord.js";

type SessionUser = Record<string, unknown>;

export type SessionAvatarDependencies = {
  findDiscordAccount: (userId: string) => Promise<{ accountId: string } | null>;
  lookupDiscordUser: (discordId: string) => Promise<{ avatar: string | null } | null>;
  saveAvatar: (userId: string, avatar: string) => Promise<void>;
};

const defaultDependencies: SessionAvatarDependencies = {
  findDiscordAccount: (userId) => db.account.findFirst({
    where: { userId, providerId: "discord" },
    select: { accountId: true },
  }),
  lookupDiscordUser,
  saveAvatar: async (userId, avatar) => {
    await db.user.update({ where: { id: userId }, data: { image: avatar } });
  },
};

/**
 * Older imported accounts may have a Discord account relation but no User.image. Repair that
 * lazily during their next session read so the sidebar and newly-created chat messages receive
 * the real avatar immediately, without making a Discord request for already-complete profiles.
 * Avatar lookup is display-only, so a Discord outage must never invalidate an auth session.
 */
export async function hydrateSessionUserAvatar(
  user: unknown,
  dependencies: SessionAvatarDependencies = defaultDependencies
): Promise<unknown> {
  if (!user || typeof user !== "object" || Array.isArray(user)) return user;

  const record = user as SessionUser;
  if (typeof record.image === "string" && record.image.trim()) return user;
  if (typeof record.id !== "string" || !record.id) return user;

  try {
    const account = await dependencies.findDiscordAccount(record.id);
    if (!account) return user;

    const discordUser = await dependencies.lookupDiscordUser(account.accountId);
    if (!discordUser?.avatar) return user;

    await dependencies.saveAvatar(record.id, discordUser.avatar);
    return { ...record, image: discordUser.avatar };
  } catch {
    return user;
  }
}
