#!/usr/bin/env node
// Self-protection hardening that only closes evasions of checks which already exist:
//   - a table slot is compared with rawequal, so an __eq on a planted table cannot answer for it
//   - a key somebody else planted in a swept table is never run through its own __tostring
//   - the string slots that implicit method calls resolve through are re-checked where Wails sends
//   - the Citizen/string slots the Cfx scheduler reads on every event are re-checked on event entry
//   - a removed legacy authority fence is evidence once its mirrors exist
// The shipped helper blocks run in a real Lua VM. Every vector is also run against a mutated copy of the
// block (the old plain comparison, the old tostring) and must stop matching.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const client = fs.readFileSync(path.join(HERE, "../Wails/stuff/client/client.lua"), "utf8").replace(/\r\n?/g, "\n");

function blockBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `missing block start: ${startMarker.split("\n")[0]}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing block end after ${startMarker.split("\n")[0]}`);
  return source.slice(start, end);
}

function runLua(chunk) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const top = () => {
    const raw = lua.lua_tostring(L, -1);
    return raw ? to_jsstring(raw) : "";
  };
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(chunk));
  assert.equal(loaded, lua.LUA_OK, `vector must compile: ${top()}`);
  const status = lua.lua_pcall(L, 0, 1, 0);
  const text = top();
  lua.lua_close(L);
  assert.equal(status, lua.LUA_OK, `vector must run: ${text}`);
  return text;
}

const helperBlock = blockBetween(
  client,
  "-- these only report/repair what the sweeps already treat as tamper, just at the moment of use",
  "\n-- measure-only: the live runtime's shape",
);
const measureBlock = blockBetween(
  client,
  "-- measure-only: the live runtime's shape",
  "\nlocal WEAK_EXECUTION_ANOMALY_THRESHOLD = 3",
);
const fenceBlock = blockBetween(
  client,
  "    local function runAuthorityFence(context)",
  "\n    local function readAggregatePulse()",
);

const helperVector = (block) => `
LPH_ATTRIBUTES, VM, PRESET = function() end, function() end, function() end
NONE, FAST = false, false
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end

local findings = {}
local reportTamper = function(context, key) findings[#findings + 1] = context .. ':' .. key end
local function drain() local joined = table.concat(findings, ','); findings = {}; return joined end

local logs = {}
local clientDevMode = false
local invokingCalls, invoker = 0, nil
local protectedDynamicFunctions = {
  GetInvokingResource = function() invokingCalls = invokingCalls + 1 return invoker end,
}

local stringMetatable = getmetatable('')
local realIndex = stringMetatable.__index
local stringLib = {}
for key, value in pairs(string) do stringLib[key] = value end
local baselineLen, baselineSub, baselineFormat = stringLib.len, stringLib.sub, stringLib.format
local frozenBaseline = {}
for key, value in pairs(stringLib) do frozenBaseline[key] = value end

local citizen = { CreateThreadNow = function() end }
local Trusted = {
  type = type, pcall = pcall, rawget = rawget, rawset = rawset, tostring = tostring,
  getmetatable = getmetatable, debug = { setmetatable = debug.setmetatable },
  devLog = function(message) logs[#logs + 1] = message end,
  metatableSnapshots = { stringMetatable = stringMetatable, stringFields = { __index = realIndex } },
  citizenMemberBaseline = { CreateThreadNow = citizen.CreateThreadNow },
}
local nativeSnapshot = { rawequal = rawequal, Citizen = citizen }
local originalTableIdentities = { string = stringLib }
local frozenTableBaselines = { string = frozenBaseline }

${block}

local function restoreStringMetatable()
  debug.setmetatable('', stringMetatable)
  rawset(stringMetatable, '__index', realIndex)
end

-- sameObject: a planted table whose __eq answers true is not the original
local original = {}
local impostor = setmetatable({}, { __eq = function() return true end })
note('plain-comparison-fooled', impostor == original)
note('same-impostor', Trusted.sameObject(impostor, original))
note('same-itself', Trusted.sameObject(original, original))
note('same-nil', Trusted.sameObject(nil, original))
Trusted.rawequal = nil
note('same-without-rawequal', Trusted.sameObject(impostor, original))
Trusted.rawequal = rawequal

-- keyText: a planted key's __tostring never runs
local tostringRuns = 0
local planted = setmetatable({}, { __tostring = function() tostringRuns = tostringRuns + 1 error('boom') end })
note('key-planted', Trusted.keyText(planted))
note('key-planted-runs', tostringRuns)
note('key-string', Trusted.keyText('abc'))
note('key-number', Trusted.keyText(5))
note('key-function', Trusted.keyText(print))

-- checkStringApi
note('string-clean-ok', pcall(Trusted.checkStringApi))
note('string-clean', drain() == '')
stringLib.len = function() return -1 end
note('string-len-ok', pcall(Trusted.checkStringApi))
note('string-len', drain())
note('string-len-repaired', stringLib.len == baselineLen)
local fakeIndex = setmetatable({}, { __eq = function() return true end, __index = string })
rawset(stringMetatable, '__index', fakeIndex)
note('string-index-ok', pcall(Trusted.checkStringApi))
note('string-index', drain())
note('string-index-repaired', rawget(stringMetatable, '__index') == realIndex)
debug.setmetatable('', { __index = realIndex })
note('string-object-ok', pcall(Trusted.checkStringApi))
local objectFinding = drain()
local objectRepaired = getmetatable('') == stringMetatable
restoreStringMetatable()
note('string-object', objectFinding)
note('string-object-repaired', objectRepaired)
local savedSnapshots = Trusted.metatableSnapshots
Trusted.metatableSnapshots = nil
note('string-no-snapshot-ok', pcall(Trusted.checkStringApi))
note('string-no-snapshot', drain() == '')
Trusted.metatableSnapshots = savedSnapshots

-- eventEntryGuard
note('entry-clean-ok', pcall(Trusted.eventEntryGuard, 'gameEventTriggered'))
note('entry-clean', drain() == '')
citizen.CreateThreadNow = function() end
note('entry-citizen-ok', pcall(Trusted.eventEntryGuard, 'gameEventTriggered'))
note('entry-citizen', drain())
note('entry-citizen-repaired', citizen.CreateThreadNow == Trusted.citizenMemberBaseline.CreateThreadNow)
stringLib.sub = function() return '' end
stringLib.format = function() return '' end
pcall(Trusted.eventEntryGuard, 'x')
note('entry-string', drain())
note('entry-string-repaired', stringLib.sub == baselineSub and stringLib.format == baselineFormat)
local keptBaseline = Trusted.citizenMemberBaseline
Trusted.citizenMemberBaseline = nil
citizen.CreateThreadNow = function() end
pcall(Trusted.eventEntryGuard, 'x')
note('entry-no-baseline', drain() == '')
Trusted.citizenMemberBaseline = keptBaseline
citizen.CreateThreadNow = keptBaseline.CreateThreadNow

-- the engine-event probe is DevMode only, never enforced, and bounded
invoker = 'someresource'
pcall(Trusted.eventEntryGuard, 'gameEventTriggered')
note('probe-off-calls', invokingCalls)
clientDevMode = true
pcall(Trusted.eventEntryGuard, 'gameEventTriggered')
pcall(Trusted.eventEntryGuard, 'gameEventTriggered')
note('probe-on-calls', invokingCalls)
note('probe-on-logs', #logs)
pcall(Trusted.eventEntryGuard, 'wails:init')
note('probe-other-event-calls', invokingCalls)
invoker = nil
pcall(Trusted.eventEntryGuard, 'CEventGunShot')
note('probe-no-invoker-logs', #logs)
for index = 1, 80 do
  invoker = 'resource' .. index
  pcall(Trusted.eventEntryGuard, 'onClientResourceStart')
end
note('probe-capped', #logs)
note('probe-never-reports', drain() == '')
clientDevMode = false

-- the dropped-report counter logs the first drop and then every twentieth
logs = {}
for _ = 1, 41 do Trusted.noteDroppedDetectionReport('AimBot') end
note('dropped-logs', #logs)
note('dropped-count', Trusted.droppedDetectionReports)

return table.concat(results, '\\n')
`;

