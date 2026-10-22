import { beforeEach, describe, expect, it, vi } from "vitest";
import type Redis from "ioredis";
import {
  GLOBE_BLUR_OFFSET_KM,
  GLOBE_RECENT_JOIN_WINDOW_MS,
  globeGeoKey,
  globeJoinsKey,
  globeVpnKey,
} from "@wails/types";

const { geoMock, vpnMock } = vi.hoisted(() => ({
  geoMock: { lookupGeo: vi.fn() },
  vpnMock: { lookupVpn: vi.fn() },
}));

vi.mock("./lib/geo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/geo.js")>()),
  lookupGeo: geoMock.lookupGeo,
}));
vi.mock("./lib/vpn-check.js", () => ({ lookupVpn: vpnMock.lookupVpn }));

import { recordGlobeJoin, recordPlayerGeo } from "./globe-store.js";

/** The handful of Redis commands the store uses, backed by plain maps. */
function fakeRedis() {
  const hashes = new Map<string, Map<string, string>>();
  const strings = new Map<string, string>();
  const sets = new Map<string, Array<{ score: number; member: string }>>();
  const hash = (key: string) => {
    if (!hashes.has(key)) hashes.set(key, new Map());
    return hashes.get(key)!;
  };
  const zset = (key: string) => {
    if (!sets.has(key)) sets.set(key, []);
    return sets.get(key)!;
  };
  const sortedMembers = (key: string) => [...zset(key)].sort((a, b) => a.score - b.score);
  const parseBound = (bound: string | number, fallback: number): { value: number; exclusive: boolean } => {
    if (bound === "+inf") return { value: Infinity, exclusive: false };
    if (bound === "-inf") return { value: -Infinity, exclusive: false };
    const text = String(bound);
    return text.startsWith("(")
      ? { value: Number(text.slice(1)), exclusive: true }
      : { value: Number(text) || fallback, exclusive: false };
  };
  const inRange = (score: number, min: string | number, max: string | number) => {
    const low = parseBound(min, 0);
    const high = parseBound(max, 0);
    return (low.exclusive ? score > low.value : score >= low.value)
      && (high.exclusive ? score < high.value : score <= high.value);
  };

  const client = {
    hashes,
    strings,
    sets,
    expiries: [] as string[],
    hlen: vi.fn(async (key: string) => hash(key).size),
    hexists: vi.fn(async (key: string, field: string) => (hash(key).has(field) ? 1 : 0)),
    hset: vi.fn(async (key: string, field: string, value: string) => { hash(key).set(field, value); return 1; }),
    hsetnx: vi.fn(async (key: string, field: string, value: string) => {
      if (hash(key).has(field)) return 0;
      hash(key).set(field, value);
      return 1;
    }),
    hdel: vi.fn(async (key: string, field: string) => (hash(key).delete(field) ? 1 : 0)),
    expire: vi.fn(async (key: string) => { client.expiries.push(key); return 1; }),
    pexpire: vi.fn(async (key: string) => { client.expiries.push(key); return 1; }),
    get: vi.fn(async (key: string) => strings.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => { strings.set(key, value); return "OK"; }),
    del: vi.fn(async (key: string) => { hashes.delete(key); strings.delete(key); sets.delete(key); return 1; }),
    zrangebyscore: vi.fn(async (key: string, min: string | number, max: string | number) =>
      sortedMembers(key).filter((entry) => inRange(entry.score, min, max)).map((entry) => entry.member)),
    multi: vi.fn(() => {
      const operations: Array<() => void> = [];
      const pipeline = {
        zrem: (key: string, ...members: string[]) => {
          operations.push(() => { sets.set(key, zset(key).filter((entry) => !members.includes(entry.member))); });
          return pipeline;
        },
        zremrangebyscore: (key: string, min: string | number, max: string | number) => {
          operations.push(() => { sets.set(key, zset(key).filter((entry) => !inRange(entry.score, min, max))); });
          return pipeline;
        },
        zadd: (key: string, score: number, member: string) => {
          operations.push(() => { zset(key).push({ score, member }); });
          return pipeline;
        },
        zremrangebyrank: (key: string, start: number, stop: number) => {
          operations.push(() => {
            const ordered = sortedMembers(key);
            const from = start < 0 ? Math.max(0, ordered.length + start) : start;
            const to = stop < 0 ? ordered.length + stop : stop;
            const drop = new Set(ordered.slice(from, to + 1).map((entry) => entry.member));
            sets.set(key, zset(key).filter((entry) => !drop.has(entry.member)));
          });
          return pipeline;
        },
        pexpire: (key: string) => { operations.push(() => { client.expiries.push(key); }); return pipeline; },
        exec: async () => { operations.forEach((operation) => operation()); return []; },
      };
      return pipeline;
    }),
  };
  return client;
}

