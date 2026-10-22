// Shared setup for the runtime benches (bench:client, bench:server): Lua 5.4.7, fxc.so and Cfx's
// scheduler.lua, natives_loader.lua and deferred.lua, all fetched or built once into
// node_modules/.cache/wails-bench-client. Nothing here is committed or shipped.
//
// Needs curl, tar, make and a C compiler. On Windows the compiler can be a w64devkit unpacked to
// node_modules/.cache/w64devkit (or BENCH_TOOLCHAIN=<its bin dir>); Lua is then built with
// `make mingw` and the host module as fxc.dll. The Cfx files come from citizenfx/fivem master and are
// only checked against the hashes they had when the harnesses were written - a mismatch is a
// warning, because a newer scheduler can legitimately need a harness update rather than be wrong.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const cacheDir = path.join(root, "node_modules", ".cache", "wails-bench-client");

const LUA_VERSION = "5.4.7";
const LUA_SHA256 = "9fbf5e28ef86c69858f6d3d34eccc32e911c1a28b4120ff3e84aaa70cfbf1e30";
const CFX_BASE = "https://raw.githubusercontent.com/citizenfx/fivem/master/data/shared/citizen/scripting/lua/";
const CFX_FILES = {
  "scheduler.lua": "edd102feb7db9793c88d027f742219f892a4f0fa02ea6925da4605b0deeb0677",
  "natives_loader.lua": "99839961dbea0ee29c54924f9931842efd9723bada5e9bd5971af9578f3adebf",
  "deferred.lua": "374d1d8104267a4d102df22f9a0a7d2d441a23f77142df2ee4ebdb51268de8d7",
};

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
export const run = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024, ...opts });

function fetchOnce(url, target) {
  if (fs.existsSync(target) && fs.statSync(target).size > 0) return;
  run("curl", ["-sSfL", "-m", "60", "-o", target, url]);
}

const windows = process.platform === "win32";

/** On Windows: puts a w64devkit (or BENCH_TOOLCHAIN) on PATH, so make, gcc and sh resolve. */
function windowsToolchain() {
  const bin = process.env.BENCH_TOOLCHAIN || path.join(root, "node_modules", ".cache", "w64devkit", "bin");
  if (!fs.existsSync(path.join(bin, "gcc.exe"))) {
    throw new Error(`no C toolchain: unpack w64devkit to ${path.dirname(bin)} or set BENCH_TOOLCHAIN`);
  }
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
}

/** Returns { luaBin, systemDir, cpath } after making sure everything is in the cache. */
export function prepareLuaRuntime() {
  fs.mkdirSync(cacheDir, { recursive: true });
  if (windows) windowsToolchain();

  // Lua 5.4 interpreter (linux target: no readline needed; mingw on Windows).
  const luaTar = path.join(cacheDir, `lua-${LUA_VERSION}.tar.gz`);
  fetchOnce(`https://www.lua.org/ftp/lua-${LUA_VERSION}.tar.gz`, luaTar);
  if (sha256(luaTar) !== LUA_SHA256) throw new Error(`lua-${LUA_VERSION}.tar.gz hash mismatch`);
  const luaSrc = path.join(cacheDir, `lua-${LUA_VERSION}`, "src");
  const luaBin = path.join(luaSrc, windows ? "lua.exe" : "lua");
  if (!fs.existsSync(luaBin)) {
    if (!fs.existsSync(path.join(luaSrc, "lapi.c"))) run("tar", ["xzf", luaTar, "-C", cacheDir]);
    // A fixed string-hash seed makes table iteration order, and with it the whole bench, reproducible
    // (scripts/trace-natives-diff.mjs compares two revisions call for call).
    const lstate = path.join(luaSrc, "lstate.c");
    const lstateText = fs.readFileSync(lstate, "utf8");
    if (!lstateText.includes("WAILS_BENCH_FIXED_SEED")) {
      fs.writeFileSync(lstate, `/* WAILS_BENCH_FIXED_SEED */\n#define luai_makeseed(L) 0u\n${lstateText}`);
    }
    run("make", ["-C", path.join(cacheDir, `lua-${LUA_VERSION}`), windows ? "mingw" : "linux"], { stdio: "ignore" });
  }

  // fxc: genuine C closures for the host primitives the bootstraps require to be C.
  const fxcLib = path.join(cacheDir, windows ? "fxc.dll" : "fxc.so");
  const fxcSrc = path.join(root, "scripts", "bench", "client-runtime", "fxc.c");
  if (!fs.existsSync(fxcLib) || fs.statSync(fxcLib).mtimeMs < fs.statSync(fxcSrc).mtimeMs) {
    run("cc", windows
      ? ["-O2", "-shared", `-I${luaSrc}`, "-o", fxcLib, fxcSrc, path.join(luaSrc, "lua54.dll")]
      : ["-O2", "-shared", "-fPIC", `-I${luaSrc}`, "-o", fxcLib, fxcSrc]);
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
  return { luaBin, systemDir, cpath: path.join(cacheDir, windows ? "?.dll" : "?.so") };
}
