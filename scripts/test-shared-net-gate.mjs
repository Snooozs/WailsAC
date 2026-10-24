#!/usr/bin/env node
// Two shortcuts in shared.lua's client half (2026-10-24), each compared with the code it replaced, frozen below,
// in real Lua VMs (fengari) over a seeded random program, plus mutations:
//   1. A net-event handler asks "did the server send this" before "does the policy ignore this name". For an event
//      that really comes from the server the second question (and its export call into Wails) is never asked; every
//      verdict stays the same.
//   2. The nine dynamic-guard natives (FreezeEntityPosition, SetEntityCollision, ...) check their 250 ms throttle in
//      the wrapper itself instead of through pcall and two functions; which calls get judged, and what is reported,
//      stays the same.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shipped = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "shared", "shared.lua"), "utf8").replace(/\r\n?/g, "\n");

const handlerGate = {
  shipped: `            if clientNetworkEvents[eventName] == true
                and not authoritativeServerCallback()
                and not isIgnoredEvent(eventName)
                and foreignLocalDispatchBlocked(eventName)`,
  frozen: `            if clientNetworkEvents[eventName] == true
                and not isIgnoredEvent(eventName)
                and not authoritativeServerCallback()
                and foreignLocalDispatchBlocked(eventName)`,
};
const nativeCheck = {
  shipped: `        function dynamicGuard.checkNative(nativeName) LPH_ATTRIBUTES(PRESET(FAST))
            reportDynamicGuard(nativeName, nativeName, false, false)
        end`,
  frozen: `        function dynamicGuard.checkNative(nativeName) LPH_ATTRIBUTES(PRESET(FAST))
            if dynamicGuard.due(nativeName, 250) then
                reportDynamicGuard(nativeName, nativeName, false, false)
            end
        end`,
};
const nativeWrapper = {
  shipped: `                    if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                        -- dynamicGuard.due, in place: most calls end here without a pcall or a second function
                        local now = hasGameTimer and originalGetGameTimer() or 0
                        local last = sampledAt[nativeName]
                        if not (last and now >= last and now - last < 250) then
                            sampledAt[nativeName] = now
                            originalPcall(dynamicGuard.checkNative, nativeName)
                        end
                    end
                    return originalNative(...)`,
  frozen: `                    if wailsRuntimeExportsReady and installedGuardSwitches.codeInjection then
                        originalPcall(dynamicGuard.checkNative, nativeName)
                    end
                    return originalNative(...)`,
};

function once(text, fragment, label) {
  const first = text.indexOf(fragment);
  assert.ok(first >= 0, `${label}: fragment not found, the shipped text changed`);
  assert.equal(text.indexOf(fragment, first + fragment.length), -1, `${label}: fragment is not unique`);
}
function swap(text, from, to, label) {
  once(text, from, label);
  return text.replace(from, () => to);
}
function frozenVariant(text) {
  let result = text;
  for (const [piece, label] of [[handlerGate, "handler gate"], [nativeCheck, "checkNative"], [nativeWrapper, "native wrapper"]]) {
    result = swap(result, piece.shipped, piece.frozen, label);
  }
  return result;
}
const frozen = frozenVariant(shipped);
assert.notEqual(frozen, shipped);

