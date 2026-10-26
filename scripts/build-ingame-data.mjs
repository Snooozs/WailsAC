// Regenerates the data block of the in-game admin panel in Wails/web/ui.js: weapon and vehicle names
// by model hash (the same lists the Panel uses) and the country outlines its globe draws. The NUI page
// cannot fetch them at runtime: its CSP only lets it load images from wailsac.eu, and the Panel serves
// no CORS headers for scripts or JSON.
//   node scripts/build-ingame-data.mjs          rewrite the block
//   node scripts/build-ingame-data.mjs --check  fail if the block is out of date
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const uiPath = path.join(root, "Wails/web/ui.js");
const web = path.join(root, "Panel/apps/web");
const START = "  // === WAILS INGAME DATA START (scripts/build-ingame-data.mjs) ===";
const END = "  // === WAILS INGAME DATA END ===";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

// Same wording as formatGtaModelName in Panel/apps/web/lib/gta-model-lookup.ts.
function modelName(raw) {
  return raw.replace(/^WEAPON_/i, "").replace(/[_-]+/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function modelTable(file) {
  const entries = Object.entries(readJson(path.join(web, "lib/gta-models-data", file)));
  const seen = new Set();
  const parts = [];
  for (const [name, hash] of entries) {
    const unsigned = Number(hash) >>> 0;
    if (seen.has(unsigned)) continue;
    seen.add(unsigned);
    const label = modelName(name);
    if (/[|:]/.test(label)) throw new Error(`model name contains a separator: ${name}`);
    parts.push(`${unsigned.toString(36)}:${label}`);
  }
  return parts.join("|");
}

function varint(value, out) {
  let v = value;
  while (v >= 32) {
    out.push(ALPHABET[(v & 31) | 32]);
    v = Math.floor(v / 32);
  }
  out.push(ALPHABET[v]);
}

const zigzag = (n) => (n >= 0 ? n * 2 : -n * 2 - 1);

function encodeRing(ring) {
  const out = [];
  let lastLon = 0;
  let lastLat = 0;
  let first = true;
  for (const [lon, lat] of ring) {
    const qLon = Math.round(lon * 10);
    const qLat = Math.round(lat * 10);
    if (!first && qLon === lastLon && qLat === lastLat) continue;
    varint(zigzag(qLon - lastLon), out);
    varint(zigzag(qLat - lastLat), out);
    lastLon = qLon;
    lastLat = qLat;
    first = false;
  }
  return out.join("");
}

function countryTable() {
  const geo = readJson(path.join(web, "public/globe/countries.geojson"));
  return geo.features.map((feature) => {
    const { iso, name } = feature.properties;
    if (typeof iso !== "string" || !/^[A-Z]{2}$/.test(iso)) return null;
    if (/[|;~]/.test(name)) throw new Error(`country name contains a separator: ${name}`);
    const polygons = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    const rings = polygons.flatMap((polygon) => polygon.map(encodeRing)).filter((ring) => ring.length >= 6);
    return `${iso}|${name}|${rings.join(";")}`;
  }).filter(Boolean).join("~");
}

const source = readFileSync(uiPath, "utf8");
// A Windows checkout with core.autocrlf has CRLF; the block keeps whatever the file uses.
const eol = source.includes("\r\n") ? "\r\n" : "\n";
const block = [
  START,
  "  // Generated, do not edit by hand. Weapons/vehicles: base36 model hash and name. Countries: ISO",
  "  // code, name and rings of zigzag varint deltas of 0.1-degree longitude/latitude.",
  `  const WIG_WEAPONS = ${JSON.stringify(modelTable("weapons.json"))};`,
  `  const WIG_VEHICLES = ${JSON.stringify(modelTable("vehicles.json"))};`,
  `  const WIG_COUNTRIES = ${JSON.stringify(countryTable())};`,
  END,
].join(eol);

const start = source.indexOf(START);
const end = source.indexOf(END);
if (start < 0 || end < start) throw new Error("in-game data markers are missing in Wails/web/ui.js");
const next = source.slice(0, start) + block + source.slice(end + END.length);
if (process.argv.includes("--check")) {
  if (next !== source) {
    console.error("Wails/web/ui.js in-game data block is out of date: run node scripts/build-ingame-data.mjs");
    process.exit(1);
  }
  console.log("In-game data block: up to date");
} else {
  writeFileSync(uiPath, next);
  console.log(`In-game data block written (${(block.length / 1024).toFixed(1)} KiB)`);
}
