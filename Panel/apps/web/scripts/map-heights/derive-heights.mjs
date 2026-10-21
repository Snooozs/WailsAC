// Builds an ESTIMATED relief map of the GTA V world from the bundled satellite and atlas tiles.
//
// There is no real elevation data in this repo. The relief is derived, not measured: the coast
// (atlas water mask) gives the island its overall shape, the local contrast of the satellite image
// marks the rugged mountain areas, and the band-passed brightness adds ridges and valleys. Replace
// public/map-heights/heights.bin with an in-game scan for exact heights (set "source": "measured" in
// heights.json); the viewer reads the same file either way. The format is described in AGENTS.md.
//
//   node scripts/map-heights/derive-heights.mjs [--preview <dir>]
//
// Output: public/map-heights/heights.bin (Uint16 little endian, row 0 = north) and heights.json.

import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "../..");
const require = createRequire(join(webRoot, "package.json"));
const sharp = require("sharp");

const N = 1024;
const ZOOM = 3;
const TILE = 256;
const WORLD_METERS = 12427;
const CELL_M = WORLD_METERS / N;
const OUT_DIR = join(webRoot, "public/map-heights");
const previewDir = process.argv.includes("--preview") ? process.argv[process.argv.indexOf("--preview") + 1] : null;

async function stitch(style) {
  const n = 2 ** ZOOM;
  const composites = [];
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      const file = join(webRoot, "public/map-tiles", style, String(ZOOM), String(x), `${y}.jpg`);
      if (!existsSync(file)) throw new Error(`missing tile ${file}`);
      composites.push({ input: file, left: x * TILE, top: y * TILE });
    }
  }
  const full = await sharp({ create: { width: n * TILE, height: n * TILE, channels: 3, background: "#000" } })
    .composite(composites)
    .png()
    .toBuffer();
  const { data } = await sharp(full).resize(N, N, { kernel: "lanczos3" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return data;
}

function gaussianKernel(sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  return kernel;
}

function blur(src, sigma) {
  const kernel = gaussianKernel(sigma);
  const radius = (kernel.length - 1) / 2;
  const tmp = new Float32Array(N * N);
  const out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = Math.min(N - 1, Math.max(0, x + k));
        acc += src[y * N + xx] * kernel[k + radius];
      }
      tmp[y * N + x] = acc;
    }
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = Math.min(N - 1, Math.max(0, y + k));
        acc += tmp[yy * N + x] * kernel[k + radius];
      }
      out[y * N + x] = acc;
    }
  }
  return out;
}

