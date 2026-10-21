import * as THREE from "three";

import type { HeightField } from "@/lib/map3d/heightfield";
import type { LightingUniforms } from "@/lib/map3d/lighting";
import { OCEAN_FRAGMENT, OCEAN_VERTEX, TERRAIN_FRAGMENT, TERRAIN_VERTEX } from "@/lib/map3d/shaders";
import {
  MAX_TILE_LEVEL,
  WORLD_SIZE,
  shouldSplit,
  tileKey,
  tileOrigin,
  tileSize,
  tileUrl,
  type MapStyle,
} from "@/lib/map3d/world";

const TILE_SEGMENTS = 64;
const MAX_INFLIGHT = 10;
const MAX_CACHED_TILES = 420;
const KEEP_LEVELS = 2;

// The sea outside the tiled square takes the colour at the edge of each style, so the border does not show.
const OCEAN_COLOR: Record<MapStyle, string> = { satelite: "#163f6c", atlas: "#12a5d1" };

export type TerrainStats = { loaded: number; pending: number; visible: number; baseReady: boolean };

type Tile = {
  key: string;
  level: number;
  tx: number;
  ty: number;
  state: "idle" | "loading" | "ready" | "failed";
  texture: THREE.Texture | null;
  material: THREE.ShaderMaterial | null;
  mesh: THREE.Mesh | null;
  lastUsed: number;
};

