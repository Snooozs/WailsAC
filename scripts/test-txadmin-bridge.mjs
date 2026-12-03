#!/usr/bin/env node
// Script action trail, the "script context at ban" line and the txAdmin bridge. The shipped blocks
// of server.lua run in a real Lua VM (fengari) against a stubbed world: txAdmin's server-side
// txsv:logger:menuEvent (sent by the monitor resource after its own permission check) becomes a
// per-player state that answers hasActionGrant and hasClientReportActionWindow without consuming
// anything. Every rule is exercised, then a list of source mutations must each make the run fail.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
import { parseBanContext, summarizeBanContext, formatBanContext } from "./analyze-ban-context.mjs";

installDevShim(lauxlib);

const shippedServer = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(source, start, end, inclusiveEnd = false) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return source.slice(first, inclusiveEnd ? last + end.length : last);
}

function program(server) {
  const tables = between(server, "    allowedActionGrants = {", "    installedActionNativeCategories = {");
  const persistentRules = between(server, "    installedPersistentNativeRules = {", "    maxConcurrentEvidenceCaptures");
  const timers = between(server, "function WailsSessionSecurityPrivate.timerDelta(later, earlier)", "    return epoch\nend", true);
  const grants = between(server, "function WailsSessionSecurityPrivate.hasActionGrant(target, action)", "WailsSessionSecurityPrivate.allowedPedModelCache = {");
  const bridge = between(server, "-- BEGIN script action trail", "-- END txAdmin bridge");
  const grantPlayerAction = between(server, "function WailsSessionSecurityPrivate.grantPlayerAction(", "function WailsSessionSecurityPrivate.normalizeInstalledIntentValue(");
  const handlers = between(server, "AddEventHandler('txsv:logger:menuEvent'", "function WailsSessionSecurityPrivate.handleInstalledBackdoorFinding");

  return String.raw`
local clock = 100000
function GetGameTimer() return clock end
local players = { [5] = 'Admin', [7] = 'Other', [9] = 'Third' }
function GetPlayerName(id) return players[id] end
function GetPlayers()
    local list = {}
    for id in pairs(players) do list[#list + 1] = tostring(id) end
    return list
end
local pedHidden = {}
function GetPlayerPed(id) return 1000 + id end
function GetEntityCoords(ped) return { x = ped, y = 20, z = 30 } end
function IsEntityVisible(ped) return not pedHidden[ped] end
local playerVehicle, vehicleModels = {}, {}
function GetVehiclePedIsIn(ped) return playerVehicle[ped - 1000] or 0 end
function NetworkGetNetworkIdFromEntity(entity) return entity - 20000 end
function NetworkGetEntityFromNetworkId(netId) return 20000 + netId end
function GetEntityModel(entity) return vehicleModels[entity] or 0 end
local resourceStates = { monitor = 'started', es_extended = 'started' }
function GetResourceState(name) return resourceStates[name] or 'missing' end
local invoking = 'monitor'
local function trustedGetInvokingResource() return invoking end
local trustedPcall = pcall
local registered = {}
function AddEventHandler(name, fn)
    registered[name] = registered[name] or {}
    registered[name][#registered[name] + 1] = fn
end
local function fire(name, ...)
    for _, fn in ipairs(registered[name] or {}) do fn(...) end
end
local devLogs, panelLogs, rebases = {}, {}, {}
local function logPlayerDev(src, message) devLogs[#devLogs + 1] = { src = src, message = message } end
local intents, grantCalls = 0, 0

WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    connectionEpochs = { [5] = 1, [7] = 1, [9] = 1 },
    nextConnectionEpoch = 1,
    actionGrants = {},
    clientReportActionWindows = {},
    installedPersistentStates = {},
    installedActionDurationMs = 3000,
    clientReportDeliveryGraceMs = 5000,
${tables}
${persistentRules}
}
local P = WailsSessionSecurityPrivate
P.isInstalledIntegrationResource = function() return true end
P.pushActionGrant = function() return true end
P.pushMovementRebase = function(target, detail) rebases[#rebases + 1] = { target = target, detail = detail } end
P.recordInstalledEntityIntent = function() intents = intents + 1 return true end
P.emitPanelLog = function(severity, category, message)
    panelLogs[#panelLogs + 1] = { severity = severity, category = category, message = message }
    return true
end
P.boundedPublicDiagnostic = function(value, limit) return tostring(value):sub(1, limit) end

${timers}
${grants}
${bridge}
${grantPlayerAction}
local shippedGrant = P.grantPlayerAction
P.grantPlayerAction = function(...)
    grantCalls = grantCalls + 1
    return shippedGrant(...)
end
${handlers}

local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual), 2)
    end
end
local function menu(target, action, allowed, data) fire('txsv:logger:menuEvent', target, action, allowed, data) end
local function grant(id, action) return P.hasActionGrant(id, action) end
local function window(id, detection) return P.hasClientReportActionWindow(id, detection) end
local function reset()
    P.txAdminStates = {}
    P.actionTrails = {}
    P.txAdminBoostedVehicles = {}
    P.txAdminBoostedCount = 0
    P.txAdminUnknownActions = {}
    P.actionGrants = {}
    P.clientReportActionWindows = {}
    P.installedPersistentStates = {}
    P.connectionEpochs = { [5] = 1, [7] = 1, [9] = 1 }
    P.ENFORCE_TXADMIN_BRIDGE = true
    devLogs, panelLogs, rebases = {}, {}, {}
    intents, grantCalls = 0, 0
    invoking = 'monitor'
    resourceStates.monitor = 'started'
    pedHidden, playerVehicle, vehicleModels = {}, {}, {}
    clock = clock + 1000000
end
local function trailSize(id)
    local trail = P.actionTrails[id]
    local size = 0
    if trail then for _ in pairs(trail.entries) do size = size + 1 end end
    return size
end
local function devLogged(fragment)
    for _, entry in ipairs(devLogs) do
        if entry.message:find(fragment, 1, true) then return true end
    end
    return false
end

-- 1. nobody is excused without a txAdmin state
reset()
check('plain movement grant', grant(5, 'movement'), false)
check('plain NoClip window', window(5, 'NoClip'), false)

-- 2. only the running monitor resource is believed, and only an allowed action
invoking = 'evil'
menu(5, 'playerModeChanged', true, 'noclip')
check('foreign resource ignored', grant(5, 'movement'), false)
check('foreign resource leaves no trail', trailSize(5), 0)
invoking = 'monitor'
resourceStates.monitor = 'stopped'
menu(5, 'playerModeChanged', true, 'noclip')
check('stopped monitor ignored', grant(5, 'movement'), false)
resourceStates.monitor = 'started'
menu(5, 'playerModeChanged', false, 'noclip')
check('denied mode gives nothing', grant(5, 'movement'), false)
check('denied mode is on the trail', trailSize(5), 1)
check('denied outcome', P.actionTrails[5].entries[1].outcome, 'denied')
menu(5, 'playerModeChanged', true, 'fly')
check('unknown mode gives nothing', grant(5, 'movement'), false)
menu(404, 'playerModeChanged', true, 'noclip')
check('unknown player gets no state', P.txAdminStates[404], nil)

-- 3. noclip: a fixed set of categories, never consumed, never weapon or entity
reset()
menu(5, 'playerModeChanged', true, 'noclip')
for _ = 1, 20 do check('noclip movement stays', grant(5, 'movement'), true) end
check('noclip protection', grant(5, 'protection'), true)
check('noclip appearance', grant(5, 'appearance'), true)
check('noclip camera', grant(5, 'camera'), true)
check('noclip vehicle', grant(5, 'vehicle'), true)
check('noclip never weapon', grant(5, 'weapon'), false)
check('noclip never entity', grant(5, 'entity'), false)
check('noclip never resource', grant(5, 'resource'), false)
for _, detection in ipairs({ 'NoClip', 'Invisible', 'AntiInvincible', 'AntiFreeCam', 'Teleport', 'SpeedHack',
    'AntiBlinkTeleport', 'AntiTeleportInVehicle', 'AntiReplicatedInvisible', 'AntiVehicleGodmode', 'AntiPedClipping' })
do
    check('noclip excuses ' .. detection, window(5, detection), true)
end
for _, detection in ipairs({ 'AntiWeaponSpawner', 'AntiKill', 'AntiIllegalHits', 'AntiAimlessHits', 'AntiWallHits',
    'AntiSpoofedBullets', 'AntiAttachToPlayer', 'AntiResourceStop', 'AntiCheatTamper', 'AntiCodeInjection', 'Nonsense' })
do
    check('noclip never excuses ' .. detection, window(5, detection), false)
end
check('another player is not excused', grant(7, 'movement'), false)
check('another player window', window(7, 'NoClip'), false)

-- 4. leaving noclip keeps the fall covered for 30 s, the camera category ends at once;
-- only AntiFreeCam keeps a 30 s trail (reports from the noclip arrive late), never AimBot/SilentAim
menu(5, 'playerModeChanged', true, 'none')
check('camera ends with noclip', grant(5, 'camera'), false)
check('fall protection after noclip', grant(5, 'protection'), true)
check('fall movement after noclip', grant(5, 'movement'), true)
check('freecam trail after noclip', window(5, 'AntiFreeCam'), true)
check('no aimbot trail after noclip', window(5, 'AimBot'), false)
check('no silent aim trail after noclip', window(5, 'SilentAim'), false)
check('no spectate trail after noclip', window(5, 'AntiSpectate'), false)
check('freecam trail is not another player', window(7, 'AntiFreeCam'), false)
clock = clock + 29000
check('fall still covered at 29s', window(5, 'AntiInvincible'), true)
check('freecam trail still at 29s', window(5, 'AntiFreeCam'), true)
clock = clock + 2000
check('fall trail over at 31s', grant(5, 'protection'), false)
check('fall trail window over', window(5, 'NoClip'), false)
check('freecam trail over at 31s', window(5, 'AntiFreeCam'), false)

-- 5. godmode covers protection only, with a short trail
reset()
menu(5, 'playerModeChanged', true, 'godmode')
check('godmode protection', grant(5, 'protection'), true)
check('godmode not movement', grant(5, 'movement'), false)
check('godmode AntiInvincible', window(5, 'AntiInvincible'), true)
check('godmode not NoClip', window(5, 'NoClip'), false)
menu(5, 'playerModeChanged', true, 'none')
clock = clock + 2000
check('godmode trail at 2s', grant(5, 'protection'), true)
clock = clock + 2000
check('godmode trail over at 4s', grant(5, 'protection'), false)

-- 6. superjump covers movement and stamina
reset()
menu(5, 'playerModeChanged', true, 'superjump')
check('superjump movement', grant(5, 'movement'), true)
check('superjump stamina', grant(5, 'stamina'), true)
check('superjump AntiSuperJump', window(5, 'AntiSuperJump'), true)
check('superjump AntiInfiniteStamina', window(5, 'AntiInfiniteStamina'), true)
check('superjump not AntiInvincible', window(5, 'AntiInvincible'), false)
menu(5, 'playerModeChanged', true, 'noclip')
check('mode switch keeps the old mode briefly', grant(5, 'stamina'), true)
clock = clock + 4000
check('old mode trail over', grant(5, 'stamina'), false)
check('new mode holds', grant(5, 'camera'), true)

-- 7. teleports open an 8 s movement window
for _, action in ipairs({ 'teleportCoords', 'teleportWaypoint', 'teleportPlayer' }) do
    reset()
    menu(5, action, true, { x = 1, y = 2, z = 3 })
    check(action .. ' movement', grant(5, 'movement'), true)
    if action == 'teleportWaypoint' then
        check('the waypoint position is logged before the jump, no rebase', #rebases, 0)
    else
        check(action .. ' rebase recipient', rebases[1] and rebases[1].target, 5)
        check(action .. ' rebase destination', rebases[1] and rebases[1].detail.x, 1)
    end
    check(action .. ' Teleport window', window(5, 'Teleport'), true)
    check(action .. ' not protection', grant(5, 'protection'), false)
    clock = clock + 7900
    check(action .. ' at 7.9s', grant(5, 'movement'), true)
    clock = clock + 200
    check(action .. ' over at 8.1s', grant(5, 'movement'), false)
    reset()
    menu(5, action, false, { x = 1, y = 2, z = 3 })
    check(action .. ' denied', grant(5, 'movement'), false)
    check(action .. ' denied without rebase', #rebases, 0)
end

-- 8. bring excuses the brought player, not the admin
reset()
menu(5, 'summonPlayer', true, 7)
check('summoned player movement', grant(7, 'movement'), true)
check('summoning admin not excused', grant(5, 'movement'), false)
check('rebase is sent to the summoned player', rebases[1] and rebases[1].target, 7)
check('summon uses the admin ped position', rebases[1] and rebases[1].detail.x, 1005)
check('summon is on the target trail', trailSize(7), 1)
menu(5, 'summonPlayer', true, 404)
check('summon of an unknown player', P.txAdminStates[404], nil)

-- 9. heals
reset()
menu(5, 'healSelf', true)
check('healSelf protection', grant(5, 'protection'), true)
check('healSelf AntiInfiniteRefill', window(5, 'AntiInfiniteRefill'), true)
clock = clock + 8100
check('heal over', grant(5, 'protection'), false)
menu(5, 'healPlayer', true, 7)
check('healPlayer target', grant(7, 'protection'), true)
check('healPlayer admin', grant(5, 'protection'), false)

-- 10. healAll is logged with a literal true by txAdmin, so only the real event counts
reset()
menu(5, 'healAll', true)
check('healAll menu event gives nothing', grant(7, 'protection'), false)
invoking = 'evil'
fire('txAdmin:events:playerHealed', { target = -1, author = 'x' })
check('heal event from a foreign resource', grant(7, 'protection'), false)
invoking = 'monitor'
fire('txAdmin:events:playerHealed', { target = 7, author = 'x' })
check('single heal event is not the heal-all path', grant(9, 'protection'), false)
fire('txAdmin:events:playerHealed', { target = -1, author = 'x' })
check('heal all covers 5', grant(5, 'protection'), true)
check('heal all covers 7', grant(7, 'protection'), true)
check('heal all covers 9', grant(9, 'protection'), true)

-- 11. repair
reset()
menu(5, 'vehicleRepair', true)
check('repair vehicle window', window(5, 'AntiVehicleRepair'), true)
clock = clock + 5100
check('repair over', window(5, 'AntiVehicleRepair'), false)

-- 12. boost belongs to the vehicle, for whoever drives it, and only for AntiVehicleModifications
reset()
playerVehicle[5] = 20300
vehicleModels[20300] = 111
menu(5, 'vehicleBoost', true)
clock = clock + 600000
check('boosted vehicle, admin', window(5, 'AntiVehicleModifications'), true)
check('boost is not a repair excuse', window(5, 'AntiVehicleRepair'), false)
check('boost is not a category grant', grant(5, 'vehicle'), false)
playerVehicle[5] = nil
check('admin on foot', window(5, 'AntiVehicleModifications'), false)
playerVehicle[7] = 20300
check('boosted vehicle, other driver', window(7, 'AntiVehicleModifications'), true)
playerVehicle[9] = 20301
vehicleModels[20301] = 111
check('other vehicle', window(9, 'AntiVehicleModifications'), false)
vehicleModels[20300] = 222
check('reused net id with another model', window(7, 'AntiVehicleModifications'), false)
vehicleModels[20300] = 111
check('reused net id stays forgotten', window(7, 'AntiVehicleModifications'), false)
check('boost count', P.txAdminBoostedCount, 0)
menu(5, 'vehicleBoost', true)
check('boost on foot records nothing', P.txAdminBoostedCount, 0)

-- 13. spectate: held until the end event, the ped turning visible again, or the hard limit
reset()
pedHidden[1005] = true
menu(5, 'spectatePlayer', true, 7)
check('spectate movement', grant(5, 'movement'), true)
check('spectate camera', grant(5, 'camera'), true)
check('spectate appearance', grant(5, 'appearance'), true)
check('spectate not protection', grant(5, 'protection'), false)
check('spectate AntiSpectate', window(5, 'AntiSpectate'), true)
clock = clock + 120000
check('spectate holds while hidden', grant(5, 'movement'), true)
source = 7
fire('txsv:req:spectate:end')
check('end from another player changes nothing', grant(5, 'camera'), true)
check('end from another player keeps the state', P.txAdminStates[5].spectateSince ~= nil, true)
source = 5
fire('txsv:req:spectate:end')
check('end keeps a short trail', grant(5, 'movement'), true)
check('spectate end keeps the freecam trail', window(5, 'AntiFreeCam'), true)
clock = clock + 8100
check('spectate over', grant(5, 'movement'), false)
check('freecam trail outlives the spectate trail', window(5, 'AntiFreeCam'), true)
check('aimbot never rides the freecam trail', window(5, 'AimBot'), false)
menu(5, 'spectatePlayer', true, 7)
pedHidden[1005] = nil
clock = clock + 20000
check('visible ped inside the first 30s still held', grant(5, 'camera'), true)
clock = clock + 12000
check('visible ped after 30s releases with a trail', grant(5, 'camera'), true)
check('spectate state gone', P.txAdminStates[5].spectateSince, nil)
clock = clock + 8100
check('released spectate over', grant(5, 'camera'), false)
pedHidden[1005] = true
menu(5, 'spectatePlayer', true, 7)
clock = clock + 3600001
check('spectate hard limit, trail only', grant(5, 'movement'), true)
check('spectate hard limit clears the state', P.txAdminStates[5].spectateSince, nil)

-- 14. a state never survives a reconnect under the same server id
reset()
menu(5, 'playerModeChanged', true, 'noclip')
P.connectionEpochs[5] = 2
check('new connection is not excused', grant(5, 'movement'), false)
check('stale state dropped', P.txAdminStates[5], nil)

-- 15. a stopped monitor ends every state
reset()
menu(5, 'playerModeChanged', true, 'noclip')
menu(7, 'playerModeChanged', true, 'godmode')
fire('onResourceStop', 'es_extended')
check('another resource stopping changes nothing', grant(5, 'movement'), true)
fire('onResourceStop', 'monitor')
check('monitor stop clears 5', grant(5, 'movement'), false)
check('monitor stop clears 7', grant(7, 'protection'), false)

-- 16. unknown and ignored actions
reset()
menu(5, 'brandNewAction', true, 'x')
menu(5, 'brandNewAction', true, 'x')
check('unknown action gives nothing', P.txAdminStates[5], nil)
local unknownLogs = 0
for _, entry in ipairs(devLogs) do
    if entry.message:find('unknown menu action', 1, true) then unknownLogs = unknownLogs + 1 end
end
check('unknown action logged once', unknownLogs, 1)
for _, action in ipairs({ 'freezePlayer', 'clearArea', 'drunkEffect', 'setOnFire', 'wildAttack', 'announcement' }) do
    menu(5, action, true, 7)
end
check('ignored actions give no state', P.txAdminStates[5], nil)
check('ignored actions give the target no state', P.txAdminStates[7], nil)

-- 16b. delete vehicle: its own key for the removal lane, never a grant category
reset()
check('no delete window at start', P.txAdminGrants(5, 'vehicle-delete'), false)
menu(5, 'deleteVehicle', false)
check('a denied delete opens nothing', P.txAdminGrants(5, 'vehicle-delete'), false)
menu(5, 'deleteVehicle', true)
check('delete vehicle opens its window', P.txAdminGrants(5, 'vehicle-delete'), true)
for _, action in ipairs({ 'movement', 'protection', 'appearance', 'camera', 'vehicle', 'entity', 'weapon', 'resource' }) do
    check('delete vehicle is no ' .. action .. ' grant', grant(5, action), false)
end
check('delete vehicle excuses no client report', window(5, 'AntiVehicleHijack'), false)
check('another admin has no window', P.txAdminGrants(7, 'vehicle-delete'), false)
clock = clock + 8000
check('the delete window closes', P.txAdminGrants(5, 'vehicle-delete'), false)
menu(5, 'deleteVehicle', true)
P.ENFORCE_TXADMIN_BRIDGE = false
check('not enforced: no delete window', P.txAdminGrants(5, 'vehicle-delete'), false)
P.ENFORCE_TXADMIN_BRIDGE = true
P.connectionEpochs[5] = 2
check('a reconnect ends the delete window', P.txAdminGrants(5, 'vehicle-delete'), false)

-- 17. the switch: off means log only
reset()
P.ENFORCE_TXADMIN_BRIDGE = false
menu(5, 'playerModeChanged', true, 'noclip')
check('not enforced: grant', grant(5, 'movement'), false)
check('not enforced: window', window(5, 'NoClip'), false)
check('not enforced: logged', devLogged('would excuse'), true)
playerVehicle[5] = 20300
vehicleModels[20300] = 111
menu(5, 'vehicleBoost', true)
check('not enforced: boost', window(5, 'AntiVehicleModifications'), false)

-- 18. spawnVehicle keeps its intent and grant, and is on the trail
reset()
menu(5, 'spawnVehicle', true, 'adder')
check('spawn intent', intents, 1)
check('spawn grant', grantCalls, 1)
check('spawn entity grant', grant(5, 'entity'), true)
menu(5, 'spawnVehicle', false, 'adder')
check('denied spawn intent', intents, 1)
check('denied spawn grant', grantCalls, 1)
local sawSpawn, sawGrant = false, false
for _, entry in pairs(P.actionTrails[5].entries) do
    if entry.origin == 'txadmin' and entry.native == 'spawnVehicle' then sawSpawn = true end
    if entry.origin == 'grant' and entry.category == 'entity' and entry.resource == 'monitor' then sawGrant = true end
end
check('spawn on the trail', sawSpawn, true)
check('grant on the trail', sawGrant, true)

-- 19. the trail: bounded ring, repeats collapse, per connection, cleaned text
reset()
for index = 1, 40 do
    P.noteScriptAction(5, 'client', 'res' .. index, 'SetEntityCoords', 'movement', 'observed')
end
check('ring is bounded', trailSize(5), 32)
reset()
for _ = 1, 50 do
    P.noteScriptAction(5, 'client', 'garage', 'SetEntityCoords', 'movement', 'observed')
end
check('repeats collapse', trailSize(5), 1)
check('repeat count', P.actionTrails[5].entries[1].count, 50)
P.noteScriptAction(5, 'client', 'bad\nname with spaces', 'Native"x', 'movement', 'observed')
check('resource text cleaned', P.actionTrails[5].entries[2].resource, 'bad?name?with?spaces')
check('native text cleaned', P.actionTrails[5].entries[2].native, 'Native?x')
check('no epoch, no trail', P.noteScriptAction(404, 'client', 'x', 'y', 'movement', 'observed'), false)
P.connectionEpochs[5] = 2
P.noteScriptAction(5, 'client', 'garage', 'SetEntityCoords', 'movement', 'observed')
check('new connection starts a new trail', trailSize(5), 1)

-- 20. the ban context: category filter, 15 s, newest first, capped, summary without natives
reset()
P.noteScriptAction(5, 'client', 'old_garage', 'SetEntityCoords', 'movement', 'observed')
clock = clock + 16000
P.noteScriptAction(5, 'client', 'esx_ambulancejob', 'SetEntityHealth', 'protection', 'observed')
clock = clock + 1000
P.noteScriptAction(5, 'client', 'qb-garages', 'SetEntityCoords', 'movement', 'observed')
clock = clock + 500
P.noteScriptAction(5, 'client', 'injected', 'SetEntityCoords', 'movement', 'not-integrated')
clock = clock + 500
local detail, summary = P.banScriptContext(5, 'NoClip')
check('context has detail', type(detail), 'string')
check('context skips other categories', detail:find('esx_ambulancejob', 1, true), nil)
check('context skips old entries', detail:find('old_garage', 1, true), nil)
check('context newest first', detail:find('injected', 1, true) < detail:find('qb-garages', 1, true), true)
check('context carries the outcome', detail:find('not-integrated', 1, true) ~= nil, true)
check('summary names resources', summary, 'injected (movement), qb-garages (movement)')
check('summary has no native', summary:find('SetEntityCoords', 1, true), nil)
local healDetail, healSummary = P.banScriptContext(5, 'AntiInfiniteRefill')
check('other detection sees its category', healSummary, 'esx_ambulancejob (protection)')
local allDetail = P.banScriptContext(5, 'UnknownDetection')
check('unknown detection sees everything recent', allDetail:find('esx_ambulancejob', 1, true) ~= nil, true)
check('nothing for an untouched player', P.banScriptContext(7, 'NoClip'), nil)
menu(7, 'playerModeChanged', true, 'noclip')
local txDetail, txSummary = P.banScriptContext(7, 'AntiKill')
check('txAdmin state shows for any detection', txDetail:find('txadmin=mode:noclip', 1, true) ~= nil, true)
check('txAdmin summary', txSummary, 'txAdmin (playerModeChanged)')
reset()
for index = 1, 12 do
    P.noteScriptAction(5, 'client', 'res' .. index, 'SetEntityCoords', 'movement', 'observed')
end
local manyDetail, manySummary = P.banScriptContext(5, 'Teleport')
local shown = 0
for _ in manyDetail:gmatch('SetEntityCoords') do shown = shown + 1 end
check('detail capped at 8', shown, 8)
local named = 0
for _ in manySummary:gmatch('%(movement%)') do named = named + 1 end
check('summary capped at 4', named, 4)

-- 21. logging: the dev line always, the panel line only with script activity and not twice in 10 s
reset()
P.logBanScriptContext(5, 'NoClip')
check('dev line without activity', devLogged('script context at ban: type=NoClip none'), true)
check('no panel line without activity', #panelLogs, 0)
P.noteScriptAction(5, 'client', 'qb-garages', 'SetEntityCoords', 'movement', 'observed')
P.logBanScriptContext(5, 'NoClip')
check('panel line with activity', #panelLogs, 1)
check('panel category', panelLogs[1].category, 'Ban context')
check('panel severity', panelLogs[1].severity, 'info')
check('panel line names the resource', panelLogs[1].message:find('qb-garages (movement)', 1, true) ~= nil, true)
check('panel line has no native', panelLogs[1].message:find('SetEntityCoords', 1, true), nil)
P.logBanScriptContext(5, 'NoClip')
check('panel line throttled', #panelLogs, 1)
clock = clock + 10000
P.noteScriptAction(5, 'client', 'qb-garages', 'SetEntityCoords', 'movement', 'observed')
P.logBanScriptContext(5, 'NoClip')
check('panel line after 10s', #panelLogs, 2)
menu(5, 'playerModeChanged', true, 'noclip')
P.logBanScriptContext(5, 'NoClip')
P.logBanScriptContext(7, 'Teleport')
local contextLines = {}
for _, entry in ipairs(devLogs) do
    if entry.message:find('script context at ban', 1, true) then contextLines[#contextLines + 1] = entry.message end
end

-- 22. server grants and held states land on the trail
reset()
P.grantPlayerAction(5, 'movement', 3000, { remainingUses = 1, nativeName = 'SetEntityCoords', resource = 'es_extended' })
check('grant noted', P.actionTrails[5].entries[1].origin, 'grant')
check('grant resource noted', P.actionTrails[5].entries[1].resource, 'es_extended')
P.recordInstalledPersistentState(5, 'SetEntityInvincible', true, 'es_extended')
check('held state noted', P.actionTrails[5].entries[2].outcome, 'held')
check('held state excuses its detection', window(5, 'AntiInvincible'), true)
P.recordInstalledPersistentState(5, 'SetEntityInvincible', false, 'es_extended')
check('released state noted', P.actionTrails[5].entries[3].outcome, 'released')

return 'ok:' .. cases .. '@@' .. table.concat(contextLines, '@@')
`;
}

