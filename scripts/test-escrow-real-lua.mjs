// Escrowed Lua is stripped bytecode: every frame reports source "=?", currentline -1 and a real
// linedefined (measured on a live client and server, test/escrow_probe). fengari cannot dump or load
// bytecode, so the Escrow vector in test-shared-installer.mjs has to fake the chunk name; this one
// runs the shipped shared.lua in the real Lua 5.4 that bench:client builds and loads a *stripped*
// binary chunk, which is exactly that shape. The driver runs in a coroutine under the Cfx scheduler's
// chunk name, like an event handler or thread does. Skipped (not failed) when that Lua is not built.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const luaDir = path.join(root, "node_modules", ".cache", "wails-bench-client");
const luaBin = fs.existsSync(luaDir)
  ? fs.readdirSync(luaDir).map((name) => path.join(luaDir, name, "src", process.platform === "win32" ? "lua.exe" : "lua"))
      .find((candidate) => fs.existsSync(candidate))
  : undefined;
if (!luaBin) {
  console.log("Escrow real-Lua vector: SKIPPED (run `npm run bench:client` once to build Lua 5.4)");
  process.exit(0);
}

const run = (mode) => {
  const result = spawnSync(luaBin, [
    path.join(root, "scripts", "escrow-real-lua-driver.lua"),
    path.join(root, "Wails", "stuff", "shared", "shared.lua"),
    mode,
  ], { encoding: "utf8" });
  assert.equal(result.status, 0, `driver must run: ${result.stderr}`);
  const lines = result.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], "stripped frame: source==? currentline=-1",
    "the driver must really produce an escrow-shaped frame");
  return lines[1].split(";");
};

assert.deepEqual(run("marked"), [
  "escrowedNative=clean",
  "escrowedFunction=clean",
  "escrowedThread=clean",
  "injected=CreateVehicle/injected",
  "serverEvent=clean",
  "bridge=esx:ping|?escrow|1",
], "stripped escrow frames in a marked resource are accounted for and carry the placeholder callsite");
assert.deepEqual(run("unmarked"), [
  "escrowedNative=CreateVehicle/injected",
  "escrowedFunction=CreateVehicle/injected",
  "escrowedThread=CreateThread/injected",
  "injected=CreateVehicle/injected",
  "serverEvent=TriggerServerEvent/nil",
  "bridge=none",
], "the same frames in an unmarked resource stay unexplained");
console.log("Escrow real-Lua vector: PASS (stripped bytecode, source \"=?\", currentline -1; marked and unmarked)");
