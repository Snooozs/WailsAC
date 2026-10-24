#!/usr/bin/env node
// Whole-file equivalence check for shared.lua refactors that must not change behaviour: runs two
// versions of the client branch in the real Lua 5.4 that bench:client builds (real debug.getinfo,
// real tail calls and stripped chunks, which fengari does not give) through a scenario matrix and
// compares every call that reaches an export of Wails, with its arguments, scenario by scenario.
//
//   node scripts/diff-shared-real-lua.mjs <a.lua|git:REV> <b.lua|git:REV> [--mode plain|hostile] [--side client|server]
//   node scripts/diff-shared-real-lua.mjs git:f879692 Wails/stuff/shared/shared.lua
//
// Identical output exits 0, otherwise the first differing scenario is printed. Not part of
// test:security: the baseline is a moving revision, the check is for the round that changes shared.lua.
// `hostile` replaces debug.getinfo with a version that bends some fields before shared.lua loads.
// `--side server` runs the server branch instead (protected net events, signatures, convar/HTTP gates).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareLuaRuntime, root, run } from "./bench/runtime-setup.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};
const positional = args.filter((arg, index) => !arg.startsWith("--") && !(index > 0 && args[index - 1].startsWith("--")));
if (positional.length !== 2) {
  console.error("usage: node scripts/diff-shared-real-lua.mjs <a.lua|git:REV> <b.lua|git:REV> [--mode plain|hostile] [--side client|server]");
  process.exit(2);
}
const mode = option("--mode", "plain");
const side = option("--side", "client");
const { luaBin } = prepareLuaRuntime();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wails-shared-diff-"));
const driver = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  side === "server" ? "diff-shared-real-lua-server-driver.lua" : "diff-shared-real-lua-driver.lua",
);

function resolveSource(spec, label) {
  if (spec.startsWith("git:")) {
    const file = path.join(work, `${label}.lua`);
    fs.writeFileSync(file, run("git", ["-C", root, "show", `${spec.slice(4)}:Wails/stuff/shared/shared.lua`]));
    return file;
  }
  return path.resolve(spec);
}

function execute(file) {
  const result = spawnSync(luaBin, [driver, file, mode], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) {
    console.error(`driver failed for ${file}:\n${result.stderr}`);
    process.exit(2);
  }
  return result.stdout;
}

const a = execute(resolveSource(positional[0], "a"));
const b = execute(resolveSource(positional[1], "b"));
const scenarios = (text) => text.trim().split(/\n(?=[^ ])/);
const left = scenarios(a);
const right = scenarios(b);
let differing = 0;
for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
  if (left[index] === right[index]) continue;
  differing += 1;
  if (differing <= 5) console.log(`--- scenario ${index + 1}\nA: ${left[index]}\nB: ${right[index]}`);
}
const reports = left.reduce((count, scenario) => count + scenario.split("\n").length - 1, 0);
if (differing > 0) {
  console.log(`${differing} of ${Math.max(left.length, right.length)} scenarios differ`);
  process.exit(1);
}
console.log(`identical: ${left.length} scenarios, ${reports} logged calls (${side}, ${mode})`);
