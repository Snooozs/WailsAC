// AntiChangeOutfit: runs the shipped OUTFIT block of client.lua in a real Lua VM against a stubbed
// ped, and pins the installer side (witness hooks on Lua, JS and the client export) and the rollout
// rules. Static only: nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
import { slotPoll } from "./gameplay-slots-helper.mjs";
installDevShim(lauxlib);

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const sharedLua = read("../Wails/stuff/shared/shared.lua");
const sharedJs = read("../Wails/stuff/shared/shared.js");
const types = read("../Panel/packages/types/src/index.ts");
const configurationPage = read("../Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx");

const startMarker = "    local OUTFIT = {";
const endMarker = "    -- END AntiChangeOutfit\n";
const start = client.indexOf(startMarker);
const end = client.indexOf(endMarker, start);
assert.ok(start > 0 && end > start, "OUTFIT block not found");
const block = client.slice(start, end + endMarker.length);

const NATIVES = [
  "SetPedComponentVariation", "SetPedPropIndex", "ClearPedProp", "ClearAllPedProps",
  "SetPedRandomComponentVariation", "SetPedRandomProps", "SetPedDefaultComponentVariation",
];

// ---- Timing relations (Falle Nr. 5): the worker polls on its slot, 0.95-1.05 s apart (see test-gameplay-slots) ----
const num = (name) => Number(block.match(new RegExp(`${name} = (\\d+)`))[1]);
// The lane samples every worker cycle: the spacing between two samples is everyCycles x the slowest poll, and
// both windows keep their two-samples margin.
const sampleSpacingMs = num("everyCycles") * slotPoll(client).maxMs;
assert.ok(num("everyCycles") >= 1 && num("everyCycles") <= 3, "the lane must not be sampled more rarely than every third cycle");
assert.ok(num("maxGapMs") >= 2 * sampleSpacingMs, "a late tick must not reset the baseline");
assert.ok(num("witnessWindowMs") >= 2 * sampleSpacingMs, "a witness must outlive the next sample");
assert.ok(num("maxRestores") >= 2, "a single restore must not park the lane");
assert.ok(num("suspendMs") > num("restoreWindowMs"), "parking must outlast the window that triggered it");
// Component 5 (bags, parachute) is the game's own and never compared.
assert.doesNotMatch(block.match(/components = \{[^}]*\}/)[0], /\b5\b/, "component 5 must stay out of the lane");