/** One shared grid with a skirt around it: the skirt hides the cracks between neighbouring levels. */
function buildTileGeometry(segments: number): THREE.BufferGeometry {
  const n = segments + 1;
  const total = n * n + 4 * n;
  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const skirt = new Float32Array(total);
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const i = row * n + col;
      positions.set([col / segments, 0, row / segments], i * 3);
      uvs.set([col / segments, row / segments], i * 2);
    }
  }
  const boundary = (edge: number, i: number) => {
    if (edge === 0) return i; // north
    if (edge === 1) return segments * n + i; // south
    if (edge === 2) return i * n; // west
    return i * n + segments; // east
  };
  for (let edge = 0; edge < 4; edge++) {
    for (let i = 0; i < n; i++) {
      const source = boundary(edge, i);
      const target = n * n + edge * n + i;
      positions.set([positions[source * 3], 0, positions[source * 3 + 2]], target * 3);
      uvs.set([uvs[source * 2], uvs[source * 2 + 1]], target * 2);
      skirt[target] = 1;
    }
  }
  const indices: number[] = [];
  for (let row = 0; row < segments; row++) {
    for (let col = 0; col < segments; col++) {
      const a = row * n + col;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  for (let edge = 0; edge < 4; edge++) {
    for (let i = 0; i < segments; i++) {
      const top = boundary(edge, i);
      const topNext = boundary(edge, i + 1);
      const low = n * n + edge * n + i;
      const lowNext = low + 1;
      indices.push(top, low, topNext, topNext, low, lowNext);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("aSkirt", new THREE.BufferAttribute(skirt, 1));
  geometry.setIndex(indices);
  return geometry;
}

export function createHeightTexture(field: HeightField): THREE.DataTexture {
  const data = new Uint16Array(field.meters.length);
  for (let i = 0; i < data.length; i++) data[i] = THREE.DataUtils.toHalfFloat(field.meters[i]);
  const texture = new THREE.DataTexture(data, field.width, field.height, THREE.RedFormat, THREE.HalfFloatType);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function periodicNoise(size: number, cells: number, seed: number): Float32Array {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const lattice = new Float32Array(cells * cells);
  for (let i = 0; i < lattice.length; i++) lattice[i] = random();
  const out = new Float32Array(size * size);
  const fade = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * cells;
      const gy = (y / size) * cells;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const tx = fade(gx - x0);
      const ty = fade(gy - y0);
      const at = (ix: number, iy: number) => lattice[(iy % cells) * cells + (ix % cells)];
      const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
      const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
      out[y * size + x] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}

/** A small tileable noise used for water ripples and close-up ground grain. */
export function createDetailTexture(): THREE.DataTexture {
  const size = 256;
  const layers = [
    periodicNoise(size, 8, 11),
    periodicNoise(size, 16, 23),
    periodicNoise(size, 32, 37),
    periodicNoise(size, 8, 53),
    periodicNoise(size, 64, 71),
  ];
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = Math.round((layers[0][i] * 0.65 + layers[1][i] * 0.35) * 255);
    data[i * 4 + 1] = Math.round((layers[3][i] * 0.6 + layers[2][i] * 0.4) * 255);
    data[i * 4 + 2] = Math.round((layers[2][i] * 0.5 + layers[4][i] * 0.5) * 255);
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export class TerrainLayer {
  readonly group = new THREE.Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly geometry = buildTileGeometry(TILE_SEGMENTS);
  private readonly loader = new THREE.TextureLoader();
  private readonly shared: Record<string, THREE.IUniform>;
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly box = new THREE.Box3();
  private readonly maxHeight: number;
  private visible = new Set<Tile>();
  private inflight = 0;
  private generation = 0;
  private frame = 0;
  private style: MapStyle = "satelite";
  private exaggeration = 1;
  private detail = 1.7;
  private disposed = false;
  private readonly ocean: THREE.Mesh;
  private readonly oceanColor = new THREE.Color(OCEAN_COLOR.satelite);

  constructor(
    private readonly field: HeightField,
    private readonly heightTexture: THREE.Texture,
    private readonly detailTexture: THREE.Texture,
    private readonly lighting: LightingUniforms,
    private readonly maxAnisotropy: number
  ) {
    this.maxHeight = field.maxMeters;
    this.shared = {
      uHeights: { value: heightTexture },
      uDetail: { value: detailTexture },
      uWorld: { value: WORLD_SIZE },
      uEx: { value: 1 },
      uCell: { value: field.cellMeters },
      uTexel: { value: new THREE.Vector2(1 / field.width, 1 / field.height) },
      uHasRelief: { value: field.source === "none" ? 0 : 1 },
      uSunDir: lighting.uSunDir,
      uSunColor: lighting.uSunColor,
      uAmbient: lighting.uAmbient,
      uTint: lighting.uTint,
      uExposure: lighting.uExposure,
      uFogColor: lighting.uFogColor,
      uFogDensity: lighting.uFogDensity,
      uZenith: lighting.uZenith,
      uNight: lighting.uNight,
      uTime: lighting.uTime,
    };
    const oceanMaterial = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERTEX,
      fragmentShader: OCEAN_FRAGMENT,
      uniforms: {
        uDetail: { value: detailTexture },
        uTime: lighting.uTime,
        uExposure: lighting.uExposure,
        uFogDensity: lighting.uFogDensity,
        uSunDir: lighting.uSunDir,
        uSunColor: lighting.uSunColor,
        uTint: lighting.uTint,
        uFogColor: lighting.uFogColor,
        uZenith: lighting.uZenith,
        uDeep: { value: this.oceanColor },
      },
    });
    this.ocean = new THREE.Mesh(new THREE.PlaneGeometry(600_000, 600_000), oceanMaterial);
    this.ocean.rotation.x = -Math.PI / 2;
    this.ocean.position.y = -0.6;
    this.ocean.frustumCulled = false;
    this.group.add(this.ocean);
    this.requestBase();
  }

  setExaggeration(value: number): void {
    this.exaggeration = value;
    this.shared.uEx.value = value;
  }

  setDetail(value: number): void {
    this.detail = value;
  }

  setStyle(style: MapStyle): void {
    if (style === this.style) return;
    this.style = style;
    this.oceanColor.set(OCEAN_COLOR[style]);
    this.generation++;
    for (const tile of this.tiles.values()) this.discard(tile);
    this.tiles.clear();
    this.visible.clear();
    this.inflight = 0;
    this.requestBase();
  }

  private tile(level: number, tx: number, ty: number): Tile {
    const key = tileKey(level, tx, ty);
    let tile = this.tiles.get(key);
    if (!tile) {
      tile = { key, level, tx, ty, state: "idle", texture: null, material: null, mesh: null, lastUsed: this.frame };
      this.tiles.set(key, tile);
    }
    return tile;
  }

  private requestBase(): void {
    for (let level = 0; level <= KEEP_LEVELS; level++) {
      const n = 2 ** level;
      for (let tx = 0; tx < n; tx++) for (let ty = 0; ty < n; ty++) this.load(this.tile(level, tx, ty));
    }
  }

  private load(tile: Tile): void {
    if (tile.state !== "idle") return;
    tile.state = "loading";
    this.inflight++;
    const generation = this.generation;
    this.loader.load(
      tileUrl(this.style, tile.level, tile.tx, tile.ty),
      (texture) => {
        if (this.disposed || generation !== this.generation) {
          texture.dispose();
          return;
        }
        this.inflight--;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.anisotropy = Math.min(8, this.maxAnisotropy);
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.magFilter = THREE.LinearFilter;
        tile.texture = texture;
        tile.state = "ready";
        this.build(tile, texture);
      },
      undefined,
      () => {
        if (this.disposed || generation !== this.generation) return;
        this.inflight--;
        tile.state = "failed";
      }
    );
  }

  private build(tile: Tile, texture: THREE.Texture): void {
    const size = tileSize(tile.level);
    const origin = tileOrigin(tile.level, tile.tx, tile.ty);
    const bias = (MAX_TILE_LEVEL - tile.level) * 2.5;
    const material = new THREE.ShaderMaterial({
      vertexShader: TERRAIN_VERTEX,
      fragmentShader: TERRAIN_FRAGMENT,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -tile.level,
      polygonOffsetUnits: -tile.level,
      uniforms: {
        ...this.shared,
        uMap: { value: texture },
        uTile: { value: new THREE.Vector4(origin.x, origin.z, size, bias) },
        uSkirt: { value: size * 0.02 + 4 },
      },
    });
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = tile.level;
    tile.material = material;
    tile.mesh = mesh;
    this.group.add(mesh);
  }

  private discard(tile: Tile): void {
    if (tile.mesh) this.group.remove(tile.mesh);
    tile.material?.dispose();
    tile.texture?.dispose();
    tile.mesh = null;
    tile.material = null;
    tile.texture = null;
  }

  private readyAncestor(tile: Tile): Tile | null {
    let level = tile.level;
    let tx = tile.tx;
    let ty = tile.ty;
    while (level >= 0) {
      const found = this.tiles.get(tileKey(level, tx, ty));
      if (found && found.state === "ready") return found;
      level--;
      tx >>= 1;
      ty >>= 1;
    }
    return null;
  }

  update(camera: THREE.PerspectiveCamera, viewportHeight: number): TerrainStats {
    this.frame++;
    camera.updateMatrixWorld();
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projection);
    const top = this.maxHeight * this.exaggeration + 60;

    const leaves: Tile[] = [];
    const visit = (level: number, tx: number, ty: number) => {
      const size = tileSize(level);
      const origin = tileOrigin(level, tx, ty);
      this.box.min.set(origin.x, -60, origin.z);
      this.box.max.set(origin.x + size, top, origin.z + size);
      if (!this.frustum.intersectsBox(this.box)) return;
      const distance = this.box.distanceToPoint(camera.position);
      if (shouldSplit(level, distance, viewportHeight, camera.fov, this.detail)) {
        for (let dx = 0; dx < 2; dx++) for (let dy = 0; dy < 2; dy++) visit(level + 1, tx * 2 + dx, ty * 2 + dy);
      } else {
        leaves.push(this.tile(level, tx, ty));
      }
    };
    visit(0, 0, 0);

    const nextVisible = new Set<Tile>();
    const wanted: Tile[] = [];
    for (const leaf of leaves) {
      leaf.lastUsed = this.frame;
      if (leaf.state === "idle") wanted.push(leaf);
      if (leaf.level > KEEP_LEVELS + 1) {
        const parent = this.tile(leaf.level - 1, leaf.tx >> 1, leaf.ty >> 1);
        parent.lastUsed = this.frame;
        if (parent.state === "idle") wanted.push(parent);
      }
      const shown = this.readyAncestor(leaf);
      if (shown) {
        shown.lastUsed = this.frame;
        nextVisible.add(shown);
      }
    }
    // Keep the whole chain of shown tiles alive so a tile never disappears under its own children.
    for (const tile of nextVisible) {
      let level = tile.level;
      let tx = tile.tx;
      let ty = tile.ty;
      while (level > 0) {
        level--;
        tx >>= 1;
        ty >>= 1;
        const ancestor = this.tiles.get(tileKey(level, tx, ty));
        if (ancestor) ancestor.lastUsed = this.frame;
      }
    }

    wanted.sort((a, b) => a.level - b.level);
    for (const tile of wanted) {
      if (this.inflight >= MAX_INFLIGHT) break;
      this.load(tile);
    }

    for (const tile of this.visible) if (!nextVisible.has(tile) && tile.mesh) tile.mesh.visible = false;
    for (const tile of nextVisible) if (tile.mesh) tile.mesh.visible = true;
    this.visible = nextVisible;

    this.evict();

    let loaded = 0;
    let baseTiles = 0;
    for (const tile of this.tiles.values()) {
      if (tile.state !== "ready") continue;
      loaded++;
      if (tile.level === KEEP_LEVELS) baseTiles++;
    }
    return { loaded, pending: this.inflight, visible: nextVisible.size, baseReady: baseTiles === 4 ** KEEP_LEVELS };
  }

  private evict(): void {
    if (this.tiles.size <= MAX_CACHED_TILES) return;
    const candidates = [...this.tiles.values()]
      .filter((tile) => tile.level > KEEP_LEVELS && tile.state !== "loading" && tile.lastUsed < this.frame - 30)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    let over = this.tiles.size - MAX_CACHED_TILES;
    for (const tile of candidates) {
      if (over <= 0) break;
      this.discard(tile);
      this.tiles.delete(tile.key);
      over--;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const tile of this.tiles.values()) this.discard(tile);
    this.tiles.clear();
    this.visible.clear();
    this.geometry.dispose();
    this.ocean.geometry.dispose();
    (this.ocean.material as THREE.Material).dispose();
  }
}
