#!/usr/bin/env node
// Holder mirror: a state an integrated script holds on the client (invincibility, hidden ped, script
// camera, ...) is reported to the server so the matching server lane does not judge it. The shipped
// blocks of client.lua and server.lua run in a real Lua VM (fengari) against a stubbed world, then a
// list of source mutations must each make the run fail. The mirror is read-only: it never is a grant.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const shippedServer = read("../Wails/stuff/server/server.lua");
const shippedClient = read("../Wails/stuff/client/client.lua");
const shippedIngress = read("../Wails/stuff/server/ingress.js");

function between(source, start, end, inclusiveEnd = false) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return source.slice(first, inclusiveEnd ? last + end.length : last);
}

function serverProgram(server) {
  const timers = between(server, "function WailsSessionSecurityPrivate.timerDelta(later, earlier)", "function WailsSessionSecurityPrivate.timerReached(now, deadline)");
  const mirror = between(server, "-- BEGIN client holder mirror", "-- END client holder mirror");
  return String.raw`
local clock = 500000
function GetGameTimer() return clock end
local pedOverride
function GetPlayerPed(id) return pedOverride or 1000 + id end
function NetworkGetNetworkIdFromEntity(ped) return ped + 500 end
local weapons, weaponThrows = {}, false
function GetSelectedPedWeapon(ped)
    if weaponThrows then error('unreadable') end
    return weapons[ped] or 2725352035
end
local devLogs = {}
local function logPlayerDev(src, message) devLogs[#devLogs + 1] = { src = src, message = message } end
local integrated = { esx_ambulancejob = true, qb_spawn = true, ['my-garage.v2'] = true }
local trail = {}
WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    connectionEpochs = { [5] = 1, [7] = 1 },
    cheatIncidents = {},
    unarmedWeaponHash = 2725352035,
}
local P = WailsSessionSecurityPrivate
P.isInstalledIntegrationResource = function(name) return integrated[name] == true end
P.noteScriptAction = function(target, origin, resource, nativeName, category, outcome)
    trail[#trail + 1] = { target = target, origin = origin, resource = resource, group = nativeName,
        category = category, outcome = outcome }
    return true
end
${timers}
${mirror}

local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2)
    end
end
local function note(src, resource, group, active, netId, pedNetId)
    return P.noteClientHolder(src, { resource = resource, group = group, active = active, netId = netId, pedNetId = pedNetId })
end
local function excuses(src, lane, netId) return P.clientHolderExcuses(src, lane, nil, netId) end
local function devLogged(fragment)
    for _, entry in ipairs(devLogs) do
        if entry.message:find(fragment, 1, true) then return true end
    end
    return false
end
local function reset()
    P.clientHolderMirror = {}
    P.connectionEpochs = { [5] = 1, [7] = 1 }
    P.cheatIncidents = {}
    P.ENFORCE_HOLDER_MIRROR = true
    integrated = { esx_ambulancejob = true, qb_spawn = true, ['my-garage.v2'] = true }
    weapons, weaponThrows = {}, false
    devLogs, trail = {}, {}
    clock = clock + 1000000
end

check('enforced by default', P.ENFORCE_HOLDER_MIRROR, true)

-- Nothing mirrored: nothing excused, nothing allocated.
reset()
check('no mirror, no excuse', excuses(5, 'replicated-invincible'), false)
check('query does not allocate', P.clientHolderMirror[5], nil)

-- A held state excuses exactly the lanes that read its group.
reset()
check('set accepted', note(5, 'esx_ambulancejob', 'invincible', true), true)
check('invincible excuses V181', excuses(5, 'replicated-invincible'), true)
check('invincible excuses V289', excuses(5, 'invincible-v2'), true)
check('invincible does not excuse invisibility', excuses(5, 'replicated-invisible'), false)
check('invincible does not excuse freecam', excuses(5, 'replicated-freecam'), false)
check('invincible does not excuse superjump', excuses(5, 'replicated-superjump'), false)
check('invincible does not excuse damage modifier', excuses(5, 'replicated-damage-modifier'), false)
check('invincible does not excuse noclip', excuses(5, 'slow-noclip-frozen'), false)
check('another player is not excused', excuses(7, 'replicated-invincible'), false)
check('unknown lane', excuses(5, 'no-such-lane'), false)
check('trail entry written', #trail, 1)
check('trail origin', trail[1].origin, 'client-holder')
check('trail outcome', trail[1].outcome, 'held')
check('trail category', trail[1].category, 'protection')
check('dev log on set', devLogged('client holder held: invincible by esx_ambulancejob'), true)

-- A refresh keeps the entry alive without a second trail line.
clock = clock + 60000
check('refresh accepted', note(5, 'esx_ambulancejob', 'invincible', true), true)
check('refresh writes no trail', #trail, 1)
check('one entry after refresh', P.clientHolderMirror[5].count, 1)

-- Release: a short trail, then the lane judges again.
check('release accepted', note(5, 'esx_ambulancejob', 'invincible', false), true)
check('release noted', trail[2].outcome, 'released')
clock = clock + 3000
check('excused inside the release trail', excuses(5, 'replicated-invincible'), true)
clock = clock + 1
check('judged after the release trail', excuses(5, 'replicated-invincible'), false)
check('expired entry is dropped', P.clientHolderMirror[5].count, 0)
check('a second release is quiet', note(5, 'esx_ambulancejob', 'invincible', false), true)
check('no extra trail for it', #trail, 2)
check('held again after a release', note(5, 'esx_ambulancejob', 'invincible', true), true)
check('re-set is noted', trail[3].outcome, 'held')

-- An entry the client stops refreshing expires on its own.
reset()
note(5, 'esx_ambulancejob', 'invincible', true)
clock = clock + 180000
check('alive at the ttl', excuses(5, 'replicated-invincible'), true)
clock = clock + 1
check('expired past the ttl', excuses(5, 'replicated-invincible'), false)

-- A reconnect never inherits the mirror of the previous connection.
reset()
note(5, 'esx_ambulancejob', 'invincible', true)
P.connectionEpochs[5] = 2
check('new connection is not excused', excuses(5, 'replicated-invincible'), false)
check('stale mirror removed', P.clientHolderMirror[5], nil)
note(5, 'esx_ambulancejob', 'invincible', true)
check('new connection starts its own mirror', P.clientHolderMirror[5].connectionEpoch, 2)
check('unknown player is refused', note(9, 'esx_ambulancejob', 'invincible', true), false)

-- Only integrated resources count, at set time and at read time.
reset()
check('foreign resource refused', note(5, 'cheat_menu', 'invincible', true), false)
check('foreign resource leaves no entry', excuses(5, 'replicated-invincible'), false)
check('refusal is on the trail', trail[1].outcome, 'not-integrated')
note(5, 'esx_ambulancejob', 'invincible', true)
integrated.esx_ambulancejob = nil
check('stopped resource excuses nothing', excuses(5, 'replicated-invincible'), false)
integrated.esx_ambulancejob = true
check('running resource excuses again', excuses(5, 'replicated-invincible'), true)

-- Malformed records are refused whole.
reset()
check('unknown group', note(5, 'esx_ambulancejob', 'weapon-everything', true), false)
check('group must be a string', note(5, 'esx_ambulancejob', 7, true), false)
check('resource with a space', note(5, 'esx ambulancejob', 'invincible', true), false)
check('resource with a NUL', note(5, 'esx\0job', 'invincible', true), false)
check('empty resource', note(5, '', 'invincible', true), false)
check('resource too long', note(5, string.rep('a', 65), 'invincible', true), false)
check('resource must be a string', note(5, 12, 'invincible', true), false)
check('active must be boolean', P.noteClientHolder(5, { resource = 'esx_ambulancejob', group = 'invincible', active = 1 }), false)
check('body must be a table', P.noteClientHolder(5, 'invincible'), false)
check('nothing stored', P.clientHolderMirror[5], nil)
integrated['bad name'] = true
check('an integrated name with a space is still refused', note(5, 'bad name', 'invincible', true), false)
integrated[string.rep('b', 65)] = true
check('an integrated name over the limit is still refused', note(5, string.rep('b', 65), 'invincible', true), false)
check('still nothing stored', P.clientHolderMirror[5], nil)
check('dotted and dashed names pass', note(5, 'my-garage.v2', 'invincible', true), true)

-- Vehicle groups are bound to the vehicle the holder was set on.
reset()
check('vehicle group needs a net id', note(5, 'my-garage.v2', 'vehicle-invincible', true), false)
check('net id 0 refused', note(5, 'my-garage.v2', 'vehicle-invincible', true, 0), false)
check('net id above the range refused', note(5, 'my-garage.v2', 'vehicle-invincible', true, 65536), false)
check('fractional net id refused', note(5, 'my-garage.v2', 'vehicle-invincible', true, 1.5), false)
check('vehicle holder accepted', note(5, 'my-garage.v2', 'vehicle-invincible', true, 42), true)
check('that vehicle is excused', excuses(5, 'vehicle-godmode', 42), true)
check('another vehicle is not', excuses(5, 'vehicle-godmode', 43), false)
check('no vehicle is not', excuses(5, 'vehicle-godmode', nil), false)
check('a vehicle holder is no ped excuse', excuses(5, 'replicated-invincible'), false)
note(5, 'esx_ambulancejob', 'invincible', true, 42)
check('a ped holder ignores a net id', excuses(5, 'replicated-invincible'), true)
check('a ped holder is no vehicle excuse', excuses(5, 'vehicle-godmode', 0), false)

reset()
check('a scoped holder identifies the current ped', note(5, 'qb_spawn', 'invincible', true, nil, 1505), true)
check('current ped is excused', excuses(5, 'replicated-invincible'), true)
pedOverride = 1120
check('old ped never excuses a new ped', excuses(5, 'replicated-invincible'), false)
note(5, 'qb_spawn', 'invincible', true)
check('player-wide flag still covers the new ped', excuses(5, 'replicated-invincible'), true)
check('a vehicle holder cannot carry a ped id', note(5, 'qb_spawn', 'vehicle-invincible', true, 55, 1505), false)
pedOverride = nil

-- Invincibility is never an excuse for somebody who is hitting players.
reset()
note(5, 'esx_ambulancejob', 'invincible', true)
P.cheatIncidents[5] = { { at = clock - 5000, victim = 7 } }
check('recent hit: V181 judges', excuses(5, 'replicated-invincible'), false)
check('recent hit: V289 judges', excuses(5, 'invincible-v2'), false)
P.cheatIncidents[5][1].cancelledDamage = true
check('already canceled weapon damage does not veto V181 holder', excuses(5, 'replicated-invincible'), true)
check('the V289 incident policy stays strict', excuses(5, 'invincible-v2'), false)
P.cheatIncidents[5] = { { at = clock - 10000, victim = 7 } }
check('hit at the window edge still counts', excuses(5, 'replicated-invincible'), false)
P.cheatIncidents[5] = { { at = clock - 10001, victim = 7 } }
check('old hit no longer counts', excuses(5, 'replicated-invincible'), true)
P.cheatIncidents[5] = { { at = clock - 1000 } }
check('an incident without a victim is no hit', excuses(5, 'replicated-invincible'), true)
P.cheatIncidents[5] = { { at = clock - 20000, victim = 7 }, { at = clock - 2000, victim = 7 } }
check('any recent hit counts', excuses(5, 'replicated-invincible'), false)
reset()
note(5, 'qb_spawn', 'combat-proofs', true)
check('combat proofs alone do not excuse V181', excuses(5, 'replicated-invincible'), false)
check('combat proofs excuse V289', excuses(5, 'invincible-v2'), true)

-- A hidden ped is only a scene while the hands are empty.
reset()
note(5, 'qb_spawn', 'visibility', true)
check('hidden and unarmed is excused', excuses(5, 'replicated-invisible'), true)
weapons[1005] = 453432689
check('hidden with a weapon is judged', excuses(5, 'replicated-invisible'), false)
weapons[1005] = 0
check('weapon 0 is unarmed', excuses(5, 'replicated-invisible'), true)
weapons[1005] = 453432689 - 4294967296
check('a signed hash is still a weapon', excuses(5, 'replicated-invisible'), false)
weaponThrows = true
check('an unreadable weapon does not judge', excuses(5, 'replicated-invisible'), true)
weaponThrows = false
weapons[1005] = 453432689
check('visibility never needs empty hands elsewhere', excuses(5, 'replicated-freecam'), false)

-- Camera lanes.
reset()
note(5, 'qb_spawn', 'camera', true)
check('script camera excuses the freecam lane', excuses(5, 'replicated-freecam'), true)
check('script camera does not hide the ped', excuses(5, 'replicated-invisible'), false)
weapons[1005] = 453432689
check('camera holder does not need empty hands', excuses(5, 'replicated-freecam'), true)
reset()
note(5, 'qb_spawn', 'spectator', true)
check('spectator excuses freecam', excuses(5, 'replicated-freecam'), true)
check('spectator excuses invisibility', excuses(5, 'replicated-invisible'), true)

-- Movement groups each excuse only their own signal.
reset()
note(5, 'qb_spawn', 'frozen', true)
check('frozen holder excuses the frozen signal', excuses(5, 'slow-noclip-frozen'), true)
check('frozen holder does not excuse collision', excuses(5, 'slow-noclip-collision'), false)
note(5, 'qb_spawn', 'collision-off', true)
check('collision holder excuses collision', excuses(5, 'slow-noclip-collision'), true)
reset()
note(5, 'qb_spawn', 'superjump', true)
check('superjump holder', excuses(5, 'replicated-superjump'), true)
note(5, 'qb_spawn', 'player-damage', true)
check('damage holder', excuses(5, 'replicated-damage-modifier'), true)
check('damage holder trail category', trail[#trail].category, 'weapon')

-- The table is bounded per player and frees expired entries first.
reset()
for index = 1, 24 do
    integrated['res' .. index] = true
    check('entry ' .. index, note(5, 'res' .. index, 'invincible', true), true)
end
integrated.res25 = true
check('entry past the limit refused', note(5, 'res25', 'invincible', true), false)
check('refusal noted as budget', trail[#trail].outcome, 'budget')
check('a refresh inside the limit still works', note(5, 'res3', 'invincible', true), true)
check('count stays at the limit', P.clientHolderMirror[5].count, 24)
clock = clock + 180001
check('expired entries make room', note(5, 'res25', 'invincible', true), true)
check('only the live entries remain', P.clientHolderMirror[5].count, 1)

-- Switched off, the mirror excuses nothing and says what it would have done.
reset()
P.ENFORCE_HOLDER_MIRROR = false
note(5, 'esx_ambulancejob', 'invincible', true)
check('not enforced: nothing excused', excuses(5, 'replicated-invincible'), false)
check('not enforced: shadow line', devLogged('holder mirror would excuse replicated-invincible: invincible held by esx_ambulancejob (not enforced)'), true)
local before = #devLogs
excuses(5, 'replicated-invincible')
check('shadow line is throttled', #devLogs, before)
clock = clock + 10000
excuses(5, 'replicated-invincible')
check('shadow line returns after the throttle', #devLogs, before + 1)

-- The timer wraps.
reset()
clock = 4294967000
note(5, 'esx_ambulancejob', 'invincible', true)
clock = 200
check('alive across the wrap', excuses(5, 'replicated-invincible'), true)
clock = 200 + 180000
check('expires across the wrap', excuses(5, 'replicated-invincible'), false)

return 'ok:' .. cases
`;
}

