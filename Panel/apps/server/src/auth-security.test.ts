import { afterAll, describe, expect, it, vi } from "vitest";
import { parseUserInput } from "better-auth/db";
import { hashPassword, hashSecret } from "@wails/crypto";

vi.hoisted(() => {
  vi.stubEnv("DISCORD_CLIENT_ID", "test-client-id");
  vi.stubEnv("DISCORD_CLIENT_SECRET", "test-client-secret");
});

import {
  auth,
  discordUsername,
  privilegedUserAdditionalFields,
  redactBrowserSession,
  stripPrivilegedAuthUserUpdate,
} from "./auth.js";

afterAll(() => vi.unstubAllEnvs());

describe("Better Auth privileged user fields", () => {
  it("marks admin and ban state as server-only input", () => {
    expect(privilegedUserAdditionalFields.isAdmin.input).toBe(false);
    expect(privilegedUserAdditionalFields.isBanned.input).toBe(false);
  });

  it("strips privileged fields again at the database hook boundary", () => {
    expect(stripPrivilegedAuthUserUpdate({
      username: "normal-user",
      isAdmin: true,
      isBanned: false,
    })).toEqual({ username: "normal-user" });
  });

  it("makes the reported update-user exploit fail at Better Auth's real parser", () => {
    expect(() => parseUserInput(auth.options, {
      isAdmin: true,
      role: "admin",
    }, "update")).toThrow(/isAdmin is not allowed to be set/);
    expect(parseUserInput(auth.options, { username: "normal-user" }, "update"))
      .toEqual({ username: "normal-user" });
  });

  it("exposes Discord as the only sign-in method", () => {
    expect(auth.options.emailAndPassword?.enabled).toBe(false);
  });

  it.each(["sign-in/email", "sign-up/email"])("rejects %s", async (path) => {
    const response = await auth.handler(new Request(`http://localhost/api/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "key-user@example.invalid",
        password: "not-a-real-password",
        name: "Key User",
      }),
    }));
    expect(response.status).toBe(400);
  });

  it("uses the Discord handle without appending numeric account data", () => {
    expect(discordUsername({ username: "Snoozs_" })).toBe("snoozs_");
    expect(discordUsername({ username: "name.with.dots" })).toBe("name.with.dots");
  });

  it("refreshes the stored Discord profile on every OAuth sign-in", () => {
    expect(auth.options.socialProviders?.discord?.overrideUserInfoOnSignIn).toBe(true);
  });

  it("never serializes bearer tokens or user linkage in browser session metadata", () => {
    expect(redactBrowserSession({
      id: "session-id",
      token: "raw-bearer-token",
      userId: "user-1",
      ipAddress: "203.0.113.1",
      userAgent: "browser",
      expiresAt: "2026-09-01T00:00:00.000Z",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-02T00:00:00.000Z",
    })).toEqual({
      id: "session-id",
      expiresAt: "2026-09-01T00:00:00.000Z",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-02T00:00:00.000Z",
    });
  });

  it("keeps Better Auth rate limiting enabled independent of NODE_ENV", () => {
    expect(auth.options.rateLimit?.enabled).toBe(true);
  });
});

describe("Two-factor password checks", () => {
  it("verifies passwords stored in the Panel's scrypt format", async () => {
    const context = await auth.$context;
    const hash = await hashPassword("correct horse battery");
    await expect(context.password.verify({ hash, password: "correct horse battery" })).resolves.toBe(true);
    await expect(context.password.verify({ hash, password: "wrong password" })).resolves.toBe(false);
  });

  it("verifies imported Argon2id account-key hashes", async () => {
    const context = await auth.$context;
    const key = "WAILS-AAAA-BBBB-CCCC-DDDD";
    const hash = await hashSecret(key);
    await expect(context.password.verify({ hash, password: key })).resolves.toBe(true);
  });

  it("only asks for a password when the account has one", async () => {
    const context = await auth.$context;
    expect(context.getPlugin("two-factor")?.options?.allowPasswordless).toBe(true);
  });
});
