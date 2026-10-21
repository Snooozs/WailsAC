import { describe, expect, it } from "vitest";

import { gtaToLeaflet } from "@/lib/map/coordinate-utils";
import {
  MAX_TILE_LEVEL,
  WORLD_SIZE,
  gtaToScene,
  sceneToGta,
  shouldSplit,
  tileOrigin,
  tileSize,
  headingDirection,
  tileUrl,
  worldUv,
} from "@/lib/map3d/world";

describe("3D map world space", () => {
  it("converts GTA metres to scene space and back", () => {
    for (const [x, y] of [
      [0, 0],
      [-200, -900],
      [450, 5600],
      [-3000, 7000],
    ]) {
      const [sx, , sz] = gtaToScene(x, y, 12);
      const back = sceneToGta(sx, sz);
      expect(back.x).toBeCloseTo(x, 6);
      expect(back.y).toBeCloseTo(y, 6);
    }
  });

  it("puts north at -z and carries the altitude into y", () => {
    const [, y0, z0] = gtaToScene(0, 0, 5);
    const [, , z1] = gtaToScene(0, 100, 5);
    expect(y0).toBe(5);
    expect(z1).toBeCloseTo(z0 - 100, 6);
  });

  it("agrees with the 2D map about where a point sits on the tiles", () => {
    // The Leaflet CRS puts (lat, lng) = (v, u) * 256 on the level-0 tile; the 3D world uv must match.
    for (const [x, y] of [
      [-200, -900],
      [1500, 3000],
      [-4000, 6500],
    ]) {
      const [lat, lng] = gtaToLeaflet(x, y);
      const [sx, , sz] = gtaToScene(x, y);
      const [u, v] = worldUv(sx, sz);
      expect(u).toBeCloseTo(lng / 256, 6);
      expect(v).toBeCloseTo(lat / 256, 6);
    }
  });

  it("turns a GTA heading into a direction: 0 north, 90 west, counter-clockwise", () => {
    const close = (actual: [number, number], expected: [number, number]) => {
      expect(actual[0]).toBeCloseTo(expected[0], 9);
      expect(actual[1]).toBeCloseTo(expected[1], 9);
    };
    close(headingDirection(0), [0, -1]);
    close(headingDirection(90), [-1, 0]);
    close(headingDirection(180), [0, 1]);
    close(headingDirection(270), [1, 0]);
    close(headingDirection(360), [0, -1]);
    const [x, z] = headingDirection(37);
    expect(Math.hypot(x, z)).toBeCloseTo(1, 9);
  });

  it("lays tiles out the way the files are numbered", () => {
    expect(tileSize(0)).toBe(WORLD_SIZE);
    expect(tileSize(3)).toBeCloseTo(WORLD_SIZE / 8, 9);
    const first = tileOrigin(2, 0, 0);
    expect(first.x).toBeCloseTo(-WORLD_SIZE / 2, 9);
    expect(first.z).toBeCloseTo(-WORLD_SIZE / 2, 9);
    const last = tileOrigin(2, 3, 3);
    expect(last.x + tileSize(2)).toBeCloseTo(WORLD_SIZE / 2, 9);
    expect(last.z + tileSize(2)).toBeCloseTo(WORLD_SIZE / 2, 9);
    expect(tileUrl("satelite", 4, 7, 9)).toBe("/map-tiles/satelite/4/7/9.jpg");
  });

  it("splits a tile only when it is too coarse for the distance, and never past the last level", () => {
    expect(shouldSplit(2, 300, 900, 50, 1.6)).toBe(true);
    expect(shouldSplit(2, 60_000, 900, 50, 1.6)).toBe(false);
    expect(shouldSplit(MAX_TILE_LEVEL, 1, 900, 50, 1.6)).toBe(false);
    const near = shouldSplit(4, 1_500, 900, 50, 1.6);
    const far = shouldSplit(4, 15_000, 900, 50, 1.6);
    expect(near).toBe(true);
    expect(far).toBe(false);
  });
});
