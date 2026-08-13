import { describe, expect, it, vi } from "vitest";
import { hydrateSessionUserAvatar, type SessionAvatarDependencies } from "./session-avatar.js";

function dependencies(overrides: Partial<SessionAvatarDependencies> = {}): SessionAvatarDependencies {
  return {
    findDiscordAccount: vi.fn().mockResolvedValue({ accountId: "1263091979307454496" }),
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
  });

  it("keeps login working when Discord avatar lookup fails", async () => {
    const deps = dependencies({
      lookupDiscordUser: vi.fn().mockRejectedValue(new Error("discord unavailable")),
    });
    const user = { id: "user-1", image: null };

    await expect(hydrateSessionUserAvatar(user, deps)).resolves.toBe(user);
    expect(deps.saveAvatar).not.toHaveBeenCalled();
  });
});
