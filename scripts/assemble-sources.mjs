// Assembles the fused client.lua / server.lua from their per-part source files.
//
// The client and server chunks must stay a single fused Lua file (the invoker
// has to run first, before any global can be reassigned -- see AGENTS.md "Fusion
// Client/Server"). So they are maintained as ordered byte-exact slices under
// src/client/ and src/server/, and this script concatenates them back into the
// files the resource, the tests and fxmanifest actually load:
//
//   src/client/NN-*.lua  --cat-->  Wails/stuff/client/client.lua
//   src/server/NN-*.lua  --cat-->  Wails/stuff/server/server.lua
//
// Concatenation is raw bytes in numeric-prefix order with NO separator inserted,
// so the result is byte-identical to the original fused file. Lexical scoping
// across parts is preserved because the output is one chunk, not modules.
//
// Usage:
//   node scripts/assemble-sources.mjs          write the fused files from parts
//   node scripts/assemble-sources.mjs --check   verify the fused files match the
//                                                parts; exit 1 on drift (CI guard)
//
// WORKFLOW: edit the part files under src/, never the fused files directly, then
// run `npm run assemble` (or `npm run build:resource`, which assembles first).
// `npm run test:security` runs --check and fails if the two ever drift apart.

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TARGETS = [
  { src: "src/client", out: "Wails/stuff/client/client.lua" },
  { src: "src/server", out: "Wails/stuff/server/server.lua" },
];

const numPrefix = (name) => {
  const m = /^(\d+)/.exec(name);
  return m ? Number(m[1]) : Number.POSITIVE_INFINITY;
};

function partFiles(srcDir) {
  const dir = path.join(root, srcDir);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".lua"))
    .sort((a, b) => numPrefix(a) - numPrefix(b) || a.localeCompare(b));
  if (files.length === 0) throw new Error(`no .lua parts in ${srcDir}`);
  // reject duplicate / missing numeric prefixes so order is always unambiguous
  const seen = new Set();
  files.forEach((f, i) => {
    const n = numPrefix(f);
    if (!Number.isFinite(n)) throw new Error(`part without numeric prefix: ${srcDir}/${f}`);
    if (seen.has(n)) throw new Error(`duplicate part index ${n} in ${srcDir}`);
    seen.add(n);
    if (n !== i) throw new Error(`part index gap in ${srcDir}: expected ${i}, got ${n} (${f})`);
  });
  return files.map((f) => path.join(dir, f));
}

function assembled(srcDir) {
  return Buffer.concat(partFiles(srcDir).map((p) => fs.readFileSync(p)));
}

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

const check = process.argv.includes("--check");
let drift = false;

for (const { src, out } of TARGETS) {
  const built = assembled(src);
  const outPath = path.join(root, out);
  if (check) {
    const current = fs.existsSync(outPath) ? fs.readFileSync(outPath) : Buffer.alloc(0);
    if (built.equals(current)) {
      console.log(`OK    ${out}  sha256=${sha(built).slice(0, 16)}  (${built.length} bytes, ${partFiles(src).length} parts)`);
    } else {
      drift = true;
      console.error(`DRIFT ${out}`);
      console.error(`  parts  sha256=${sha(built)} (${built.length} bytes)`);
      console.error(`  file   sha256=${sha(current)} (${current.length} bytes)`);
      console.error(`  -> run "npm run assemble" after editing the ${src} parts (never edit ${out} directly).`);
    }
  } else {
    fs.writeFileSync(outPath, built);
    console.log(`wrote ${out}  sha256=${sha(built).slice(0, 16)}  (${built.length} bytes, ${partFiles(src).length} parts)`);
  }
}

if (check && drift) process.exit(1);
