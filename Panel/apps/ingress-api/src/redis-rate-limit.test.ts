import { describe, expect, it, vi } from "vitest";
import { consumeRedisFixedWindow } from "./redis-rate-limit.js";

describe("shared Redis auth limiter", () => {
  it("returns remaining capacity and an exact retry window", async () => {
    const redis = { eval: vi.fn().mockResolvedValue([3, 42_500]) };
    await expect(
      consumeRedisFixedWindow(redis as never, "rate:test", 5, 60_000)
    ).resolves.toEqual({ allowed: true, remaining: 2, retryAfterMs: 42_500 });
  });

  it("rejects after the shared limit and fails closed on malformed Redis replies", async () => {
    const limited = { eval: vi.fn().mockResolvedValue([6, 12_001]) };
    await expect(
      consumeRedisFixedWindow(limited as never, "rate:test", 5, 60_000)
    ).resolves.toEqual({ allowed: false, remaining: 0, retryAfterMs: 12_001 });

    const malformed = { eval: vi.fn().mockResolvedValue("bad") };
    await expect(
      consumeRedisFixedWindow(malformed as never, "rate:test", 5, 60_000)
    ).rejects.toThrow("invalid_redis_rate_limit_response");
  });
});
