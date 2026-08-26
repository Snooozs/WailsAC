import { describe, expect, it, vi } from "vitest";
import { hydrateSessionUserAvatar, type SessionAvatarDependencies } from "./session-avatar.js";

function dependencies(overrides: Partial<SessionAvatarDependencies> = {}): SessionAvatarDependencies {
  return {
    findDiscordAccount: vi.fn().mockResolvedValue({
      accountId: "1263091979307454496",
      accessToken: "oauth-token",
    }),
    isAvatarUsable: vi.fn().mockResolvedValue(true),
    lookupDiscordOAuthUser: vi.fn().mockResolvedValue({
      avatar: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
    }),
    lookupDiscordUser: vi.fn().mockResolvedValue({
      avatar: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
    }),
    saveAvatar: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("session Discord avatar hydration", () => {
  it("keeps an existing avatar without querying Discord", async () => {
    const deps = dependencies();
    const user = { id: "user-1", image: "https://cdn.discordapp.com/avatars/existing.png" };

    await expect(hydrateSessionUserAvatar(user, deps)).resolves.toBe(user);
    expect(deps.findDiscordAccount).not.toHaveBeenCalled();
    expect(deps.lookupDiscordOAuthUser).not.toHaveBeenCalled();
  });

  it("repairs and returns a missing avatar for a linked Discord account", async () => {
    const deps = dependencies();
    const user = { id: "user-1", username: "customer", image: null };

    await expect(hydrateSessionUserAvatar(user, deps)).resolves.toEqual({
      ...user,
      image: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
    });
    expect(deps.saveAvatar).toHaveBeenCalledWith(
      "user-1",
      "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png"
    );
    expect(deps.lookupDiscordOAuthUser).toHaveBeenCalledWith("oauth-token");
    expect(deps.lookupDiscordUser).not.toHaveBeenCalled();
  });

  it("repairs a stale Discord CDN avatar that no longer exists", async () => {
    const deps = dependencies({
      isAvatarUsable: vi.fn().mockResolvedValue(false),
    });
    const user = {
      id: "user-1",
      image: "https://cdn.discordapp.com/avatars/1263091979307454496/stale.png",
    };

    await expect(hydrateSessionUserAvatar(user, deps)).resolves.toEqual({
      ...user,
      image: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
    });
    expect(deps.saveAvatar).toHaveBeenCalledTimes(1);
  });

  it("falls back to the bot lookup when the personal OAuth token is expired", async () => {
    const deps = dependencies({
      lookupDiscordOAuthUser: vi.fn().mockRejectedValue(new Error("oauth expired")),
    });
    const user = { id: "user-1", image: null };

    await expect(hydrateSessionUserAvatar(user, deps)).resolves.toEqual({
      ...user,
      image: "https://cdn.discordapp.com/avatars/1263091979307454496/hash.png",
    });
    expect(deps.lookupDiscordUser).toHaveBeenCalledWith("1263091979307454496");
  });

  it("keeps login working when both Discord avatar lookups fail", async () => {
    const deps = dependencies({
      lookupDiscordOAuthUser: vi.fn().mockRejectedValue(new Error("oauth unavailable")),
      lookupDiscordUser: vi.fn().mockRejectedValue(new Error("discord unavailable")),
    });
    const user = { id: "user-1", image: null };

    await expect(hydrateSessionUserAvatar(user, deps)).resolves.toBe(user);
    expect(deps.saveAvatar).not.toHaveBeenCalled();
  });
});
