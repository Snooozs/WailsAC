import { afterEach, describe, expect, it, vi } from "vitest";

import { HeightField } from "@/lib/map3d/heightfield";
import { WORLD_SIZE } from "@/lib/map3d/world";

function stubFetch(files: Record<string, { ok: boolean; json?: unknown; body?: ArrayBuffer }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const entry = files[url];
      if (!entry) return { ok: false } as Response;
      return {
        ok: entry.ok,
        json: async () => entry.json,
        arrayBuffer: async () => entry.body,
      } as unknown as Response;
    })
  );
}

function packed(values: number[], minZ: number, maxZ: number): ArrayBuffer {
  const buffer = new ArrayBuffer(values.length * 2);
  const view = new DataView(buffer);
  values.forEach((value, i) => view.setUint16(i * 2, Math.round(((value - minZ) / (maxZ - minZ)) * 65535), true));
  return buffer;
}

afterEach(() => vi.unstubAllGlobals());

describe("HeightField", () => {
  it("interpolates bilinearly between cell centres and clamps at the edges", () => {
    const field = new HeightField(2, 2, new Float32Array([0, 100, 200, 300]), "estimated");
    const quarter = WORLD_SIZE / 4;
    expect(field.at(-quarter, -quarter)).toBeCloseTo(0, 6);
    expect(field.at(quarter, -quarter)).toBeCloseTo(100, 6);
    expect(field.at(-quarter, quarter)).toBeCloseTo(200, 6);
    expect(field.at(quarter, quarter)).toBeCloseTo(300, 6);
    expect(field.at(0, 0)).toBeCloseTo(150, 6);
    expect(field.at(-WORLD_SIZE, -WORLD_SIZE)).toBeCloseTo(0, 6);
    expect(field.at(WORLD_SIZE, WORLD_SIZE)).toBeCloseTo(300, 6);
  });

  it("draws the sea flat and scales only the land by the exaggeration", () => {
    const field = new HeightField(2, 2, new Float32Array([-20, -20, 100, 100]), "estimated");
    const quarter = WORLD_SIZE / 4;
    expect(field.surface(-quarter, -quarter, 3)).toBe(0);
    expect(field.surface(-quarter, quarter, 3)).toBeCloseTo(300, 6);
  });

  it("decodes the packed file between minZ and maxZ and calls it estimated unless marked measured", async () => {
    const values = [-45, 0, 350, 700];
    stubFetch({
      "/map-heights/heights.json": { ok: true, json: { width: 2, height: 2, minZ: -45, maxZ: 700, source: "estimated" } },
      "/map-heights/heights.bin": { ok: true, body: packed(values, -45, 700) },
    });
    const field = await HeightField.load();
    expect(field.source).toBe("estimated");
    values.forEach((value, i) => expect(field.meters[i]).toBeCloseTo(value, 0));

    stubFetch({
      "/map-heights/heights.json": { ok: true, json: { width: 2, height: 2, minZ: -45, maxZ: 700, source: "measured" } },
      "/map-heights/heights.bin": { ok: true, body: packed(values, -45, 700) },
    });
    expect((await HeightField.load()).source).toBe("measured");
  });

  it("falls back to flat ground for a missing, malformed or wrongly sized file", async () => {
    stubFetch({});
    expect((await HeightField.load()).source).toBe("none");

    stubFetch({
      "/map-heights/heights.json": { ok: true, json: { width: "2", height: 2, minZ: 0, maxZ: 1 } },
      "/map-heights/heights.bin": { ok: true, body: new ArrayBuffer(8) },
    });
    expect((await HeightField.load()).source).toBe("none");

    stubFetch({
      "/map-heights/heights.json": { ok: true, json: { width: 4, height: 4, minZ: 0, maxZ: 1 } },
      "/map-heights/heights.bin": { ok: true, body: new ArrayBuffer(8) },
    });
    expect((await HeightField.load()).source).toBe("none");
  });
});