// Felzenszwalb squared euclidean distance transform; input is 1 where the distance is measured to.
function distanceTo(targets) {
  const INF = 1e12;
  const f = new Float32Array(N * N);
  for (let i = 0; i < f.length; i++) f[i] = targets[i] ? 0 : INF;
  const d = new Float32Array(Math.max(N, 2));
  const v = new Int32Array(N);
  const z = new Float32Array(N + 1);
  const pass = (get, set) => {
    for (let line = 0; line < N; line++) {
      let k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (let q = 1; q < N; q++) {
        let s;
        do {
          const p = v[k];
          s = (get(line, q) + q * q - (get(line, p) + p * p)) / (2 * q - 2 * p);
          if (s <= z[k]) k--;
          else break;
        } while (k >= 0);
        if (k < 0) {
          k = 0;
          v[0] = q;
          z[0] = -INF;
          z[1] = INF;
          continue;
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < N; q++) {
        while (z[k + 1] < q) k++;
        d[q] = (q - v[k]) * (q - v[k]) + get(line, v[k]);
      }
      for (let q = 0; q < N; q++) set(line, q, d[q]);
    }
  };
  pass((line, q) => f[q * N + line], (line, q, value) => (f[q * N + line] = value));
  pass((line, q) => f[line * N + q], (line, q, value) => (f[line * N + q] = value));
  const out = new Float32Array(N * N);
  for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(f[i]);
  return out;
}

console.log("stitching tiles ...");
const [sat, atlas] = await Promise.all([stitch("satelite"), stitch("atlas")]);

const water = new Uint8Array(N * N);
const urban = new Float32Array(N * N);
const lum = new Float32Array(N * N);
for (let i = 0; i < N * N; i++) {
  const r = atlas[i * 3];
  const g = atlas[i * 3 + 1];
  const b = atlas[i * 3 + 2];
  water[i] = b - r > 35 && b >= g - 5 ? 1 : 0;
  const sat0 = Math.max(r, g, b) - Math.min(r, g, b);
  urban[i] = !water[i] && sat0 < 26 && r > 150 ? 1 : 0;
  lum[i] = (0.299 * sat[i * 3] + 0.587 * sat[i * 3 + 1] + 0.114 * sat[i * 3 + 2]) / 255;
}

const land = new Uint8Array(N * N);
for (let i = 0; i < N * N; i++) land[i] = water[i] ? 0 : 1;
const landSoft = blur(Float32Array.from(land), 1.2);
const urbanSoft = blur(urban, 6);

const coastCells = distanceTo(water);
const waterCells = distanceTo(land);

const mean = blur(lum, 3);
const sq = new Float32Array(N * N);
for (let i = 0; i < sq.length; i++) sq[i] = lum[i] * lum[i];
const meanSq = blur(sq, 3);
const local = new Float32Array(N * N);
for (let i = 0; i < local.length; i++) local[i] = Math.sqrt(Math.max(0, meanSq[i] - mean[i] * mean[i]));
const rugged = blur(local, 16);

// Rank-normalise the ruggedness over the rural land so the share of tall terrain is a decision, not
// an accident of image contrast: the median stays low, only the top tenth becomes real mountains.
const ruralIndex = [];
for (let i = 0; i < N * N; i++) if (land[i] && urbanSoft[i] < 0.5) ruralIndex.push(i);
ruralIndex.sort((a, b) => rugged[a] - rugged[b]);
const ruggedRank = new Float32Array(N * N);
for (let k = 0; k < ruralIndex.length; k++) ruggedRank[ruralIndex[k]] = k / (ruralIndex.length - 1);
// Dark ground in the satellite image goes with rock and forested slopes, bright with sand and flat
// desert, so darkness counts alongside contrast.
const darkness = blur(lum, 18);
const darkOrder = [...ruralIndex].sort((a, b) => darkness[b] - darkness[a]);
const darkRank = new Float32Array(N * N);
for (let k = 0; k < darkOrder.length; k++) darkRank[darkOrder[k]] = k / (darkOrder.length - 1);
const mix = new Float32Array(N * N);
for (let i = 0; i < N * N; i++) mix[i] = ruggedRank[i] * 0.6 + darkRank[i] * 0.4;
const ruggedRankSoft = blur(mix, 3);

// Roads are bright thin lines in the atlas. Left in, they show up as ridges, so their pixels take the
// surrounding brightness before the band is built.
const roadRaw = new Float32Array(N * N);
for (let i = 0; i < N * N; i++) roadRaw[i] = urban[i] && urbanSoft[i] < 0.5 ? 1 : 0;
const roadSoft = blur(roadRaw, 1.1);
const lumNeighbourhood = blur(lum, 5);
for (let i = 0; i < N * N; i++) {
  if (roadSoft[i] > 0.12) lum[i] = lumNeighbourhood[i];
}

const bandFine = blur(lum, 2.2);
const bandCoarse = blur(lum, 16);
const band = new Float32Array(N * N);
for (let i = 0; i < band.length; i++) band[i] = bandFine[i] - bandCoarse[i];
let bandSq = 0;
let bandCount = 0;
for (let i = 0; i < band.length; i += 3) {
  if (land[i]) {
    bandSq += band[i] * band[i];
    bandCount++;
  }
}
const bandStd = Math.sqrt(bandSq / bandCount);

const height = new Float32Array(N * N);
for (let i = 0; i < N * N; i++) {
  const rank = Math.min(1, Math.max(0, ruggedRankSoft[i]));
  const inland = (1 - Math.exp(-(coastCells[i] * CELL_M) / 2200)) * 80;
  const mountains = 740 * Math.pow(rank, 2.8);
  let z = inland + mountains * Math.min(1, coastCells[i] / 10 + 0.15);
  z = z * (1 - urbanSoft[i]) + (14 + inland * 0.15) * urbanSoft[i];
  const detail = (band[i] / bandStd) * 26 * Math.min(1, 0.2 + rank * 1.2) * (1 - urbanSoft[i]);
  z += detail;
  z = Math.max(0.8, z);
  const shelf = -Math.min(45, 2 + waterCells[i] * CELL_M * 0.02);
  height[i] = land[i] ? z * Math.min(1, landSoft[i] * 1.4) + 0.8 * (1 - Math.min(1, landSoft[i] * 1.4)) : shelf;
}

const smooth = blur(height, 0.9);
for (let i = 0; i < N * N; i++) height[i] = land[i] ? Math.max(0.6, smooth[i]) : Math.min(-0.5, smooth[i]);

let zMin = Infinity;
let zMax = -Infinity;
for (const value of height) {
  if (value < zMin) zMin = value;
  if (value > zMax) zMax = value;
}
const packed = new Uint16Array(N * N);
for (let i = 0; i < N * N; i++) packed[i] = Math.round(((height[i] - zMin) / (zMax - zMin)) * 65535);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "heights.bin"), Buffer.from(packed.buffer));
writeFileSync(
  join(OUT_DIR, "heights.json"),
  JSON.stringify({ width: N, height: N, minZ: Number(zMin.toFixed(2)), maxZ: Number(zMax.toFixed(2)), source: "estimated" }, null, 2) + "\n"
);
console.log(`heights.bin written, ${zMin.toFixed(1)} m .. ${zMax.toFixed(1)} m`);

