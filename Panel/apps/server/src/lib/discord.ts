const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

export function isDiscordConfigured(): boolean {
  return Boolean(DISCORD_BOT_TOKEN);
}

export type DiscordUserPreview = { id: string; username: string; displayName: string; avatar: string | null };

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
    avatar: data.avatar ? `https://cdn.discordapp.com/avatars/${data.id}/${data.avatar}.png` : null,
  };
}
