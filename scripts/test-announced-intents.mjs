#!/usr/bin/env node
// Announced client intents. A script that calls ClearPedTasks, RemoveWeaponFromPed or GiveWeaponToPed on
// another player's ped tells the server which resource did it, so the net event that follows is not
// judged as a menu. Creations of networked entities are announced the same way, but only observed.
// The shipped blocks of shared.lua, client.lua and server.lua run in a real Lua VM (fengari); a list of
// source mutations must each make a run fail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const shippedServer = read("../Wails/stuff/server/server.lua");
const shippedClient = read("../Wails/stuff/client/client.lua");
const shippedShared = read("../Wails/stuff/shared/shared.lua");
const shippedIngress = read("../Wails/stuff/server/ingress.js");

function between(source, start, end, inclusiveEnd = false) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return source.slice(first, inclusiveEnd ? last + end.length : last);
}

const checkHelper = String.raw`
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2)
    end
end
`;

function serverProgram(server) {
  const timers = between(server, "function WailsSessionSecurityPrivate.timerDelta(later, earlier)", "function WailsSessionSecurityPrivate.timerReached(now, deadline)");
  const block = between(server, "-- BEGIN announced client intents", "-- END announced client intents");
  const foreignPed = between(server, "    local function foreignPlayerPed(sender, networkId)", "    AddEventHandler('clearPedTasksEvent'");
  const clearTasks = between(server, "    AddEventHandler('clearPedTasksEvent'", "    AddEventHandler('givePedScriptedTaskEvent'");
  const giveWeapon = between(server, "    AddEventHandler('giveWeaponEvent'", "    AddEventHandler('startProjectileEvent'");
  return String.raw`
local clock = 300000
function GetGameTimer() return clock end
local devLogs, trail, timeouts, bans, cancelled = {}, {}, {}, {}, 0
local function logPlayerDev(src, message) devLogs[#devLogs + 1] = message end
Citizen = { SetTimeout = function(ms, fn) timeouts[#timeouts + 1] = { at = clock + ms, fn = fn } end }
local integrated = { police = true, admin_tools = true }
WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    connectionEpochs = { [5] = 1, [7] = 1, [9] = 1 },
}
local P = WailsSessionSecurityPrivate
P.isInstalledIntegrationResource = function(name) return integrated[name] == true end
P.noteScriptAction = function(target, origin, resource, nativeName, category, outcome)
    trail[#trail + 1] = { origin = origin, resource = resource, kind = nativeName, outcome = outcome }
    return true
end
P.hasActionGrant = function() return false end
${timers}
${block}

-- the three net events, with the lane helpers they use
local enabledSet = { AntiClearTasks = true, GiveWeapon = true, AntiRemoveWeapons = true, AntiWeaponSpawner = true }
local function validPlayer(src) return P.connectionEpochs[tonumber(src)] and tonumber(src) or nil end
local function activeFor(src, detection) return enabledSet[detection] == true end
local function ban(src, detection, reason) bans[#bans + 1] = { src = src, detection = detection, reason = reason } return true end
function CancelEvent() cancelled = cancelled + 1 end
function NetworkGetEntityFromNetworkId(netId) return netId end
function DoesEntityExist(entity) return entity >= 1000 end
function IsPedAPlayer(entity) return entity >= 1000 and entity < 2000 end
function NetworkGetEntityOwner(entity) return entity - 1000 end
local handlers = {}
local function AddEventHandler(name, fn) handlers[name] = fn end
do
${foreignPed}
${clearTasks}
${giveWeapon}
end
${checkHelper}
local function announce(src, resource, kind, target)
    return P.noteAnnouncedIntent(src, { resource = resource, kind = kind, target = target })
end
local function created(src, resource, entity, model)
    return P.noteAnnouncedIntent(src, { resource = resource, kind = 'create', entity = entity, model = model })
end
local function advance(ms)
    clock = clock + ms
    local due = {}
    for index = #timeouts, 1, -1 do
        if timeouts[index].at <= clock then table.insert(due, 1, table.remove(timeouts, index)) end
    end
    for _, entry in ipairs(due) do entry.fn() end
end
local function devLogged(fragment)
    for _, message in ipairs(devLogs) do
        if message:find(fragment, 1, true) then return true end
    end
    return false
end
local function reset()
    P.announcedIntents = {}
    P.connectionEpochs = { [5] = 1, [7] = 1, [9] = 1 }
    P.ENFORCE_FOREIGN_TARGET_INTENTS = true
    integrated = { police = true, admin_tools = true }
    enabledSet = { AntiClearTasks = true, GiveWeapon = true, AntiRemoveWeapons = true, AntiWeaponSpawner = true }
    devLogs, trail, timeouts, bans, cancelled = {}, {}, {}, {}, 0
    clock = clock + 1000000
end
local clearTasksEvent = handlers.clearPedTasksEvent
local giveWeaponEvent = handlers.giveWeaponEvent
local removeWeaponEvent = handlers.removeWeaponEvent
check('all handlers extracted', clearTasksEvent ~= nil and giveWeaponEvent ~= nil and removeWeaponEvent ~= nil
    and handlers.removeAllWeaponsEvent == removeWeaponEvent, true)
check('enforced by default', P.ENFORCE_FOREIGN_TARGET_INTENTS, true)

-- announcement first: the event passes, uncancelled
reset()
check('announcement accepted', announce(5, 'police', 'tasks', 7), true)
clearTasksEvent(5, { pedId = 1007 })
check('announced clear tasks is not cancelled', cancelled, 0)
advance(5000)
check('and never banned', #bans, 0)
check('trail entry', trail[1].origin == 'client-intent' and trail[1].outcome == 'announced' and trail[1].kind == 'tasks', true)
check('dev log', devLogged('foreign target intent: tasks on player 7 by police'), true)

-- event first: cancelled at once, the ban waits and is withdrawn by the announcement
reset()
clearTasksEvent(5, { pedId = 1007 })
check('unannounced event is cancelled at once', cancelled, 1)
check('but not banned yet', #bans, 0)
advance(400)
check('late announcement accepted', announce(5, 'police', 'tasks', 7), true)
advance(5000)
check('the waiting ban is withdrawn', #bans, 0)

-- no announcement: the ban comes after the wait
reset()
clearTasksEvent(5, { pedId = 1007 })
clearTasksEvent(5, { pedId = 1007 })
clearTasksEvent(5, { pedId = 1007 })
check('every event is cancelled', cancelled, 3)
advance(1499)
check('not before the wait is over', #bans, 0)
advance(1)
check('one ban for the burst', #bans, 1)
check('ban detection', bans[1].detection, 'AntiClearTasks')
check('ban reason', bans[1].reason, 'Player tried to clear tasks (V211)')
check('ban target is the sender', bans[1].src, 5)
check('nothing left pending', #P.announcedIntents[5].pending, 0)

-- an announcement is for one kind and one target
reset()
announce(5, 'police', 'tasks', 7)
clearTasksEvent(5, { pedId = 1009 })
check('another target is cancelled', cancelled, 1)
removeWeaponEvent(5, { pedId = 1007 })
check('another kind is cancelled', cancelled, 2)
advance(1500)
check('both are banned', #bans, 2)
reset()
announce(7, 'police', 'tasks', 9)
clearTasksEvent(5, { pedId = 1009 })
advance(1500)
check('another sender has no intent', #bans, 1)

-- a late announcement of another target or kind withdraws nothing
reset()
clearTasksEvent(5, { pedId = 1007 })
announce(5, 'police', 'tasks', 9)
announce(5, 'police', 'remove-weapon', 7)
advance(1500)
check('the wrong announcement does not withdraw', #bans, 1)

-- several calls in a row are covered by one announcement, inside limits
reset()
announce(5, 'police', 'remove-weapon', 7)
for _ = 1, 16 do removeWeaponEvent(5, { pedId = 1007 }) end
check('sixteen events pass on one announcement', cancelled, 0)
removeWeaponEvent(5, { pedId = 1007 })
check('the seventeenth does not', cancelled, 1)
advance(1500)
check('and is banned', #bans == 1 and bans[1].detection == 'AntiRemoveWeapons', true)
reset()
announce(5, 'police', 'remove-weapon', 7)
advance(3000)
handlers.removeAllWeaponsEvent(5, { pedId = 1007 })
check('an announcement is live for three seconds', cancelled, 0)
advance(1)
removeWeaponEvent(5, { pedId = 1007 })
check('then it is gone', cancelled, 1)

-- give weapon keeps its own rules
reset()
announce(5, 'admin_tools', 'give-weapon', 7)
giveWeaponEvent(5, { pedId = 1007, weaponType = 453432689 })
check('announced give weapon passes', cancelled, 0)
giveWeaponEvent(5, { pedId = 1005, weaponType = 453432689 })
check('a weapon for oneself is still the spawner lane', bans[1] and bans[1].detection, 'AntiWeaponSpawner')
reset()
giveWeaponEvent(5, { pedId = 1007, weaponType = 453432689 })
advance(1500)
check('unannounced give weapon is banned after the wait', bans[1] and bans[1].reason, 'Player tried to give weapon (V216): 453432689')

-- who may announce
reset()
check('foreign resource refused', announce(5, 'cheat_menu', 'tasks', 7), false)
check('refusal on the trail', trail[1].outcome, 'not-integrated')
clearTasksEvent(5, { pedId = 1007 })
advance(1500)
check('a refused announcement excuses nothing', #bans, 1)
reset()
announce(5, 'police', 'tasks', 7)
integrated.police = nil
clearTasksEvent(5, { pedId = 1007 })
check('a stopped resource excuses nothing', cancelled, 1)
reset()
check('unknown kind', announce(5, 'police', 'kill', 7), false)
check('oneself is no foreign target', announce(5, 'police', 'tasks', 5), false)
check('an absent player is no target', announce(5, 'police', 'tasks', 11), false)
check('fractional target', announce(5, 'police', 'tasks', 7.5), false)
check('target must be a number', announce(5, 'police', 'tasks', '7'), false)
check('bad resource name', announce(5, 'po lice', 'tasks', 7), false)
check('unknown sender', announce(11, 'police', 'tasks', 7), false)
check('body must be a table', P.noteAnnouncedIntent(5, 'tasks'), false)

-- bounded per sender
reset()
for index = 1, 8 do check('announcement ' .. index, announce(5, 'police', 'tasks', 7), true) end
check('the ninth live announcement is refused', announce(5, 'police', 'tasks', 7), false)
check('refusal noted as budget', trail[#trail].outcome, 'budget')
advance(3001)
check('expired announcements make room', announce(5, 'police', 'tasks', 7), true)

-- a sweep over many players is not deferred for ever
reset()
P.connectionEpochs = { [5] = 1 }
for id = 20, 30 do P.connectionEpochs[id] = 1 end
for id = 20, 27 do clearTasksEvent(5, { pedId = 1000 + id }) end
check('eight targets wait', #bans, 0)
clearTasksEvent(5, { pedId = 1028 })
check('the ninth target is banned at once', #bans, 1)

-- a reconnect never inherits a verdict or an announcement
reset()
clearTasksEvent(5, { pedId = 1007 })
P.connectionEpochs[5] = 2
advance(1500)
check('the waiting ban dies with the connection', #bans, 0)
reset()
announce(5, 'police', 'tasks', 7)
P.connectionEpochs[5] = 2
clearTasksEvent(5, { pedId = 1007 })
check('the announcement dies with the connection', cancelled, 1)

-- switched off: the old behaviour, plus one line saying what would have happened
reset()
P.ENFORCE_FOREIGN_TARGET_INTENTS = false
announce(5, 'police', 'tasks', 7)
clearTasksEvent(5, { pedId = 1007 })
check('not enforced: cancelled', cancelled, 1)
check('not enforced: banned at once', #bans, 1)
check('not enforced: shadow line', devLogged('foreign target intent would excuse tasks on player 7 by police (not enforced)'), true)

-- a disabled detection judges nothing and defers nothing
reset()
enabledSet.AntiClearTasks = false
clearTasksEvent(5, { pedId = 1007 })
check('disabled detection: not cancelled', cancelled, 0)
check('disabled detection: nothing pending', P.announcedIntents[5], nil)

-- creations are only observed
reset()
check('creation accepted', created(5, 'police', 'vehicle', 12345), true)
check('a matching verdict finds its witness', P.shadowClientCreation(5, 'vehicle', 12345), true)
check('shadow line', devLogged('creation witness would excuse vehicle 12345 by police (not enforced)'), true)
check('a witness is used once', P.shadowClientCreation(5, 'vehicle', 12345), false)
created(5, 'police', 'vehicle', -12345)
check('a signed model hash matches its unsigned form', P.shadowClientCreation(5, 'vehicle', 4294954951), true)
created(5, 'police', 'ped', 777)
check('another entity kind does not match', P.shadowClientCreation(5, 'vehicle', 777), false)
check('another model does not match', P.shadowClientCreation(5, 'ped', 778), false)
advance(5001)
check('a witness expires', P.shadowClientCreation(5, 'ped', 777), false)
reset()
P.shadowClientCreation(5, 'object', 999)
advance(800)
created(5, 'police', 'object', 999)
check('a late witness is reported with its delay', devLogged('creation witness arrived 800 ms late for object 999 by police'), true)
check('and not kept', #P.announcedIntents[5].creations, 0)
reset()
check('unknown entity kind', created(5, 'police', 'plane', 1), false)
check('model must be a number', created(5, 'police', 'ped', 'a_m_m_skater_01'), false)
check('model out of range', created(5, 'police', 'ped', 2 ^ 33), false)
check('foreign resource cannot announce a creation', created(5, 'cheat_menu', 'ped', 1), false)
for index = 1, 16 do created(5, 'police', 'object', index) end
check('creations are bounded', created(5, 'police', 'object', 17), false)
check('no creation ever changes a verdict', (function()
    for _, entry in ipairs(bans) do if entry then return false end end
    return true
end)(), true)

return 'ok:' .. cases
`;
}