const expected = [
  "plain-comparison-fooled=true",
  "same-impostor=false",
  "same-itself=true",
  "same-nil=false",
  "same-without-rawequal=true",
  "key-planted=<table>",
  "key-planted-runs=0",
  "key-string=abc",
  "key-number=5",
  "key-function=<function>",
  "string-clean-ok=true",
  "string-clean=true",
  "string-len-ok=true",
  "string-len=global-library-member:string.len",
  "string-len-repaired=true",
  "string-index-ok=true",
  "string-index=string-metatable:field:__index",
  "string-index-repaired=true",
  "string-object-ok=true",
  "string-object=string-api:metatable-identity",
  "string-object-repaired=true",
  "string-no-snapshot-ok=true",
  "string-no-snapshot=true",
  "entry-clean-ok=true",
  "entry-clean=true",
  "entry-citizen-ok=true",
  "entry-citizen=citizen-member-shadow:CreateThreadNow",
  "entry-citizen-repaired=true",
  "entry-string=global-library-member:string.sub,global-library-member:string.format",
  "entry-string-repaired=true",
  "entry-no-baseline=true",
  "probe-off-calls=0",
  "probe-on-calls=2",
  "probe-on-logs=1",
  "probe-other-event-calls=2",
  "probe-no-invoker-logs=1",
  "probe-capped=64",
  "probe-never-reports=true",
  "dropped-logs=3",
  "dropped-count=41",
].join("\n");

assert.equal(runLua(helperVector(helperBlock)), expected, "the shipped helper block must behave as specified");

