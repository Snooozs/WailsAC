import { db } from "@wails/database";
import { lookupDiscordOAuthUser, lookupDiscordUser } from "./discord.js";

type SessionUser = Record<string, unknown>;

export type SessionAvatarDependencies = {
  findDiscordAccount: (userId: string) => Promise<{ accountId: string; accessToken: string | null } | null>;
  isAvatarUsable: (avatar: string) => Promise<boolean>;
  lookupDiscordOAuthUser: (accessToken: string) => Promise<{ avatar: string | null } | null>;
  lookupDiscordUser: (discordId: string) => Promise<{ avatar: string | null } | null>;
  saveAvatar: (userId: string, avatar: string) => Promise<void>;
};

function isCustomDiscordAvatarUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && url.hostname === "cdn.discordapp.com"
      && /^\/avatars\/\d{17,20}\/[^/]+\.(?:png|jpe?g|webp|gif)$/.test(url.pathname);
  } catch {
    return false;
  }
}

async function isAvatarUsable(avatar: string): Promise<boolean> {
  // Only probe our own known Discord-CDN shape. Never turn a stored arbitrary URL into SSRF.
  if (!isCustomDiscordAvatarUrl(avatar)) return true;
  try {
    const response = await fetch(avatar, { method: "HEAD", signal: AbortSignal.timeout(3_000) });
    return response.status !== 404;
  } catch {
    // Avatar verification is display-only; a transient CDN outage must not break authentication.
    return true;
  }
}

const defaultDependencies: SessionAvatarDependencies = {
  findDiscordAccount: (userId) => db.account.findFirst({
    where: { userId, providerId: "discord" },
    select: { accountId: true, accessToken: true },
  }),
  isAvatarUsable,
  lookupDiscordOAuthUser,
  lookupDiscordUser,
  saveAvatar: async (userId, avatar) => {
    await db.user.update({ where: { id: userId }, data: { image: avatar } });
  },
};

/**
 * Older imported accounts may have no User.image, while changed Discord pictures leave an old
 * CDN hash that now returns 404. Repair both cases lazily during the next session read. The
 * user's own OAuth token is preferred so this works independently of the optional Discord bot.
 * Avatar lookup is display-only, so Discord/CDN outages must never invalidate an auth session.
 */
export async function hydrateSessionUserAvatar(
  user: unknown,
  dependencies: SessionAvatarDependencies = defaultDependencies
): Promise<unknown> {
  if (!user || typeof user !== "object" || Array.isArray(user)) return user;

  const record = user as SessionUser;
  if (typeof record.id !== "string" || !record.id) return user;

  try {
    const currentImage = typeof record.image === "string" ? record.image.trim() : "";
    if (currentImage && await dependencies.isAvatarUsable(currentImage)) return user;

    const account = await dependencies.findDiscordAccount(record.id);
    if (!account) return user;

    let discordUser: { avatar: string | null } | null = null;
    if (account.accessToken) {
      try {
        discordUser = await dependencies.lookupDiscordOAuthUser(account.accessToken);
      } catch {
        // Fall through to the bot lookup for older/expired OAuth tokens.
      }
    }
    if (!discordUser) {
      try {
        discordUser = await dependencies.lookupDiscordUser(account.accountId);
      } catch {
        return user;
      }
    }
    if (!discordUser?.avatar) return user;

    await dependencies.saveAvatar(record.id, discordUser.avatar);
    return { ...record, image: discordUser.avatar };
  } catch {
    return user;
  }
}
