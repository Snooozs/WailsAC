import { GTA_WORLD } from "@/lib/map/coordinate-utils";

/**
 * Scene space of the 3D map, in metres: x runs east, z runs south (north is -z, so the default view
 * looks north), y is height above sea level. The origin is the centre of the tiled world.
 *
 * A tile (level, tx, ty) is the slippy-map tile of public/map-tiles: level 0 is the whole world,
 * every level halves the edge, ty = 0 is the northern row.
 */
export const WORLD_SIZE = GTA_WORLD.width;
export const MIN_TILE_LEVEL = 0;
export const MAX_TILE_LEVEL = 5;

const CENTER_X = (GTA_WORLD.minX + GTA_WORLD.maxX) / 2;
const CENTER_Y = (GTA_WORLD.minY + GTA_WORLD.maxY) / 2;

export type MapStyle = "satelite" | "atlas";

export const MAP_STYLE_LABEL: Record<MapStyle, string> = { satelite: "Satellite", atlas: "Atlas" };

export function gtaToScene(x: number, y: number, z = 0): [number, number, number] {
  return [x - CENTER_X, z, -(y - CENTER_Y)];
}

export function sceneToGta(sceneX: number, sceneZ: number): { x: number; y: number } {
  return { x: sceneX + CENTER_X, y: -sceneZ + CENTER_Y };
}

/**
 * The way a player faces, as a unit vector in scene space. GTA headings run counter-clockwise from
 * north: 0 faces north (-z), 90 faces west (-x), 180 south, 270 east.
 */
export function headingDirection(headingDegrees: number): [number, number] {
  const radians = (headingDegrees * Math.PI) / 180;
  return [-Math.sin(radians), -Math.cos(radians)];
}

export function tileSize(level: number): number {
  return WORLD_SIZE / 2 ** level;
}

export function tileOrigin(level: number, tx: number, ty: number): { x: number; z: number } {
  const size = tileSize(level);
  return { x: -WORLD_SIZE / 2 + tx * size, z: -WORLD_SIZE / 2 + ty * size };
}

export function tileKey(level: number, tx: number, ty: number): string {
  return `${level}/${tx}/${ty}`;
}

export function tileUrl(style: MapStyle, level: number, tx: number, ty: number): string {
  return `/map-tiles/${style}/${level}/${tx}/${ty}.jpg`;
}

/** 0..1 across the world, v = 0 at the northern edge: the lookup into the height texture. */
export function worldUv(sceneX: number, sceneZ: number): [number, number] {
  return [(sceneX + WORLD_SIZE / 2) / WORLD_SIZE, (sceneZ + WORLD_SIZE / 2) / WORLD_SIZE];
}

/**
 * Whether a tile is too coarse for how close the camera is. A satellite tile is 256 px wide, so a
 * texel is size/256 metres; one pixel of the screen covers about distance * 2 * tan(fov/2) / height.
 * `detail` is the texel-to-pixel ratio allowed before the tile splits: 1 is sharp, larger is lighter.
 */
export function shouldSplit(level: number, distance: number, viewportHeight: number, fovDegrees: number, detail: number): boolean {
  if (level >= MAX_TILE_LEVEL) return false;
  const texel = tileSize(level) / 256;
  const pixel = (2 * Math.max(distance, 1) * Math.tan((fovDegrees * Math.PI) / 360)) / Math.max(viewportHeight, 1);
  return texel / pixel > detail;
}
