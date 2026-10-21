import { WORLD_SIZE, worldUv } from "@/lib/map3d/world";

export type HeightSource = "estimated" | "measured" | "none";

type HeightMeta = { width: number; height: number; minZ: number; maxZ: number; source?: string };

const MAX_SIDE = 8192;

function isMeta(value: unknown): value is HeightMeta {
  if (!value || typeof value !== "object") return false;
  const meta = value as Record<string, unknown>;
  return (
    Number.isInteger(meta.width) &&
    Number.isInteger(meta.height) &&
    (meta.width as number) >= 2 &&
    (meta.height as number) >= 2 &&
    (meta.width as number) <= MAX_SIDE &&
    (meta.height as number) <= MAX_SIDE &&
    Number.isFinite(meta.minZ) &&
    Number.isFinite(meta.maxZ) &&
    (meta.maxZ as number) > (meta.minZ as number)
  );
}

/**
 * Terrain heights in metres above sea level over the whole tiled world, row 0 = north. Water is
 * negative, land at least a little above zero. A flat field stands in when no height file exists, so
 * the map still works (only without relief).
 */
export class HeightField {
  readonly source: HeightSource;
  readonly width: number;
  readonly height: number;
  readonly meters: Float32Array;
  readonly maxMeters: number;

  constructor(width: number, height: number, meters: Float32Array, source: HeightSource) {
    this.width = width;
    this.height = height;
    this.meters = meters;
    this.source = source;
    let max = 0;
    for (let i = 0; i < meters.length; i++) if (meters[i] > max) max = meters[i];
    this.maxMeters = max;
  }

  static flat(): HeightField {
    return new HeightField(2, 2, new Float32Array([1, 1, 1, 1]), "none");
  }

  /** Reads <base>/heights.json and heights.bin (Uint16 little endian, scaled between minZ and maxZ). */
  static async load(base = "/map-heights"): Promise<HeightField> {
    try {
      const [metaResponse, binResponse] = await Promise.all([fetch(`${base}/heights.json`), fetch(`${base}/heights.bin`)]);
      if (!metaResponse.ok || !binResponse.ok) return HeightField.flat();
      const meta: unknown = await metaResponse.json();
      if (!isMeta(meta)) return HeightField.flat();
      const buffer = await binResponse.arrayBuffer();
      if (buffer.byteLength !== meta.width * meta.height * 2) return HeightField.flat();
      const view = new DataView(buffer);
      const meters = new Float32Array(meta.width * meta.height);
      const range = meta.maxZ - meta.minZ;
      for (let i = 0; i < meters.length; i++) meters[i] = meta.minZ + (view.getUint16(i * 2, true) / 65535) * range;
      return new HeightField(meta.width, meta.height, meters, meta.source === "measured" ? "measured" : "estimated");
    } catch {
      return HeightField.flat();
    }
  }

  get cellMeters(): number {
    return WORLD_SIZE / this.width;
  }

  /** Bilinear height at a scene position, in metres (negative over water). */
  at(sceneX: number, sceneZ: number): number {
    const [u, v] = worldUv(sceneX, sceneZ);
    const fx = Math.min(this.width - 1, Math.max(0, u * this.width - 0.5));
    const fy = Math.min(this.height - 1, Math.max(0, v * this.height - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(this.width - 1, x0 + 1);
    const y1 = Math.min(this.height - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const top = this.meters[y0 * this.width + x0] * (1 - tx) + this.meters[y0 * this.width + x1] * tx;
    const bottom = this.meters[y1 * this.width + x0] * (1 - tx) + this.meters[y1 * this.width + x1] * tx;
    return top * (1 - ty) + bottom * ty;
  }

  /** Where the surface is drawn: the sea is flat at zero, land is scaled by the relief exaggeration. */
  surface(sceneX: number, sceneZ: number, exaggeration: number): number {
    return Math.max(this.at(sceneX, sceneZ), 0) * exaggeration;
  }
}
