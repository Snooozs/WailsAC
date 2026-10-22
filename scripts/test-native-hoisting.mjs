#!/usr/bin/env node
// Native references resolved once per worker (Owner-Freigabe 2026-10-22: lossless performance work).
//
// internalCheat, freeCam, noClipV1V15 and the outfit lane used to look every native up and call it
// through native()/privatePinnedNative() at each use (a virtualized call per read). They now resolve the
// references once when the worker starts and call them with an inline pcall. The failure mode of that
// shape is silent: a name that is not in the resolver list, or not a pinned native at all, resolves to
// nil, the pcall fails, and the read quietly returns its fallback - a check that no longer looks.
// The runtime comparison (scripts/trace-natives-diff.mjs) only sees the paths the bench exercises, so
// this test reads the source and requires, for every hoisted block:
//   1. every NR./PN. reference is in that block's resolver list, and every listed name is used,
//   2. every resolved name is a pinned dynamic native (privatePinnedNative returns nil otherwise),
//   3. no exec native is resolved (their call sites must stay literal for the dev-build stack gate),
//   4. the blocks no longer read the natives they hoisted through native()/privatePinnedNative(...)().
import assert from "node:assert/strict";
import fs from "node:fs";

const client = fs
  .readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8")
  .replace(/\r\n?/g, "\n");

const between = (from, to, label) => {
  const first = client.indexOf(from);
  assert.ok(first >= 0, `missing: ${label}`);
  assert.equal(client.indexOf(from, first + 1), -1, `ambiguous: ${label}`);
  const last = client.indexOf(to, first + from.length);
  assert.ok(last > first, `missing end: ${label}`);
  return client.slice(first, last);
};
const names = (text) => [...text.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]);

const dynamicList = between("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {", "\n}", "dynamic list");
const execList = between("PROTECTED_EXEC_NATIVES = {", "\n}", "exec list");
const dynamicNames = new Set(names(dynamicList));
const execNames = new Set(names(execList));
assert.ok(dynamicNames.size > 200 && execNames.size > 50, "native lists parsed");

const blocks = [
  {
    label: "internalCheat",
    prefix: "NR",
    source: between("    do\n        local IC = {", "        end, 'internalCheat')\n    end\n", "internalCheat block"),
    resolver: (source) => between("        function IC.resolveNatives()", "        function IC.elapsed", "IC resolver") && names(
      source.slice(source.indexOf("function IC.resolveNatives()"), source.indexOf("function IC.elapsed")),
    ),
    callsResolver: /IC\.resolveNatives\(\)\n\s+while true do/,
    // reads that must stay on the hot path as references
    forbidden: ["GetGameTimer", "PlayerPedId", "GetGameplayCamCoord", "GetFinalRenderedCamRot", "IsControlPressed",
      "IsDisabledControlPressed", "IsPedDeadOrDying", "IsEntityDead", "NetworkIsInSpectatorMode",
      "IsPlayerSwitchInProgress", "IsCutscenePlaying", "IsPauseMenuActive", "IsScreenFadedOut", "IsScreenFadingOut",
      "IsScreenFadingIn", "GetRenderingCam"],
  },
  {
    label: "freeCam",
    prefix: "NR",
    source: between("    do\n        local FC = {", "        end, 'freeCam')\n    end\n", "freeCam block"),
    resolver: (source) => names(
      source.slice(source.indexOf("function FC.resolveNatives()"), source.indexOf("function FC.elapsed")),
    ),
    callsResolver: /FC\.resolveNatives\(\)\n\s+while true do/,
    // FC.skipped and the vehicle branch keep native(): they run on script cameras and in vehicles only
    forbidden: ["GetGameTimer", "PlayerPedId", "GetFinalRenderedCamCoord", "GetFinalRenderedCamRot", "GetEntityCoords",
      "GetRenderingCam", "IsPedInAnyVehicle", "GetFollowPedCamViewMode", "IsFirstPersonAimCamActive",
      "GetPedBoneCoords", "IsEntityOnScreen"],
    allowNativeIn: ["function FC.uninstrumentedClientCode", "function FC.skipped"],
  },
  {
    label: "noClipV1V15",
    prefix: "PN",
    source: between(
      "threadRuntime.create(function()\n    local state = {\n        ped = 0,\n        safeCoords = nil,",
      "end, 'noClipV1V15')",
      "noClipV1V15 worker",
    ),
    resolver: (source) => names(
      source.slice(source.indexOf("    local PN = {}"), source.indexOf("    local SETTLE_MS")),
    ),
    callsResolver: /for index = 1, #names do\n\s+PN\[names\[index\]\] = privatePinnedNative\(names\[index\]\)/,
    forbidden: [],
  },
];