function clientProgram(client) {
  const block = between(client, "    -- BEGIN announced intents", "    -- END announced intents");
  return String.raw`
local clock = 10000
local sent, exportFn, managed, sendFails = {}, nil, 'police', false
local Trusted = { type = type, math = math, pcall = pcall, coroutine = coroutine, WailsCoroutines = {} }
Trusted.managedObservationResource = function(unmanaged) return unmanaged ~= true and managed or nil end
Trusted.registerInstalledActionExport = function(name, fn)
    assert(name == 'AnnounceInstalledIntent')
    exportFn = fn
end
local function privatePinnedNative(name) assert(name == 'GetGameTimer') return function() return clock end end
local function secureSend(kind, payload, priority)
    if sendFails then error('transport down') end
    sent[#sent + 1] = { kind = kind, priority = priority, payload = payload }
    return true
end
do
${block}
end
${checkHelper}
check('export registered', type(exportFn), 'function')
check('foreign target sent', exportFn('ClearPedTasksImmediately', 7), true)
check('kind on the wire', sent[1].kind, 'installed_intent')
check('priority', sent[1].priority, 'normal')
check('resource', sent[1].payload.resource, 'police')
check('intent kind', sent[1].payload.kind, 'tasks')
check('target', sent[1].payload.target, 7)
check('no model on a target intent', sent[1].payload.model, nil)
exportFn('RemoveAllPedWeapons', 7)
check('remove weapon kind', sent[2].payload.kind, 'remove-weapon')
exportFn('GiveWeaponToPed', 7)
check('give weapon kind', sent[3].payload.kind, 'give-weapon')
exportFn('CreateVehicle', -12345)
check('creation kind', sent[4].payload.kind, 'create')
check('creation entity', sent[4].payload.entity, 'vehicle')
check('creation model is unsigned', sent[4].payload.model, 4294954951)
exportFn('CreatePedInsideVehicle', 5)
check('ped inside vehicle is a ped', sent[5].payload.entity, 'ped')
exportFn('CreateObjectNoOffset', 5)
check('object', sent[6].payload.entity, 'object')
local before = #sent
check('unknown native refused', exportFn('SetEntityCoords', 7), false)
check('target 0 refused', exportFn('ClearPedTasks', 0), false)
check('target above the id range refused', exportFn('ClearPedTasks', 65536), false)
check('fractional value refused', exportFn('ClearPedTasks', 7.5), false)
check('non-number refused', exportFn('ClearPedTasks', '7'), false)
check('NaN refused', exportFn('CreatePed', 0 / 0), false)
check('model out of range refused', exportFn('CreatePed', 2 ^ 33), false)
managed = nil
check('unmanaged caller refused', exportFn('ClearPedTasks', 7), false)
managed = 'police'
check('refusals send nothing', #sent, before)
check('refusals use no budget', Trusted.announcedIntentBudget.count, before)

-- budget: 12 per ten seconds, twice that stays under the ingress burst
Trusted.announcedIntentBudget = { startedAt = nil, count = 0 }
sent = {}
for index = 1, 20 do exportFn('ClearPedTasks', index) end
check('twelve per window', #sent, 12)
clock = clock + 9999
check('still closed inside the window', exportFn('ClearPedTasks', 1), false)
clock = clock + 1
check('open again after the window', exportFn('ClearPedTasks', 1), true)

-- a failing send is not reported as sent and leaves the coroutine lease as it was
sendFails = true
local worker = coroutine.create(function() return exportFn('ClearPedTasks', 2) end)
local _, answered = coroutine.resume(worker)
check('a failing send answers false', answered, false)
check('no lease left behind', next(Trusted.WailsCoroutines), nil)
return 'ok:' .. cases
`;
}

