#!/usr/bin/env node
// internalCheat idle sample (Owner-Freigabe 2026-10-22: lossless performance work).
//
// A Luraph profile showed the idle sample of the `internalCheat` worker (about ten per second) as the
// largest piece of that detection. The sample now reads the camera rotation only when it will be used (a
// window is open, hot or due), keeps a four-field state table, and does the cursor read, the contiguity
// test and the two "due" tests inline instead of through four helper calls. These vectors run the SHIPPED
// worker block and the same block with the previous IC.sample/IC.cursor (embedded below) through random
// play in a real Lua VM and require the same focus calls, reports, strikes, messages and waits at every
// tick. Weakened copies of the shipped sample must diverge.
import assert from "node:assert/strict";
import fs from "node:fs";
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
// The contiguity bound is probed at bound - 1, bound and bound + 1; it moves with the shipped poll rate.
const gapMatch = block.match(/maxGapMs = (\d+)/);
assert.ok(gapMatch, "IC.maxGapMs not found");
const maxGapMs = Number(gapMatch[1]);

const sampleStart = block.indexOf("        function IC.sample() LPH_ATTRIBUTES(PRESET(FAST))\n");
const sampleEnd = block.indexOf("            local blocked = IC.blocked(now, ped)\n");
assert.ok(sampleStart > 0 && sampleEnd > sampleStart, "IC.sample not found");
const shippedSample = block.slice(sampleStart, sampleEnd);

const previousSample = `        function IC.sample()
            local now = native('GetGameTimer', 0)
            local ped = native('PlayerPedId', 0)
            local cx, cy = IC.cursor()
            local cam = native('GetGameplayCamCoord', nil)
            local rot = native('GetFinalRenderedCamRot', nil, 2)
            local prev = IC.prev
            IC.prev = nil
            if cx == nil or not cam or not rot or ped == 0 then
                IC.close(now)
                return IC.clear()
            end
            IC.prev = { at = now, ped = ped, cx = cx, cy = cy, cam = cam, rot = rot, moveSeq = IC.moveSeq }
            local contiguous = prev ~= nil and prev.ped == ped and IC.elapsed(now, prev.at) <= IC.maxGapMs
            if not contiguous then IC.clear() end
            IC.trackTabOut(prev, contiguous, cx, cy, cam)
            if native('IsControlPressed', false, 0, 24) or native('IsDisabledControlPressed', false, 0, 24) then
                IC.lastFireAt = now
            end

            if IC.nextOpenAt == nil then
                IC.nextOpenAt = now + Trusted.math.random(IC.restMinMs, IC.restMaxMs)
                IC.nextProbeAt = now + Trusted.math.random(IC.probeMinMs, IC.probeMaxMs)
            end
            local probeDue, openDue = IC.reached(now, IC.nextProbeAt), IC.reached(now, IC.nextOpenAt)
            if not IC.owned and not IC.hot and not probeDue and not openDue then return end
            local v1 = enabled('AntiInternalCheatV1')
            local v3 = enabled('AntiInternalCheatV3')
            local v4 = enabled('AntiInternalCheatV4')
            if not IC.owned and not IC.hot
                and not (v4 and probeDue)
                and not ((v1 or v3) and openDue)
            then
                return
            end
`;
const previousCursor = `        function IC.cursor()
            local fn = privatePinnedNative('GetNuiCursorPosition')
            if Trusted.type(fn) ~= 'function' then return nil end
            local ok, x, y = Trusted.pcall(fn)
            if not ok or Trusted.type(x) ~= 'number' or Trusted.type(y) ~= 'number' then return nil end
            return x, y
        end

`;

const withPrevious = block
  .replace(shippedSample, previousSample)
  .replace("        function IC.now()\n", `${previousCursor}        function IC.now()\n`);
assert.notEqual(withPrevious, block);

