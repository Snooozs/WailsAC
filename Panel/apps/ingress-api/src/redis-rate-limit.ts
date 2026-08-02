import type Redis from "ioredis";

type RateLimitRedis = Pick<Redis, "eval">;

const FIXED_WINDOW_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
return {count, ttl}
`;

export type RedisRateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
};

export async function consumeRedisFixedWindow(
  redis: RateLimitRedis,
  key: string,
  limit: number,
  windowMs: number
): Promise<RedisRateLimitResult> {
  if (
    !key
    || !Number.isSafeInteger(limit)
    || limit < 1
    || !Number.isSafeInteger(windowMs)
    || windowMs < 1_000
  ) throw new TypeError("invalid_redis_rate_limit_request");

  const raw = await redis.eval(FIXED_WINDOW_SCRIPT, 1, key, String(windowMs));
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new Error("invalid_redis_rate_limit_response");
  }
  const count = Number(raw[0]);
  const ttl = Number(raw[1]);
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(ttl)) {
    throw new Error("invalid_redis_rate_limit_response");
  }
  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfterMs: Math.max(1_000, Math.min(windowMs, Math.ceil(ttl > 0 ? ttl : windowMs))),
  };
}