function sharedProgram(shared) {
  const block = between(shared, "    local announceSeen, announceCount = {}, 0", "\n    local vehicleTuningGuardEnabled = false");
  return String.raw`
local clock = 5000
local function originalGetGameTimer() return clock end
local originalType, originalPcall = type, pcall
local wailsRuntimeExportsReady, guardOnly = true, false
local announced, calls, finding = {}, {}, nil
local provenanceCalls = 0
local function clientCallerProvenance(nativeName, allowRuntime)
    provenanceCalls = provenanceCalls + 1
    return finding
end
local originalExports = { Wails = setmetatable({}, { __index = function(_, name)
    return function(_, nativeName, value)
        assert(name == 'AnnounceInstalledIntent')
        announced[#announced + 1] = { native = nativeName, value = value }
        return true
    end
end }) }
local ownPed, players = 100, { [100] = { index = 0, serverId = 5 }, [200] = { index = 3, serverId = 7 },
    [201] = { index = 4, serverId = 9 }, [202] = { index = -1 } }
function PlayerPedId() return ownPed end
function IsPedAPlayer(entity) return players[entity] ~= nil end
function NetworkGetPlayerIndexFromPed(entity) return players[entity] and players[entity].index or -1 end
function GetPlayerServerId(index)
    for _, player in pairs(players) do if player.index == index then return player.serverId or 0 end end
    return 0
end
function GetHashKey(name) return #name * 1000 end
for _, nativeName in ipairs({
    'ClearPedTasksImmediately', 'ClearPedTasks', 'RemoveWeaponFromPed', 'RemoveAllPedWeapons', 'GiveWeaponToPed',
    'CreateVehicle', 'CreatePed', 'CreatePedInsideVehicle', 'CreateObject', 'CreateObjectNoOffset',
}) do
    _G[nativeName] = function(...)
        calls[#calls + 1] = { native = nativeName, n = select('#', ...), first = (...) }
        return nativeName .. '-result', 42
    end
end
${block}
${checkHelper}
local function last() return announced[#announced] end

-- the native itself always runs with its own arguments and results
local a, b = ClearPedTasksImmediately(200)
check('result passes through', a, 'ClearPedTasksImmediately-result')
check('second result passes through', b, 42)
check('the native ran', calls[#calls].native == 'ClearPedTasksImmediately' and calls[#calls].first == 200, true)
check('another player is announced', last().native == 'ClearPedTasksImmediately' and last().value == 7, true)
RemoveWeaponFromPed(200, 453432689, true)
check('all arguments reach the native', calls[#calls].n, 3)

-- own ped, NPCs and unresolved players are never announced
local before = #announced
ClearPedTasks(100)
ClearPedTasks(300)
ClearPedTasks(202)
ClearPedTasks(0)
ClearPedTasks(nil)
check('own ped, NPC, unresolved player and no entity are silent', #announced, before)
check('none of them reached the provenance check', provenanceCalls, 2)

-- one announcement per native and target in 250 ms
before = #announced
for _ = 1, 10 do ClearPedTasks(200) end
check('a burst is one announcement', #announced, before + 1)
ClearPedTasks(201)
check('another target is its own announcement', last().value, 9)
RemoveAllPedWeapons(200)
check('another native is its own announcement', last().native, 'RemoveAllPedWeapons')
clock = clock + 250
ClearPedTasks(200)
check('announced again after 250 ms', #announced, before + 4)

-- code the provenance check does not explain announces nothing
finding = 'injected'
clock = clock + 1000
before = #announced
GiveWeaponToPed(200, 453432689, 100, false, true)
check('injected code announces nothing', #announced, before)
check('but the native still ran', calls[#calls].native, 'GiveWeaponToPed')
finding = nil
clock = clock + 1000
GiveWeaponToPed(200, 453432689, 100, false, true)
check('managed code announces', last().native == 'GiveWeaponToPed' and last().value == 7, true)

-- before Wails answers nothing is announced
wailsRuntimeExportsReady = false
clock = clock + 1000
before = #announced
ClearPedTasksImmediately(200)
check('not ready: silent', #announced, before)
wailsRuntimeExportsReady = true

-- creations: only networked ones, with the model in the right argument
clock = clock + 1000
before = #announced
CreateVehicle(111, 0.0, 0.0, 0.0, 0.0, false, false)
CreatePed(4, 222, 0.0, 0.0, 0.0, 0.0, false, false)
CreateObject(333, 0.0, 0.0, 0.0, false, false, false)
check('local entities are silent', #announced, before)
CreateVehicle(111, 0.0, 0.0, 0.0, 0.0, true, false)
check('networked vehicle', last().native == 'CreateVehicle' and last().value == 111, true)
CreatePed(4, 222, 0.0, 0.0, 0.0, 0.0, true, false)
check('networked ped', last().native == 'CreatePed' and last().value == 222, true)
CreatePedInsideVehicle(900, 4, 444, -1, 1, false)
check('ped inside vehicle, numeric flag', last().native == 'CreatePedInsideVehicle' and last().value == 444, true)
CreateObject(333, 0.0, 0.0, 0.0, true, false, false)
check('networked object', last().native == 'CreateObject' and last().value == 333, true)
CreateObjectNoOffset('prop_cone', 0.0, 0.0, 0.0, true, false, false)
check('a model name is hashed', last().native == 'CreateObjectNoOffset' and last().value == 9000, true)
check('creation arguments reach the native', calls[#calls].n, 7)
before = #announced
CreateVehicle({}, 0.0, 0.0, 0.0, 0.0, true, false)
check('a model that is no hash is silent', #announced, before)

-- the dedupe table is bounded
for model = 1000, 1400 do
    clock = clock + 1
    CreateObject(model, 0.0, 0.0, 0.0, true, false, false)
end
check('the dedupe table stays bounded', announceCount <= 256, true)
return 'ok:' .. cases
`;
}

