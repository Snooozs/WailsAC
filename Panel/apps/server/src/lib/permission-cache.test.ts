import { describe, expect, it, vi } from "vitest";
import {
  getCachedUserSecurity,
  invalidateUserSecurity,
  resetPermissionCaches,
} from "./permission-cache.js";

describe("TtlCache race conditions", () => {
  it("does not resurrect a stale value fetched before a concurrent invalidation", async () => {
    resetPermissionCaches();

    type Security = { id: string; username: string; email: string; isAdmin: boolean; isBanned: boolean };
    let resolveFetch!: (value: Security) => void;
    const fetcher = vi.fn(() => new Promise<Security>((resolve) => { resolveFetch = resolve; }));

    // Request A starts a fetch that will not settle until we release it below.
    const requestA = getCachedUserSecurity("user-1", fetcher);

    // An admin bans the user while request A's DB read is still in flight.
    invalidateUserSecurity("user-1");

    // Request A's DB read finally comes back - but it was a snapshot taken before the ban, so
    // it still reports the user as not banned.
    resolveFetch({ id: "user-1", username: "u", email: "u@test", isAdmin: false, isBanned: false });
    await expect(requestA).resolves.toMatchObject({ isBanned: false });

    // A request arriving after the ban must never see request A's stale write-back.
    const freshFetcher = vi.fn(async () => ({
      id: "user-1",
      username: "u",
      email: "u@test",
      isAdmin: false,
      isBanned: true,
    }));
    const requestB = await getCachedUserSecurity("user-1", freshFetcher);
    expect(requestB).toMatchObject({ isBanned: true });
    expect(freshFetcher).toHaveBeenCalledTimes(1);
  });

  it("still caches a fetch that completes without any concurrent invalidation", async () => {
    resetPermissionCaches();
    const fetcher = vi.fn(async () => ({
      id: "user-2",
      username: "u2",
      email: "u2@test",
      isAdmin: false,
      isBanned: false,
    }));

    await getCachedUserSecurity("user-2", fetcher);
    await getCachedUserSecurity("user-2", fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
