// shared.lua and clientloader.lua are obfuscated with Wails Obfuscator (scripts/shared-obfuscation.mjs), but
// carry a disguised, Luraph-sounding banner instead of the tool's own real signature (WailsAC-only, since
// 2026-11-06 - see WAILS_OBFUSCATOR_BANNER's comment). Pins: the banner matches the Panel's release check for
// both paths, the real signature is actually gone (not just hidden), the disguise text never also satisfies
// Luraph's own stricter structural check, the build wires both files into the obfuscator (not Luraph) by
// default - clientloader.lua with its own, wider flag set (CLIENTLOADER_OBFUSCATOR_FLAGS) - and, when the
// obfuscator binary and the bench Lua runtime exist, each obfuscated file behaves exactly like its source in
// its own real-Lua scenario matrix (scripts/diff-shared-real-lua.mjs for shared.lua,
// scripts/diff-clientloader-real-lua.mjs for clientloader.lua). The VM presets must still break both matrices,
// so the default cannot be "upgraded" to them without this test noticing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENTLOADER_OBFUSCATOR_FLAGS,
  DEFAULT_OBFUSCATOR_FLAGS,
  WAILS_OBFUSCATOR_BANNER,
  defaultObfuscatorBin,
  inputForWailsObfuscator,
  obfuscateWithWailsObfuscator,
} from "./shared-obfuscation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n");

// 1. The banner matches the Panel's check literally, and the Panel accepts it for exactly these two paths.
const panelGate = read("Panel/packages/types/src/lua-obfuscation.ts");
const panelBanner = panelGate.match(/const WAILS_OBFUSCATOR_BANNER = "([^"]+)";/);
assert.ok(panelBanner, "could not read the Panel's Wails Obfuscator banner");
assert.equal(panelBanner[1], WAILS_OBFUSCATOR_BANNER, "the build's banner must equal the Panel's");
assert.match(panelGate, /export const WAILS_OBFUSCATED_PATHS: ReadonlySet<string> = new Set\(\[\s*"stuff\/shared\/shared\.lua",\s*"stuff\/clientloader\/clientloader\.lua",\s*\]\);/);
assert.match(read("Panel/apps/server/src/lib/release-obfuscation.ts"), /isWailsObfuscatedLua\(file\.path, source\)/);