function run(program, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  let status;
  let text;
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

let cases = 0;
for (const [name, program, source] of [["server", serverProgram, shippedServer], ["client", clientProgram, shippedClient], ["shared", sharedProgram, shippedShared]]) {
  const result = run(program, source);
  assert.ok(result.ok, `shipped ${name} block failed: ${result.message}`);
  cases += Number(result.message.slice(3));
}

const mutations = [
  [serverProgram, shippedServer, "a foreign resource may announce",
    "    if not P.isInstalledIntegrationResource(resource) then\n        pcall(P.noteScriptAction, src, 'client-intent', resource, kind, 'entity', 'not-integrated')\n        return false\n    end\n    if creation",
    "    if creation"],
  [serverProgram, shippedServer, "a stopped resource keeps excusing",
    "        elseif intent.kind == kind and intent.target == target\n            and P.isInstalledIntegrationResource(intent.resource)\n        then",
    "        elseif intent.kind == kind and intent.target == target\n        then"],
  [serverProgram, shippedServer, "any announcement excuses any target",
    "        elseif intent.kind == kind and intent.target == target\n",
    "        elseif intent.kind == kind\n"],
  [serverProgram, shippedServer, "any announcement excuses any kind",
    "        elseif intent.kind == kind and intent.target == target\n",
    "        elseif intent.target == target\n"],
  [serverProgram, shippedServer, "an announcement never expires",
    "        if P.timerElapsed(now, intent.at) > limits.intentMs or intent.uses >= limits.uses then",
    "        if intent.uses >= limits.uses then"],
  [serverProgram, shippedServer, "an announcement covers any number of events",
    "        if P.timerElapsed(now, intent.at) > limits.intentMs or intent.uses >= limits.uses then",
    "        if P.timerElapsed(now, intent.at) > limits.intentMs then"],
  [serverProgram, shippedServer, "a late announcement withdraws every waiting ban",
    "        if pending.kind == kind and pending.target == target then\n            pending.withdrawn = true",
    "        if true then\n            pending.withdrawn = true"],
  [serverProgram, shippedServer, "a withdrawn ban still fires",
    "        if pending.withdrawn == true then return end",
    ""],
  [serverProgram, shippedServer, "a waiting ban survives a reconnect",
    "        if P.connectionEpochs[sender] ~= pending.epoch then return end",
    ""],
  [serverProgram, shippedServer, "an announcement survives a reconnect",
    "    if state.connectionEpoch ~= P.connectionEpochs[sender] then\n        P.announcedIntents[sender] = nil\n        return false\n    end\n    local now = GetGameTimer()\n    local limits = P.announcedIntentLimits\n    for index = #state.intents, 1, -1 do\n        local intent",
    "    local now = GetGameTimer()\n    local limits = P.announcedIntentLimits\n    for index = #state.intents, 1, -1 do\n        local intent"],
  [serverProgram, shippedServer, "the switch is ignored when consuming",
    "            if P.ENFORCE_FOREIGN_TARGET_INTENTS ~= true then\n                logPlayerDev(sender, ('foreign target intent would excuse",
    "            if false then\n                logPlayerDev(sender, ('foreign target intent would excuse"],
  [serverProgram, shippedServer, "the switch is ignored when deferring",
    "    if P.ENFORCE_FOREIGN_TARGET_INTENTS ~= true then return false end",
    ""],
  [serverProgram, shippedServer, "oneself is a foreign target",
    "        or target == src or P.connectionEpochs[target] == nil",
    "        or P.connectionEpochs[target] == nil"],
  [serverProgram, shippedServer, "announcements are unbounded",
    "    if #state.intents >= limits.entries then",
    "    if false then"],
  [serverProgram, shippedServer, "waiting bans are unbounded",
    "    if #state.pending >= P.announcedIntentLimits.entries then return false end",
    ""],
  [serverProgram, shippedServer, "every event of a burst schedules its own ban",
    "        if pending.kind == kind and pending.target == target then return true end",
    ""],
  [serverProgram, shippedServer, "clear tasks ignores the announcement",
    "        if WailsSessionSecurityPrivate.consumeForeignTargetIntent(sender, 'tasks', owner) then return end\n",
    ""],
  [serverProgram, shippedServer, "clear tasks bans without waiting",
    "        if not WailsSessionSecurityPrivate.deferForeignTargetVerdict(sender, 'tasks', owner, judge) then judge() end",
    "        judge()"],
  [serverProgram, shippedServer, "remove weapon uses the give weapon announcement",
    "consumeForeignTargetIntent(sender, 'remove-weapon', owner)",
    "consumeForeignTargetIntent(sender, 'give-weapon', owner)"],
  [serverProgram, shippedServer, "a creation witness is kept after use",
    "            table.remove(state.creations, index)\n            logPlayerDev(sender, ('creation witness would excuse",
    "            logPlayerDev(sender, ('creation witness would excuse"],
  [serverProgram, shippedServer, "a creation witness matches any model",
    "        elseif creation.entityKind == entityKind and creation.model == model\n",
    "        elseif creation.entityKind == entityKind\n"],
  [clientProgram, shippedClient, "the client has no budget",
    "        if budget.count >= 12 then return nil end",
    ""],
  [clientProgram, shippedClient, "an unmanaged caller may announce",
    "        if resource == nil then return false end\n        local payload = Trusted.announcedIntentPayload(",
    "        resource = resource or 'x'\n        local payload = Trusted.announcedIntentPayload("],
  [clientProgram, shippedClient, "a model is sent signed",
    "payload = { resource = resource, kind = 'create', entity = kind, model = value % 4294967296 }",
    "payload = { resource = resource, kind = 'create', entity = kind, model = value }"],
  [clientProgram, shippedClient, "any target id is sent",
    "            if value < 1 or value > 65535 then return nil end",
    ""],
  [sharedProgram, shippedShared, "the own ped is announced",
    "if not entity or entity == 0 or entity == PlayerPedId() or not IsPedAPlayer(entity) then return nil end",
    "if not entity or entity == 0 or not IsPedAPlayer(entity) then return nil end"],
  [sharedProgram, shippedShared, "injected code announces",
    "            if not callerOk or finding ~= nil then return end",
    ""],
  [sharedProgram, shippedShared, "every call is announced",
    "        if last and now >= last and now - last < 250 then return end",
    ""],
  [sharedProgram, shippedShared, "local entities are announced",
    "    local function networked(flag) return flag == true or flag == 1 end",
    "    local function networked(flag) return true end"],
  [sharedProgram, shippedShared, "the ped model is read from the wrong argument",
    "CreatePed = function(_, model, _, _, _, _, isNetwork) return networked(isNetwork) and model or nil end,",
    "CreatePed = function(model, _, _, _, _, _, isNetwork) return networked(isNetwork) and model or nil end,"],
  [sharedProgram, shippedShared, "announcements start before Wails answers",
    "        if not wailsRuntimeExportsReady then return end\n        if originalType(value) == 'string'",
    "        if originalType(value) == 'string'"],
  [sharedProgram, shippedShared, "the dedupe table is unbounded",
    "            if announceCount >= 256 then announceSeen, announceCount = {}, 0 end",
    ""],
];
let caught = 0;
for (const [program, shipped, label, from, to] of mutations) {
  assert.ok(shipped.includes(from), `mutation anchor missing: ${label}`);
  assert.ok(!run(program, shipped.replace(from, to)).ok, `mutation survived: ${label}`);
  caught += 1;
}

// Four-place contract of the message kind, and an overflow that never replaces a session.
assert.equal(shippedClient.split("secureSend, 'installed_intent'").length - 1, 1, "exactly one sender in client.lua");
const ingressLimit = shippedIngress.match(/^ {8}installed_intent: Object\.freeze\(\{ maxBytes: ([0-9* ]+), burst: (\d+) \}\),$/m);
assert.ok(ingressLimit, "installed_intent is a KIND_LIMITS entry in ingress.js");
assert.ok(shippedIngress.indexOf(ingressLimit[0]) < shippedIngress.indexOf("const MAX_UINT64"), "the entry sits inside KIND_LIMITS");
assert.match(shippedServer, /secureMessageHandlers\.installed_intent = function\(src, body\)\n    if not allowRequest\(src, 'installedintent'\) or type\(body\) ~= 'table' then return end\n    WailsSessionSecurityPrivate\.noteAnnouncedIntent\(src, body\)\nend/);
const serverRate = shippedServer.match(/\n    installedintent = \{ burst = (\d+), window = (\d+) \},/);
assert.ok(serverRate, "installedintent is a RATE_LIMITS class in server.lua");
const clientBudget = Number(between(shippedClient, "    -- BEGIN announced intents", "    -- END announced intents").match(/if budget\.count >= (\d+) then return nil end/)[1]);
assert.ok(clientBudget * 2 < Number(ingressLimit[2]), "two adjacent client windows stay under the ingress burst");
assert.ok(clientBudget * (Math.ceil(Number(serverRate[2]) / 10000) + 1) <= Number(serverRate[1]), "the server class never drops an honest client");
assert.ok(shippedIngress.includes("message.t === 'installed_intent'") && shippedIngress.includes("error: 'installed_intent_rate_exceeded'"));
assert.match(shippedServer, /logOnlyTransportFaults = \{[^}]*installed_intent_rate_exceeded = true,[^}]*\}/);

