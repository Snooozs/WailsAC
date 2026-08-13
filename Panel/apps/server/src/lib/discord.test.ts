import { describe, expect, it } from "vitest";
import { discordAvatarUrl } from "./discord.js";

describe("Discord avatar URLs", () => {
  it("returns a custom Discord CDN avatar when a hash exists", () => {
    expect(discordAvatarUrl("1263091979307454496", "avatar_hash"))
      .toBe("https://cdn.discordapp.com/avatars/1263091979307454496/avatar_hash.png");
  });

  it("returns Discord's deterministic default avatar when no custom avatar exists", () => {
    expect(discordAvatarUrl("1263091979307454496", null))
      .toBe("https://cdn.discordapp.com/embed/avatars/1.png");
  });

  it("rejects malformed Discord IDs", () => {
    expect(discordAvatarUrl("not-a-snowflake", "hash")).toBeNull();
  });
});