function run(server) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  let source;
  try {
    source = program(server);
  } catch (error) {
    return { ok: false, message: String(error.message) };
  }
  const status = lauxlib.luaL_dostring(L, to_luastring(source));
  const text = to_jsstring(lua.lua_tostring(L, -1) ?? to_luastring("nil"));
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK && text.startsWith("ok:"), message: text };
}

const baseline = run(shippedServer);
assert.ok(baseline.ok, `shipped server.lua failed: ${baseline.message}`);
const [caseLine, ...contextLines] = baseline.message.split("@@");
const cases = Number(caseLine.slice(3));

// The analysis script reads the exact line the server writes.
const parsed = parseBanContext(contextLines.map((line) => `[dev] player: ${line}`).join(String.fromCharCode(10)));
assert.equal(parsed.length, contextLines.length, "every context line is parsed");
assert.ok(contextLines.length >= 5, "the VM produced context lines");
const withActions = parsed.filter((ban) => ban.actions.length > 0);
assert.ok(withActions.length >= 3, "lines with script actions are recognised");
assert.ok(parsed.some((ban) => ban.actions.length === 0 && ban.txAdmin === null), "a line without activity is counted");
const lastNoClip = parsed.filter((ban) => ban.type === "NoClip").at(-1);
assert.ok(lastNoClip.actions.some((a) => a.origin === "client" && a.resource === "qb-garages" && a.native === "SetEntityCoords" && a.category === "movement" && a.outcome === "observed"), "client action fields");
assert.ok(lastNoClip.actions.some((a) => a.origin === "txadmin" && a.native === "playerModeChanged"), "txAdmin action fields");
assert.match(lastNoClip.txAdmin ?? "", /mode:noclip/, "txAdmin state is carried");
const rows = summarizeBanContext(parsed);
const noClipRow = rows.find((row) => row.type === "NoClip");
assert.equal(noClipRow.bans, parsed.filter((ban) => ban.type === "NoClip").length);
assert.equal(noClipRow.withTxAdmin, 1);
assert.match(formatBanContext(rows), /NoClip: [0-9]+ bans, [0-9]+ with script context/);

