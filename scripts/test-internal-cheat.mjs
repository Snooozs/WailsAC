// AntiInternalCheatV1 / V3 / V4 and the tab-out gate: runs the shipped `internalCheat` worker block
// in a real Lua VM against a stubbed world and pins the relations the worker depends on.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs
  .readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8")
  .replace(/\r\n?/g, "\n");
const endMarker = "        end, 'internalCheat')\n    end\n";
const blockStart = client.indexOf("    do\n        local IC = {");
const blockEnd = client.indexOf(endMarker, blockStart);
assert.ok(blockStart > 0 && blockEnd > blockStart, "internalCheat worker block not found");
const block = client.slice(blockStart, blockEnd + endMarker.length);

// Timing relations (Falle Nr. 5), as relations and not as magic numbers.
const num = (name) => Number(block.match(new RegExp(`${name} = (\\d+(?:\\.\\d+)?)`))[1]);
assert.ok(num("maxGapMs") > num("pollMs"), "a normal poll must never break contiguity");
assert.ok(num("pollMs") >= num("openPollMs"));
// Idle poll 250 ms (Owner-Freigabe 2026-10-22, was 100): the gap that still counts as contiguous must leave room
// for a frame hitch on top of one idle poll, and a probe window keeps the margin it always had for its last sample.
assert.ok(num("maxGapMs") - num("pollMs") >= 100, "an idle poll plus a 100ms hitch must stay contiguous");
assert.ok(num("probeCloseMarginMs") >= num("openPollMs"), "the probe window outlives its judging sample");
assert.doesNotMatch(block, /IC\.probeSetAfterMs \+ IC\.probeJudgeAfterMs \+ IC\.pollMs/, "the probe window length must not follow the idle poll");
assert.ok(num("fireGraceMs") > num("clickSettleMs"), "the fire grace must outlast the settle time");
assert.ok(num("clickSettleMs") > num("openPollMs"), "the settle time must span at least one fire sample");
assert.ok(num("restMinMs") >= num("focusMs"), "the focus must be given back before the next one is taken");
assert.ok(num("probeMinMs") > num("restMaxMs"), "probes must be rarer than input windows");
assert.ok(num("lookPollMs") >= num("openPollMs") * 2 && num("lookPollMs") <= num("maxGapMs"));
assert.ok(num("v3Hits") * num("lookPollMs") > num("focusMs"), "V3 must need more than one window of mismatch");
assert.ok(num("v3WindowMs") > num("restMaxMs") + num("focusMs"), "the V3 series must span several windows");
assert.ok(num("probeCalibrations") >= 2 && num("v4Hits") >= 3 && num("v1Hits") >= 2);
assert.ok(num("admitGraceMs") >= 30000);

