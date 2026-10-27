import { afterEach, describe, expect, it, vi } from "vitest";
import { discordAvatarUrl, lookupDiscordGuildUser, lookupDiscordOAuthUser, lookupDiscordProfile } from "./discord.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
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

describe("Discord customer profile", () => {
  const customerId = "1263091979307454496";
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  // Each test uses its own guild ID because the role list is cached per guild.
  function routeFetch(handlers: Record<string, () => Response>) {
    return vi.fn(async (url: string) => {
      const handler = Object.entries(handlers).find(([suffix]) => url.endsWith(suffix));
      return handler ? handler[1]() : json({ message: "unexpected" }, 500);
    });
  }

  const apiUser = {
    id: customerId,
    username: "customer",
    global_name: "Customer",
    avatar: "avatar_hash",
    banner: "0123456789abcdef0123456789abcdef",
    accent_color: 0x5865f2,
    public_flags: (1 << 9) | (1 << 22),
  };

  it("reports a missing bot token without calling Discord", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const profile = await lookupDiscordProfile(customerId);

    expect(profile.status).toBe("not_configured");
    expect(profile.roles).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not call Discord for something that is not an ID", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(lookupDiscordProfile("../guilds")).resolves.toMatchObject({ status: "unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the public profile when no guild is configured", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", "");
    const fetchMock = routeFetch({ [`/users/${customerId}`]: () => json(apiUser) });
    vi.stubGlobal("fetch", fetchMock);

    const profile = await lookupDiscordProfile(customerId);

    expect(profile).toMatchObject({
      status: "guild_not_configured",
      displayName: "Customer",
      username: "customer",
      avatarUrl: `https://cdn.discordapp.com/avatars/${customerId}/avatar_hash.png`,
      bannerUrl: `https://cdn.discordapp.com/banners/${customerId}/0123456789abcdef0123456789abcdef.png?size=600`,
      accentColor: "#5865f2",
      roles: [],
      joinedGuildAt: null,
    });
    expect(profile.badges.map((badge) => badge.key)).toEqual(["early_supporter", "active_developer"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`https://discord.com/api/v10/users/${customerId}`, {
      headers: { Authorization: "Bot bot-token" },
    });
  });

  it("lists the member's roles, highest first, without @everyone", async () => {
    const guildId = "1000000000000000001";
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", guildId);
    vi.stubGlobal("fetch", routeFetch({
      [`/users/${customerId}`]: () => json(apiUser),
      [`/guilds/${guildId}/members/${customerId}`]: () => json({
        nick: "Guild nick",
        roles: ["r-customer", "r-verified", "r-unrelated-missing"],
        joined_at: "2026-02-03T04:05:06.000000+00:00",
        premium_since: "2026-03-04T05:06:07.000000+00:00",
      }),
      [`/guilds/${guildId}/roles`]: () => json([
        { id: guildId, name: "@everyone", color: 0, position: 0 },
        { id: "r-verified", name: "Verified", color: 0, position: 1 },
        { id: "r-customer", name: "Customer", color: 0x2ecc71, position: 5 },
        { id: "r-staff", name: "Staff", color: 0xe74c3c, position: 9 },
      ]),
    }));

    const profile = await lookupDiscordProfile(customerId);

    expect(profile.status).toBe("ok");
    expect(profile.displayName).toBe("Guild nick");
    expect(profile.joinedGuildAt).toBe("2026-02-03T04:05:06.000Z");
    expect(profile.boostingSince).toBe("2026-03-04T05:06:07.000Z");
    expect(profile.roles).toEqual([
      { id: "r-customer", name: "Customer", color: "#2ecc71" },
      { id: "r-verified", name: "Verified", color: null },
    ]);
  });

  it("says when the customer is not on our Discord", async () => {
    const guildId = "1000000000000000002";
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", guildId);
    vi.stubGlobal("fetch", routeFetch({
      [`/users/${customerId}`]: () => json(apiUser),
      [`/guilds/${guildId}/members/${customerId}`]: () => json({ message: "Unknown Member" }, 404),
    }));

    const profile = await lookupDiscordProfile(customerId);

    expect(profile).toMatchObject({ status: "not_in_guild", displayName: "Customer", roles: [], joinedGuildAt: null });
  });

  it("reuses the guild role list for a few minutes", async () => {
    const guildId = "1000000000000000003";
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", guildId);
    const fetchMock = routeFetch({
      [`/users/${customerId}`]: () => json(apiUser),
      [`/guilds/${guildId}/members/${customerId}`]: () => json({ roles: ["r1"] }),
      [`/guilds/${guildId}/roles`]: () => json([{ id: "r1", name: "One", color: 0, position: 1 }]),
    });
    vi.stubGlobal("fetch", fetchMock);

    await lookupDiscordProfile(customerId);
    await lookupDiscordProfile(customerId);

    const roleRequests = fetchMock.mock.calls.filter(([url]) => String(url).endsWith(`/guilds/${guildId}/roles`));
    expect(roleRequests).toHaveLength(1);
  });

  it("drops a banner hash that is not a Discord image hash", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", "");
    vi.stubGlobal("fetch", routeFetch({
      [`/users/${customerId}`]: () => json({ ...apiUser, banner: 'x") , url("https://evil.example/a.png' }),
    }));

    await expect(lookupDiscordProfile(customerId)).resolves.toMatchObject({ bannerUrl: null });
  });

  it("keeps an animated banner hash", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubEnv("DISCORD_GUILD_ID", "");
    const hash = `a_${"0123456789abcdef".repeat(2)}`;
    vi.stubGlobal("fetch", routeFetch({ [`/users/${customerId}`]: () => json({ ...apiUser, banner: hash }) }));

    await expect(lookupDiscordProfile(customerId)).resolves.toMatchObject({
      bannerUrl: `https://cdn.discordapp.com/banners/${customerId}/${hash}.png?size=600`,
    });
  });

  it("reports an unknown Discord account as unavailable", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.stubGlobal("fetch", routeFetch({ [`/users/${customerId}`]: () => json({ message: "Unknown User" }, 404) }));

    await expect(lookupDiscordProfile(customerId)).resolves.toMatchObject({ status: "unavailable", username: null });
  });

  it("never throws when Discord is down", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    await expect(lookupDiscordProfile(customerId)).resolves.toMatchObject({ status: "unavailable", roles: [] });
  });

  it("never throws on a Discord error status", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "bot-token");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", routeFetch({ [`/users/${customerId}`]: () => json({ message: "rate limited" }, 429) }));

    await expect(lookupDiscordProfile(customerId)).resolves.toMatchObject({ status: "unavailable" });
  });
});
