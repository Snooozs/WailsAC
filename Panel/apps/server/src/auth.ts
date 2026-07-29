import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { twoFactor } from "better-auth/plugins";
import { db } from "@wails/database";
import { hashPassword, verifyPassword } from "@wails/crypto";
import { getTrustedWebOrigins } from "./lib/trusted-origins.js";

const trustedOrigins = getTrustedWebOrigins();
const discordClientId = process.env.DISCORD_CLIENT_ID;
const discordClientSecret = process.env.DISCORD_CLIENT_SECRET;
const trustedProxies = (process.env.TRUSTED_PROXY_SUBNET ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

function discordUsername(profile: { id: string; username?: string | null; global_name?: string | null }): string {
  const base = (profile.username ?? profile.global_name ?? "discord-user")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 20) || "discord-user";
  return `${base}-${profile.id.slice(-6)}`.slice(0, 32);
}

export const auth = betterAuth({
  database: prismaAdapter(db, { provider: "postgresql" }),
  trustedOrigins,
  emailAndPassword: {
    enabled: true,
    password: {
      hash: hashPassword,
      verify: ({ hash, password }) => verifyPassword(password, hash),
    },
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
    session: {
      create: {
        async before(session) {
          return { data: { ...session, ipAddress: null, userAgent: null } };
        },
      },
    },
  },
  user: {
    additionalFields: {
      username: { type: "string", required: true },
      isAdmin: { type: "boolean", required: false, defaultValue: false },
      isBanned: { type: "boolean", required: false, defaultValue: false },
    },
  },
  advanced: {
    crossSubDomainCookies: { enabled: false },
    ...(trustedProxies.length > 0 ? { ipAddress: { trustedProxies } } : {}),
  },
});

export type Session = typeof auth.$Infer.Session;