// The focus is always given back with KeepInput off, and every other foreign-focus skip (AntiFreeCam,
// Invisible, AntiInvincible, the freeCam worker) goes through one helper that knows the focus can be
// Wails' own and ends the excuse for a focus that keeps the game's input.
assert.match(block, /native\('SetNuiFocus', nil, false, false\)\s*native\('SetNuiFocusKeepInput', nil, false\)/);
assert.match(client, /and not Trusted\.foreignNuiFocusExcuses\(\)/);
assert.match(client, /local menuFocused = Trusted\.foreignNuiFocusExcuses\(\)/);
assert.match(client, /local invincibleMenuFocused = Trusted\.foreignNuiFocusExcuses\(\)/);
assert.match(client, /or Trusted\.foreignNuiFocusExcuses\(\)\s*\n\s*or native\('IsScreenFadedOut', true\)/);
assert.equal((client.match(/Trusted\.foreignNuiFocusExcuses\(\)/g) || []).length, 4, "four skip sites share the helper");
// The only direct reader left is this worker's own contiguity check, which never excuses a detection.
assert.equal((client.match(/native\('IsNuiFocused'/g) || []).length, 1, "a new IsNuiFocused reader must go through the helper");
// Roster and protected natives.
assert.match(client, /internalCheat = \{ pulse = 0, committed = 0 \}/);
assert.match(client, /advanced\('internalCheat'\)/);
assert.match(client, /commit\('internalCheat'\)/);
assert.match(client, /'gameplay:internalCheat'/);
const protectedList = client.slice(
  client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {"),
  client.indexOf("\n}", client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")),
);
for (const name of ["SetNuiFocus", "SetNuiFocusKeepInput", "SetCursorLocation", "GetNuiCursorPosition",
  "IsNuiFocused", "IsPauseMenuActive", "GetGameplayCamCoord", "GetFinalRenderedCamRot", "GetControlNormal",
  "GetDisabledControlNormal", "IsUsingKeyboard", "IsPlayerFreeAiming", "IsPedShooting", "IsControlPressed",
  "IsDisabledControlPressed", "GetCurrentResourceName"]) {
  assert.ok(protectedList.includes(`'${name}'`), `${name} must be in PROTECTED_DYNAMIC_FUNCTION_NAMES`);
}
// SetNuiFocus is not a guarded native: guarding it would flag every other resource's NUI.
const execList = client.slice(
  client.indexOf("PROTECTED_EXEC_NATIVES"),
  client.indexOf("PROTECTED_EXEC_NATIVES") + 20000,
);
assert.doesNotMatch(execList.slice(0, execList.indexOf("\n}\n") > 0 ? execList.indexOf("\n}\n") : 20000), /'SetNuiFocus'/);
// Callbacks only record; judgement runs in the registered worker.
const cbStart = block.indexOf("internalRegisterNUICallback('internal_cheat_mousedown'");
const cbEnd = block.indexOf("internalAddEventHandler('onClientResourceStop', function(stoppedResource)\n            if stoppedResource ~= native('GetCurrentResourceName', nil) or not IC.owned then return end");
const callbacks = block.slice(cbStart, cbEnd);
assert.doesNotMatch(callbacks, /confirm\(|report\(|native\(/);
// The page side.
const ui = fs.readFileSync(new URL("../Wails/web/ui.js", import.meta.url), "utf8");
assert.match(ui, /case 'internal_cheat_probe':\s*internalCheatArmed = data\.armed === true;/);
assert.match(ui, /if \(internalCheatArmed && event\.button === 0\) postInternalCheat\('internal_cheat_mousedown'\)/);
assert.match(ui, /if \(!internalCheatArmed\) return;/);
// Panel keys reach resources from the wide-policy version only.
const types = fs.readFileSync(new URL("../Panel/packages/types/src/index.ts", import.meta.url), "utf8");
for (const key of ["AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4"]) {
  assert.match(types, new RegExp(`AntiInternalCheatV\\d[\\s\\S]*${key}`), key);
  assert.ok(types.includes(`${key}: false,`), `${key} must default to off`);
  const since = types.match(/CONFIGURATION_KEYS_SINCE_WIDE_POLICY: readonly string\[\] = \[([^\]]*)\]/)[1];
  assert.ok(since.includes(`"${key}"`), `${key} must be in CONFIGURATION_KEYS_SINCE_WIDE_POLICY`);
}

const harness = (blockText) => `
local IDLE_POLL_MS = ${num("pollMs")}
local now = 1000
local world, config, reports, strikes, calls, sent = {}, {}, {}, {}, {}, {}
local cx, cy = 500, 400
local camX, rotZ = 0.0, 0.0
local engineTakesJump, lookInput, drive = true, 0.0, nil
local function v(x, y, z) return { x = x, y = y, z = z } end
local Trusted = { type = type, pcall = pcall, math = math, string = string, GAMEPLAY_SAMPLE_BATCH_MS = 1000 }
local trustedSessionState = { nuiFocusOwned = false, sessionAdmittedAt = 1 }
local webrtcBrowserCapability = 'cap'
local function sendWebrtcNuiMessage(message) sent[#sent + 1] = message end
local callbacks, handlers = {}, {}
local function internalRegisterNUICallback(name, fn) callbacks[name] = fn end
local function internalAddEventHandler(name, fn) handlers[name] = fn end
local function privatePinnedNative(name)
    if name == 'GetGameTimer' then return function() return now end end
    if world[name] == nil then return nil end
    -- a real native never changes, the test world does: look the value up when the call happens
    return function(...)
        local value = world[name]
        if type(value) == 'function' then return value(...) end
        return value
    end
end
local function native(name, default, ...)
    local value = world[name]
    if type(value) == 'function' then
        local r = value(...)
        if r == nil then return default end
        return r
    end
    if value == nil then return default end
    return value
end
local enabledCalls = 0
local function isDetectionEnabled(name) enabledCalls = enabledCalls + 1 return config[name] == true end
local enabled = isDetectionEnabled
local function resetStrike(key) strikes[key] = nil end
local function confirm(name, key, threshold, windowMs, reason, grant)
    assert(grant == nil, 'no grant applies to these detections')
    if not enabled(name) then strikes[key] = nil return false end
    local s = strikes[key]
    if not s or now - s.start > windowMs then s = { start = now, count = 0 } strikes[key] = s end
    s.count = s.count + 1
    if s.count >= threshold then reports[#reports + 1] = name strikes[key] = nil return true end
    return false
end
local worker, lastWait
local threadRuntime = { create = function(fn, name) assert(name == 'internalCheat') worker = coroutine.create(fn) end }
local function waitForGameplayDetection(name, ms) assert(name == 'internalCheat') coroutine.yield(ms) end
local function commitGameplayDetection(name, ok, err) assert(name == 'internalCheat') assert(ok, err) end

local function loadBlock()
${blockText}
end

local function base()
    for _, t in ipairs({ world, config, reports, strikes, calls, sent }) do
        for key in pairs(t) do t[key] = nil end
    end
    cx, cy, camX, rotZ, lookInput, drive, engineTakesJump = 500, 400, 0.0, 0.0, 0.0, nil, true
    trustedSessionState.nuiFocusOwned, trustedSessionState.sessionAdmittedAt = false, 1
    world.PlayerPedId = 7
    world.GetGameTimer = function() return now end
    world.GetNuiCursorPosition = function() return cx, cy end
    world.GetGameplayCamCoord = function() return v(camX, 0, 0) end
    world.GetFinalRenderedCamRot = function() return v(0, 0, rotZ) end
    world.GetRenderingCam = -1
    world.IsUsingKeyboard = true
    world.PlayerId = 0
    world.GetCurrentResourceName = 'Wails'
    world.IsControlPressed = false
    world.IsDisabledControlPressed = false
    for _, name in ipairs({ 'IsPedDeadOrDying', 'IsEntityDead', 'NetworkIsInSpectatorMode',
        'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsPauseMenuActive', 'IsScreenFadedOut',
        'IsScreenFadingOut', 'IsScreenFadingIn', 'IsNuiFocused', 'IsPlayerFreeAiming', 'IsPedShooting' }) do
        world[name] = false
    end
    world.GetDisabledControlNormal = function(_, control) return (control == 1 or control == 2) and lookInput or 0.0 end
    world.GetControlNormal = function(_, control) return control == 239 and cx / 1000 or cy / 1000 end
    world.SetNuiFocus = function(a, b) calls[#calls + 1] = 'focus:' .. tostring(a) .. ',' .. tostring(b) end
    world.SetNuiFocusKeepInput = function(a) calls[#calls + 1] = 'keep:' .. tostring(a) end
    world.SetCursorLocation = function(x, y)
        calls[#calls + 1] = 'cursor'
        if engineTakesJump then cx, cy = math.floor(x * 1000), math.floor(y * 1000) end
    end
    config.AntiInternalCheatV1, config.AntiInternalCheatV3, config.AntiInternalCheatV4 = false, false, false
end
local function tick(step)
    now = now + (step or lastWait)
    if drive then drive() end
    local ok, ms = coroutine.resume(worker)
    assert(ok, ms)
    lastWait = ms
end
-- Ordinary play: the mouse is captured (cursor static), the gameplay camera moves with the look.
local function walk() camX = camX + 0.1 end
local function look() camX = camX + 0.1 rotZ = rotZ + 2.0 cx = cx + 1 lookInput = 0.3 end
local function start()
    base()
    loadBlock()
    assert(coroutine.resume(worker))
    lastWait = 100
end
local function owned() return trustedSessionState.nuiFocusOwned end
local function untilState(want, limitMs)
    local t0 = now
    while owned() ~= want do
        tick()
        assert(now - t0 <= limitMs, want and 'the focus window never opened' or 'the focus window never closed')
    end
end
local function has(entry)
    for _, c in ipairs(calls) do if c == entry then return true end end
    return false
end
local function count(entry)
    local n = 0
    for _, c in ipairs(calls) do if c == entry then n = n + 1 end end
    return n
end
local function click() callbacks.internal_cheat_mousedown({ browserCapability = 'cap' }, function() end) end
local function move() callbacks.internal_cheat_mousemove({ browserCapability = 'cap' }, function() end) end
local function run(ms) local t0 = now while now - t0 < ms do tick() end end
`;

const scenarios = `
-- 0. Every callback answers, an unauthorized page changes nothing.
do
    local answered
    start()
    callbacks.internal_cheat_mousedown({ browserCapability = 'other' }, function(r) answered = r end)
    assert(answered and answered.success == false, 'wrong capability is refused')
end

-- 1. Admission grace: nothing is taken while joining, the first window opens after it.
start(); config.AntiInternalCheatV1 = true; drive = walk
trustedSessionState.sessionAdmittedAt = now
run(29000)
assert(#calls == 0 and not owned(), 'no focus inside the admission grace')
untilState(true, 30000)
assert(has('focus:true,false') and has('keep:true'), 'input window: invisible cursorless focus')
assert(sent[#sent].data.armed == true and sent[#sent].type == 'internal_cheat_probe')
untilState(false, 3000)
assert(has('focus:false,false') and has('keep:false'), 'focus and KeepInput given back')
assert(sent[#sent].data.armed == false and not owned())

-- 2. V1: a click the game never saw counts; two in the window ban; a real click never counts.
local windows = 0
local function windowWithClick(realClick)
    untilState(true, 30000)
    windows = windows + 1
    if realClick then world.IsControlPressed = function(_, control) return control == 24 end end
    click()
    tick(); tick(); tick(); tick(); tick()
    world.IsControlPressed = false
    untilState(false, 3000)
end
windowWithClick(false)
assert(#reports == 0 and strikes['internal-cheat-v1'].count == 1, 'first stray click is a strike, not a ban')
windowWithClick(false)
assert(#reports == 1 and reports[1] == 'AntiInternalCheatV1', 'second stray click bans')
windowWithClick(true)
assert(#reports == 1 and strikes['internal-cheat-v1'] == nil, 'a click with the fire control never counts')
-- A fire press shortly BEFORE the click (inside the grace) is a real click too.
untilState(true, 30000)
world.IsControlPressed = function(_, control) return control == 24 end
tick()
world.IsControlPressed = false
for _ = 1, 15 do tick() end
click(); tick(); tick(); tick(); tick(); tick()
assert(#reports == 1 and strikes['internal-cheat-v1'] == nil, 'a fire press within the grace before the click excuses it')
untilState(false, 3000)
-- A click outside a window is ignored.
click(); run(25000)
assert(#reports == 1 and strikes['internal-cheat-v1'] == nil, 'a click without a window is ignored')
-- A click just before the fire control press (press held during the settle time) is also real.
untilState(true, 30000)
click(); tick(); world.IsControlPressed = function(_, control) return control == 24 end
tick(); tick(); tick(); tick(); world.IsControlPressed = false
assert(#reports == 1 and strikes['internal-cheat-v1'] == nil, 'a fire press inside the settle time excuses the click')

-- 3. Tab-out: the cursor moves while the camera stands still. The window closes at once, a click
--    that re-focuses the game never counts, and nothing opens until the camera moves again.
start(); config.AntiInternalCheatV1 = true; drive = walk
untilState(true, 60000)
click()
drive = function() cx = cx + 3 end
tick()
assert(not owned(), 'tab-out closes the window')
run(1000)
assert(#reports == 0 and strikes['internal-cheat-v1'] == nil, 'no strike from a tabbed-out click')
local opened = count('focus:true,false')
run(40000)
assert(count('focus:true,false') == opened, 'nothing opens while tabbed out')
drive = walk
tick(); tick()
untilState(true, 30000)

-- 4. Somebody else's NUI focus is never touched.
start(); config.AntiInternalCheatV1 = true; drive = walk
world.IsNuiFocused = true
run(80000)
assert(#calls == 0 and not owned(), 'a foreign focus is left alone')

-- 5. Blockers keep the focus away: pause menu, script camera, dead.
for _, key in ipairs({ 'IsPauseMenuActive', 'IsPedDeadOrDying', 'IsCutscenePlaying' }) do
    start(); config.AntiInternalCheatV1 = true; drive = walk
    world[key] = true
    run(60000)
    assert(#calls == 0, key .. ' blocks the window')
end
start(); config.AntiInternalCheatV1 = true; drive = walk
world.GetRenderingCam = 12
run(60000)
assert(#calls == 0, 'a script camera blocks the window')

-- 6. A window in progress is closed when a blocker appears, and when the switches go off.
start(); config.AntiInternalCheatV1 = true; drive = walk
untilState(true, 60000)
world.IsPauseMenuActive = true
tick()
assert(not owned() and has('focus:false,false'), 'a blocker closes an open window')
start(); config.AntiInternalCheatV1 = true; drive = walk
untilState(true, 60000)
config.AntiInternalCheatV1 = false
tick()
assert(not owned(), 'switching off closes the window')

-- 7. Cursor read failure or a resource stop never strand the focus.
start(); config.AntiInternalCheatV1 = true; drive = walk
untilState(true, 60000)
world.GetNuiCursorPosition = function() return nil end
tick()
assert(not owned(), 'an unreadable cursor closes the window')
start(); config.AntiInternalCheatV1 = true; drive = walk
untilState(true, 60000)
handlers.onClientResourceStop('somethingElse')
assert(owned(), 'another resource stopping leaves the window alone')
handlers.onClientResourceStop('Wails')
assert(not owned() and has('keep:false'), 'stopping Wails gives the focus back')

-- 8. V3, NUI never delivers mouse moves: never armed, never bans, however long it looks.
start(); config.AntiInternalCheatV3 = true; drive = look
run(400000)
assert(#reports == 0, 'an uncalibrated client is never banned: ' .. #reports)

-- 9. V3, the NUI delivered moves once (calibrated), then stops: a series over several windows bans.
start(); config.AntiInternalCheatV3 = true; drive = look
untilState(true, 60000)
tick(); tick(); tick(); tick(); tick(); tick(); tick(); tick()
move(); tick(); tick(); tick(); tick(); tick(); tick(); tick(); tick()
run(200000)
assert(#reports >= 1 and reports[1] == 'AntiInternalCheatV3', 'V3 bans after calibration and silence')
-- ... but one window of mismatch is not enough.
start(); config.AntiInternalCheatV3 = true; drive = look
untilState(true, 60000)
for _ = 1, 8 do tick() end
move(); for _ = 1, 8 do tick() end
untilState(false, 3000)
assert(#reports == 0 and (strikes['internal-cheat-v3'] == nil or strikes['internal-cheat-v3'].count < 8),
    'a single window never reaches the V3 threshold')
-- Controller look, no look input and a static camera are never judged.
for _, setup in ipairs({
    function() world.IsUsingKeyboard = false end,
    function() lookInput = 0.0 drive = function() camX = camX + 0.1 rotZ = rotZ + 2.0 cx = cx + 1 end end,
    function() drive = function() cx = cx + 1 lookInput = 0.3 end end,
}) do
    start(); config.AntiInternalCheatV3 = true; drive = look
    untilState(true, 60000)
    for _ = 1, 8 do tick() end
    move(); for _ = 1, 8 do tick() end
    setup()
    run(200000)
    assert(#reports == 0, 'V3 exclusion')
end
-- Delivered moves keep resetting the series.
start(); config.AntiInternalCheatV3 = true
drive = function() look() move() end
run(200000)
assert(#reports == 0, 'a NUI that keeps seeing the moves is never banned')

-- 10. V4: the probe opens a visible cursor, jumps it, and only a calibrated client can be banned.
local function probeRound()
    untilState(true, 60000)
    assert(has('focus:true,true'), 'probe window shows the cursor')
    untilState(false, 3000)
end
start(); config.AntiInternalCheatV4 = true; drive = walk
trustedSessionState.sessionAdmittedAt = now
run(29000)
assert(#calls == 0, 'no probe inside the admission grace')
-- Never answered by the NUI: never banned.
for _ = 1, 8 do probeRound() end
assert(count('cursor') >= 8 and #reports == 0, 'a NUI that never answers is never banned')
-- Answered twice (calibrated), then three misses inside five minutes ban.
start(); config.AntiInternalCheatV4 = true; drive = walk
for _ = 1, 2 do
    untilState(true, 60000)
    while not has('cursor') or count('cursor') < 1 do tick() end
    move()
    untilState(false, 3000)
    for key in pairs(calls) do calls[key] = nil end
end
assert(#reports == 0)
for _ = 1, 3 do probeRound() end
assert(#reports == 1 and reports[1] == 'AntiInternalCheatV4', 'three unanswered probes ban a calibrated client')
-- A jump the engine did not take proves nothing.
start(); config.AntiInternalCheatV4 = true; drive = walk; engineTakesJump = false
for _ = 1, 2 do
    untilState(true, 60000)
    while not has('cursor') do tick() end
    move(); untilState(false, 3000)
    for key in pairs(calls) do calls[key] = nil end
end
for _ = 1, 8 do probeRound() end
assert(#reports == 0, 'an ignored SetCursorLocation is inconclusive')
-- No probe while aiming or shooting.
start(); config.AntiInternalCheatV4 = true; drive = walk
world.IsPlayerFreeAiming = true
run(120000)
assert(#calls == 0, 'no probe while aiming')
world.IsPlayerFreeAiming = false; world.IsPedShooting = true
run(120000)
assert(#calls == 0, 'no probe while shooting')

-- 11. All switches off: the worker idles without touching anything.
start(); drive = walk
run(120000)
assert(#calls == 0 and #sent == 0 and #reports == 0)

-- 12. An idle sample (no window open, nothing due) asks the enable switches once per sample, for the
--     batch loop's own check, and not three more times inside the sample: those answers cannot
--     change what an idle sample does. Kept last: it restarts the worker.
start(); config.AntiInternalCheatV1, config.AntiInternalCheatV3, config.AntiInternalCheatV4 = true, true, true
drive = walk
trustedSessionState.sessionAdmittedAt = now
tick()
local idleCalls, idleTicks = 0, 0
-- The stretch stays inside the first rest (restMinMs = 6000), where every sample is an idle one.
local idleSamples = math.floor(5000 / IDLE_POLL_MS)
while not owned() and idleTicks < idleSamples do
    local before = enabledCalls
    tick()
    if not owned() then
        idleCalls = idleCalls + (enabledCalls - before)
        idleTicks = idleTicks + 1
    end
end
assert(idleTicks >= idleSamples - 2, 'the idle stretch before the first window must span many samples')
-- one ask per sample in the batch loop plus one per batch start (a batch is GAMEPLAY_SAMPLE_BATCH_MS / poll samples)
assert(idleCalls <= idleTicks * (1 + IDLE_POLL_MS / 1000) + 1, 'idle samples asked ' .. idleCalls .. ' times in ' .. idleTicks .. ' samples')
return #reports
`;

// V4 false ban: a player who moves the mouse while the probe's cursor is up. A hand on the mouse (cursor moves
// other than the probe's own jump, mouse look, a frame hitch) makes the probe inconclusive: no strike, no
// verdict, a quick retry. A clean unanswered probe must still count, or the guards would have switched V4 off.
const handScenarios = `
math.randomseed(12345)
local setAt
local function trackSet()
    setAt = nil
    local original = world.SetCursorLocation
    world.SetCursorLocation = function(x, y) setAt = now return original(x, y) end
end
local function calibrated()
    start(); config.AntiInternalCheatV4 = true; drive = walk
    for _ = 1, 2 do
        untilState(true, 60000)
        while count('cursor') < 1 do tick() end
        move()
        untilState(false, 3000)
        for key in pairs(calls) do calls[key] = nil end
    end
    trackSet()
end
local function afterSet(ms) return setAt ~= nil and now - setAt >= ms end
local function probeWindow(hook, limit)
    setAt = nil
    untilState(true, limit or 60000)
    local openedAt, n = now, 0
    while owned() do
        n = n + 1
        tick(hook and hook(n))
    end
    lookInput = 0.0
    return openedAt, now
end

local handCases = {
    { 'a cursor that drifts after the jump settled', function()
        local fired = false
        return function() if afterSet(160) and not fired then fired = true cx = cx + 7 end end
    end },
    { 'a cursor that moves right before the jump', function()
        local fired = false
        return function(n) if n == 2 and not fired then fired = true cx = cx + 5 end end
    end },
    { 'mouse look right before the jump', function()
        return function(n) lookInput = n == 2 and 0.3 or 0.0 end
    end },
    { 'mouse look after the jump settled', function()
        local fired = false
        return function()
            if afterSet(160) and not fired then fired = true lookInput = 0.3 else lookInput = 0.0 end
        end
    end },
    { 'a frame hitch after the jump', function()
        local fired = false
        return function() if setAt ~= nil and not fired then fired = true return 300 end end
    end },
}
for _, case in ipairs(handCases) do
    calibrated()
    local lastClosedAt
    for i = 1, 5 do
        -- three quick retries after an inconclusive probe, then the normal 20-40 s again
        local openedAt, closedAt = probeWindow(case[2](), (i >= 2 and i <= 4) and 9000 or 60000)
        if i == 5 then assert(openedAt - lastClosedAt >= 19000, case[1] .. ': quick retries are limited') end
        lastClosedAt = closedAt
        assert(#reports == 0 and strikes['internal-cheat-v4'] == nil, case[1] .. ' must neither strike nor ban')
    end
    for _ = 1, 3 do probeWindow(nil) end
    assert(#reports == 1 and reports[1] == 'AntiInternalCheatV4', case[1] .. ': clean unanswered probes still ban')
end

-- A probe waits for a quiet mouse, and a restless mouse delays it for 30 s at most.
calibrated()
lookInput = 0.3
run(49000)
assert(count('focus:true,true') == 0, 'no probe while the hand is on the mouse')
lookInput = 0.0
untilState(true, 1500)
assert(has('focus:true,true'), 'the probe opens as soon as the mouse is quiet')
calibrated()
lookInput = 0.3
untilState(true, 80000)
assert(has('focus:true,true'), 'a restless mouse delays a probe, it does not cancel it')
return #reports
`;

function execute(source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const compiled = lauxlib.luaL_loadstring(L, to_luastring(source));
  if (compiled !== lua.LUA_OK) {
    const message = to_jsstring(lua.lua_tostring(L, -1));
    lua.lua_close(L);
    return { ok: false, message };
  }
  const ran = lua.lua_pcall(L, 0, 1, 0);
  const message = ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return { ok: ran === lua.LUA_OK, message };
}
const mainRun = execute(harness(block) + scenarios);
assert.ok(mainRun.ok, mainRun.message);
const handRun = execute(harness(block) + handScenarios);
assert.ok(handRun.ok, handRun.message);

// Every guard must be needed: the hand scenarios fail without it.
const handMutations = [
  ["no hand watching at all", (s) => s.replace("IC.watchHand(now, cx, cy)\n                    IC.runProbe", "IC.runProbe")],
  ["a frame hitch is ignored", (s) => s.replace("if last ~= nil and IC.elapsed(now, last) > IC.handHitchMs then", "if false then")],
  ["a cursor move before the jump is ignored", (s) => s.replace("(cx ~= hand.cx or cy ~= hand.cy or IC.lookActive())", "IC.lookActive()")],
  ["mouse look before the jump is ignored", (s) => s.replace("(cx ~= hand.cx or cy ~= hand.cy or IC.lookActive())", "(cx ~= hand.cx or cy ~= hand.cy)")],
  ["a cursor drift after the jump is ignored", (s) => s.replace("if cx ~= hand.settledX or cy ~= hand.settledY or IC.lookActive() then hand.dirty = true end", "if IC.lookActive() then hand.dirty = true end")],
  ["mouse look after the jump is ignored", (s) => s.replace("if cx ~= hand.settledX or cy ~= hand.settledY or IC.lookActive() then hand.dirty = true end", "if cx ~= hand.settledX or cy ~= hand.settledY then hand.dirty = true end")],
  ["a touched probe still counts", (s) => s.replace("elseif handTouched then", "elseif false then")],
  ["no quick retry after an inconclusive probe", (s) => s.replace("if inconclusive then IC.retryProbeSoon(now) end", "")],
  ["quick retries never end", (s) => s.replace("if IC.quickRetryCount >= IC.quickRetries then", "if false then")],
  ["no quiet gate before a probe", (s) => s.replace("\n                and IC.mouseQuiet(now)", "")],
  ["a restless mouse blocks the probe for good", (s) => s.replace("return IC.elapsed(now, since) >= IC.quietWaitMaxMs", "return false")],
];
for (const [label, mutate] of handMutations) {
  const mutated = mutate(block);
  assert.notEqual(mutated, block, `mutation did not apply: ${label}`);
  assert.ok(!execute(harness(mutated) + handScenarios).ok, `mutation survived: ${label}`);
}

// The page side: a throttled mouse move is sent after the window, never dropped.
const pageStart = ui.indexOf("  let internalCheatArmed = false;");
const pageEnd = ui.indexOf("  // Establish a per-page capability");
assert.ok(pageStart > 0 && pageEnd > pageStart, "internal cheat page block not found");
assert.match(ui, /internalCheatArmed = data\.armed === true;\s*if \(!internalCheatArmed\) cancelInternalCheatMove\(\);/);
const pageBlock = ui.slice(pageStart, pageEnd).replace(/\r\n?/g, "\n");

function page(source) {
  let clock = 1000;
  let timerId = 0;
  const posts = [];
  const timers = new Map();
  const listeners = {};
  const context = vm.createContext({
    webrtcBrowserCapabilityConfirmed: true,
    webrtcBrowserCapability: "cap",
    GetParentResourceName: () => "Wails",
    fetch: (url) => {
      posts.push({ at: clock, name: String(url).split("/").pop() });
      return Promise.resolve();
    },
    performance: { now: () => clock },
    setTimeout: (fn, ms) => {
      timerId += 1;
      timers.set(timerId, { fn, at: clock + ms });
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    window: { addEventListener: (type, fn) => { listeners[type] = fn; } },
  });
  vm.runInContext(source, context);
  return {
    posts,
    move: () => listeners.mousemove(),
    arm: (armed) => {
      vm.runInContext(`internalCheatArmed = ${armed}`, context);
      if (!armed) vm.runInContext("cancelInternalCheatMove()", context);
    },
    advance: (ms) => {
      const target = clock + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        clock = Math.max(clock, due[1].at);
        due[1].fn();
      }
      clock = target;
    },
  };
}

function pageScenarios(source) {
  // A mouse move of the player 30 ms before the probe's cursor jump: the jump's own move must still arrive.
  let p = page(source);
  p.arm(true);
  p.move();
  assert.equal(p.posts.length, 1, "the first move is sent at once");
  p.advance(30);
  p.move();
  assert.equal(p.posts.length, 1, "a move inside the throttle window waits");
  p.advance(100);
  assert.equal(p.posts.length, 2, "a throttled move is sent after the window");
  // A burst stays bounded.
  p = page(source);
  p.arm(true);
  for (let i = 0; i < 60; i += 1) {
    p.move();
    p.advance(2);
  }
  p.advance(300);
  assert.ok(p.posts.length >= 2 && p.posts.length <= 4, `a burst of moves must stay bounded, sent ${p.posts.length}`);
  // Disarming drops a pending move, and an unarmed page sends nothing.
  p = page(source);
  p.arm(true);
  p.move();
  p.advance(10);
  p.move();
  p.arm(false);
  p.advance(500);
  assert.equal(p.posts.length, 1, "a pending move is dropped when the page is disarmed");
  p = page(source);
  p.move();
  p.advance(500);
  assert.equal(p.posts.length, 0, "an unarmed page never posts");
}
pageScenarios(pageBlock);
for (const [label, mutate] of [
  ["a throttled move is dropped", (s) => s.replace("if (internalCheatMoveTimer === null) internalCheatMoveTimer = setTimeout(flushInternalCheatMove, wait);\n        return;", "return;")],
  ["the throttle is gone", (s) => s.replace("if (wait > 0) {", "if (false) {")],
]) {
  const mutated = mutate(pageBlock);
  assert.notEqual(mutated, pageBlock, `mutation did not apply: ${label}`);
  assert.throws(() => pageScenarios(mutated), `mutation survived: ${label}`);
}
console.log(
  `AntiInternalCheatV1 / V3 / V4 worker (real Lua VM): PASS (11 scenario groups, V4 mouse-hand scenarios, ` +
    `${handMutations.length} worker and 2 page mutations caught)`,
);