// 2. The old Luraph-watermark-forging function never comes back (that function produced a structurally
// fake Luraph wrapper, not just banner text - a real regression risk). The banner TEXT alone is now
// deliberately Luraph-sounding (2026-11-06, see WAILS_OBFUSCATOR_BANNER's comment); what must still hold is
// that it never also gets the `return(`/`return setmetatable({` shape immediately after that would make
// isLuraphObfuscatedLua's stricter regex (Panel/packages/types/src/lua-obfuscation.ts) accept it too - only
// isWailsObfuscatedLua's path-scoped check may. Mirrors that regex literally so a change to either file is
// caught; section 6 below runs this against the real obfuscator output too, not just the bare constant.
const sharedBuildSource = read("scripts/shared-obfuscation.mjs");
assert.doesNotMatch(sharedBuildSource, /wrapWithLuraphWatermark/);
const LURAPH_OUTPUT_PREFIX = /^--\s*This file was protected using Luraph Obfuscator v\d+(?:\.\d+)*\s+\[https:\/\/lura\.ph\/\]\s+return\s*(?:setmetatable\s*)?\(\s*\{/;
assert.match(panelGate, /const LURAPH_OUTPUT_PREFIX = \/\^--/, "the copy of LURAPH_OUTPUT_PREFIX above has drifted from the Panel's actual regex - update both");
assert.doesNotMatch(`${WAILS_OBFUSCATOR_BANNER}\n\nlocal x=1`, LURAPH_OUTPUT_PREFIX, "the bare banner must not satisfy Luraph's stricter structural check on its own");

// 3. Neither file carries a Luraph attribute, macro or dev shim, so the obfuscator input is the source itself.
const FILES = {
  shared: { rel: "Wails/stuff/shared/shared.lua", driver: "diff-shared-real-lua.mjs" },
  clientloader: { rel: "Wails/stuff/clientloader/clientloader.lua", driver: "diff-clientloader-real-lua.mjs" },
};
for (const { rel } of Object.values(FILES)) {
  const source = read(rel);
  const input = inputForWailsObfuscator(source);
  assert.equal(input, source, `${rel}: input must equal source unchanged`);
  assert.doesNotMatch(source, /\bLPH_[A-Z_]+|\bPRESET\(|\bVM\(|ERROR_HANDLING|LPH DEV SHIM/, `${rel}: no Luraph attributes`);
}
assert.throws(() => inputForWailsObfuscator("LPH_ATTRIBUTES(PRESET(FAST))\nlocal x = 1"), /LPH_ reference is left/);

// 4. The build wires both files out of the manual list and into the obfuscator, with one combined opt-out,
// and clientloader.lua specifically gets the --rename-extended flags, not the shared.lua default.
const build = read("scripts/build-resource.mjs");
assert.match(build, /const LEGACY_LURAPH = process\.argv\.includes\("--legacy-luraph"\)/);
assert.match(build, /\.\.\.\(LEGACY_LURAPH \? \[SHARED_LUA_REL, CLIENTLOADER_LUA_REL\] : \[\]\)/);
assert.match(build, /if \(!LEGACY_LURAPH\) \{[\s\S]{0,800}\[CLIENTLOADER_LUA_REL, "clientloader\.lua", CLIENTLOADER_OBFUSCATOR_FLAGS\][\s\S]{0,400}obfuscateWithWailsObfuscator\(source, \{ bin, flags, label \}\)/);

// 5. The shipped presets: strings, volatile constants, minified to as few lines as the lexer allows; no pack,
// no VM. shared.lua stays without --rename (2026-11-05: confirmed to change 82/321 real-Lua server scenarios,
// including the plaintext_route honeypot going undetected — see shared-obfuscation.mjs for the evidence).
// clientloader.lua gets --rename on top (2026-11-06: confirmed clean for this file specifically through the
// same real-Lua matrix — see shared-obfuscation.mjs for that finding too).
assert.deepEqual(DEFAULT_OBFUSCATOR_FLAGS, ["--target", "fivem", "--encstr", "--volatile-consts", "--minify"]);
assert.ok(!DEFAULT_OBFUSCATOR_FLAGS.includes("--pack"), "--pack costs ~4.3 s per load; keep it out of the default");
assert.deepEqual(CLIENTLOADER_OBFUSCATOR_FLAGS, [...DEFAULT_OBFUSCATOR_FLAGS, "--rename"]);
for (const flags of [DEFAULT_OBFUSCATOR_FLAGS, CLIENTLOADER_OBFUSCATOR_FLAGS]) {
  for (const heavy of ["--vm", "--vm2", "--max", "--production", "--pack"]) {
    assert.ok(!flags.includes(heavy), `${heavy} costs seconds per load in every converted resource; keep it out of the shipped presets`);
  }
}

// 6. Behaviour in real Lua.
const bin = process.env.WAILS_OBFUSCATOR_BIN || defaultObfuscatorBin(root);
const luaCache = path.join(root, "node_modules", ".cache", "wails-bench-client");
if (!fs.existsSync(bin) || !fs.existsSync(luaCache)) {
  console.log(`shared.lua/clientloader.lua obfuscation: PASS (static pins only; behaviour vector SKIPPED: ${!fs.existsSync(bin) ? "obfuscator binary missing" : "run `npm run bench:client` once to build Lua 5.4"})`);
  process.exit(0);
}

const FLAGS_BY_NAME = { shared: DEFAULT_OBFUSCATOR_FLAGS, clientloader: CLIENTLOADER_OBFUSCATOR_FLAGS };
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wails-obf-test-"));
try {
  for (const [name, { rel, driver }] of Object.entries(FILES)) {
    const source = read(rel);
    const obfuscated = path.join(work, `${name}.lua`);
    fs.writeFileSync(obfuscated, obfuscateWithWailsObfuscator(source, { bin, flags: FLAGS_BY_NAME[name], label: rel }));
    const obfuscatedText = fs.readFileSync(obfuscated, "utf8");
    assert.ok(obfuscatedText.startsWith(`${WAILS_OBFUSCATOR_BANNER}\n`), `${rel}: missing banner`);
    assert.doesNotMatch(obfuscatedText, /Wails Obfusactor/, `${rel}: --no-header did not strip the tool's real signature`);
    assert.doesNotMatch(obfuscatedText.slice(0, 4096), LURAPH_OUTPUT_PREFIX, `${rel}: real obfuscator output now satisfies isLuraphObfuscatedLua too - only isWailsObfuscatedLua should ever accept this`);

    if (name === "shared") {
      // Plain only: with debug.getinfo bent before the file loads (hostile mode) the obfuscator's own
      // anti-hook check garbles the decrypted strings and the file stops working. That is fail-closed for
      // that attacker, not a behaviour difference for an honest runtime — see shared-obfuscation.mjs.
      for (const side of ["client", "server"]) {
        const result = spawnSync(process.execPath, [path.join(root, "scripts", driver), path.join(root, rel), obfuscated, "--side", side, "--mode", "plain"], {
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
        assert.equal(result.status, 0, `${rel} diverges from the source (${side}):\n${(result.stdout + result.stderr).slice(0, 1500)}`);
      }
    } else {
      // clientloader.lua has no client/server split. Plain only here too, for the same reason as shared.lua
      // (hostile mode's divergence is the known, accepted --encstr anti-hook fail-closed pattern, confirmed
      // unchanged by --rename - see shared-obfuscation.mjs - not something this automated check should assert
      // "must match").
      const result = spawnSync(process.execPath, [path.join(root, "scripts", driver), path.join(root, rel), obfuscated], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      assert.equal(result.status, 0, `${rel} diverges from the source:\n${(result.stdout + result.stderr).slice(0, 1500)}`);
    }
  }

  // shared.lua's VM preset still breaks its matrix (its output does not load in Lua 5.4 today: "attempt to
  // call a nil value" in the dispatcher). If it ever works and matches the source, revisit
  // DEFAULT_OBFUSCATOR_FLAGS. Open: that driver may have the same rig artifact the clientloader one had.
  const sharedSource = read(FILES.shared.rel);
  const vm = path.join(work, "max.lua");
  fs.writeFileSync(vm, obfuscateWithWailsObfuscator(sharedSource, { bin, flags: ["--target", "fivem", "--max"], label: "shared.lua (--max probe)" }));
  const vmResult = spawnSync(process.execPath, [path.join(root, "scripts", "diff-shared-real-lua.mjs"), path.join(root, FILES.shared.rel), vm, "--side", "client", "--mode", "plain"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.notEqual(vmResult.status, 0, "--max now matches shared.lua's source: revisit DEFAULT_OBFUSCATOR_FLAGS");

  const clientloaderSource = read(FILES.clientloader.rel);
  const clientloaderVm = path.join(work, "clientloader-max.lua");
  fs.writeFileSync(clientloaderVm, obfuscateWithWailsObfuscator(clientloaderSource, { bin, flags: ["--target", "fivem", "--max"], label: "clientloader.lua (--max probe)" }));
  const clientloaderVmResult = spawnSync(process.execPath, [path.join(root, "scripts", "diff-clientloader-real-lua.mjs"), path.join(root, FILES.clientloader.rel), clientloaderVm, "--mode", "plain"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // clientloader.lua's --max build behaves like the source: the earlier "load-error" was the test rig (the
  // driver kept the natives in a private _ENV, which the VM runtime's own load() cannot see). It is not shipped
  // for cost, not for behaviour: ~2.6 s per load in Lua 5.4 (--vm ~0.6 s, --pack ~0.35 s, shipped preset
  // ~0.2 ms), paid once per converted resource on every client. The flag pin above keeps VM/pack out.
  assert.equal(clientloaderVmResult.status, 0, `clientloader.lua --max diverges from the source:\n${(clientloaderVmResult.stdout + clientloaderVmResult.stderr).slice(0, 1500)}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log("shared.lua/clientloader.lua obfuscation: PASS (Wails banner, build wiring, shipped preset identical in every real-Lua matrix, shared --max still breaks, clientloader --max matches but stays out for load cost)");
