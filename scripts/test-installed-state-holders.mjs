#!/usr/bin/env node
// Client-local holders for states an integrated script set on purpose (hidden ped, transparency,
// ragdoll off, spectator, night vision, voice range, weapon damage, vehicle power, stock menu
// textures). The shipped holder block of client.lua and the two dedicated hooks of shared.lua run in a
// real Lua VM (fengari), the shared.js predicate in a node vm. Then source mutations must each fail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const server = read("../Wails/stuff/server/server.lua");
const sharedLua = read("../Wails/stuff/shared/shared.lua");
const sharedJs = read("../Wails/stuff/shared/shared.js");

function between(source, start, end, inclusiveEnd = false) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return source.slice(first, inclusiveEnd ? last + end.length : last);
}

function runLua(code) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, to_luastring(code));
  const text = to_jsstring(lua.lua_tostring(L, -1) ?? to_luastring("nil"));
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK && text.startsWith("ok:"), message: text };
}

// ---- 1. the holder block of client.lua ----
function holderProgram(clientSource, serverSource) {
  const holderBlock = between(clientSource, "    -- BEGIN installed state holders", "    -- END installed state holders");
  const recentStamp = between(clientSource, "    function Trusted.recentStamp(stampedAt, now, windowMs)", "\n    end\n", true);
  const serverRules = between(serverSource, "    installedPersistentNativeRules = {", "    maxConcurrentEvidenceCaptures");
  const serverEvaluate = between(serverSource,
    "function WailsSessionSecurityPrivate.evaluateInstalledPersistentState(rule, detail)",
    "function WailsSessionSecurityPrivate.recordInstalledPersistentState(");
  return String.raw`
local clock = 50000
local ped, vehicle = 11, 700
local existing = {}
local devLogs = {}
local Trusted = { pairs = pairs, type = type, tonumber = tonumber, math = math, string = string, pcall = pcall,
    devLog = function(message) devLogs[#devLogs + 1] = message end }
local trustedSessionState = { installedStateHolders = {}, installedStateShadowAt = {} }
local protectedDynamicFunctions = {
    PlayerPedId = function() return ped end,
    GetVehiclePedIsIn = function(owner, last) assert(owner == ped and last == false); return vehicle end,
    DoesEntityExist = function(entity) return existing[entity] ~= false end,
}
local function privatePinnedNative(name)
    assert(name == 'GetGameTimer')
    return function() return clock end
end
do
${recentStamp}
${holderBlock}
end
local WailsSessionSecurityPrivate = {
${serverRules}
}
${serverEvaluate}

local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2)
    end
end
local function observe(resource, nativeName, detail)
    local rule = Trusted.InstalledStateRules[nativeName]
    assert(rule, 'no rule for ' .. nativeName)
    return Trusted.recordInstalledState(resource, rule, detail, clock)
end
local function held(group, scope) return Trusted.installedStateHeld(group, ped, vehicle, scope, clock) end
local function power() return Trusted.installedVehiclePowerHeld(vehicle, clock) end
local function count()
    local total = 0
    for _ in pairs(trustedSessionState.installedStateHolders) do total = total + 1 end
    return total
end
local function reset()
    trustedSessionState.installedStateHolders = {}
    trustedSessionState.installedStateShadowAt = {}
    devLogs, existing = {}, {}
    ped, vehicle = 11, 700
    Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = true
end

-- visibility: set by the off value, released by the on value, Lua (1/0) and JS (booleans) alike
check('nothing held at start', held('visibility'), false)
check('the recorder answers true', observe('garage', 'SetEntityVisible', 0), true)
check('hidden by a script', held('visibility'), true)
check('one holder', count(), 1)
observe('garage', 'SetEntityVisible', 0)
check('a repeat adds no holder', count(), 1)
observe('garage', 'SetEntityVisible', 1)
check('shown again', held('visibility'), false)
check('holder removed', count(), 0)
observe('garage', 'SetEntityVisible', false)
check('hidden, boolean detail', held('visibility'), true)
observe('garage', 'SetEntityVisible', true)
check('shown, boolean detail', held('visibility'), false)
check('one group does not answer for another', held('alpha'), false)

-- alpha
reset()
observe('creator', 'SetEntityAlpha', 100)
check('transparent', held('alpha'), true)
observe('creator', 'SetEntityAlpha', 180)
check('alpha 180 is not transparent', held('alpha'), false)
observe('creator', 'SetEntityAlpha', 179)
check('alpha 179 is', held('alpha'), true)
observe('creator', 'ResetEntityAlpha', 11)
check('reset releases', held('alpha'), false)
observe('creator', 'SetEntityAlpha', 'half')
check('an unreadable alpha sets nothing', held('alpha'), false)
observe('creator', 'SetEntityAlpha', 50)
observe('creator', 'SetEntityAlpha', 'half')
check('an unreadable alpha counts as not transparent, like on the server', held('alpha'), false)

-- the toggles
reset()
observe('belt', 'SetPedCanRagdoll', 0)
check('ragdoll off', held('ragdoll'), true)
observe('belt', 'SetPedCanRagdoll', 1)
check('ragdoll on', held('ragdoll'), false)
observe('admin', 'NetworkSetInSpectatorMode', 1)
check('spectating', held('spectator'), true)
observe('admin', 'NetworkSetInSpectatorModeExtended', 0)
check('the extended native releases the same group', held('spectator'), false)
observe('admin', 'NetworkSetInSpectatorMode', true)
check('spectating, boolean detail', held('spectator'), true)
observe('admin', 'NetworkSetInSpectatorMode', false)
check('spectate ended, boolean detail', held('spectator'), false)
observe('goggles', 'SetNightvision', 1)
check('night vision', held('nightvision'), true)
check('night vision is not thermal', held('seethrough'), false)
observe('goggles', 'SetSeethrough', 1)
check('thermal', held('seethrough'), true)
observe('goggles', 'SetNightvision', 0)
check('night vision off', held('nightvision'), false)
check('thermal stays', held('seethrough'), true)

-- ped binding
reset()
observe('garage', 'SetEntityVisible', 0)
ped = 12
check('another ped is not covered', held('visibility'), false)
ped = 11
check('the ped that was hidden is', held('visibility'), true)
observe('admin', 'SetNightvision', 1)
ped = 12
check('a state without a ped survives a ped change', held('nightvision'), true)

-- two resources
reset()
observe('a', 'SetEntityVisible', 0)
observe('b', 'SetEntityVisible', 0)
observe('a', 'SetEntityVisible', 1)
check('the other resource still holds', held('visibility'), true)
observe('b', 'SetEntityVisible', 1)
check('released by both', held('visibility'), false)

-- vehicle power
reset()
check('no power at start', power(), false)
observe('tuner', 'ModifyVehicleTopSpeed', { entityNetId = 5, value = 2.0 })
check('top speed raised', power(), true)
vehicle = 701
check('another vehicle is not covered', power(), false)
vehicle = 700
observe('tuner', 'ModifyVehicleTopSpeed', { entityNetId = 5, value = 1.0 })
check('top speed back to stock', power(), false)
observe('tuner', 'ModifyVehicleTopSpeed', { entityNetId = 5, value = 1.25 })
check('1.25 is not a boost', power(), false)
observe('tuner', 'ModifyVehicleTopSpeed', { entityNetId = 5, value = -3.0 })
check('a large negative modifier counts', power(), true)
observe('tuner', 'ModifyVehicleTopSpeed', 2.0)
check('a detail without a value changes nothing', power(), true)
reset()
vehicle = 0
observe('tuner', 'SetVehicleEnginePowerMultiplier', { entityNetId = 5, value = 40.0 })
check('on foot nothing is recorded', count(), 0)
vehicle = 700
observe('tuner', 'SetVehicleEnginePowerMultiplier', { entityNetId = 5, value = 40.0 })
check('engine power', power(), true)
clock = clock + 3600000
check('a persistent modifier does not expire', power(), true)
check('zero is no vehicle', Trusted.installedVehiclePowerHeld(0, clock), false)
check('nil is no vehicle', Trusted.installedVehiclePowerHeld(nil, clock), false)
reset()
observe('tuner', 'SetVehicleHandlingFloat', { entityNetId = 5, value = 0.1, field = 'fInitialDriveForce' })
check('a handling edit holds', power(), true)
vehicle = 701
observe('tuner', 'SetVehicleHandlingFloat', { entityNetId = 6, value = 0.1, field = 'fInitialDriveForce' })
check('each vehicle has its own holder', count(), 2)
observe('tuner', 'ModifyVehicleTopSpeed', { entityNetId = 6, value = 1.0 })
check('a release of one group leaves the other', power(), true)

-- frame natives go stale
reset()
observe('nitro', 'SetVehicleCheatPowerIncrease', { entityNetId = 5, value = 1.8 })
check('nitro', power(), true)
clock = clock + 4999
check('still held just under 5 s', power(), true)
clock = clock + 1
check('stale at 5 s', power(), false)
check('and removed', count(), 0)
observe('nitro', 'SetVehicleEngineTorqueMultiplier', { entityNetId = 5, value = 3.0 })
clock = clock + 4000
observe('nitro', 'SetVehicleEngineTorqueMultiplier', { entityNetId = 5, value = 3.0 })
clock = clock + 4000
check('a refresh keeps it', power(), true)
observe('nitro', 'SetVehicleEngineTorqueMultiplier', { entityNetId = 5, value = 1.0 })
check('the stock value releases at once', power(), false)

-- weapon damage, per weapon
reset()
observe('arena', 'SetWeaponDamageModifier', { weaponHash = 453432689, value = 2.0 })
check('this weapon', held('weapon-damage', '453432689'), true)
check('not another weapon', held('weapon-damage', '584646201'), false)
observe('arena', 'SetWeaponDamageModifier', { weaponHash = -1569615261, value = 1.5 })
check('a signed hash is normalised', held('weapon-damage', '2725352035'), true)
observe('arena', 'SetWeaponDamageModifier', { weaponHash = 453432689, value = 1.1 })
check('1.1 is stock', held('weapon-damage', '453432689'), false)
check('the other weapon stays', held('weapon-damage', '2725352035'), true)
observe('arena', 'N_0x4757f00bc6323cfe', { weaponHash = 453432689, value = 3.0 })
check('the hash-named native feeds the same group', held('weapon-damage', '453432689'), true)
observe('arena', 'SetWeaponDamageModifier', { value = 3.0 })
observe('arena', 'SetWeaponDamageModifier', 3.0)
check('a detail without a weapon adds nothing', count(), 2)

-- voice range
reset()
observe('megaphone', 'MumbleSetTalkerProximity', 25.0)
check('long range', held('voice-range'), true)
observe('megaphone', 'NetworkSetTalkerProximity', 19.9)
check('normal range releases', held('voice-range'), false)
observe('megaphone', 'MumbleSetTalkerProximity', 20)
check('20 counts', held('voice-range'), true)
observe('megaphone', 'MumbleSetTalkerProximity', 3e38)
check('an absurd range is not a script state', held('voice-range'), false)

-- menu textures: the stock dictionaries only
reset()
observe('rageui', 'RequestStreamedTextureDict', 'CommonMenu')
check('stock dictionary', held('menu-texture', 'commonmenu'), true)
check('not another dictionary', held('menu-texture', 'mpleaderboard'), false)
observe('rageui', 'RequestStreamedTextureDict', 'mymenu')
observe('rageui', 'RequestStreamedTextureDict', '__reaper18__')
observe('rageui', 'RequestStreamedTextureDict', 42)
observe('rageui', 'RequestStreamedTextureDict', string.rep('a', 65))
check('nothing else is held', count(), 1)
for _, name in ipairs({ 'commonmenutu', 'mpleaderboard', 'mpinventory', 'mplobby' }) do
    observe('rageui', 'RequestStreamedTextureDict', name)
    check('stock dictionary ' .. name, held('menu-texture', name), true)
end

-- the holder cap, and the purge of vehicles that no longer exist
reset()
for index = 1, 256 do
    vehicle = 1000 + index
    observe('tuner', 'SetVehicleHandlingFloat', { entityNetId = index, value = 1 })
end
check('256 holders', count(), 256)
vehicle = 5000
observe('tuner', 'SetVehicleHandlingFloat', { entityNetId = 999, value = 1 })
check('the cap refuses one more', power(), false)
check('still 256', count(), 256)
for index = 1, 10 do existing[1000 + index] = false end
observe('tuner', 'SetVehicleHandlingFloat', { entityNetId = 999, value = 1 })
check('dead vehicles make room', power(), true)
check('ten gone, one new', count(), 247)
vehicle = 1100
observe('tuner', 'ModifyVehicleTopSpeed', { entityNetId = 100, value = 1.0 })
check('a release still works at the cap', count(), 247)

-- the switch
reset()
observe('garage', 'SetEntityVisible', 0)
devLogs = {}
Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = false
check('not enforced: nothing is excused', held('visibility'), false)
check('not enforced: logged', #devLogs == 1 and devLogs[1]:find('would excuse visibility set by garage', 1, true) ~= nil, true)
held('visibility')
check('the log is throttled', #devLogs, 1)
clock = clock + 10000
held('visibility')
check('and comes back after 10 s', #devLogs, 2)
check('the holder is kept while not enforced', count(), 1)

-- dev log on change only
reset()
observe('garage', 'SetEntityVisible', 0)
observe('garage', 'SetEntityVisible', 0)
observe('garage', 'SetEntityVisible', 1)
observe('garage', 'SetEntityVisible', 1)
check('one line per change', #devLogs, 2)
check('held line', devLogs[1], 'script state held: visibility by garage')
check('released line', devLogs[2], 'script state released: visibility by garage')

-- the client rules answer like the server's persistent rules
local samples = { true, false, 1, 0, -1, 99, 100, 179, 179.9, 180, 255, 1.0, 1.25, 1.26, -2.0, 19.99, 20, 25, 3e38,
    'x', { toggle = true }, { toggle = false }, { weaponHash = 1, value = 1.1 }, { weaponHash = 1, value = 1.11 },
    { weaponHash = 1 } }
local compared = 0
for nativeName, rule in pairs(Trusted.InstalledStateRules) do
    local serverRule = WailsSessionSecurityPrivate.installedPersistentNativeRules[nativeName]
    if nativeName ~= 'RequestStreamedTextureDict' then
        assert(serverRule, nativeName .. ' has no server rule')
        check(nativeName .. ' group', rule.group, serverRule.group)
        check(nativeName .. ' mode', rule.mode, serverRule.mode)
        check(nativeName .. ' vehicle scope', rule.bind == 'vehicle', serverRule.scope == 'vehicle')
        for _, sample in ipairs(samples) do
            local detail = sample
            if rule.bind == 'vehicle' then detail = { entityNetId = 5, value = sample } end
            local mine = Trusted.evaluateInstalledState(rule, detail)
            local theirs = WailsSessionSecurityPrivate.evaluateInstalledPersistentState(serverRule, detail)
            if (mine == true) ~= (theirs == true) then
                error(nativeName .. ' answers differently for ' .. tostring(sample))
            end
            compared = compared + 1
        end
    end
end
check('rules compared', compared > 300, true)

return 'ok:' .. cases
`;
}

