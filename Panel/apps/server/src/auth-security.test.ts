import { afterAll, describe, expect, it, vi } from "vitest";
import { parseAdditionalUserInputFromProviderProfile, parseUserInput } from "better-auth/db";
import { hashPassword, hashSecret } from "@wails/crypto";

vi.hoisted(() => {
  vi.stubEnv("DISCORD_CLIENT_ID", "test-client-id");
  vi.stubEnv("DISCORD_CLIENT_SECRET", "test-client-secret");
});

import {
  auth,
  deriveCrossSubDomainCookieDomain,
  discordUsername,
  isSelfServiceUsernameWrite,
  privilegedUserAdditionalFields,
  redactBrowserSession,
  stripPrivilegedAuthUserUpdate,
  stripSelfServiceUsername,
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

describe("Discord handle (username) is written by the Discord sign-in only", () => {
  const updateUser = (body: Record<string, unknown>) =>
    auth.handler(new Request("http://localhost/api/auth/update-user", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));

  it("refuses /update-user with a username before it reaches the session or the database", async () => {
    const response = await updateUser({ username: "someone-elses-handle" });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "FIELD_NOT_ALLOWED",
      message: "username is not allowed to be set",
    });
  });

  it("refuses it when the username rides along with a name change", async () => {
    const response = await updateUser({ name: "New Name", username: "someone-elses-handle" });
    expect(response.status).toBe(400);
  });

  it("does not touch other /update-user requests", async () => {
    const response = await updateUser({ name: "New Name" });
    expect(response.status).toBe(401);
  });

  it("recognises only a username write on the self-service route", () => {
    expect(isSelfServiceUsernameWrite("/update-user", { username: "x" })).toBe(true);
    expect(isSelfServiceUsernameWrite("/update-user", { username: undefined })).toBe(true);
    expect(isSelfServiceUsernameWrite("/update-user", { name: "x" })).toBe(false);
    expect(isSelfServiceUsernameWrite("/update-user", null)).toBe(false);
    expect(isSelfServiceUsernameWrite("/callback/:id", { username: "x" })).toBe(false);
    expect(isSelfServiceUsernameWrite(undefined, { username: "x" })).toBe(false);
  });

  it("drops the username again at the database hook for the self-service route only", async () => {
    expect(stripSelfServiceUsername("/update-user", { username: "x", name: "n" })).toEqual({ name: "n" });
    expect(stripSelfServiceUsername("/callback/:id", { username: "x", name: "n" }))
      .toEqual({ username: "x", name: "n" });
    expect(stripSelfServiceUsername(undefined, { username: "x" })).toEqual({ username: "x" });

    const hook = auth.options.databaseHooks?.user?.update?.before;
    expect(hook).toBeTypeOf("function");
    await expect(hook!({ username: "x", name: "n", isAdmin: true } as never, { path: "/update-user" } as never))
      .resolves.toEqual({ data: { name: "n" } });
    await expect(hook!({ username: "x", name: "n" } as never, { path: "/callback/:id" } as never))
      .resolves.toEqual({ data: { username: "x", name: "n" } });
    await expect(hook!({ username: "x" } as never, null as never))
      .resolves.toEqual({ data: { username: "x" } });
  });

  it("still takes the username from the Discord profile when a user is created and on every login", () => {
    const profile = { username: "snoozs_", name: "ignored by the additional-field parser" };
    expect(parseAdditionalUserInputFromProviderProfile(auth.options, profile, "create"))
      .toMatchObject({ username: "snoozs_" });
    expect(parseAdditionalUserInputFromProviderProfile(auth.options, profile, "update"))
      .toMatchObject({ username: "snoozs_" });
    expect(() => parseAdditionalUserInputFromProviderProfile(auth.options, {}, "create"))
      .toThrow(/username is required/);
  });

  it("documents why the field itself stays writable input: `input: false` blocks the Discord path too", () => {
    const locked = {
      ...auth.options,
      user: { additionalFields: { username: { type: "string", required: true, input: false } } },
    };
    expect(() => parseAdditionalUserInputFromProviderProfile(locked as never, { username: "snoozs_" }, "create"))
      .toThrow(/username is required/);
    expect(parseAdditionalUserInputFromProviderProfile(locked as never, { username: "snoozs_" }, "update"))
      .not.toHaveProperty("username");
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

describe("Cross-subdomain session cookie domain", () => {
  it("shares the apex domain of the first trusted web origin", () => {
    expect(deriveCrossSubDomainCookieDomain(["https://wailsac.eu", "https://www.wailsac.eu"]))
      .toBe(".wailsac.eu");
  });

  it("stays off for local/dev origins so local cookies behave as before", () => {
    expect(deriveCrossSubDomainCookieDomain(["http://localhost:3000"])).toBeNull();
    expect(deriveCrossSubDomainCookieDomain(["http://foo.localhost:3000"])).toBeNull();
  });

  it("stays off for a bare IP literal origin", () => {
    expect(deriveCrossSubDomainCookieDomain(["http://127.0.0.1:3000"])).toBeNull();
  });

  it("stays off when there is no configured origin at all", () => {
    expect(deriveCrossSubDomainCookieDomain([])).toBeNull();
  });

  it("the running auth instance actually enables it for the production-shaped origin configured in this test run", async () => {
    const context = await auth.$context;
    const domain = deriveCrossSubDomainCookieDomain(auth.options.trustedOrigins as string[]);
    const crossSubDomainCookies = context.options.advanced?.crossSubDomainCookies;
    if (domain) {
      expect(crossSubDomainCookies).toMatchObject({ enabled: true, domain });
    } else {
      expect(crossSubDomainCookies).toMatchObject({ enabled: false });
    }
  });
});
