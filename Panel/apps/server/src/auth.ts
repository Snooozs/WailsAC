import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { twoFactor } from "better-auth/plugins";
import { db } from "@wails/database";
import { hashPassword, verifyPassword } from "@wails/crypto";
import { getTrustedWebOrigins } from "./lib/trusted-origins.js";
import { parseTrustedProxySubnets } from "./middleware/trusted-proxy.js";
import { discordAvatarUrl } from "./lib/discord.js";
import { joinDiscordGuildInBackground } from "./lib/discord-guild-join.js";
import { hydrateSessionUserAvatar } from "./lib/session-avatar.js";
import { emitTwoFactorChange } from "./lib/auth-events.js";

const trustedOrigins = getTrustedWebOrigins();

/**
 * The session cookie is set by this API's own origin (api.<domain>), so by default a browser
 * never attaches it to a request against the separate web app's origin (<domain>) — the web
 * app's Next.js proxy (middleware) can't see it and can only gate protected routes client-side
 * after the page has already rendered. Sharing the cookie across subdomains via `Domain=.<domain>`
 * lets the web app's proxy do a cheap, real auth check instead. The first trusted web origin is
 * the apex production domain (WEB_ORIGIN="https://<domain>,..."); local/IP hosts have no
 * subdomain hierarchy worth sharing, so cross-subdomain cookies stay off there, same as before.
 */
export function deriveCrossSubDomainCookieDomain(origins: string[]): string | null {
  const [primary] = origins;
  if (!primary) return null;
  let hostname: string;
  try {
    hostname = new URL(primary).hostname;
  } catch {
    return null;
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost") || /^[0-9.]+$/.test(hostname)) return null;
  return `.${hostname}`;
}

const crossSubDomainCookieDomain = deriveCrossSubDomainCookieDomain(trustedOrigins);
const discordClientId = process.env.DISCORD_CLIENT_ID;
const discordClientSecret = process.env.DISCORD_CLIENT_SECRET;
const trustedProxies = parseTrustedProxySubnets(process.env.TRUSTED_PROXY_SUBNET);

type BrowserSession = Record<string, unknown>;

/** A Better Auth session token is a bearer credential and must stay confined to its HttpOnly
 * cookie. Browser responses only need non-sensitive metadata. */
export function redactBrowserSession(session: BrowserSession): BrowserSession {
  const safe: BrowserSession = {};
  for (const key of ["id", "expiresAt", "createdAt", "updatedAt"]) {
    if (session[key] !== undefined) safe[key] = session[key];
  }
  return safe;
}

async function returnedJson(value: unknown): Promise<unknown> {
  if (value instanceof Response) {
    if (value.status !== 200) return null;
    return value.clone().json().catch(() => null);
  }
  return value;
}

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

/** The username is the Discord handle and the dashboard's member search matches on it, so only the
 * Discord sign-in may write it. It cannot be `input: false` on the field: Better Auth then drops
 * `username` from the provider profile too (parseAdditionalUserInputFromProviderProfile), a new
 * Discord user fails with "username is required" and existing users stop being refreshed.
 * The self-service route is closed instead. */
export function isSelfServiceUsernameWrite(path: string | undefined, body: unknown): boolean {
  return path === "/update-user"
    && typeof body === "object"
    && body !== null
    && Object.prototype.hasOwnProperty.call(body, "username");
}

export function stripSelfServiceUsername<T extends Record<string, unknown>>(
  path: string | undefined,
  data: T,
): T {
  if (path !== "/update-user") return data;
  const safe = { ...data };
  delete safe.username;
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
    // Email sign-in stays off; these hooks only let 2FA verify passwords stored before the Discord-only switch.
    password: {
      hash: hashPassword,
      verify: ({ hash, password }) => verifyPassword(password, hash),
    },
  },
  socialProviders: discordClientId && discordClientSecret ? {
    discord: {
      clientId: discordClientId,
      clientSecret: discordClientSecret,
      // Adds the user to the Wails Discord on every login (lib/discord-guild-join.ts).
      scope: ["guilds.join"],
      overrideUserInfoOnSignIn: true,
      mapProfileToUser: (profile) => ({
        name: profile.global_name ?? profile.username ?? "Discord User",
        username: discordUsername(profile),
        email: profile.email ?? `${profile.id}@discord.invalid`,
        emailVerified: Boolean(profile.verified),
        image: discordAvatarUrl(profile.id, profile.avatar) ?? undefined,
      }),
    },
  } : undefined,
  // Discord-only accounts have no password; with allowPasswordless the check only runs when one exists.
  plugins: [twoFactor({ allowPasswordless: true })],
  session: {
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60,
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (isSelfServiceUsernameWrite(ctx.path, ctx.body)) {
        throw new APIError("BAD_REQUEST", {
          code: "FIELD_NOT_ALLOWED",
          message: "username is not allowed to be set",
        });
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/get-session" && ctx.path !== "/list-sessions") return;
      const returned = await returnedJson(ctx.context.returned);
      if (ctx.path === "/get-session") {
        if (!returned || typeof returned !== "object" || Array.isArray(returned)) return;
        const sessionResponse = returned as { session?: unknown; user?: unknown };
        if (!sessionResponse.session || typeof sessionResponse.session !== "object") return;
        const user = await hydrateSessionUserAvatar(sessionResponse.user);
        return ctx.json({
          ...sessionResponse,
          user,
          session: redactBrowserSession(sessionResponse.session as BrowserSession),
        });
      }
      if (!Array.isArray(returned)) return;
      return ctx.json(returned.map((session) =>
        session && typeof session === "object"
          ? redactBrowserSession(session as BrowserSession)
          : {}
      ));
    }),
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 120,
    customRules: {
      "/sign-in/social": { window: 60, max: 10 },
      "/list-sessions": { window: 60, max: 20 },
    },
  },
  databaseHooks: {
    user: {
      update: {
        async before(user, context) {
          return { data: stripSelfServiceUsername(context?.path, stripPrivilegedAuthUserUpdate(user)) };
        },
        async after(user, context) {
          // The 2FA plugin only writes twoFactorEnabled when it changes, and only on these paths.
          if (context?.path?.startsWith("/two-factor/") && typeof user.twoFactorEnabled === "boolean") {
            emitTwoFactorChange(user.id, user.twoFactorEnabled);
          }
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
        async after(session) {
          joinDiscordGuildInBackground(session.userId);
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
    crossSubDomainCookies: crossSubDomainCookieDomain
      ? { enabled: true, domain: crossSubDomainCookieDomain }
      : { enabled: false },
    useSecureCookies: process.env.NODE_ENV === "production",
    ipAddress: {
      ipAddressHeaders: ["x-forwarded-for"],
      ...(trustedProxies.length > 0 ? { trustedProxies } : {}),
    },
  },
});

export type Session = typeof auth.$Infer.Session;