const license = "lic-1";
const player = "license:abc";
const ipIdentifiers = [
  { type: "LICENSE", value: player },
  { type: "IP", value: "ip:203.0.113.9" },
];
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.clearAllMocks();
  geoMock.lookupGeo.mockReturnValue({ country: "DE", lat: 50.11, lon: 8.68 });
  vpnMock.lookupVpn.mockResolvedValue(false);
});

describe("recordPlayerGeo", () => {
  it("stores the country and a blurred point, never the address or the exact point", async () => {
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers, 1_000);

    const stored = JSON.parse(redis.hashes.get(globeGeoKey(license))!.get(player)!);
    expect(stored.c).toBe("DE");
    expect(stored.t).toBe(1_000);
    expect(stored.la).not.toBe(50.11);
    expect(Math.abs(stored.la - 50.11)).toBeLessThan(GLOBE_BLUR_OFFSET_KM / 100);
    expect(JSON.stringify([...redis.hashes.entries()])).not.toContain("203.0.113.9");
    expect(JSON.stringify([...redis.strings.entries()])).not.toContain("203.0.113.9");
    expect(redis.expiries).toContain(globeGeoKey(license));
  });

  it("puts the same player and address on the same spot every time", async () => {
    const first = fakeRedis();
    const second = fakeRedis();
    await recordPlayerGeo(first as unknown as Redis, license, player, ipIdentifiers, 1);
    await recordPlayerGeo(second as unknown as Redis, license, player, ipIdentifiers, 2);
    const point = (redis: ReturnType<typeof fakeRedis>) => {
      const { la, lo } = JSON.parse(redis.hashes.get(globeGeoKey(license))!.get(player)!);
      return [la, lo];
    };
    expect(point(first)).toEqual(point(second));
  });

  it("does nothing without an IP identifier", async () => {
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, [{ type: "LICENSE", value: player }]);
    expect(redis.hset).not.toHaveBeenCalled();
    expect(geoMock.lookupGeo).not.toHaveBeenCalled();
  });

  it("forgets the earlier location of a player whose new address cannot be placed", async () => {
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);
    await flush();
    geoMock.lookupGeo.mockReturnValue(null);
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);

    expect(redis.hashes.get(globeGeoKey(license))!.has(player)).toBe(false);
    expect(redis.hashes.get(globeVpnKey(license))!.has(player)).toBe(false);
  });

  it("also drops a country-only address instead of drawing a point for it", async () => {
    geoMock.lookupGeo.mockReturnValue({ country: "DE", lat: null, lon: null });
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);
    expect(redis.hashes.get(globeGeoKey(license))?.has(player) ?? false).toBe(false);
  });

  it("answers the VPN flag from the shared cache without asking the service again", async () => {
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);
    await flush();
    expect(vpnMock.lookupVpn).toHaveBeenCalledTimes(1);
    expect(redis.hashes.get(globeVpnKey(license))!.get(player)).toBe("0");

    await recordPlayerGeo(redis as unknown as Redis, license, "license:other", ipIdentifiers);
    expect(vpnMock.lookupVpn).toHaveBeenCalledTimes(1);
    expect(redis.hashes.get(globeVpnKey(license))!.get("license:other")).toBe("0");
  });

  it("marks a VPN once the lookup answers, and leaves the flag unknown until then", async () => {
    let answer: ((value: boolean) => void) | undefined;
    vpnMock.lookupVpn.mockReturnValueOnce(new Promise<boolean>((resolve) => { answer = resolve; }));
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);

    expect(redis.hashes.get(globeVpnKey(license))?.has(player) ?? false).toBe(false);
    answer?.(true);
    await flush();
    expect(redis.hashes.get(globeVpnKey(license))!.get(player)).toBe("1");
  });

  it("leaves the flag unknown when the lookup fails, and caches nothing", async () => {
    vpnMock.lookupVpn.mockResolvedValueOnce(null);
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);
    await flush();

    expect(redis.hashes.get(globeVpnKey(license))?.has(player) ?? false).toBe(false);
    expect(redis.strings.size).toBe(0);
  });

  it("does not resurrect a player who left while the lookup was running", async () => {
    let answer: ((value: boolean) => void) | undefined;
    vpnMock.lookupVpn.mockReturnValueOnce(new Promise<boolean>((resolve) => { answer = resolve; }));
    const redis = fakeRedis();
    await recordPlayerGeo(redis as unknown as Redis, license, player, ipIdentifiers);
    redis.hashes.get(globeGeoKey(license))!.delete(player);
    answer?.(true);
    await flush();

    expect(redis.hashes.get(globeVpnKey(license))?.has(player) ?? false).toBe(false);
  });
});