function runLua(source, label) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
  if (loaded !== 0) throw new Error(`${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
  const status = lua.lua_pcall(L, 0, 0, 0);
  const message = status === 0 ? null : to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return message;
}

const vector = (shippedBlock, previousBlock, seeds, seconds) => `
local function variantBody(env)
  local Trusted, trustedSessionState = env.Trusted, env.trustedSessionState
  local webrtcBrowserCapability = 'cap'
  local sendWebrtcNuiMessage = env.sendNui
  local internalRegisterNUICallback, internalAddEventHandler = env.registerNui, env.addHandler
  local privatePinnedNative, native = env.privatePinnedNative, env.native
  local isDetectionEnabled = env.enabled
  local enabled = isDetectionEnabled
  local resetStrike, confirm = env.resetStrike, env.confirm
  local threadRuntime, waitForGameplayDetection, commitGameplayDetection = env.threadRuntime, env.wait, env.commit
  return function()
${shippedBlock}
  end
end

local function previousBody(env)
  local Trusted, trustedSessionState = env.Trusted, env.trustedSessionState
  local webrtcBrowserCapability = 'cap'
  local sendWebrtcNuiMessage = env.sendNui
  local internalRegisterNUICallback, internalAddEventHandler = env.registerNui, env.addHandler
  local privatePinnedNative, native = env.privatePinnedNative, env.native
  local isDetectionEnabled = env.enabled
  local enabled = isDetectionEnabled
  local resetStrike, confirm = env.resetStrike, env.confirm
  local threadRuntime, waitForGameplayDetection, commitGameplayDetection = env.threadRuntime, env.wait, env.commit
  return function()
${previousBlock}
  end
end

local function v(x, y, z) return { x = x, y = y, z = z } end

-- One run of the worker against a seeded world. Returns the per-tick trace and the native counters.
local function run(makeLoader, seed, mode, seconds)
  local driverSeed = seed * 7919 + 13
  local function drng(n)
    driverSeed = (driverSeed * 1103515245 + 12345) % 2147483648
    return (driverSeed // 65536) % n
  end
  local blockSeed = seed * 104729 + 7
  local function blockRandom(a, b)
    blockSeed = (blockSeed * 1103515245 + 12345) % 2147483648
    if a == nil then return (blockSeed // 65536) / 32768 end
    return a + (blockSeed // 65536) % (b - a + 1)
  end

  local now = 1000
  local world, config, strikes, reports, calls, sent = {}, {}, {}, {}, {}, {}
  local counts, enabledCalls = {}, 0
  local cx, cy, camX, rotZ, lookInput = 500, 400, 0.0, 0.0, 0.0
  local fireKind, cursorMode, camMode, fadeMode, fadingOut = 0, 'ok', 'ok', 'ok', false
  local callbacks, handlers = {}, {}
  local Trusted = {
    type = type, pcall = pcall, string = string, GAMEPLAY_SAMPLE_BATCH_MS = 1000,
    math = setmetatable({ random = blockRandom }, { __index = math }),
  }
  local trustedSessionState = { nuiFocusOwned = false, sessionAdmittedAt = 1 }

  local function count(name) counts[name] = (counts[name] or 0) + 1 end
  local env = { Trusted = Trusted, trustedSessionState = trustedSessionState }
  env.sendNui = function(message) sent[#sent + 1] = message end
  env.registerNui = function(name, fn) callbacks[name] = fn end
  env.addHandler = function(name, fn) handlers[name] = fn end
  env.privatePinnedNative = function(name)
    if name == 'GetGameTimer' then return function() count(name) return now end end
    if world[name] == nil then return nil end
    -- a real native never changes, the test world does: look the value up when the call happens
    return function(...)
      count(name)
      local value = world[name]
      if type(value) == 'function' then return value(...) end
      return value
    end
  end
  env.native = function(name, default, ...)
    count(name)
    local value = world[name]
    if type(value) == 'function' then
      local r = value(...)
      if r == nil then return default end
      return r
    end
    if value == nil then return default end
    return value
  end
  env.enabled = function(name) enabledCalls = enabledCalls + 1 return config[name] == true end
  env.resetStrike = function(key) strikes[key] = nil end
  env.confirm = function(name, key, threshold, windowMs, reason, grant)
    assert(grant == nil)
    if config[name] ~= true then strikes[key] = nil return false end
    local s = strikes[key]
    if not s or now - s.start > windowMs then s = { start = now, count = 0 } strikes[key] = s end
    s.count = s.count + 1
    if s.count >= threshold then reports[#reports + 1] = name strikes[key] = nil return true end
    return false
  end
  local worker, lastWait
  env.threadRuntime = { create = function(fn, name) worker = coroutine.create(fn) end }
  env.wait = function(name, ms) coroutine.yield(ms) end
  env.commit = function(name, ok, err) assert(ok, err) end

  world.PlayerPedId = 7
  world.GetGameTimer = function() return now end
  world.GetNuiCursorPosition = function()
    if cursorMode == 'nil' then return nil end
    if cursorMode == 'bad' then return 'x', 1 end
    if cursorMode == 'throw' then error('cursor read failed') end
    return cx, cy
  end
  world.GetGameplayCamCoord = function() if camMode == 'nil' then return nil end return v(camX, 0, 0) end
  world.GetFinalRenderedCamRot = function() if mode == 'rotNil' then return nil end return v(0, 0, rotZ) end
  world.GetRenderingCam = -1
  world.IsUsingKeyboard = true
  world.PlayerId = 0
  world.GetCurrentResourceName = 'Wails'
  world.IsControlPressed = function(_, control) return fireKind == 1 and control == 24 end
  world.IsDisabledControlPressed = function(_, control) return fireKind == 2 and control == 24 end
  local blockers = { 'IsPedDeadOrDying', 'IsEntityDead', 'NetworkIsInSpectatorMode', 'IsPlayerSwitchInProgress',
    'IsCutscenePlaying', 'IsPauseMenuActive', 'IsScreenFadedOut', 'IsScreenFadingIn',
    'IsNuiFocused', 'IsPlayerFreeAiming', 'IsPedShooting' }
  for _, name in ipairs(blockers) do world[name] = false end
  world.IsScreenFadingOut = function()
    if fadeMode == 'throw' then error('blocker read failed') end
    return fadingOut
  end
  world.GetDisabledControlNormal = function(_, control) return (control == 1 or control == 2) and lookInput or 0.0 end
  world.GetControlNormal = function(_, control) return control == 239 and cx / 1000 or cy / 1000 end
  world.SetNuiFocus = function(a, b) calls[#calls + 1] = 'focus:' .. tostring(a) .. ',' .. tostring(b) end
  world.SetNuiFocusKeepInput = function(a) calls[#calls + 1] = 'keep:' .. tostring(a) end
  world.SetCursorLocation = function(x, y)
    calls[#calls + 1] = 'cursor'
    cx, cy = math.floor(x * 1000), math.floor(y * 1000)
  end
  config.AntiInternalCheatV1, config.AntiInternalCheatV3, config.AntiInternalCheatV4 = true, true, true

  local body = makeLoader(env)
  body()
  assert(coroutine.resume(worker))
  lastWait = 100

  local quiet = mode == 'calm' or mode == 'clicky'
  local trace = {}
  local ticks = seconds * 10
  local nextToggle = now + 4000
  for tickIndex = 1, ticks do
    now = now + lastWait
    -- play
    local r = drng(100)
    if r < 60 then camX = camX + 0.1 end
    if not quiet and r >= 60 and r < 72 then camX = camX + 0.1 rotZ = rotZ + 2.0 cx = cx + 1 lookInput = 0.3 else lookInput = 0.0 end
    if not quiet and (r == 72 or r == 73) then cx = cx + 3 end
    fireKind = not quiet and drng(25) == 0 and drng(2) + 1 or 0
    if mode == 'clicky' and drng(6) == 0 then callbacks.internal_cheat_mousedown({ browserCapability = 'cap' }, function() end) end
    if not quiet and drng(30) == 0 then callbacks.internal_cheat_mousedown({ browserCapability = drng(12) == 0 and 'bad' or 'cap' }, function() end) end
    if not quiet and drng(30) == 0 then callbacks.internal_cheat_mousemove({ browserCapability = 'cap' }, function() end) end
    -- world changes that must be handled the same
    if not quiet and mode ~= 'rotNil' and drng(400) == 0 then world[blockers[drng(#blockers) + 1]] = drng(2) == 0 end
    if not quiet and drng(90) == 0 then world.PlayerPedId = world.PlayerPedId == 7 and 8 or (drng(8) == 0 and 0 or 7) end
    if not quiet and drng(700) == 0 then trustedSessionState.sessionAdmittedAt = trustedSessionState.sessionAdmittedAt == 0 and 1 or 0 end
    if not quiet and drng(600) == 0 then world.GetRenderingCam = world.GetRenderingCam == -1 and 12 or -1 end
    if mode == 'cursor' and drng(60) == 0 then cursorMode = ({ 'ok', 'nil', 'bad', 'throw' })[drng(4) + 1] end
    if mode == 'cam' and drng(60) == 0 then camMode = drng(3) == 0 and 'nil' or 'ok' end
    if mode == 'cam' and drng(50) == 0 then fadeMode = drng(2) == 0 and 'throw' or 'ok' end
    if not quiet and drng(300) == 0 then fadingOut = not fadingOut end
    if not quiet and drng(60) == 0 then now = now + ({ ${maxGapMs - 1} - lastWait, ${maxGapMs} - lastWait, ${maxGapMs + 1} - lastWait, 1500 })[drng(4) + 1] end
    if not quiet and now >= nextToggle then
      nextToggle = now + 3000 + drng(9000)
      for _, key in ipairs({ 'AntiInternalCheatV1', 'AntiInternalCheatV3', 'AntiInternalCheatV4' }) do
        if drng(3) == 0 then config[key] = not config[key] end
      end
      if not (config.AntiInternalCheatV1 or config.AntiInternalCheatV3 or config.AntiInternalCheatV4) then
        config.AntiInternalCheatV1 = true
      end
    end
    local ok, ms = coroutine.resume(worker)
    assert(ok, ms)
    lastWait = ms
    local keys = {}
    for key in pairs(strikes) do keys[#keys + 1] = key end
    table.sort(keys)
    local sig = {}
    for _, key in ipairs(keys) do sig[#sig + 1] = key .. ':' .. strikes[key].count end
    trace[tickIndex] = table.concat({
      #calls, calls[#calls] or '-', #reports, tostring(trustedSessionState.nuiFocusOwned), #sent,
      tostring(lastWait), table.concat(sig, ';'),
    }, ',')
  end
  return trace, counts, enabledCalls, #calls, #reports
end

local compared, windowsOpened, bans = 0, 0, 0
local rotReadsShipped, rotReadsPrevious, nativesShipped, nativesPrevious = 0, 0, 0, 0
local calmRotShipped, calmRotPrevious, calmNativesShipped, calmNativesPrevious = 0, 0, 0, 0
for seed = 1, ${seeds} do
  local mode = ({ 'normal', 'calm', 'cursor', 'cam', 'normal', 'rotNil', 'calm', 'clicky' })[seed % 8 + 1]
  local a, countsA, enabledA, callsA, reportsA = run(function(env) return variantBody(env) end, seed, mode, ${seconds})
  local b, countsB, enabledB, callsB, reportsB = run(function(env) return previousBody(env) end, seed, mode, ${seconds})
  assert(#a == #b)
  for tickIndex = 1, #a do
    if a[tickIndex] ~= b[tickIndex] then
      error('seed ' .. seed .. ' (' .. mode .. ') diverges at tick ' .. tickIndex .. '\\nshipped  ' .. a[tickIndex] .. '\\nprevious ' .. b[tickIndex])
    end
  end
  if mode ~= 'rotNil' then
    for name, n in pairs(countsB) do
      if name ~= 'GetFinalRenderedCamRot' then
        assert(countsA[name] == n, 'seed ' .. seed .. ': native ' .. name .. ' ' .. tostring(countsA[name]) .. ' vs ' .. n)
      end
    end
    for name in pairs(countsA) do assert(countsB[name] ~= nil, 'new native read ' .. name) end
    assert(enabledA == enabledB, 'seed ' .. seed .. ': enable-switch reads ' .. enabledA .. ' vs ' .. enabledB)
    rotReadsShipped = rotReadsShipped + (countsA.GetFinalRenderedCamRot or 0)
    rotReadsPrevious = rotReadsPrevious + (countsB.GetFinalRenderedCamRot or 0)
    local totalA, totalB = 0, 0
    for _, n in pairs(countsA) do totalA = totalA + n end
    for _, n in pairs(countsB) do totalB = totalB + n end
    nativesShipped, nativesPrevious = nativesShipped + totalA, nativesPrevious + totalB
    if mode == 'calm' then
      calmRotShipped = calmRotShipped + (countsA.GetFinalRenderedCamRot or 0)
      calmRotPrevious = calmRotPrevious + (countsB.GetFinalRenderedCamRot or 0)
      calmNativesShipped, calmNativesPrevious = calmNativesShipped + totalA, calmNativesPrevious + totalB
    end
    windowsOpened = windowsOpened + callsA
    bans = bans + reportsA
  else
    assert(callsA == 0 and callsB == 0, 'a camera rotation that never reads must never open a window')
  end
  compared = compared + 1
end
assert(windowsOpened > 200, 'the random play must open many windows, opened ' .. windowsOpened)
assert(bans >= 1, 'the random play must reach at least one ban, got ' .. bans)
assert(rotReadsShipped < rotReadsPrevious, 'camera rotation reads ' .. rotReadsShipped .. ' vs ' .. rotReadsPrevious)
assert(nativesShipped < nativesPrevious, 'natives ' .. nativesShipped .. ' vs ' .. nativesPrevious)
-- 0.7 at the 250 ms idle poll, 0.8 at 500 ms (2026-10-22): the shortcut only skips idle samples, and a slower
-- idle poll shrinks the idle share of all samples (the 40 ms window samples stay), so the ratio rises
-- although the total number of reads falls.
assert(calmRotShipped < calmRotPrevious * 0.8, 'calm play: camera rotation reads ' .. calmRotShipped .. ' vs ' .. calmRotPrevious)
assert(calmNativesShipped < calmNativesPrevious * 0.99, 'calm play: natives ' .. calmNativesShipped .. ' vs ' .. calmNativesPrevious)
LAST_SUMMARY = table.concat({ compared, windowsOpened, bans, calmRotShipped, calmRotPrevious, calmNativesShipped, calmNativesPrevious }, ',')
`;

function runSummary(shippedBlock, label, seeds, seconds) {
  const source = `${vector(shippedBlock, withPrevious, seeds, seconds)}\nreturn LAST_SUMMARY`;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
  if (loaded !== 0) throw new Error(`${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
  const status = lua.lua_pcall(L, 0, 1, 0);
  const text = to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return { ok: status === 0, text };
}

const run = runSummary(block, "shipped", 14, 400);
assert.ok(run.ok, run.text);
const [compared, windows, bans, rotShipped, rotPrevious, nativesShipped, nativesPrevious] = run.text.split(",").map(Number);

// Structure: the idle path no longer calls the helpers, and the rotation is read after the idle return.
assert.doesNotMatch(shippedSample, /IC\.cursor\(\)|IC\.reached\(|IC\.elapsed\(/);
assert.doesNotMatch(block, /function IC\.cursor\(/);
assert.ok(
  shippedSample.indexOf("GetFinalRenderedCamRot") > shippedSample.indexOf("local openDue"),
  "the camera rotation is read only after the idle return",
);
assert.match(shippedSample, /IC\.prev = \{ at = now, ped = ped, cx = cx, cy = cy, cam = cam \}/);

// Every weakened sample must diverge from the previous one.
const mutations = [
  ["the contiguity bound is exclusive", (s) => s.replace("<= IC.maxGapMs", "< IC.maxGapMs")],
  ["contiguity ignores a ped change", (s) => s.replace("prev ~= nil and prev.ped == ped and", "prev ~= nil and")],
  ["a cursor that is not a number is accepted", (s) => s.replace("Trusted.type(cursorX) == 'number' and ", "")],
  ["the cursor read is not protected", (s) => s.replace("guarded(NR.GetNuiCursorPosition)", "true, NR.GetNuiCursorPosition()")],
  ["the rotation guard is gone", (s) => s.replace("            if not ok or not rot then\n                IC.prev = nil\n                IC.close(now)\n                return IC.clear()\n            end\n", "")],
  ["a failing disabled-control read is ignored", (s) => s.replace("            if not (ok and pressed) then ok, pressed = guarded(NR.IsDisabledControlPressed, 0, 24) end\n", "")],
  ["an open window is not due", (s) => s.replace("and not probeDue and not openDue then return end", "and not probeDue then return end")],
  ["a probe is never due", (s) => s.replace("local probeDue = nextProbeAt == nil or (now - nextProbeAt) % 4294967296 < 2147483648", "local probeDue = false")],
  ["the fire press is not recorded", (s) => s.replace("if ok and pressed then IC.lastFireAt = now end", "if ok and pressed then end")],
  ["tab-out tracking is skipped", (s) => s.replace("            IC.trackTabOut(prev, contiguous, cx, cy, cam)\n", "")],
  ["the previous sample lacks the cursor", (s) => s.replace("IC.prev = { at = now, ped = ped, cx = cx, cy = cy, cam = cam }", "IC.prev = { at = now, ped = ped, cx = 0, cy = 0, cam = cam }")],
  ["an unreadable camera is tolerated", (s) => s.replace("if cx == nil or not cam or ped == 0 then", "if cx == nil or ped == 0 then")],
];
let caught = 0;
for (const [label, mutate] of mutations) {
  const mutatedSample = mutate(shippedSample);
  assert.notEqual(mutatedSample, shippedSample, `mutation did not apply: ${label}`);
  const mutatedBlock = block.replace(shippedSample, mutatedSample);
  const result = runSummary(mutatedBlock, label, 14, 400);
  assert.ok(!result.ok, `mutation survived: ${label}`);
  caught += 1;
}

console.log(
  `internalCheat idle sample (real Lua VM): PASS (${compared} seeded plays tick-identical to the previous sample, ` +
    `${windows} focus calls, ${bans} bans; calm play: camera rotation reads ${rotPrevious} -> ${rotShipped}, ` +
    `natives ${nativesPrevious} -> ${nativesShipped} (-${Math.round((1 - nativesShipped / nativesPrevious) * 100)}%), ${caught} mutations caught)`,
);
