/**
 * High-performance, short-lived in-memory cache for auth, discord account resolution,
 * and license permission checks.
 *
 * Prevents DB query avalanches (35-45 queries) when 6-8 parallel API calls fire during
 * dashboard page transitions.
 */

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

class TtlCache<T> {
  private cache = new Map<string, CacheEntry<T>>();
  private inFlight = new Map<string, Promise<T>>();
  // Bumped on every explicit invalidation. A fetch started before an invalidation must not
  // write its (now stale) result back into the cache after that invalidation happened - without
  // this, a ban/demotion invalidation can be silently undone by an in-flight request that was
  // already reading the old, unbanned row.
  private generation = new Map<string, number>();
  private maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  private bumpGeneration(key: string): void {
    this.generation.set(key, (this.generation.get(key) ?? 0) + 1);
    // Backstop only: getOrFetch's finally already removes a key's entry once its one in-flight
    // fetch settles, so this map in practice stays roughly the size of concurrent requests. Cap
    // it anyway so a burst of invalidations for keys nobody re-fetches can't grow it unbounded.
    if (this.generation.size > this.maxEntries) {
      const oldestKey = this.generation.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== key) this.generation.delete(oldestKey);
    }
  }

  get(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.cache.size >= this.maxEntries) {
      // Evict expired entries first
      const now = Date.now();
      for (const [k, v] of this.cache.entries()) {
        if (now > v.expiresAt) this.cache.delete(k);
      }
      // If still above limit, drop oldest entry
      if (this.cache.size >= this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  /**
   * `ttlFor`, when given, computes the actual TTL from the fetched value instead of the flat
   * `ttlMs` - for a value whose validity is itself time-boxed (e.g. a temporary access grant),
   * so the cache entry can never outlive what it represents.
   */
  async getOrFetch(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    ttlFor?: (value: T) => number
  ): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const startGeneration = this.generation.get(key) ?? 0;
    const promise = (async () => {
      try {
        const fresh = await fetcher();
        // Don't resurrect a value that was invalidated while this fetch was in flight.
        if (fresh !== null && fresh !== undefined && (this.generation.get(key) ?? 0) === startGeneration) {
          this.set(key, fresh, ttlFor ? ttlFor(fresh) : ttlMs);
        }
        return fresh;
      } finally {
        this.inFlight.delete(key);
        // This is the only in-flight fetch for `key` (a second caller joins `pending` above
        // instead of starting its own), so once it settles there is nothing left to guard.
        this.generation.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    return promise;
  }

  delete(key: string): void {
    this.cache.delete(key);
    this.inFlight.delete(key);
    this.bumpGeneration(key);
  }

  deletePrefix(prefix: string): void {
    const keys = new Set([...this.cache.keys(), ...this.inFlight.keys()]);
    for (const key of keys) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        this.inFlight.delete(key);
        this.bumpGeneration(key);
      }
    }
  }

  deleteMatching(predicate: (key: string) => boolean): void {
    const keys = new Set([...this.cache.keys(), ...this.inFlight.keys()]);
    for (const key of keys) {
      if (predicate(key)) {
        this.cache.delete(key);
        this.inFlight.delete(key);
        this.bumpGeneration(key);
      }
    }
  }

  clear(): void {
    // Only in-flight keys need protecting - a settled cache entry is simply dropped, and there's
    // nothing to resurrect for a key with no pending fetch.
    for (const key of this.inFlight.keys()) {
      this.bumpGeneration(key);
    }
    this.cache.clear();
    this.inFlight.clear();
  }
}

export type CachedUserSecurity = {
  id: string;
  username: string;
  email: string;
  isAdmin: boolean;
  isBanned: boolean;
};

const userSecurityCache = new TtlCache<CachedUserSecurity | null>(2000);
const discordIdsCache = new TtlCache<string[]>(2000);
const licensePermissionCache = new TtlCache<unknown>(5000);

export const USER_SECURITY_TTL_MS = 15_000;
export const DISCORD_IDS_TTL_MS = 60_000;
export const LICENSE_PERMISSION_TTL_MS = 15_000;

export async function getCachedUserSecurity(
  userId: string,
  fetcher: () => Promise<CachedUserSecurity | null>
): Promise<CachedUserSecurity | null> {
  return userSecurityCache.getOrFetch(userId, USER_SECURITY_TTL_MS, fetcher);
}

export function invalidateUserSecurity(userId: string): void {
  userSecurityCache.delete(userId);
  licensePermissionCache.deletePrefix(`${userId}:`);
}

export async function getCachedDiscordIds(
  userId: string,
  fetcher: () => Promise<string[]>
): Promise<string[]> {
  return discordIdsCache.getOrFetch(userId, DISCORD_IDS_TTL_MS, fetcher);
}

export function invalidateDiscordIds(userId: string): void {
  discordIdsCache.delete(userId);
  licensePermissionCache.deletePrefix(`${userId}:`);
}

export async function getCachedLicensePermission<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  ttlFor?: (value: T) => number
): Promise<T> {
  return licensePermissionCache.getOrFetch(
    cacheKey,
    LICENSE_PERMISSION_TTL_MS,
    fetcher as () => Promise<unknown>,
    ttlFor as ((value: unknown) => number) | undefined
  ) as Promise<T>;
}

export function invalidateLicensePermission(licenseId?: string, userId?: string): void {
  if (userId && licenseId) {
    licensePermissionCache.deletePrefix(`${userId}:${licenseId}:`);
  } else if (userId) {
    licensePermissionCache.deletePrefix(`${userId}:`);
  } else if (licenseId) {
    licensePermissionCache.deleteMatching((key) => key.includes(`:${licenseId}:`));
  } else {
    licensePermissionCache.clear();
  }
}

/** Test utility to reset all caches between tests */
export function resetPermissionCaches(): void {
  userSecurityCache.clear();
  discordIdsCache.clear();
  licensePermissionCache.clear();
}
