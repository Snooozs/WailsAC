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
local clientOnly = {
    RequestStreamedTextureDict = true, FreezeEntityPosition = true, SetEntityCollision = true,
    SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true,
    SetPlayerWeaponDefenseModifier = true, SetPlayerWeaponDefenseModifier_2 = true,
    SetPlayerMeleeWeaponDefenseModifier = true, SetPlayerMaxArmour = true, SetPedArmour = true,
    AddArmourToPed = true, SetPedMaxHealth = true, SetEntityMaxHealth = true, SetSuperJumpThisFrame = true,
    SetVehicleTyresCanBurst = true, SetVehicleFuelLevel = true, SetVehicleCustomPrimaryColour = true,
    AttachEntityToEntity = true, DetachEntity = true, SetEntityVelocity = true, ApplyForceToEntity = true,
}
local compared, clientOnlySeen = 0, 0
for nativeName, rule in pairs(Trusted.InstalledStateRules) do
    local serverRule = WailsSessionSecurityPrivate.installedPersistentNativeRules[nativeName]
    if clientOnly[nativeName] then
        -- Hooked on the client alone: a server rule of the same name would start granting a server window.
        assert(serverRule == nil, nativeName .. ' must not have a server rule')
        clientOnlySeen = clientOnlySeen + 1
    else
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
check('client-only rules', clientOnlySeen, 21)

-- ---- hooks added for states no native was hooked for ----
-- frozen ped: one engine flag, so any integrated script that clears it ends every holder of it
reset()
observe('spawn', 'FreezeEntityPosition', 1)
check('frozen by a script', held('frozen'), true)
check('a frozen ped is not a frozen vehicle', held('vehicle-frozen'), false)
observe('other', 'FreezeEntityPosition', 1)
check('two scripts hold it', count(), 2)
observe('third', 'FreezeEntityPosition', 0)
check('any script unfreezing ends every holder', held('frozen'), false)
check('no holder left', count(), 0)
observe('spawn', 'FreezeEntityPosition', true)
check('frozen, boolean detail', held('frozen'), true)
ped = 12
check('a new ped is not held frozen', held('frozen'), false)
ped = 11
observe('spawn', 'FreezeEntityPosition', false)
check('unfrozen, boolean detail', held('frozen'), false)

-- the same native on the driven vehicle arrives as a table and is its own group
reset()
observe('garage', 'FreezeEntityPosition', { entityNetId = 5, value = 1 })
check('frozen vehicle held', held('vehicle-frozen'), true)
check('a frozen vehicle is not a frozen ped', held('frozen'), false)
vehicle = 701
check('another vehicle is not held', held('vehicle-frozen'), false)
vehicle = 700
observe('spawn', 'FreezeEntityPosition', 1)
observe('garage', 'FreezeEntityPosition', { entityNetId = 5, value = 0 })
check('unfreezing the vehicle keeps the ped holder', held('frozen'), true)
check('and ends the vehicle holder', held('vehicle-frozen'), false)

-- collision: held by the off value
reset()
observe('spawn', 'SetEntityCollision', 0)
check('collision off held', held('collision-off'), true)
observe('spawn', 'SetEntityCollision', 1)
check('collision on releases', held('collision-off'), false)
observe('garage', 'SetEntityCollision', { entityNetId = 5, value = 0 })
check('vehicle collision off held', held('vehicle-collision-off'), true)
check('not as the ped group', held('collision-off'), false)
observe('garage', 'SetEntityCollision', { entityNetId = 5, value = 1 })
check('vehicle collision on releases', held('vehicle-collision-off'), false)

-- player modifiers: only a value above the stock one is a state
reset()
for nativeName, group in pairs({
    SetPlayerWeaponDamageModifier = 'player-weapon-damage', SetPlayerMeleeWeaponDamageModifier = 'player-melee-damage',
    SetPlayerWeaponDefenseModifier = 'player-weapon-defense', SetPlayerWeaponDefenseModifier_2 = 'player-weapon-defense-2',
    SetPlayerMeleeWeaponDefenseModifier = 'player-melee-defense',
}) do
    observe('arena', nativeName, 1.0)
    check(nativeName .. ' at stock is no holder', held(group), false)
    observe('arena', nativeName, 1.5)
    check(nativeName .. ' above stock is held', held(group), true)
    check(nativeName .. ' holds only its own group', count(), 1)
    observe('arena', nativeName, 0.8)
    check(nativeName .. ' below stock releases', held(group), false)
    observe('arena', nativeName, 'x')
    check(nativeName .. ' ignores a non-number', count(), 0)