function clientProgram(client) {
  const mirror = between(client, "-- BEGIN holder mirror", "-- END holder mirror");
  return String.raw`
local clock = 700000
local sent, sendResult, devLogs = {}, true, {}
local ped, vehicle, renderingCam = 100, 0, -1
local netIds, managedCameras = {}, {}
local threadBody, waits = nil, {}
local trustedSessionState = {
    installedProtectionHolders = {}, installedStateHolders = {}, installedCameras = {}, installedEventBridges = {},
}
local Trusted = {
    pairs = pairs, next = next, type = type, pcall = pcall, string = string, math = math,
    devLog = function(message) devLogs[#devLogs + 1] = message end,
    Citizen = { Wait = function(ms) waits[#waits + 1] = ms coroutine.yield() end },
    GetInstalledRenderingCamera = function(handle) return managedCameras[handle] end,
}
local protectedDynamicFunctions = {
    PlayerPedId = function() return ped end,
    GetVehiclePedIsIn = function() return vehicle end,
    NetworkGetNetworkIdFromEntity = function(entity) return netIds[entity] end,
}
local pinned = {
    GetRenderingCam = function() return renderingCam end,
    GetGameTimer = function() return clock end,
}
local function privatePinnedNative(name) return pinned[name] end
local function secureSend(kind, payload, priority)
    if sendResult ~= true then return sendResult end
    sent[#sent + 1] = { kind = kind, priority = priority, resource = payload.resource, group = payload.group,
        active = payload.active, netId = payload.netId, pedNetId = payload.pedNetId, at = clock }
    return true
end
local threadRuntime = { create = function(fn) threadBody = fn end }
${mirror}
local M = Trusted.HolderMirror

local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2)
    end
end
local protection, states = trustedSessionState.installedProtectionHolders, trustedSessionState.installedStateHolders
local function reset()
    for _, name in ipairs({ 'installedProtectionHolders', 'installedStateHolders', 'installedCameras', 'installedEventBridges' }) do
        trustedSessionState[name] = {}
    end
    protection, states = trustedSessionState.installedProtectionHolders, trustedSessionState.installedStateHolders
    M.sent, M.budget = {}, { startedAt = nil, count = 0 }
    sent, sendResult, devLogs = {}, true, {}
    ped, vehicle, renderingCam, netIds, managedCameras = 100, 0, -1, {}, {}
    clock = clock + 1000000
end
local function tick(ms)
    clock = clock + (ms or 1000)
    M.flush(clock)
end

check('budget stays under the ingress burst twice over', M.BUDGET * 2 < 40, true)
check('refresh is well inside the server ttl', M.REFRESH_MS * 2 < 180000, true)

-- Nothing held: nothing sent.
reset()
tick()
check('idle sends nothing', #sent, 0)

-- A protection holder is sent once, refreshed, and released.
reset()
protection['esx_ambulancejob\0invincible'] = { group = 'invincible', resource = 'esx_ambulancejob' }
tick()
check('one set', #sent, 1)
check('kind', sent[1].kind, 'installed_holder')
check('priority', sent[1].priority, 'normal')
check('resource', sent[1].resource, 'esx_ambulancejob')
check('group', sent[1].group, 'invincible')
check('active', sent[1].active, true)
check('no net id for a ped holder', sent[1].netId, nil)
check('dev log on set', devLogs[1], 'holder mirror: held invincible by esx_ambulancejob')
tick() tick()
check('an unchanged holder is not resent', #sent, 1)
tick(60000)
check('refresh after a minute', #sent, 2)
check('refresh is a set', sent[2].active, true)
check('a refresh is not logged', #devLogs, 1)
protection['esx_ambulancejob\0invincible'] = nil
tick()
check('release sent', #sent, 3)
check('release is inactive', sent[3].active, false)
check('release names the group', sent[3].group, 'invincible')
check('dev log on release', devLogs[2], 'holder mirror: released invincible by esx_ambulancejob')
tick() tick()
check('nothing after the release', #sent, 3)

-- A holder bound to an old ped is not this ped's state.
reset()
netIds[100], netIds[101] = 900, 901
protection['qb_spawn\0undamageable'] = { group = 'undamageable', resource = 'qb_spawn', ped = 100 }
tick()
check('ped-bound holder sent', #sent, 1)
check('ped scope reaches the mirror', sent[1].pedNetId, 900)
ped = 101
tick()
check('ped change releases it', sent[2] and sent[2].active, false)
ped = 100
tick()
check('same ped again sets it again', sent[3] and sent[3].active, true)

-- Groups the server has no lane for stay local.
reset()
protection['qb_weapons\0recoil\0001'] = { group = 'recoil', resource = 'qb_weapons', weapon = 1 }
states['qb_drugs\0nightvision'] = { group = 'nightvision', resource = 'qb_drugs', seenAt = clock }
states['qb_drugs\0alpha'] = { group = 'alpha', resource = 'qb_drugs', seenAt = clock, ped = 100 }
tick()
check('unmirrored groups are never sent', #sent, 0)

-- State holders: visibility and spectator, with their own expiry.
reset()
states['qb_spawn\0visibility'] = { group = 'visibility', resource = 'qb_spawn', ped = 100, seenAt = clock }
states['qb_admin\0spectator'] = { group = 'spectator', resource = 'qb_admin', seenAt = clock }
tick()
check('two state holders sent', #sent, 2)
states['qb_spawn\0visibility'].ped = 55
tick()
local releasedVisibility = false
for index = 3, #sent do
    if sent[index].group == 'visibility' and sent[index].active == false then releasedVisibility = true end
end
check('a state holder on another ped is released', releasedVisibility, true)
reset()
states['qb_spawn\0visibility'] = { group = 'visibility', resource = 'qb_spawn', seenAt = clock, staleMs = 5000 }
tick()
check('fresh frame holder sent', #sent, 1)
tick(5000)
check('a stale frame holder is released', sent[2] and sent[2].active, false)
reset()
states['qb_spawn\0visibility\0009'] = { group = 'visibility', resource = 'qb_spawn', seenAt = clock, vehicle = 9 }
tick()
check('a vehicle-bound entry of a ped group is not sent', #sent, 0)

-- A script camera counts only while it renders and is managed.
reset()
trustedSessionState.installedCameras[77] = { resource = 'qb_spawn', cameraType = 'DEFAULT_SCRIPTED_CAMERA' }
tick()
check('no camera rendering, nothing sent', #sent, 0)
renderingCam = 77
tick()
check('unmanaged rendering camera, nothing sent', #sent, 0)
managedCameras[77] = trustedSessionState.installedCameras[77]
tick()
check('managed rendering camera sent', #sent, 1)
check('camera group', sent[1].group, 'camera')
check('camera resource', sent[1].resource, 'qb_spawn')
renderingCam = -1
tick()
check('camera released when it stops rendering', sent[2] and sent[2].active, false)

-- A resource with a JavaScript runtime is never mirrored.
reset()
trustedSessionState.installedEventBridges['mixed_res\0js'] = {}
trustedSessionState.installedEventBridges['esx_ambulancejob\0lua'] = {}
protection['mixed_res\0invincible'] = { group = 'invincible', resource = 'mixed_res' }
protection['esx_ambulancejob\0invincible'] = { group = 'invincible', resource = 'esx_ambulancejob' }
tick()
check('only the Lua resource is sent', #sent, 1)
check('it is the Lua resource', sent[1].resource, 'esx_ambulancejob')

-- A failed send is retried, never assumed.
reset()
protection['esx_ambulancejob\0invincible'] = { group = 'invincible', resource = 'esx_ambulancejob' }
sendResult = false
tick()
check('nothing recorded while the transport refuses', next(M.sent), nil)
check('a refused send does not use the budget', M.budget.count, 0)
sendResult = nil
tick()
check('a nil result is a failure too', next(M.sent), nil)
sendResult = true
tick()
check('sent once the transport is back', #sent, 1)
protection['esx_ambulancejob\0invincible'] = nil
sendResult = false
tick()
check('a refused release stays pending', next(M.sent) ~= nil, true)
sendResult = true
tick()
check('the release goes out later', sent[2] and sent[2].active, false)

-- Budget: never more than BUDGET per window, everything is reconciled later.
reset()
for index = 1, 20 do
    protection['res' .. index .. '\0invincible'] = { group = 'invincible', resource = 'res' .. index }
end
tick()
check('first tick stops at the budget', #sent, M.BUDGET)
tick() tick() tick()
check('no more inside the window', #sent, M.BUDGET)
tick(M.BUDGET_WINDOW_MS)
check('the desired set is capped', #sent, M.LIMIT)
for index = 1, 20 do protection['res' .. index .. '\0invincible'] = nil end
local guard = 0
while next(M.sent) ~= nil and guard < 100 do
    tick()
    guard = guard + 1
end
check('every set is released in the end', next(M.sent), nil)
check('one release per set', #sent, M.LIMIT * 2)
for first = 1, #sent do
    local inWindow = 0
    for index = first, #sent do
        if sent[index].at - sent[first].at < 10000 then inWindow = inWindow + 1 end
    end
    if inWindow > M.BUDGET * 2 then error('more than two budgets inside ten seconds: ' .. inWindow) end
end
cases = cases + 1

-- Vehicle groups carry the network id of the vehicle the player sits in.
reset()
M.vehicleGroups['test-vehicle'] = 'wire-vehicle'
states['my_garage\0test-vehicle\000900'] = { group = 'test-vehicle', resource = 'my_garage', seenAt = clock, vehicle = 900 }
tick()
check('not in that vehicle, nothing sent', #sent, 0)
vehicle = 900
tick()
check('no network id, nothing sent', #sent, 0)
netIds[900] = 70000
tick()
check('a network id out of range is not sent', #sent, 0)
netIds[900] = 42
tick()
check('vehicle holder sent', #sent, 1)
check('under its wire group', sent[1].group, 'wire-vehicle')
check('with its network id', sent[1].netId, 42)
netIds[901] = 43
vehicle = 901
tick()
check('leaving the vehicle releases it', sent[2] and sent[2].active, false)
check('release carries the network id', sent[2] and sent[2].netId, 42)
M.vehicleGroups['test-vehicle'] = nil

-- Two client groups that mean the same thing to the server are one record.
reset()
states['arena\0player-weapon-damage'] = { group = 'player-weapon-damage', resource = 'arena', seenAt = clock }
states['arena\0player-melee-damage'] = { group = 'player-melee-damage', resource = 'arena', seenAt = clock }
tick()
check('both damage holders are one record', #sent, 1)
check('sent under the wire group', sent[1].group, 'player-damage')
states['arena\0player-weapon-damage'] = nil
tick()
check('one of two holders left: nothing released', #sent, 1)
states['arena\0player-melee-damage'] = nil
tick()
check('the last holder releases the record', sent[2] and sent[2].active, false)

-- Movement and jump holders of the new hooks reach the server under their own names.
reset()
states['spawn\0frozen'] = { group = 'frozen', resource = 'spawn', ped = 100, seenAt = clock }
states['spawn\0collision-off'] = { group = 'collision-off', resource = 'spawn', ped = 100, seenAt = clock }
states['arena\0superjump'] = { group = 'superjump', resource = 'arena', seenAt = clock, staleMs = 5000 }
tick()
local wireSeen = {}
for index = 1, #sent do wireSeen[sent[index].group] = sent[index].active end
check('frozen is mirrored', wireSeen.frozen, true)
check('collision-off is mirrored', wireSeen['collision-off'], true)
check('superjump is mirrored', wireSeen.superjump, true)
tick(5000)
check('a super jump nobody refreshes is released', sent[#sent].group == 'superjump' and sent[#sent].active == false, true)

-- Both vehicle protection groups are the server's vehicle-invincible, for the driven vehicle only.
reset()
vehicle, netIds[900] = 900, 42
states['garage\0vehicle-undamageable\000900'] = { group = 'vehicle-undamageable', resource = 'garage', seenAt = clock, vehicle = 900 }
tick()
check('vehicle protection holder sent', #sent, 1)
check('as vehicle-invincible', sent[1].group, 'vehicle-invincible')
check('with the vehicle network id', sent[1].netId, 42)

-- The thread waits a tick, reads the timer and survives a failing flush.
reset()
check('thread registered', type(threadBody), 'function')
local worker = coroutine.create(threadBody)
waits = {}
coroutine.resume(worker)
check('first wait', waits[1], M.TICK_MS)
protection['esx_ambulancejob\0invincible'] = { group = 'invincible', resource = 'esx_ambulancejob' }
coroutine.resume(worker)
check('thread flushes', #sent, 1)
local shippedFlush = M.flush
M.flush = function() error('boom') end
coroutine.resume(worker)
check('thread survives a failing flush', coroutine.status(worker), 'suspended')
M.flush = shippedFlush
check('thread keeps its cadence', waits[#waits], M.TICK_MS)

return 'ok:' .. cases
`;
}

