import { describe, expect, it } from "vitest";

import { GLOBE_RECENT_JOIN_WINDOW_MS, type GlobePlayer } from "@/lib/types";

import { FRESH_JOIN_MS, clockOffset, isFreshJoin, recentJoins, timeAgo } from "./feed";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;

function player(name: string, joinedAgo: number, overrides: Partial<GlobePlayer> = {}): GlobePlayer {
  return {
    license: `license:${name}`,
    name,
    country: "DE",
    lat: 50,
    lon: 8,
    vpn: false,
    joinedAt: NOW - joinedAgo,
    recent: true,
    online: true,
    ...overrides,
  };
}

describe("recentJoins", () => {
  it("drops each player exactly 15 minutes after their own join, not in a batch", () => {
    const players = [
      player("old", GLOBE_RECENT_JOIN_WINDOW_MS),
      player("edge", GLOBE_RECENT_JOIN_WINDOW_MS - 1),
      player("mid", 7 * MINUTE),
      player("new", 1000),
    ];
    expect(recentJoins(players, NOW).map((entry) => entry.name)).toEqual(["new", "mid", "edge"]);
    // One second later the player on the edge is gone and nobody else moved.
    expect(recentJoins(players, NOW + 1).map((entry) => entry.name)).toEqual(["new", "mid"]);
    // "mid" joined 7 minutes before NOW, so its 15 minutes end 8 minutes after it.
    expect(recentJoins(players, NOW + 8 * MINUTE - 1).map((entry) => entry.name)).toEqual(["new", "mid"]);
    expect(recentJoins(players, NOW + 8 * MINUTE).map((entry) => entry.name)).toEqual(["new"]);
  });

  it("counts from the server's clock, so a skewed browser clock changes nothing", () => {
    const players = [player("a", 14 * MINUTE)];
    const skew = clockOffset(NOW, NOW - 5 * 3_600_000);
    const browserNow = NOW - 5 * 3_600_000;
    expect(recentJoins(players, browserNow + skew)).toHaveLength(1);
    expect(recentJoins(players, browserNow + skew + 2 * MINUTE)).toHaveLength(0);
  });

  it("lists players who already left, and nobody the Panel did not see join", () => {
    const players = [player("gone", MINUTE, { online: false }), player("before", MINUTE, { recent: false })];
    expect(recentJoins(players, NOW).map((entry) => entry.name)).toEqual(["gone"]);
  });

  it("does not mutate its input", () => {
    const players = [player("a", 5 * MINUTE), player("b", MINUTE)];
    recentJoins(players, NOW);
    expect(players.map((entry) => entry.name)).toEqual(["a", "b"]);
  });
});

describe("timeAgo", () => {
  it("reads naturally at each scale", () => {
    expect(timeAgo(NOW, NOW - 10_000)).toBe("just now");
    expect(timeAgo(NOW, NOW - 60_000)).toBe("1 min ago");
    expect(timeAgo(NOW, NOW - 14 * MINUTE)).toBe("14 min ago");
    expect(timeAgo(NOW, NOW - 2 * 3_600_000)).toBe("2 h ago");
    expect(timeAgo(NOW, NOW + 5000)).toBe("just now");
  });
});

describe("isFreshJoin", () => {
  it("pulses for the first few seconds only", () => {
    expect(isFreshJoin(NOW, NOW - FRESH_JOIN_MS + 1)).toBe(true);
    expect(isFreshJoin(NOW, NOW - FRESH_JOIN_MS)).toBe(false);
  });
});