end

-- armour and health ceilings
reset()
observe('vest', 'SetPlayerMaxArmour', 100)
check('stock max armour is no holder', held('max-armour'), false)
observe('vest', 'SetPlayerMaxArmour', 200)
check('raised max armour held', held('max-armour'), true)
observe('vest', 'SetPedMaxHealth', 200)
check('stock max health is no holder', held('max-health'), false)
observe('vest', 'SetPedMaxHealth', 300)
check('raised max health held', held('max-health'), true)
observe('vest', 'SetEntityMaxHealth', 200)
check('either native lowers it again', held('max-health'), false)
ped = 12
observe('vest', 'SetEntityMaxHealth', 400)
ped = 11
check('max health of another ped is not this one', held('max-health'), false)

-- armour refills and velocity pushes fade on their own
reset()
observe('vest', 'SetPedArmour', 100)
check('armour refill held', held('armour'), true)
clock = clock + 4999
check('still inside the armour window', held('armour'), true)
clock = clock + 1
check('armour window over', held('armour'), false)
observe('vest', 'AddArmourToPed', 50)
check('added armour held', held('armour'), true)
reset()
observe('launchpad', 'SetEntityVelocity', true)
check('velocity push held', held('velocity'), true)
clock = clock + 3000
check('velocity window over', held('velocity'), false)
observe('launchpad', 'ApplyForceToEntity', true)
check('force push held', held('velocity'), true)

-- super jump is refreshed by the frame native and fades without it
reset()
observe('arena', 'SetSuperJumpThisFrame', true)
check('super jump held', held('superjump'), true)
clock = clock + 5000
check('super jump fades', held('superjump'), false)

-- vehicle states of the driven vehicle
reset()
observe('garage', 'SetVehicleTyresCanBurst', { entityNetId = 5, value = 0 })
check('bulletproof tyres held', held('tyres'), true)
observe('garage', 'SetVehicleTyresCanBurst', { entityNetId = 5, value = 1 })
check('burstable tyres release', held('tyres'), false)
observe('garage', 'SetVehicleFuelLevel', { entityNetId = 5, value = 150 })
check('a stock tank is no holder', held('fuel'), false)
observe('garage', 'SetVehicleFuelLevel', { entityNetId = 5, value = 151 })
check('a larger tank is held', held('fuel'), true)
observe('garage', 'SetVehicleFuelLevel', { entityNetId = 5, value = 60 })
check('a normal level releases', held('fuel'), false)
observe('paint', 'SetVehicleCustomPrimaryColour', { entityNetId = 5, value = 1 })
check('script colour held', held('vehicle-colour'), true)
clock = clock + 10000
check('script colour fades', held('vehicle-colour'), false)
observe('tow', 'AttachEntityToEntity', { entityNetId = 5, value = 1 })
check('attached by a script', held('vehicle-attached'), true)
observe('other', 'DetachEntity', { entityNetId = 5, value = 0 })
check('another script detaching does not release', held('vehicle-attached'), true)
observe('tow', 'DetachEntity', { entityNetId = 5, value = 0 })
check('the same script detaching releases', held('vehicle-attached'), false)
observe('tow', 'AttachEntityToEntity', 1)
check('a vehicle rule ignores a plain value', count(), 0)

-- vehicle protection: the two natives the ped holders already use, in their vehicle form
reset()
local variants = Trusted.InstalledVehicleVariantRules
check('ped rules carry their vehicle form', Trusted.InstalledStateRules.FreezeEntityPosition.onVehicle, variants.FreezeEntityPosition)
check('protection natives have no ped rule here', Trusted.InstalledStateRules.SetEntityInvincible, nil)
Trusted.recordInstalledState('garage', variants.SetEntityInvincible, { entityNetId = 5, value = 1 }, clock)
check('invincible vehicle held', Trusted.installedVehicleProtectionHeld(vehicle), true)
check('not for another vehicle', Trusted.installedVehicleProtectionHeld(701), false)
Trusted.recordInstalledState('garage', variants.SetEntityInvincible, { entityNetId = 5, value = 0 }, clock)
check('vulnerable again', Trusted.installedVehicleProtectionHeld(vehicle), false)
Trusted.recordInstalledState('garage', variants.SetEntityCanBeDamaged, { entityNetId = 5, value = 0 }, clock)
check('undamageable vehicle held', Trusted.installedVehicleProtectionHeld(vehicle), true)
Trusted.recordInstalledState('garage', variants.SetEntityCanBeDamaged, { entityNetId = 5, value = 1 }, clock)
check('damageable again', Trusted.installedVehicleProtectionHeld(vehicle), false)
Trusted.ENFORCE_INSTALLED_STATE_HOLDERS = false
Trusted.recordInstalledState('garage', variants.SetEntityInvincible, { entityNetId = 5, value = 1 }, clock)
check('not enforced: vehicle protection excuses nothing', Trusted.installedVehicleProtectionHeld(vehicle), false)

