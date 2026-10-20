#!/usr/bin/env node

// Hardening of the Wails-internal server events (AGENTS.md "Security-Härtung"): stop events from other
// resources, bounded policy tables, per-boot internal event names. Runs the shipped server.lua text in a
// real Lua VM (fengari), NOT a live FXServer test.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");
const serverLua = read("Wails/stuff/server/server.lua");
const ingressJs = read("Wails/stuff/server/ingress.js");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

function runLua(source) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    if (compiled !== lua.LUA_OK) return { ok: false, message: `compile: ${to_jsstring(lua.lua_tostring(state, -1))}` };
    const ran = lua.lua_pcall(state, 0, 0, 0);
    if (ran !== lua.LUA_OK) return { ok: false, message: to_jsstring(lua.lua_tostring(state, -1)) };
    return { ok: true, message: "" };
  } finally {
    lua.lua_close(state);
  }
}

let mutationsApplied = 0;
function mutate(source, from, to) {
  assert.ok(source.includes(from), `mutation anchor missing: ${from}`);
  mutationsApplied += 1;
  return source.replace(from, to);
}

// ---- 1. Stop events -------------------------------------------------------------------------------

const stopBlock = between(serverLua, "function Wails.genuineSelfStop(", "AddEventHandler('onResourceStop'");

const stopVector = (block) => `
local resourceName = 'Wails'
Wails = {}
local trustedPcall = pcall
local env = { invoker = nil, state = 'started', invokerThrows = false, stateThrows = false }
local trustedGetInvokingResource = function()
  if env.invokerThrows then error('boom') end
  return env.invoker
end
GetResourceState = function()
  if env.stateThrows then error('boom') end
  return env.state
end
${block}
local function check(expected, stopped, invoker, state, label, invokerThrows, stateThrows)
  env.invoker, env.state = invoker, state
  env.invokerThrows, env.stateThrows = invokerThrows == true, stateThrows == true
  local got = Wails.genuineSelfStop(stopped)
  assert(got == expected, label .. ': expected ' .. tostring(expected) .. ' got ' .. tostring(got))
end
check(false, 'other', nil, 'started', 'a stop of another resource is not ours')
check(true, 'Wails', nil, 'started', 'engine stop without an invoker')
check(true, 'Wails', '', 'started', 'empty invoker')
check(true, 'Wails', 'Wails', 'started', 'own invoker')
check(false, 'Wails', 'evil', 'started', 'foreign script while still started is a forged stop')
check(true, 'Wails', 'evil', 'stopping', 'foreign invoker but really stopping')
check(true, 'Wails', 'evil', 'stopped', 'foreign invoker but already stopped')
check(true, 'Wails', nil, 'started', 'invoker read fails', true, false)
check(true, 'Wails', 'evil', 'started', 'state read fails', false, true)
`;

const stopRun = runLua(stopVector(stopBlock));
assert.ok(stopRun.ok, `stop-event vector failed: ${stopRun.message}`);

const stopMutations = [
  ["foreign invoker is ignored", "if invokerOk and type(invoker) == 'string' and invoker ~= '' and invoker ~= resourceName then",
    "if false then"],
  ["state is ignored", "if stateOk and state == 'started' then return false end", "if stateOk then return false end"],
  ["every other resource name counts", "if stoppedResource ~= resourceName then return false end", ""],
];
for (const [name, from, to] of stopMutations) {
  const broken = runLua(stopVector(mutate(stopBlock, from, to)));
  assert.equal(broken.ok, false, `stop-event vector must fail for mutation: ${name}`);
  assert.doesNotMatch(broken.message, /^compile:/, `mutation must break behaviour, not syntax: ${name}`);
}

