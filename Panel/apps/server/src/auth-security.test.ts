import { describe, expect, it } from "vitest";
import { parseUserInput } from "better-auth/db";
import {
  auth,
  discordUsername,
  privilegedUserAdditionalFields,
  stripPrivilegedAuthUserUpdate,
} from "./auth.js";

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
});