// The same natives and kinds on all three sides.
const clientNatives = Object.fromEntries([...between(shippedClient, "Trusted.AnnouncedIntentNatives = {", "\n    }").matchAll(/(\w+) = '([a-z-]+)'/g)].map((m) => [m[1], m[2]]));
const sharedBlock = between(shippedShared, "    local announceSeen, announceCount = {}, 0", "\n    local vehicleTuningGuardEnabled = false");
const sharedTargets = [...sharedBlock.match(/for _, nativeName in ipairs\(\{([^}]*)\}\) do/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
const sharedCreations = [...sharedBlock.matchAll(/^ {8}(Create\w+) = function\(/gm)].map((m) => m[1]);
assert.deepEqual([...sharedTargets, ...sharedCreations].sort(), Object.keys(clientNatives).sort(), "shared.lua announces exactly the natives client.lua accepts");
const serverBlock = between(shippedServer, "-- BEGIN announced client intents", "-- END announced client intents");
const serverKinds = new Set([...serverBlock.match(/foreignTargetKinds = \{([^}]*)\}/)[1].matchAll(/(?:\['([a-z-]+)'\]|\b([a-z]+)) = true/g)].map((m) => m[1] ?? m[2]));
const serverCreations = new Set([...serverBlock.match(/clientCreationKinds = \{([^}]*)\}/)[1].matchAll(/\b([a-z]+) = true/g)].map((m) => m[1]));
for (const kind of new Set(Object.values(clientNatives))) {
  assert.ok(serverKinds.has(kind) || serverCreations.has(kind), `client kind ${kind} is unknown to the server`);
}
for (const kind of serverKinds) assert.ok(Object.values(clientNatives).includes(kind), `nothing announces ${kind}`);