const baseline = runLua(holderProgram(client, server));
assert.ok(baseline.ok, `shipped holder block failed: ${baseline.message}`);
const holderCases = Number(baseline.message.slice(3));

const holderMutations = [
  ["a holder covers every ped",
    "if holder.group == group and (holder.ped == nil or holder.ped == ped)",
    "if holder.group == group"],
  ["a holder covers every vehicle",
    "and (holder.vehicle == nil or holder.vehicle == vehicle)",
    "and true"],
  ["the scope is ignored",
    "and (scope == nil or holder.scope == scope)",
    "and true"],
  ["a frame native never goes stale",
    "if holder.staleMs ~= nil and now ~= nil and (now - holder.seenAt) % 4294967296 >= holder.staleMs then",
    "if false then"],
  ["the switch is ignored",
    "elseif Trusted.ENFORCE_INSTALLED_STATE_HOLDERS == true then",
    "elseif true then"],
  ["a release keeps the holder",
    "            if holder then\n                holders[key] = nil\n",
    "            if holder then\n"],
  ["any texture is holdable",
    "if Trusted.HoldableMenuTextures[name] ~= true then return nil end",
    ""],
  ["every alpha counts as transparent",
    "return Trusted.type(detail) == 'number' and detail >= 0 and detail < 180",
    "return Trusted.type(detail) == 'number' and detail >= 0 and detail < 256"],
  ["every voice range counts",
    "return Trusted.type(detail) == 'number' and detail >= 20 and detail < 3e38",
    "return Trusted.type(detail) == 'number' and detail < 3e38"],
  ["every modifier counts as a boost",
    "return Trusted.type(detail) == 'number' and Trusted.math.abs(detail) > 1.25",
    "return Trusted.type(detail) == 'number'"],
  ["the cap is ignored",
    "if count >= Trusted.INSTALLED_STATE_HOLDER_LIMIT then return true end",
    ""],
  ["dead vehicles are never purged",
    "if existsOk and exists ~= true and exists ~= 1 then",
    "if false then"],
  ["a vehicle holder is recorded on foot",
    "if not vehicleOk or Trusted.type(current) ~= 'number' or current == 0 then return true end",
    "if not vehicleOk or Trusted.type(current) ~= 'number' then return true end"],
  ["an unreadable detail releases",
    "        if active == nil then return true end\n        local holders = trustedSessionState.installedStateHolders",
    "        local holders = trustedSessionState.installedStateHolders"],
  ["the shadow log is not throttled",
    "if not Trusted.recentStamp(shadow[group], stamp, 10000) then",
    "if true then"],
  ["weapons share one holder",
    "return Trusted.type(detail.value) == 'number' and detail.value > 1.1,\n                Trusted.string.format('%.0f', weapon % 4294967296)",
    "return Trusted.type(detail.value) == 'number' and detail.value > 1.1"],
];
let caught = 0;
for (const [label, from, to] of holderMutations) {
  assert.ok(client.includes(from), `mutation anchor missing: ${label}`);
  const result = runLua(holderProgram(client.replace(from, () => to), server));
  assert.ok(!result.ok, `mutation survived: ${label}`);
  caught += 1;
}

