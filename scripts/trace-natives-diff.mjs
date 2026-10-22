#!/usr/bin/env node
// Whole-program equivalence check for client.lua refactors that must not change behaviour (hoisting a
// native reference, reordering reads, slicing a burst): boots both files in the bench runtime with the
// same seed and compares every native call in order (thread, name, arguments).
//
//   node scripts/trace-natives-diff.mjs <a.lua|git:REV> <b.lua|git:REV> [--seconds 90] [--seed 7]
//   node scripts/trace-natives-diff.mjs git:HEAD Wails/stuff/client/client.lua
//
// Identical traces exit 0. Otherwise it prints the first divergence and the per-(thread, native) call
// count differences, which is also how an intended change (one native read less) is made visible.
// The bench Lua is built with a fixed string-hash seed (scripts/bench/runtime-setup.mjs), so two runs
// of the same file are byte-identical; without that the order of pairs() would differ per process.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cacheDir, prepareLuaRuntime, root, run } from "./bench/runtime-setup.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const positional = args.filter((arg, index) => !arg.startsWith("--") && !(index > 0 && args[index - 1].startsWith("--")));
if (positional.length !== 2) {
  console.error("usage: node scripts/trace-natives-diff.mjs <a.lua|git:REV> <b.lua|git:REV> [--seconds 90] [--seed 7]");
  process.exit(2);
}
const seconds = option("--seconds", "90");
const seed = option("--seed", "7");

const { luaBin, systemDir, cpath } = prepareLuaRuntime();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wails-trace-"));

function resolveSource(spec, label) {
  if (spec.startsWith("git:")) {
    const file = path.join(work, `${label}.lua`);
    fs.writeFileSync(file, run("git", ["-C", root, "show", `${spec.slice(4)}:Wails/stuff/client/client.lua`]));
    return file;
  }
  return path.resolve(spec);
}

function trace(spec, label) {
  const clientFile = resolveSource(spec, label);
  const out = path.join(work, `${label}.trace`);
  const result = spawnSync(luaBin, [path.join(root, "scripts", "bench", "client-runtime", "harness.lua"), clientFile, seconds, "all"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: {
      ...process.env,
      LUA_CPATH: cpath,
      BENCH_SYSTEM_DIR: systemDir,
      BENCH_DATA_DIR: path.join(cacheDir, "data"),
      BENCH_HOOK: "0",
      BENCH_SEED: seed,
      BENCH_TRACE_NATIVES: out,
    },
  });
  if (result.status !== 0) throw new Error(`${spec}: harness failed\n${result.stderr}`);
  return fs.readFileSync(out, "utf8").split("\n").filter(Boolean);
}

const a = trace(positional[0], "a");
const b = trace(positional[1], "b");

let divergence = -1;
for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
  if (a[i] !== b[i]) { divergence = i; break; }
}
if (divergence < 0 && a.length === b.length) {
  console.log(`IDENTICAL: ${a.length} native calls over ${seconds}s (seed ${seed})`);
  process.exit(0);
}
if (divergence < 0) divergence = Math.min(a.length, b.length);
console.log(`DIFFERENT: ${a.length} vs ${b.length} native calls, first divergence at call ${divergence + 1}`);
for (let i = Math.max(0, divergence - 2); i < Math.min(divergence + 3, Math.max(a.length, b.length)); i += 1) {
  console.log(`  ${i === divergence ? ">" : " "} a: ${(a[i] ?? "(end)").slice(0, 150)}`);
  console.log(`  ${i === divergence ? ">" : " "} b: ${(b[i] ?? "(end)").slice(0, 150)}`);
}
const count = (lines) => {
  const map = new Map();
  for (const line of lines) {
    const [thread, name] = line.split("|");
    const key = `${thread} ${name}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
};
const ca = count(a);
const cb = count(b);
const rows = [...new Set([...ca.keys(), ...cb.keys()])]
  .map((key) => [key, ca.get(key) ?? 0, cb.get(key) ?? 0])
  .filter(([, x, y]) => x !== y)
  .sort((p, q) => Math.abs(q[2] - q[1]) - Math.abs(p[2] - p[1]));
console.log(`\ncall count differences (${rows.length} thread/native pairs, a -> b):`);
for (const [key, x, y] of rows.slice(0, 25)) console.log(`  ${key.padEnd(64)} ${String(x).padStart(6)} -> ${String(y).padStart(6)}`);
process.exit(1);