function run(program, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  let text;
  let status;
  try {
    status = lauxlib.luaL_dostring(L, to_luastring(program(source)));
    text = to_jsstring(lua.lua_tostring(L, -1) ?? to_luastring("nil"));
  } catch (error) {
    lua.lua_close(L);
    return { ok: false, message: String(error.message) };
  }
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK && text.startsWith("ok:"), message: text };
}

const serverBaseline = run(serverProgram, shippedServer);
assert.ok(serverBaseline.ok, `shipped server.lua failed: ${serverBaseline.message}`);
const clientBaseline = run(clientProgram, shippedClient);
assert.ok(clientBaseline.ok, `shipped client.lua failed: ${clientBaseline.message}`);
const cases = Number(serverBaseline.message.slice(3)) + Number(clientBaseline.message.slice(3));

const serverMutations = [
  ["a foreign resource may set a holder",
    "    if not P.isInstalledIntegrationResource(resource) then\n        pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'not-integrated')\n        return false\n    end\n",
    ""],
  ["a stopped resource keeps excusing",
    "            elseif not P.isInstalledIntegrationResource(entry.resource) then",
    "            elseif false then"],
  ["a mirror survives a reconnect",
    "    if mirror.connectionEpoch ~= P.connectionEpochs[target] then\n        P.clientHolderMirror[target] = nil\n        return false, 'stale-connection'\n    end\n    local lane",
    "    local lane"],
  ["an entry never expires",
    "    return P.timerElapsed(now, entry.seenAt) <= limits.ttlMs",
    "    return true"],
  ["a released entry excuses for the whole ttl",
    "    if entry.releasedAt ~= nil then\n        return P.timerElapsed(now, entry.releasedAt) <= limits.trailMs\n    end\n",
    ""],
  ["any group excuses any lane",
    "        elseif held == nil and lane.groups[entry.group] == true\n",
    "        elseif held == nil\n"],
  ["a vehicle holder excuses every vehicle",
    "            and (lane.vehicle ~= true or entry.netId == netId)\n",
    ""],
  ["invincibility excuses a player who is hitting others",
    "                if incident.victim ~= nil and P.timerElapsed(now, incident.at) <= quietMs",
    "                if false"],
  ["an incident without a victim counts as a hit",
    "                if incident.victim ~= nil and P.timerElapsed(now, incident.at) <= quietMs",
    "                if P.timerElapsed(now, incident.at) <= quietMs"],
  ["a ped-bound holder survives replacement of the ped",
    "            if entry.pedNetId ~= nil and entry.pedNetId ~= currentPedNetId then",
    "            if false then"],
  ["an already canceled hit removes the V181 holder",
    "                    and (laneName ~= 'replicated-invincible' or incident.cancelledDamage ~= true)",
    ""],
  ["a hidden ped with a weapon is excused",
    "        if weaponOk and type(weapon) == 'number' and weapon % 4294967296 ~= 0\n            and weapon % 4294967296 ~= P.unarmedWeaponHash\n        then\n            return false, 'armed'\n        end\n",
    ""],
  ["the switch is ignored",
    "    if P.ENFORCE_HOLDER_MIRROR ~= true then",
    "    if false then"],
  ["the table is unbounded",
    "        if mirror.count >= P.clientHolderLimits.entries then",
    "        if false then"],
  ["a vehicle group needs no network id",
    "    if P.clientHolderVehicleGroups[group] == true then",
    "    if false then"],
  ["any resource name is accepted",
    "    if type(resource) ~= 'string' or #resource < 1 or #resource > 64 or resource:find('[^%w_.%-]')\n        or category == nil",
    "    if type(resource) ~= 'string'\n        or category == nil"],
  ["combat proofs excuse the replicated invincibility flag",
    "    ['replicated-invincible'] = { groups = { invincible = true, undamageable = true }, quietHands = true },",
    "    ['replicated-invincible'] = { groups = { invincible = true, undamageable = true, ['combat-proofs'] = true }, quietHands = true },"],
  ["a frozen holder excuses missing collision",
    "    ['slow-noclip-collision'] = { groups = { ['collision-off'] = true } },",
    "    ['slow-noclip-collision'] = { groups = { ['collision-off'] = true, frozen = true } },"],
  ["a refresh writes a trail line every time",
    "    if entry.seenAt == nil or entry.releasedAt ~= nil then\n        pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'held')",
    "    if true then\n        pcall(P.noteScriptAction, src, 'client-holder', resource, group, category, 'held')"],
];