// ---- 2. the texture hook of shared.lua ----
function textureProgram(shared) {
  const hook = between(shared,
    "    if not guardOnly and type(_G['RequestStreamedTextureDict']) == 'function' then",
    "\n    installHook('DrawSprite', 'ui', nil, hookArgument.first)");
  return String.raw`
local clock, finding = 100000, nil
local guardOnly = false
local originalType, originalPcall, originalStringLower = type, pcall, string.lower
local function originalGetGameTimer() return clock end
local provenanceCalls = 0
local function clientCallerProvenance(name, flag)
    provenanceCalls = provenanceCalls + 1
    assert(name == 'RequestStreamedTextureDict' and flag == false)
    return finding
end
local sent, requested, threads = {}, {}, {}
local originalExports = { Wails = { ObserveInstalledAction = function(self, nativeName, detail, unmanaged)
    assert(nativeName == 'RequestStreamedTextureDict' and unmanaged == nil)
    sent[#sent + 1] = detail
end } }
local function originalCreateThread(fn) threads[#threads + 1] = coroutine.create(fn) end
local function originalWait(ms) assert(ms == 500); coroutine.yield() end
local wailsRuntimeExportsReady = true
local function plain(dict, flag)
    requested[#requested + 1] = tostring(dict) .. ':' .. tostring(flag)
    return 'loaded', 7
end
RequestStreamedTextureDict = plain
${hook}
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2)
    end
end
check('the native is wrapped', RequestStreamedTextureDict ~= plain, true)
local first, second = RequestStreamedTextureDict('commonmenu', true)
check('the call goes through', requested[1], 'commonmenu:true')
check('with its first result', first, 'loaded')
check('and its second', second, 7)
check('a stock dictionary is reported', sent[1], 'commonmenu')
RequestStreamedTextureDict('commonmenu', true)
RequestStreamedTextureDict('CommonMenu', true)
check('not again inside 30 s', #sent, 1)
check('and the caller is not walked again', provenanceCalls, 1)
check('every call still reaches the native', #requested, 3)
clock = clock + 29999
RequestStreamedTextureDict('commonmenu', true)
check('still quiet just under 30 s', #sent, 1)
clock = clock + 1
RequestStreamedTextureDict('CommonMenu', true)
check('reported again after 30 s, lower case', sent[2], 'commonmenu')
RequestStreamedTextureDict('my_menu', true)
RequestStreamedTextureDict('__reaper18__', true)
RequestStreamedTextureDict(nil, true)
RequestStreamedTextureDict(42)
check('other dictionaries are never reported', #sent, 2)
check('and never walk the caller', provenanceCalls, 2)
check('but reach the native', #requested, 9)

finding = 'injected'
RequestStreamedTextureDict('mpleaderboard', true)
check('an injected caller is not reported', #sent, 2)
check('it was checked', provenanceCalls, 3)
RequestStreamedTextureDict('mpleaderboard', true)
check('and is not rechecked at once', provenanceCalls, 3)
clock = clock + 1000
RequestStreamedTextureDict('mpleaderboard', true)
check('it is rechecked a second later', provenanceCalls, 4)
finding = nil
clock = clock + 1000
RequestStreamedTextureDict('mpleaderboard', true)
check('an honest caller is reported then', sent[3], 'mpleaderboard')

wailsRuntimeExportsReady = false
RequestStreamedTextureDict('mpinventory', true)
RequestStreamedTextureDict('mplobby', true)
check('before Wails answers nothing is sent', #sent, 3)
check('one waiter', #threads, 1)
coroutine.resume(threads[1])
coroutine.resume(threads[1])
check('the waiter keeps waiting', #sent, 3)
wailsRuntimeExportsReady = true
coroutine.resume(threads[1])
check('both are sent once Wails answers', #sent, 5)
local pending = {}
pending[sent[4]], pending[sent[5]] = true, true
check('the kept dictionaries', pending.mpinventory and pending.mplobby, true)
check('the waiter ended', coroutine.status(threads[1]), 'dead')
RequestStreamedTextureDict('mpinventory', true)
check('and they are throttled afterwards', #sent, 5)
wailsRuntimeExportsReady = false
clock = clock + 31000
RequestStreamedTextureDict('mpinventory', true)
check('a second wait starts its own waiter', #threads, 2)
return 'ok:' .. cases
`;
}
const textureBaseline = runLua(textureProgram(sharedLua));
assert.ok(textureBaseline.ok, `shipped texture hook failed: ${textureBaseline.message}`);
const textureCases = Number(textureBaseline.message.slice(3));
const textureMutations = [
  ["every dictionary is reported", "if name and menuTextureDicts[name] == true then", "if name then"],
  ["the 30 s throttle is gone", "if not last or now < last or now - last >= 30000 then", "if true then"],
  ["an injected caller is reported",
    "originalPcall(clientCallerProvenance, 'RequestStreamedTextureDict', false)\n                        managed = ok and finding == nil",
    "originalPcall(clientCallerProvenance, 'RequestStreamedTextureDict', false)\n                        managed = true"],
  ["a request before Wails answers is lost", "menuTextureHold.pending[name] = true", ""],
  ["the native is not called", "return original(textureDict, ...)", "return nil"],
  ["an injected caller is rechecked on every call",
    "if not managed then\n                        menuTextureHold.sentAt[name] = now - 29000",
    "if not managed then\n                        menuTextureHold.sentAt[name] = nil"],
];
for (const [label, from, to] of textureMutations) {
  assert.ok(sharedLua.includes(from), `mutation anchor missing: ${label}`);
  const result = runLua(textureProgram(sharedLua.replace(from, () => to)));
  assert.ok(!result.ok, `mutation survived: ${label}`);
  caught += 1;
}
{
  const guardOnly = runLua(textureProgram(sharedLua).replace("local guardOnly = false", "local guardOnly = true"));
  assert.ok(!guardOnly.ok && /the native is wrapped/.test(guardOnly.message), "monitor (guard only) gets no texture hook");
}

