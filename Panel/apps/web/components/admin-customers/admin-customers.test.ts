import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/client";

import { DURATIONS, actionErrorText } from "./actions";
import { discordStatusNote } from "./discord-profile";
import { daysUntil, relative } from "./format";

describe("action errors", () => {
  it("explains the refusals the panel API can return", () => {
    expect(actionErrorText(new ApiError(409, "server_has_history"), "fallback")).toMatch(/Suspend it instead/);
    expect(actionErrorText(new ApiError(409, "user_has_licenses"), "fallback")).toMatch(/owns servers/);
    expect(actionErrorText(new ApiError(400, "cannot_ban_self"), "fallback")).toMatch(/own account/);
    expect(actionErrorText(new ApiError(400, "ban_reason_required"), "fallback")).toMatch(/reason/);
  });

  it("falls back for anything else instead of showing a raw code", () => {
    expect(actionErrorText(new ApiError(500, "internal_error"), "Could not delete the server")).toBe("Could not delete the server");
    expect(actionErrorText("nope", "fallback")).toBe("fallback");
    expect(actionErrorText(undefined, "fallback")).toBe("fallback");
  });

  it("offers only units the license API accepts", () => {
    expect(DURATIONS.map((duration) => duration.key)).toEqual(["day", "week", "month", "3months", "lifetime"]);
  });
});

describe("Discord status notes", () => {
  it("is silent when the member was found", () => {
    expect(discordStatusNote("ok")).toBeNull();
  });

  it("names the reason the profile is empty", () => {
    expect(discordStatusNote("not_in_guild")).toMatch(/not on the Wails Discord/);
    expect(discordStatusNote("not_configured")).toMatch(/bot token/);
    expect(discordStatusNote("guild_not_configured")).toMatch(/not set up/);
    expect(discordStatusNote("unavailable")).toMatch(/could not be reached/);
  });
});

describe("time formatting", () => {
  const now = Date.parse("2026-10-27T12:00:00Z");

  it("describes past and future moments", () => {
    expect(relative("2026-10-27T11:30:00Z", now)).toBe("30 min ago");
    expect(relative("2026-10-27T09:00:00Z", now)).toBe("3 h ago");
    expect(relative("2026-10-20T12:00:00Z", now)).toBe("7 days ago");
    expect(relative("2026-10-27T17:00:00Z", now)).toBe("in 5 h");
    expect(relative("2026-10-30T12:00:00Z", now)).toBe("in 3 days");
    expect(relative("2026-10-27T11:59:50Z", now)).toBe("just now");
  });

  it("counts whole days until an expiry and goes negative afterwards", () => {
    expect(daysUntil("2026-11-03T12:00:00Z", now)).toBe(7);
    expect(daysUntil("2026-10-27T13:00:00Z", now)).toBe(1);
    expect(daysUntil("2026-10-25T12:00:00Z", now)).toBe(-2);
  });
});