describe("recordGlobeJoin", () => {
  const connection = { epoch: 4, bootId: "b".repeat(64) };
  const members = (redis: ReturnType<typeof fakeRedis>) =>
    redis.sets.get(globeJoinsKey(license))!.map((entry) => ({ ...JSON.parse(entry.member), score: entry.score }));

  it("lists the player from the moment of the join, with the connection it belongs to", async () => {
    const redis = fakeRedis();
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", connection, 5_000);

    expect(members(redis)).toEqual([{ l: player, n: "Test", e: 4, b: "b".repeat(64), score: 5_000 }]);
    expect(redis.expiries).toContain(globeJoinsKey(license));
  });

  it("keeps the original join time when the same connection is seen again", async () => {
    const redis = fakeRedis();
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", connection, 5_000);
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", connection, 9_000_000);

    expect(members(redis)).toHaveLength(1);
    expect(members(redis)[0]!.score).toBe(5_000);
  });

  it("keeps a connection's join time even after its window has passed", async () => {
    const redis = fakeRedis();
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", connection, 1_000);
    const later = 1_000 + GLOBE_RECENT_JOIN_WINDOW_MS + 60_000;
    await recordGlobeJoin(redis as unknown as Redis, license, "license:other", "Other", { epoch: 9, bootId: "c".repeat(64) }, later);
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", connection, later);

    expect(members(redis).map((entry) => entry.l)).toEqual(["license:other"]);
  });

  it("replaces the earlier entry when the player joins again on a new connection", async () => {
    const redis = fakeRedis();
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", connection, 5_000);
    await recordGlobeJoin(redis as unknown as Redis, license, player, "Test", { epoch: 5, bootId: "b".repeat(64) }, 6_000);

    expect(members(redis)).toHaveLength(1);
    expect(members(redis)[0]).toMatchObject({ e: 5, score: 6_000 });
  });

  it("drops entries older than the window and caps the name", async () => {
    const redis = fakeRedis();
    await recordGlobeJoin(redis as unknown as Redis, license, "license:old", "Old", { epoch: 1, bootId: "a".repeat(64) }, 1_000);
    const now = 1_000 + GLOBE_RECENT_JOIN_WINDOW_MS + 1;
    await recordGlobeJoin(redis as unknown as Redis, license, player, "x".repeat(200), connection, now);

    expect(members(redis).map((entry) => entry.l)).toEqual([player]);
    expect(members(redis)[0]!.n).toHaveLength(64);
  });
});