return 'ok:' .. cases
`;
}

const baseline = runLua(holderProgram(client, server));
assert.ok(baseline.ok, `shipped holder block failed: ${baseline.message}`);
const holderCases = Number(baseline.message.slice(3));

const holderMutations = [
  ["a stock modifier counts as a state",
    "return Trusted.type(detail) == 'number' and detail > rule.above",
    "return Trusted.type(detail) == 'number' and detail >= rule.above"],
  ["a vehicle call is recorded as the ped state",
    "if rule.onVehicle ~= nil and Trusted.type(detail) == 'table' then rule = rule.onVehicle end",
    ""],
  ["a cleared engine flag keeps the other holders",
    "if other.group == rule.group and other.ped == ped and other.vehicle == vehicle then",
    "if false then"],
  ["clearing the vehicle flag ends the ped holders too",
    "if other.group == rule.group and other.ped == ped and other.vehicle == vehicle then",
    "if other.ped == nil or other.ped ~= nil then"],
  ["one protection group answers for no vehicle",
    "        return Trusted.installedStateHeld('vehicle-invincible', nil, vehicle)\n            or Trusted.installedStateHeld('vehicle-undamageable', nil, vehicle)",
    "        return Trusted.installedStateHeld('vehicle-invincible', nil, vehicle)\n            and Trusted.installedStateHeld('vehicle-undamageable', nil, vehicle)"],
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

// ---- 3b. the state hooks of shared.lua: target, value and the one-second repeat filter ----
function stateHookProgram(shared) {
  const block = between(shared, "    local steadySeen = {}", "\n    -- A script acting on another player's ped, or creating a networked entity, tells Wails");
  return String.raw`
local clock = 1000
local function originalGetGameTimer() return clock end
local originalType = type
local wailsRuntimeExportsReady = true
local ownPed, ownPlayer, ownVehicle = 11, 3, 700
local pedReads, vehicleReads = 0, 0
local function clientPed(entity) pedReads = pedReads + 1; return entity == ownPed and entity or nil end
local function clientPlayer(player) return player == ownPlayer and player or nil end
local function vehicleTarget(vehicle) vehicleReads = vehicleReads + 1; return vehicle == ownVehicle and vehicle or nil end
local function vehicleStateDetail(vehicle, value) return { entityNetId = vehicle + 1, value = value } end
local hookArgument = {
    startupFlags = { SetPlayerWeaponDamageModifier = true, SetPlayerMeleeWeaponDamageModifier = true },
    second = function(_, value) return value end,
    yes = function() return true end,
    toggle = function(_, value) return (value == true or value == 1) and 1 or 0 end,
    flag = function(value) return (value == true or value == 1) and 1 or 0 end,
}
local hooks = {}
local function installHook(nativeName, action, predicate, detailResolver)
    hooks[nativeName] = hooks[nativeName] or {}
    table.insert(hooks[nativeName], { action = action, predicate = predicate, detail = detailResolver })
end
do
${block}
end
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2) end
end
local function hook(nativeName, index) return hooks[nativeName][index or 1] end
local function count(nativeName) return hooks[nativeName] and #hooks[nativeName] or 0 end

-- which natives are hooked, how often and under which category
for nativeName, expected in pairs({
    FreezeEntityPosition = 2, SetEntityCollision = 2, SetEntityInvincible = 1, SetEntityCanBeDamaged = 1,
    SetVehicleTyresCanBurst = 1, SetPlayerWeaponDamageModifier = 1, SetPlayerMeleeWeaponDamageModifier = 1,
    SetPlayerWeaponDefenseModifier = 1, SetPlayerWeaponDefenseModifier_2 = 1, SetPlayerMeleeWeaponDefenseModifier = 1,
    SetPlayerMaxArmour = 1, SetPedArmour = 1, AddArmourToPed = 1, SetPedMaxHealth = 1, SetEntityMaxHealth = 1,
    SetSuperJumpThisFrame = 1, SetVehicleFuelLevel = 1, SetVehicleCustomPrimaryColour = 1, AttachEntityToEntity = 1,
    DetachEntity = 1, SetEntityVelocity = 1, ApplyForceToEntity = 1,
}) do
    check(nativeName .. ' hook count', count(nativeName), expected)