// Creations are observed only: no spawn verdict reads the answer, and nothing in the block bans or grants.
assert.doesNotMatch(serverBlock, /actionGrants|grantPlayerAction|recordInstalledEntityIntent|recordInstalledPersistentState|reportAndBanPlayer|DropPlayer|CancelEvent/);
const shadowCalls = [...shippedServer.matchAll(/^.*shadowClientCreation.*$/gm)].map((m) => m[0].trim()).filter((line) => !line.startsWith("function "));
assert.equal(shadowCalls.length, 3, "three spawn verdicts are observed");
for (const line of shadowCalls) {
  assert.match(line, /^pcall\(WailsSessionSecurityPrivate\.shadowClientCreation, sender, '(?:vehicle|ped|object)', model\)$/, "a spawn verdict never depends on the client announcement");
}
assert.match(shippedServer, /actionTrails\[src\] = nil\n\s*WailsSessionSecurityPrivate\.clientHolderMirror\[src\] = nil\n\s*WailsSessionSecurityPrivate\.announcedIntents\[src\] = nil/, "a disconnect clears the announcements");
assert.match(shippedServer, /WailsSessionSecurityPrivate\.ENFORCE_FOREIGN_TARGET_INTENTS = true/);
// Carry and attach stay without a witness.
assert.doesNotMatch(sharedBlock, /AttachEntityToEntity|NetworkRequestControlOfEntity/);

console.log(`announced client intents (real Lua VM, shared, client and server): PASS (${cases} cases, ${caught} mutations caught)`);