const mutations = [
  ['the waypoint pre-jump position becomes a rebase', "\n            and action ~= 'teleportWaypoint'\n", "\n"],
  ['summon rebase goes to the admin', "P.pushMovementRebase(tonumber(data), { x = coords.x", "P.pushMovementRebase(target, { x = coords.x"],
  ['freecam trail only for AntiFreeCam', "if detectionType == 'AntiFreeCam' and txStates[target] ~= nil", "if txStates[target] ~= nil"],
  ['freecam trail set on leaving noclip', "            P.txAdminFreeCamTrail(state, now)\n", "\n"],
  ['freecam trail expires', "    if P.timerReached(GetGameTimer(), state.freeCamUntil) then", "    if false then"],
  ["delete vehicle becomes a vehicle grant",
    "        P.txAdminWindow(target, 'vehicle-delete', limits.deleteMs)",
    "        P.txAdminWindow(target, 'vehicle', limits.deleteMs)"],
  ["an action txAdmin denied still counts",
    "if acts ~= true or allowed ~= true then return false end",
    "if acts ~= true then return false end"],
  ["any resource may send the menu event",
    "if trustedGetInvokingResource() ~= 'monitor'\n        or GetResourceState('monitor') ~= 'started'\n    then\n        return\n    end\n    if action ~= 'spawnVehicle' then",
    "if action ~= 'spawnVehicle' then"],
  ["a state survives a reconnect",
    "    if state.connectionEpoch ~= P.connectionEpochs[target] then\n        P.txAdminStates[target] = nil\n        return false\n    end\n    local now = GetGameTimer()\n    local modes = P.txAdminModeActions",
    "    local now = GetGameTimer()\n    local modes = P.txAdminModeActions"],
  ["noclip excuses weapon checks",
    "noclip = { movement = true, protection = true,",
    "noclip = { weapon = true, movement = true, protection = true,"],
  ["a trail never ends",
    "        if P.timerReached(now, state.trailUntil) then\n            state.trailUntil = nil\n            state.trailActions = nil\n        else",
    "        if false then\n        else"],
  ["a window never ends",
    "            if P.timerReached(now, untilAt) then\n                state.windows[action] = nil\n            else",
    "            if false then\n            else"],
  ["a boosted net id is trusted without its model",
    "if modelOk and current == model then return true end",
    "if true then return true end"],
  ["the switch is ignored",
    "if granted and P.ENFORCE_TXADMIN_BRIDGE ~= true then",
    "if false then"],
  ["the boost ignores the switch",
    "if P.txAdminBoostedCount < 1 or P.ENFORCE_TXADMIN_BRIDGE ~= true then return false end",
    "if P.txAdminBoostedCount < 1 then return false end"],
  ["the ban context has no age limit",
    "            if age > limits.contextMs then break end\n",
    ""],
  ["hasActionGrant does not ask the bridge",
    "    if txStates and txStates[target] ~= nil and WailsSessionSecurityPrivate.txAdminGrants(target, action) then\n        return true\n    end\n    local state = WailsSessionSecurityPrivate.actionGrants[target]",
    "    local state = WailsSessionSecurityPrivate.actionGrants[target]"],
  ["a visible ped keeps the spectate state",
    "if visibleOk and (visible == true or visible == 1) then",
    "if false then"],
  ["any resource may announce a heal for everyone",
    "if trustedGetInvokingResource() ~= 'monitor' or type(data) ~= 'table' or data.target ~= -1 then return end",
    "if type(data) ~= 'table' or data.target ~= -1 then return end"],
  ["a single heal event heals everyone",
    "if trustedGetInvokingResource() ~= 'monitor' or type(data) ~= 'table' or data.target ~= -1 then return end",
    "if trustedGetInvokingResource() ~= 'monitor' or type(data) ~= 'table' then return end"],
  ["bring excuses the admin instead of the brought player",
    "if P.txAdminWindow(data, 'movement', limits.teleportMs) then",
    "if P.txAdminWindow(target, 'movement', limits.teleportMs) then"],
  ["the spectate end of one player ends another's",
    "if src then pcall(WailsSessionSecurityPrivate.txAdminEndSpectate, src, 'ended') end",
    "if src then pcall(WailsSessionSecurityPrivate.txAdminEndSpectate, 5, 'ended') end"],
  ["the panel line is not throttled",
    "        and (not trail.contextAt or P.timerElapsed(now, trail.contextAt) >= 10000)\n",
    ""],
  ["the summary carries the native",
    "or (entry.resource .. ' (' .. entry.category .. ')')",
    "or (entry.resource .. ' ' .. entry.native .. ' (' .. entry.category .. ')')"],
  ["repeats fill the ring",
    "        newest.at = now\n        newest.count = newest.count + 1\n        return true\n",
    "        newest.at = now\n        newest.count = newest.count + 1\n"],
];

