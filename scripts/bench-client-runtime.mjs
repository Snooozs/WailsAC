// Client runtime bench: boots Wails/stuff/client/client.lua in an emulated FiveM client Lua runtime
// and reports CPU time and VM instructions per thread (see scripts/bench/client-runtime/harness.lua
// for what is emulated and what is not).
//
//   npm run bench:client                       measure the working tree
//   npm run bench:client -- --compare HEAD~3   same, plus the client.lua of another revision
//   npm run bench:client -- --seconds 90       longer run (30s warmup is always discarded)
//
// Needs curl, tar, make and a C compiler. Lua 5.4.7 and Cfx's scheduler.lua, natives_loader.lua and
// deferred.lua are fetched once into node_modules/.cache/wails-bench-client; none of them is
// committed. The Cfx files come from citizenfx/fivem master and are only checked against the hashes
// they had when the harness was written - a mismatch is a warning, because a newer scheduler can
// legitimately need a harness update rather than being wrong.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const harnessDir = path.join(root, "scripts", "bench", "client-runtime");
const cacheDir = path.join(root, "node_modules", ".cache", "wails-bench-client");
fs.mkdirSync(cacheDir, { recursive: true });

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}
const seconds = Number(option("--seconds", "60"));
const compareRev = option("--compare", null);
const profile = option("--profile", "all");

const LUA_VERSION = "5.4.7";
const LUA_SHA256 = "9fbf5e28ef86c69858f6d3d34eccc32e911c1a28b4120ff3e84aaa70cfbf1e30";
const CFX_BASE = "https://raw.githubusercontent.com/citizenfx/fivem/master/data/shared/citizen/scripting/lua/";
const CFX_FILES = {
  "scheduler.lua": "edd102feb7db9793c88d027f742219f892a4f0fa02ea6925da4605b0deeb0677",
  "natives_loader.lua": "99839961dbea0ee29c54924f9931842efd9723bada5e9bd5971af9578f3adebf",
  "deferred.lua": "374d1d8104267a4d102df22f9a0a7d2d441a23f77142df2ee4ebdb51268de8d7",
};

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const run = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024, ...opts });

function fetchOnce(url, target) {
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return;
  run("curl", ["-sSfL", "-m", "60", "-o", target, url]);
}

// Lua 5.4 interpreter (linux target: no readline needed).
const luaTar = path.join(cacheDir, `lua-${LUA_VERSION}.tar.gz`);
fetchOnce(`https://www.lua.org/ftp/lua-${LUA_VERSION}.tar.gz`, luaTar);
if (sha256(luaTar) !== LUA_SHA256) throw new Error(`lua-${LUA_VERSION}.tar.gz hash mismatch`);
const luaSrc = path.join(cacheDir, `lua-${LUA_VERSION}`, "src");
const luaBin = path.join(luaSrc, "lua");
if (!fs.existsSync(luaBin)) {
  run("tar", ["xzf", luaTar, "-C", cacheDir]);
  run("make", ["-C", path.join(cacheDir, `lua-${LUA_VERSION}`), "linux"], { stdio: "ignore" });
}

// fxc.so: genuine C closures for the host primitives client.lua's bootstrap requires to be C.
const fxcSo = path.join(cacheDir, "fxc.so");
const fxcSrc = path.join(harnessDir, "fxc.c");
if (!fs.existsSync(fxcSo) || fs.statSync(fxcSo).mtimeMs < fs.statSync(fxcSrc).mtimeMs) {
  run("cc", ["-O2", "-shared", "-fPIC", `-I${luaSrc}`, "-o", fxcSo, fxcSrc]);
}

// Cfx system files.
const systemDir = path.join(cacheDir, "cfx");
fs.mkdirSync(systemDir, { recursive: true });
for (const [name, expected] of Object.entries(CFX_FILES)) {
  const target = path.join(systemDir, name);
  fetchOnce(CFX_BASE + name, target);
  if (sha256(target) !== expected) {
    console.warn(`warning: ${name} differs from the version the harness was written against`);
  }
}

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
      LUA_CPATH: path.join(cacheDir, "?.so"),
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