// Mutations: with the old behaviour back, the vector must notice.
const mutations = [
  ["plain comparison instead of rawequal", (b) => b.replace("return rawEqual(a, b)", "return a == b")],
  ["tostring of a planted key", (b) => b.replace(
    "    return '<' .. kind .. '>'",
    "    return Trusted.tostring(key)",
  )],
  ["no string.len re-check", (b) => b.replace("Trusted.rawget(stringLib, 'len') ~= expected", "false")],
  ["no metatable identity re-check", (b) => b.replace(
    "if readOk and not Trusted.sameObject(currentMetatable, stringMetatable) then",
    "if false then",
  )],
  ["no CreateThreadNow re-check", (b) => b.replace(
    "Trusted.rawget(citizen, 'CreateThreadNow') ~= expected",
    "false",
  )],
  ["probe runs outside DevMode", (b) => b.replace("if clientDevMode and Trusted.engineEventProbe", "if Trusted.engineEventProbe")],
  ["probe unbounded", (b) => b.replace("Trusted.engineEventProbeCount < 64", "true")],
];
for (const [label, mutate] of mutations) {
  const mutated = mutate(helperBlock);
  assert.notEqual(mutated, helperBlock, `mutation did not apply: ${label}`);
  let outcome;
  try {
    outcome = runLua(helperVector(mutated));
  } catch (error) {
    outcome = `threw: ${error.message}`;
  }
  assert.notEqual(outcome, expected, `the vector must catch: ${label}`);
}

// The runtime measurement only describes; it never reports tamper and never stops anything.
const candidateCount = [...measureBlock.matchAll(/\{ '[A-Za-z0-9.]+', Trusted\.[A-Za-z0-9.]+ \}/g)].length;
assert.ok(candidateCount >= 40, "the measurement covers the primitives the bootstrap trusts");
const measureVector = (block) => `
LPH_ATTRIBUTES, VM, PRESET = function() end, function() end, function() end
NONE, FAST = false, false
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end

local invokeNative, invokeNative2 = function() end, function() end
local nativeEnv = { _in = invokeNative, _in2 = invokeNative2 }
local function lazyWith(nativeEnv) return function() return nativeEnv end end
local function lazyWithout() return 1 end
local findings, logs = {}, {}
local clientDevMode = false
local Trusted = {
  type = type, pcall = pcall, xpcall = xpcall, tonumber = tonumber, tostring = tostring, error = error,
  rawget = rawget, rawset = rawset, rawequal = rawequal, setmetatable = setmetatable,
  getmetatable = getmetatable, pairs = pairs, next = next, ipairs = ipairs,
  string = { sub = string.sub, byte = string.byte, char = string.char, format = string.format,
    find = string.find, lower = string.lower, match = string.match, gsub = string.gsub },
  table = { concat = table.concat, sort = table.sort, insert = table.insert, pack = table.pack,
    unpack = table.unpack, remove = table.remove },
  math = { random = math.random, floor = math.floor, min = math.min, max = math.max, abs = math.abs },
  json = { encode = function() end, decode = function() end },
  coroutine = { running = coroutine.running, status = coroutine.status },
  Citizen = { Wait = function() end, InvokeNative = invokeNative },
  debug = { getinfo = debug.getinfo, getupvalue = debug.getupvalue, gethook = debug.gethook, sethook = debug.sethook },
  metatableSnapshots = { globalFields = { __index = lazyWith(nativeEnv) } },
  devLog = function(message) logs[#logs + 1] = message end,
}
local nativeSnapshot = { Citizen = { InvokeNative2 = invokeNative2 } }

${block}

local function measured(mutate)
  Trusted.runtimeMeasurements = {}
  if mutate then mutate() end
  local ok = pcall(Trusted.measureRuntime)
  return ok, table.concat(Trusted.runtimeMeasurements, ' || ')
end

local ok, text = measured()
note('clean-ok', ok)
note('clean-upvalues-none', text:find('with upvalues: none', 1, true) ~= nil)
note('clean-env', text:find('native loader env _in=ok _in2=ok metatable=none', 1, true) ~= nil)
note('clean-hooks', text:find('gethook=function sethook=function main=none thread-readable=yes', 1, true) ~= nil)

local counted = 0
local captured = 'x'
_, text = measured(function() Trusted.json.decode = function() captured = captured .. 'y' end end)
note('upvalue-listed', text:find('with upvalues: json.decode(1)', 1, true) ~= nil)
Trusted.json.decode = function() end

_, text = measured(function() nativeEnv._in = function() end end)
note('env-in-differs', text:find('_in=differs _in2=ok', 1, true) ~= nil)
nativeEnv._in = invokeNative
_, text = measured(function() nativeEnv._in2 = function() end end)
note('env-in2-differs', text:find('_in=ok _in2=differs', 1, true) ~= nil)
nativeEnv._in2 = invokeNative2
_, text = measured(function() setmetatable(nativeEnv, {}) end)
note('env-metatable-set', text:find('metatable=set', 1, true) ~= nil)
setmetatable(nativeEnv, nil)
_, text = measured(function() Trusted.metatableSnapshots.globalFields.__index = lazyWithout end)
note('env-missing', text:find('has no nativeEnv upvalue', 1, true) ~= nil)
_, text = measured(function() Trusted.metatableSnapshots.globalFields.__index = 'not a function' end)
note('loader-not-function', text:find('lazy native loader is not a function', 1, true) ~= nil)
Trusted.metatableSnapshots.globalFields.__index = lazyWith(nativeEnv)

_, text = measured(function() debug.sethook(function() end, 'l') end)
debug.sethook()
note('hook-set', text:find('main=set', 1, true) ~= nil)
_, text = measured(function() Trusted.debug.gethook, Trusted.debug.sethook = nil, nil end)
note('hook-api-missing', text:find('gethook=nil sethook=nil main=n/a thread-readable=n/a', 1, true) ~= nil)
Trusted.debug.gethook, Trusted.debug.sethook = debug.gethook, debug.sethook

note('measure-never-reports', #findings == 0)
note('measure-never-throws', (select(1, pcall(Trusted.measureRuntime))))

Trusted.runtimeMeasurements = { 'one', 'two' }
Trusted.flushRuntimeMeasurements()
note('flush-without-devmode', #logs)
clientDevMode = true
Trusted.flushRuntimeMeasurements()
note('flush-with-devmode', #logs)
Trusted.flushRuntimeMeasurements()
note('flush-once', #logs)

return table.concat(results, '\\n')
`;
const measureExpected = [
  "clean-ok=true",
  "clean-upvalues-none=true",
  "clean-env=true",
  "clean-hooks=true",
  "upvalue-listed=true",
  "env-in-differs=true",
  "env-in2-differs=true",
  "env-metatable-set=true",
  "env-missing=true",
  "loader-not-function=true",
  "hook-set=true",
  "hook-api-missing=true",
  "measure-never-reports=true",
  "measure-never-throws=true",
  "flush-without-devmode=0",
  "flush-with-devmode=2",
  "flush-once=2",
].join("\n");
assert.equal(runLua(measureVector(measureBlock)), measureExpected, "the shipped runtime measurement must describe, not decide");
const measureMutations = [
  ["upvalues not counted", (b) => b.replace("info.nups > 0", "false")],
  ["nativeEnv _in not compared", (b) => b.replace("Trusted.rawget(nativeEnv, '_in') == Trusted.Citizen.InvokeNative", "true")],
  ["flush ignores DevMode", (b) => b.replace("or not clientDevMode then return end", "then return end")],
  ["flush repeats", (b) => b.replace("Trusted.runtimeMeasurementsSent = true\n", "")],
];
for (const [label, mutate] of measureMutations) {
  const mutated = mutate(measureBlock);
  assert.notEqual(mutated, measureBlock, `mutation did not apply: ${label}`);
  let outcome;
  try {
    outcome = runLua(measureVector(mutated));
  } catch (error) {
    outcome = `threw: ${error.message}`;
  }
  assert.notEqual(outcome, measureExpected, `the measurement vector must catch: ${label}`);
}