for (const block of blocks) {
  const resolved = block.resolver(block.source);
  assert.ok(resolved.length >= 10, `${block.label}: resolver list found (${resolved.length})`);
  assert.equal(new Set(resolved).size, resolved.length, `${block.label}: duplicate resolver entry`);
  const used = new Set([...block.source.matchAll(new RegExp(`\\b${block.prefix}\\.([A-Za-z0-9_]+)`, "g"))].map((m) => m[1]));
  for (const name of used) assert.ok(resolved.includes(name), `${block.label}: ${block.prefix}.${name} is used but never resolved`);
  for (const name of resolved) {
    assert.ok(used.has(name), `${block.label}: ${name} is resolved but never used`);
    assert.ok(dynamicNames.has(name), `${block.label}: ${name} is not a pinned dynamic native, it would resolve to nil`);
    assert.ok(!execNames.has(name), `${block.label}: ${name} is an exec native and must keep its literal call site`);
  }
  assert.match(block.source, block.callsResolver, `${block.label}: the references are resolved when the worker starts`);
  if (block.label !== "noClipV1V15") {
    assert.match(block.source, new RegExp(`local ${block.prefix}, guarded = \\{\\}, Trusted\\.pcall`), `${block.label}: pcall captured at load`);
  }
  // the hoisted reads do not come back through the wrapper
  let hotSource = block.source;
  for (const marker of block.allowNativeIn ?? []) {
    const start = hotSource.indexOf(marker);
    assert.ok(start >= 0, `${block.label}: ${marker} not found`);
    const end = hotSource.indexOf("\n        function ", start + marker.length);
    hotSource = hotSource.slice(0, start) + hotSource.slice(end > start ? end : hotSource.length);
  }
  if (block.label === "internalCheat") {
    // the two rare branches (switches off, failed cycle) close the window with a plain wrapper read
    const rare = hotSource.match(/IC\.close\(native\('GetGameTimer', 0\)\)/g) || [];
    assert.equal(rare.length, 2, "internalCheat: only the two rare close paths keep native('GetGameTimer')");
    hotSource = hotSource.replace(/IC\.close\(native\('GetGameTimer', 0\)\)/g, "IC.close(rareRead)");
  }
  for (const name of block.forbidden) {
    // IsControlPressed/IsDisabledControlPressed are also read once on the rare probe path (control 25)
    const fire = name === "IsControlPressed" || name === "IsDisabledControlPressed";
    // the vehicle branch (driver of a vehicle) reads GetEntityCoords of the vehicle through the wrapper
    const pedCoords = name === "GetEntityCoords";
    const pattern = fire ? `\\bnative\\('${name}', false, 0, 24\\)`
      : pedCoords ? `\\bnative\\('${name}', nil, ped\\)`
        : `\\bnative\\('${name}'`;
    assert.doesNotMatch(hotSource, new RegExp(pattern), `${block.label}: ${name} is read through native() again`);
  }
  if (block.label === "noClipV1V15") {
    const literal = [...block.source.matchAll(/privatePinnedNative\('([A-Za-z0-9_]+)'\)\(/g)].map((m) => m[1]);
    for (const name of literal) assert.ok(execNames.has(name), `noClipV1V15: ${name} is still resolved at every call`);
    assert.ok(literal.length >= 1, "the exec native keeps its literal call");
  }
}

// The outfit lane resolves its five reads on first use and falls back like the wrapper did.
const outfit = between("    function OUTFIT.resolve()", "    function OUTFIT.diff", "outfit read");
const outfitNames = names(outfit.slice(0, outfit.indexOf("OUTFIT.resolved = true")));
assert.deepEqual(outfitNames.sort(), [
  "GetPedDrawableVariation", "GetPedPaletteVariation", "GetPedPropIndex", "GetPedPropTextureIndex", "GetPedTextureVariation",
]);
for (const name of outfitNames) {
  assert.ok(dynamicNames.has(name) && !execNames.has(name), `outfit: ${name}`);
  assert.doesNotMatch(outfit, new RegExp(`legacyNcNative\\('${name}'`), `outfit: ${name} is read through the wrapper again`);
}
assert.match(outfit, /if not OUTFIT\.resolved then OUTFIT\.resolve\(\) end/);
assert.match(outfit, /if not \(drawableOk and textureOk and paletteOk\)/);

console.log(
  `Hoisted native references: PASS (${blocks.map((block) => `${block.label} ${block.resolver(block.source).length}`).join(", ")}, outfit ${outfitNames.length}; all pinned, none exec, every use resolved)`,
);
