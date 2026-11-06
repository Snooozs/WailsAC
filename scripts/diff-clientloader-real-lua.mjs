#!/usr/bin/env node
// Whole-file equivalence check for clientloader.lua refactors/obfuscation that must not change
// behaviour: runs the fixed scenario set in diff-clientloader-real-lua-driver.lua against two
// versions of the file in the real Lua 5.4 that bench:client builds, and compares every
// TriggerEvent/export/print call each one made, scenario by scenario.
//
//   node scripts/diff-clientloader-real-lua.mjs <a.lua|git:REV> <b.lua|git:REV> [--mode plain|hostile]
//   node scripts/diff-clientloader-real-lua.mjs git:f879692 Wails/stuff/clientloader/clientloader.lua
//
// `hostile` bends debug.getinfo before clientloader.lua loads (same shapes as
// diff-shared-real-lua.mjs's hostile mode) to exercise the obfuscator's own anti-hook fingerprint on
// the obfuscated side; clientloader.lua itself never calls debug.getinfo.
//
// Identical output exits 0, otherwise the differing scenarios are printed (capped; the final count
// is always accurate). Not part of test:security on its own: used by test-shared-obfuscated.mjs-style
// checks for whichever build actually obfuscates clientloader.lua.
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
const mode = option("--mode", "plain");
if (positional.length !== 2) {
  console.error("usage: node scripts/diff-clientloader-real-lua.mjs <a.lua|git:REV> <b.lua|git:REV> [--mode plain|hostile]");
  process.exit(2);
}
const { luaBin } = prepareLuaRuntime();
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wails-clientloader-diff-"));
const driver = path.join(path.dirname(fileURLToPath(import.meta.url)), "diff-clientloader-real-lua-driver.lua");

function resolveSource(spec, label) {
  if (spec.startsWith("git:")) {
    const file = path.join(work, `${label}.lua`);
    fs.writeFileSync(file, run("git", ["-C", root, "show", `${spec.slice(4)}:Wails/stuff/clientloader/clientloader.lua`]));
    return file;
  }
  return path.resolve(spec);
}

function execute(file) {
  // The driver writes its scenario log to stderr, not stdout: `print` is deliberately left as the
  // real, untouched global (see the driver's own header comment — replacing it trips the
  // obfuscator's anti-hook fingerprint and corrupts every decrypted string, a false alarm from the
  // test rig rather than a real divergence), and its output is captured separately via
  // `io.output()` redirection, not by hooking the function.
  const result = spawnSync(luaBin, [driver, file, mode], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    console.error(`driver failed for ${file}:\n${result.stderr}`);
    process.exit(2);
  }
  return result.stderr;
}

try {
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
  const calls = left.reduce((count, scenario) => count + scenario.split("\n").length - 1, 0);
  if (differing > 0) {
    console.log(`${differing} of ${Math.max(left.length, right.length)} scenarios differ`);
    process.exitCode = 1;
  } else {
    console.log(`identical: ${left.length} scenarios, ${calls} logged calls (${mode})`);
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