// Dormant until a testbox has shown it is safe (AGENTS.md rule 2): both switches ship off.
assert.match(client, /Trusted\.ENFORCE_NUI_KEEP_INPUT_LIMIT = false\n/);
assert.match(client, /Trusted\.ENFORCE_PREEXISTING_WAILS_KICK = false\n/);

// A foreign NUI that keeps the game's input stops excusing the creator-style checks after 30 s, but only
// once the switch is on; off, the old behaviour holds and DevMode says what would change.
const focusBlock = blockBetween(
  client,
  "-- a foreign NUI that holds focus excuses the creator-style checks",
  "\nlocal detectionConfig = {}",
);
const focusVector = (block) => `
LPH_ATTRIBUTES, VM, PRESET = function() end, function() end, function() end
NONE, FAST = false, false
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end
local now = 0
local function readClientTimer() return now end
local logs = {}
local Trusted = { pcall = pcall, ENFORCE_NUI_KEEP_INPUT_LIMIT = false, devLog = function(m) logs[#logs + 1] = m end }
local trustedSessionState = { nuiFocusOwned = false }
local focused, keeping = false, false
local protectedDynamicFunctions = {
  IsNuiFocused = function() return focused end,
  IsNuiFocusKeepingInput = function() return keeping end,
}

${block}

local function reset() now = 0; logs = {}; Trusted.nuiKeepInputSince = nil; Trusted.nuiKeepInputSeenAt = 0
  Trusted.nuiKeepInputLogged = false; trustedSessionState.nuiFocusOwned = false; focused, keeping = false, false end
local function heldFor(totalMs, stepMs, fromMs)
  local last
  for elapsed = fromMs or 0, totalMs, stepMs do now = elapsed; last = Trusted.foreignNuiFocusExcuses() end
  return last
end

reset()
note('no-focus', Trusted.foreignNuiFocusExcuses())
focused = true; trustedSessionState.nuiFocusOwned = true
note('own-focus', Trusted.foreignNuiFocusExcuses())
reset(); focused = true
note('focus-without-input-forever', heldFor(600000, 5000))
reset(); focused, keeping = true, true
note('keep-input-29s', heldFor(29000, 1000))
note('keep-input-no-log-yet', #logs)
reset(); focused, keeping = true, true
note('keep-input-30s-dormant', heldFor(30000, 1000))
note('keep-input-30s-logged-once', #logs)
heldFor(120000, 1000, 31000)
note('keep-input-still-once', #logs)
reset(); focused, keeping = true, true
Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT = true
note('keep-input-29s-enforced', heldFor(29000, 1000))
reset(); focused, keeping = true, true
note('keep-input-30s-enforced', heldFor(30000, 1000))
reset(); focused, keeping = true, true
note('gaps-reset-the-clock', (function()
  local last
  for _, at in ipairs({ 0, 20000, 40000, 60000, 80000 }) do now = at; last = Trusted.foreignNuiFocusExcuses() end
  return last
end)())
reset(); focused, keeping = true, true
heldFor(25000, 1000)
focused = false; now = 26000
note('focus-ends', Trusted.foreignNuiFocusExcuses())
focused = true; now = 27000
note('restarts-after-focus-ends', Trusted.foreignNuiFocusExcuses())
now = 56000
note('clock-restarted', Trusted.foreignNuiFocusExcuses())
Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT = false
reset(); focused, keeping = true, true
local savedKeeping = protectedDynamicFunctions.IsNuiFocusKeepingInput
protectedDynamicFunctions.IsNuiFocusKeepingInput = nil
note('keep-input-native-missing', heldFor(120000, 5000))
protectedDynamicFunctions.IsNuiFocusKeepingInput = savedKeeping
protectedDynamicFunctions.IsNuiFocused = nil
note('focus-native-missing', Trusted.foreignNuiFocusExcuses())

return table.concat(results, '\\n')
`;
const focusExpected = [
  "no-focus=false",
  "own-focus=false",
  "focus-without-input-forever=true",
  "keep-input-29s=true",
  "keep-input-no-log-yet=0",
  "keep-input-30s-dormant=true",
  "keep-input-30s-logged-once=1",
  "keep-input-still-once=1",
  "keep-input-29s-enforced=true",
  "keep-input-30s-enforced=false",
  "gaps-reset-the-clock=true",
  "focus-ends=false",
  "restarts-after-focus-ends=true",
  "clock-restarted=true",
  "keep-input-native-missing=true",
  "focus-native-missing=true",
].join("\n");
assert.equal(runLua(focusVector(focusBlock)), focusExpected, "the shipped foreign-focus helper must behave as specified");
for (const [label, mutate] of [
  ["limit enforced although the switch is off", (b) => b.replace("return not Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT", "return false")],
  ["limit never ends the excuse", (b) => b.replace("return not Trusted.ENFORCE_NUI_KEEP_INPUT_LIMIT", "return true")],
  ["gaps do not restart the clock", (b) => b.replace("> Trusted.NUI_KEEP_INPUT_GAP_MS", "> 1e12")],
  ["own focus is excused", (b) => b.replace("if trustedSessionState.nuiFocusOwned then return false end", "")],
  ["missing keep-input native counts as playing", (b) => b.replace("if not keepOk then return true end", "if not keepOk then return false end")],
]) {
  const mutated = mutate(focusBlock);
  assert.notEqual(mutated, focusBlock, `mutation did not apply: ${label}`);
  let outcome;
  try {
    outcome = runLua(focusVector(mutated));
  } catch (error) {
    outcome = `threw: ${error.message}`;
  }
  assert.notEqual(outcome, focusExpected, `the focus vector must catch: ${label}`);
}