end
local total = 0
for _ in pairs(hooks) do total = total + 1 end
check('no other native is hooked here', total, 22)
for nativeName, list in pairs(hooks) do
    for _, entry in ipairs(list) do
        if entry.action == 'movement' then error(nativeName .. ' must not be a movement observation') end
    end
end

-- ped form of a toggle: own ped only, same value inside a second is dropped
local freezePed, freezeVehicle = hook('FreezeEntityPosition', 1), hook('FreezeEntityPosition', 2)
check('own ped frozen is seen', freezePed.predicate(11, true), 11)
check('detail is 1/0', freezePed.detail(11, true), 1)
check('a repeat is dropped', freezePed.predicate(11, true), nil)
clock = clock + 999
check('still dropped inside a second', freezePed.predicate(11, 1), nil)
clock = clock + 1
check('seen again after a second', freezePed.predicate(11, true), 11)
check('a change is seen at once', freezePed.predicate(11, false), 11)
check('unfreeze detail', freezePed.detail(11, false), 0)
check('and back at once', freezePed.predicate(11, true), 11)
check('a foreign ped is never seen', freezePed.predicate(12, true), nil)
check('the vehicle form ignores the ped', freezeVehicle.predicate(11, true), nil)
check('the ped form ignores the vehicle', freezePed.predicate(700, true), nil)
check('own vehicle frozen is seen', freezeVehicle.predicate(700, true), 700)
local detail = freezeVehicle.detail(700, true)
check('vehicle detail carries the network id', detail.entityNetId, 701)
check('vehicle detail carries 1/0', detail.value, 1)
check('ped and vehicle are throttled apart', freezeVehicle.predicate(700, true), nil)
check('a foreign vehicle is never seen', freezeVehicle.predicate(701, true), nil)

-- before Wails answers nothing is looked at and nothing is remembered
wailsRuntimeExportsReady = false
local collisionPed = hook('SetEntityCollision', 1)
check('not ready: nothing seen', collisionPed.predicate(11, false), nil)
wailsRuntimeExportsReady = true
check('ready: the same call is seen', collisionPed.predicate(11, false), 11)
check('collision off detail', collisionPed.detail(11, false), 0)

-- vehicle forms of the two protection natives and the tyres
check('vehicle invincible seen', hook('SetEntityInvincible').predicate(700, true), 700)
check('ped invincible is not this hook', hook('SetEntityInvincible').predicate(11, true), nil)
check('vehicle undamageable seen', hook('SetEntityCanBeDamaged').predicate(700, false), 700)
check('undamageable detail', hook('SetEntityCanBeDamaged').detail(700, false).value, 0)
check('tyres seen', hook('SetVehicleTyresCanBurst').predicate(700, false), 700)
check('tyres category', hook('SetVehicleTyresCanBurst').action, 'vehicle')

-- player values
local damage = hook('SetPlayerWeaponDamageModifier')
check('own player modifier seen', damage.predicate(3, 2.0), 3)
check('modifier detail is the value', damage.detail(3, 2.0), 2.0)
check('same value dropped', damage.predicate(3, 2.0), nil)
check('new value seen', damage.predicate(3, 1.0), 3)
check('another player never seen', damage.predicate(4, 2.0), nil)
check('modifier category', damage.action, 'weapon')
check('player id 0 is a player', (function()
    ownPlayer = 0
    local seen = hook('SetPlayerMaxArmour').predicate(0, 200)
    ownPlayer = 3
    return seen
end)(), 0)

-- ped values
check('armour seen', hook('SetPedArmour').predicate(11, 100), 11)
check('armour detail', hook('SetPedArmour').detail(11, 100), 100)
check('armour repeat dropped', hook('SetPedArmour').predicate(11, 100), nil)
check('added armour is its own native', hook('AddArmourToPed').predicate(11, 100), 11)
check('max health of a foreign ped never seen', hook('SetPedMaxHealth').predicate(12, 500), nil)

