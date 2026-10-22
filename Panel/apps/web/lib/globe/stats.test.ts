import { describe, expect, it } from "vitest";

import type { GlobePlayer, GlobeStats } from "@/lib/types";

import { CHART, chartRange, chartX, chartY, hourAt, hourLabel, linePath, seriesFor, sum, topCountries } from "./stats";

const HOUR = 3_600_000;

function stats(): GlobeStats {
  const first = Date.UTC(2026, 9, 21, 13);
  const hours = Array.from({ length: 24 }, (_, index) => ({ start: first + index * HOUR, players: index, bans: index % 5 === 0 ? 2 : 0, kicks: index === 23 ? 4 : 0 }));
  return { hours, totals: { players: sum(hours.map((hour) => hour.players)), bans: 10, kicks: 4 } };
}

function player(license: string, country: string, online = true): GlobePlayer {
  return { license, name: license, country, lat: 0, lon: 0, vpn: null, joinedAt: 0, recent: false, online };
}

describe("seriesFor", () => {
  it("returns the 24 hourly values of one view, oldest first", () => {
    expect(seriesFor(stats(), "players")).toEqual(Array.from({ length: 24 }, (_, index) => index));
    expect(seriesFor(stats(), "kicks")[23]).toBe(4);
    expect(seriesFor(stats(), "bans")[0]).toBe(2);
  });

  it("is 24 zeros until the statistics arrive", () => {
    expect(seriesFor(undefined, "bans")).toEqual(Array(24).fill(0));
  });
});

describe("hourLabel", () => {
  it("shows the hour the server reported in the viewer's time zone", () => {
    const start = new Date(2026, 9, 21, 7).getTime();
    expect(hourLabel(start)).toBe("07:00");
    expect(hourLabel(new Date(2026, 9, 21, 0).getTime())).toBe("00:00");
  });
});

describe("topCountries", () => {
  it("counts online players only, largest first, with their share", () => {
    const players = [player("a", "DE"), player("b", "DE"), player("c", "AT"), player("d", "FR", false), player("e", "TR"), player("f", "DE")];
    expect(topCountries(players)).toEqual([
      { country: "DE", count: 3, percent: 60 },
      { country: "AT", count: 1, percent: 20 },
      { country: "TR", count: 1, percent: 20 },
    ]);
  });

  it("caps the list and is empty without anyone online", () => {
    const many = ["AA", "BB", "CC", "DD", "EE", "FF", "GG"].map((code, index) => player(`p${index}`, code));
    expect(topCountries(many)).toHaveLength(5);
    expect(topCountries([player("x", "DE", false)])).toEqual([]);
  });
});

describe("chart geometry", () => {
  it("spaces the 24 hours evenly inside the chart", () => {
    expect(chartX(0)).toBe(CHART.x0);
    expect(chartX(23)).toBe(CHART.x0 + 23 * CHART.dx);
    expect(chartX(23)).toBeLessThan(CHART.width);
  });

  it("floats the player line and starts bars and dots at zero", () => {
    expect(chartRange("players", [10, 20, 15])).toEqual({ lo: 6, hi: 24 });
    expect(chartRange("bans", [0, 1, 0])).toEqual({ lo: 0, hi: 3 });
    expect(chartRange("kicks", [0, 7])).toEqual({ lo: 0, hi: 7 });
  });

  it("maps the range onto the plot, low at the base and high at the top", () => {
    const range = { lo: 0, hi: 10 };
    expect(chartY(0, range)).toBe(CHART.base);
    expect(chartY(10, range)).toBe(CHART.top);
  });

  it("draws the line through every hour", () => {
    const path = linePath(Array(24).fill(5), { lo: 0, hi: 10 });
    expect(path.startsWith("M5.5 ")).toBe(true);
    expect(path.split("L")).toHaveLength(24);
  });

  it("finds the hour under a pointer and nothing outside the axis", () => {
    expect(hourAt(chartX(0))).toBe(0);
    expect(hourAt(chartX(12) + 4)).toBe(12);
    expect(hourAt(chartX(23))).toBe(23);
    expect(hourAt(-3)).toBeNull();
    expect(hourAt(CHART.width + 5)).toBeNull();
  });
});