const stopHandlers = [...serverLua.matchAll(/AddEventHandler\('onResourceStop', function\(stoppedResource\)\n([^\n]*)/g)];
const wailsStopHandlers = stopHandlers.filter((match) => /genuineSelfStop/.test(match[1]));
assert.equal(wailsStopHandlers.length, 3, "all three Wails stop handlers must use Wails.genuineSelfStop");
assert.doesNotMatch(serverLua, /onResourceStop', function\(stoppedResource\)\n\s*if stoppedResource ~= resourceName then return end/);
assert.match(ingressJs, /on\('onResourceStop', \(stoppedResource\) => \{[\s\S]{0,700}GetResourceState\(currentResourceName\) === 'started'\) return;[\s\S]{0,80}clearInterval\(interlockTimer\)/);

// ---- 2. Bounded policy tables ----------------------------------------------------------------------

const tableBlock = between(
  serverLua,
  "function WailsSessionSecurityPrivate.allowInstalledEventPolicy(",
  "function WailsSessionSecurityPrivate.recordInstalledServerEventIntent(",
);

const tableVector = (block) => `
local clock = 0
function GetGameTimer() return clock end
local transportWatch, sessionTokens = {}, {}
local WailsSessionSecurityPrivate = {
  installedEventPolicyBuckets = {}, installedEventRejectLogs = {},
  installedEventPolicyBucketCount = 0, installedEventRejectLogCount = 0, installedEventSweptAt = 0,
  isCriticalInstalledEventName = function() return false end,
}
${block}
local P = WailsSessionSecurityPrivate
local function size(t) local n = 0; for _ in pairs(t) do n = n + 1 end; return n end
local function consistent(label)
  assert(P.installedEventPolicyBucketCount == size(P.installedEventPolicyBuckets), label .. ': bucket counter drifted '
    .. P.installedEventPolicyBucketCount .. ' vs ' .. size(P.installedEventPolicyBuckets))
  assert(P.installedEventRejectLogCount == size(P.installedEventRejectLogs), label .. ': reject-log counter drifted '
    .. P.installedEventRejectLogCount .. ' vs ' .. size(P.installedEventRejectLogs))
end
local payload = { valid = true, count = 1, bytes = 10, depth = 1 }
local function allow(src, eventName) return P.allowInstalledEventPolicy(src, 'res', 'res', eventName or 'evt', nil, payload) end

for src = 1, 1500 do assert(allow(src) == true, 'first call per player must pass') end
consistent('after the flood')
assert(size(P.installedEventPolicyBuckets) == 3000, 'two buckets per player expected, got ' .. size(P.installedEventPolicyBuckets))

clock = 2000
assert(allow(99999) == true)
consistent('first sweep')
assert(size(P.installedEventPolicyBuckets) == 3002, 'live buckets must survive a sweep, got ' .. size(P.installedEventPolicyBuckets))

clock = 6000
assert(allow(100000) == true)
consistent('second sweep')
assert(size(P.installedEventPolicyBuckets) == 4, 'expired buckets must be dropped, got ' .. size(P.installedEventPolicyBuckets))

clock = 20000
for call = 1, 40 do assert(allow(7, 'same') == true, 'call ' .. call .. ' within the per-event limit') end
assert(allow(7, 'same') == false, 'the 41st call in the window must be rate limited')
clock = 25001
assert(allow(7, 'same') == true, 'a new window starts after 5s')
clock = 40000
for call = 1, 120 do assert(allow(8, 'event' .. call) == true, 'aggregate call ' .. call) end
local ok, reason = allow(8, 'event121')
assert(ok == false and reason == 'aggregate-rate', 'the 121st distinct event in the window must hit the aggregate limit')

local logged = 0
P.logInstalledEventReject = function() logged = logged + 1 end
clock = 100000
P.noteInstalledEventRejection(1, 'invalid-intent', 'dup', 'res')
P.noteInstalledEventRejection(1, 'invalid-intent', 'dup', 'res')
assert(logged == 1, 'an identical rejection inside 5s must be logged once, got ' .. logged)
clock = 105001
P.noteInstalledEventRejection(1, 'invalid-intent', 'dup', 'res')
assert(logged == 2, 'the same rejection after 5s is logged again, got ' .. logged)

local longest = 0
P.noteInstalledEventRejection(2, 'invalid-intent', string.rep('x', 10000), string.rep('y', 10000))
for key in pairs(P.installedEventRejectLogs) do if #key > longest then longest = #key end end
assert(longest < 400, 'client controlled key parts must be clamped, longest key is ' .. longest)

clock = 200000
for index = 1, 1500 do P.noteInstalledEventRejection(3, 'invalid-intent', 'ev' .. index, 'res') end
consistent('reject-log flood')
assert(size(P.installedEventRejectLogs) >= 1500)
clock = 206000
P.noteInstalledEventRejection(3, 'invalid-intent', 'fresh', 'res')
consistent('reject-log sweep')
assert(size(P.installedEventRejectLogs) == 1, 'expired rejection entries must be dropped, got ' .. size(P.installedEventRejectLogs))
`;

const tableRun = runLua(tableVector(tableBlock));
assert.ok(tableRun.ok, `policy-table vector failed: ${tableRun.message}`);

const tableMutations = [
  ["the sweep never runs", "< 1024 then return end", "< 1024 or true then return end"],
  ["the sweep drops live buckets", ">= (bucket.windowMs or 5000)", ">= 0"],
  ["the bucket counter is not reset", "P.installedEventPolicyBucketCount = keptBuckets", ""],
  ["the reject-log counter is not reset", "P.installedEventRejectLogCount = keptLogs", ""],
  ["the event name is not clamped", "eventName = tostring(eventName):sub(1, 160)", "eventName = tostring(eventName)"],
  ["the resource name is not clamped", "resource = tostring(resource):sub(1, 128)", "resource = tostring(resource)"],
  ["the sweep keeps expired log entries", "if now < last or now - last >= 5000 then", "if now < last then"],
];
for (const [name, from, to] of tableMutations) {
  const broken = runLua(tableVector(mutate(tableBlock, from, to)));
  assert.equal(broken.ok, false, `policy-table vector must fail for mutation: ${name}`);
  assert.doesNotMatch(broken.message, /^compile:/, `mutation must break behaviour, not syntax: ${name}`);
}

// ---- 2b. A reported violation only comes from a resource the installer actually instrumented -----------

const violationBlock = between(
  serverLua,
  "exports('ReportInstalledEventViolation', function(serverId, violation, eventName)",
  "exports('RoutingSecretFor'",
);

const violationVector = (block) => `
local env = { invoker = 'shop', installed = true, rateOk = true, players = { [5] = 'victim' } }
local trustedGetInvokingResource = function() return env.invoker end
local banned = {}
local WailsSessionSecurityPrivate = {
  sharedInstallerCoverageRevision = 0,
  sharedInstallerResourceCatalog = {},
  isInstalledIntegrationResource = function() return env.installed end,
  allowIntegrationRequest = function() return env.rateOk end,
}
function GetPlayerName(id) return env.players[id] end
local function reportAndBanPlayer(id, detection, reason) banned[#banned + 1] = { id, detection, reason } end
local exportsTable = {}
local function exports(name, fn) exportsTable[name] = fn end
${block}
local report = exportsTable.ReportInstalledEventViolation
local function attempt(label, expectedOk, expectedReason, expectedBans)
  banned = {}
  local ok, reason = report(5, 'plaintext_route', 'some:event')
  assert(ok == expectedOk and reason == expectedReason, label .. ': got ' .. tostring(ok) .. ',' .. tostring(reason))
  assert(#banned == expectedBans, label .. ': expected ' .. expectedBans .. ' bans, got ' .. #banned)
end
attempt('no catalog loaded yet keeps the previous behaviour', true, nil, 1)
WailsSessionSecurityPrivate.sharedInstallerCoverageRevision = 1
attempt('a loaded catalog without this resource bans nobody', false, 'resource_not_cataloged', 0)
WailsSessionSecurityPrivate.sharedInstallerResourceCatalog.shop = { status = 'ignored' }
attempt('a cataloged but not instrumented resource bans nobody', false, 'resource_not_cataloged', 0)
WailsSessionSecurityPrivate.sharedInstallerResourceCatalog.shop = { status = 'instrumented' }
attempt('an instrumented resource reports as before', true, nil, 1)
env.installed = false
attempt('the marker check still comes first', false, 'resource_not_installed', 0)
`;

const violationRun = runLua(violationVector(violationBlock));
assert.ok(violationRun.ok, `violation vector failed: ${violationRun.message}`);
for (const [name, from, to] of [
  ["the catalog is not consulted", "if WailsSessionSecurityPrivate.sharedInstallerCoverageRevision > 0 then", "if false then"],
  ["any catalog status is enough", "or cataloged.status ~= 'instrumented' then", "then"],
  ["a missing catalog entry is tolerated", "if not cataloged or cataloged.status ~= 'instrumented' then", "if cataloged and cataloged.status ~= 'instrumented' then"],
]) {
  const broken = runLua(violationVector(mutate(violationBlock, from, to)));
  assert.equal(broken.ok, false, `violation vector must fail for mutation: ${name}`);
  assert.doesNotMatch(broken.message, /^compile:/, `mutation must break behaviour, not syntax: ${name}`);
}

// ---- 3. Per-boot internal event names --------------------------------------------------------------

assert.match(ingressJs, /function internalEventName\(baseName\) \{ return baseName \+ ':' \+ internalEventCapability; \}/);
assert.match(serverLua, /function Wails\.internalEvent\(baseName\)\n\s*return baseName \.\. ':' \.\. internalEventCapability\nend/);
assert.doesNotMatch(ingressJs, /TriggerEvent\('wails:(?:internal|push)/);
assert.doesNotMatch(ingressJs, /emit\(\s*'wails:transport:v2/);
assert.doesNotMatch(serverLua, /AddEventHandler\('wails:(?:internal|push|transport:v2)/);

const allowedPushTypes = new Set(
  [...between(ingressJs, "const ALLOWED_DOWNSTREAM_PUSH_TYPES = new Set([", "]);").matchAll(/'([^']+)'/g)].map((match) => match[1]),
);
const luaPushTypes = new Set(
  [...serverLua.matchAll(/AddEventHandler\(Wails\.internalEvent\('wails:push:([^']+)'\)/g)].map((match) => match[1]),
);
assert.deepEqual([...luaPushTypes].sort(), [...allowedPushTypes].sort(),
  "every pushed type needs a Lua handler on the per-boot name and vice versa");
for (const base of ["wails:internal:result", "wails:internal:fatal", "wails:transport:v2:message", "wails:transport:v2:violation"]) {
  assert.ok(serverLua.includes(`AddEventHandler(Wails.internalEvent('${base}')`), `server.lua must register ${base} on the per-boot name`);
  assert.ok(ingressJs.includes(`internalEventName('${base}')`), `ingress.js must send ${base} on the per-boot name`);
}
assert.ok(ingressJs.includes("internalEventName('wails:push:' + message.type)"), "pushes must use the per-boot name");

console.log(`Internal event hardening: PASS (${mutationsApplied} mutations detected, ${luaPushTypes.size} push types matched)`);
