import { afterEach, describe, expect, it, vi } from "vitest";
import { discordAvatarUrl, lookupDiscordGuildUser, lookupDiscordOAuthUser } from "./discord.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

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

  it("loads the current profile with the linked user's OAuth token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      id: "1263091979307454496",
      username: "customer",
      global_name: "Customer",
      avatar: "current_hash",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupDiscordOAuthUser("oauth-token")).resolves.toEqual({
      id: "1263091979307454496",
      username: "customer",
      displayName: "Customer",
      avatar: "https://cdn.discordapp.com/avatars/1263091979307454496/current_hash.png",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: "Bearer oauth-token" },
    });
  });

  it("does not call Discord without an OAuth token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupDiscordOAuthUser("  ")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("finds an exact Discord username inside the configured guild", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", "1263091979307454496");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([
      {
        nick: "Guild nickname",
        user: {
          id: "1263091979307454497",
          username: "target.user",
          global_name: "Target User",
          avatar: "avatar_hash",
        },
      },
    ]), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupDiscordGuildUser("@Target.User")).resolves.toEqual({
      id: "1263091979307454497",
      username: "target.user",
      displayName: "Guild nickname",
      avatar: "https://cdn.discordapp.com/avatars/1263091979307454497/avatar_hash.png",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://discord.com/api/v10/guilds/1263091979307454496/members/search?query=target.user&limit=25",
      { headers: { Authorization: "Bot bot-token" } },
    );
  });

  it("does not accept a prefix or nickname-only guild search result", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", "1263091979307454496");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify([
      {
        nick: "target",
        user: {
          id: "1263091979307454497",
          username: "target.other",
          global_name: "Target",
          avatar: null,
        },
      },
    ]), { status: 200, headers: { "content-type": "application/json" } })));

    await expect(lookupDiscordGuildUser("target")).resolves.toBeNull();
  });
});
