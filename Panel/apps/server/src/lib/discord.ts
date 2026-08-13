const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

export function isDiscordConfigured(): boolean {
  return Boolean(DISCORD_BOT_TOKEN);
}

export type DiscordUserPreview = { id: string; username: string; displayName: string; avatar: string | null };

/** Returns either the user's custom Discord avatar or Discord's deterministic default avatar. */
export function discordAvatarUrl(discordId: string, avatarHash: string | null | undefined): string | null {
  if (!/^\d{17,20}$/.test(discordId)) return null;
  if (avatarHash) return `https://cdn.discordapp.com/avatars/${discordId}/${avatarHash}.png`;

  const defaultIndex = Number((BigInt(discordId) >> BigInt(22)) % BigInt(6));
  return `https://cdn.discordapp.com/embed/avatars/${defaultIndex}.png`;
}

/** Resolves a Discord snowflake to a profile via the bot token — a bare REST GET, no
 *  discord.js Client/gateway connection needed for a one-off user lookup. */
export async function lookupDiscordUser(discordId: string): Promise<DiscordUserPreview | null> {
  if (!DISCORD_BOT_TOKEN) throw new Error("discord_not_configured");

  const response = await fetch(`https://discord.com/api/v10/users/${discordId}`, {
    headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`discord_api_${response.status}`);

  const data = (await response.json()) as { id: string; username: string; global_name: string | null; avatar: string | null };
  return {
    id: data.id,
    username: data.username,
    displayName: data.global_name ?? data.username,
    avatar: discordAvatarUrl(data.id, data.avatar),
  };
}