let caught = 0;
for (const [label, from, to] of mutations) {
  assert.ok(shippedServer.includes(from), `mutation anchor missing: ${label}`);
  const mutated = shippedServer.replace(from, to);
  const result = run(mutated);
  assert.ok(!result.ok, `mutation survived: ${label}`);
  caught += 1;
}

// The bridge must stay reachable from both choke points and must never be a category the kill lanes read.
assert.match(shippedServer, /WailsSessionSecurityPrivate\.ENFORCE_TXADMIN_BRIDGE = true/);
const modeActions = between(shippedServer, "WailsSessionSecurityPrivate.txAdminModeActions = {", "WailsSessionSecurityPrivate.txAdminKnownActions = {");
assert.doesNotMatch(modeActions, /weapon|entity|resource|ui\b|voice|tutorial/);

// The removal lane asks for the delete window before it judges, and survives a harness without the bridge.
assert.match(shippedServer, /local txOk, txDeleting = pcall\(P\.txAdminGrants, owner, 'vehicle-delete'\)\s*if txOk and txDeleting == true then[\s\S]{0,160}return false\s*end\s*P\.recordCheatIncident\(owner, pos, victim\)/);

console.log(`txAdmin bridge and script action trail (real Lua VM): PASS (${cases} cases, ${caught} mutations caught)`);