const clientMutations = [
  ["a holder is resent every tick",
    "            if sent == nil or (now - sent.at) % 4294967296 >= M.REFRESH_MS then",
    "            if true then"],
  ["a holder is never refreshed",
    "            if sent == nil or (now - sent.at) % 4294967296 >= M.REFRESH_MS then",
    "            if sent == nil then"],
  ["a failed send counts as sent",
    "        }, 'normal') ~= true then\n            return false\n        end",
    "        }, 'normal') == nil then\n            return false\n        end"],
  ["there is no budget",
    "        if budget.count >= M.BUDGET then return false end",
    ""],
  ["the budget window never rolls",
    "        if budget.startedAt == nil or (now - budget.startedAt) % 4294967296 >= M.BUDGET_WINDOW_MS then",
    "        if budget.startedAt == nil then"],
  ["a JavaScript resource is mirrored",
    "        if desired.count >= M.LIMIT or bridges[resource .. '\\0js'] ~= nil then return end",
    "        if desired.count >= M.LIMIT then return end"],
  ["the desired set is unbounded",
    "        if desired.count >= M.LIMIT or bridges[resource .. '\\0js'] ~= nil then return end",
    "        if bridges[resource .. '\\0js'] ~= nil then return end"],
  ["every group is mirrored",
    "            local wire = M.groups[holder.group]\n            if wire ~= nil and (holder.ped == nil or holder.ped == ped) then",
    "            local wire = M.groups[holder.group] or holder.group\n            if wire ~= nil and (holder.ped == nil or holder.ped == ped) then"],
  ["a holder of an old ped is mirrored",
    "            if wire ~= nil and (holder.ped == nil or holder.ped == ped) then",
    "            if wire ~= nil then"],
  ["a client group is sent under its own name",
    "                    if holder.vehicle == nil then M.add(desired, bridges, holder.resource, wire, nil) end",
    "                    if holder.vehicle == nil then M.add(desired, bridges, holder.resource, holder.group, nil) end"],
  ["a stale frame holder stays mirrored",
    "                and (holder.staleMs == nil or (now - holder.seenAt) % 4294967296 < holder.staleMs)\n",
    ""],
  ["releases are never sent",
    "                if not M.send(sent, false, now) then return end",
    "                if false then return end"],
  ["a release is sent as a set",
    "                if not M.send(sent, false, now) then return end",
    "                if not M.send(sent, true, now) then return end"],
  ["an unmanaged camera is mirrored",
    "                if camera then M.add(desired, bridges, camera.resource, 'camera', nil) end",
    "                M.add(desired, bridges, (camera or cameras[rendering] or {}).resource or 'x', 'camera', nil)"],
  ["a vehicle holder is sent for any vehicle",
    "                    if vehicle ~= 0 and holder.vehicle == vehicle then",
    "                    if true then"],
  ["a failing flush kills the thread",
    "            Trusted.pcall(M.flush, privatePinnedNative('GetGameTimer')())",
    "            M.flush(privatePinnedNative('GetGameTimer')())"],
];