-- super jump runs every frame
local jump = hook('SetSuperJumpThisFrame')
check('super jump seen', jump.predicate(3), 3)
for _ = 1, 30 do clock = clock + 16; check('frame repeat dropped', jump.predicate(3), nil) end
clock = clock + 600
check('seen again after a second', jump.predicate(3), 3)
check('super jump detail', jump.detail(3), true)

-- fuel: a normal level is silent until this resource reported a high one
local fuel = hook('SetVehicleFuelLevel')
vehicleReads = 0
for level = 100, 60, -1 do check('normal fuel is silent', fuel.predicate(700, level + 0.5), nil) end
check('normal fuel never reads the vehicle', vehicleReads, 0)
check('a high level is seen', fuel.predicate(700, 151), 700)
check('fuel detail carries the level', fuel.detail(700, 151).value, 151)
check('high repeat dropped', fuel.predicate(700, 180), nil)
check('the drop back is seen once', fuel.predicate(700, 90), 700)
check('then normal fuel is silent again', fuel.predicate(700, 89), nil)
clock = clock + 2000
check('a high level on a foreign vehicle is not seen', fuel.predicate(701, 200), nil)
check('and does not open the normal path', fuel.predicate(700, 80), nil)
check('a non-number is silent', fuel.predicate(700, 'full'), nil)

-- attach and detach are one state: neither hides the other
local attach, detach = hook('AttachEntityToEntity'), hook('DetachEntity')
check('attach seen', attach.predicate(700, 55), 700)
check('attach detail', attach.detail(700, 55).value, 1)
check('detach right after is seen', detach.predicate(700), 700)
check('detach detail', detach.detail(700).value, 0)
check('attach right after is seen', attach.predicate(700, 55), 700)
check('attach repeat dropped', attach.predicate(700, 55), nil)
check('attaching another entity is not seen', attach.predicate(55, 700), nil)