function runLua(source) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  source = "LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end " + source;
  const loadStatus = lauxlib.luaL_loadstring(state, to_luastring(source));
  if (loadStatus !== lua.LUA_OK) throw new Error(`Lua compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
  const runStatus = lua.lua_pcall(state, 0, 2, 0);
  if (runStatus !== lua.LUA_OK) throw new Error(`Lua run: ${to_jsstring(lua.lua_tostring(state, -1))}`);
  const result = [to_jsstring(lua.lua_tostring(state, -2)), Number(to_jsstring(lua.lua_tostring(state, -1)))];
  lua.lua_close(state);
  return result;
}

const mainFile = [
  "-- spawns the car",
  "function Coll() SetEntityCollision(1, true, true) return 0 end",
  "function Freeze() FreezeEntityPosition(1, true) return 0 end",
  "function Lock() SetVehicleDoorsLocked(1, 2) return 0 end",
].join("\n");

const prelude = (resource) => `
  CALLBACKS, DEFERRED, LOG, REPORTS, QUERIES = {}, nil, {}, {}, 0
  INVOKING, CLOCK = 'executor_resource', 1000
  source = 0
  RESOURCE = ${JSON.stringify(resource)}
  POLICY_IGNORED = { ['policy:ignored'] = true }
  INTEGRATED = { integrated_res = true }
  FILES = { ['managed_resource/client/main.lua'] = ${JSON.stringify(mainFile)} }
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return RESOURCE end
  function GetInvokingResource() return INVOKING end
  function GetResourceState(name) return name == 'stopped_res' and 'stopped' or 'started' end
  function GetGameTimer() return CLOCK end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 2 or 0 end
  function GetResourceMetadata(resource, key, index)
    if key == 'wails_shared_integration' then return INTEGRATED[resource] and '6' or nil end
    if key == 'client_script' then return ({ 'client/*.lua', '@Wails/stuff/shared/shared.lua' })[index + 1] end
    return nil
  end
  function LoadResourceFile(resource, filePath) return FILES[resource .. '/' .. filePath] end
  function AddEventHandler(eventName, callback)
    CALLBACKS[eventName] = CALLBACKS[eventName] or {}
    CALLBACKS[eventName][#CALLBACKS[eventName] + 1] = callback
    return #CALLBACKS[eventName]
  end
  function RegisterNetEvent() return true end
  function RemoveEventHandler() end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(CALLBACKS[eventName] or {}) do callback(...) end
  end
  function TriggerServerEvent() end
  function CreateThread(callback) if DEFERRED == false then return end DEFERRED = callback end
  function Wait() end
  function SetEntityCollision() LOG[#LOG + 1] = 'native:SetEntityCollision' end
  function FreezeEntityPosition() LOG[#LOG + 1] = 'native:FreezeEntityPosition' end
  function SetVehicleDoorsLocked() LOG[#LOG + 1] = 'native:SetVehicleDoorsLocked' end
  function GetNetworkTime() return CLOCK end
  GlobalState = {}
  Citizen = { InvokeNative = function() return 'native' end }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored(name) QUERIES = QUERIES + 1 return POLICY_IGNORED[name] == true end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:ReportInstalledInjection() return true end
  function exports.Wails:ReportInstalledThreadInjection() return true end
  function exports.Wails:ReportInstalledExecutorApi() return true end
  function exports.Wails:InstalledGuardState() return true, true, true end
  function exports.Wails:ReportInstalledDynamicGuard(name, finding)
    REPORTS[#REPORTS + 1] = 'dyn:' .. tostring(name) .. ':' .. tostring(finding)
    return true
  end
  function exports.Wails:ReportInstalledForeignTrigger(eventName, invoking)
    REPORTS[#REPORTS + 1] = 'foreign:' .. tostring(eventName) .. ':' .. tostring(invoking)
    return true
  end
  function exports.Wails:ReportInstalledDrop(kind, eventName)
    REPORTS[#REPORTS + 1] = 'drop:' .. tostring(kind) .. ':' .. tostring(eventName)
    return true
  end
`;

const driver = (seed, steps) => `
  load(FILES['managed_resource/client/main.lua'], '@@managed_resource/client/main.lua')()
  local contexts = { '@@managed_resource/client/main.lua', '=injected', '@@managed_resource/evil.lua' }
  local seed = ${seed}
  local function rnd(n) seed = (seed * 16807) % 2147483647 return seed % n + 1 end
  local out = {}
  local handled = {}
  local names = { 'foo:net', 'policy:ignored', '__cfx_nui:x', 'late:net', 'ox_lib:validateCallback' }
  for _, name in ipairs(names) do
    RegisterNetEvent(name, function(...) handled[#handled + 1] = name end)
  end
  local pairsOfSource = { { 65535, nil }, { 65535, 'executor_resource' }, { 0, 'executor_resource' }, { 0, nil },
    { 5, 'Wails' }, { 0, 'integrated_res' }, { 0, 'stopped_res' } }

  local function deliver(name, pair)
    source, INVOKING = pair[1], pair[2]
    local before = #REPORTS
    local results = {}
    for index, callback in ipairs(CALLBACKS[name] or {}) do
      local ok, result = pcall(callback, 'a', nil)
      results[#results + 1] = index .. ':' .. tostring(ok) .. ':' .. tostring(result)
    end
    local reports = {}
    for i = before + 1, #REPORTS do reports[#reports + 1] = REPORTS[i] end
    local text = 'deliver ' .. name .. ' ' .. tostring(pair[1]) .. '/' .. tostring(pair[2]) .. ' => ' .. table.concat(results, ' ')
      .. ' H[' .. table.concat(handled, ',') .. '] R[' .. table.concat(reports, ';') .. ']'
    handled = {}
    source, INVOKING = 0, 'executor_resource'
    return text
  end

  local function becomeReady()
    INVOKING = 'Wails'
    TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
    INVOKING = 'executor_resource'
    for _, callback in ipairs(CALLBACKS['onClientResourceStart'] or {}) do callback(GetCurrentResourceName()) end
    if DEFERRED then local d = DEFERRED DEFERRED = nil d() end
    DEFERRED = false
  end

  local function run(label, code, chunk)
    local fn = load(code, chunk)
    local reportsBefore, logBefore = #REPORTS, #LOG
    local ok, result = pcall(fn)
    local reports, logs = {}, {}
    for i = reportsBefore + 1, #REPORTS do reports[#reports + 1] = REPORTS[i] end
    for i = logBefore + 1, #LOG do logs[#logs + 1] = LOG[i] end
    return label .. '=' .. tostring(ok) .. ',' .. tostring(result) .. ' R[' .. table.concat(reports, ';') .. '] L[' .. table.concat(logs, ';') .. ']'
  end

  -- before Wails is ready every handler passes the event through
  for _, name in ipairs(names) do for _, pair in ipairs(pairsOfSource) do out[#out + 1] = deliver(name, pair) end end
  becomeReady()
  -- a clean call, then forged calls inside and after the 250 ms window of that native
  for _, call in ipairs({ { 'Coll()', 'SetEntityCollision(1, true, true)' }, { 'Freeze()', 'FreezeEntityPosition(1, true)' } }) do
    CLOCK = CLOCK + 6000
    out[#out + 1] = run('clean', 'return ' .. call[1], contexts[1])
    for _, gap in ipairs({ 100, 140, 11, 249, -2000 }) do
      CLOCK = CLOCK + gap
      out[#out + 1] = run('forged+' .. gap, 'return ' .. call[2], '=injected')
    end
    CLOCK = CLOCK + 6000
    out[#out + 1] = run('forgedLate', 'return ' .. call[2], '=injected')
  end
  local clockSteps = { 0, 1, 10, 100, 249, 250, 251, 1000, 4999, 5000, 6000, -500 }
  local natives = { 'return Coll()', 'return Freeze()', 'return Lock()', 'return SetEntityCollision(1, true, true)',
    'return FreezeEntityPosition(1, true)', 'return SetVehicleDoorsLocked(1, 2)' }
  for step = 1, ${steps} do
    CLOCK = CLOCK + clockSteps[rnd(#clockSteps)]
    local kind = rnd(5)
    if kind <= 2 then
      out[#out + 1] = deliver(names[rnd(#names)], pairsOfSource[rnd(#pairsOfSource)])
    else
      out[#out + 1] = run(step .. ':' .. kind, natives[rnd(#natives)], contexts[rnd(#contexts)])
    end
  end
  -- Wails stops: the ready flag drops, handlers drop the event, natives stay unjudged
  INVOKING = 'Wails'
  for _, callback in ipairs(CALLBACKS['onClientResourceStop'] or {}) do callback('Wails') end
  INVOKING = 'executor_resource'
  for _, name in ipairs(names) do for _, pair in ipairs(pairsOfSource) do out[#out + 1] = deliver(name, pair) end end
  out[#out + 1] = run('stopped', 'return SetEntityCollision(1, true, true)', '=injected')
  return table.concat(out, '\\n'), QUERIES
`;

function execute(sharedText, seed, steps) {
  return runLua(`${prelude("managed_resource")}\n${sharedText}\n${driver(seed, steps)}`);
}

function firstDifference(left, right) {
  const a = left.split("\n");
  const b = right.split("\n");
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return `line ${index + 1}\n  frozen:  ${a[index]}\n  shipped: ${b[index]}`;
  }
  return "no difference";
}

let steps = 0;
let savedQueries = 0;
const frozenRuns = new Map();
for (const seed of [20261024, 7]) {
  const [frozenTranscript, frozenQueries] = execute(frozen, seed, 120);
  frozenRuns.set(seed, frozenTranscript);
  const [shippedTranscript, shippedQueries] = execute(shipped, seed, 120);
  assert.equal(shippedTranscript, frozenTranscript,
    `seed ${seed}: a verdict changed, ${firstDifference(frozenTranscript, shippedTranscript)}`);
  assert.ok(shippedQueries <= frozenQueries, "the new order may only remove export calls");
  savedQueries += frozenQueries - shippedQueries;
  steps += frozenTranscript.split("\n").length;
}
assert.ok(savedQueries > 0, "server-sent events must no longer ask Wails whether the name is ignored");
assert.ok(steps > 250);

const mutations = [
  ["server-sent events are not trusted any more", "and not authoritativeServerCallback()\n                and not isIgnoredEvent(eventName)", "and not isIgnoredEvent(eventName)"],
  ["ignored names are blocked as foreign", "and not isIgnoredEvent(eventName)\n                and foreignLocalDispatchBlocked(eventName)", "and foreignLocalDispatchBlocked(eventName)"],
  ["throttle shorter", "now - last < 250) then", "now - last < 25) then"],
  ["throttle never remembers the sample", "sampledAt[nativeName] = now\n", "\n"],
  ["throttle ignores a clock that went back", "if not (last and now >= last and now - last < 250) then", "if not (last and now - last < 250) then"],
  ["throttle judges every call", "if not (last and now >= last and now - last < 250) then", "if true then"],
];
let caught = 0;
for (const [name, find, replacement] of mutations) {
  const mutant = swap(shipped, find, replacement, `mutation "${name}"`);
  let detected = false;
  for (const seed of [20261024]) {
    let transcript;
    try {
      [transcript] = execute(mutant, seed, 120);
    } catch {
      detected = true;
      break;
    }
    if (transcript !== frozenRuns.get(seed)) { detected = true; break; }
  }
  assert.ok(detected, `mutation survived: ${name}`);
  caught += 1;
}

console.log(`shared net gate: PASS (${steps} observable steps equal to the frozen code in 2 programs, ${savedQueries} export calls fewer, ${caught} mutations caught)`);