// ---- Installer side: three mirrors of the witness set ----
for (const name of NATIVES) {
  assert.match(client, new RegExp(`Trusted\\.OutfitObservationNatives = \\{[^}]*\\b${name} = true`), `${name}: client witness set`);
  assert.match(client, new RegExp(`Trusted\\.ProvenanceCheckedObservationNatives = \\{[^}]*\\b${name} = true`), `${name}: provenance-checked on the client`);
  assert.match(sharedLua, new RegExp(`local provenanceCheckedNatives = \\{[^}]*\\b${name} = true`), `${name}: provenance-checked in shared.lua`);
  assert.ok(sharedJs.includes(`"${name}"`), `${name}: shared.js`);
}
assert.match(
  sharedLua,
  /for _, nativeName in ipairs\(\{\s*'SetPedComponentVariation'[\s\S]{0,260}\}\) do\s*installHook\(nativeName, 'appearance', playerPedTarget\)/,
  "shared.lua hooks the clothing natives on the player's own ped only",
);
assert.match(sharedJs, /\]\) wrap\(name, "appearance", playerPedTarget\);/);
// The witness never leaves the client and is never a grant.
const recorder = client.slice(client.indexOf("function Trusted.recordInstalledOutfitAction(unmanaged)"));
const recorderBody = recorder.slice(0, recorder.indexOf("\n    end\n"));
assert.match(recorderBody, /or unmanaged == true\s*then\s*return false/, "an unmanaged call must not stamp a witness");
assert.match(recorderBody, /marker ~= '6'/, "only integrated resources stamp a witness");
assert.doesNotMatch(recorderBody, /internalTriggerServerEvent|grantPlayerAction|actionGrants/, "the outfit witness stays local");
const exportStart = client.indexOf("'ObserveInstalledAction', function(nativeName, detail, unmanaged)");
assert.match(
  client.slice(exportStart, exportStart + 400),
  /OutfitObservationNatives\[nativeName\] == true then\s*return Trusted\.recordInstalledOutfitAction\(unmanaged\)/,
  "the outfit branch sits at the head of the export, ahead of the category and bucket checks",
);
const protectedList = client.slice(
  client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {"),
  client.indexOf("\n}", client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")),
);
for (const name of ["GetPedDrawableVariation", "GetPedTextureVariation", "GetPedPaletteVariation", "GetPedPropIndex",
  "GetPedPropTextureIndex", "SetPedComponentVariation", "SetPedPropIndex", "ClearPedProp",
  "IsPedWearingHelmet", "IsPedTakingOffHelmet", "IsPedGettingIntoAVehicle", "IsPedInAnyVehicle"]) {
  assert.ok(protectedList.includes(`'${name}'`), `${name} must be in PROTECTED_DYNAMIC_FUNCTION_NAMES`);
}
// The lane never reports and never bans.
// The sample is built once before the worker loop (2026-10-25); the loop dispatches it behind the switch.
const outfitFnStart = client.indexOf("        local function outfitCheck() LPH_ATTRIBUTES(PRESET(FAST))\n");
const outfitDispatchStart = client.indexOf("            if isDetectionEnabled('AntiChangeOutfit') then");
const outfitDispatch = client.slice(outfitDispatchStart, client.indexOf("local noClipActive = legacyNcEnabled()", outfitDispatchStart));
assert.ok(outfitFnStart > 0 && outfitDispatchStart > outfitFnStart, "outfit sample and dispatch found");
assert.match(outfitDispatch, /if Trusted\.PROFILER_SCOPES then ncSection\('noclip:outfit'\) end\n\s+local outfitOk, outfitError = Trusted\.pcall\(outfitCheck\)/, "the switch dispatches the prebuilt sample");
const worker = client.slice(outfitFnStart, client.indexOf("        local function legacyNoClipCheck()", outfitFnStart)) + outfitDispatch;
assert.ok(worker.length > 200, "outfit worker block not found");
// It restores first and then reports its own type through the normal ban pipeline, never as NoClip.
assert.match(worker, /OUTFIT\.restore\(ped, components, props\)[\s\S]*trustedBanPlayer\('AntiChangeOutfit', 'Player tried to change outfit \(V171\)'\)/, "restore, then ban");
assert.doesNotMatch(worker, /trustedBanPlayer\('NoClip'|reportTamper|secureSend|confirm\(/, "AntiChangeOutfit must not borrow another report type or its own transport");
assert.match(fs.readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8"), /AntiChangeOutfit = \{ appearance = true \}/, "a server appearance grant excuses the report");
assert.match(worker, /uninstrumentedFn = Trusted\.UninstrumentedClientCode/, "an uninstrumented client resource pauses the lane");
// The gate is the first thing the sample does, and a switched-off lane starts counting again.
const gateLines = worker.match(/OUTFIT\.cycles = OUTFIT\.cycles \+ 1\n\s+if \(OUTFIT\.cycles - 1\) % OUTFIT\.everyCycles ~= 0 then return end/);
assert.ok(gateLines, "the lane is gated to every everyCycles-th worker cycle before any native is read");
assert.ok(worker.indexOf(gateLines[0]) < worker.indexOf("legacyNcNative('PlayerPedId'"), "the gate precedes every read");
assert.match(worker, /OUTFIT\.base, OUTFIT\.restores, OUTFIT\.suspendedAt = nil, \{\}, nil\n\s+OUTFIT\.cycles = 0/, "switching the lane off restarts the count");
const gateVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(gateVm);
const gateProgram = `
local OUTFIT = { cycles = 0, everyCycles = ${num("everyCycles")} }
local function sample()
  ${gateLines[0]}
  return true
end
local ran = {}
for cycle = 1, 9 do ran[cycle] = sample() == true end
for cycle = 1, 9 do
  local expected = (cycle - 1) % OUTFIT.everyCycles == 0
  assert(ran[cycle] == expected, 'cycle ' .. cycle .. ' ran=' .. tostring(ran[cycle]))
end
OUTFIT.cycles = 0
assert(sample() == true, 'the first cycle after the lane is switched on samples at once')
return 1
`;
assert.equal(lauxlib.luaL_dostring(gateVm, to_luastring(gateProgram)), lua.LUA_OK, "gate vector: " + to_jsstring(lua.lua_tostring(gateVm, -1)));
lua.lua_close(gateVm);
assert.doesNotMatch(worker, /Trusted\.UninstrumentedClientCode\(now\)/, "the resource scan must not run on every clean sample");
assert.match(block, /ctx\.uninstrumentedFn ~= nil and ctx\.uninstrumentedFn\(now\) == true/, "the scan is consulted only once a change needs explaining");
// The game's own helmet: entering a vehicle (IsPedInAnyVehicle(false) is not true yet), wearing it and
// taking it off all open the prop-0 exemption window; each read feeds the same window as being in a vehicle.
const transition = worker.slice(worker.indexOf("local helmetTransition"), worker.indexOf("local skip = not present"));
for (const native of [
  "IsPedInAnyVehicle', false, ped, true", "IsPedGettingIntoAVehicle", "IsPedWearingHelmet", "IsPedTakingOffHelmet",
]) {
  assert.ok(transition.includes(`legacyNcNative('${native}`), `${native}: opens the helmet exemption`);
}
assert.match(transition, /inVehicle == true/, "being in a vehicle still opens the exemption");
assert.match(worker, /if helmetTransition then OUTFIT\.lastInVehicleAt = now end/, "a transition renews the settle window");
assert.match(worker, /helmetExempt = helmetTransition == true or \(OUTFIT\.lastInVehicleAt ~= nil/, "the exemption follows the transition and its settle window");
assert.doesNotMatch(transition, /GetPedPropIndex|GetPedDrawableVariation/, "the helmet gate must not read the worn outfit");
assert.match(block, /if sig == nil or ctx\.skip or OUTFIT\.ped ~= ped or OUTFIT\.model ~= model/);

// ---- Rollout: a new detection starts disabled and is version-gated ----
assert.match(types, /AntiChangeOutfit: false,/, "a new detection starts disabled");
assert.match(types, /CONFIGURATION_KEYS_SINCE_WIDE_POLICY[^\n]*"AntiChangeOutfit"/, "new keys are version-gated (detection-key limit)");
const unverified = types.slice(types.indexOf("export const UNVERIFIED_DETECTIONS"), types.indexOf("];", types.indexOf("export const UNVERIFIED_DETECTIONS")));
assert.ok(unverified.includes('"AntiChangeOutfit"'), "new licenses start without it (Beta list)");
assert.match(configurationPage, /"AntiChangeOutfit"/);
assert.match(configurationPage, /key === "AntiChangeOutfit"/);

// ---- Behaviour ----
const program = `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end

local Trusted = { ipairs = ipairs, type = type, pcall = pcall }
local world = {}
local calls = {}
local function privatePinnedNative(name)
    -- a real native never changes, the test world does: look the value up when the call happens
    return function(...)
        local value = world[name]
        if type(value) == 'function' then
            calls[#calls + 1] = { name = name, args = { ... } }
            return value(...)
        end
        return value
    end
end
local function legacyNcNative(name, fallback, ...)
    local value = world[name]
    if type(value) == 'function' then
        calls[#calls + 1] = { name = name, args = { ... } }
        return value(...)
    end
    if value == nil then return fallback end
    return value
end

${block}

local function dress(overrides)
    local outfit = { components = {}, props = {} }
    for _, slot in ipairs(OUTFIT.components) do outfit.components[slot] = { 10 + slot, 1, 2 } end
    for _, slot in ipairs(OUTFIT.props) do outfit.props[slot] = { -1, 0 } end
    for key, value in pairs(overrides or {}) do
        local kind, slot = key:sub(1, 1), tonumber(key:sub(2))
        if kind == 'c' then outfit.components[slot] = value else outfit.props[slot] = value end
    end
    return outfit
end
local function reset()
    OUTFIT.ped, OUTFIT.model, OUTFIT.base, OUTFIT.lastAt = 0, 0, nil, 0
    OUTFIT.lastInVehicleAt, OUTFIT.restores, OUTFIT.suspendedAt = nil, {}, nil
    calls = {}
end
local clock = 100000
local function step(sig, fields)
    clock = clock + 1000
    local ctx = { sig = sig, skip = false, explained = false, helmetExempt = false }
    for key, value in pairs(fields or {}) do ctx[key] = value end
    return OUTFIT.step(clock, 1, 7, ctx)
end

-- A baseline first, then silence while nothing changes.
reset()
check('first sample is a baseline', step(dress()), 'baseline')
check('an unchanged outfit is quiet', step(dress()), 'same')

-- A change nobody asked for is restored, slot by slot, to the last accepted outfit.
local verdict, components, props = step(dress({ c3 = { 99, 4, 0 }, p1 = { 5, 2 } }))
check('an unexplained change is restored', verdict, 'restore')
check('and names the component', components[1], 3)
check('and the prop', props[1], 1)
check('the restore set one component and one prop', #components + #props, 2)
world.SetPedComponentVariation = function() end
world.SetPedPropIndex = function() end
world.ClearPedProp = function() end
OUTFIT.restore(1, components, props)
check('restore sets the component to its old drawable', calls[1].args[3], 13)
check('and its old texture', calls[1].args[4], 1)
check('and its old palette', calls[1].args[5], 2)
check('a prop that was empty is cleared, not set', calls[2].name, 'ClearPedProp')
check('the baseline still holds the old outfit', OUTFIT.base.components[3][1], 13)
check('and the next sample of the restored outfit is quiet', step(dress()), 'same')

-- An explained change (a resource dressed the ped) is accepted and becomes the baseline.
reset()
step(dress())
check('an explained change is accepted', step(dress({ c4 = { 77, 0, 0 } }), { explained = true }), 'explained')
check('the accepted outfit is the new baseline', OUTFIT.base.components[4][1], 77)
check('and is then quiet', step(dress({ c4 = { 77, 0, 0 } })), 'same')

-- The resource scan (uninstrumentedFn) is consulted only when a change needs explaining. Clean
-- samples never call it, an unexplained change calls it once, and a client resource the installer
-- cannot see still pauses the lane exactly as the eager check did.
reset()
local scans, scanAnswer = 0, false
local function scan() scans = scans + 1 return scanAnswer end
step(dress(), { uninstrumentedFn = scan })
step(dress(), { uninstrumentedFn = scan })
step(dress(), { uninstrumentedFn = scan })
check('clean samples never run the resource scan', scans, 0)
check('an unexplained change still restores', (step(dress({ c3 = { 99, 4, 0 } }), { uninstrumentedFn = scan })), 'restore')
check('and asks the scan exactly once', scans, 1)
reset()
scans, scanAnswer = 0, true
step(dress(), { uninstrumentedFn = scan })
check('an unseen client resource explains the change', step(dress({ c3 = { 99, 4, 0 } }), { uninstrumentedFn = scan }), 'explained')
check('after one scan', scans, 1)
reset()
scans = 0
step(dress(), { uninstrumentedFn = scan })
check('a witness explains it without asking the scan', step(dress({ c3 = { 99, 4, 0 } }), { explained = true, uninstrumentedFn = scan }), 'explained')
check('so the scan is not run', scans, 0)
reset()
check('a missing scan function is treated as no explanation', (function()
    step(dress())
    return (step(dress({ c3 = { 99, 4, 0 } })))
end)(), 'restore')

-- A texture-only change counts; a palette-only change does not.
reset()
step(dress())
check('a texture change is a change', (step(dress({ c3 = { 13, 9, 2 } }))), 'restore')
reset()
step(dress())
check('a palette change alone is ignored', step(dress({ c3 = { 13, 1, 0 } })), 'same')

-- Component 5 is not in the lane at all.
reset()
local noBags = dress()
check('component 5 is not a lane slot', noBags.components[5], nil)

-- Prop 0 follows the game's own helmet while riding.
reset()
step(dress())
check('a helmet appearing in a vehicle is the game', step(dress({ p0 = { 3, 0 } }), { helmetExempt = true }), 'same')
check('and becomes the baseline', OUTFIT.base.props[0][1], 3)
reset()
step(dress())
check('the same prop change on foot is judged', step(dress({ p0 = { 3, 0 } })), 'restore')
reset()
step(dress())
check('other props are never excused by the helmet rule', step(dress({ p1 = { 3, 0 } }), { helmetExempt = true }), 'restore')

-- The game knocks a hat or glasses off on its own when the ped is hit or punched; losing one is not a change.
reset()
step(dress({ p0 = { 4, 1 }, p1 = { 2, 0 } }))
check('a hat knocked off is the game', step(dress({ p1 = { 2, 0 } })), 'same')
check('and the bare head becomes the baseline', OUTFIT.base.props[0][1], -1)
check('glasses knocked off are the game', step(dress()), 'same')
check('putting the hat back without a script is judged', step(dress({ p0 = { 4, 1 } })), 'restore')
reset()
step(dress({ p0 = { 4, 1 } }))
check('swapping one hat for another is judged', step(dress({ p0 = { 5, 1 } })), 'restore')
reset()
step(dress({ p2 = { 1, 0 } }))
check('losing an earpiece is still judged', step(dress()), 'restore')

-- Anything that is not a steady, readable, living ped resets the baseline instead of judging.
reset()
step(dress())
check('an unreadable sample resets', step(nil), 'baseline')
check('and the next one is a fresh baseline', step(dress({ c3 = { 99, 0, 0 } })), 'baseline')
reset()
step(dress())
check('a skipped state (dead, cutscene, switch) resets', step(dress({ c3 = { 99, 0, 0 } }), { skip = true }), 'baseline')
reset()
step(dress())
OUTFIT.ped = 2
check('a new ped is a fresh baseline', step(dress({ c3 = { 99, 0, 0 } })), 'baseline')
reset()
step(dress())
OUTFIT.model = 8
check('a new model is a fresh baseline', step(dress({ c3 = { 99, 0, 0 } })), 'baseline')
reset()
step(dress())
clock = clock + OUTFIT.maxGapMs + 1
check('a gap above maxGapMs is a fresh baseline', OUTFIT.step(clock, 1, 7, { sig = dress({ c3 = { 99, 0, 0 } }), skip = false }), 'baseline')
reset()
step(dress())
clock = clock + OUTFIT.maxGapMs - 1
check('a gap just under maxGapMs is still judged', OUTFIT.step(clock, 1, 7, { sig = dress({ c3 = { 99, 0, 0 } }), skip = false }), 'restore')

-- A script that keeps re-applying its outfit is left alone after maxRestores in the window.
reset()
step(dress())
for i = 1, OUTFIT.maxRestores do
    check('restore ' .. i, (step(dress({ c3 = { 90 + i, 0, 0 } }))), 'restore')
end
check('the next change parks the lane', (step(dress({ c3 = { 80, 0, 0 } }))), 'parking')
check('a parked lane lets the change stand', step(dress({ c3 = { 81, 0, 0 } })), 'parked')
check('and takes the standing outfit as baseline', OUTFIT.base.components[3][1], 81)
-- Samples keep arriving every second while parked; age the park instead of jumping the clock.
OUTFIT.suspendedAt = clock - OUTFIT.suspendMs
check('the lane judges again once the park has run out', (step(dress({ c3 = { 82, 0, 0 } }))), 'restore')
check('and the park is cleared', OUTFIT.suspendedAt, nil)

-- Restores age out of the window.
reset()
step(dress())
step(dress({ c3 = { 91, 0, 0 } }))
clock = clock + OUTFIT.restoreWindowMs + 1
OUTFIT.lastAt = clock
check('an old restore no longer counts', #OUTFIT.restores, 1)
step(dress({ c3 = { 92, 0, 0 } }))
check('and is dropped from the list', #OUTFIT.restores, 1)

-- read(): every native must answer, or the sample is unreadable.
reset()
world.GetPedDrawableVariation = function(_, slot) return 10 + slot end
world.GetPedTextureVariation = function() return 1 end
world.GetPedPaletteVariation = function() return 2 end
world.GetPedPropIndex = function() return -1 end
world.GetPedPropTextureIndex = function() return 0 end
local sig = OUTFIT.read(1)
check('a full read yields every component', sig.components[11][1], 21)
check('and every prop', sig.props[7][1], -1)
check('component 5 is never read', sig.components[5], nil)
world.GetPedPropTextureIndex = nil
check('a missing prop native makes the sample unreadable', OUTFIT.read(1), nil)
world.GetPedPropTextureIndex = function() return 0 end
world.GetPedPaletteVariation = function() return 'x' end
check('a non-numeric answer makes the sample unreadable', OUTFIT.read(1), nil)

return cases
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(program));
if (status !== lua.LUA_OK) {
  const message = to_jsstring(lua.lua_tostring(L, -1));
  assert.fail(`outfit lane vector failed: ${message}`);
}
const cases = lua.lua_tointeger(L, -1);
console.log(`AntiChangeOutfit lane (real Lua VM): PASS (${cases} cases)`);
