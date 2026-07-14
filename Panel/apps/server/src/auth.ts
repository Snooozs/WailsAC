import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { twoFactor } from "better-auth/plugins";
import { db } from "@wails/database";
import { hashPassword, verifyPassword } from "@wails/crypto";

const trustedOrigins = (process.env.WEB_ORIGIN ?? "http://localhost:3000").split(",");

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
  plugins: [twoFactor()],
  user: {
    additionalFields: {
      username: { type: "string", required: true },
      isAdmin: { type: "boolean", required: false, defaultValue: false },
      isBanned: { type: "boolean", required: false, defaultValue: false },
    },
  },
  advanced: {
    crossSubDomainCookies: { enabled: false },
  },
});

export type Session = typeof auth.$Infer.Session;