// A server relay of a cheat menu's event never bans the player it lands on; a local trigger still does.
const honeypotBlock = blockBetween(
  client,
  "        local function handleClientTriggerHoneypot()",
  "\n        internalRegisterNetEvent(eventName)",
);
const honeypotVector = (block) => `
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end
local globalEnvironment = {}
local bans, logs = {}, {}
local trustedBanPlayer = function(kind, reason) bans[#bans + 1] = kind .. ':' .. reason end
local Trusted = { rawget = rawget, devLog = function(m) logs[#logs + 1] = m end }
local eventName = 'antilynx8:crashuser'

${block.replace(/^ {8}/gm, "")}

local function fire(source)
  globalEnvironment.source = source
  bans, logs = {}, {}
  handleClientTriggerHoneypot()
  return #bans .. '/' .. #logs
end
note('from-server', fire(65535))
note('local-trigger-string-source', fire('cs'))
note('local-trigger-no-source', fire(nil))
note('another-player-number', fire(12))
note('ban-text', bans[1])

return table.concat(results, '\\n')
`;
const honeypotExpected = [
  "from-server=0/1",
  "local-trigger-string-source=1/0",
  "local-trigger-no-source=1/0",
  "another-player-number=1/0",
  "ban-text=AntiTriggerClientEvent:Triggered client honeypot event: antilynx8:crashuser",
].join("\n");
assert.equal(runLua(honeypotVector(honeypotBlock)), honeypotExpected, "the shipped honeypot handler must ignore server deliveries");
{
  const mutated = honeypotBlock.replace("== 65535 then", "== -1 then");
  assert.notEqual(mutated, honeypotBlock);
  let outcome;
  try {
    outcome = runLua(honeypotVector(mutated));
  } catch (error) {
    outcome = `threw: ${error.message}`;
  }
  assert.notEqual(outcome, honeypotExpected, "the vector must catch a honeypot that bans a server delivery");
}

