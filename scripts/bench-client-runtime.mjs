// Client runtime bench: boots Wails/stuff/client/client.lua in an emulated FiveM client Lua runtime
// and reports CPU time and VM instructions per thread (see scripts/bench/client-runtime/harness.lua
// for what is emulated and what is not).
//
//   npm run bench:client                       measure the working tree
//   npm run bench:client -- --compare HEAD~3   same, plus the client.lua of another revision
//   npm run bench:client -- --seconds 90       longer run (30s warmup is always discarded)
//
// Needs curl, tar, make and a C compiler; scripts/bench/runtime-setup.mjs fetches Lua 5.4.7 and
// Cfx's scheduler.lua, natives_loader.lua and deferred.lua once into
// node_modules/.cache/wails-bench-client. None of them is committed.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cacheDir, prepareLuaRuntime, root, run } from "./bench/runtime-setup.mjs";

const harnessDir = path.join(root, "scripts", "bench", "client-runtime");

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}
const seconds = Number(option("--seconds", "60"));
const compareRev = option("--compare", null);
const profile = option("--profile", "all");

const { luaBin, systemDir, cpath } = prepareLuaRuntime();

// Detection config (every Panel detection key) and the default legacy policy, both straight from
// the Panel types so the bench follows the real catalog.
const dataDir = path.join(cacheDir, "data");
fs.mkdirSync(dataDir, { recursive: true });
const types = fs.readFileSync(path.join(root, "Panel/packages/types/src/index.ts"), "utf8");
const groupsStart = types.indexOf("export const DETECTION_GROUPS");
const groupsEnd = types.indexOf("\n]", groupsStart);
if (groupsStart < 0 || groupsEnd < 0) throw new Error("DETECTION_GROUPS not found");
const keys = [...new Set([...types.slice(groupsStart, groupsEnd).matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]))]
  .filter((key) => /^[A-Z]/.test(key));
fs.writeFileSync(path.join(dataDir, "detection-keys.txt"), keys.join("\n"));
const policyModule = path.join(root, "Panel/packages/types/src/legacy-detection-policy.ts");
const policyLua = spawnSync(process.execPath, [
  "--experimental-strip-types",
  "--no-warnings",
  "--input-type=module",
  "-e",
  `
  const { DEFAULT_LEGACY_DETECTION_POLICY: P } = await import(${JSON.stringify("file://" + policyModule)});
  const lua = (v) => Array.isArray(v) ? "{" + v.map(lua).join(",") + "}"
    : typeof v === "string" ? JSON.stringify(v)
    : (typeof v === "number" || typeof v === "boolean") ? String(v)
    : (() => { throw new Error("unsupported " + typeof v); })();
  const body = Object.entries(P).map(([k, v]) => "    " + k + " = " + lua(v) + ",").join("\\n");
  process.stdout.write("return function(profile)\\n  return {\\n" + body + "\\n  }\\nend\\n");
  `,
], { encoding: "utf8" });
if (policyLua.status !== 0) throw new Error(policyLua.stderr || "legacy policy generation failed");
fs.writeFileSync(path.join(dataDir, "legacy-policy.lua"), policyLua.stdout);

function bench(clientFile, label) {
  const result = spawnSync(luaBin, [path.join(harnessDir, "harness.lua"), clientFile, String(seconds), profile], {
    encoding: "utf8",
    env: {
      ...process.env,
      LUA_CPATH: cpath,
      BENCH_SYSTEM_DIR: systemDir,
      BENCH_DATA_DIR: dataDir,
      BENCH_HOOK: process.env.BENCH_HOOK || "100",
    },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`${label}: harness failed\n${result.stderr}`);
  if (result.stderr.trim()) process.stderr.write(result.stderr);
  console.log(`\n=== ${label} ===`);
  process.stdout.write(result.stdout);
  const match = result.stdout.match(/CLASS instr\/s: virt=(\d+) jit=(\d+) novirt=(\d+)/);
  return match ? { virt: Number(match[1]), jit: Number(match[2]), novirt: Number(match[3]) } : null;
}

const current = bench(path.join(root, "Wails/stuff/client/client.lua"), "working tree");
if (compareRev) {
  const other = path.join(cacheDir, "client-compare.lua");
  fs.writeFileSync(other, run("git", ["-C", root, "show", `${compareRev}:Wails/stuff/client/client.lua`]));
  const previous = bench(other, compareRev);
  if (current && previous) {
    const virtualized = (r) => r.virt + r.jit;
    const delta = (virtualized(current) - virtualized(previous)) / virtualized(previous);
    console.log(
      `\nvirtualized VM instructions/s: ${compareRev} ${virtualized(previous)} -> working tree ${virtualized(current)}`
      + ` (${(delta * 100).toFixed(1)}%)`,
    );
  }
}
