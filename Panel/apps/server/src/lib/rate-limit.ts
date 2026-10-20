// In-memory sliding-fixed-window limiter, one instance per feature (api-auth.middleware.ts's
// public /v1 API, chat.ts's automod flood control) so their keys can never collide even though
// both happen to key off cuids. Same pattern as this repo's own ws.ts token buckets and the old
// project's rate-limit.service.ts — safe because apps/server runs as a single container
// (docker-compose.prod.yml, no replicas), so there's no cross-instance state to reconcile.
import { isIP } from "node:net";

type Window = { count: number; windowStart: number };

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number; // epoch ms
};

export type RateLimiter = {
  (key: string, limit: number, windowMs: number): RateLimitResult;
  /** Same answer as a call, without counting it. */
  peek(key: string, limit: number, windowMs: number): RateLimitResult;
};

export function createRateLimiter(options: { maxEntries?: number } = {}): RateLimiter {
  const windows = new Map<string, Window>();

  // Windows are cheap (a handful of numbers) but unbounded keys would leak memory over a long
  // uptime as keys get created/deleted — sweep anything untouched for 2x its own window.
  setInterval(
    () => {
      const now = Date.now();
      for (const [id, window] of windows) {
        if (now - window.windowStart > 2 * 60 * 60 * 1000) windows.delete(id);
      }
    },
    60 * 60 * 1000
  ).unref();

  const peek = (key: string, limit: number, windowMs: number): RateLimitResult => {
    const window = windows.get(key);
    const now = Date.now();
    if (!window || now - window.windowStart >= windowMs) {
      return { allowed: limit > 0, limit, remaining: limit, resetAt: now + windowMs };
    }
    const resetAt = window.windowStart + windowMs;
    return {
      allowed: window.count < limit,
      limit,
      remaining: Math.max(0, limit - window.count),
      resetAt,
    };
  };

  function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
    const now = Date.now();
    let window = windows.get(key);
    if (!window || now - window.windowStart >= windowMs) {
      window = { count: 0, windowStart: now };
      windows.delete(key);
      windows.set(key, window);
      if (options.maxEntries !== undefined) {
        while (windows.size > options.maxEntries) {
          const oldest = windows.keys().next().value;
          if (oldest === undefined) break;
          windows.delete(oldest);
        }
      }
    }

    const resetAt = window.windowStart + windowMs;
    if (window.count >= limit) {
      return { allowed: false, limit, remaining: 0, resetAt };
    }
    window.count += 1;
    return { allowed: true, limit, remaining: limit - window.count, resetAt };
  }

  return Object.assign(checkRateLimit, { peek });
}

/** Bucket for a client address: an IPv6 host is one of 2^64 addresses its network hands out, so
 * the /64 is the unit; IPv4-mapped IPv6 collapses to the IPv4 address. */
export function rateLimitClientKey(address: string | undefined): string {
  if (!address) return "unknown";
  const withoutZone = address.split("%")[0]!;
  const ip = withoutZone.toLowerCase().startsWith("::ffff:") && isIP(withoutZone.slice(7)) === 4
    ? withoutZone.slice(7)
    : withoutZone;
  if (isIP(ip) !== 6) return ip;
  const [head = "", tail = ""] = ip.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const missing = ip.includes("::") ? Math.max(0, 8 - headGroups.length - tailGroups.length) : 0;
  const groups = [...headGroups, ...Array<string>(missing).fill("0"), ...tailGroups];
  return `${groups.slice(0, 4).map((group) => group.toLowerCase().padStart(4, "0")).join(":")}::/64`;
}