// A Wails global that already exists before the chunk runs is logged in DevMode; the kick is dormant.
const preexistingBlock = blockBetween(
  client,
  "if preexistingWailsValue ~= nil then\n    queueLiveStateDevLog('warn', 'bootstrap cleared pre-existing Wails global')",
  "\nlocal function clearCurrentDebugHook(context)",
);
const preexistingVector = (block) => `
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end
local logs, sent = {}, {}
local function queueLiveStateDevLog(severity, message) logs[#logs + 1] = severity .. ':' .. message end
local trustedTriggerServerEvent = function(eventName, reason) sent[#sent + 1] = eventName .. ':' .. reason end
local Trusted = { pcall = pcall, ENFORCE_PREEXISTING_WAILS_KICK = false }
local preexistingWailsValue = nil

local function run()
${block}
  return 'continued'
end

note('no-global', run() .. '/' .. #logs .. '/' .. #sent)
preexistingWailsValue = {}
logs, sent = {}, {}
note('global-dormant', run() .. '/' .. #logs .. '/' .. #sent)
Trusted.ENFORCE_PREEXISTING_WAILS_KICK = true
logs, sent = {}, {}
note('global-enforced', tostring((run())) .. '/' .. #logs .. '/' .. #sent .. '/' .. tostring(sent[1]))

return table.concat(results, '\\n')
`;
const preexistingExpected = [
  "no-global=continued/0/0",
  "global-dormant=continued/1/0",
  "global-enforced=nil/1/1/wails:bootstrapCompromised:preexisting-wails-global",
].join("\n");
assert.equal(runLua(preexistingVector(preexistingBlock)), preexistingExpected, "the shipped pre-existing-global check must stay dormant");
{
  const mutated = preexistingBlock.replace("if Trusted.ENFORCE_PREEXISTING_WAILS_KICK then", "if true then");
  assert.notEqual(mutated, preexistingBlock);
  let outcome;
  try {
    outcome = runLua(preexistingVector(mutated));
  } catch (error) {
    outcome = `threw: ${error.message}`;
  }
  assert.notEqual(outcome, preexistingExpected, "the vector must catch a kick that is no longer dormant");
}

// A removed fence is evidence once its mirrors exist; before the first install it is not.
const fenceVector = (block) => `
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end
local findings, scriptErrors = {}, {}
local reportTamper = function(context, key) findings[#findings + 1] = context .. ':' .. key end
local function reportScriptError(label) scriptErrors[#scriptErrors + 1] = label end
local Trusted = { type = type, rawget = rawget, pcall = pcall, tostring = tostring }
local privateInternalApis, trustedDebugReferenceBaseline, nativeSnapshot = {}, {}, {}

${block}

local function drain() local joined = table.concat(findings, ','); findings = {}; return joined end
local fence = function() return true end
note('before-install', runAuthorityFence('worker:x'))
note('before-install-findings', drain() == '')
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = fence
note('removed-primary-mirror', runAuthorityFence('worker:x'))
note('removed-primary-mirror-finding', drain())
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = nil
nativeSnapshot.__wailsLegacyDetectionAuthorityFence = fence
note('removed-primary-native', runAuthorityFence('worker:x'))
note('removed-primary-native-finding', drain())
privateInternalApis.LegacyDetectionAuthorityFence = fence
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = fence
note('installed', runAuthorityFence('worker:x'))
note('installed-findings', drain() == '')
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = function() end
note('mirror-mismatch', runAuthorityFence('worker:x'))
note('mirror-mismatch-finding', drain())
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = fence
privateInternalApis.LegacyDetectionAuthorityFence = function() return false end
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = privateInternalApis.LegacyDetectionAuthorityFence
nativeSnapshot.__wailsLegacyDetectionAuthorityFence = privateInternalApis.LegacyDetectionAuthorityFence
note('fence-refuses', runAuthorityFence('worker:x'))
note('fence-refuses-errors', #scriptErrors)

return table.concat(results, '\\n')
`;
const fenceExpected = [
  "before-install=true",
  "before-install-findings=true",
  "removed-primary-mirror=false",
  "removed-primary-mirror-finding=wails-private-state-leak:legacy-authority-fence-removed",
  "removed-primary-native=false",
  "removed-primary-native-finding=wails-private-state-leak:legacy-authority-fence-removed",
  "installed=true",
  "installed-findings=true",
  "mirror-mismatch=false",
  "mirror-mismatch-finding=wails-private-state-leak:legacy-authority-fence-mirror",
  "fence-refuses=false",
  "fence-refuses-errors=1",
].join("\n");
assert.equal(runLua(fenceVector(fenceBlock)), fenceExpected, "the shipped authority-fence reader must behave as specified");
const fenceMutated = fenceBlock.replace(
  /if authorityFence == nil then\n[\s\S]*?\n            return true\n        end/,
  "if authorityFence == nil then return true end",
);
assert.notEqual(fenceMutated, fenceBlock, "fence mutation did not apply");
assert.notEqual(runLua(fenceVector(fenceMutated)), fenceExpected, "the vector must catch a fence that may vanish silently");