if (previewDir) {
  mkdirSync(previewDir, { recursive: true });
  const shade = Buffer.alloc(N * N * 3);
  const relief = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const hx = height[y * N + Math.min(N - 1, x + 1)] - height[y * N + Math.max(0, x - 1)];
      const hy = height[Math.min(N - 1, y + 1) * N + x] - height[Math.max(0, y - 1) * N + x];
      const nx = -hx / (2 * CELL_M);
      const ny = -hy / (2 * CELL_M);
      const lit = Math.max(0, (-nx * 0.5 - ny * 0.5 + 0.7) / Math.sqrt(nx * nx + ny * ny + 1));
      const v = land[i] ? Math.round(60 + lit * 190) : 40;
      shade[i * 3] = shade[i * 3 + 1] = shade[i * 3 + 2] = v;
      const t = Math.round(Math.min(1, Math.max(0, height[i] / 700)) * 255);
      relief[i * 3] = land[i] ? t : 0;
      relief[i * 3 + 1] = land[i] ? t : 40;
      relief[i * 3 + 2] = land[i] ? t : 120;
    }
  }
  await sharp(shade, { raw: { width: N, height: N, channels: 3 } }).png().toFile(join(previewDir, "hillshade.png"));
  await sharp(relief, { raw: { width: N, height: N, channels: 3 } }).png().toFile(join(previewDir, "relief.png"));
  const waterRaw = Buffer.alloc(N * N);
  for (let i = 0; i < N * N; i++) waterRaw[i] = water[i] ? 255 : urban[i] ? 128 : 0;
  await sharp(waterRaw, { raw: { width: N, height: N, channels: 1 } }).png().toFile(join(previewDir, "masks.png"));
  console.log("previews written to", previewDir);
}
