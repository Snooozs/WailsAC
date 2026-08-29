const DISCORD_ID_REGEX = /^\d{17,20}$/;
const DISCORD_USERNAME_REGEX = /^[a-z0-9._]{2,32}$/i;

function discordBotToken(): string {
  return process.env.DISCORD_BOT_TOKEN?.trim() ?? "";
}

function discordGuildId(): string {
  const guildId = process.env.DISCORD_GUILD_ID?.trim() ?? "";
  return DISCORD_ID_REGEX.test(guildId) ? guildId : "";
}

export function isDiscordConfigured(): boolean {
  return Boolean(discordBotToken());
}

export function isDiscordGuildSearchConfigured(): boolean {
  return Boolean(discordBotToken() && discordGuildId());
}

export type DiscordUserPreview = { id: string; username: string; displayName: string; avatar: string | null };

type DiscordApiUser = {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

type DiscordApiGuildMember = {
  nick?: string | null;
  user: DiscordApiUser;
};

/** Returns either the user's custom Discord avatar or Discord's deterministic default avatar. */
export function discordAvatarUrl(discordId: string, avatarHash: string | null | undefined): string | null {
  if (!DISCORD_ID_REGEX.test(discordId)) return null;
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

async function fetchDiscordJson<T>(url: string, authorization: string): Promise<T | null> {
  const response = await fetch(url, { headers: { Authorization: authorization } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`discord_api_${response.status}`);
  return (await response.json()) as T;
}

async function fetchDiscordUser(url: string, authorization: string): Promise<DiscordUserPreview | null> {
  const user = await fetchDiscordJson<DiscordApiUser>(url, authorization);
  return user ? discordUserPreview(user) : null;
}

/** Resolves a Discord snowflake to a profile via the bot token — a bare REST GET, no
 *  discord.js Client/gateway connection needed for a one-off user lookup. */
export async function lookupDiscordUser(discordId: string): Promise<DiscordUserPreview | null> {
  const token = discordBotToken();
  if (!token) throw new Error("discord_not_configured");
  return fetchDiscordUser(`https://discord.com/api/v10/users/${discordId}`, `Bot ${token}`);
}

/** Resolves an exact Discord username inside the configured Wails guild. Discord's REST search
 * matches username and nickname prefixes, so the result is filtered back to an exact username
 * before it is allowed to define a dashboard authorization boundary. */
export async function lookupDiscordGuildUser(username: string): Promise<DiscordUserPreview | null> {
  const token = discordBotToken();
  if (!token) throw new Error("discord_not_configured");

  const guildId = discordGuildId();
  if (!guildId) throw new Error("discord_guild_not_configured");

  const normalized = username.trim().replace(/^@/, "").toLowerCase();
  if (!DISCORD_USERNAME_REGEX.test(normalized)) return null;

  const url = new URL(`https://discord.com/api/v10/guilds/${guildId}/members/search`);
  url.searchParams.set("query", normalized);
  url.searchParams.set("limit", "25");

  const members = await fetchDiscordJson<DiscordApiGuildMember[]>(url.toString(), `Bot ${token}`);
  const exact = members?.find((member) => member.user.username.toLowerCase() === normalized);
  if (!exact) return null;

  const preview = discordUserPreview(exact.user);
  return { ...preview, displayName: exact.nick?.trim() || preview.displayName };
}

/** Resolve the linked user's own profile without depending on the optional global Discord bot. */
export async function lookupDiscordOAuthUser(accessToken: string): Promise<DiscordUserPreview | null> {
  if (!accessToken.trim()) return null;
  return fetchDiscordUser("https://discord.com/api/v10/users/@me", `Bearer ${accessToken}`);
}