// ---- 3. the frame-native throttle of shared.lua ----
function frameProgram(shared, isServer) {
  const block = between(shared, "local frameVehicleNatives = {", "installHook('SetVehicleHandlingFloat'");
  return String.raw`
local isServer = ${isServer}
local clock = 1000
local function originalGetGameTimer() return clock end
local targetCalls = 0
local function vehicleTarget(vehicle) targetCalls = targetCalls + 1; return vehicle == 700 and vehicle or nil end
local function vehicleStateDetail() end
local predicates = {}
local function installHook(nativeName, action, predicate, detailResolver)
    assert(action == 'vehicle' and detailResolver == vehicleStateDetail)
    predicates[nativeName] = predicate
end
${block}
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2) end
end
check('persistent natives use the plain target', predicates.ModifyVehicleTopSpeed, vehicleTarget)
check('and the power multiplier', predicates.SetVehicleEnginePowerMultiplier, vehicleTarget)
check('and gravity', predicates.SetVehicleGravityAmount, vehicleTarget)
if isServer then
    check('the server keeps the plain target for frame natives', predicates.SetVehicleCheatPowerIncrease, vehicleTarget)
    return 'ok:' .. cases
end
local cheat, torque = predicates.SetVehicleCheatPowerIncrease, predicates.SetVehicleEngineTorqueMultiplier
check('frame natives get their own predicate', cheat ~= vehicleTarget and torque ~= vehicleTarget, true)
check('the first call is looked at', cheat(700), 700)
check('one target read', targetCalls, 1)
for _ = 1, 30 do clock = clock + 16; cheat(700) end
check('calls inside 500 ms are dropped before any read', targetCalls, 1)
check('the two natives are throttled apart', torque(700), 700)
clock = clock + 20
check('after 500 ms it is looked at again', cheat(700), 700)
clock = clock + 500
check('another vehicle is still refused', cheat(701), nil)
return 'ok:' .. cases
`;
}
let frameCases = 0;
for (const isServer of [false, true]) {
  const result = runLua(frameProgram(sharedLua, isServer));
  assert.ok(result.ok, `frame throttle (${isServer ? "server" : "client"}) failed: ${result.message}`);
  frameCases += Number(result.message.slice(3));
}
{
  const from = "if last and now >= last and now - last < 500 then return nil end";
  assert.ok(sharedLua.includes(from));
  assert.ok(!runLua(frameProgram(sharedLua.replace(from, ""), false)).ok, "mutation survived: frame natives are not throttled");
  caught += 1;
}