let caught = 0;
for (const [mutations, shipped, program] of [[serverMutations, shippedServer, serverProgram], [clientMutations, shippedClient, clientProgram]]) {
  for (const [label, from, to] of mutations) {
    assert.ok(shipped.includes(from), `mutation anchor missing: ${label}`);
    const result = run(program, shipped.replace(from, to));
    assert.ok(!result.ok, `mutation survived: ${label}`);
    caught += 1;
  }
}

// Four-place contract of the message kind.
assert.equal(shippedClient.split("secureSend('installed_holder'").length - 1, 1, "exactly one sender in client.lua");
const ingressLimit = shippedIngress.match(/^ {8}installed_holder: Object\.freeze\(\{ maxBytes: ([0-9* ]+), burst: (\d+) \}\),$/m);
assert.ok(ingressLimit, "installed_holder is a KIND_LIMITS entry in ingress.js");
assert.ok(shippedIngress.indexOf(ingressLimit[0]) < shippedIngress.indexOf("const MAX_UINT64"), "the entry sits inside KIND_LIMITS");
assert.match(shippedServer, /secureMessageHandlers\.installed_holder = function\(src, body\)\n    if not allowRequest\(src, 'installedholder'\) or type\(body\) ~= 'table' then return end\n    WailsSessionSecurityPrivate\.noteClientHolder\(src, body\)\nend/);
const serverRate = shippedServer.match(/\n    installedholder = \{ burst = (\d+), window = (\d+) \},/);
assert.ok(serverRate, "installedholder is a RATE_LIMITS class in server.lua");

