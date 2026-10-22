import { describe, expect, it } from "vitest";

import { circleRing, clusterOnScreen, destination, haversineKm } from "./geometry";

describe("haversineKm", () => {
  it("measures a known great-circle distance", () => {
    // Berlin to Paris is about 878 km.
    expect(haversineKm(52.52, 13.405, 48.857, 2.352)).toBeGreaterThan(870);
    expect(haversineKm(52.52, 13.405, 48.857, 2.352)).toBeLessThan(885);
    expect(haversineKm(10, 20, 10, 20)).toBe(0);
  });
});

describe("destination and circleRing", () => {
  it("lands the requested distance away, in any direction", () => {
    for (const bearing of [0, 1, 2.5, 4, 5.9]) {
      const [lat, lon] = destination(50.1, 8.68, bearing, 5);
      expect(haversineKm(50.1, 8.68, lat, lon)).toBeCloseTo(5, 2);
    }
  });

  it("stays a valid longitude across the date line", () => {
    const [, lon] = destination(0, 179.99, Math.PI / 2, 50);
    expect(lon).toBeGreaterThanOrEqual(-180);
    expect(lon).toBeLessThanOrEqual(180);
  });

  it("draws a closed ring of the right radius", () => {
    const ring = circleRing(48.1, 11.5, 5, 72);
    expect(ring).toHaveLength(73);
    expect(ring[0]![0]).toBeCloseTo(ring[72]![0], 9);
    expect(ring[0]![1]).toBeCloseTo(ring[72]![1], 9);
    for (const [lon, lat] of ring) expect(haversineKm(48.1, 11.5, lat, lon)).toBeCloseTo(5, 2);
  });
});

describe("clusterOnScreen", () => {
  const point = (item: string, x: number, y: number) => ({ item, x, y });

  it("merges only circles that sit on top of each other", () => {
    const clusters = clusterOnScreen([point("a", 100, 100), point("b", 104, 103), point("c", 140, 100)], 9);
    expect(clusters.map((cluster) => cluster.members)).toEqual([["a", "b"], ["c"]]);
  });

  it("puts a merged circle at the average of its members", () => {
    const [cluster] = clusterOnScreen([point("a", 100, 100), point("b", 106, 100)], 9);
    expect(cluster!.x).toBe(103);
    expect(cluster!.y).toBe(100);
  });

  it("does not merge at radius 0, even on identical positions", () => {
    expect(clusterOnScreen([point("a", 5, 5), point("b", 5, 5)], 0)).toHaveLength(2);
  });

  it("measures against the centre of the circle, not against its first member", () => {
    // b joins a; c is 8.5 px from a but 11.5 px from the merged centre, so it stays on its own.
    const clusters = clusterOnScreen([point("a", 0, 0), point("b", 6, 0), point("c", 8.5, 8)], 9);
    expect(clusters.map((cluster) => cluster.members)).toEqual([["a", "b"], ["c"]]);
  });

  it("keeps every point exactly once", () => {
    const input = Array.from({ length: 50 }, (_, index) => point(`p${index}`, (index * 7) % 40, (index * 13) % 40));
    const members = clusterOnScreen(input, 9).flatMap((cluster) => cluster.members);
    expect([...members].sort()).toEqual(input.map((entry) => entry.item).sort());
  });
});
