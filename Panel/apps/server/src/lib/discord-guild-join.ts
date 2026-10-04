import { db } from "@wails/database";

// Every panel login adds the user's Discord account to the Wails guild (Discord's guilds.join
// OAuth scope). The bot that does it must belong to the same Discord application as the panel's
// OAuth login, which is the Wails bot. A member who is already in the guild is left alone;
// Discord answers 204 and ignores the body. Customers join with the customer role, which the
// Discord bot otherwise keeps in sync on its own (see discord-bot/src/customer-role-service.js).

const DEFAULT_CUSTOMER_ROLE_ID = "1507720359284051978";
const DISCORD_ID = /^\d{16,22}$/;

type DiscordAccount = {
  id: string;
  userId: string;
  accountId: string;
  accessToken: string | null;
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  scope: string | null;
};

export type GuildJoinResult =
  | "joined"
  | "already_member"
  | "not_configured"
  | "no_discord_account"
  | "scope_missing"
  | "token_unavailable"
  | "failed";

function config() {
  const token = process.env.DISCORD_BOT_TOKEN?.trim() ?? "";
  const guildId = process.env.DISCORD_GUILD_ID?.trim() ?? "";
  const roleId = process.env.DISCORD_CUSTOMER_ROLE_ID?.trim() || DEFAULT_CUSTOMER_ROLE_ID;
  if (!token || !DISCORD_ID.test(guildId)) return null;
  return { token, guildId, roleId: DISCORD_ID.test(roleId) ? roleId : null };
}

function hasJoinScope(scope: string | null): boolean {
  return (scope ?? "").split(/[\s,]+/).includes("guilds.join");
}

async function userOwnsUsableLicense(userId: string, now: Date): Promise<boolean> {
  const license = await db.license.findFirst({
    where: { ownerId: userId, isBanned: false, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    select: { id: true },
  });
  return Boolean(license);
}

// Access tokens live seven days. The refresh keeps the granted scopes and is stored right away,
// because Discord invalidates the old refresh token with it.
async function usableAccessToken(account: DiscordAccount, now: Date, fetchImpl: typeof fetch): Promise<string | null> {
  if (account.accessToken && account.accessTokenExpiresAt && account.accessTokenExpiresAt.getTime() > now.getTime() + 60_000) {
    return account.accessToken;
  }
  const clientId = process.env.DISCORD_CLIENT_ID?.trim();
  const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
  if (!account.refreshToken || !clientId || !clientSecret) return null;
  const response = await fetchImpl("https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: account.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as
    | { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string }
    | null;
  if (!body?.access_token) return null;
  await db.account.update({
    where: { id: account.id },
    data: {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? account.refreshToken,
      accessTokenExpiresAt: new Date(now.getTime() + (body.expires_in ?? 604_800) * 1000),
      ...(body.scope ? { scope: body.scope.split(" ").join(",") } : {}),
    },
  });
  return body.access_token;
}

export async function joinDiscordGuild(
  userId: string,
  { now = new Date(), fetchImpl = fetch }: { now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<GuildJoinResult> {
  const settings = config();
  if (!settings) return "not_configured";
  const account = await db.account.findFirst({
    where: { userId, providerId: "discord" },
    select: {
      id: true, userId: true, accountId: true, accessToken: true, refreshToken: true,
      accessTokenExpiresAt: true, scope: true,
    },
  });
  if (!account || !DISCORD_ID.test(account.accountId)) return "no_discord_account";
  if (!hasJoinScope(account.scope)) return "scope_missing";
  const accessToken = await usableAccessToken(account, now, fetchImpl);
  if (!accessToken) return "token_unavailable";

  const roles = settings.roleId && (await userOwnsUsableLicense(userId, now)) ? [settings.roleId] : undefined;
  const response = await fetchImpl(
    `https://discord.com/api/v10/guilds/${settings.guildId}/members/${account.accountId}`,
    {
      method: "PUT",
      headers: { authorization: `Bot ${settings.token}`, "content-type": "application/json" },
      body: JSON.stringify(roles ? { access_token: accessToken, roles } : { access_token: accessToken }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status === 201) return "joined";
  if (response.status === 204) return "already_member";
  console.error(`[discord] guild join failed for user ${userId} (HTTP ${response.status})`);
  return "failed";
}

/** Login hook: never delays or fails a login. */
export function joinDiscordGuildInBackground(userId: string): void {
  void joinDiscordGuild(userId).catch((error) => {
    console.error("[discord] guild join failed", error instanceof Error ? error.message : error);
  });
}

/** One pass over every Discord account that granted guilds.join. */
export async function joinAllDiscordAccounts(): Promise<Record<GuildJoinResult, number>> {
  const counts = {
    joined: 0, already_member: 0, not_configured: 0, no_discord_account: 0,
    scope_missing: 0, token_unavailable: 0, failed: 0,
  } satisfies Record<GuildJoinResult, number>;
  const accounts = await db.account.findMany({
    where: { providerId: "discord", user: { isBanned: false } },
    select: { userId: true },
  });
  for (const { userId } of accounts) {
    const result = await joinDiscordGuild(userId).catch(() => "failed" as const);
    counts[result] += 1;
    // Discord's per-route limit for adding members is generous, but there is no reason to burst.
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return counts;
}