-- velocity: only a push above the on-foot ceiling, only on the own ped
local velocity = hook('SetEntityVelocity')
pedReads = 0
check('a small velocity is silent', velocity.predicate(11, 3.0, 4.0, 0.0), nil)
check('exactly the ceiling is silent', velocity.predicate(11, 9.5, 0.0, 0.0), nil)
check('small velocities never read the ped', pedReads, 0)
check('a push is seen', velocity.predicate(11, 20.0, 0.0, 5.0), 11)
check('a push on another entity is not seen', velocity.predicate(12, 20.0, 0.0, 5.0), nil)
check('a bad argument is silent', velocity.predicate(11, 'x', 0.0, 0.0), nil)
check('velocity is a stamina observation', velocity.action, 'stamina')
check('force on the own ped is seen', hook('ApplyForceToEntity').predicate(11), 11)
check('force on another entity is not', hook('ApplyForceToEntity').predicate(700), nil)
return 'ok:' .. cases
`;
}
let stateHookCases = 0;
{
  const result = runLua(stateHookProgram(sharedLua));
  assert.ok(result.ok, `state hooks failed: ${result.message}`);
  stateHookCases = Number(result.message.slice(3));
  for (const [label, from, to] of [
    ["a repeat is never dropped",
      "if seen and seen.target == target and seen.value == value and now >= seen.at and now - seen.at < 1000 then",
      "if false then"],
    ["a change is dropped like a repeat",
      "if seen and seen.target == target and seen.value == value and now >= seen.at and now - seen.at < 1000 then",
      "if seen and seen.target == target and now >= seen.at and now - seen.at < 1000 then"],
    ["hooks run before Wails answers",
      "if not wailsRuntimeExportsReady then return hookArgument.startupFlags[key] and target or nil end",
      "if false then return nil end"],
    ["every fuel level is reported",
      "if not high and not fuelHigh then return nil end",
      ""],
    ["a foreign vehicle opens the fuel path",
      "if target then fuelHigh = high end",
      "fuelHigh = high"],
    ["every velocity is a push",
      "            or x * x + y * y + z * z <= 90.25\n",
      ""],
    ["detach hides the next attach",
      "return steady('vehicle-attached', vehicleTarget(vehicle), 0)",
      "return steady('vehicle-attached', vehicleTarget(vehicle), 1)"],
    ["the vehicle form sees the ped",
      "return function(entity, toggle) return steady(key, vehicleTarget(entity), hookArgument.flag(toggle)) end",
      "return function(entity, toggle) return steady(key, clientPed(entity) or vehicleTarget(entity), hookArgument.flag(toggle)) end"],
  ]) {
    assert.ok(sharedLua.includes(from), `mutation anchor missing: ${label}`);
    assert.ok(!runLua(stateHookProgram(sharedLua.replace(from, to))).ok, `mutation survived: ${label}`);
    caught += 1;
  }
}
// The same hooks exist in shared.js, with the same targets and the same repeat filter.
{
  const jsBlock = between(sharedJs, "    const steadySeen = new Map();", "    // JavaScript counterpart of shared.lua's executor and thread guards.");
  const luaBlock = between(sharedLua, "    local steadySeen = {}", "\n    -- A script acting on another player's ped, or creating a networked entity, tells Wails");
  const luaHooked = new Set([...luaBlock.matchAll(/installHook\('(\w+)'/g)].map((match) => match[1]));
  for (const list of luaBlock.matchAll(/for _, nativeName in ipairs\(\{([^}]*)\}\) do/g)) {
    for (const match of list[1].matchAll(/'(\w+)'/g)) luaHooked.add(match[1]);
  }
  const jsHooked = new Set([...jsBlock.matchAll(/wrap\("(\w+)"/g)].map((match) => match[1]));
  for (const list of jsBlock.matchAll(/for \(const name of \[([^\]]*)\]\)/g)) {
    for (const match of list[1].matchAll(/"(\w+)"/g)) jsHooked.add(match[1]);
  }
  assert.equal(luaHooked.size, 22);
  assert.deepEqual([...jsHooked].sort(), [...luaHooked].sort(), "shared.js hooks the same state natives as shared.lua");
  assert.match(jsBlock, /if \(seen && seen\.target === target && seen\.value === value && now >= seen\.at && now - seen\.at < 1000\) return null;/);
  assert.match(jsBlock, /if \(!high && !fuelHigh\) return null;/);
  assert.match(jsBlock, /x \* x \+ y \* y \+ z \* z <= 90\.25\) return null;/);
  assert.doesNotMatch(luaBlock, /'movement'/, "a state hook is never a movement observation");
  assert.doesNotMatch(jsBlock, /"movement"/, "a state hook is never a movement observation");
  // Client only: on the server these natives would start granting action windows.
  const before = sharedLua.slice(0, sharedLua.indexOf("    local steadySeen = {}"));
  assert.ok(before.lastIndexOf("\nif not isServer then\n") > before.lastIndexOf("\nend\n"), "the state hooks sit in the client-only block");
  const serverCategories = between(server, "    installedActionNativeCategories = {", "\n    },");
  for (const native of ["FreezeEntityPosition", "SetEntityCollision", "SetPlayerWeaponDamageModifier", "SetPedArmour",
    "SetSuperJumpThisFrame", "SetVehicleFuelLevel", "DetachEntity", "SetVehicleTyresCanBurst"]) {
    assert.doesNotMatch(serverCategories, new RegExp(`\\b${native} = '`), `${native} must not be a server observation`);
  }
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
assert.equal(ruleNatives.length, 38, "holder rule list changed: update this test and the three hook lists");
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
assert.equal([...client.matchAll(/Trusted\.installedStateHeld\(/g)].length, 36,
  "a new holder consultation needs its own pin here (one definition, three in the vehicle helpers, 32 in lanes)");
for (const [pattern, lane] of [
  [/and PN\.GetEntityCollisionDisabled\(ped\)\s*and not Trusted\.installedStateHeld\('collision-off', ped\)\s*then\s*trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V1\)'\)/, "NoClip V1"],
  [/and not PN\.IsPedRunningRagdollTask\(ped\)\s*and not Trusted\.installedStateHeld\('collision-off', ped\)\s*then\s*trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V4\)'\)/, "NoClip V4"],
  [/and movement \/ \(movedForMs \/ 1000\.0\) >= 1\.0\s*and not Trusted\.installedStateHeld\('collision-off', ped\)\s*then\s*trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V15 \/ Susano\)'\)/, "NoClip V15"],
  [/local eligible = \(frozen == true or frozen == 1\)\s*and not Trusted\.installedStateHeld\('frozen', ped\)/, "NoClip V19"],
  [/legacyNcNative\('IsEntityPositionFrozen', false, ped\)\s*and not Trusted\.installedStateHeld\('frozen', ped\)\s*or legacyNcNative\('GetEntityCollisionDisabled', false, ped\)\s*and not Trusted\.installedStateHeld\('collision-off', ped\)\s*or \(height > 4\.0 and speed < 1\)/, "NoClip V33 (ped)"],
  [/legacyNcNative\('IsEntityPositionFrozen', false, vehicle\)\s*and not Trusted\.installedStateHeld\('vehicle-frozen', nil, vehicle\)\s*or legacyNcNative\('GetEntityCollisionDisabled', false, vehicle\)\s*and not Trusted\.installedStateHeld\('vehicle-collision-off', nil, vehicle\)/, "NoClip V33 (vehicle)"],
  [/if validSpeedState and not hasGrant\('movement'\)\s*and not Trusted\.installedStateHeld\('velocity', ped, nil, nil, speedNow\)\s*then/, "SpeedHack V68"],
  [/if \(health > 200 or maxHealth > 200\) and not Trusted\.installedStateHeld\('max-health', ped\)\s*or armour > 100 and not Trusted\.installedStateHeld\('max-armour'\)\s*then\s*report\('AntiOverrideHealthStats'/, "AntiOverrideHealthStats V79"],
  [/and armourValue - state\.lastArmourValue >= 40\s*and not Trusted\.installedStateHeld\('armour', ped, nil, nil, detectionNow\)\s*then/, "AntiInfiniteRefill V81"],
  [/and native\('IsPedDoingBeastJump', false, ped\)\s*and not Trusted\.installedStateHeld\('superjump', nil, nil, nil, detectionNow\)\s*then\s*report\('AntiSuperJump'/, "AntiSuperJump V86"],
  [/GetPlayerWeaponDamageModifier', 1\.0, playerId\) > 1\.0\s*and not Trusted\.installedStateHeld\('player-weapon-damage'\)\s*then[^\n]*\n[^\n]*\(V107\)/, "V107"],
  [/GetPlayerWeaponDefenseModifier', 1\.0, playerId\) > 1\.0\s*and not Trusted\.installedStateHeld\('player-weapon-defense'\)\s*then[^\n]*\n[^\n]*\(V108\)/, "V108"],
  [/GetPlayerWeaponDefenseModifier_2', 1\.0, playerId\) > 1\.0\s*and not Trusted\.installedStateHeld\('player-weapon-defense-2'\)\s*then[^\n]*\n[^\n]*\(V109\)/, "V109"],
  [/GetPlayerMeleeWeaponDefenseModifier', 1\.0, playerId\) > 1\.0\s*and not Trusted\.installedStateHeld\('player-melee-defense'\)\s*then[^\n]*\n[^\n]*\(V110\)/, "V110"],
  [/GetPlayerMeleeWeaponDamageModifier', 1\.0, playerId\) > 1\.0\s*and not Trusted\.installedStateHeld\('player-melee-damage'\)\s*then[^\n]*\n[^\n]*\(V111\)/, "V111"],
  [/native\('GetEntityCanBeDamaged', true, vehicle\) == false\s*and not Trusted\.installedVehicleProtectionHeld\(vehicle\)\s*then/, "AntiVehicleGodmode V127"],
  [/native\('GetEntityCollisionDisabled', false, vehicle\) == true\s*and not Trusted\.installedStateHeld\('vehicle-collision-off', nil, vehicle\)/, "NoClip V128"],
  [/fuel > 150\.0\s*and not Trusted\.installedStateHeld\('fuel', nil, vehicle\)\s*then/, "AntiVehicleFuel V130"],
  [/native\('GetVehicleTyresCanBurst', true, vehicle\) == false\s*and not Trusted\.installedStateHeld\('tyres', nil, vehicle\)\s*then/, "AntiBulletproofTires V132"],
  [/elseif not hasGrant\('vehicle'\) and not hasGrant\('appearance'\)\s*and not Trusted\.installedStateHeld\('vehicle-colour', nil, vehicle, nil, detectionNow\)\s*then/, "AntiRainbowVehicle V133"],
  [/native\('GetEntityAttachedTo', 0, vehicle\) ~= 0\s*and not Trusted\.installedStateHeld\('vehicle-attached', nil, vehicle\)\s*then/, "AntiAttachVehicles V135"],
]) assert.match(client, pattern, `${lane} must consult its holder`);

// The vehicle form of the two protection natives is recorded ahead of the ped holders and only for a table.
assert.match(exportBody, /if Trusted\.type\(detail\) == 'table' and Trusted\.InstalledVehicleVariantRules\[nativeName\] then\s*return Trusted\.recordInstalledState\(\s*invokingResource, Trusted\.InstalledVehicleVariantRules\[nativeName\], detail, now\s*\)\s*end\s*if Trusted\.InstalledProtectionStates\[nativeName\] then/);
const variantRules = between(client, "    Trusted.InstalledVehicleVariantRules = {", "\n    }\n");
assert.deepEqual([...variantRules.matchAll(/^\s+(\w+) = \{ group = '/gm)].map((match) => match[1]).sort(),
  ["FreezeEntityPosition", "SetEntityCanBeDamaged", "SetEntityCollision", "SetEntityInvincible"]);
for (const match of variantRules.matchAll(/bind = '(\w+)'/g)) assert.equal(match[1], "vehicle", "a vehicle form binds to the vehicle");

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

function startupFlagProgram(shared) {
  const args = between(shared, "local hookArgument = {", "\nlocal provenanceCheckedNatives");
  const deferred = between(shared, "function hookArgument.deferFlag(", "\nlocal observe = function(");
  return String.raw`
local originalType, originalPcall = type, pcall
local isServer, wailsRuntimeStartedOnce, wailsRuntimeExportsReady = false, false, false
local now, ped, player, blocked = 10, 100, 4, false
local observed, workers = {}, {}
local function PlayerPedId() return ped end
local function PlayerId() return player end
local function originalGetGameTimer() return now end
local function clientCallerProvenance() return blocked and 'injected' or nil end
local function originalCreateThread(callback) workers[#workers + 1] = coroutine.create(callback) end
local function originalWait(ms) coroutine.yield(ms) end
local originalExports = { Wails = { ObserveInstalledAction = function(_, name, detail, unmanaged)
    observed[name] = { detail = detail, unmanaged = unmanaged }
end } }
${args}
${deferred}
local function defer(...) hookArgument.deferFlag(...) end
local function flush()
    wailsRuntimeExportsReady = true
    for _, thread in ipairs(workers) do assert(coroutine.resume(thread)) end
    assert(#workers == 1, 'one readiness worker per resource')
end

defer('SetEntityInvincible', 100, 1)
defer('SetEntityInvincible', 100, 0)
defer('SetEntityCanBeDamaged', 99, 0)
defer('SetPlayerWeaponDamageModifier', 4, 8.0)
defer('SetSuperJumpThisFrame', 4, true)
blocked = true
defer('SetPlayerInvincible', 4, true)
blocked = false
flush()
assert(observed.SetEntityInvincible.detail == 0, 'pending off replaces pending on')
assert(observed.SetPlayerWeaponDamageModifier.detail == 8.0, 'persistent damage setter reaches Wails')
assert(observed.SetPlayerWeaponDamageModifier.unmanaged == false, 'provenance was checked when captured')
assert(observed.SetEntityCanBeDamaged == nil, 'old ped is no longer the target')
assert(observed.SetSuperJumpThisFrame == nil, 'frame state is never replayed')
assert(observed.SetPlayerInvincible == nil, 'unmanaged setter is not replayed')

workers, observed, wailsRuntimeExportsReady = {}, {}, false
defer('SetPlayerInvincible', 4, true)
now = now + 30001
flush()
assert(observed.SetPlayerInvincible == nil, 'expired startup state is never replayed')
return 'ok:8'
`;
}
const startupFlags = runLua(startupFlagProgram(sharedLua));
assert.ok(startupFlags.ok, `startup flags failed: ${startupFlags.message}`);
for (const [label, original, mutated] of [
  ["startup accepts unmanaged flags", "if not ok or finding ~= nil then return end\n    hookArgument.pendingFlags", "if not ok then return end\n    hookArgument.pendingFlags"],
  ["startup replays state on another target", "entry.target == currentTarget and ", ""],
  ["startup replays expired state", "(now - entry.at) % 4294967296 <= 30000", "true"],
]) {
  assert.ok(sharedLua.includes(original), `startup flag mutation anchor missing: ${label}`);
  assert.ok(!runLua(startupFlagProgram(sharedLua.replace(original, mutated))).ok, `mutation survived: ${label}`);
  caught += 1;
}

console.log(`Installed state holders (real Lua VM): PASS (${holderCases + textureCases + frameCases + stateHookCases + Number(startupFlags.message.slice(3))} cases, ${caught} mutations caught)`);
