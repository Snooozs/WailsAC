import { describe, expect, it } from "vitest";
import { gtaToLeaflet, leafletToGta, MAP_TILE_SIZE } from "./coordinate-utils";

describe("gtaToLeaflet / leafletToGta", () => {
  it("round-trips a GTA world coordinate through the Leaflet projection and back", () => {
    const original: [number, number] = [215.6, -810.2];
    const [lat, lng] = gtaToLeaflet(...original);
    const [x, y] = leafletToGta(lat, lng);
    expect(x).toBeCloseTo(original[0], 1);
    expect(y).toBeCloseTo(original[1], 1);
  });

  it("keeps in-bounds world coordinates within the tile pixel range", () => {
    const [lat, lng] = gtaToLeaflet(0, 0);
    expect(lat).toBeGreaterThanOrEqual(0);
    expect(lat).toBeLessThanOrEqual(MAP_TILE_SIZE);
    expect(lng).toBeGreaterThanOrEqual(0);
    expect(lng).toBeLessThanOrEqual(MAP_TILE_SIZE);
  });
});