// Budgets: the client can never reach the ingress burst, and an overflow never replaces a session.
const clientBlock = between(shippedClient, "-- BEGIN holder mirror", "-- END holder mirror");
const clientBudget = clientBlock.match(/BUDGET = (\d+), BUDGET_WINDOW_MS = (\d+), REFRESH_MS = (\d+), TICK_MS = (\d+), LIMIT = (\d+),/);
assert.ok(clientBudget, "client budget constants");
const [budget, budgetWindowMs, refreshMs, , limit] = clientBudget.slice(1).map(Number);
const ingressWindowMs = Number(shippedIngress.match(/const FRAME_RATE_WINDOW_MS = (\d+);/)[1]);
assert.ok(budgetWindowMs >= ingressWindowMs, "a client window is at least one ingress window long");
assert.ok(budget * 2 < Number(ingressLimit[2]), "two adjacent client windows stay under the ingress burst");
const clientPerServerWindow = budget * (Math.ceil(Number(serverRate[2]) / budgetWindowMs) + 1);
assert.ok(clientPerServerWindow <= Number(serverRate[1]), "the server class never drops an honest client");
assert.ok(shippedIngress.includes("message.t === 'installed_holder'") && shippedIngress.includes("error: 'installed_holder_rate_exceeded'"), "ingress names the overflow apart");
assert.match(shippedServer, /logOnlyTransportFaults = \{[^}]*installed_holder_rate_exceeded = true,[^}]*\}/, "the overflow is log-only in server.lua");
const serverBlock = between(shippedServer, "-- BEGIN client holder mirror", "-- END client holder mirror");
const serverLimits = serverBlock.match(/entries = (\d+), ttlMs = (\d+), trailMs = (\d+), quietHandsMs = (\d+), shadowLogMs = (\d+),/);
assert.ok(serverLimits, "server limits");
assert.ok(refreshMs * 2 < Number(serverLimits[2]), "one lost refresh never expires a live holder");
assert.ok(limit <= Number(serverLimits[1]), "the client never mirrors more than the server keeps");

