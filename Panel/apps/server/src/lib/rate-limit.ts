// In-memory sliding-fixed-window limiter, one instance per feature (api-auth.middleware.ts's
// public /v1 API, chat.ts's automod flood control) so their keys can never collide even though
// both happen to key off cuids. Same pattern as this repo's own ws.ts token buckets and the old
// project's rate-limit.service.ts — safe because apps/server runs as a single container
// (docker-compose.prod.yml, no replicas), so there's no cross-instance state to reconcile.
type Window = { count: number; windowStart: number };

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number; // epoch ms
};

export function createRateLimiter() {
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
  );

  return function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
    const now = Date.now();
    let window = windows.get(key);
    if (!window || now - window.windowStart >= windowMs) {
      window = { count: 0, windowStart: now };
      windows.set(key, window);
    }

    const resetAt = window.windowStart + windowMs;
    if (window.count >= limit) {
      return { allowed: false, limit, remaining: 0, resetAt };
    }
    window.count += 1;
    return { allowed: true, limit, remaining: limit - window.count, resetAt };
  };
}
