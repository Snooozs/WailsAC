// GTA V world coordinates <-> Leaflet CRS.Simple pixel coordinates, for the map tiles at
// public/map-tiles/{atlas,grid,satelite}/{0-5}/{x}/{y}.{jpg,png} (ported from the old project).
//
// SCALE and the extent below are empirically-measured facts about how those tiles were rendered
// against GTA V's world space — not stylistic logic, so they're carried over as-is from the old
// project rather than re-derived (see CLAUDE.md: measured constants are fine to reuse, the
// surrounding code isn't).

const SCALE = (0.0207 + 0.0205) / 2;

const GTA_EXTENT = {
  minX: -117.3 / SCALE,
  minY: (172.8 - 256) / SCALE,
  maxX: (256 - 117.3) / SCALE,
  maxY: 172.8 / SCALE,
};

const WORLD_WIDTH = GTA_EXTENT.maxX - GTA_EXTENT.minX;
const WORLD_HEIGHT = GTA_EXTENT.maxY - GTA_EXTENT.minY;

/** The world rectangle the map tiles cover, in GTA metres. Square, so one size serves both axes. */
export const GTA_WORLD = { ...GTA_EXTENT, width: WORLD_WIDTH, height: WORLD_HEIGHT };

export const MAP_TILE_SIZE = 256;
export const MAP_MAX_ZOOM = 5;

/** GTA world (x, y) -> Leaflet [lat, lng] under CRS.Simple (lat=y, lng=x, y flipped since
 *  CRS.Simple's origin is top-left). */
export function gtaToLeaflet(x: number, y: number): [number, number] {
  const normalizedX = (x - GTA_EXTENT.minX) / WORLD_WIDTH;
  const normalizedY = (y - GTA_EXTENT.minY) / WORLD_HEIGHT;
  const pixelX = normalizedX * MAP_TILE_SIZE;
  const pixelY = (1 - normalizedY) * MAP_TILE_SIZE;
  return [pixelY, pixelX];
}

/** Inverse of gtaToLeaflet — Leaflet [lat, lng] -> GTA world (x, y). */
export function leafletToGta(lat: number, lng: number): [number, number] {
  const normalizedX = lng / MAP_TILE_SIZE;
  const normalizedY = 1 - lat / MAP_TILE_SIZE;
  const x = normalizedX * WORLD_WIDTH + GTA_EXTENT.minX;
  const y = normalizedY * WORLD_HEIGHT + GTA_EXTENT.minY;
  return [x, y];
}

export const MAP_BOUNDS: [[number, number], [number, number]] = [
  [0, 0],
  [MAP_TILE_SIZE, MAP_TILE_SIZE],
];

export type MapStyleId = "atlas" | "grid" | "satelite";

export const MAP_STYLES: Record<MapStyleId, { label: string; tileUrl: string }> = {
  atlas: { label: "Atlas", tileUrl: "/map-tiles/atlas/{z}/{x}/{y}.jpg" },
  satelite: { label: "Satellit", tileUrl: "/map-tiles/satelite/{z}/{x}/{y}.jpg" },
  grid: { label: "Grid", tileUrl: "/map-tiles/grid/{z}/{x}/{y}.png" },
};
