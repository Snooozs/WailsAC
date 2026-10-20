import { describe, expect, it } from "vitest";
import { generateApiKeyPair } from "@wails/crypto";
import {
  API_ACCESS_KEY_PATTERN,
  API_SECRET_KEY_PATTERN,
  hasApiKeyShape,
} from "./api-key-format.js";
import { createRateLimiter, rateLimitClientKey } from "./rate-limit.js";

describe("API key shape", () => {
  it("accepts every key generateApiKeyPair mints", () => {
    for (let round = 0; round < 200; round += 1) {
      const { accessKey, secretKey } = generateApiKeyPair();
      expect(accessKey).toMatch(API_ACCESS_KEY_PATTERN);
      expect(secretKey).toMatch(API_SECRET_KEY_PATTERN);
      expect(hasApiKeyShape(accessKey, secretKey)).toBe(true);
    }
  });

  it("rejects anything that is not exactly that shape", () => {
    const { accessKey, secretKey } = generateApiKeyPair();
    expect(hasApiKeyShape("", "")).toBe(false);
    expect(hasApiKeyShape(secretKey, accessKey)).toBe(false);
    expect(hasApiKeyShape(accessKey.slice(1), secretKey)).toBe(false);
    expect(hasApiKeyShape(accessKey, `${secretKey}0`)).toBe(false);
    expect(hasApiKeyShape(`${accessKey}\n`, secretKey)).toBe(false);
    expect(hasApiKeyShape(accessKey.replace("wac_", "WAC_"), secretKey)).toBe(false);
    expect(hasApiKeyShape(`${accessKey.slice(0, -1)}g`, secretKey)).toBe(false);
  });
});

describe("rate limiter", () => {
  it("peek reports the standing without counting", () => {
    const limiter = createRateLimiter();
    expect(limiter.peek("k", 2, 60_000)).toMatchObject({ allowed: true, remaining: 2 });
    limiter("k", 2, 60_000);
    limiter("k", 2, 60_000);
    expect(limiter.peek("k", 2, 60_000)).toMatchObject({ allowed: false, remaining: 0 });
    expect(limiter.peek("k", 2, 60_000)).toMatchObject({ allowed: false });
    expect(limiter("k", 2, 60_000).allowed).toBe(false);
  });

  it("forgets the oldest windows beyond maxEntries", () => {
    const limiter = createRateLimiter({ maxEntries: 3 });
    for (const key of ["a", "b", "c", "d"]) limiter(key, 1, 60_000);
    expect(limiter.peek("a", 1, 60_000).allowed).toBe(true);
    expect(limiter.peek("d", 1, 60_000).allowed).toBe(false);
  });
});

describe("rateLimitClientKey", () => {
  it("keeps IPv4 as is and collapses mapped addresses", () => {
    expect(rateLimitClientKey("203.0.113.9")).toBe("203.0.113.9");
    expect(rateLimitClientKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(rateLimitClientKey(undefined)).toBe("unknown");
  });

  it("uses the /64 for IPv6 in every notation", () => {
    const expected = "2001:0db8:0001:0002::/64";
    expect(rateLimitClientKey("2001:db8:1:2::1")).toBe(expected);
    expect(rateLimitClientKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(expected);
    expect(rateLimitClientKey("2001:DB8:1:2:0:0:0:1%eth0")).toBe(expected);
    expect(rateLimitClientKey("2001:db8:1:3::1")).not.toBe(expected);
    expect(rateLimitClientKey("::1")).toBe("0000:0000:0000:0000::/64");
  });
});