// Every group the client mirrors is one the server knows, and every lane reads known groups only.
const serverGroups = new Set([...between(serverBlock, "clientHolderGroups = {", "\n}").matchAll(/(?:\['([a-z-]+)'\]|\b([a-z]+)) = '/g)].map((m) => m[1] ?? m[2]));
const wireNames = (text) => [...text.matchAll(/ = '([a-z-]+)'/g)].map((m) => m[1]);
const clientGroups = wireNames(between(clientBlock, "        groups = {", "        },"));
assert.ok(clientGroups.length >= 10, "the client mirrors its holder groups");
for (const group of [...clientGroups, "camera"]) assert.ok(serverGroups.has(group), `client group ${group} is unknown to the server`);
const clientVehicleGroups = wireNames(between(clientBlock, "        vehicleGroups = {", "        },"));
assert.ok(clientVehicleGroups.length >= 2, "the client mirrors its vehicle holder groups");
for (const group of serverGroups) {
  assert.ok([...clientGroups, ...clientVehicleGroups, "camera"].includes(group), `no client holder is sent as ${group}`);
}
const serverVehicleGroups = new Set([...serverBlock.match(/clientHolderVehicleGroups = \{([^}]*)\}/)[1].matchAll(/\['([a-z-]+)'\] = true/g)].map((m) => m[1]));
for (const group of clientVehicleGroups) assert.ok(serverVehicleGroups.has(group), `client vehicle group ${group} is not a vehicle group on the server`);
const lanesBlock = between(serverBlock, "clientHolderLanes = {", "\n}\n");
const laneNames = new Set([...lanesBlock.matchAll(/^ {4}\['([a-z0-9-]+)'\] = \{/gm)].map((m) => m[1]));
for (const match of lanesBlock.matchAll(/groups = \{([^}]*)\}/g)) {
  for (const group of match[1].matchAll(/(?:\['([a-z-]+)'\]|\b([a-z]+)) = true/g)) {
    assert.ok(serverGroups.has(group[1] ?? group[2]), `lane group ${group[1] ?? group[2]} is not a mirrored group`);
  }
}

// The lanes ask by a name that exists, and only from their own judging code.
const outside = shippedServer.replace(serverBlock, "");
const queried = [...outside.matchAll(/clientHolderExcuses\(\s*\w+, '([a-z0-9-]+)'|judgeFlag\('([a-z0-9-]+)'/g)]
  .map((m) => m[1] ?? m[2]);
for (const lane of ["replicated-invincible", "replicated-superjump", "replicated-damage-modifier", "replicated-freecam", "replicated-invisible", "invincible-v2", "vehicle-godmode"]) {
  assert.ok(queried.includes(lane), `no lane asks for ${lane}`);
}
assert.match(outside, /clientHolderExcuses\(\s*src, slowNoClipSignal == 'frozen' and 'slow-noclip-frozen' or 'slow-noclip-collision', now\s*\)/);
for (const lane of [...queried, "slow-noclip-frozen", "slow-noclip-collision"]) assert.ok(laneNames.has(lane), `lane ${lane} is not defined`);

// The mirror is read-only: it is never a grant, a persistent state or an entity intent.
assert.doesNotMatch(serverBlock, /actionGrants|grantPlayerAction|recordInstalledPersistentState|recordInstalledEntityIntent|clientReportActionWindows|reportAndBanPlayer|DropPlayer/);
for (const [name, start, end] of [
  ["hasActionGrant", "function WailsSessionSecurityPrivate.hasActionGrant(target, action)", "\nend\n"],
  ["hasClientReportActionWindow", "function WailsSessionSecurityPrivate.hasClientReportActionWindow(", "\nend\n"],
]) {
  assert.doesNotMatch(between(shippedServer, start, end), /clientHolder/, `${name} must not read the holder mirror`);
}
assert.doesNotMatch(clientBlock, /internalTriggerServerEvent|trustedBanPlayer|reportTamper|TriggerServerEvent/);
assert.match(shippedServer, /WailsSessionSecurityPrivate\.ENFORCE_HOLDER_MIRROR = true/);
assert.match(shippedServer, /actionTrails\[src\] = nil\n\s*WailsSessionSecurityPrivate\.clientHolderMirror\[src\] = nil/, "a disconnect clears the mirror");

console.log(`holder mirror (real Lua VM, client and server): PASS (${cases} cases, ${caught} mutations caught)`);