// Where the helpers are called is part of the contract.
assert.match(
  client,
  /trustedTriggerServerEvent = function\(eventName, \.\.\.\)\n\s*Trusted\.pcall\(Trusted\.checkStringApi\)\n\s*local payload = trustedMsgpackPackArgs\(\.\.\.\)\n\s*return trustedTriggerServerEventInternal\(eventName, payload, payload:len\(\)\)/,
  "the server send checks the string slots right before it measures the payload",
);
assert.match(
  client,
  /privateInternalApis\.TriggerLatentServerEvent = function\(eventName, bps, \.\.\.\)\n\s*Trusted\.pcall\(Trusted\.checkStringApi\)\n\s*local payload = trustedMsgpackPackArgs\(\.\.\.\)/,
  "the latent send checks the string slots too",
);
const eventWrapper = blockBetween(
  client,
  "    local wrappedCallback = function(...) LPH_ATTRIBUTES(VM(NONE))",
  "    local registrationOk, registration = Trusted.pcall(",
);
assert.ok(
  eventWrapper.indexOf("Trusted.pcall(Trusted.eventEntryGuard, eventName)")
    < eventWrapper.indexOf("Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')"),
  "the entry guard runs before the event handler and its authority fence",
);
assert.match(eventWrapper, /event-authority-fence-removed:/);
assert.ok(
  eventWrapper.indexOf("Trusted.pcall(Trusted.eventEntryGuard, eventName)")
    < eventWrapper.indexOf("local results = Trusted.table.pack(Trusted.pcall(trustedCallback, ...))"),
  "the entry guard runs before the callback",
);