// ---- 4. the texture predicate of shared.js ----
{
  const block = between(sharedJs, "    const menuTextureDicts = new Set(", '    wrap("DrawSprite"');
  const context = {
    wailsRuntimeExportsReady: true,
    clock: 100000,
    captured: null,
    wrap(name, action, predicate, detailResolver) { context.captured = { name, action, predicate, detailResolver }; },
    GetGameTimer() { return context.clock; },
  };
  vm.runInNewContext(block, context);
  const { name, action, predicate, detailResolver } = context.captured;
  assert.equal(name, "RequestStreamedTextureDict");
  assert.equal(action, "ui");
  assert.equal(predicate("commonmenu"), true, "a stock dictionary is reported");
  assert.equal(predicate("CommonMenu"), false, "not again inside 30 s");
  context.clock += 30000;
  assert.equal(predicate("CommonMenu"), true, "again after 30 s");
  assert.equal(predicate("my_menu"), false, "other dictionaries are not reported");
  assert.equal(predicate(42), false);
  assert.equal(predicate(undefined), false);
  context.wailsRuntimeExportsReady = false;
  assert.equal(predicate("mplobby"), false, "nothing before Wails answers");
  context.wailsRuntimeExportsReady = true;
  assert.equal(predicate("mplobby"), true, "and the throttle was not spent while waiting");
  assert.equal(detailResolver("MpLobby"), "mplobby", "the detail is the lower-case name");
}

