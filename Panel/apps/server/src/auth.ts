import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { twoFactor } from "better-auth/plugins";
import { db } from "@wails/database";
import { getTrustedWebOrigins } from "./lib/trusted-origins.js";

const trustedOrigins = getTrustedWebOrigins();
const discordClientId = process.env.DISCORD_CLIENT_ID;
const discordClientSecret = process.env.DISCORD_CLIENT_SECRET;
const trustedProxies = (process.env.TRUSTED_PROXY_SUBNET ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

export const privilegedUserAdditionalFields = {
  isAdmin: { type: "boolean", required: false, defaultValue: false, input: false },
  isBanned: { type: "boolean", required: false, defaultValue: false, input: false },
} as const;

/** Defense in depth for every Better Auth-internal user update. Administrative role/account-ban
 * changes use the explicitly admin-gated Prisma routes and never pass through this hook. */
export function stripPrivilegedAuthUserUpdate<T extends Record<string, unknown>>(data: T): Omit<T, "isAdmin" | "isBanned"> {
  const safe = { ...data };
  delete safe.isAdmin;
  delete safe.isBanned;
  return safe;
}

export function discordUsername(profile: { username?: string | null }): string {
  const username = profile.username?.trim().toLowerCase();
  if (!username) throw new Error("discord_username_missing");
  return username.slice(0, 32);
}

export const auth = betterAuth({
  database: prismaAdapter(db, { provider: "postgresql" }),
  trustedOrigins,
  emailAndPassword: {
    enabled: false,
  },
  socialProviders: discordClientId && discordClientSecret ? {
    discord: {
      clientId: discordClientId,
      clientSecret: discordClientSecret,
      mapProfileToUser: (profile) => ({
        name: profile.global_name ?? profile.username ?? "Discord User",
        username: discordUsername(profile),
        email: profile.email ?? `${profile.id}@discord.invalid`,
        emailVerified: Boolean(profile.verified),
        image: profile.avatar
          ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png`
          : undefined,
      }),
    },
  } : undefined,
  plugins: [twoFactor()],
  databaseHooks: {
    user: {
      update: {
        async before(user) {
          return { data: stripPrivilegedAuthUserUpdate(user) };
        },
      },
    },
    session: {
      create: {
        async before(session) {
          const securityState = await db.user.findUnique({
            where: { id: session.userId },
            select: { isBanned: true },
          });
          if (securityState?.isBanned) {
            throw new APIError("FORBIDDEN", {
              code: "BANNED_USER",
              message: "This account is banned.",
            });
          }
          return { data: { ...session, ipAddress: null, userAgent: null } };
        },
      },
    },
  },
  user: {
    additionalFields: {
      username: { type: "string", required: true },
      ...privilegedUserAdditionalFields,
    },
  },
  advanced: {
    crossSubDomainCookies: { enabled: false },
    ...(trustedProxies.length > 0 ? { ipAddress: { trustedProxies } } : {}),
  },
});

export type Session = typeof auth.$Infer.Session;