// Every table slot comparison in the sweeps goes through rawequal.
for (const pattern of [
  /not sweepSame\(sweepRawget\(globalEnvironment, '_G'\), globalEnvironment\)/,
  /not sweepSame\(sweepRawget\(globalEnvironment, tableName\), original\)/,
  /original and not sweepSame\(sweepRawget\(globalEnvironment, tableName\), original\)/,
  /not tickSame\(tickRawget\(globalEnvironment, 'Citizen'\), citizenTable\)/,
  /local sweepSame, sweepKeyText = Trusted\.sameObject, Trusted\.keyText/,
  /local tickSame = Trusted\.sameObject/,
]) {
  assert.match(client, pattern);
}
for (const label of ["global-library-extra", "library-public-extra", "library-shadow"]) {
  assert.match(client, new RegExp(`reportTamper\\('${label}', tableName \\.\\. '\\.' \\.\\. sweepKeyText\\(member\\)\\)`));
}
assert.match(client, /reportTamper\('global-environment-metatable', sweepKeyText\(key\)\)/);
assert.match(client, /reportTamper\(context, 'extra:' \.\. Trusted\.keyText\(key\)\)/);
assert.doesNotMatch(client, /reportTamper\('global-library-extra', [^\n]*sweepTostring/);

// The entry guard reads the same Citizen baseline the member sweep restores from.
assert.match(client, /Trusted\.citizenMemberBaseline = wrappedCitizenMembers/);
assert.ok(
  client.indexOf("Trusted.citizenMemberBaseline = wrappedCitizenMembers")
    > client.indexOf("local CITIZEN_REMAINING_WATCHED_MEMBERS = {"),
  "the baseline is published after the watched members are collected",
);

// A bootstrap that gave up tells the server why once a session exists, instead of dying silently.
const rejectBlock = blockBetween(client, "    local function rejectNativeExecBootstrap(reason)", "\n    local requiredDynamicBridges");
assert.match(rejectBlock, /Trusted\.nativeExecBootstrapFault = reason/);
assert.match(rejectBlock, /queueLiveStateDevLog\('warn', 'native-exec bootstrap rejected: '/);
assert.match(
  client,
  /local bootstrapFault = Trusted\.nativeExecBootstrapFault\n\s*if bootstrapFault ~= nil then\n\s*Trusted\.nativeExecBootstrapFault = nil\n\s*reportScriptError\('native-exec-bootstrap', bootstrapFault\)/,
);

// Wails.Native never keeps a raw setter once the global slot is denied.
assert.match(
  client,
  /Trusted\.PublicSurface\.globalOverrides\[name\] = Trusted\.PublicSurface\.deny\n\s*updatePublicNativeEntry\(name, Trusted\.PublicSurface\.deny\)\n\s*Trusted\.rawset\(globalEnvironment, name, Trusted\.PublicSurface\.deny\)/,
);

// The name-based upvalue audit says how much of it can see anything.
assert.match(client, /closure upvalue audit by name resolves %d of %d targets/);

// A function reference in the local player's own replicated state bag (how a menu launders a native call
// through the engine's call-ref routine). Only the local player's bag is registered, so the handler does not
// run for every state bag change in range, and only a change this client replicated is judged: a server
// script that writes into the bag arrives with replicated=false and is never reported.
const bagWatchBlock = blockBetween(
  client,
  "    threadRuntime.create(function()\n        if Trusted.type(addStateBagChangeHandler) ~= 'function' then return end",
  "\n    local function isRappelVehicle(vehicle)",
);
const bagWatchVector = (block, scenario) => `
local results = {}
local function note(label, value) results[#results + 1] = label .. '=' .. tostring(value) end
local registrations, reports, scriptErrors = {}, {}, {}
local serverIdSequence = ${scenario.ids}
local idCalls, waits = 0, 0
local ownPlayer, bagOwner, switchOn = 7, 7, true
local function native(name, default, ...)
    if name == 'GetPlayerServerId' then
        idCalls = idCalls + 1
        return serverIdSequence[math.min(idCalls, #serverIdSequence)]
    elseif name == 'PlayerId' then return ownPlayer
    elseif name == 'GetPlayerFromStateBagName' then return bagOwner end
    return default
end
local function enabled(name) return switchOn and name == 'StateBagCrashPayload' end
local function report(kind, text) reports[#reports + 1] = kind .. ':' .. text end
local function reportScriptError(label) scriptErrors[#scriptErrors + 1] = label end
local Trusted = {
    type = type, pcall = pcall, tostring = tostring, rawget = rawget, next = next, coroutine = coroutine,
    table = table, WailsCoroutines = {}, Citizen = { Wait = function() waits = waits + 1 end },
}
local threadRuntime = { create = function(fn) fn() end }
local addStateBagChangeHandler = function(keyFilter, bagFilter, handler)
    registrations[#registrations + 1] = { key = keyFilter, bag = bagFilter, handler = handler }
    return 1
end

${block}

local function funcRef() return setmetatable({ __cfx_functionReference = 'cheat:1:77' }, { __call = function() end }) end
local function fire(value, replicated)
    local before = #reports
    registrations[1].handler('player:42', 'safeRun', value, 0, replicated)
    return #reports - before
end
note('registrations', #registrations)
if #registrations == 1 then
    note('key-filter', registrations[1].key)
    note('bag-filter', registrations[1].bag)
    note('reference', fire(funcRef(), true))
    note('nested-reference', fire({ inner = funcRef() }, true))
    note('not-replicated', fire(funcRef(), false))
    note('replicated-nil', fire(funcRef(), nil))
    note('string', fire('x', true))
    note('number', fire(5, true))
    note('plain-table', fire({ name = 'police', grade = 2 }, true))
    note('callback-field', fire({ callback = 'text' }, true))
    switchOn = false
    note('switched-off', fire(funcRef(), true))
    switchOn = true
    bagOwner = 99
    note('other-player-bag', fire(funcRef(), true))
    bagOwner = 7
    note('errors', #scriptErrors)
    note('lease-cleared', next(Trusted.WailsCoroutines) == nil)
end
note('waits', waits)
return table.concat(results, '\\n')
`;
const bagWatchExpected = [
  "registrations=1",
  "key-filter=nil",
  "bag-filter=player:42",
  "reference=1",
  "nested-reference=1",
  "not-replicated=0",
  "replicated-nil=0",
  "string=0",
  "number=0",
  "plain-table=0",
  "callback-field=0",
  "switched-off=0",
  "other-player-bag=0",
  "errors=0",
  "lease-cleared=true",
  "waits=0",
].join("\n");
assert.equal(
  runLua(bagWatchVector(bagWatchBlock, { ids: "{ 42 }" })),
  bagWatchExpected,
  "the shipped own-state-bag watcher must behave as specified",
);
{
  const waitsForId = runLua(bagWatchVector(bagWatchBlock, { ids: "{ 0, 0, 42 }" }));
  assert.equal(waitsForId, bagWatchExpected.replace("waits=0", "waits=2"), "it waits for the server id before registering");
  const neverJoined = runLua(bagWatchVector(bagWatchBlock, { ids: "{ 0 }" }));
  assert.equal(neverJoined, "registrations=0\nwaits=1200", "no id, no registration, and the wait is bounded");
}
for (const [label, mutate] of [
  ["a catch-all key filter", (text) => text.replace("addStateBagChangeHandler, nil, 'player:'", "addStateBagChangeHandler, 'lib:progressProps', 'player:'")],
  ["every bag instead of the own one", (text) => text.replace("addStateBagChangeHandler, nil, 'player:' .. Trusted.tostring(serverId)", "addStateBagChangeHandler, nil, ''")],
  ["server-written changes judged", (text) => text.replace("if replicated ~= true or Trusted.type(value) ~= 'table' then return end", "if Trusted.type(value) ~= 'table' then return end")],
  ["the switch ignored", (text) => text.replace("if not enabled('StateBagCrashPayload') then return end", "")],
  ["nested references missed", (text) => text.replace("for _ = 1, 8 do", "for _ = 1, 0 do")],
  ["another player's bag judged", (text) => text.replace("if native('GetPlayerFromStateBagName', -1, bagName) ~= native('PlayerId', -2) then return end", "")],
  ["any table is a reference", (text) => text.replace("local carriesReference = Trusted.rawget(value, '__cfx_functionReference') ~= nil", "local carriesReference = true")],
  ["no lease cleanup", (text) => text.replace("if runningThread and previousLease ~= true then Trusted.WailsCoroutines[runningThread] = nil end", "")],
]) {
  const mutated = mutate(bagWatchBlock);
  assert.notEqual(mutated, bagWatchBlock, `mutation did not apply: ${label}`);
  let outcome;
  try {
    outcome = runLua(bagWatchVector(mutated, { ids: "{ 42 }" }));
  } catch (error) {
    outcome = `threw: ${error.message}`;
  }
  assert.notEqual(outcome, bagWatchExpected, `the vector must catch: ${label}`);
}

console.log("bypass hardening: PASS (helpers, measurement, fence reader, focus helper, honeypot, pre-existing global, own state bag watcher and call sites; every vector has a rejected mutation)");