// ---- 5. static contracts ----
const rulesText = between(client, "    Trusted.InstalledStateRules = {", "\n    }\n");
const ruleNatives = [...rulesText.matchAll(/^\s+(\w+) = \{ group = '/gm)].map((match) => match[1]);
assert.equal(ruleNatives.length, 18, "holder rule list changed: update this test and the three hook lists");
const clientProvenance = between(client, "Trusted.ProvenanceCheckedObservationNatives = {", "\n    }");
const luaProvenance = between(sharedLua, "local provenanceCheckedNatives = {", "\n}");
const jsObserved = between(sharedJs, "const clientObservedNatives = new Set([", "]);");
const clientCategories = between(client, "Trusted.installedActionNativeCategories = {", "\n    }");
for (const native of ruleNatives) {
  assert.match(clientProvenance, new RegExp(`\\b${native} = true`), `${native}: provenance-checked on the client`);
  assert.match(luaProvenance, new RegExp(`\\b${native} = true`), `${native}: hooked by shared.lua on the client`);
  assert.ok(jsObserved.includes(`"${native}"`), `${native}: observed by shared.js on the client`);
  assert.match(clientCategories, new RegExp(`\\b${native} = '`), `${native}: has an action category`);
}
// The server never sees these observations, and none of them is a server-consumed native.
const serverConsumed = between(client, "Trusted.ServerConsumedObservationNatives = {", "\n    }");
for (const native of ruleNatives) {
  assert.doesNotMatch(serverConsumed, new RegExp(`\\b${native} = true`), `${native} must stay client-local`);
}
const holderBlock = between(client, "    -- BEGIN installed state holders", "    -- END installed state holders");
assert.doesNotMatch(holderBlock, /internalTriggerServerEvent|secureSend|grantPlayerAction|actionGrants|reportTamper/,
  "a holder is client-local: it sends nothing and grants nothing");
assert.match(client, /Trusted\.ENFORCE_INSTALLED_STATE_HOLDERS = true\n/);

// The export: an injected call is refused before the rule is looked up, the resource must carry marker 6,
// and the rule answers before the camera stamp (a night vision toggle is not a camera action).
const exportBody = between(client, "'ObserveInstalledAction', function(nativeName, detail, unmanaged)",
  "internalAddEventHandler('onClientResourceStop'");
const refusal = exportBody.indexOf("if unmanaged == true and Trusted.ProvenanceCheckedObservationNatives[nativeName] == true then");
const marker = exportBody.indexOf("if not markerOk or marker ~= '6' then return false end");
const rule = exportBody.indexOf("local stateRule = Trusted.InstalledStateRules[nativeName]");
const cameraStamp = exportBody.indexOf("trustedSessionState.installedCameraActionAt = now");
const filter = exportBody.indexOf("if Trusted.ServerConsumedObservationNatives[nativeName] ~= true then return true end");
assert.ok(refusal >= 0 && refusal < marker && marker < rule && rule < cameraStamp && cameraStamp < filter,
  "refusal, marker check, holder rule, camera stamp and server filter must keep this order");
assert.match(exportBody, /local now = privatePinnedNative\('GetGameTimer'\)\(\)\s*local stateRule = Trusted\.InstalledStateRules\[nativeName\]\s*if stateRule then\s*return Trusted\.recordInstalledState\(invokingResource, stateRule, detail, now\)\s*end\s*if action == 'camera'/);
assert.match(client, /for key, holder in Trusted\.pairs\(trustedSessionState\.installedStateHolders\) do\s*if holder\.resource == stoppedResource then\s*trustedSessionState\.installedStateHolders\[key\] = nil/,
  "a stopped resource loses its holders");

// Each lane asks for exactly its own group.
const lanePins = [
  [/or native\('IsPlayerCamControlDisabled', false, playerId\)\s*or Trusted\.installedStateHeld\('visibility', ped\)\s*or Trusted\.installedStateHeld\('alpha', ped\)\)\s*if menuFocused or transitionSettling or sceneHeld then\s*resetStrike\('invisible'\)/, "Invisible"],
  [/and not native\('IsEntityAttached', false, ped\)\s*and not Trusted\.installedStateHeld\('ragdoll', ped\)\s*then\s*if not native\('CanPedRagdoll', true, ped\) then/, "AntiNoRagdoll"],
  [/if enabled\('AntiSpectate'\) and not hasGrant\('camera'\)\s*and not Trusted\.installedStateHeld\('spectator'\)\s*then/, "AntiSpectate"],
  [/local active = \(native\('GetUsingnightvision', false\) and not Trusted\.installedStateHeld\('nightvision'\)\)\s*or \(native\('GetUsingseethrough', false\) and not Trusted\.installedStateHeld\('seethrough'\)\)/, "AntiNightVisions"],
  [/elseif native\('GetWeaponDamageModifier', 1\.0, weapon\) > 1\.1\s*and not Trusted\.installedStateHeld\('weapon-damage', nil, nil,\s*Trusted\.string\.format\('%\.0f', weapon % 4294967296\)\)\s*then\s*report\('AntiWeaponDamagesModifier', 'Player tried to use weapon damages modifier \(V106\)'\)/, "AntiWeaponDamagesModifier"],
  [/if enabled\('AntiVoiceExploits'\) and not Trusted\.installedStateHeld\('voice-range'\) then/, "AntiVoiceExploits"],
  [/if boostActive or Trusted\.installedVehiclePowerHeld\(vehicle, detectionNow\) then\s*sample\.boostVehicle = vehicle\s*sample\.lastVehicle = 0/, "AntiVehicleModifications"],
  [/if not textureAllowed\s*and native\('HasStreamedTextureDictLoaded', false, texture\)\s*and not Trusted\.installedStateHeld\('menu-texture', nil, nil, texture\)\s*then\s*confirm\(\s*'AntiLuaMenu'/, "AntiLuaMenu"],
];
for (const [pattern, lane] of lanePins) assert.match(client, pattern, `${lane} must consult its holder`);
assert.equal([...client.matchAll(/Trusted\.installedStateHeld\(/g)].length, 11,
  "a new holder consultation needs its own pin here (one definition, one in the vehicle helper, nine in lanes)");

// The holdable textures are the same five names in all three files, and all are judged by the lane.
const holdable = [...between(client, "Trusted.HoldableMenuTextures = {", "}").matchAll(/(\w+) = true/g)].map((m) => m[1]).sort();
const luaDicts = [...between(sharedLua, "local menuTextureDicts = {", "}").matchAll(/(\w+) = true/g)].map((m) => m[1]).sort();
const jsDicts = [...between(sharedJs, "const menuTextureDicts = new Set([", "]").matchAll(/"(\w+)"/g)].map((m) => m[1]).sort();
assert.deepEqual(holdable, ["commonmenu", "commonmenutu", "mpinventory", "mpleaderboard", "mplobby"]);
assert.deepEqual(luaDicts, holdable);
assert.deepEqual(jsDicts, holdable);
const menuTextures = between(client, "menuTextures = {", "}");
for (const name of holdable) assert.ok(menuTextures.includes(`'${name}'`), `${name} is a judged menu texture`);

// On the client a Lua and/or picks the target when the detail is false, so the boolean natives send 1/0.
assert.match(sharedLua, /installHook\('SetEntityVisible', 'appearance', playerPedTarget, hookArgument\.toggle\)/);
assert.match(sharedLua, /installHook\('SetPedCanRagdoll', 'appearance', playerPedTarget, hookArgument\.toggle\)/);
for (const native of ["NetworkSetInSpectatorMode", "NetworkSetInSpectatorModeExtended", "SetNightvision", "SetSeethrough"]) {
  assert.match(sharedLua, new RegExp(`installHook\\('${native}', 'camera', nil, hookArgument\\.flag\\)`));
}
assert.match(sharedLua, /flag = function\(value\)\s*return \(value == true or value == 1\) and 1 or 0\s*end,/);

console.log(`Installed state holders (real Lua VM): PASS (${holderCases + textureCases + frameCases} cases, ${caught} mutations caught)`);
