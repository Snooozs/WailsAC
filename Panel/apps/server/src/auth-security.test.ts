import { describe, expect, it } from "vitest";
import { parseUserInput } from "better-auth/db";
import {
  auth,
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
});
