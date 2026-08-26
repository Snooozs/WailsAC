const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

export function isDiscordConfigured(): boolean {
  return Boolean(DISCORD_BOT_TOKEN);
}

export type DiscordUserPreview = { id: string; username: string; displayName: string; avatar: string | null };

type DiscordApiUser = {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

/** Returns either the user's custom Discord avatar or Discord's deterministic default avatar. */
export function discordAvatarUrl(discordId: string, avatarHash: string | null | undefined): string | null {
  if (!/^\d{17,20}$/.test(discordId)) return null;
  if (avatarHash) return `https://cdn.discordapp.com/avatars/${discordId}/${avatarHash}.png`;

  const defaultIndex = Number((BigInt(discordId) >> BigInt(22)) % BigInt(6));
  return `https://cdn.discordapp.com/embed/avatars/${defaultIndex}.png`;
}

function discordUserPreview(data: DiscordApiUser): DiscordUserPreview {
  return {
    id: data.id,
    username: data.username,
    displayName: data.global_name ?? data.username,
    avatar: discordAvatarUrl(data.id, data.avatar),
  };
}

async function fetchDiscordUser(url: string, authorization: string): Promise<DiscordUserPreview | null> {
  const response = await fetch(url, { headers: { Authorization: authorization } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`discord_api_${response.status}`);
  return discordUserPreview((await response.json()) as DiscordApiUser);
}

/** Resolves a Discord snowflake to a profile via the bot token — a bare REST GET, no
 *  discord.js Client/gateway connection needed for a one-off user lookup. */
export async function lookupDiscordUser(discordId: string): Promise<DiscordUserPreview | null> {
  if (!DISCORD_BOT_TOKEN) throw new Error("discord_not_configured");
  return fetchDiscordUser(`https://discord.com/api/v10/users/${discordId}`, `Bot ${DISCORD_BOT_TOKEN}`);
}

/** Resolve the linked user's own profile without depending on the optional global Discord bot. */
export async function lookupDiscordOAuthUser(accessToken: string): Promise<DiscordUserPreview | null> {
  if (!accessToken.trim()) return null;
  return fetchDiscordUser("https://discord.com/api/v10/users/@me", `Bearer ${accessToken}`);
}
