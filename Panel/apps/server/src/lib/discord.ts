import {
  discordBadgesFromFlags,
  discordColorHex,
  type AdminCustomerDiscord,
  type AdminCustomerDiscordRole,
} from "@wails/types";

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

type DiscordApiProfileUser = DiscordApiUser & {
  banner?: string | null;
  accent_color?: number | null;
  public_flags?: number;
};

type DiscordApiProfileMember = {
  nick?: string | null;
  roles?: string[];
  joined_at?: string | null;
  premium_since?: string | null;
};

type DiscordApiRole = { id: string; name: string; color: number; position: number };

export type DiscordProfile = Omit<AdminCustomerDiscord, "id" | "createdAt">;

const DISCORD_IMAGE_HASH_REGEX = /^(?:a_)?[a-f0-9]{32}$/;
const GUILD_ROLES_TTL_MS = 5 * 60_000;
let guildRolesCache: { guildId: string; at: number; roles: DiscordApiRole[] } | null = null;

async function fetchGuildRoles(guildId: string, authorization: string): Promise<DiscordApiRole[]> {
  if (guildRolesCache && guildRolesCache.guildId === guildId && Date.now() - guildRolesCache.at < GUILD_ROLES_TTL_MS) {
    return guildRolesCache.roles;
  }
  const roles = (await fetchDiscordJson<DiscordApiRole[]>(`https://discord.com/api/v10/guilds/${guildId}/roles`, authorization)) ?? [];
  guildRolesCache = { guildId, at: Date.now(), roles };
  return roles;
}

function emptyDiscordProfile(status: DiscordProfile["status"]): DiscordProfile {
  return {
    status,
    displayName: null,
    username: null,
    avatarUrl: null,
    bannerUrl: null,
    accentColor: null,
    badges: [],
    joinedGuildAt: null,
    boostingSince: null,
    roles: [],
  };
}

function validIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** What the bot can see about a customer's Discord account: the public profile, plus the membership and
 * roles on our own Discord. Bio, mutual servers and connections are not available to bots. Never throws:
 * an unreachable Discord API or a missing configuration is reported through `status`. */
export async function lookupDiscordProfile(discordId: string): Promise<DiscordProfile> {
  const token = discordBotToken();
  if (!token) return emptyDiscordProfile("not_configured");
  if (!DISCORD_ID_REGEX.test(discordId)) return emptyDiscordProfile("unavailable");
  const authorization = `Bot ${token}`;

  try {
    const user = await fetchDiscordJson<DiscordApiProfileUser>(`https://discord.com/api/v10/users/${discordId}`, authorization);
    if (!user) return emptyDiscordProfile("unavailable");

    const guildId = discordGuildId();
    let status: DiscordProfile["status"] = "guild_not_configured";
    let member: DiscordApiProfileMember | null = null;
    let roles: AdminCustomerDiscordRole[] = [];

    if (guildId) {
      member = await fetchDiscordJson<DiscordApiProfileMember>(
        `https://discord.com/api/v10/guilds/${guildId}/members/${discordId}`,
        authorization,
      );
      if (!member) {
        status = "not_in_guild";
      } else {
        status = "ok";
        const memberRoleIds = new Set(member.roles ?? []);
        roles = (await fetchGuildRoles(guildId, authorization))
          .filter((role) => role.id !== guildId && memberRoleIds.has(role.id))
          .sort((a, b) => b.position - a.position)
          .map((role) => ({ id: role.id, name: role.name, color: discordColorHex(role.color) }));
      }
    }

    return {
      status,
      displayName: member?.nick?.trim() || user.global_name || user.username,
      username: user.username,
      avatarUrl: discordAvatarUrl(discordId, user.avatar),
      // The banner ends up in a CSS url(), so only a well-formed image hash is built into it.
      bannerUrl:
        user.banner && DISCORD_IMAGE_HASH_REGEX.test(user.banner)
          ? `https://cdn.discordapp.com/banners/${discordId}/${user.banner}.png?size=600`
          : null,
      accentColor: discordColorHex(user.accent_color),
      badges: discordBadgesFromFlags(user.public_flags),
      joinedGuildAt: validIsoDate(member?.joined_at),
      boostingSince: validIsoDate(member?.premium_since),
      roles,
    };
  } catch (error) {
    console.error("[discord] profile lookup failed", error instanceof Error ? error.message : error);
    return emptyDiscordProfile("unavailable");
  }
}

/** Resolve the linked user's own profile without depending on the optional global Discord bot. */
export async function lookupDiscordOAuthUser(accessToken: string): Promise<DiscordUserPreview | null> {
  if (!accessToken.trim()) return null;
  return fetchDiscordUser("https://discord.com/api/v10/users/@me", `Bearer ${accessToken}`);
}
