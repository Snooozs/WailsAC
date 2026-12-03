// Behaviour of the server lanes over replicated state and foreign-entity net events, run from the
// shipped server.lua blocks in a real Lua VM against a small stubbed world. Static only: nothing
// here is a live FXServer result (field shapes and native semantics are taken from the FXServer
// source, see the comments at each lane).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(start, end, label, inclusiveEnd = false) {
  const first = server.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = server.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return server.slice(first, inclusiveEnd ? last + end.length : last);
}

const timerHelpers = between("function WailsSessionSecurityPrivate.timerDelta(later, earlier)", "    return epoch\nend", "timers", true);
const telemetryBlock = between("WailsSessionSecurityPrivate.telemetryClaimLimits = {", "-- END client telemetry vs. OneSync divergence", "telemetry");
const strikeState = between("    local function strikeState(storage, src, key, threshold, windowMs)", "        return true, state.count\n    end", "strikeState", true);
const laneTables = between("    local pedTaskHijackLimits = {", "        return lane.weaponRanges[normalized], lane.longRangeWeapons[normalized] == true\n    end", "lane tables", true);
const judge = between("    local function judgeReplicatedPlayerState(src, ped, now)", "    local function captureDropSnapshot(src)", "judge");
const foreignPlayerPed = between("    local function foreignPlayerPed(sender, networkId)", "        return owner, ped\n    end", "foreignPlayerPed", true);
const taskHandlers = between("    AddEventHandler('givePedScriptedTaskEvent'", "    AddEventHandler('giveWeaponEvent'", "task handlers");
const sceneHandler = between("    local function handleForeignSyncedSceneControl", "    local function handleSoundExploit", "scene handler");
const fireHandler = between("    AddEventHandler('fireEvent'", "    AddEventHandler('ptFxEvent'", "fire handler");
const damageBlock = between("        local lane = serverLaneState\n        local hitExists", "        local senderPedExists = ", "damage lanes");
// what the handler reads about the hit entity and the shooter once, before the lanes use it
const hitFacts = between("        local hitLive = hitEntity ~= 0", "        if hitOwner and hitOwner ~= sender then", "hit facts");
const claimPairing = between("        if previous then\n            state.previousSkip", "            state.previousHitAt = previous.hitAt\n        end", "skip claim pairing", true);
const sanitizeLiveState = between("local function sanitizeClientLiveState(data, src)", "\n    return state\nend", "sanitizeClientLiveState", true);
const killBlock = between("        if antiKillActive and (damageType == 3 or damageType == 10) and not fists", "        if antiSuperPunchActive and fists then", "kill lane");
const pedArrival = between("    serverLaneState.releasedPedArrival = {", "    -- END released ped arrival window", "ped arrival window");
const objectSpawnBlock = between("    serverLaneState.objectSpawn = {", "    -- END SpawnObject proximity", "spawn object proximity");
const releasedPedHelpers = between("    local function entityRemainsAttributedToPlayer(entity, sender)", "    local function readAntiThrowVehicleSpeed(", "released ped helpers");
const releasedVehicleBan = between("    local function banUnattributedReleasedVehicle", "    local function handleReleasedVehicleCreation", "released vehicle ban");
const warpBlock = between("                                local warpedIntoForeignVehicle = false", "                                if current then\n", "vehicle warp lane");
const explosionBlock = between("        if serverLaneState.remoteExplosionTypes[explosionType] == true", "        if spawnExplosionActive", "explosion lane");
const remoteKillJudge = between("    function serverLaneState.judgeRemoteKill(", "    AddEventHandler('weaponDamageEvent'", "remote kill judge");
const vehicleHitBlock = between("        if DEV and hitLive and GetEntityType(hitEntity) == 2 then", "        local lane = serverLaneState\n        local hitExists", "vehicle hit call site");
const vehicleExplosionLog = between("        if DEV then\n            local ownPed = GetPlayerPed(sender)", "        if tonumber(data.damageScale or 0) <= 0", "vehicle explosion dev log");
const collapseArbiter = between("WailsSessionSecurityPrivate.vehicleCollapseReportPattern = ", "function WailsSessionSecurityPrivate.decideWeaponSuspicion", "collapse report arbiter");
// Both report lanes arbitrate the client's collapse report, the explosion handler asks the lane before any
// other explosion rule, and the watcher thread only wakes while a vehicle is being followed.
assert.equal(server.split("if WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(src, detectionType,").length - 1, 2);
assert.match(server, /if enabled\('AntiVehicleExplode'\) and serverLaneState\.judgeVehicleExplosion\(explosionType, data, GetGameTimer\(\)\) then\s*CancelEvent\(\)\s*return\s*end/);
assert.match(server, /if next\(serverLaneState\.vehicleWatch\) ~= nil then\s*local scanOk, scanError = pcall\(serverLaneState\.scanVehicleCollapse/);
// The two DevMode lines are observation, never a verdict: no cancel, no ban, no early return.
assert.doesNotMatch(vehicleHitBlock.split("if vehicleExplodeActive")[0], /CancelEvent|ban\(|return/);
assert.doesNotMatch(vehicleExplosionLog, /CancelEvent|ban\(|return/);
// The lane counts toward the per-sender damage aggregate guard like every other damage lane.
assert.match(server, /local senderDamageAggregateCounted = antiKillActive[\s\S]{0,260}or vehicleExplodeActive/);
const remoteSpawnJudge = between("    function serverLaneState.judgeRemoteSpawn(", "    function serverLaneState.sampleTaskSpam(src, ped, now)", "remote spawn judge");
const detonationBlock = between("    function serverLaneState.recordProjectileLaunch(sender)", "    AddEventHandler('explosionEvent'", "detonation and framework lanes");
const ramScan = between("    function serverLaneState.scanRemoteVehicleControl(now)", "    CreateThread(function()\n        while true do\n            Wait(1000)\n            local scanOk", "ram scan");
const telekinesisScan = between("    function serverLaneState.recordExplosion(data)", "    CreateThread(function()\n        while true do\n            Wait(serverLaneState.telekinesisScanMs)", "telekinesis scan");
const selfReviveLanes = between("    function serverLaneState.sampleTaskSpam(src, ped, now)", "    -- END AntiSelfRevive", "task spam and self revive");
const reviveWitnessGate = between("WailsSessionSecurityPrivate.reviveWitnesses = {}", "function WailsSessionSecurityPrivate.consumeClientHealthRefillWitness(target)", "revive witness gate");
const victimRestoreBlock = between("WailsSessionSecurityPrivate.victimRestore = {", "function WailsSessionSecurityPrivate.logEvidenceTiming(capture)", "victim restore");
const creatorArbitration = between("WailsSessionSecurityPrivate.entityCreatorLimits = {", "function WailsSessionSecurityPrivate.decideWeaponSuspicion", "creator arbitration");
const attachScan = between("    function serverLaneState.scanAttachedToPlayers(now)", "    CreateThread(function()\n        while true do\n            Wait(serverLaneState.attachScanMs)", "attach scan");
const sprintWitness = between("WailsSessionSecurityPrivate.clientSprintWitnesses = {}", "function WailsSessionSecurityPrivate.consumeClientMovementWitness(target, position)", "sprint witness");
const foreignVehicle = between("    function serverLaneState.foreignVehicleVictim(vehicle, src, ped, ambientIsNobodys)", "    function serverLaneState.sampleBlink(src, ped, now)", "foreign vehicle helper");
const hijackLanes = between("    function serverLaneState.readHijackSnapshot(", "    CreateThread(function()\n        while true do\n            Wait(serverLaneState.hijackScanMs)", "vehicle hijack lanes");
const pedClippingLane = between("    function serverLaneState.findPedLaunch(history)", "    CreateThread(function()\n        while true do\n            Wait(serverLaneState.clipScanMs)", "ped clipping lane");
const weaponSpoofJudge = between("WailsSessionSecurityPrivate.weaponSpoofIgnoredHeld = {", "-- END held weapon claim comparison", "weapon spoof judge");

const program = `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then
        error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0)
    end
end

local clock = 100000
function GetGameTimer() return clock end
local V = {}
local function vec(x, y, z) return setmetatable({ x = x, y = y, z = z }, V) end
V.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y, a.z - b.z) end
V.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
function vector3(x, y, z) return vec(x, y, z) end

function GetHashKey(text)
    local h = 0
    for i = 1, #text do
        h = (h + text:byte(i)) & 0xFFFFFFFF
        h = (h + (h << 10)) & 0xFFFFFFFF
        h = h ~ (h >> 6)
    end
    h = (h + (h << 3)) & 0xFFFFFFFF
    h = h ~ (h >> 11)
    return (h + (h << 15)) & 0xFFFFFFFF
end

local entities, players = {}, {}
local function ped(handle, fields) entities[handle] = fields; return handle end
local function player(src, handle, fields)
    fields.player = true
    fields.owner = src
    fields.health = fields.health or 200
    players[src] = { ped = ped(handle, fields) }
    WailsSessionSecurityPrivate.connectionEpochs[src] = WailsSessionSecurityPrivate.connectionEpochs[src] or src
end

function GetPlayerName(src) return players[tonumber(src)] and 'p' or nil end
function GetPlayerPed(src) local p = players[tonumber(src)] return p and p.ped or 0 end
function GetPlayers()
    local list = {}
    for src in pairs(players) do list[#list + 1] = src end
    table.sort(list)
    for i = 1, #list do list[i] = tostring(list[i]) end
    return list
end
function DoesEntityExist(e) return entities[e] ~= nil end
function IsPedAPlayer(e) return entities[e] ~= nil and entities[e].player == true end
function GetEntityCoords(e) return entities[e] and entities[e].pos or vec(0, 0, 0) end
function GetEntityType(e) return entities[e] and entities[e].type or 0 end
function NetworkGetEntityOwner(e) return entities[e] and entities[e].owner or -1 end
function NetworkGetEntityFromNetworkId(id)
    for handle, e in pairs(entities) do if e.netId == id then return handle end end
    return 0
end
function GetPedInVehicleSeat(v) return entities[v] and entities[v].driver or 0 end
function GetVehicleBodyHealth(v) return entities[v].body end
function GetVehicleEngineHealth(v) return entities[v].engine end
function GetEntityHealth(e) return entities[e].health end
function GetEntityHeading() return 0.0 end
function GetVehiclePedIsIn(p) return entities[p].vehicle or 0 end
function IsPedInAnyVehicle(p) return (entities[p].vehicle or 0) ~= 0 end
function IsPedSwimming(p) return entities[p].swimming == true end
function GetEntityModel(e) return entities[e] and entities[e].model or 0 end
function GetEntityAttachedTo(e) return entities[e] and entities[e].attachedTo or 0 end
function GetSelectedPedWeapon(p) return entities[p].weapon or 2725352035 end
local function playerField(src, key, default)
    local p = players[tonumber(src)]
    local e = p and entities[p.ped]
    if e == nil or e[key] == nil then return default end
    return e[key]
end
function GetPlayerInvincible(src) return playerField(src, 'invincible', false) end
function IsPlayerUsingSuperJump(src) return playerField(src, 'superJump', false) end
function GetPlayerWeaponDamageModifier(src) return playerField(src, 'weaponModifier', 1.0) end
function GetPlayerMeleeWeaponDamageModifier(src) return playerField(src, 'meleeModifier', 1.0) end
function IsPlayerInFreeCamMode(src) return playerField(src, 'freeCam', false) end
function GetPlayerFocusPos(src) return playerField(src, 'focus', vec(0, 0, 0)) end
function GetPlayerCameraRotation(src) return playerField(src, 'camera', vec(0, 0, 0)) end

cancelled, bans, enabledSet, bypass = 0, {}, {}, {}
function CancelEvent() cancelled = cancelled + 1 end
local function ban(src, detection, reason) bans[#bans + 1] = { src = src, detection = detection, reason = reason } return true end
local function bypassed(src, detection) return bypass[detection] == true end
local function activeFor(src, detection) return enabledSet[detection] == true and not bypassed(src, detection) end
local function validPlayer(src) src = tonumber(src) return src and src > 0 and players[src] and src or nil end
devLogs = {}
local function logPlayerDev(src, text) devLogs[#devLogs + 1] = text end
local function logDev() end
local DEV = false
clientLiveState = {}

WailsSessionSecurityPrivate = {
    timerModulus = 4294967296, timerHalfRange = 2147483648,
    connectionEpochs = {}, nextConnectionEpoch = 0, admittedAt = {}, windows = {},
    legacyDetectionPolicy = {},
}
function WailsSessionSecurityPrivate.hasClientReportActionWindow(src, detection)
    return WailsSessionSecurityPrivate.windows[detection] == true
end
holderLanes, holderQueries = {}, {}
function WailsSessionSecurityPrivate.clientHolderExcuses(src, laneName, now, netId)
    holderQueries[#holderQueries + 1] = { src = src, lane = laneName, netId = netId }
    local held = holderLanes[laneName]
    if type(held) == 'number' then return held == netId end
    return held == true
end

${timerHelpers}
${telemetryBlock}
foreignEntityEventStrikes, burnPlayerStrikes = {}, {}
${strikeState}
${laneTables}
${judge}
${sanitizeLiveState}
${foreignPlayerPed}
local handlers = {}
local function AddEventHandler(name, fn) handlers[name] = fn end
${taskHandlers}
${sceneHandler}
${fireHandler}
local function damageLane(sender, data)
    sender = validPlayer(sender)
    local weaponType = tonumber(data.weaponType) or 0
    local damage = tonumber(data.weaponDamage) or 0
    local senderPed = GetPlayerPed(sender)
    local hitEntity = type(data.hitGlobalId) == 'number' and NetworkGetEntityFromNetworkId(data.hitGlobalId) or 0
${hitFacts}
${damageBlock}
end
weaponHistory, ignoredSpoofedBulletWeapons, grants, intents = {}, {}, {}, {}
function WailsSessionSecurityPrivate.hasActionGrant(src, action) return grants[action] == true end
function WailsSessionSecurityPrivate.consumeInstalledEntityIntent(src, kind, model)
    if intents[model] then intents[model] = nil return true end
    return false
end
local function killLane(sender, data, antiKillActive)
    sender = validPlayer(sender)
    local weaponType = tonumber(data.weaponType) or 0
    local damage = tonumber(data.weaponDamage) or 0
    local flags = tonumber(data.damageFlags) or 0
    local parentGlobalId = tonumber(data.parentGlobalId) or -1
    local remoteKillActive = activeFor(sender, 'AntiRemoteKill')
    local damageType = tonumber(data.damageType) or 0
    local fists = weaponType == 2725352035
    local senderPed = GetPlayerPed(sender)
    local hitEntity = type(data.hitGlobalId) == 'number' and NetworkGetEntityFromNetworkId(data.hitGlobalId) or 0
${hitFacts}
${killBlock}
end
function NetworkGetFirstEntityOwner(e) return entities[e] and (entities[e].firstOwner or entities[e].owner) or -1 end
function HasEntityBeenMarkedAsNoLongerNeeded(e) return entities[e].released == true end
function GetPlayerRoutingBucket(src) return playerField(src, 'bucket', 0) end
function GetEntityRoutingBucket(e) return entities[e] and entities[e].bucket or 0 end
function GetEntityPopulationType(e) return entities[e] and entities[e].popType or 5 end
function GetEntityScript(e) return entities[e] and entities[e].script or nil end
${pedArrival}
${objectSpawnBlock}
${releasedPedHelpers}
${releasedVehicleBan}
${foreignVehicle}
trustedMovement = {}
local timers = {}
Citizen = { SetTimeout = function(ms, fn) timers[#timers + 1] = { at = clock + ms, fn = fn } end }
local function runTimers()
    local due = timers
    timers = {}
    for _, timer in ipairs(due) do
        if clock >= timer.at then timer.fn() else timers[#timers + 1] = timer end
    end
end
function GetVehicleType(e) return entities[e] and entities[e].vehicleType or 'automobile' end
function enabled(name) return enabledSet[name] == true end
invokingResource = nil
function GetInvokingResource() return invokingResource end
stateSets, stateHandlers, removedHandlers = {}, 0, 0
function Player(id) return { state = { set = function(_, key, value) stateSets[#stateSets + 1] = { bag = 'player:' .. id, key = key, value = value } end } } end
function Entity(e) return { state = { set = function(_, key, value) stateSets[#stateSets + 1] = { bag = 'entity', key = key, value = value } end } } end
function AddStateBagChangeHandler() stateHandlers = stateHandlers + 1 return 'cookie' .. stateHandlers end
function RemoveStateBagChangeHandler() removedHandlers = removedHandlers + 1 end
function NetworkGetNetworkIdFromEntity(e) return entities[e] and entities[e].netId or 0 end
${remoteKillJudge}
${collapseArbiter}
${remoteSpawnJudge}
${creatorArbitration}
function RegisterNetEvent() end
function GetAllVehicles()
    local list = {}
    for handle, e in pairs(entities) do if e.type == 2 then list[#list + 1] = handle end end
    table.sort(list)
    return list
end
function GetEntitySpeed(e) return entities[e] and entities[e].speed or 0.0 end
deleted = {}
function DeleteEntity(e) deleted[#deleted + 1] = e entities[e] = nil end
restored, rotated = {}, {}
function SetEntityCoords(e, x, y, z) restored[#restored + 1] = e entities[e].pos = vec(x, y, z) end
function SetEntityRotation(e, x, y, z) rotated[e] = vec(x, y, z) end
function SetEntityVelocity(e) entities[e].speed = 0.0 end
function GetEntityRotation(e) return entities[e] and entities[e].rot or vec(0, 0, 0) end
function vehicleHasAnyOccupant(v) return (entities[v] and entities[v].driver or 0) ~= 0 end
${detonationBlock}
${ramScan}
${telekinesisScan}
NOW_S = 1800000000
os.time = function() return NOW_S end
KVP = {}
function GetResourceKvpInt(key) return KVP[key] or 0 end
function SetResourceKvpInt(key, value) KVP[key] = value end
WailsSessionSecurityPrivate.clientHealthRefillWitnesses = {}
WailsSessionSecurityPrivate.clientHealthRefillWitnessWindowMs = 60000
WailsSessionSecurityPrivate.clientHealthRefillWitnessTtlMs = 8000
${reviveWitnessGate}
${selfReviveLanes}
banInProgress, clientEvents, controls, actionGrants, clearedTasks = {}, {}, {}, {}, {}
function TriggerClientEvent(name, target) clientEvents[#clientEvents + 1] = name .. '>' .. tostring(target) end
function sendSecureControl(target, kind, payload)
    controls[#controls + 1] = { target = target, kind = kind, payload = payload }
    return true
end
function WailsSessionSecurityPrivate.grantPlayerAction(target, action)
    actionGrants[#actionGrants + 1] = action .. '>' .. tostring(target)
    return true
end
function ClearPedTasksImmediately(ped) clearedTasks[#clearedTasks + 1] = ped end
WailsSessionSecurityPrivate.cheatIncidents, WailsSessionSecurityPrivate.victimHistory = {}, {}
WailsSessionSecurityPrivate.deadPlayersByAttacker = {}
${victimRestoreBlock}
${attachScan}
${hijackLanes}
${pedClippingLane}
function reportAndBanPlayer(src, detection, reason) bans[#bans + 1] = { src = src, detection = detection, reason = reason } end
function WailsSessionSecurityPrivate.hasGameplayBypass(src, detection) return bypass[detection] == true end
WailsSessionSecurityPrivate.unarmedWeaponHash = 2725352035
${weaponSpoofJudge}
function IsEntityVisible(e) return entities[e] == nil or entities[e].visible ~= false end
function IsPedRagdoll(e) return entities[e] ~= nil and entities[e].ragdoll == true end
function IsEntityPositionFrozen(e) return entities[e] ~= nil and entities[e].frozen == true end
function GetEntityCollisionDisabled(e)
    if entities[e] ~= nil and entities[e].collisionError then error('collision read failed') end
    return entities[e] ~= nil and entities[e].noCollision == true
end
witnessRecent = false
function WailsSessionSecurityPrivate.clientMovementWitnessRecent() return witnessRecent == true end
installedResources = { drugs = true }
function WailsSessionSecurityPrivate.isInstalledIntegrationResource(name) return installedResources[name] == true end
${sprintWitness}
taskTypes, scriptCommands = {}, {}
function GetPedSpecificTaskType(ped, index) return (taskTypes[ped] or {})[index + 1] end
function GetPedScriptTaskCommand(ped) return scriptCommands[ped] or 0 end
Wails = { RuntimeSettings = {} }
serverMovementStrikes, witnesses = {}, 0
function WailsSessionSecurityPrivate.consumeClientMovementWitness()
    if witnesses > 0 then witnesses = witnesses - 1 return true end
    return false
end
local function warpLane(src, previous, current, teleportActive)
    local now = clock
${warpBlock}
end
local function explosionLane(sender, data, remoteExplosionActive)
    sender = validPlayer(sender)
    local explosionType = tonumber(data.explosionType)
    local weaponHash = 0
    local ignoredExplosionWeaponHashes = {}
${explosionBlock}
end

local function receiveClaim(src, skip)
    local previous = clientLiveState[src]
    local state = { skip = skip, receivedAt = clock }
${claimPairing}
    clientLiveState[src] = state
end

local function reset()
    entities, players = {}, {}
    cancelled, bans = 0, {}
    enabledSet, bypass = {}, {}
    WailsSessionSecurityPrivate.windows = {}
    WailsSessionSecurityPrivate.admittedAt = {}
    WailsSessionSecurityPrivate.telemetryClaimState = {}
    foreignEntityEventStrikes = {}
    burnPlayerStrikes = {}
    serverLaneState.camera = {}
    serverLaneState.skipJudged = {}
    serverLaneState.vehicleHits = {}
    serverLaneState.killCamera = {}
    serverLaneState.remoteSpawnPending = {}
    serverLaneState.remoteSpawnLastStrike = {}
    serverLaneState.blink = {}
    serverLaneState.invisiblePos = {}
    serverLaneState.attachStruck = {}
    serverLaneState.releasedPedArrival.bucket, serverLaneState.releasedPedArrival.epoch = {}, {}
    serverLaneState.releasedPedArrival.changedAt, serverLaneState.releasedPedArrival.loggedAt = {}, {}
    WailsSessionSecurityPrivate.entityCreators = { byNetId = {}, count = 0 }
    witnessRecent = false
    deleted = {}
    trustedMovement = {}
    grants = {}
    clientLiveState = {}
    holderLanes, holderQueries = {}, {}
    clock = clock + 1000000
end
local PISTOL = GetHashKey('WEAPON_PISTOL')
local SNIPER = GetHashKey('WEAPON_HEAVYSNIPER')

-- ---- AntiLongRangeHits: cap = 120 * 1.25 * 2 + 30 = 330m for a pistol ----
reset()
enabledSet.AntiLongRangeHits = true
player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
player(2, 102, { netId = 1002, pos = vec(400, 0, 0) })
damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 })
check('long-range cancels', cancelled, 1)
check('long-range no ban on first hit', #bans, 0)
damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 })
damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 })
check('long-range bans after three', #bans, 1)
check('long-range ban type', bans[1].detection, 'AntiLongRangeHits')
reset()
enabledSet.AntiLongRangeHits = true
player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
player(2, 102, { netId = 1002, pos = vec(320, 0, 0) })
for _ = 1, 5 do damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 }) end
check('within cap never cancels', cancelled, 0)
entities[102].pos = vec(1400, 0, 0)
for _ = 1, 5 do damageLane(1, { weaponType = SNIPER, weaponDamage = 100, hitGlobalId = 1002 }) end
check('unlisted weapon never judged', cancelled + #bans, 0)
enabledSet.AntiLongRangeHits = false
for _ = 1, 5 do damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 }) end
check('switch off never judges', cancelled + #bans, 0)

-- ---- AntiReplicatedVehicleGodmode: 8 hits, 2 shooters, >= 3s, health unchanged ----
local function vehicleWorld()
    reset()
    enabledSet.AntiReplicatedVehicleGodmode = true
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(50, 0, 0) })
    player(3, 103, { netId = 1003, pos = vec(0, 50, 0) })
    ped(200, { type = 2, netId = 2000, pos = vec(60, 0, 0), owner = 2, driver = 102, body = 1000, engine = 1000 })
end
vehicleWorld()
for hit = 1, 8 do
    clock = clock + 500
    damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 })
end
check('vehicle godmode bans driver', #bans, 1)
check('vehicle godmode bans the driver, not a shooter', bans[1] and bans[1].src, 2)
vehicleWorld()
for hit = 1, 8 do
    clock = clock + 500
    entities[200].body = entities[200].body - 10
    damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 })
end
check('damage taken never bans', #bans, 0)
vehicleWorld()
for _ = 1, 12 do clock = clock + 500 damageLane(1, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('one shooter never bans', #bans, 0)
vehicleWorld()
for hit = 1, 8 do damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('burst under the minimum span never bans', #bans, 0)
vehicleWorld()
bypass.AntiVehicleGodmode = true
for hit = 1, 8 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('AntiVehicleGodmode bypass exempts the server twin', #bans, 0)
vehicleWorld()
entities[103].pos = vec(0, 400, 0)
for hit = 1, 8 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('a shooter out of range does not count', #bans, 0)
-- Passengers shooting out of the window hit the car they sit in; the driver is never judged for it.
vehicleWorld()
entities[101].vehicle = 200
entities[103].vehicle = 200
for hit = 1, 12 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('occupants hitting their own car never ban the driver', #bans, 0)
vehicleWorld()
entities[101].vehicle = 200
for hit = 1, 12 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('an occupant hit does not count towards the two shooters', #bans, 0)
vehicleWorld()
for hit = 1, 8 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('two outside shooters still ban', #bans, 1)
-- A script that made this one vehicle invincible on the driver's client is mirrored with its network id.
vehicleWorld()
holderLanes['vehicle-godmode'] = 2000
for hit = 1, 12 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('a mirrored vehicle holder exempts that vehicle', #bans, 0)
check('the lane asks for the driver and the hit vehicle', holderQueries[#holderQueries].src == 2
    and holderQueries[#holderQueries].lane == 'vehicle-godmode' and holderQueries[#holderQueries].netId == 2000, true)
vehicleWorld()
holderLanes['vehicle-godmode'] = 2001
for hit = 1, 8 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('a holder for another vehicle never exempts', #bans, 1)
-- Armored vanilla vehicles shrug off bullets by design: hits on them never build the godmode window.
for _, name in ipairs(serverLaneState.armoredModelNames) do
    vehicleWorld()
    entities[200].model = GetHashKey(name)
    for hit = 1, 12 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
    check('armored ' .. name .. ' is never judged for godmode', #bans, 0)
end
vehicleWorld()
entities[200].model = GetHashKey('sultan')
for hit = 1, 8 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('an ordinary model still bans', #bans, 1)
vehicleWorld()
entities[200].model = GetHashKey('rhino') - 4294967296
for hit = 1, 12 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
check('a signed armored model hash is recognized', #bans, 0)
vehicleWorld()
local realGetEntityModel = GetEntityModel
GetEntityModel = function() error('no model') end
for hit = 1, 8 do clock = clock + 500 damageLane(hit % 2 == 0 and 1 or 3, { weaponType = PISTOL, weaponDamage = 30, hitGlobalId = 2000 }) end
GetEntityModel = realGetEntityModel
check('an unreadable model keeps the lane judging', #bans, 1)
check('the armored list is the eight vanilla tanks and walkers', #serverLaneState.armoredModelNames, 8)

-- ---- AntiRemoteExplosions ----
local function explosionWorld()
    reset()
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0), weapon = PISTOL })
    player(2, 102, { netId = 1002, pos = vec(400, 0, 0) })
end
explosionWorld()
explosionLane(1, { explosionType = 7, posX = 402, posY = 0, posZ = 0 }, true)
check('remote car explosion cancels', cancelled, 1)
explosionLane(1, { explosionType = 7, posX = 402, posY = 0, posZ = 0 }, true)
explosionLane(1, { explosionType = 7, posX = 402, posY = 0, posZ = 0 }, true)
check('remote explosion bans after three', #bans, 1)
explosionWorld()
entities[101].weapon = SNIPER
for _ = 1, 4 do explosionLane(1, { explosionType = 7, posX = 402, posY = 0, posZ = 0 }, true) end
check('long-range weapon held never judged', cancelled + #bans, 0)
entities[101].weapon = PISTOL
entities[101].vehicle = 999
for _ = 1, 4 do explosionLane(1, { explosionType = 7, posX = 402, posY = 0, posZ = 0 }, true) end
check('sender in a vehicle never judged', cancelled + #bans, 0)
entities[101].vehicle = nil
for _ = 1, 4 do explosionLane(1, { explosionType = 2, posX = 402, posY = 0, posZ = 0 }, true) end
check('sticky bomb never judged', cancelled + #bans, 0)
for _ = 1, 4 do explosionLane(1, { explosionType = 7, posX = 0.5, posY = 0.5, posZ = 0 }, true) end
check('near-origin offset never judged', cancelled + #bans, 0)
for _ = 1, 4 do explosionLane(1, { explosionType = 7, posX = 450, posY = 0, posZ = 0 }, true) end
check('no player next to it never judged', cancelled + #bans, 0)
WailsSessionSecurityPrivate.windows.AntiRemoteExplosions = true
for _ = 1, 4 do explosionLane(1, { explosionType = 7, posX = 402, posY = 0, posZ = 0 }, true) end
check('integration entity window exempts', cancelled + #bans, 0)

-- ---- judgeReplicatedPlayerState ----
local function stateWorld(fields)
    reset()
    fields.pos = fields.pos or vec(0, 0, 0)
    player(1, 101, fields)
    WailsSessionSecurityPrivate.admittedAt[1] = clock - 60000
end
local function tickFor(ms)
    for _ = 1, ms // 1000 do
        clock = clock + 1000
        judgeReplicatedPlayerState(1, 101, clock)
    end
end
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(serverLaneState.flagSpanMs + 2000)
check('invincible for the span bans', #bans, 1)
check('invincible ban type', bans[1] and bans[1].detection, 'AntiReplicatedPlayerFlags')
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
WailsSessionSecurityPrivate.admittedAt[1] = clock
tickFor(12000)
check('admission grace suppresses', #bans, 0)
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
WailsSessionSecurityPrivate.windows.AntiInvincible = true
tickFor(12000)
check('integration invincible state exempts', #bans, 0)
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
bypass.AntiInvincible = true
tickFor(12000)
check('AntiInvincible bypass exempts', #bans, 0)
stateWorld({ invincible = true, health = 100 })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(12000)
check('a dead player is never judged', #bans, 0)
-- A state an integrated script holds on the client is mirrored to the server and asked per lane.
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
holderLanes['replicated-invincible'] = true
tickFor(30000)
check('a mirrored invincibility holder exempts', #bans, 0)
holderLanes['replicated-invincible'] = nil
tickFor(serverLaneState.flagSpanMs - 1000)
check('a released holder restarts the span', #bans, 0)
tickFor(3000)
check('and the flag bans once it holds for the span', #bans, 1)
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
holderLanes['replicated-freecam'], holderLanes['replicated-superjump'] = true, true
holderLanes['replicated-damage-modifier'], holderLanes['replicated-invisible'] = true, true
tickFor(serverLaneState.flagSpanMs + 2000)
check('holders of other lanes never exempt invincibility', #bans, 1)
stateWorld({ superJump = true })
enabledSet.AntiReplicatedPlayerFlags = true
holderLanes['replicated-superjump'] = true
tickFor(30000)
check('a mirrored super jump holder exempts', #bans, 0)
stateWorld({ superJump = true })
enabledSet.AntiReplicatedPlayerFlags = true
holderLanes['replicated-invincible'] = true
tickFor(serverLaneState.flagSpanMs + 2000)
check('an invincibility holder never exempts super jump', #bans, 1)
stateWorld({ weaponModifier = 10.0 })
enabledSet.AntiReplicatedPlayerFlags = true
holderLanes['replicated-damage-modifier'] = true
tickFor(30000)
check('a mirrored damage modifier holder exempts', #bans, 0)
stateWorld({ weaponModifier = 10.0 })
enabledSet.AntiReplicatedPlayerFlags = true
holderLanes['replicated-invincible'] = true
tickFor(12000)
check('an invincibility holder never exempts a damage modifier', #bans, 1)
stateWorld({ weaponModifier = 12.0, health = 100 })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(12000)
check('V183 never judges a dead ped with a stale modifier', #bans, 0)
stateWorld({ weaponModifier = 12.0 })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(4000)
player(1, 102, { meleeModifier = 12.0 })
for _ = 1, 4 do
    clock = clock + 1000
    judgeReplicatedPlayerState(1, 102, clock)
end
check('a new ped cannot inherit the previous ped confirmation', #bans, 0)
for _ = 1, 3 do
    clock = clock + 1000
    judgeReplicatedPlayerState(1, 102, clock)
end
check('a sustained melee boost on the new ped still reaches V183', bans[1] and bans[1].reason:find('(V183)', 1, true) ~= nil, true)
stateWorld({ invincible = true })
enabledSet.AntiReplicatedPlayerFlags = true
devLogs, DEV = {}, true
tickFor(7000)
check('unexplained replicated invincibility reaches V181', bans[1] and bans[1].reason:find('(V181)', 1, true) ~= nil, true)
check('V181 logs its verdict-time evidence', devLogs[1] and devLogs[1]:find('V181: invincible=true sceneHeld=false holder=', 1, true) ~= nil, true)
DEV = false
stateWorld({ superJump = true })
enabledSet.AntiReplicatedPlayerFlags = true
devLogs, DEV = {}, true
tickFor(4000)
player(1, 102, { superJump = true })
for _ = 1, 4 do
    clock = clock + 1000
    judgeReplicatedPlayerState(1, 102, clock)
end
check('V182 on a new ped starts a new confirmation', #bans, 0)
for _ = 1, 3 do
    clock = clock + 1000
    judgeReplicatedPlayerState(1, 102, clock)
end
check('V182 bans once the new ped holds it for the span', bans[1] and bans[1].reason:find('(V182)', 1, true) ~= nil, true)
check('V182 logs its verdict-time evidence', devLogs[1] and devLogs[1]:find('V182: superJump=true holder=', 1, true) ~= nil, true)
stateWorld({ weaponModifier = 2.0, meleeModifier = 9.0 })
enabledSet.AntiReplicatedPlayerFlags = true
devLogs = {}
tickFor(7000)
check('a melee boost alone reaches V183', bans[1] and bans[1].reason:find('(V183)', 1, true) ~= nil, true)
check('V183 logs both modifiers', devLogs[1] and devLogs[1]:find('V183: weaponModifier=2.0 meleeModifier=9.0 holder=', 1, true) ~= nil, true)
stateWorld({ weaponModifier = math.huge })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(12000)
check('an infinite modifier read is never a verdict', #bans, 0)
DEV = false
-- Login / character-creator stage: frozen and invisible and invincible is not judged ...
stateWorld({ invincible = true, frozen = true, visible = false })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(30000)
check('frozen and invisible invincible ped (login stage) is not judged', #bans, 0)
-- ... but only without a weapon in hand: a menu makes the same state with noclip + invisible + godmode.
for _, held in ipairs({ GetHashKey('WEAPON_PISTOL'), GetHashKey('WEAPON_HEAVYSNIPER') | 0x80000000, 1 }) do
    stateWorld({ invincible = true, frozen = true, visible = false, weapon = held })
    enabledSet.AntiReplicatedPlayerFlags = true
    tickFor(serverLaneState.flagSpanMs + 2000)
    check('frozen and invisible invincible ped holding a weapon bans (' .. tostring(held) .. ')', #bans, 1)
end
-- The signed engine value of WEAPON_UNARMED and 0 (nothing held) are the stage, not a gun.
for _, held in ipairs({ -1569615261, 0 }) do
    stateWorld({ invincible = true, frozen = true, visible = false, weapon = held })
    enabledSet.AntiReplicatedPlayerFlags = true
    tickFor(30000)
    check('frozen and invisible invincible ped with an empty hand is the stage (' .. tostring(held) .. ')', #bans, 0)
end
-- An unreadable weapon keeps the exemption: the change can only add verdicts the server saw.
stateWorld({ invincible = true, frozen = true, visible = false })
enabledSet.AntiReplicatedPlayerFlags = true
local realGetSelectedPedWeapon = GetSelectedPedWeapon
GetSelectedPedWeapon = function() error('no weapon read') end
tickFor(30000)
GetSelectedPedWeapon = realGetSelectedPedWeapon
check('an unreadable weapon keeps the stage exemption', #bans, 0)
-- Character select keeps the ped in view: frozen and empty-handed is enough for the invincible check.
stateWorld({ invincible = true, frozen = true })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(30000)
check('frozen but visible empty-handed invincible ped (character select) is not judged', #bans, 0)
for _, held in ipairs({ GetHashKey('WEAPON_PISTOL'), GetHashKey('WEAPON_HEAVYSNIPER') | 0x80000000 }) do
    stateWorld({ invincible = true, frozen = true, weapon = held })
    enabledSet.AntiReplicatedPlayerFlags = true
    tickFor(serverLaneState.flagSpanMs + 2000)
    check('frozen visible invincible ped holding a weapon bans (' .. tostring(held) .. ')', #bans, 1)
end
stateWorld({ invincible = true, visible = false })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(serverLaneState.flagSpanMs + 2000)
check('invisible but unfrozen invincible ped still bans', #bans, 1)
-- Leaving the login stage starts a fresh span instead of banning on the time already spent.
stateWorld({ invincible = true, frozen = true, visible = false })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(30000)
entities[101].frozen = false
entities[101].visible = true
tickFor(serverLaneState.flagSpanMs - 1000)
check('leaving the login stage invincible restarts the span', #bans, 0)
tickFor(3000)
check('and bans once it holds for the span', #bans, 1)
stateWorld({ weaponModifier = 10.0 })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(12000)
check('damage modifier above ceiling bans', #bans, 1)
stateWorld({ weaponModifier = 3.0, meleeModifier = 0.3 })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(12000)
check('a moderate buff never bans', #bans, 0)
stateWorld({ superJump = true })
enabledSet.AntiReplicatedPlayerFlags = true
tickFor(serverLaneState.flagSpanMs - 1000)
check('super jump shorter than the span never bans', #bans, 0)
tickFor(2000)
check('super jump for the span bans', #bans, 1)
stateWorld({ freeCam = true, focus = vec(200, 0, 0) })
enabledSet.AntiReplicatedFreeCam = true
tickFor(serverLaneState.freeCamSpanMs - 1000)
check('free cam under the span never bans', #bans, 0)
tickFor(2000)
check('free cam far away for the span bans', #bans, 1)
stateWorld({ freeCam = true, focus = vec(100, 0, 0) })
enabledSet.AntiReplicatedFreeCam = true
tickFor(25000)
check('free cam near the ped never bans', #bans, 0)
stateWorld({ freeCam = true, focus = vec(200, 0, 0) })
enabledSet.AntiReplicatedFreeCam = true
bypass.AntiSpectate = true
tickFor(25000)
check('AntiSpectate bypass exempts free cam', #bans, 0)
stateWorld({ freeCam = true, focus = vec(200, 0, 0) })
enabledSet.AntiReplicatedFreeCam = true
holderLanes['replicated-freecam'] = true
tickFor(30000)
check('a mirrored script camera exempts free cam', #bans, 0)
holderLanes['replicated-freecam'] = nil
tickFor(serverLaneState.freeCamSpanMs - 1000)
check('a released camera restarts the free cam span', #bans, 0)
tickFor(3000)
check('and the far camera bans once it holds for the span', #bans, 1)
stateWorld({ freeCam = true, focus = vec(200, 0, 0) })
enabledSet.AntiReplicatedFreeCam = true
holderLanes['replicated-invincible'], holderLanes['replicated-invisible'] = true, true
tickFor(serverLaneState.freeCamSpanMs + 2000)
check('holders of other lanes never exempt free cam', #bans, 1)
-- Spawn selector: the ped is frozen, hidden and empty-handed while a scripted camera sits far away.
stateWorld({ freeCam = true, focus = vec(1316, 0, 0), frozen = true, visible = false })
enabledSet.AntiReplicatedFreeCam = true
tickFor(30000)
check('free cam of a frozen, hidden, empty-handed ped (spawn selector) is not judged', #bans, 0)
for _, held in ipairs({ GetHashKey('WEAPON_PISTOL'), GetHashKey('WEAPON_HEAVYSNIPER') | 0x80000000 }) do
    stateWorld({ freeCam = true, focus = vec(1316, 0, 0), frozen = true, visible = false, weapon = held })
    enabledSet.AntiReplicatedFreeCam = true
    tickFor(serverLaneState.freeCamSpanMs + 2000)
    check('free cam of a frozen, hidden ped holding a weapon bans (' .. tostring(held) .. ')', #bans, 1)
end
-- Either half alone is not an excuse for a far camera.
stateWorld({ freeCam = true, focus = vec(1316, 0, 0), frozen = true })
enabledSet.AntiReplicatedFreeCam = true
tickFor(serverLaneState.freeCamSpanMs + 2000)
check('free cam of a frozen but visible ped still bans', #bans, 1)
stateWorld({ freeCam = true, focus = vec(1316, 0, 0), visible = false })
enabledSet.AntiReplicatedFreeCam = true
tickFor(serverLaneState.freeCamSpanMs + 2000)
check('free cam of a hidden but unfrozen ped still bans', #bans, 1)
stateWorld({ freeCam = true, focus = vec(1316, 0, 0), frozen = true, visible = false })
enabledSet.AntiReplicatedFreeCam = true
tickFor(30000)
entities[101].frozen = false
tickFor(serverLaneState.freeCamSpanMs - 1000)
check('leaving the scene starts a fresh free cam span', #bans, 0)
tickFor(3000)
check('and bans once the far camera holds for the span', #bans, 1)

-- ---- scene snapshot written when a ban starts: DevMode only, observation only ----
stateWorld({ frozen = true, visible = false, invincible = true, weaponModifier = 50.04, bucket = 7 })
devLogs = {}
DEV = true
WailsSessionSecurityPrivate.describeBanScene(1, 'NoClip')
check('one scene line is written', #devLogs, 1)
for _, part in ipairs({ 'scene at ban: type=NoClip', 'frozen=true', 'visible=false', 'invincible=true',
    'weaponModifier=50.04', 'bucket=7', 'inVehicle=false', 'freeCamDistance=-', 'health=200', 'sinceAdmission=60000ms' }) do
    check('scene line carries ' .. part, devLogs[1]:find(part, 1, true) ~= nil, true)
end
stateWorld({ freeCam = true, focus = vec(1316, 0, 0) })
devLogs = {}
WailsSessionSecurityPrivate.describeBanScene(1, 'AntiReplicatedFreeCam')
check('a free camera reports its distance', devLogs[1]:find('freeCamDistance=1316m', 1, true) ~= nil, true)
stateWorld({ weapon = GetHashKey('WEAPON_PISTOL') })
devLogs = {}
WailsSessionSecurityPrivate.describeBanScene(1, 'AntiWeaponSpawner')
check('a held weapon is reported as a number', devLogs[1]:find('weapon=' .. string.format('%.0f', GetHashKey('WEAPON_PISTOL')), 1, true) ~= nil, true)
stateWorld({})
devLogs = {}
local realFrozen = IsEntityPositionFrozen
IsEntityPositionFrozen = function() error('no flag') end
WailsSessionSecurityPrivate.describeBanScene(1, 'NoClip')
IsEntityPositionFrozen = realFrozen
check('an unreadable native becomes a question mark, not an error', devLogs[1]:find('frozen=?', 1, true) ~= nil, true)
devLogs = {}
WailsSessionSecurityPrivate.describeBanScene(99, 'NoClip')
check('an unknown player writes nothing', #devLogs, 0)
DEV = false
stateWorld({ frozen = true })
devLogs = {}
WailsSessionSecurityPrivate.describeBanScene(1, 'NoClip')
check('without DevMode nothing is written', #devLogs, 0)

-- Camera anti-spoof: the client claims degrees, the server replicates radians, and the server's
-- pitch sits 90 degrees above the client's (measured live: client -13.6 = server 76.0).
local function cameraTicks(claimHeading, serverHeading, ms, scriptCam, claimPitch, serverPitch)
    claimPitch = claimPitch or 0.0
    serverPitch = serverPitch or claimPitch
    for _ = 1, ms // 1000 do
        clock = clock + 1000
        clientLiveState[1] = { receivedAt = clock, camRot = { x = claimPitch, z = claimHeading, scriptCam = scriptCam == true } }
        entities[101].camera = vec(math.rad(serverPitch + 90.0), 0, math.rad(serverHeading))
        judgeReplicatedPlayerState(1, 101, clock)
    end
end
-- The live sample that banned an honest, idle player before the offset was applied.
stateWorld({})
enabledSet.AntiTelemetrySpoof = true
for _ = 1, 14 do
    clock = clock + 1000
    clientLiveState[1] = { receivedAt = clock, camRot = { x = -13.6, z = -172.0 } }
    entities[101].camera = vec(math.rad(76.0), 0, math.rad(187.4))
    judgeReplicatedPlayerState(1, 101, clock)
end
check('live idle sample (client -13.6/-172, server raw 76/187.4) is not a contradiction', #bans, 0)
stateWorld({})
enabledSet.AntiTelemetrySpoof = true
cameraTicks(0, 0, 14000, false, -10.0, 40.0)
check('a real pitch contradiction still bans', #bans, 1)
stateWorld({})
enabledSet.AntiTelemetrySpoof = true
cameraTicks(90, 0, 14000)
check('persistent camera contradiction bans', #bans, 1)
check('camera ban type', bans[1] and bans[1].detection, 'AntiTelemetrySpoof')
stateWorld({})
enabledSet.AntiTelemetrySpoof = true
cameraTicks(-179, 179, 14000)
check('heading wrap-around is not a contradiction', #bans, 0)
stateWorld({})
enabledSet.AntiTelemetrySpoof = true
cameraTicks(90, 0, 14000, true)
check('script camera never judged', #bans, 0)
stateWorld({})
enabledSet.AntiTelemetrySpoof = true
for step = 1, 14 do
    clock = clock + 1000
    clientLiveState[1] = { receivedAt = clock, camRot = { x = 0.0, z = step * 20 } }
    entities[101].camera = vec(0, 0, math.rad(step * 20 + 90))
    judgeReplicatedPlayerState(1, 101, clock)
end
check('a moving camera is never judged', #bans, 0)
stateWorld({})
cameraTicks(90, 0, 14000)
check('switch off only measures', #bans, 0)

-- ---- AntiSkipStateSpoof: a hand-weapon hit on a ped between two claims of the same skip state ----
local CUTSCENE, SWITCH, CLEAR = { cutscene = true, playerSwitch = false }, { cutscene = false, playerSwitch = true }, { cutscene = false, playerSwitch = false }
local function skipWorld()
    stateWorld({ netId = 1001 })
    player(2, 102, { netId = 1002, pos = vec(10, 0, 0), type = 1 })
    ped(300, { type = 2, netId = 3000, pos = vec(5, 0, 0) })
    enabledSet.AntiSkipStateSpoof = true
end
-- One claim pair: claim, 1s, hit, hitToNextMs, claim, judge.
local function skipPair(first, second, weapon, target, hitToNextMs)
    receiveClaim(1, first)
    clock = clock + 1000
    damageLane(1, { weaponType = weapon or PISTOL, weaponDamage = 20, hitGlobalId = target or 1002 })
    clock = clock + (hitToNextMs or 1000)
    receiveClaim(1, second)
    judgeReplicatedPlayerState(1, 101, clock)
end
skipWorld()
skipPair(CUTSCENE, CUTSCENE)
skipPair(CUTSCENE, CUTSCENE)
check('two cutscene pairs do not ban yet', #bans, 0)
skipPair(CUTSCENE, CUTSCENE)
check('three hits inside cutscene claims ban', #bans, 1)
check('skip-state ban type', bans[1] and bans[1].detection, 'AntiSkipStateSpoof')
skipWorld()
for _ = 1, 3 do skipPair(SWITCH, SWITCH) end
check('player switch claims ban too', #bans, 1)
skipWorld()
for _ = 1, 3 do skipPair(CLEAR, CLEAR) end
check('hits without a skip claim never judged', #bans, 0)
skipWorld()
for _ = 1, 3 do skipPair(CUTSCENE, CLEAR) end
check('a cutscene that ended before the next claim never judged', #bans, 0)
skipWorld()
for _ = 1, 3 do skipPair(CUTSCENE, SWITCH) end
check('different skip states on both sides never judged', #bans, 0)
skipWorld()
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE, PISTOL, 1002, 300) end
check('a hit within the margin of the next claim never judged', #bans, 0)
skipWorld()
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE, SNIPER) end
check('unlisted weapon never counts', #bans, 0)
skipWorld()
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE, PISTOL, 3000) end
check('a vehicle hit never counts', #bans, 0)
skipWorld()
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE, PISTOL, 1002, 5000) end
check('claims too far apart never judged', #bans, 0)
skipWorld()
bypass.AntiSkipStateSpoof = true
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE) end
check('bypass exempts skip-state lane', #bans, 0)
skipWorld()
enabledSet.AntiSkipStateSpoof = false
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE) end
check('skip-state switch off never judges', #bans, 0)
skipWorld()
WailsSessionSecurityPrivate.admittedAt[1] = clock
for _ = 1, 3 do skipPair(CUTSCENE, CUTSCENE) end
check('skip-state admission grace suppresses', #bans, 0)
skipWorld()
for _ = 1, 3 do
    receiveClaim(1, CUTSCENE)
    clock = clock + 1000
    damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 })
    clock = clock + 1000
    receiveClaim(1, CUTSCENE)
    entities[101].health = 100
    judgeReplicatedPlayerState(1, 101, clock)
    entities[101].health = 200
end
check('a dead player is never judged by the skip-state lane', #bans, 0)
local SPECTATOR = { spectator = true }
skipWorld()
for _ = 1, 3 do skipPair(SPECTATOR, SPECTATOR) end
check('spectator mode claims ban too', #bans, 1)

-- ---- AntiVehicleStateSpoof / AntiDeathStateSpoof: claims the server contradicts directly ----
local function claimTicks(skip, ms)
    for _ = 1, ms // 1000 do
        clock = clock + 1000
        clientLiveState[1] = { receivedAt = clock, skip = skip }
        judgeReplicatedPlayerState(1, 101, clock)
    end
end
-- Owner decision 2026-09-27: a held-state lane never takes longer than 5s to judge.
for _, span in ipairs({ serverLaneState.flagSpanMs, serverLaneState.freeCamSpanMs, serverLaneState.cameraSpanMs,
    serverLaneState.skipClaimSpanMs }) do
    check('held-state span at most 5s', span <= 5000, true)
end
-- A claim must be fresher than one missed 1s sample plus scheduling slack, or a stale claim carries
-- half the span on its own.
check('claim freshness below half the span', serverLaneState.skipClaimFreshMs <= serverLaneState.skipClaimSpanMs / 2, true)
stateWorld({})
enabledSet.AntiVehicleStateSpoof = true
claimTicks({ inVehicle = true }, 2000)
tickFor(10000)
check('a claim that stopped after two samples never bans', #bans, 0)
stateWorld({})
enabledSet.AntiVehicleStateSpoof = true
claimTicks({ inVehicle = true }, serverLaneState.skipClaimSpanMs - 1000)
check('vehicle claim under the span never bans', #bans, 0)
claimTicks({ inVehicle = true }, 2000)
check('vehicle claim on foot for the span bans', #bans, 1)
check('vehicle claim ban type', bans[1] and bans[1].detection, 'AntiVehicleStateSpoof')
stateWorld({ vehicle = 500 })
enabledSet.AntiVehicleStateSpoof = true
claimTicks({ inVehicle = true }, 14000)
check('vehicle claim matching the server never bans', #bans, 0)
stateWorld({})
enabledSet.AntiVehicleStateSpoof = true
claimTicks({ inVehicle = false }, 14000)
check('no vehicle claim never bans', #bans, 0)
stateWorld({})
enabledSet.AntiVehicleStateSpoof = true
for _ = 1, 14 do
    clock = clock + 1000
    clientLiveState[1] = { receivedAt = clock - 5000, skip = { inVehicle = true } }
    judgeReplicatedPlayerState(1, 101, clock)
end
check('a stale vehicle claim never bans', #bans, 0)
stateWorld({})
enabledSet.AntiVehicleStateSpoof = true
claimTicks({ inVehicle = true }, serverLaneState.skipClaimSpanMs - 1000)
claimTicks({ inVehicle = false }, 1000)
claimTicks({ inVehicle = true }, serverLaneState.skipClaimSpanMs - 1000)
check('an interrupted vehicle claim restarts the span', #bans, 0)
stateWorld({})
claimTicks({ inVehicle = true }, 14000)
check('vehicle claim switch off never judges', #bans, 0)

stateWorld({})
enabledSet.AntiDeathStateSpoof = true
claimTicks({ dead = true }, 12000)
check('dead claim while replicated alive bans', #bans, 1)
check('dead claim ban type', bans[1] and bans[1].detection, 'AntiDeathStateSpoof')
stateWorld({ health = 100 })
enabledSet.AntiDeathStateSpoof = true
claimTicks({ dead = true }, 14000)
check('dead claim matching the server never bans', #bans, 0)
stateWorld({ health = 101 })
enabledSet.AntiDeathStateSpoof = true
claimTicks({ dead = true }, 14000)
check('dead claim at the health boundary never bans', #bans, 0)
stateWorld({})
enabledSet.AntiDeathStateSpoof = true
bypass.AntiDeathStateSpoof = true
claimTicks({ dead = true }, 14000)
check('bypass exempts the dead claim lane', #bans, 0)
stateWorld({})
enabledSet.AntiDeathStateSpoof = true
WailsSessionSecurityPrivate.admittedAt[1] = clock
claimTicks({ dead = true }, 14000)
check('dead claim admission grace suppresses', #bans, 0)
stateWorld({})
enabledSet.AntiDeathStateSpoof = true
for _ = 1, 14 do
    clock = clock + 1000
    clientLiveState[1] = { receivedAt = clock - 5000, skip = { dead = true } }
    judgeReplicatedPlayerState(1, 101, clock)
end
check('a stale dead claim never bans', #bans, 0)

-- ---- AntiSwimStateSpoof / AntiModelStateSpoof / AntiAttachStateSpoof ----
stateWorld({})
enabledSet.AntiSwimStateSpoof = true
claimTicks({ swimming = true }, serverLaneState.skipClaimSpanMs - 1000)
check('swim claim under the span never bans', #bans, 0)
claimTicks({ swimming = true }, 2000)
check('swim claim on land for the span bans', #bans, 1)
check('swim claim ban type', bans[1] and bans[1].detection, 'AntiSwimStateSpoof')
stateWorld({ swimming = true })
enabledSet.AntiSwimStateSpoof = true
claimTicks({ swimming = true }, 14000)
check('swim claim matching the server never bans', #bans, 0)
stateWorld({ vehicle = 500 })
enabledSet.AntiSwimStateSpoof = true
claimTicks({ swimming = true }, 14000)
check('swim claim while the server sees a vehicle never bans', #bans, 0)

local FREEMODE, ANIMAL = 1885233650, 3462393972
local function modelTicks(claims, ms)
    for step = 1, ms // 1000 do
        clock = clock + 1000
        receiveClaim(1, { model = type(claims) == 'table' and claims[(step - 1) % #claims + 1] or claims })
        judgeReplicatedPlayerState(1, 101, clock)
    end
end
stateWorld({ model = ANIMAL })
enabledSet.AntiModelStateSpoof = true
modelTicks(FREEMODE, 13000)
check('stable model claim contradicting the server bans', #bans, 1)
check('model claim ban type', bans[1] and bans[1].detection, 'AntiModelStateSpoof')
stateWorld({ model = FREEMODE })
enabledSet.AntiModelStateSpoof = true
modelTicks(FREEMODE, 14000)
check('matching model never bans', #bans, 0)
stateWorld({ model = ANIMAL })
enabledSet.AntiModelStateSpoof = true
modelTicks({ FREEMODE, 1885233651, 1885233652 }, 20000)
check('a model changing every claim is never judged', #bans, 0)
stateWorld({ model = ANIMAL - 4294967296 })
enabledSet.AntiModelStateSpoof = true
modelTicks(ANIMAL, 14000)
check('a signed server hash equals its unsigned claim', #bans, 0)

stateWorld({})
enabledSet.AntiAttachStateSpoof = true
claimTicks({ attached = true }, 12000)
check('attach claim while replicated free bans', #bans, 1)
check('attach claim ban type', bans[1] and bans[1].detection, 'AntiAttachStateSpoof')
stateWorld({ attachedTo = 777 })
enabledSet.AntiAttachStateSpoof = true
claimTicks({ attached = true }, 14000)
check('attach claim matching the server never bans', #bans, 0)
stateWorld({ vehicle = 500 })
enabledSet.AntiAttachStateSpoof = true
claimTicks({ attached = true }, 14000)
check('attach claim in a vehicle never bans', #bans, 0)

for _, case in ipairs({
    { 'AntiSwimStateSpoof', { swimming = true }, {} },
    { 'AntiAttachStateSpoof', { attached = true }, {} },
    { 'AntiModelStateSpoof', { model = FREEMODE }, { model = ANIMAL } },
}) do
    stateWorld(case[3])
    enabledSet[case[1]] = true
    for _ = 1, 14 do
        clock = clock + 1000
        clientLiveState[1] = { receivedAt = clock - 5000, skip = case[2], previousSkip = case[2] }
        judgeReplicatedPlayerState(1, 101, clock)
    end
    check('a stale claim never bans ' .. case[1], #bans, 0)
end

-- Only a literal true survives sanitizing; anything else a client sends is no claim.
local cleaned = sanitizeClientLiveState({ skip = { dead = 1, inVehicle = 'yes', spectator = {}, cutscene = true } })
check('sanitize keeps a literal true', cleaned.skip.cutscene, true)
check('sanitize drops a numeric dead claim', cleaned.skip.dead, false)
check('sanitize drops a string vehicle claim', cleaned.skip.inVehicle, false)
check('sanitize drops a table spectator claim', cleaned.skip.spectator, false)
check('sanitize ignores a non-table skip', sanitizeClientLiveState({ skip = true }).skip, nil)
check('sanitize keeps an unsigned model', sanitizeClientLiveState({ skip = { model = 3462393972 } }).skip.model, 3462393972)
check('sanitize drops a fractional model', sanitizeClientLiveState({ skip = { model = 1.5 } }).skip.model, nil)
check('sanitize drops a negative model', sanitizeClientLiveState({ skip = { model = -1 } }).skip.model, nil)
check('sanitize drops a model beyond 32 bits', sanitizeClientLiveState({ skip = { model = 4294967296 } }).skip.model, nil)
check('sanitize drops a numeric attached claim', sanitizeClientLiveState({ skip = { attached = 1 } }).skip.attached, false)
skipWorld()
receiveClaim(1, CUTSCENE)
clock = clock + 1000
damageLane(1, { weaponType = PISTOL, weaponDamage = 20, hitGlobalId = 1002 })
clock = clock + 1000
receiveClaim(1, CUTSCENE)
for _ = 1, 3 do judgeReplicatedPlayerState(1, 101, clock) end
check('one claim pair is judged once', foreignEntityEventStrikes[1] and foreignEntityEventStrikes[1]['skip-state-spoof'].count, 1)

-- ---- AntiBurnPlayer: FIRE_EVENT arrives as { fires } (MSGPACK_DEFINE(fires)) ----
reset()
enabledSet.AntiBurnPlayer = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for _ = 1, 3 do handlers.fireEvent('1', { { { isEntity = true, entityGlobalId = 1002 } } }) end
check('fire on a foreign player ped bans after three', #bans, 1)
reset()
enabledSet.AntiBurnPlayer = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for _ = 1, 3 do handlers.fireEvent('1', { fires = { { isEntity = true, entityGlobalId = 1002 } } }) end
check('data.fires shape is read too', #bans, 1)
reset()
enabledSet.AntiBurnPlayer = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for _ = 1, 3 do handlers.fireEvent('1', { { { isEntity = true, entityGlobalId = 1001 } } }) end
for _ = 1, 3 do handlers.fireEvent('1', { { { isEntity = false, entityGlobalId = 1002 } } }) end
check('own ped or a ground fire is never judged', cancelled + #bans, 0)

-- ---- AntiPedTaskHijack ----
reset()
enabledSet.AntiPedTaskHijack = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for _ = 1, 3 do handlers.givePedScriptedTaskEvent('1', { entityNetId = 1002, taskId = 4 }) end
check('tasks on a foreign player ped ban after three', #bans, 1)
reset()
enabledSet.AntiPedTaskHijack = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for npc = 1, 7 do ped(300 + npc, { type = 1, netId = 3000 + npc, owner = 2 }) end
for npc = 1, 7 do handlers.givePedScriptedTaskEvent('1', { entityNetId = 3000 + npc, taskId = 343 }) end
check('aggression tasks on foreign NPCs are cancelled', cancelled, 7)
check('seven distinct NPCs never ban', #bans, 0)
ped(308, { type = 1, netId = 3008, owner = 2 })
handlers.givePedScriptedTaskEvent('1', { entityNetId = 3008, taskId = 343 })
check('eight distinct NPCs ban', #bans, 1)
reset()
enabledSet.AntiPedTaskHijack = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
ped(301, { type = 1, netId = 3001, owner = 2 })
for _ = 1, 20 do handlers.givePedScriptedTaskEvent('1', { entityNetId = 3001, taskId = 343 }) end
check('re-tasking one NPC never bans', #bans, 0)
handlers.givePedScriptedTaskEvent('1', { entityNetId = 3001, taskId = 35 })
check('non-aggression tasks are not cancelled', cancelled, 20)

-- ---- AntiForeignNetEvents ----
reset()
enabledSet.AntiForeignNetEvents = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for _ = 1, 3 do handlers.vehicleComponentControlEvent('1', { pedGlobalId = 1002, pedInSeat = 0 }) end
check('vehicle components as a foreign player ban after three', #bans, 1)
reset()
enabledSet.AntiForeignNetEvents = true
player(1, 101, { netId = 1001 })
player(2, 102, { netId = 1002 })
for _ = 1, 3 do handlers.vehicleComponentControlEvent('1', { pedGlobalId = 1001, pedInSeat = 1002 }) end
check('jacking a foreign player is never judged', cancelled + #bans, 0)
handleForeignSyncedSceneControl('1', { sceneId = 5 })
check('own synced scene is never cancelled', cancelled, 0)
handleForeignSyncedSceneControl('1', { sceneId = 64 + 5 })
check('foreign synced scene is cancelled', cancelled, 1)
check('synced scene lane never bans', #bans, 0)

-- ---- AntiKill: gun hit on a player with a weapon the shooter is not holding ----
local UNARMED = GetHashKey('WEAPON_UNARMED')
local function killWorld()
    reset()
    weaponHistory, grants = {}, {}
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0), weapon = PISTOL })
    player(2, 102, { netId = 1002, pos = vec(20, 0, 0) })
end
killWorld()
killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true)
check('magic bullet cancels on the first hit', cancelled, 1)
check('magic bullet no ban on the first hit', #bans, 0)
killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true)
killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true)
check('magic bullet bans after three', #bans, 1)
check('magic bullet ban type', bans[1] and bans[1].detection, 'AntiKill')
killWorld()
entities[101].weapon = UNARMED
for _ = 1, 3 do killLane(1, { weaponType = PISTOL, damageType = 3, hitGlobalId = 1002 }, true) end
check('unarmed shooter with a gun payload bans', #bans, 1)
killWorld()
for _ = 1, 5 do killLane(1, { weaponType = PISTOL, damageType = 3, hitGlobalId = 1002 }, true) end
check('held weapon never judged', cancelled + #bans, 0)
weaponHistory[1] = { previous = SNIPER, changedAt = clock - 300, connectionEpoch = WailsSessionSecurityPrivate.connectionEpochs[1] }
for _ = 1, 5 do killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true) end
check('a switch inside 750ms is excused', cancelled + #bans, 0)
weaponHistory[1].changedAt = clock - 2000
killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true)
check('an old switch is no excuse', cancelled, 1)
killWorld()
entities[101].vehicle = 999
for _ = 1, 5 do killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true) end
check('shooter in a vehicle never judged', cancelled + #bans, 0)
killWorld()
ped(300, { type = 1, netId = 3000, owner = 2, pos = vec(10, 0, 0) })
for _ = 1, 5 do killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 3000 }, true) end
check('NPC target never judged', cancelled + #bans, 0)
for _ = 1, 5 do killLane(1, { weaponType = SNIPER, damageType = 5, hitGlobalId = 1002 }, true) end
check('explosive damage never judged', cancelled + #bans, 0)
grants.weapon = true
for _ = 1, 5 do killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, true) end
check('weapon grant exempts', cancelled + #bans, 0)
grants.weapon = nil
for _ = 1, 5 do killLane(1, { weaponType = SNIPER, damageType = 3, hitGlobalId = 1002 }, false) end
check('AntiKill off never judges', cancelled + #bans, 0)

-- ---- SpawnPed on the released (Type-5) lane ----
-- A player who has been in the same bucket for a long time and was admitted long ago: nothing the
-- arrival window could excuse. A fresh world leaves the arrival record empty, which reads as "just seen".
local arrival = serverLaneState.releasedPedArrival
local function settle(src, ageMs)
    arrival.bucket[src] = playerField(src, 'bucket', 0)
    arrival.epoch[src] = WailsSessionSecurityPrivate.connectionEpochs[src]
    arrival.changedAt[src] = clock - (ageMs or 400000)
end
local function pedWorld(fields, fresh)
    reset()
    grants, intents = {}, {}
    player(1, 101, { netId = 1001 })
    fields.type, fields.owner, fields.model = 1, fields.owner or 1, 1234
    ped(400, fields)
    if not fresh then settle(1) end
end
pedWorld({ released = true })
check('released unattributed ped is handled', handleUnattributedReleasedPed(400, 1), true)
check('released unattributed ped is cancelled', cancelled, 1)
check('released unattributed ped bans SpawnPed', bans[1] and bans[1].detection, 'SpawnPed')
pedWorld({ released = false })
check('ambient ped without the released marker is untouched', handleUnattributedReleasedPed(400, 1), false)
check('ambient ped never cancelled or banned', cancelled + #bans, 0)
pedWorld({ released = true })
intents[1234] = true
check('server script intent attributes the ped', handleUnattributedReleasedPed(400, 1), false)
check('server script intent is consumed', intents[1234], nil)
pedWorld({ released = true })
grants.entity = true
check('entity grant attributes the ped', handleUnattributedReleasedPed(400, 1), false)
pedWorld({ released = true, firstOwner = 2 })
check('migrated ownership is untouched', handleUnattributedReleasedPed(400, 1), false)
pedWorld({ released = true, player = true })
check('player ped is untouched', handleUnattributedReleasedPed(400, 1), false)
check('no ban on any untouched ped', cancelled + #bans, 0)

-- ---- The arrival window: a population wave is not a menu spawn ----
-- FXServer computes HasEntityBeenMarkedAsNoLongerNeeded as popType == POPTYPE_RANDOM_AMBIENT, so
-- every Type-5 ped carries the marker. The first live false ban was a multicharacter scene's
-- sitting ped, created for a player who had just been moved into a private routing bucket.
pedWorld({ released = true }, true)
devLogs = {}
check('a player first seen is inside the arrival window', handleUnattributedReleasedPed(400, 1), false)
check('the arrival window never cancels or bans', cancelled + #bans, 0)
check('the skipped ped is logged for the player', #devLogs, 1)
check('the log names the model', devLogs[1]:find('model=1234', 1, true) ~= nil, true)
check('the log carries the context', devLogs[1]:find('dist=', 1, true) ~= nil and devLogs[1]:find('bucket=', 1, true) ~= nil, true)
pedWorld({ released = true }, true)
intents[1234] = true
handleUnattributedReleasedPed(400, 1)
check('the window leaves the intent for the next real spawn', intents[1234], true)

pedWorld({ released = true }, true)
check('inside the window', handleUnattributedReleasedPed(400, 1), false)
clock = clock + 179000
check('still inside just before the window ends', handleUnattributedReleasedPed(400, 1), false)
clock = clock + 2000
check('judged once the window has passed', handleUnattributedReleasedPed(400, 1), true)
check('the ban is the SpawnPed ban', bans[1] and bans[1].detection, 'SpawnPed')

pedWorld({ released = true, pos = vec(3, 4, 0) })
devLogs = {}
check('a settled player is judged', handleUnattributedReleasedPed(400, 1), true)
local reason = bans[1] and bans[1].reason or ''
check('the ban reason is the code and the model', reason, 'Player tried to spawn ped (V256): 1234')
check('the player devlog carries the distance', devLogs[1]:find('dist=5.0m', 1, true) ~= nil, true)
check('the player devlog carries the buckets', devLogs[1]:find('bucket=0/0', 1, true) ~= nil, true)
check('the player devlog carries the population type', devLogs[1]:find('pop=5', 1, true) ~= nil, true)
check('the player devlog carries the creating script', devLogs[1]:find('script=nil', 1, true) ~= nil, true)
check('the player devlog carries the arrival timings', devLogs[1]:find('sinceBucket=400000ms', 1, true) ~= nil, true)
check('the ban is written to the player devlog too', #devLogs, 1)

pedWorld({ released = true })
entities[101].bucket = 1017
check('a bucket change opens the window', handleUnattributedReleasedPed(400, 1), false)
check('the bucket-change window never cancels or bans', cancelled + #bans, 0)
clock = clock + 181000
check('and closes again', handleUnattributedReleasedPed(400, 1), true)

pedWorld({ released = true })
entities[101].bucket = 1017
handleUnattributedReleasedPed(400, 1)
clock = clock + 170000
entities[101].bucket = 0
check('leaving the bucket restarts the window', handleUnattributedReleasedPed(400, 1), false)
clock = clock + 170000
check('the restarted window outlasts the first one', handleUnattributedReleasedPed(400, 1), false)
clock = clock + 20000
check('and ends on its own', handleUnattributedReleasedPed(400, 1), true)

pedWorld({ released = true })
WailsSessionSecurityPrivate.admittedAt[1] = clock - 1000
check('a fresh admission opens the window', handleUnattributedReleasedPed(400, 1), false)
WailsSessionSecurityPrivate.admittedAt[1] = clock - 181000
check('an old admission does not', handleUnattributedReleasedPed(400, 1), true)

pedWorld({ released = true })
local realElapsed = WailsSessionSecurityPrivate.timerElapsed
WailsSessionSecurityPrivate.timerElapsed = function() error('boom') end
check('a fault in the window bookkeeping is a missed judgement', handleUnattributedReleasedPed(400, 1), false)
WailsSessionSecurityPrivate.timerElapsed = realElapsed
check('and neither cancels nor bans', cancelled + #bans, 0)

pedWorld({ released = true })
local realDescribe = serverLaneState.describeReleasedPed
serverLaneState.describeReleasedPed = function() error('boom') end
check('a fault in the debug context never saves a ped', handleUnattributedReleasedPed(400, 1), true)
serverLaneState.describeReleasedPed = realDescribe
check('the ban is still issued', bans[1] and bans[1].detection, 'SpawnPed')
check('the devlog says the context is missing', devLogs[#devLogs]:find('context unavailable', 1, true) ~= nil, true)

pedWorld({ released = true })
entities[101].pos = vec(3000, 0, 0)
entities[101].health = 200
entities[400].pos = vec(3000, 2, 0)
check('a teleport is client-driven and never opens the window', handleUnattributedReleasedPed(400, 1), true)

pedWorld({ released = true })
WailsSessionSecurityPrivate.connectionEpochs[1] = 99
check('a new connection on a reused id opens the window', handleUnattributedReleasedPed(400, 1), false)
WailsSessionSecurityPrivate.connectionEpochs[1] = 1

pedWorld({ released = true }, true)
devLogs = {}
for _ = 1, 5 do handleUnattributedReleasedPed(400, 1) end
check('skips are logged once per throttle window', #devLogs, 1)
clock = clock + 6000
handleUnattributedReleasedPed(400, 1)
check('and again after it', #devLogs, 2)

pedWorld({ released = true })
entities[101].bucket = 1017
serverLaneState.pollPedArrivals(clock)
check('the poll notices a bucket move', arrival.changedAt[1], clock)
check('the poll records the new bucket', arrival.bucket[1], 1017)
players[1] = nil
serverLaneState.pollPedArrivals(clock)
check('the poll forgets a dropped player', arrival.changedAt[1], nil)
check('and its bucket, epoch and log throttle', arrival.bucket[1] == nil and arrival.epoch[1] == nil and arrival.loggedAt[1] == nil, true)

-- ---- The released-ped lane only judges a ped near the spawner ----
-- Live false ban 2026-10-03: a generic pedestrian (a_m_m_genfat_02) 29m away, pop=5, no script, the
-- first ambient ped created for the player after the 180s arrival window had ended.
pedWorld({ released = true, pos = vec(29, 0, 0) })
devLogs = {}
check('an ambient ped 29m away is left alone', handleUnattributedReleasedPed(400, 1), false)
check('a far ped is neither cancelled nor banned', cancelled + #bans, 0)
check('a far ped is logged for the player', #devLogs, 1)
check('the log says why', devLogs[1]:find('too far from the player', 1, true) ~= nil, true)
check('the log still carries the distance', devLogs[1]:find('dist=29.0m', 1, true) ~= nil, true)
pedWorld({ released = true, pos = vec(29, 0, 0) })
intents[1234] = true
grants.entity = true
handleUnattributedReleasedPed(400, 1)
check('a far ped leaves the intent for the next real spawn', intents[1234], true)
pedWorld({ released = true, pos = vec(9.5, 0, 0) })
check('a ped inside the radius is judged', handleUnattributedReleasedPed(400, 1), true)
check('and banned as SpawnPed', bans[1] and bans[1].detection, 'SpawnPed')
pedWorld({ released = true, pos = vec(10.5, 0, 0) })
check('a ped just outside the radius is left alone', handleUnattributedReleasedPed(400, 1), false)
check('and nothing is cancelled or banned', cancelled + #bans, 0)
pedWorld({ released = true, pos = vec(3, 4, 0) })
local realGetPlayerPed = GetPlayerPed
GetPlayerPed = function() return 0 end
check('an unreadable sender position is a missed judgement', handleUnattributedReleasedPed(400, 1), false)
GetPlayerPed = realGetPlayerPed
check('and neither cancels nor bans', cancelled + #bans, 0)
pedWorld({ released = true, pos = vec(3, 4, 0) })
check('the same ped is judged once the position is readable', handleUnattributedReleasedPed(400, 1), true)
check('the radius stays well below ambient population distance', serverLaneState.releasedPedArrival.banRadius <= 15.0, true)

-- ---- SpawnObject: only an object within the spawner's reach is banned ----
-- Live report 2026-09-29: cheater and victim both kicked for the same unattributed object model.
local objectModel = 4321
local function objectWorld(fields)
    reset()
    grants, intents, devLogs = {}, {}, {}
    serverLaneState.objectSpawn.loggedAt = {}
    player(1, 101, { netId = 1001 })
    fields.type, fields.owner, fields.model = 3, fields.owner or 1, objectModel
    ped(700, fields)
end
local function provenance()
    return grants.entity == true or WailsSessionSecurityPrivate.consumeInstalledEntityIntent(1, 3, objectModel)
end
-- The handler asks for provenance exactly once per object, before the helper judges.
local function judgeObject(whitelisted) return serverLaneState.judgeUnattributedObject(700, 1, objectModel, provenance(), whitelisted) end

objectWorld({ pos = vec(3, 4, 0) })
check('a whitelisted object at the spawner is not judged', judgeObject(true), false)
check('and is neither cancelled nor banned nor logged', cancelled + #bans + #devLogs, 0)
objectWorld({ pos = vec(3, 4, 0) })
intents[objectModel] = true
judgeObject(true)
check('a whitelisted object still spends its own intent', intents[objectModel], nil)
objectWorld({ pos = vec(3, 4, 0) })
check('a non-whitelisted object is still banned', judgeObject(false) and bans[1] and bans[1].detection, 'SpawnObject')
objectWorld({ pos = vec(3, 4, 0) })
check('only an exact true counts as whitelisted', judgeObject('yes') and bans[1] and bans[1].detection, 'SpawnObject')

objectWorld({ pos = vec(3, 4, 0) })
check('an unattributed object at the spawner is handled', judgeObject(), true)
check('and cancelled', cancelled, 1)
check('and banned as SpawnObject', bans[1] and bans[1].detection, 'SpawnObject')
check('the reason is the code and the model', bans[1].reason, 'Player tried to spawn object (V255): 4321')
check('the devlog carries the distance', devLogs[1]:find('dist=5.0m', 1, true) ~= nil, true)
check('the devlog carries the buckets', devLogs[1]:find('bucket=0/0', 1, true) ~= nil, true)
check('the devlog carries the owners', devLogs[1]:find('owner=1/1', 1, true) ~= nil, true)
check('the devlog carries the attachment', devLogs[1]:find('attachedTo=0', 1, true) ~= nil, true)
check('the devlog says nobody else is around', devLogs[1]:find('nearestOther=n/a', 1, true) ~= nil, true)
check('the ban is written to the devlog too', #devLogs, 1)

objectWorld({ pos = vec(14.5, 0, 0) })
check('an object inside the radius is banned', judgeObject() and #bans, 1)
objectWorld({ pos = vec(15.5, 0, 0) })
check('an object just outside the radius is still handled', judgeObject(), true)
check('and cancelled', cancelled, 1)
check('but never banned', #bans, 0)
check('and the skip is logged for the player', #devLogs, 1)
check('the log says why', devLogs[1]:find('too far from the player', 1, true) ~= nil, true)
check('the log carries the distance', devLogs[1]:find('dist=15.5m', 1, true) ~= nil, true)

-- The scenario of the report: the object appears beside another player, far from the sender.
objectWorld({ pos = vec(300, 0, 0) })
player(2, 102, { netId = 1002, pos = vec(302, 0, 0) })
check('an object beside someone else is cancelled', judgeObject(), true)
check('without a ban for the sender', #bans, 0)
check('the log names the player it appeared beside', devLogs[1]:find('nearestOther=2@2.0m', 1, true) ~= nil, true)

objectWorld({ pos = vec(3, 4, 0) })
player(2, 102, { netId = 1002, pos = vec(8, 4, 0) })
judgeObject()
check('the devlog names the nearest other player', devLogs[1]:find('nearestOther=2@5.0m', 1, true) ~= nil, true)

objectWorld({ pos = vec(3, 4, 0) })
intents[objectModel] = true
check('a server script intent attributes the object', judgeObject(), false)
check('an attributed object is neither cancelled nor banned', cancelled + #bans, 0)
objectWorld({ pos = vec(300, 0, 0) })
grants.entity = true
check('an attributed far object is untouched', judgeObject(), false)
check('and neither cancelled nor banned', cancelled + #bans, 0)
objectWorld({ pos = vec(300, 0, 0) })
intents[objectModel] = true
judgeObject()
check('a far attributed object spends its own intent', intents[objectModel], nil)

objectWorld({ pos = vec(3, 4, 0) })
local realGetPlayerPedForObject = GetPlayerPed
GetPlayerPed = function() return 0 end
check('an unreadable sender position is handled', judgeObject(), true)
GetPlayerPed = realGetPlayerPedForObject
check('and is cancelled without a ban', cancelled .. '/' .. #bans, '1/0')

objectWorld({ pos = vec(3, 4, 0) })
local realDescribeObject = serverLaneState.describeObjectSpawn
serverLaneState.describeObjectSpawn = function() error('boom') end
check('a fault in the debug context never saves an object', judgeObject(), true)
serverLaneState.describeObjectSpawn = realDescribeObject
check('the ban is still issued', bans[1] and bans[1].detection, 'SpawnObject')
check('the devlog says the context is missing', devLogs[#devLogs]:find('context unavailable', 1, true) ~= nil, true)

objectWorld({ pos = vec(300, 0, 0) })
for _ = 1, 5 do judgeObject() end
check('far-object skips are logged once per throttle window', #devLogs, 1)
clock = clock + 6000
judgeObject()
check('and again after it', #devLogs, 2)
check('the radius stays within a menu spawn distance', serverLaneState.objectSpawn.banRadius <= 20.0, true)

-- ---- SpawnVehicle on the released (Type-5) lane ----
local function carWorld(fields)
    reset()
    grants, intents = {}, {}
    player(1, 101, { netId = 1001 })
    fields.type, fields.owner, fields.model = 2, fields.owner or 1, 5678
    ped(600, fields)
end
carWorld({})
check('unattributed released vehicle is handled', banUnattributedReleasedVehicle(600, 1, 'released-player-owned'), true)
check('unattributed released vehicle bans SpawnVehicle', bans[1] and bans[1].detection, 'SpawnVehicle')
check('unattributed released vehicle is cancelled', cancelled, 1)
carWorld({})
intents[5678] = true
check('server script intent attributes the vehicle', banUnattributedReleasedVehicle(600, 1, 'released-player-owned'), false)
carWorld({})
grants.entity = true
check('entity grant attributes the vehicle', banUnattributedReleasedVehicle(600, 1, 'released-player-owned'), false)
carWorld({ firstOwner = 2 })
check('migrated vehicle ownership is untouched', banUnattributedReleasedVehicle(600, 1, 'released-player-owned'), false)
check('no ban on any attributed vehicle', cancelled + #bans, 0)

-- ---- Teleport: warp from foot into a vehicle (10m floor + own/vehicle speed) ----
local function warpWorld(vehicleFields)
    reset()
    grants = {}
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(300, 0, 0) })
    vehicleFields.type = 2
    vehicleFields.popType = vehicleFields.popType or 7
    ped(500, vehicleFields)
    entities[101].vehicle = 500
    serverMovementStrikes, witnesses = {}, 0
    WailsSessionSecurityPrivate.victimHistory = {}
end
local function warpState(x, sampledAt, status)
    return { status = status, connectionEpoch = 1, ped = 101, sampledAt = sampledAt, health = 100,
        position = { x = x, y = 0, z = 0 }, vehicle = status == 'IN_VEHICLE' and { speed = 0.0 } or nil }
end
local function warp(distance, active)
    warpLane(1, warpState(0, clock - 1000, 'ON_FOOT'), warpState(distance, clock, 'IN_VEHICLE'), active ~= false)
end
warpWorld({ firstOwner = 2, owner = 1 })
warp(300)
check('warp into a vehicle another player created bans', bans[1] and bans[1].detection, 'Teleport')
warpWorld({ owner = 1, firstOwner = 1, driver = 102 })
warp(300)
check('warp into a vehicle another player sits in bans', #bans, 1)
warpWorld({ owner = 1, firstOwner = 1 })
warp(300)
check('an unexplained warp into an own vehicle bans at once, but not as V195', bans[1] and bans[1].reason, 'Player tried to teleport (V196)')
warpWorld({ firstOwner = 2, owner = 1 })
warp(10)
check('entering a nearby foreign vehicle never bans', #bans, 0)
warp(9)
check('within the 10m floor never bans', #bans, 0)
warp(15)
check('a 15m warp into a foreign vehicle bans', #bans, 1)
warpWorld({ firstOwner = 2, owner = 1 })
local sprinting = warpState(0, clock - 1000, 'ON_FOOT')
sprinting.speed = 7.0
warpLane(1, sprinting, warpState(16, clock, 'IN_VEHICLE'), true)
check('sprinting into a foreign vehicle never bans', #bans, 0)
grants.movement = true
warp(300)
check('a server movement grant excuses the warp', #bans, 0)
grants.movement = nil
warp(300, false)
check('Teleport off never judges the warp', #bans, 0)

-- ---- V195: ambient traffic is nobody's vehicle, and boarding a moving car is not a warp ----
warpWorld({ firstOwner = 2, owner = 1, popType = 5 })
warp(300)
check('a warp into ambient traffic another client spawned bans as an unexplained jump, not as V195', bans[1] and bans[1].reason, 'Player tried to teleport (V196)')
warpWorld({ firstOwner = 2, owner = 1, popType = 5, driver = 102 })
warp(300)
check('ambient traffic with another player inside still belongs to that player', bans[1] and bans[1].reason, 'Player tried to teleport (V195)')
warpWorld({ firstOwner = 2, owner = 1, popType = 'x' })
warp(300)
check('an unreadable population type keeps the creator rule', #bans, 1)
warpWorld({ firstOwner = 2, owner = 1, popType = 6 })
warp(300)
check('a script vehicle another player created still bans', #bans, 1)

local function boardWorld()
    warpWorld({ firstOwner = 2, owner = 2, driver = 102 })
    entities[102].vehicle = 500
    entities[101].vehicle = nil
end
local function ride(carX, pedX, seated, driverOut)
    entities[500].pos = vec(carX, 0, 0)
    entities[102].pos = driverOut and vec(carX - 40, 0, 0) or vec(carX, 0, 0)
    entities[102].vehicle = not driverOut and 500 or nil
    entities[500].driver = driverOut and (seated and 101 or 0) or 102
    entities[101].pos = vec(seated and carX or pedX, 0, 0)
    entities[101].vehicle = seated and 500 or nil
    for src, p in pairs(players) do WailsSessionSecurityPrivate.recordVictimHistory(src, p.ped, clock) end
end
local function judgeBoarding(fromX, toX, gapMs)
    warpLane(1, warpState(fromX, clock - (gapMs or 1000), 'ON_FOOT'), warpState(toX, clock, 'IN_VEHICLE'), true)
end

boardWorld()
ride(0, 2, false) clock = clock + 500
ride(12, 11, false) clock = clock + 500
ride(24, 24, true)
judgeBoarding(2, 24)
check('boarding a car that keeps driving never bans', #bans, 0)

boardWorld()
for round = 1, 2 do
    ride(0, 2, false) clock = clock + 500
    ride(25, 2, false) clock = clock + 500
    ride(50, 2, false) clock = clock + 500
    ride(75, 2, false) clock = clock + 500
    ride(100, 100, true)
    judgeBoarding(2, 100)
    entities[101].vehicle = nil
    clock = clock + 500
end
check('a ped whose position stood still while the car carried it is never banned or struck', #bans, 0)

boardWorld()
ride(0, 2, false) clock = clock + 500
ride(12, 11, false) clock = clock + 500
ride(24, 24, true, true)
judgeBoarding(2, 24)
check('pulling the driver out of a moving car never bans', #bans, 0)

boardWorld()
ride(300, 0, false) clock = clock + 500
ride(310, 0, false) clock = clock + 500
ride(320, 320, true)
judgeBoarding(0, 320)
check('a warp into a car that was never near still bans', bans[1] and bans[1].reason, 'Player tried to teleport (V195)')

boardWorld()
ride(0, 2, false) clock = clock + 500
ride(30, -5, false) clock = clock + 500
ride(60, -10, false) clock = clock + 500
ride(90, 90, true)
judgeBoarding(-5, 90)
check('standing next to the car seconds ago and walking off does not excuse a later warp', #bans, 1)

boardWorld()
ride(0, 2, false) clock = clock + 6000
ride(300, 2, false) clock = clock + 500
ride(310, 310, true)
judgeBoarding(2, 310)
check('a touch older than the lookback excuses nothing', #bans, 1)

boardWorld()
player(3, 103, { netId = 1003, pos = vec(2, 0, 0) })
ped(501, { type = 2, popType = 7, firstOwner = 3, owner = 3, pos = vec(0, 0, 0), driver = 103 })
entities[103].vehicle = 501
ride(300, 2, false) clock = clock + 500
ride(310, 2, false) clock = clock + 500
ride(320, 320, true)
judgeBoarding(2, 320)
check('standing next to a different car excuses nothing', #bans, 1)

boardWorld()
ride(300, 0, false) clock = clock + 4000
ride(700, 700, true)
judgeBoarding(0, 700, 4000)
check('a stalled sample is never V195, the envelope judges the jump', bans[1] and bans[1].reason, 'Player tried to teleport (V196)')

boardWorld()
ride(300, 0, false) clock = clock + 1000
ride(320, 320, true)
WailsSessionSecurityPrivate.victimHistory[1] = { first = 1, last = 1 }
judgeBoarding(0, 320)
check('an unreadable history is never V195, the envelope judges the jump', bans[1] and bans[1].reason, 'Player tried to teleport (V196)')
WailsSessionSecurityPrivate.victimHistory = {}

-- ---- Teleport with or out of a vehicle (first unexplained jump bans, owner 2026-12-03) ----
local function hop(fromX, toX, fromStatus, toStatus, speed)
    local before = warpState(fromX, clock - 1000, fromStatus)
    local after = warpState(toX, clock, toStatus)
    if speed then before.vehicle, after.vehicle = { speed = speed }, { speed = speed } end
    warpLane(1, before, after, true)
end
warpWorld({ owner = 1, firstOwner = 1 })
hop(0, 800, 'IN_VEHICLE', 'IN_VEHICLE')
check('the first unexplained car teleport bans', bans[1] and bans[1].reason, 'Player tried to teleport (V196)')
warpWorld({ owner = 1, firstOwner = 1 })
for _ = 1, 4 do hop(0, 70, 'IN_VEHICLE', 'IN_VEHICLE', 60.0) end
check('a fast car is never a teleport', #bans, 0)
warpWorld({ owner = 1, firstOwner = 1 })
entities[101].vehicle = nil
hop(0, 500, 'IN_VEHICLE', 'ON_FOOT')
check('teleporting out of a car once bans', #bans, 1)
warpWorld({ owner = 1, firstOwner = 1 })
hop(0, 60, 'ON_FOOT', 'IN_VEHICLE')
check('a far warp into an own car once bans', #bans, 1)
warpWorld({ owner = 1, firstOwner = 1 })
hop(0, 40, 'ON_FOOT', 'IN_VEHICLE')
check('a warp inside the 50m floor is never judged', #bans, 0)
warpWorld({ owner = 1, firstOwner = 1, attachedTo = 777 })
for _ = 1, 4 do hop(0, 800, 'IN_VEHICLE', 'IN_VEHICLE') end
check('a carried (attached) vehicle is never judged', #bans, 0)
warpWorld({ owner = 1, firstOwner = 1 })
witnesses = 2
hop(0, 800, 'IN_VEHICLE', 'IN_VEHICLE')
hop(800, 1600, 'IN_VEHICLE', 'IN_VEHICLE')
check('client movement witnesses excuse framework car teleports', #bans, 0)
warpWorld({ firstOwner = 2, owner = 1 })
warp(300)
check('a foreign warp-in bans exactly once', #bans, 1)

-- ---- AntiRemoteKill (Macho kill-player payloads) ----
local P = WailsSessionSecurityPrivate
local SUBCAR = GetHashKey('VEHICLE_WEAPON_SUBCAR_MG')
local function killWorld()
    reset()
    timers = {}
    enabledSet.AntiRemoteKill = true
    -- Shooter camera faces +X (east): GTA heading -90, the bearing of the victim below.
    player(1, 101, { type = 1, netId = 1001, pos = vec(0, 0, 0), weapon = PISTOL, camera = vec(0, 0, math.rad(-90)) })
    player(2, 102, { type = 1, netId = 1002, pos = vec(50, 0, 0) })
    player(3, 103, { type = 1, netId = 1003, pos = vec(0, 80, 0) })
    serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], heading = -90, previousHeading = -90 }
end
local function shot(fields)
    local data = { weaponType = PISTOL, damageType = 3, weaponDamage = 26, hitGlobalId = 1002, parentGlobalId = 1001 }
    for key, value in pairs(fields or {}) do data[key] = value end
    killLane(1, data, false)
end
killWorld()
for _ = 1, 5 do shot() end
check('an aimed pistol hit is never judged', cancelled + #bans, 0)
shot({ weaponDamage = 999999 })
check('999999 damage cancels the hit', cancelled, 1)
check('999999 damage alone does not ban yet', #bans, 0)
shot({ weaponDamage = 82495 })
check('damage override bans on the second hit', #bans, 1)
check('damage override bans the shooter', bans[1] and bans[1].src, 1)
check('damage override ban type', bans[1] and bans[1].detection, 'AntiRemoteKill')
killWorld()
shot({ weaponType = SUBCAR })
check('vehicle weapon on foot cancels', cancelled, 1)
shot({ weaponType = SUBCAR })
check('vehicle weapon on foot bans on the second', #bans, 1)
killWorld()
entities[101].vehicle = 999
for _ = 1, 4 do shot({ weaponType = SUBCAR }) end
check('vehicle weapon from a vehicle is never judged', cancelled + #bans, 0)
killWorld()
trustedMovement[1] = { status = 'IN_VEHICLE' }
for _ = 1, 4 do shot({ weaponType = SUBCAR }) end
check('a shooter the last sample saw in a vehicle is not judged', cancelled + #bans, 0)
killWorld()
for _ = 1, 2 do shot({ parentGlobalId = 1003 }) end
check('framing cancels', cancelled, 2)
check('framing needs three', #bans, 0)
shot({ parentGlobalId = 1003 })
check('framing bans on the third', #bans, 1)
killWorld()
entities[101].camera = vec(0, 0, math.rad(90))
serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], heading = 90, previousHeading = 90 }
for _ = 1, 2 do shot() end
check('hit behind a steady camera cancels', cancelled, 2)
check('aim never bans', #bans, 0)
for _ = 1, 10 do shot() end
check('aim stays cancel-only however often it repeats', #bans, 0)
check('aim keeps cancelling every hit', cancelled, 12)
killWorld()
entities[101].camera = vec(0, 0, 0)
serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], heading = 0, previousHeading = 0 }
for _ = 1, 4 do shot() end
check('a hit 90 degrees off is within the margin', cancelled + #bans, 0)
killWorld()
entities[101].camera = vec(0, 0, math.rad(90))
serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], heading = 90, previousHeading = 30 }
for _ = 1, 4 do shot() end
check('a flicking camera is never judged', cancelled + #bans, 0)
killWorld()
entities[101].camera = vec(0, 0, math.rad(90))
serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], heading = 90, previousHeading = 90 }
entities[102].pos = vec(6, 0, 0)
for _ = 1, 4 do shot() end
check('close range is never judged for aim', cancelled + #bans, 0)
killWorld()
serverLaneState.killCamera[1] = nil
entities[101].camera = vec(0, 0, math.rad(90))
for _ = 1, 4 do shot() end
check('no camera history, no aim verdict', cancelled + #bans, 0)
killWorld()
grants.weapon = true
for _ = 1, 4 do shot({ weaponDamage = 999999 }) end
check('a server weapon grant exempts', cancelled + #bans, 0)
killWorld()
enabledSet.AntiRemoteKill = false
for _ = 1, 4 do shot({ weaponDamage = 999999 }) end
check('switch off never judges', cancelled + #bans, 0)
killWorld()
for _ = 1, 4 do shot({ weaponDamage = 999999, hitGlobalId = 1001 }) end
check('hitting yourself is never judged', cancelled + #bans, 0)

-- ---- AntiVehicleExplode (a bullet at a vehicle: cancel the first, ban the second) ----
local function vehicleLane(sender, data)
    sender = validPlayer(sender)
    local weaponType = tonumber(data.weaponType) or 0
    local damage = tonumber(data.weaponDamage) or 0
    local flags = tonumber(data.damageFlags) or 0
    local parentGlobalId = tonumber(data.parentGlobalId) or -1
    local damageType = tonumber(data.damageType) or 0
    local fists = weaponType == 2725352035
    local vehicleExplodeActive = activeFor(sender, 'AntiVehicleExplode')
    local senderPed = GetPlayerPed(sender)
    local hitEntity = type(data.hitGlobalId) == 'number' and NetworkGetEntityFromNetworkId(data.hitGlobalId) or 0
${hitFacts}
${vehicleHitBlock}
end
restored = {}
function SetVehicleBodyHealth(v, h) restored.body = h entities[v].body = h end
function SetVehicleEngineHealth(v, h) restored.engine = h entities[v].engine = h end
local function vehicleWorld()
    reset()
    timers = {}
    trustedMovement = {}
    restored = {}
    weaponHistory[1] = nil
    serverLaneState.vehicleHitRate = {}
    serverLaneState.vehicleDamage = {}
    serverLaneState.vehicleWatch = {}
    serverLaneState.collapsed = {}
    enabledSet.AntiVehicleExplode = true
    player(1, 101, { type = 1, netId = 1001, pos = vec(0, 0, 0), weapon = PISTOL })
    player(2, 102, { type = 1, netId = 1002, pos = vec(40, 0, 0), vehicle = 900 })
    entities[900] = { type = 2, netId = 9000, pos = vec(30, 0, 0), owner = 2, driver = 102, body = 1000.0, engine = 1000.0 }
end
local function vehicleShot(fields)
    local data = { weaponType = PISTOL, damageType = 3, weaponDamage = 26, hitGlobalId = 9000, parentGlobalId = 1001 }
    for key, value in pairs(fields or {}) do data[key] = value end
    vehicleLane(1, data)
end
vehicleWorld()
for _ = 1, 5 do vehicleShot() end
check('an ordinary pistol hit on a vehicle is never judged', cancelled + #bans, 0)
vehicleShot({ weaponDamage = 999999 })
check('999999 damage on a vehicle cancels the hit', cancelled, 1)
check('the first vehicle hit never bans', #bans, 0)
vehicleShot({ weaponDamage = 82495 })
check('the second vehicle hit bans', #bans, 1)
check('the vehicle ban hits the shooter', bans[1] and bans[1].src, 1)
check('the vehicle ban type', bans[1] and bans[1].detection, 'AntiVehicleExplode')
check('the second vehicle hit is cancelled too', cancelled, 2)

vehicleWorld()
vehicleShot({ weaponType = SUBCAR })
check('a vehicle weapon on foot cancels at a vehicle', cancelled, 1)
check('a vehicle weapon on foot does not ban the first time', #bans, 0)
vehicleShot({ weaponType = SUBCAR })
check('a vehicle weapon on foot bans on the second', #bans, 1)

vehicleWorld()
entities[101].vehicle = 999
entities[999] = { type = 2, netId = 9999, pos = vec(0, 0, 0), owner = 1, driver = 101 }
for _ = 1, 4 do vehicleShot({ weaponType = SUBCAR }) end
check('a vehicle weapon from a vehicle is never judged', cancelled + #bans, 0)

vehicleWorld()
trustedMovement[1] = { status = 'IN_VEHICLE' }
for _ = 1, 4 do vehicleShot({ weaponType = SUBCAR }) end
check('a shooter the last sample saw in a vehicle is not judged', cancelled + #bans, 0)

vehicleWorld()
entities[900].driver = 101
entities[101].vehicle = 900
for _ = 1, 4 do vehicleShot({ weaponType = SUBCAR }) end
check('a gun hit on the shooters own vehicle is never judged', cancelled + #bans, 0)
vehicleShot({ weaponDamage = 999999 })
check('a damage override is cancelled even on the own vehicle', cancelled, 1)
vehicleWorld()
entities[900].driver = 101
entities[101].vehicle = 900
for _ = 1, 4 do vehicleShot({ parentGlobalId = 1002 }) end
check('framing from inside the hit vehicle is never judged', cancelled + #bans, 0)

vehicleWorld()
for _ = 1, 2 do vehicleShot({ parentGlobalId = 1002 }) end
check('framing at a vehicle cancels', cancelled, 2)
check('framing at a vehicle bans on the second', #bans, 1)

vehicleWorld()
entities[900].pos = vec(400, 0, 0)
for _ = 1, 12 do vehicleShot() end
check('a pistol hit beyond its reach cancels', cancelled, 12)
check('beyond-reach never bans however often it repeats', #bans, 0)
vehicleWorld()
entities[900].pos = vec(400, 0, 0)
entities[101].weapon = SNIPER
for _ = 1, 4 do vehicleShot({ weaponType = SNIPER }) end
check('a sniper at 400m is never judged for reach', cancelled + #bans, 0)

vehicleWorld()
vehicleShot({ weaponDamage = 999999 })
clock = clock + 31000
vehicleShot({ weaponDamage = 999999 })
check('two override hits more than 30s apart do not ban', #bans, 0)
check('both are cancelled', cancelled, 2)

vehicleWorld()
for _ = 1, 4 do vehicleShot({ damageType = 1, weaponDamage = 999999 }) end
check('a non-bullet hit is not this lane', cancelled + #bans, 0)
vehicleWorld()
for _ = 1, 4 do vehicleShot({ weaponType = 2725352035, weaponDamage = 999999 }) end
check('an unarmed hit is not this lane', cancelled + #bans, 0)
vehicleWorld()
for _ = 1, 4 do vehicleShot({ weaponDamage = 999999, hitGlobalId = 1002 }) end
check('a hit on a player is not this lane', cancelled + #bans, 0)

vehicleWorld()
grants.weapon = true
for _ = 1, 4 do vehicleShot({ weaponDamage = 999999 }) end
check('a server weapon grant exempts a vehicle hit', cancelled + #bans, 0)
vehicleWorld()
enabledSet.AntiVehicleExplode = false
for _ = 1, 4 do vehicleShot({ weaponDamage = 999999 }) end
check('switch off never judges a vehicle hit', cancelled + #bans, 0)
vehicleWorld()
bypass.AntiVehicleExplode = true
for _ = 1, 4 do vehicleShot({ weaponDamage = 999999 }) end
check('a bypass group never gets judged for a vehicle hit', cancelled + #bans, 0)
grants.weapon = nil

vehicleWorld()
for _ = 1, 25 do vehicleShot() end
check('25 hits on a vehicle in a second are allowed', cancelled + #bans, 0)
for _ = 1, 10 do vehicleShot() end
check('every vehicle hit past 25 is cancelled', cancelled, 10)
check('one fast window on a vehicle is one strike', #bans, 0)
clock = clock + 1000
for _ = 1, 26 do vehicleShot() end
check('a second fast window on a vehicle bans', #bans, 1)
check('the rapid-fire ban type', bans[1] and bans[1].detection, 'AntiVehicleExplode')
vehicleWorld()
local SHOTGUN_HASH, MINIGUN_HASH = GetHashKey('WEAPON_PUMPSHOTGUN'), GetHashKey('WEAPON_MINIGUN')
for _ = 1, 60 do
    entities[101].weapon = SHOTGUN_HASH
    vehicleShot({ weaponType = SHOTGUN_HASH, weaponDamage = 1 })
    entities[101].weapon = MINIGUN_HASH
    vehicleShot({ weaponType = MINIGUN_HASH, weaponDamage = 1 })
end
check('shotgun pellets and the minigun are never rate judged on a vehicle', cancelled + #bans, 0)
vehicleWorld()
for _ = 1, 60 do clock = clock + 100 vehicleShot() end
check('ten hits a second spread over time are not rapid fire', cancelled + #bans, 0)

-- Layer 1: the weapon the server sees in the shooter's hand, and the damage budget.
vehicleWorld()
vehicleShot({ weaponType = SNIPER })
check('a weapon the shooter does not hold cancels at a vehicle', cancelled, 1)
check('the first mismatch does not ban', #bans, 0)
vehicleShot({ weaponType = SNIPER })
check('the second mismatch bans', #bans, 1)
vehicleWorld()
weaponHistory[1] = { previous = SNIPER, changedAt = clock - 200, connectionEpoch = P.connectionEpochs[1] }
for _ = 1, 3 do vehicleShot({ weaponType = SNIPER }) end
check('a weapon switch inside 750ms is the one excuse', cancelled + #bans, 0)
vehicleWorld()
weaponHistory[1] = { previous = SNIPER, changedAt = clock - 2000, connectionEpoch = P.connectionEpochs[1] }
vehicleShot({ weaponType = SNIPER })
check('an old switch excuses nothing', cancelled, 1)
vehicleWorld()
entities[101].vehicle = 999
entities[999] = { type = 2, netId = 9999, pos = vec(0, 0, 0), owner = 1, driver = 101, body = 1000.0, engine = 1000.0 }
for _ = 1, 4 do vehicleShot({ weaponType = SNIPER }) end
check('a shooter in a vehicle is not held to the selected weapon', cancelled + #bans, 0)

vehicleWorld()
for _ = 1, 20 do vehicleShot({ weaponDamage = 200 }) end
check('the damage budget cancels the hits past it', cancelled, 5)
check('the damage budget never bans', #bans, 0)
clock = clock + 1000
for _ = 1, 15 do vehicleShot({ weaponDamage = 200 }) end
check('the budget refills every second', cancelled, 5)

-- Layer 2: the collapse watcher.
local function collapse(body, engine, wait)
    clock = clock + (wait or 500)
    entities[900].body, entities[900].engine = body, engine
    serverLaneState.scanVehicleCollapse(clock)
end
vehicleWorld()
vehicleShot()
check('a normal hit starts a watch', next(serverLaneState.vehicleWatch) ~= nil, true)
collapse(600.0, 700.0)
check('damage short of a collapse is nothing', next(serverLaneState.vehicleWatch) ~= nil and #bans == 0, true)
collapse(0.0, -4000.0)
check('a collapse after one hit is not a ban the first time', #bans, 0)
check('the first collapse restores the body', restored.body, 1000.0)
check('the first collapse restores the engine', restored.engine, 1000.0)
check('the collapse ends the watch', next(serverLaneState.vehicleWatch), nil)
vehicleShot()
collapse(0.0, -4000.0)
check('the second collapse bans', #bans, 1)
check('the collapse ban hits the shooter', bans[1] and bans[1].src, 1)
check('the collapse ban type', bans[1] and bans[1].detection, 'AntiVehicleExplode')

vehicleWorld()
vehicleShot()
collapse(0.0, -4000.0, 2500)
check('a collapse that took longer than two seconds is not counted', #bans + (restored.body and 1 or 0), 0)
vehicleWorld()
for _ = 1, 11 do vehicleShot() end
collapse(0.0, -4000.0)
check('a collapse after many hits is a shot-down car', #bans + (restored.body and 1 or 0), 0)
vehicleWorld()
entities[900].body = 500.0
vehicleShot()
check('a vehicle that starts battered is not watched', next(serverLaneState.vehicleWatch), nil)
vehicleWorld()
vehicleShot()
vehicleLane(1, { weaponType = PISTOL, damageType = 3, weaponDamage = 26, hitGlobalId = 9000, parentGlobalId = 1001 })
entities[900] = nil
serverLaneState.scanVehicleCollapse(clock + 100)
check('a vanished vehicle drops out of the watch', next(serverLaneState.vehicleWatch), nil)
vehicleWorld()
grants.weapon = true
vehicleShot()
check('a server weapon grant is never watched', next(serverLaneState.vehicleWatch), nil)

-- The blast of a followed or just undone vehicle.
vehicleWorld()
vehicleShot()
clock = clock + 300
check('a car explosion beside a followed vehicle is cancelled', serverLaneState.judgeVehicleExplosion(7, { posX = 30.0, posY = 1.0, posZ = 0.0 }, clock), true)
check('the cancelled blast is the first strike', #bans, 0)
check('the same blast again is still cancelled', serverLaneState.judgeVehicleExplosion(7, { posX = 31.0, posY = 0.0, posZ = 0.0 }, clock + 1000), true)
check('after four seconds the record is gone', serverLaneState.judgeVehicleExplosion(7, { posX = 30.0, posY = 0.0, posZ = 0.0 }, clock + 5000), false)
vehicleWorld()
vehicleShot()
clock = clock + 300
check('a rocket is not a vehicle explosion', serverLaneState.judgeVehicleExplosion(4, { posX = 30.0, posY = 0.0, posZ = 0.0 }, clock), false)
check('a blast far from the vehicle is left alone', serverLaneState.judgeVehicleExplosion(7, { posX = 200.0, posY = 0.0, posZ = 0.0 }, clock), false)
clock = clock + 2500
check('a vehicle that burned for seconds is left alone', serverLaneState.judgeVehicleExplosion(7, { posX = 30.0, posY = 0.0, posZ = 0.0 }, clock), false)
vehicleWorld()
for _ = 1, 11 do vehicleShot() end
check('a vehicle shot at many times may explode', serverLaneState.judgeVehicleExplosion(7, { posX = 30.0, posY = 0.0, posZ = 0.0 }, clock + 300), false)

-- Layer 3: the server's verdict on the client's collapse report.
local function destroyed() entities[900].body, entities[900].engine = 0.0, 0.0 end
vehicleWorld()
check('a healthy vehicle never confirms a report', serverLaneState.judgeCollapseReport(1, 9000), 'unconfirmed')
destroyed()
check('a destroyed vehicle and a hand gun in reach confirm', serverLaneState.judgeCollapseReport(1, 9000), 'hold')
check('the second confirmed report bans', serverLaneState.judgeCollapseReport(1, 9000), 'ban')
vehicleWorld() destroyed()
entities[101].weapon = GetHashKey('WEAPON_RPG')
check('a launcher in hand confirms nothing', serverLaneState.judgeCollapseReport(1, 9000), 'unconfirmed')
vehicleWorld() destroyed()
entities[101].pos = vec(900, 0, 0)
check('a reporter out of reach confirms nothing', serverLaneState.judgeCollapseReport(1, 9000), 'unconfirmed')
vehicleWorld() destroyed()
check('an unknown netId confirms nothing', serverLaneState.judgeCollapseReport(1, 4242), 'unconfirmed')
check('netId 0 confirms nothing', serverLaneState.judgeCollapseReport(1, 0), 'unconfirmed')
vehicleWorld()
serverLaneState.collapsed[9000] = { at = clock, sender = 1, epoch = P.connectionEpochs[1] }
check('a collapse the server struck itself is not struck twice', serverLaneState.judgeCollapseReport(1, 9000), 'seen')
check('a report for another shooter\\'s collapse never bans the reporter', serverLaneState.judgeCollapseReport(2, 9000), 'other')

-- The arbiter on the two report lanes.
local acknowledged = 0
local function ack() acknowledged = acknowledged + 1 end
local REPORT = 'Player tried to explode vehicle (V136): 9000'
vehicleWorld()
check('another detection type is not arbitrated', WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(1, 'AimBot', REPORT, ack), false)
check('another reason shape is not arbitrated', WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(1, 'AntiVehicleExplode', 'something else', ack), false)
check('an unconfirmed report is acknowledged without a ban', WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(1, 'AntiVehicleExplode', REPORT, ack), true)
check('the unconfirmed report was acknowledged', acknowledged, 1)
destroyed()
check('the first confirmed report is held', WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(1, 'AntiVehicleExplode', REPORT, ack), true)
check('the second confirmed report goes on to the ban path', WailsSessionSecurityPrivate.arbitrateVehicleCollapseReport(1, 'AntiVehicleExplode', REPORT, ack), false)
check('a ban verdict is not acknowledged here', acknowledged, 2)

-- ---- AntiIllegalHits / AntiAimlessHits (gun hit the shooter's replicated state cannot explain) ----
do
    function GetPlayerRoutingBucket(src) return playerField(src, 'bucket', 0) end
    function IsPlayerFreeAiming(src) return playerField(src, 'aiming', true) end
    function GetEntityHeading(e) return entities[e] and entities[e].heading or 0.0 end
    local SHOTGUN, MINIGUN = GetHashKey('WEAPON_PUMPSHOTGUN'), GetHashKey('WEAPON_MINIGUN')
    local function hitWorld()
        reset()
        serverLaneState.hitStrikeAt, serverLaneState.hitRate = {}, {}
        serverLaneState.massKills = {}
        -- Shooter faces +X (heading 270); victims 50m east unless moved.
        player(1, 101, { netId = 1001, pos = vec(0, 0, 0), heading = 270.0 })
        for src = 2, 6 do player(src, 100 + src, { netId = 1000 + src, pos = vec(50, src, 0) }) end
    end
    local function hit(target, fields, illegal, aimless)
        fields = fields or {}
        return serverLaneState.judgeIllegalHit(1, 101, target or 2, 100 + (target or 2), fields.weapon or PISTOL,
            fields.component or 0, fields.willKill == true, illegal, aimless)
    end
    local function illegal(target, fields) return hit(target, fields, true, false) end
    local function aimless(target, fields) return hit(target, fields, false, true) end

    hitWorld()
    for _ = 1, 6 do clock = clock + 300 illegal() aimless() end
    check('an ordinary aimed hit is never judged', cancelled + #bans, 0)

    hitWorld()
    entities[102].bucket = 7
    check('a hit into another routing bucket is cancelled', illegal(), true)
    check('one bucket hit never bans', #bans, 0)
    illegal()
    check('the second bucket hit bans', bans[1] and bans[1].detection, 'AntiIllegalHits')

    hitWorld()
    entities[102].pos = vec(590, 0, 0)
    for _ = 1, 3 do illegal() end
    check('590m is inside streaming range', cancelled + #bans, 0)
    entities[102].pos = vec(700, 0, 0)
    illegal() illegal()
    check('two hits from beyond 600m ban', #bans, 1)

    hitWorld()
    entities[101].health = 100
    for _ = 1, 6 do illegal() end
    check('a dead shooter is always cancelled', cancelled, 6)
    check('a burst around the death counts as one strike', #bans, 0)
    clock = clock + 1100 illegal()
    clock = clock + 1100 illegal()
    check('three spaced dead-shooter strikes ban', #bans, 1)

    hitWorld()
    entities[101].ragdoll = true
    for _ = 1, 4 do illegal() end
    check('a ragdolled shooter burst is one strike', #bans, 0)
    clock = clock + 1100 illegal()
    clock = clock + 1100 illegal()
    check('three spaced ragdoll strikes ban', #bans, 1)

    hitWorld()
    entities[101].visible = false
    grants.appearance = true
    for _ = 1, 3 do illegal() end
    check('an appearance grant excuses an invisible shooter', cancelled + #bans, 0)
    grants.appearance = nil
    illegal() illegal()
    check('two invisible hits ban', #bans, 1)

    hitWorld()
    for _ = 1, 25 do illegal() end
    check('25 hits in a second are allowed', cancelled + #bans, 0)
    for _ = 1, 10 do illegal() end
    check('every hit past 25 is cancelled', cancelled, 10)
    check('one fast window is one strike', #bans, 0)
    clock = clock + 1000
    for _ = 1, 26 do illegal() end
    check('a second fast window bans', #bans, 1)
    hitWorld()
    for _ = 1, 60 do illegal(2, { weapon = SHOTGUN }) illegal(2, { weapon = MINIGUN }) end
    check('shotgun pellets and the minigun are never rate judged', cancelled + #bans, 0)

    hitWorld()
    for target = 2, 4 do clock = clock + 500 illegal(target, { willKill = true }) end
    check('three kills in three seconds are allowed', cancelled + #bans, 0)
    clock = clock + 500
    check('the fourth distinct kill is cancelled', illegal(5, { willKill = true }), true)
    check('the fourth distinct kill bans', bans[1] and bans[1].detection, 'AntiIllegalHits')
    hitWorld()
    for _ = 1, 6 do illegal(2, { willKill = true }) end
    check('killing the same player again is not a mass kill', #bans, 0)
    hitWorld()
    for target = 2, 6 do clock = clock + 1600 illegal(target, { willKill = true }) end
    check('kills spread over time are not a mass kill', #bans, 0)

    hitWorld()
    grants.weapon = true
    entities[102].bucket = 7
    entities[101].health = 100
    for _ = 1, 4 do clock = clock + 1100 illegal() end
    check('a server weapon grant exempts every illegal-hit check', cancelled + #bans, 0)

    hitWorld()
    entities[101].aiming = false
    aimless() aimless()
    check('a hit without aiming is cancelled', cancelled, 2)
    aimless()
    check('three hits without aiming ban', bans[1] and bans[1].detection, 'AntiAimlessHits')
    hitWorld()
    entities[101].aiming = false
    entities[102].pos = vec(8, 0, 0)
    for _ = 1, 4 do aimless() end
    check('close range is never judged for aiming', cancelled + #bans, 0)
    hitWorld()
    entities[101].aiming = false
    entities[101].vehicle = 999
    for _ = 1, 4 do aimless() end
    check('a shooter in a vehicle is never aim judged', cancelled + #bans, 0)
    hitWorld()
    entities[101].aiming = false
    for _ = 1, 4 do aimless(2, { weapon = SNIPER }) end
    check('snipers are never aim judged', cancelled + #bans, 0)

    hitWorld()
    entities[101].heading = 90.0
    for _ = 1, 3 do aimless() end
    check('three hits behind the shooter ban', #bans, 1)
    hitWorld()
    entities[101].heading = 0.0
    for _ = 1, 4 do aimless() end
    check('a hit 90 degrees to the side is within the margin', cancelled + #bans, 0)

    hitWorld()
    serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], pitch = 60.0, previousPitch = 60.0 }
    for _ = 1, 3 do aimless() end
    check('three hits under a camera pointing at the sky ban', #bans, 1)
    hitWorld()
    serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], pitch = 0.0, previousPitch = 60.0 }
    for _ = 1, 4 do aimless() end
    check('a flicking camera pitch is never judged', cancelled + #bans, 0)
    hitWorld()
    serverLaneState.killCamera[1] = { epoch = P.connectionEpochs[1], pitch = -5.0, previousPitch = -5.0 }
    for _ = 1, 4 do aimless() end
    check('a level camera is never judged', cancelled + #bans, 0)

    hitWorld()
    for _ = 1, 25 do clock = clock + 400 aimless(2, { component = 20 }) end
    check('a perfect headshot ratio is skill, never a ban (V237 retired)', cancelled + #bans, 0)
end
killWorld()
for _ = 1, 4 do shot({ weaponDamage = 999999, damageType = 5 }) end
check('non-bullet damage is never judged', cancelled + #bans, 0)

-- ---- AntiRemoteSpawn (vehicle rain / spawn on player) ----
local PRIMO = GetHashKey('primo')
local nextHandle = 3000
local function spawnWorld()
    reset()
    timers = {}
    enabledSet.AntiRemoteSpawn = true
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(500, 0, 0) })
end
local function spawned(entityType, pos, fields)
    nextHandle = nextHandle + 1
    local e = { type = entityType, pos = pos, model = PRIMO, netId = nextHandle, owner = 1 }
    for key, value in pairs(fields or {}) do e[key] = value end
    entities[nextHandle] = e
    return nextHandle
end
local function create(entityType, pos, population, fields)
    return serverLaneState.judgeRemoteSpawn(spawned(entityType, pos, fields), 1, entityType, population or 7)
end
local function settle()
    clock = clock + serverLaneState.remoteSpawnConfirmMs
    runTimers()
end
spawnWorld()
check('rain vehicle above the victim is judged', create(2, vec(503, 2, 24)), true)
check('rain vehicle is cancelled', cancelled, 1)
settle()
check('one burst is one strike, no ban', #bans, 0)
for _ = 1, 9 do create(2, vec(503, 2, 30)) end
settle()
check('the rest of the same burst adds no strike', #bans, 0)
clock = clock + 5000
create(2, vec(501, 0, 22))
settle()
check('two bursts, no ban', #bans, 0)
clock = clock + 5000
create(1, vec(499, 1, 0), 5)
settle()
check('three separate bursts ban', #bans, 1)
check('remote spawn bans the creator', bans[1] and bans[1].src, 1)
check('remote spawn ban type', bans[1] and bans[1].detection, 'AntiRemoteSpawn')
spawnWorld()
for burst = 1, 4 do
    create(2, vec(502, 0, 20))
    entities[101].pos = vec(500, 3, 0)
    settle()
    entities[101].pos = vec(0, 0, 0)
    clock = clock + 5000
end
check('creator standing there a moment later never strikes', #bans, 0)
check('but the spawns are still cancelled', cancelled, 4)
spawnWorld()
check('ambient population is never judged', create(2, vec(502, 0, 0), 4), false)
-- A train next to a player from far away is cancelled and logged, never struck: legitimate metro
-- scripts create one per carriage wherever their host client is.
for _ = 1, 6 do
    check('a remote train is cancelled', create(2, vec(502, 0, 0), 7, { vehicleType = 'train' }), true)
    clock = clock + 5000
    settle()
end
check('remote trains never strike or ban', #bans + (foreignEntityEventStrikes[1] and 1 or 0), 0)
check('a train near nobody is never judged', create(2, vec(530, 0, 0), 7, { vehicleType = 'train' }), false)
check('near the creator is never judged', create(2, vec(100, 0, 0)), false)
check('no player next to it is never judged', create(2, vec(530, 0, 0)), false)
check('far above the victim is never judged', create(2, vec(500, 0, 90)), false)
check('a player ped is never judged', create(1, vec(500, 0, 0), 7, { player = true }), false)
check('near-origin coordinates are never judged', create(3, vec(0.5, 0.5, 0)), false)
check('an object next to a player is judged', create(3, vec(500, 1, 0)), true)
grants.entity = true
check('a server entity grant exempts', create(2, vec(502, 0, 0)), false)
grants.entity = nil
enabledSet.AntiRemoteSpawn = false
check('switch off never judges', create(2, vec(502, 0, 0)), false)
spawnWorld()
for _ = 1, 20 do create(2, vec(502, 0, 0)) end
check('pending confirmations are bounded', #timers, serverLaneState.remoteSpawnMaxPending)

-- ---- Creator arbitration of netId client reports (victim is never banned) ----
spawnWorld()
local acked = 0
local function ack() acked = acked + 1 end
local rain = spawned(2, vec(502, 0, 20), { netId = 4242 })
P.recordEntityCreator(rain, 1, 2)
local model = tostring(PRIMO)
local scriptless = 'Player tried to spawn isolated vehicles (V139): ' .. model .. ' / 4242'
check('victim report is resolved', P.arbitrateEntityCreatorReport(2, 'AntiSpawnIsolatedVehicles', scriptless, ack), true)
check('victim report is acknowledged without a ban', acked, 1)
check('creator report takes the normal ban path', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles', scriptless, ack), false)
local monitorReport = 'Player tried to use monitor injection (V140): ' .. model .. ' / 4242'
deleted = {}
check('monitor report by a migrated-to player is resolved', P.arbitrateEntityCreatorReport(2, 'AntiMonitorInjection', monitorReport, ack), true)
check('a monitor report by anyone but the creator never deletes', #deleted, 0)
check('monitor report by the creator bans normally', P.arbitrateEntityCreatorReport(1, 'AntiMonitorInjection', monitorReport, ack), false)
check('the creator-confirmed monitor entity is deleted by the server', deleted[1], rain)
-- txAdmin spawns server-side: entityCreating never fires, so there is no record to confirm.
deleted = {}
local txAdminCar = spawned(2, vec(502, 0, 0), { netId = 4545 })
check('a txAdmin server spawn is never banned', P.arbitrateEntityCreatorReport(1, 'AntiMonitorInjection',
    'Player tried to use monitor injection (V140): ' .. model .. ' / 4545', ack), true)
check('a txAdmin server spawn is never deleted', #deleted, 0)
-- A removed entity forgets its creator, so a reused netId never inherits a player's record.
local reused = spawned(2, vec(502, 0, 0), { netId = 4646 })
P.recordEntityCreator(reused, 1, 2)
P.forgetEntityCreator(reused)
check('a removed entity leaves no creator for its netId', P.entityCreatorFor(4646, PRIMO), nil)
check('a reused netId is never banned', P.arbitrateEntityCreatorReport(1, 'AntiMonitorInjection',
    'Player tried to use monitor injection (V140): ' .. model .. ' / 4646', ack), true)
check('unknown netId is never banned', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles',
    'Player tried to spawn isolated vehicles (V139): ' .. model .. ' / 77', ack), true)
check('a never-networked vehicle is never banned', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles',
    'Player tried to spawn isolated vehicles (V139): ' .. model .. ' / 0', ack), true)
check('a model mismatch is never banned', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles',
    'Player tried to spawn isolated vehicles (V139): 12345 / 4242', ack), true)
check('the old reason without netId is never banned', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles',
    'Player tried to spawn isolated vehicles (V139): ' .. model, ack), true)
check('another AntiSpawnIsolatedVehicles reason keeps the normal path', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles',
    'Locally-owned isolated vehicle model=1 script=x', ack), false)
check('another detection keeps the normal path', P.arbitrateEntityCreatorReport(1, 'AntiKill', scriptless, ack), false)
local signed = spawned(2, vec(502, 0, 20), { netId = 4343, model = 3000000000 })
P.recordEntityCreator(signed, 1, 2)
check('a signed model from the client still matches', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles',
    'Player tried to spawn isolated vehicles (V139): -1294967296 / 4343', ack), false)
P.connectionEpochs[1] = P.connectionEpochs[1] + 100
check('a creator that reconnected is no longer the creator', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles', scriptless, ack), true)
P.connectionEpochs[1] = P.connectionEpochs[1] - 100
clock = clock + P.entityCreatorLimits.ttlMs + 1
check('a stale record is never banned', P.arbitrateEntityCreatorReport(1, 'AntiSpawnIsolatedVehicles', scriptless, ack), true)

-- ---- AntiStateBagCrash ("crash nearby": oversized replicated state bags) ----
local function bagWorld()
    reset()
    enabledSet.AntiStateBagCrash = true
    invokingResource = nil
    stateSets = {}
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(10, 0, 0) })
    ped(500, { type = 2, netId = 5000, pos = vec(10, 0, 0), owner = 2 })
end
local function props(count)
    local list = {}
    for i = 1, count do list[i] = { model = 'p_spinning_anus_s', coords = { x = 0, y = 0, z = 0 } } end
    return list
end
local judgeBag = serverLaneState.judgeStateBagChange
bagWorld()
judgeBag('player:1', 'lation_ui:progressProps', props(600))
check('600 progress props ban the writer', bans[1] and bans[1].src, 1)
check('state bag ban type', bans[1] and bans[1].detection, 'AntiStateBagCrash')
check('the oversized value is cleared', stateSets[1] and stateSets[1].key, 'lation_ui:progressProps')
check('cleared to nil', stateSets[1] and stateSets[1].value, nil)
bagWorld()
judgeBag('player:1', 'lib:progressProps', props(2))
judgeBag('player:1', 'ptfxAsset', 'scr_rcbarry2')
judgeBag('player:1', 'ptfxOffset', 5)
judgeBag('player:1', 'job', { name = 'police', grade = 2, label = 'Police' })
check('ordinary state bag values never ban', #bans + #stateSets, 0)
judgeBag('player:1', 'inventory', props(1500))
check('a big table under an ordinary key stays under the loose limit', #bans, 0)
judgeBag('player:1', 'inventory', props(3000))
check('an absurd table under any key bans', #bans, 1)
bagWorld()
judgeBag('player:1', 'ptfxName', string.rep('A', 9000))
check('an oversized ptfx string bans', #bans, 1)
-- A function reference in a client-written bag value is how a menu launders a native call through the
-- engine's call-ref routine; nothing legitimate replicates one.
local function funcRef() return setmetatable({ __cfx_functionReference = 'cheat:1:77' }, { __call = function() end }) end
bagWorld()
judgeBag('player:1', 'safeRun', funcRef())
check('a function reference bans the writer', bans[1] and bans[1].src, 1)
check('function reference ban type', bans[1] and bans[1].detection, 'AntiStateBagCrash')
check('function reference ban code', bans[1] and bans[1].reason, 'Player tried to use state bag crash (V176)')
check('the reference is cleared', stateSets[1] and stateSets[1].key, 'safeRun')
bagWorld()
judgeBag('player:1', 'wrapped', { inner = funcRef() })
check('a nested function reference bans too', #bans, 1)
bagWorld()
judgeBag('entity:5000', 'cb', funcRef())
check('an entity bag function reference bans its owner', bans[1] and bans[1].src, 2)
bagWorld()
judgeBag('player:1', 'raw', function() end)
check('a raw function value bans too', #bans, 1)
bagWorld()
invokingResource = 'rpemotes'
judgeBag('player:1', 'safeRun', funcRef())
check('a server resource writing a reference is never judged', #bans, 0)
bagWorld()
bypass.AntiStateBagCrash = true
judgeBag('player:1', 'safeRun', funcRef())
check('bypass exempts function references', #bans, 0)
bagWorld()
enabledSet.AntiStateBagCrash = false
judgeBag('player:1', 'safeRun', funcRef())
check('switch off never judges function references', #bans, 0)
bagWorld()
judgeBag('player:1', 'job', { name = 'police', grade = 2, callback = 'not a reference' })
check('plain tables with a callback-looking field are fine', #bans, 0)
bagWorld()
judgeBag('entity:5000', 'VehTempAttachObjects', props(40))
check('an entity bag bans its owner', bans[1] and bans[1].src, 2)
bagWorld()
invokingResource = 'rpemotes'
judgeBag('player:1', 'lib:progressProps', props(600))
check('a write by a server resource is never judged', #bans, 0)
bagWorld()
bypass.AntiStateBagCrash = true
judgeBag('player:1', 'lib:progressProps', props(600))
check('bypass exempts', #bans, 0)
bagWorld()
enabledSet.AntiStateBagCrash = false
judgeBag('player:1', 'lib:progressProps', props(600))
check('switch off never judges', #bans, 0)
judgeBag('player:77', 'lib:progressProps', props(600))
check('an unknown player bag is never judged', #bans, 0)
check('nested depth is bounded', (serverLaneState.stateBagValueExceeds({ { { { { 1 } } } } }, serverLaneState.stateBagTightLimits)), true)
bagWorld()
stateHandlers, removedHandlers = 0, 0
serverLaneState.stateBagCookie = nil
enabledSet.AntiStateBagCrash = false
serverLaneState.syncStateBagWatch()
check('no catch-all handler while off', stateHandlers, 0)
enabledSet.AntiStateBagCrash = true
serverLaneState.syncStateBagWatch()
serverLaneState.syncStateBagWatch()
check('one handler while on', stateHandlers, 1)
enabledSet.AntiStateBagCrash = false
serverLaneState.syncStateBagWatch()
check('handler removed when switched off', removedHandlers, 1)
check('cookie cleared', serverLaneState.stateBagCookie, nil)

-- ---- AntiRemoteDetonation (sticky/grenade/molotov at a victim) ----
local function detonationWorld()
    reset()
    enabledSet.AntiRemoteDetonation = true
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(500, 0, 0) })
    serverLaneState.projectileLaunches = {}
end
local function boom(fields)
    local data = { posX = 502, posY = 0, posZ = 0 }
    for key, value in pairs(fields or {}) do data[key] = value end
    return serverLaneState.judgeRemoteDetonation(1, data.type or 2, data)
end
detonationWorld()
check('sticky at a victim from afar is cancelled', boom(), true)
check('first remote detonation does not ban', #bans, 0)
boom({ type = 0 })
check('second remote detonation bans', bans[1] and bans[1].detection, 'AntiRemoteDetonation')
detonationWorld()
entities[101].pos = vec(470, 0, 0)
serverLaneState.recordProjectileLaunch(1)
entities[101].pos = vec(0, 0, 0)
for _ = 1, 3 do boom() end
check('a sticky thrown there and detonated from afar is legitimate', cancelled + #bans, 0)
detonationWorld()
check('no player next to it is never judged', boom({ posX = 600 }), false)
entities[101].pos = vec(450, 0, 0)
check('a sender close by is never judged', boom(), false)
detonationWorld()
grants.entity = true
check('a server entity grant exempts', boom(), false)
detonationWorld()
entities[101].pos = vec(470, 0, 0)
serverLaneState.recordProjectileLaunch(1)
entities[101].pos = vec(0, 0, 0)
clock = clock + serverLaneState.detonationLaunchTtlMs + 1
check('an expired launch no longer counts', boom(), true)

-- ---- AntiFrameworkSpawnAbuse (esx:spawnVehicle / QBCore spawn callbacks) ----
local function frameworkWorld()
    reset()
    enabledSet.AntiFrameworkSpawnAbuse = true
    serverLaneState.frameworkSpawnLastStrike = {}
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(500, 0, 0) })
end
local function qbSpawn(coords)
    source = 1
    handlers['QBCore:Server:TriggerCallback']('QBCore:Server:CreateVehicle', 'insurgent', coords, false)
end
frameworkWorld()
qbSpawn(vec(500, 1, 2.5))
check('one abusive burst does not ban', #bans, 0)
clock = clock + 5000
handlers['__xLib_cb_esx:spawnVehicle']('es_extended', 7, { model = 1, coords = vec(501, 0, 2.5) })
clock = clock + 5000
source = 1
handlers['esx:triggerServerCallback']('esx:spawnVehicle', 3, 'x', { coords = vec(499, 0, 2.5) })
check('three separate bursts across all transports ban', bans[1] and bans[1].detection, 'AntiFrameworkSpawnAbuse')
frameworkWorld()
for _ = 1, 10 do qbSpawn(vec(500, 1, 2.5)) end
check('one burst of many spawns is one strike', #bans, 0)
frameworkWorld()
entities[102].pos = vec(6, 0, 0)
for _ = 1, 4 do clock = clock + 5000 qbSpawn(vec(3, 0, 0)) end
check('a spawn next to the requester is never judged, even with someone beside it', #bans, 0)
entities[102].pos = vec(500, 0, 0)
for _ = 1, 4 do clock = clock + 5000 qbSpawn(vec(900, 0, 0)) end
check('a far spawn with nobody next to it is never judged', #bans, 0)
source = 1
handlers['QBCore:Server:TriggerCallback']('QBCore:Server:CreateVehicle', 'insurgent', 42, false)
handlers['__xLib_cb_esx:spawnVehicle']('es_extended', 7, { coords = 'x' })
handlers['QBCore:Server:TriggerCallback']('QBCore:HasItem', vec(500, 0, 0))
check('malformed or unrelated callbacks are ignored', #bans, 0)
enabledSet.AntiFrameworkSpawnAbuse = false
for _ = 1, 4 do clock = clock + 5000 qbSpawn(vec(500, 1, 2.5)) end
check('switch off never judges', #bans, 0)

-- ---- AntiRemoteVehicleControl (Ram Player: hijacked car, migration off) ----
local function ramWorld()
    reset()
    enabledSet.AntiRemoteVehicleControl = true
    deleted = {}
    serverLaneState.remoteVehicleLast, serverLaneState.remoteVehicleStruck = {}, {}
    player(1, 101, { netId = 1001, pos = vec(0, 0, 0) })
    player(2, 102, { netId = 1002, pos = vec(500, 0, 0) })
end
ramWorld()
ped(700, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 20.0 })
serverLaneState.scanRemoteVehicleControl(clock)
check('a far-owned empty car racing at a player is deleted', deleted[1], 700)
check('the first one does not ban', #bans, 0)
ped(701, { type = 2, pos = vec(505, 2, 0), owner = 1, speed = 20.0 })
serverLaneState.scanRemoteVehicleControl(clock)
check('the second one bans the owner', bans[1] and bans[1].src, 1)
check('ram ban type', bans[1] and bans[1].detection, 'AntiRemoteVehicleControl')
ramWorld()
local realDelete = DeleteEntity
DeleteEntity = function(e) deleted[#deleted + 1] = e end
ped(710, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 20.0 })
for _ = 1, 3 do serverLaneState.scanRemoteVehicleControl(clock) end
DeleteEntity = realDelete
check('a car whose deletion lags is struck once, not once per scan', #bans, 0)
ramWorld()
ped(702, { type = 2, pos = vec(20, 0, 0), owner = 1, speed = 0.0 })
serverLaneState.scanRemoteVehicleControl(clock)
entities[702].pos = vec(505, 0, 0)
serverLaneState.scanRemoteVehicleControl(clock)
check('a car that jumped next to a player counts even standing still', deleted[1], 702)
ramWorld()
ped(703, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 20.0, driver = 999 })
ped(704, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 20.0, attachedTo = 5 })
ped(705, { type = 2, pos = vec(505, 0, 0), owner = 2, speed = 20.0 })
ped(706, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 1.0 })
ped(707, { type = 2, pos = vec(900, 0, 0), owner = 1, speed = 20.0 })
serverLaneState.scanRemoteVehicleControl(clock)
serverLaneState.scanRemoteVehicleControl(clock)
check('occupied, towed, locally owned, parked and lonely cars are never touched', #deleted + #bans, 0)
ramWorld()
grants.entity = true
ped(708, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 20.0 })
serverLaneState.scanRemoteVehicleControl(clock)
check('a server entity grant exempts', #deleted, 0)
ramWorld()
enabledSet.AntiRemoteVehicleControl = false
ped(709, { type = 2, pos = vec(505, 0, 0), owner = 1, speed = 20.0 })
serverLaneState.scanRemoteVehicleControl(clock)
check('switch off never scans', #deleted, 0)

-- ---- AntiVehicleTelekinesis (Hulk, Physics Gun, Black Hole on existing empty cars) ----
-- Never deleted: a struck car goes back to where it last stood, the owner is banned.
local function tkWorld()
    reset()
    enabledSet.AntiVehicleTelekinesis = true
    restored, rotated, timers = {}, {}, {}
    serverLaneState.telekinesisLast, serverLaneState.telekinesisStruck = {}, {}
    serverLaneState.recentExplosions, serverLaneState.recentExplosionNext = {}, 1
    player(1, 101, { pos = vec(0, 0, 0) })
    player(2, 102, { pos = vec(40, 0, 0) })
end
local function tkScan(ms)
    clock = clock + (ms or serverLaneState.telekinesisScanMs)
    serverLaneState.scanVehicleTelekinesis(clock)
end
local function park(handle, fields)
    ped(handle, { type = 2, pos = vec(handle - 800, 5, 0), owner = 1, speed = 0.0, rot = vec(0, 0, 90) })
    for key, value in pairs(fields or {}) do entities[handle][key] = value end
end
local function launch(handles, speed, fields)
    for _, h in ipairs(handles) do park(h, fields) end
    tkScan()
    for _, h in ipairs(handles) do
        if entities[h] then entities[h].speed = speed entities[h].pos = vec(h - 800, 8, 1) end
    end
    tkScan()
end
local function at(h, x, y, z)
    local p = entities[h] and entities[h].pos
    return p ~= nil and p.x == x and p.y == y and p.z == z
end
tkWorld()
launch({ 800 }, 50.0)
check('hulk throw: the car is put back where it stood', at(800, 0, 5, 0), true)
check('the car is never deleted', entities[800] ~= nil and #deleted == 0, true)
check('its velocity is cleared', entities[800].speed, 0.0)
check('the first thrown car bans the owner', bans[1] and bans[1].src, 1)
check('telekinesis ban type', bans[1] and bans[1].detection, 'AntiVehicleTelekinesis')

tkWorld()
park(801)
for _ = 1, 24 do tkScan() end
entities[801].rot = vec(0, 0, 10)
entities[801].pos = vec(1, 9, 3)
tkScan()
entities[801].pos = vec(3, 9, 3)
entities[801].speed = 50.0
tkScan()
check('a car held in the air first still goes back to its parking spot', at(801, 1, 5, 0), true)
check('with the rotation it was parked with', rotated[801] and rotated[801].z, 90)

tkWorld()
park(802)
for _ = 1, 24 do tkScan() end
entities[802].pos = vec(30, 5, 0) entities[802].speed = 15.0 tkScan()
entities[802].pos = vec(34, 5, 0) entities[802].speed = 0.0 tkScan()
entities[802].speed = 50.0 entities[802].pos = vec(36, 5, 1) tkScan()
check('a car driven off forgets its old spot: it goes back one sample', at(802, 34, 5, 0), true)

tkWorld()
launch({ 803 }, 50.0)
entities[803].pos = vec(60, 60, 0)
clock = clock + 1000 runTimers()
check('the reset repeats while the menu keeps moving the car', at(803, 3, 5, 0), true)
entities[803].driver = 999
entities[803].pos = vec(70, 70, 0)
clock = clock + 9000 runTimers()
check('a car someone climbed into is left alone', at(803, 70, 70, 0), true)
entities[803].driver = nil
bans = {}
entities[803].speed = 0.0 tkScan() entities[803].speed, entities[803].pos = 50.0, vec(9, 5, 0) tkScan()
check('once the reset window is over the car is judged again', bans[1] and bans[1].detection, 'AntiVehicleTelekinesis')
do
    tkWorld()
    for handle = 870, 879 do park(handle) end
    local realSpeed, reads = GetEntitySpeed, 0
    GetEntitySpeed = function(e) reads = reads + 1 return realSpeed(e) end
    for _ = 1, 12 do tkScan() end
    GetEntitySpeed = realSpeed
    check('ten parked cars over twelve scans read their speed once per telekinesisSpeedReuse + 1 scans', reads, 10 * 12 // (serverLaneState.telekinesisSpeedReuse + 1))
end
for phase = 0, 4 do
    tkWorld()
    park(804)
    for _ = 1, 1 + phase do tkScan() end
    entities[804].speed = 40.0
    local scans = 0
    while #bans == 0 and scans < 10 do tkScan() scans = scans + 1 end
    check('a speed gain without a position change is read within four scans (phase ' .. phase .. ')',
        #bans == 1 and scans <= 4, true)
end

tkWorld()
launch({ 810, 811, 812, 813, 814 }, 30.0)
check('black hole: five cars pulled at 30 m/s in one scan ban', bans[1] and bans[1].detection, 'AntiVehicleTelekinesis')
local back = 0
for h = 810, 814 do if at(h, h - 800, 5, 0) then back = back + 1 end end
check('every pulled car goes back', back, 5)

tkWorld()
park(820, { pos = vec(20, 5, 0) })
tkScan()
entities[820].speed = 22.0
tkScan(1000)
check('a gain spread over a second (a roll downhill after lag) is not a launch', #bans, 0)
entities[820].speed = 0.0
tkScan()
entities[820].speed = 40.0
tkScan(1500)
check('a sample gap past the limit is never judged', #bans, 0)
tkWorld()
ped(830, { type = 2, pos = vec(35, 0, 0), owner = 2, speed = 25.0, driver = 999 })
launch({ 831 }, 50.0)
check('a car hit by a moving occupied vehicle is a collision', #bans + #restored, 0)
tkWorld()
ped(838, { type = 2, pos = vec(35, 0, 0), owner = 2, speed = 0.0, driver = 999 })
launch({ 839 }, 50.0)
check('a parked occupied car (black hole victim in a car) explains nothing', #bans, 1)
tkWorld()
ped(832, { type = 2, pos = vec(40, 0, 0), owner = -1, speed = 20.0, vehicleType = 'train' })
launch({ 833 }, 40.0)
check('a car hit by a train is a collision', #bans, 0)
tkWorld()
ped(834, { type = 2, pos = vec(40, 0, 0), owner = 1, speed = 30.0 })
launch({ 835 }, 30.0)
check('another empty car nearby does not explain a launch', #bans, 1)
tkWorld()
serverLaneState.recordExplosion({ posX = 36, posY = 5, posZ = 0 })
launch({ 836 }, 40.0)
check('a car blown away by an explosion is not a launch', #bans, 0)
clock = clock + 5000
launch({ 837 }, 40.0)
check('an old explosion no longer explains a launch', #bans, 1)
tkWorld()
launch({ 840 }, 50.0, { driver = 999 })
launch({ 841 }, 50.0, { attachedTo = 5 })
launch({ 842 }, 50.0, { vehicleType = 'train' })
launch({ 843 }, 50.0, { owner = -1 })
check('occupied, attached, train and server-owned cars are never judged', #restored + #bans, 0)
tkWorld()
grants.entity = true
launch({ 844 }, 50.0)
check('a server entity grant exempts', #bans + #restored, 0)
tkWorld()
bypass.AntiVehicleTelekinesis = true
launch({ 845 }, 50.0)
check('a bypass group exempts', #bans + #restored, 0)
tkWorld()
enabledSet.AntiVehicleTelekinesis = false
launch({ 846 }, 50.0)
check('switch off never judges', #bans + #restored, 0)

local function drag(handle, steps, stepMeters, fields)
    park(handle, { pos = vec(0, 5, 0) })
    for key, value in pairs(fields or {}) do entities[handle][key] = value end
    tkScan()
    for step = 1, steps do
        entities[handle].pos = vec(step * stepMeters, 5, 0)
        tkScan()
    end
end
tkWorld()
drag(850, 1, 3.0)
check('one dragged sample is not yet enough', #bans, 0)
tkWorld()
drag(851, 2, 3.0)
check('physic gun: the dragged car goes back to where the drag began', at(851, 0, 5, 0), true)
check('the first dragged car bans', bans[1] and bans[1].detection, 'AntiVehicleTelekinesis')
tkWorld()
drag(853, 8, 0.6)
check('a car lift moving 4 m/s stays below the drag rate', #bans + #restored, 0)
tkWorld()
drag(854, 8, 3.0, { speed = 12.0 })
check('a car that moves with its velocity is not dragged', #bans + #restored, 0)
tkWorld()
park(855, { pos = vec(0, 5, 0) })
tkScan()
for step = 1, 6 do
    entities[855].pos = vec(step * 3.0, 5, 0)
    entities[855].owner = step % 2 == 0 and 1 or 2
    tkScan()
end
check('an owner change restarts the drag streak', #bans, 0)
tkWorld()
park(856, { pos = vec(0, 5, 0) })
tkScan()
entities[856].pos = vec(3, 5, 0) tkScan()
tkScan() tkScan() tkScan()
entities[856].pos = vec(6, 5, 0) tkScan()
check('a pause longer than the hold restarts the drag streak', #bans, 0)
tkWorld()
park(857, { pos = vec(0, 5, 0) })
tkScan()
entities[857].pos = vec(3, 5, 0) tkScan()
tkScan()
entities[857].pos = vec(6, 5, 0) tkScan()
check('one scan without a new position from the owner holds the streak', bans[1] and bans[1].detection, 'AntiVehicleTelekinesis')
check('and the car still goes back to where the drag began', at(857, 0, 5, 0), true)
tkWorld()
park(858, { pos = vec(0, 5, 0) })
tkScan()
entities[858].pos = vec(30, 5, 0) tkScan()
for _ = 1, 400 do tkScan() end
entities[858].pos = vec(60, 5, 0) tkScan()
check('two garage teleports minutes apart are never one drag', #bans, 0)

-- ---- AntiTaskSpam (phantom "Lag Players": scenario started and cleared every 10ms) ----
local function spamWorld()
    reset()
    enabledSet.AntiTaskSpam = true
    serverLaneState.taskSpam = {}
    scriptCommands = {}
    player(1, 101, { pos = vec(0, 0, 0) })
end
local function spamStep(command, extraMs)
    clock = clock + 250 + (extraMs or 0)
    scriptCommands[101] = command
    serverLaneState.sampleTaskSpam(1, 101, clock)
end
spamWorld()
spamStep(1)
for i = 1, 15 do spamStep(i % 2 == 0 and 1 or 2) end
check('fifteen task changes in four seconds are not yet spam', #bans, 0)
spamStep(1)
check('the sixteenth change inside ten seconds bans', bans[1] and bans[1].detection, 'AntiTaskSpam')
spamWorld()
spamStep(1)
for i = 1, 80 do spamStep(i % 2 == 0 and 1 or 2, 450) end
check('a change every 700ms (a player cycling emotes by hand) never bans', #bans, 0)
spamWorld()
spamStep(1)
for i = 1, 40 do spamStep(1) end
check('a task that stays put is never a change', #bans, 0)
spamWorld()
spamStep(1)
for i = 1, 20 do
    if i == 10 then players[1].ped = ped(102, { pos = vec(0, 0, 0) }) end
    local handle = players[1].ped
    clock = clock + 250
    scriptCommands[handle] = i % 2 == 0 and 1 or 2
    serverLaneState.sampleTaskSpam(1, handle, clock)
end
check('a new ped restarts the count', #bans, 0)

-- ---- AntiSelfRevive (menu "Revive": dead to alive with nobody reviving) ----
local function reviveWorld()
    reset()
    enabledSet.AntiSelfRevive = true
    serverLaneState.revive, serverLaneState.txAdminHealAt, serverLaneState.txAdminHealAllAt = {}, {}, nil
    WailsSessionSecurityPrivate.reviveWitnesses = {}
    WailsSessionSecurityPrivate.clientHealthRefillWitnesses = {}
    WailsSessionSecurityPrivate.reviveGate.loaded, WailsSessionSecurityPrivate.reviveGate.lastSeen = false, nil
    KVP = { ['wails:revive:witnessedAt'] = NOW_S - 3600 }
    timers = {}
    invokingResource = nil
    player(1, 101, { pos = vec(0, 0, 0), health = 200 })
end
local function lifeStep(health, ms)
    clock = clock + (ms or 1000)
    serverLaneState.observeRevive(1, players[1].ped, clock, health)
end
local function dieAndRevive(deadMs)
    lifeStep(200)
    lifeStep(0)
    lifeStep(0, deadMs or 3000)
    lifeStep(199)
end
local function settle() clock = clock + 3000 runTimers() end
reviveWorld()
dieAndRevive()
settle()
check('native revive: dead to alive with no witness bans', bans[1] and bans[1].detection, 'AntiSelfRevive')
reviveWorld()
lifeStep(200) lifeStep(0) lifeStep(0, 3000)
WailsSessionSecurityPrivate.recordClientHealthRefillWitness(1, 'esx_ambulancejob', 'NetworkResurrectLocalPlayer')
lifeStep(199)
settle()
check('a witnessed resurrect just before is a real revive', #bans, 0)
check('and opens the gate for good', KVP['wails:revive:witnessedAt'], NOW_S)
reviveWorld()
dieAndRevive()
clock = clock + 2000
WailsSessionSecurityPrivate.recordClientHealthRefillWitness(1, 'esx_ambulancejob', 'ResurrectPed')
settle()
check('a witness that arrives after the health update still counts', #bans, 0)
reviveWorld()
lifeStep(200) lifeStep(0)
WailsSessionSecurityPrivate.recordClientHealthRefillWitness(1, 'esx_ambulancejob', 'ResurrectPed')
lifeStep(0, 20000)
lifeStep(199)
settle()
check('a resurrect long before the revive excuses nothing', #bans, 1)
reviveWorld()
lifeStep(200) lifeStep(0) lifeStep(0, 3000)
WailsSessionSecurityPrivate.recordClientHealthRefillWitness(1, 'food', 'SetEntityHealth')
lifeStep(199)
settle()
check('a heal item is no revive witness', #bans, 1)
reviveWorld()
KVP = {}
WailsSessionSecurityPrivate.recordClientHealthRefillWitness(1, 'food', 'SetEntityHealth')
check('and never opens the gate', KVP['wails:revive:witnessedAt'], nil)
reviveWorld()
dieAndRevive()
invokingResource = 'monitor'
handlers['txAdmin:events:healedPlayer']({ id = 1 })
invokingResource = nil
settle()
check('a txAdmin heal of this player excuses', #bans, 0)
reviveWorld()
dieAndRevive()
invokingResource = 'monitor'
handlers['txAdmin:events:playerHealed']({ target = -1 })
invokingResource = nil
settle()
check('a txAdmin heal of everyone excuses', #bans, 0)
reviveWorld()
dieAndRevive()
invokingResource = 'evil_resource'
handlers['txAdmin:events:healedPlayer']({ id = 1 })
invokingResource = nil
settle()
check('a heal announcement from any other resource excuses nothing', #bans, 1)
reviveWorld()
dieAndRevive()
grants.protection = true
settle()
check('a server protection grant excuses', #bans, 0)
reviveWorld()
KVP = { ['wails:revive:witnessedAt'] = NOW_S - 8 * 86400 }
dieAndRevive()
settle()
check('no witnessed resurrect on this server for a week: not judged (escrowed revive script)', #bans, 0)
reviveWorld()
KVP = {}
dieAndRevive()
settle()
check('a server that never showed one is not judged', #bans, 0)
reviveWorld()
lifeStep(200) lifeStep(0) lifeStep(199)
settle()
check('a single dead sample (one second) is no revive', #bans, 0)
-- Joining: a ped first read at 0 (not spawned yet) that then reads 200 is the spawn, not a revive.
reviveWorld()
lifeStep(0) lifeStep(0, 3000) lifeStep(0, 3000) lifeStep(200)
settle()
check('a ped never seen alive that spawns at 200 is no revive', #bans, 0)
reviveWorld()
lifeStep(100) lifeStep(100, 5000) lifeStep(200)
settle()
check('a ped first read at exactly 100 is not dead yet', #bans, 0)
-- The life this lane saw afterwards counts: a death after the spawn is revivable again.
reviveWorld()
lifeStep(0) lifeStep(0, 3000) lifeStep(200)
lifeStep(0) lifeStep(0, 3000) lifeStep(199)
settle()
check('a death after the spawn without any revive still bans', bans[1] and bans[1].detection, 'AntiSelfRevive')
reviveWorld()
lifeStep(0) lifeStep(0, 3000) lifeStep(200)
lifeStep(0) lifeStep(0, 3000)
WailsSessionSecurityPrivate.recordClientHealthRefillWitness(1, 'esx_ambulancejob', 'ResurrectPed')
lifeStep(199)
settle()
check('a witnessed revive after the spawn is still excused', #bans, 0)
reviveWorld()
lifeStep(200) lifeStep(0) lifeStep(0, 3000)
players[1].ped = ped(102, { pos = vec(0, 0, 0), health = 200 })
lifeStep(200)
settle()
check('a new ped (character switch) is no revive', #bans, 0)
reviveWorld()
dieAndRevive()
local epochBefore = WailsSessionSecurityPrivate.connectionEpochs[1]
WailsSessionSecurityPrivate.connectionEpochs[1] = 77
settle()
check('a reconnect before the verdict drops it', #bans, 0)
WailsSessionSecurityPrivate.connectionEpochs[1] = epochBefore
reviveWorld()
dieAndRevive()
enabledSet.AntiSelfRevive = false
settle()
check('switch off never judges', #bans, 0)

-- ---- Victim restore: everyone a banned cheater hurt goes back to how they were ----
local function victimWorld()
    reset()
    restored, rotated, timers = {}, {}, {}
    clientEvents, controls, actionGrants, clearedTasks = {}, {}, {}, {}
    banInProgress = {}
    WailsSessionSecurityPrivate.victimHistory = {}
    WailsSessionSecurityPrivate.cheatIncidents = {}
    WailsSessionSecurityPrivate.deadPlayersByAttacker = {}
    WailsSessionSecurityPrivate.reviveWitnesses = {}
    player(1, 101, { pos = vec(0, 0, 0) })
    player(2, 102, { pos = vec(40, 0, 0), health = 200 })
    player(3, 103, { pos = vec(300, 0, 0), health = 200 })
end
local function tick(ms)
    clock = clock + (ms or 250)
    for src, p in pairs(players) do WailsSessionSecurityPrivate.recordVictimHistory(src, p.ped, clock) end
end
local function settle(ms) clock = clock + (ms or 1500) runTimers() end
local function sentHealth(target)
    for _, c in ipairs(controls) do
        if c.target == target and c.kind == 'victim_restore' then return c.payload.health end
    end
    return nil
end
local function has(list, value) for _, v in ipairs(list) do if v == value then return true end end return false end

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick()
entities[102].pos, entities[102].health, entities[102].ragdoll = vec(85, 10, 4), 140, true
tick() tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('hulk/black hole victim: health given back', sentHealth(2), 200)
check('and thrown back to where they stood', at(102, 40, 0, 0), true)
check('the ragdoll is ended first', has(clearedTasks, 102), true)
check('movement and protection are granted for the reset', has(actionGrants, 'movement>2') and has(actionGrants, 'protection>2'), true)
check('a player far away is untouched', sentHealth(3), nil)

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick()
entities[102].health, entities[102].ragdoll = 0, true
tick() tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a victim killed by the cheat car is revived through the framework', has(clientEvents, 'esx_ambulancejob:revive>2'), true)
check('and the revive carries a witness so AntiSelfRevive leaves it alone', WailsSessionSecurityPrivate.reviveWitnesses[2] ~= nil, true)

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick()
entities[102].pos = vec(46, 0, 0)
tick() tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a bystander who only walked on is never moved', #restored + #controls + #clientEvents, 0)

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, nil, 3)
tick()
entities[103].health = 120
tick() tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a player hit directly far away is healed', sentHealth(3), 200)

victimWorld()
WailsSessionSecurityPrivate.deadPlayersByAttacker[1] = { { at = NOW_S - 100, target = 3 } }
entities[103].health = 0
tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a weapon kill older than the history is still revived', has(clientEvents, 'esx_ambulancejob:revive>3'), true)

victimWorld()
entities[102].health = 0
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick() tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a player already dead before the cheat is not revived', #clientEvents, 0)

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.reviveRecentVictims(1)
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick()
entities[102].health, entities[102].ragdoll = 150, true
tick()
settle()
check('a black hole car recorded after the ban call still counts', sentHealth(2), 200)

victimWorld()
entities[102].vehicle = 900
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick()
entities[102].pos, entities[102].health = vec(90, 0, 0), 150
tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a victim in a vehicle is healed', sentHealth(2), 200)
check('but never pulled out of it', #restored, 0)

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(2, 0, 0))
tick()
entities[101].health = 120
tick()
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('the banned player is never restored', sentHealth(1), nil)

victimWorld()
for _ = 1, 8 do tick() end
WailsSessionSecurityPrivate.recordCheatIncident(1, vec(38, 0, 0))
tick()
entities[102].health = 140
tick()
banInProgress[2] = true
WailsSessionSecurityPrivate.reviveRecentVictims(1)
settle()
check('a victim who is being banned themselves is left alone', sentHealth(2), nil)

-- The history ring: bounded, contiguous, in time order across rebases, and the binary search
-- finds the same nearest sample as a full scan, including before, between and after all samples.
victimWorld()
math.randomseed(7)
for _ = 1, 700 do tick(200 + math.random(0, 100)) end
local h = WailsSessionSecurityPrivate.victimHistory[2]
local count = h.last - h.first + 1
check('history stays bounded', count <= WailsSessionSecurityPrivate.victimRestore.historyLimit, true)
check('indices are rebased', h.first <= 256, true)
local ordered, contiguous = true, true
for index = h.first, h.last do
    if h.samples[index] == nil then contiguous = false end
    if index > h.first and h.samples[index] and h.samples[index - 1]
        and h.samples[index].at < h.samples[index - 1].at then ordered = false end
end
check('history is contiguous', contiguous, true)
check('history is in time order', ordered, true)
local mismatches = 0
local oldest, newest = h.samples[h.first].at, h.samples[h.last].at
for _ = 1, 500 do
    local at = math.random(oldest - 2000, newest + 2000)
    local _, gap = WailsSessionSecurityPrivate.victimSampleNearest(h, at)
    local bestGap = math.huge
    for index = h.first, h.last do
        local distance = math.abs(h.samples[index].at - at)
        if distance < bestGap then bestGap = distance end
    end
    if gap ~= bestGap then mismatches = mismatches + 1 end
end
check('binary search matches a full scan on 500 random times', mismatches, 0)
check('an empty history has no nearest sample', WailsSessionSecurityPrivate.victimSampleNearest({ samples = {}, first = 1, last = 0 }, 5), nil)

-- ---- AntiBlinkTeleport: out and back within the window, sampled every 250ms ----
local A, B = vec(1000, 1000, 30), vec(1600, 1000, 30)
local function blinkWorld()
    reset()
    enabledSet.AntiBlinkTeleport = true
    player(1, 101, { pos = A })
    WailsSessionSecurityPrivate.admittedAt[1] = clock - 60000
end
local function blinkStep(pos, fields)
    clock = clock + 250
    entities[101].pos = pos
    if fields then for key, value in pairs(fields) do entities[101][key] = value end end
    serverLaneState.sampleBlink(1, 101, clock)
end
local function blinkOnce(outPos, dwellSamples, backPos)
    blinkStep(entities[101].pos)
    blinkStep(outPos)
    for _ = 1, dwellSamples do blinkStep(outPos) end
    blinkStep(backPos)
end
blinkWorld()
blinkOnce(B, 2, A)
check('one blink is a strike, not a ban', #bans, 0)
check('one blink records the strike', foreignEntityEventStrikes[1] and foreignEntityEventStrikes[1]['blink-teleport'] and foreignEntityEventStrikes[1]['blink-teleport'].count, 1)
clock = clock + 10000
blinkOnce(B, 1, vec(1003, 1001, 31))
check('second blink bans', #bans, 1)
check('blink ban type', bans[1] and bans[1].detection, 'AntiBlinkTeleport')
blinkWorld()
blinkOnce(B, 2, B)
clock = clock + 10000
blinkOnce(vec(2400, 1000, 30), 2, vec(2400, 1000, 30))
check('one-way teleports never strike', #bans, 0)
check('one-way teleports record no strike', foreignEntityEventStrikes[1] == nil, true)
blinkWorld()
blinkOnce(B, math.ceil(serverLaneState.blinkWindowMs / 250) + 1, A)
clock = clock + 10000
blinkOnce(B, math.ceil(serverLaneState.blinkWindowMs / 250) + 1, A)
check('a return after the window is not a blink', #bans, 0)
blinkWorld()
for _ = 1, 3 do
    clock = clock + 10000
    blinkOnce(B, 2, vec(1000 + serverLaneState.blinkReturnRadius + 20, 1000, 30))
    clock = clock + serverLaneState.blinkWindowMs
    blinkStep(A)
end
check('coming back somewhere else is not a blink', #bans, 0)
blinkWorld()
witnessRecent = true
for _ = 1, 3 do clock = clock + 10000 blinkOnce(B, 2, A) end
check('an announced movement witness excuses the round trip', #bans, 0)
blinkWorld()
WailsSessionSecurityPrivate.windows.AntiBlinkTeleport = true
for _ = 1, 3 do clock = clock + 10000 blinkOnce(B, 2, A) end
check('a server movement grant excuses the round trip', #bans, 0)
blinkWorld()
WailsSessionSecurityPrivate.admittedAt[1] = clock
for _ = 1, 3 do blinkOnce(B, 2, A) end
check('admission grace suppresses blinks', #bans, 0)
blinkWorld()
-- A fast vehicle turning around never jumps between two 250ms samples.
local x = 1000
for _ = 1, 20 do x = x + 22 blinkStep(vec(x, 1000, 30), { speed = 88.0 }) end
for _ = 1, 20 do x = x - 22 blinkStep(vec(x, 1000, 30), { speed = 88.0 }) end
check('a fast vehicle going out and back is not a blink', #bans + (foreignEntityEventStrikes[1] and 1 or 0), 0)
blinkWorld()
-- The same plane across a one-second server hitch: 88m between samples is inside the envelope.
blinkStep(A, { speed = 88.0 })
for _, offset in ipairs({ 88, 176, 88, 0 }) do
    clock = clock + 750
    blinkStep(vec(1000 + offset, 1000, 30), { speed = 88.0 })
end
check('a fast vehicle across a server hitch is not a blink', foreignEntityEventStrikes[1] == nil, true)
blinkWorld()
blinkStep(A)
blinkStep(B)
blinkStep(B, { health = 100 })
blinkStep(A, { health = 200 })
check('death resets the sampler', foreignEntityEventStrikes[1] == nil, true)
blinkWorld()
blinkStep(A)
blinkStep(vec(1020, 1000, 30))
blinkStep(A)
check('a hop inside the minimum jump is never a blink', foreignEntityEventStrikes[1] == nil, true)

-- ---- AntiReplicatedInvisible ----
local function walkFor(ms, step)
    for _ = 1, ms // 1000 do
        clock = clock + 1000
        local pos = entities[101].pos
        entities[101].pos = vec(pos.x + step, pos.y, pos.z)
        judgeReplicatedPlayerState(1, 101, clock)
    end
end
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
walkFor(serverLaneState.invisibleSpanMs - 1000, 3)
check('invisible walking under the span never bans', #bans, 0)
walkFor(3000, 3)
check('invisible walking for the span bans', #bans, 1)
check('invisible ban type', bans[1] and bans[1].detection, 'AntiReplicatedInvisible')
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
holderLanes['replicated-invisible'] = true
walkFor(30000, 3)
check('a mirrored visibility holder exempts walking invisible', #bans, 0)
holderLanes['replicated-invisible'] = nil
walkFor(serverLaneState.invisibleSpanMs - 1000, 3)
check('a released visibility holder restarts the span', #bans, 0)
walkFor(3000, 3)
check('and invisible walking bans once it holds for the span', #bans, 1)
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
holderLanes['replicated-invincible'], holderLanes['replicated-freecam'] = true, true
walkFor(serverLaneState.invisibleSpanMs + 2000, 3)
check('holders of other lanes never exempt invisibility', #bans, 1)
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
walkFor(20000, 0)
check('standing invisible never bans', #bans, 0)
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
walkFor(20000, 1)
check('drifting below the rate never bans', #bans, 0)
stateWorld({ visible = true })
enabledSet.AntiReplicatedInvisible = true
walkFor(20000, 3)
check('visible walking never bans', #bans, 0)
stateWorld({ visible = false, vehicle = 900 })
enabledSet.AntiReplicatedInvisible = true
walkFor(20000, 10)
check('invisible in a vehicle never bans', #bans, 0)
stateWorld({ visible = false, health = 100 })
enabledSet.AntiReplicatedInvisible = true
walkFor(20000, 3)
check('a dead invisible ped never bans', #bans, 0)
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
bypass.Invisible = true
walkFor(20000, 3)
check('Invisible bypass exempts the server twin', #bans, 0)
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
for _ = 1, 4 do walkFor(3000, 3) walkFor(1000, 0) end
check('stopping between strides resets the span', #bans, 0)
stateWorld({ visible = false })
enabledSet.AntiReplicatedInvisible = true
player(2, 102, { pos = vec(0, 0, 0) })
entities[101].attachedTo = 102
walkFor(serverLaneState.invisibleSpanMs + 2000, 0)
check('invisible and riding another player bans', #bans, 1)
check('riding reason carries the attachment code', bans[1] and bans[1].reason, 'Player tried to use replicated invisible (V285)')
stateWorld({})
enabledSet.AntiReplicatedInvisible = true
player(2, 102, { pos = vec(0, 0, 0) })
entities[101].attachedTo = 102
walkFor(20000, 0)
check('a visible carried player never bans', #bans, 0)

-- ---- AntiReplicatedFastRun: what excuses a fast on-foot sample ----
reset()
player(1, 101, { pos = vec(0, 0, 0) })
check('a plain fast sample is unexplained', serverLaneState.fastRunUnexplained(101), true)
entities[101].ragdoll = true
check('a ragdoll explains it', serverLaneState.fastRunUnexplained(101), false)
entities[101].ragdoll = false
player(2, 102, { pos = vec(0, 0, 0) })
entities[101].attachedTo = 102
check('an attachment explains it', serverLaneState.fastRunUnexplained(101), false)
entities[101].attachedTo = nil
ped(800, { type = 2, pos = vec(serverLaneState.fastRunVehicleRadius - 1, 0, 0), speed = 12.0 })
check('a moving vehicle underfoot explains it', serverLaneState.fastRunUnexplained(101), false)
entities[800].speed = 0.0
check('a parked vehicle nearby does not', serverLaneState.fastRunUnexplained(101), true)
entities[800].speed = 12.0
entities[800].pos = vec(serverLaneState.fastRunVehicleRadius + 10, 0, 0)
check('a moving vehicle far away does not', serverLaneState.fastRunUnexplained(101), true)

-- ---- AntiSlowNoClip: the replicated signal a walking player never carries ----
reset()
player(1, 101, { pos = vec(0, 0, 0) })
check('a normal ped carries no slow-noclip signal', serverLaneState.slowNoClipSignal(101), nil)
entities[101].frozen = true
check('a frozen ped is a signal', serverLaneState.slowNoClipSignal(101), 'frozen')
entities[101].frozen = false
entities[101].noCollision = true
check('a collision-less ped is a signal', serverLaneState.slowNoClipSignal(101), 'collision disabled')
entities[101].noCollision = false
entities[101].collisionError = true
check('a failed read is no signal', serverLaneState.slowNoClipSignal(101), nil)
entities[101].collisionError = nil
check('an unknown ped is no signal', serverLaneState.slowNoClipSignal(999), nil)

-- ---- AntiWeaponSpoof: empty hands claimed, a weapon replicated ----
local UNARMED = 2725352035
local function spoofVerdict(claimed, replicated, onFoot, alive)
    bans = {}
    WailsSessionSecurityPrivate.judgeWeaponSpoof(1, { claimed = claimed, replicated = replicated, persistedMs = 9000 }, onFoot, alive)
    return #bans
end
reset()
player(1, 101, { pos = vec(0, 0, 0) })
check('empty hands against a replicated pistol bans', spoofVerdict(UNARMED, PISTOL, true, true), 1)
check('weapon spoof ban type', bans[1] and bans[1].detection, 'AntiWeaponSpoof')
check('a different weapon claimed is not this lane', spoofVerdict(SNIPER, PISTOL, true, true), 0)
check('nothing replicated never bans', spoofVerdict(UNARMED, UNARMED, true, true), 0)
check('a deploying parachute never bans', spoofVerdict(UNARMED, 4222310262, true, true), 0)
check('an animation prop never bans', spoofVerdict(UNARMED, 966099553, true, true), 0)
check('not on foot never bans', spoofVerdict(UNARMED, PISTOL, false, true), 0)
check('dead never bans', spoofVerdict(UNARMED, PISTOL, true, false), 0)
bypass.AntiWeaponSpoof = true
check('bypass exempts', spoofVerdict(UNARMED, PISTOL, true, true), 0)
bypass.AntiWeaponSpoof = nil
WailsSessionSecurityPrivate.windows.AntiWeaponSpoof = true
check('a weapon grant window exempts', spoofVerdict(UNARMED, PISTOL, true, true), 0)

-- ---- AntiAttachToPlayer: entities one player created and attached to another ----
local function attachWorld()
    reset()
    enabledSet.AntiAttachToPlayer = true
    player(1, 101, { pos = vec(0, 0, 0) })
    player(2, 102, { pos = vec(10, 0, 0) })
end
local function created(handle, fields)
    fields.owner = fields.owner or 1
    fields.model = fields.model or 12345
    ped(handle, fields)
    WailsSessionSecurityPrivate.recordEntityCreator(handle, fields.creator or 1, fields.type)
end
attachWorld()
created(300, { type = 3, netId = 3000, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('one attached prop is a strike, not a ban', #bans, 0)
check('one attached prop is kept', #deleted, 0)
serverLaneState.scanAttachedToPlayers(clock)
check('the same prop counts once', #bans, 0)
created(301, { type = 3, netId = 3001, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('a second attached prop bans the creator', #bans, 1)
check('attach ban names the creator', bans[1] and bans[1].src, 1)
check('attach ban type', bans[1] and bans[1].detection, 'AntiAttachToPlayer')
check('both props are deleted', #deleted, 2)
attachWorld()
created(310, { type = 2, netId = 3100, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('a vehicle on a player bans at once', #bans, 1)
check('the vehicle is deleted', #deleted, 1)
attachWorld()
created(320, { type = 3, netId = 3200, attachedTo = 102, owner = 2 })
created(321, { type = 3, netId = 3201, attachedTo = 102, owner = 2 })
serverLaneState.scanAttachedToPlayers(clock)
check('props the other player picked up (and owns) are never judged', #bans + #deleted, 0)
-- hexmenu "Attach Vehicle": spawned at the victim and attached at once, so it already migrated.
attachWorld()
created(322, { type = 2, netId = 3202, attachedTo = 102, owner = 2 })
serverLaneState.scanAttachedToPlayers(clock + serverLaneState.attachMigratedVehicleMs)
check('a fresh vehicle migrated to the victim bans its creator', bans[1] and bans[1].src, 1)
check('the migrated vehicle is deleted', #deleted, 1)
attachWorld()
created(323, { type = 2, netId = 3203, attachedTo = 102, owner = 2 })
serverLaneState.scanAttachedToPlayers(clock + serverLaneState.attachMigratedVehicleMs + 1)
check('a vehicle the other player picked up later is never judged', #bans + #deleted, 0)
attachWorld()
created(324, { type = 2, netId = 3204, attachedTo = 102, owner = 3 })
serverLaneState.scanAttachedToPlayers(clock)
check('a vehicle owned by a third player is never judged', #bans + #deleted, 0)
attachWorld()
created(330, { type = 3, netId = 3300, attachedTo = 101 })
created(331, { type = 2, netId = 3301, attachedTo = 101 })
serverLaneState.scanAttachedToPlayers(clock)
check('attached to the creator itself is never judged', #bans + #deleted, 0)
attachWorld()
ped(400, { type = 1, pos = vec(20, 0, 0), owner = 1 })
created(340, { type = 3, netId = 3400, attachedTo = 400 })
created(341, { type = 2, netId = 3401, attachedTo = 400 })
serverLaneState.scanAttachedToPlayers(clock)
check('attached to an NPC is never judged', #bans + #deleted, 0)
attachWorld()
created(350, { type = 3, netId = 3500 })
created(351, { type = 3, netId = 3501 })
clock = clock + serverLaneState.attachFreshMs + 1000
entities[350].attachedTo, entities[351].attachedTo = 102, 102
serverLaneState.scanAttachedToPlayers(clock)
check('an entity created long ago is never judged', #bans + #deleted, 0)
-- A late attach inside the creator record's lifetime is judged; the window never outlives the records.
check('the fresh window does not outlive the creator records',
    serverLaneState.attachFreshMs <= WailsSessionSecurityPrivate.entityCreatorLimits.ttlMs, true)
attachWorld()
created(352, { type = 2, netId = 3520 })
clock = clock + 45000
entities[352].attachedTo = 102
serverLaneState.scanAttachedToPlayers(clock)
check('a vehicle attached 45s after its creation bans its creator', bans[1] and bans[1].src, 1)
check('the late vehicle is deleted', #deleted, 1)
attachWorld()
created(360, { type = 2, netId = 3600 })
entities[360].model = 999
entities[360].attachedTo = 102
serverLaneState.scanAttachedToPlayers(clock)
check('a recycled netId with another model is never judged', #bans + #deleted, 0)
attachWorld()
WailsSessionSecurityPrivate.windows.AntiAttachToPlayer = true
created(370, { type = 2, netId = 3700, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('an entity grant window exempts', #bans + #deleted, 0)
attachWorld()
enabledSet.AntiAttachToPlayer = false
created(380, { type = 2, netId = 3800, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('switch off never scans', #bans + #deleted, 0)
attachWorld()
bypass.AntiAttachToPlayer = true
created(390, { type = 2, netId = 3900, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('a bypassed creator is never judged', #bans + #deleted, 0)
attachWorld()
created(395, { type = 3, netId = 3950, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
clock = clock + serverLaneState.attachWindowMs + 1000
created(396, { type = 3, netId = 3960, attachedTo = 102 })
serverLaneState.scanAttachedToPlayers(clock)
check('two props outside the window do not ban', #bans, 0)

-- ---- AntiReplicatedFastRun lower band: the sprint witness ----
reset()
player(1, 101, { pos = vec(0, 0, 0) })
check('no witness recorded', WailsSessionSecurityPrivate.clientSprintWitnessRecent(1, serverLaneState.fastRunWitnessMs), false)
WailsSessionSecurityPrivate.recordClientSprintWitness(1, 'drugs')
clock = clock + serverLaneState.fastRunWitnessMs - 1000
check('a witness holds for the window', WailsSessionSecurityPrivate.clientSprintWitnessRecent(1, serverLaneState.fastRunWitnessMs), true)
clock = clock + 2000
check('a witness expires after the window', WailsSessionSecurityPrivate.clientSprintWitnessRecent(1, serverLaneState.fastRunWitnessMs), false)
WailsSessionSecurityPrivate.recordClientSprintWitness(1, 'drugs')
WailsSessionSecurityPrivate.connectionEpochs[1] = 99
check('a reconnect drops the witness', WailsSessionSecurityPrivate.clientSprintWitnessRecent(1, serverLaneState.fastRunWitnessMs), false)
WailsSessionSecurityPrivate.recordClientSprintWitness(1, 'drugs')
installedResources.drugs = nil
check('a resource that is no longer instrumented drops it', WailsSessionSecurityPrivate.clientSprintWitnessRecent(1, serverLaneState.fastRunWitnessMs), false)
installedResources.drugs = true

-- ---- Kick from vehicle: the DevMode logger records, never judges ----
local ENTER_COMMAND = GetHashKey('SCRIPT_TASK_ENTER_VEHICLE')
local function jackWorld()
    reset()
    devLogs = {}
    taskTypes, scriptCommands = {}, {}
    serverLaneState.jackSeenAt, serverLaneState.jackSeats = nil, {}
    player(1, 101, { pos = vec(0, 0, 0) })
    player(2, 102, { pos = vec(300, 0, 0), vehicle = 900 })
    ped(900, { type = 2, pos = vec(300, 0, 0), driver = 102, netId = 9000 })
end
local function logged(fragment)
    for _, text in ipairs(devLogs) do if text:find(fragment, 1, true) then return true end end
    return false
end
jackWorld()
serverLaneState.logRemoteJack(2, 102, clock)
taskTypes[101] = { 160 }
serverLaneState.logRemoteJack(1, 101, clock)
check('an enter-vehicle task with no vehicle near is logged', logged('enter-vehicle task with no vehicle within'), true)
clock = clock + 500
entities[102].vehicle = nil
entities[900].driver = 0
serverLaneState.logRemoteJack(2, 102, clock)
check('the driver losing the seat right after is logged', logged('lost the driver seat of vehicle netId 9000'), true)
check('the logger never bans or cancels', #bans + cancelled, 0)
jackWorld()
ped(901, { type = 2, pos = vec(5, 0, 0) })
taskTypes[101] = { 160 }
serverLaneState.logRemoteJack(1, 101, clock)
check('entering a vehicle next to you is never logged', #devLogs, 0)
jackWorld()
scriptCommands[101] = ENTER_COMMAND
serverLaneState.logRemoteJack(1, 101, clock)
check('the script task command alone is logged', logged('enter-vehicle task'), true)
jackWorld()
taskTypes[101] = { 1, 2 }
serverLaneState.logRemoteJack(1, 101, clock)
check('other tasks are never logged', #devLogs, 0)
jackWorld()
serverLaneState.logRemoteJack(2, 102, clock)
clock = clock + 500
entities[102].vehicle = nil
entities[900].driver = 0
serverLaneState.logRemoteJack(2, 102, clock)
check('an ordinary exit with no remote task is never logged', #devLogs, 0)
jackWorld()
serverLaneState.logRemoteJack(2, 102, clock)
taskTypes[101] = { 160 }
serverLaneState.logRemoteJack(1, 101, clock)
clock = clock + serverLaneState.jackCorrelationMs + 500
entities[102].vehicle = nil
entities[900].driver = 0
serverLaneState.logRemoteJack(2, 102, clock)
check('an exit long after the remote task is not correlated', logged('lost the driver seat'), false)

-- ---- AntiVehicleHijack (warp in, take control, remote delete) and RestoreHijackedVehicles ----
local created, plates, colours, seatedInto = {}, {}, {}, {}
local nextVehicle = 5000
function CreateVehicleServerSetter(model, vehicleType, x, y, z, heading)
    nextVehicle = nextVehicle + 1
    created[#created + 1] = { handle = nextVehicle, model = model, vehicleType = vehicleType, x = x, y = y, z = z }
    entities[nextVehicle] = { type = 2, pos = vec(x, y, z), model = model, vehicleType = vehicleType, owner = -1 }
    return nextVehicle
end
function SetVehicleNumberPlateText(v, plate) plates[v] = plate end
function SetVehicleColours(v, a, b) colours[v] = a * 1000 + b end
function SetPedIntoVehicle(p, v)
    seatedInto[#seatedInto + 1] = p
    entities[p].vehicle = v
    entities[v].driver = p
end
function GetVehicleNumberPlateText(v) return entities[v].plate or 'WAILS' end
function GetVehicleColours(v) return entities[v].primary or 0, entities[v].secondary or 0 end
function CreateThread(fn) fn() end
function Wait() end
local P = WailsSessionSecurityPrivate
local function hjWorld()
    reset()
    enabledSet.AntiVehicleHijack = true
    created, plates, colours, seatedInto, actionGrants = {}, {}, {}, {}, {}
    serverLaneState.hijackPlayers, serverLaneState.hijackVehicles, serverLaneState.hijackMarked = {}, {}, {}
    P.cheatIncidents = {}
    player(1, 101, { pos = vec(0, 0, 0) })
    player(2, 102, { pos = vec(500, 0, 0) })
    P.admittedAt[1], P.admittedAt[2] = clock - 60000, clock - 60000
end
local function hjScan(ms)
    clock = clock + (ms or serverLaneState.hijackScanMs)
    serverLaneState.scanVehicleHijack(clock)
end
local function car(handle, fields)
    ped(handle, { type = 2, pos = vec(505, 0, 0), owner = 2, firstOwner = 2, speed = 0.0, model = 777,
        plate = 'VICTIM1', primary = 12, secondary = 34 })
    for key, value in pairs(fields or {}) do entities[handle][key] = value end
end
local function sit(src, handle, driver)
    local p = players[src].ped
    entities[p].vehicle = handle
    entities[p].pos = entities[handle].pos
    if driver ~= false then entities[handle].driver = p end
end
local function leave(src, x)
    local p = players[src].ped
    local v = entities[p].vehicle
    entities[p].vehicle = nil
    if v and entities[v] and entities[v].driver == p then entities[v].driver = 0 end
    if x then entities[p].pos = vec(x, 3, 0) end
end
local function removeCar(handle)
    local judged = serverLaneState.judgeHijackRemoval(handle, clock)
    entities[handle] = nil
    return judged
end

-- Lane 1: warp from foot into a foreign vehicle, faster than one Teleport sample.
hjWorld()
car(900)
hjScan()
sit(1, 900)
hjScan()
check('warp into a foreign car bans within one 250ms sample', bans[1] and bans[1].detection, 'AntiVehicleHijack')
check('the warp bans the one who warped', bans[1] and bans[1].src, 1)
check('the struck car is marked for restore', serverLaneState.hijackMarked[900] ~= nil, true)
for _ = 1, 8 do hjScan() end
check('the struck car is never judged a second time (victim still owns it)', #bans, 1)
hjWorld()
car(900, { pos = vec(3, 0, 0) })
hjScan()
sit(1, 900)
hjScan()
entities[900].owner = 1
for _ = 1, 8 do hjScan() end
check('entering a nearby foreign car normally never bans', #bans, 0)
hjWorld()
car(900, { pos = vec(3, 0, 0) })
hjScan()
sit(1, 900)
for _ = 1, 12 do hjScan() end
check('a driver who never got the car never makes its owner a hijacker', #bans, 0)
hjWorld()
car(900, { firstOwner = 1, owner = 1 })
hjScan()
sit(1, 900)
hjScan()
check('a warp into an own car is left to the Teleport lane', #bans, 0)
hjWorld()
car(900)
hjScan()
grants.movement = true
sit(1, 900)
hjScan()
check('a server movement grant excuses the warp', #bans, 0)
hjWorld()
car(900, { vehicleType = 'train' })
hjScan()
sit(1, 900)
hjScan()
check('a train is never tracked or judged', #bans + (serverLaneState.hijackVehicles[900] and 1 or 0), 0)
hjWorld()
car(900)
bypass.AntiVehicleHijack = true
hjScan()
sit(1, 900)
hjScan()
check('a bypass group exempts the warp', #bans, 0)
hjWorld()
enabledSet.AntiVehicleHijack = false
car(900)
hjScan()
sit(1, 900)
hjScan()
check('switch off never tracks nor judges', #bans + (next(serverLaneState.hijackVehicles) and 1 or 0), 0)

-- Lane 2a: the owner took the car from the player driving it.
local function drivenWorld()
    hjWorld()
    car(900)
    entities[102].pos = vec(505, 0, 0)
    sit(2, 900)
    hjScan()
    hjScan()
end
drivenWorld()
entities[900].owner = 1
hjScan()
hjScan()
check('control taken from a driver: not before 750ms', #bans, 0)
for _ = 1, 3 do hjScan() end
check('control taken from a driver bans the owner', bans[1] and bans[1].src, 1)
check('takeover ban type', bans[1] and bans[1].detection, 'AntiVehicleHijack')
drivenWorld()
entities[900].owner = 1
hjScan()
entities[900].owner = 2
for _ = 1, 8 do hjScan() end
check('a short ownership blip never bans', #bans, 0)
drivenWorld()
do
    local uses = 1
    local stub = P.hasActionGrant
    P.hasActionGrant = function(src, action)
        if action == 'entity' and uses > 0 then uses = uses - 1 return true end
        return false
    end
    entities[900].owner = 1
    for _ = 1, 12 do hjScan() end
    P.hasActionGrant = stub
end
check('a single-use server entity grant exempts the whole takeover', #bans, 0)
-- Seat swap: owner-driver 1 moves over, passenger 2 takes the wheel; migration lags.
hjWorld()
car(900, { owner = 1, firstOwner = 1, pos = vec(0, 0, 0) })
sit(1, 900)
sit(2, 900, false)
hjScan()
hjScan()
entities[900].driver = 102
for _ = 1, 3 do hjScan() end
entities[900].owner = 2
for _ = 1, 8 do hjScan() end
check('a seat swap never bans', #bans, 0)

-- Lane 2b: the owner took an empty car another player used, from far away, next to that player.
local function parkedWorld()
    drivenWorld()
    leave(2, 507)
    hjScan()
end
parkedWorld()
entities[900].owner = 1
hjScan()
hjScan()
check('far takeover: not before 750ms', #bans, 0)
for _ = 1, 3 do hjScan() end
check('far takeover of a used car bans the owner', bans[1] and bans[1].src, 1)
hjWorld()
car(900, { owner = 1, firstOwner = 1, pos = vec(0, 0, 0) })
sit(1, 900)
hjScan()
leave(1)
entities[101].pos = vec(-300, 0, 0)
entities[102].pos = vec(3, 0, 0)
for _ = 1, 8 do hjScan() end
check('an owner who drove off in another car is never judged', #bans, 0)
hjWorld()
car(900, { owner = 1, firstOwner = 1, pos = vec(0, 0, 0) })
sit(1, 900)
sit(2, 900, false)
hjScan()
leave(1)
entities[101].pos = vec(-300, 0, 0)
for _ = 1, 8 do hjScan() end
check('a passenger waiting in the car never makes the driver a hijacker', #bans, 0)
-- Live false ban 2026-10-09: the player who used the car is being banned and sits in his solo bucket,
-- still connected and still next to it. The car migrates to the nearest player of its own bucket.
parkedWorld()
entities[102].bucket = 2000000002
entities[900].owner = 1
for _ = 1, 8 do hjScan() end
check('a car left behind by a player isolated in another bucket never bans its new owner', #bans, 0)
parkedWorld()
banInProgress[2] = true
entities[900].owner = 1
for _ = 1, 8 do hjScan() end
banInProgress[2] = nil
check('a car left behind by a player whose ban runs never bans its new owner', #bans, 0)
drivenWorld()
entities[102].bucket = 2000000002
entities[900].owner = 1
for _ = 1, 8 do hjScan() end
check('a driver isolated in another bucket is never the victim of a takeover', #bans, 0)
-- Still judged: an ordinary bystander in the same bucket.
parkedWorld()
player(3, 103, { pos = vec(508, 0, 0) })
entities[102].bucket = 2000000002
entities[900].owner = 1
for _ = 1, 8 do hjScan() end
check('a far takeover next to the user is not judged once the user is isolated', #bans, 0)

-- Lane 3: removed by a far-away owner shortly after another player sat in it.
parkedWorld()
entities[900].owner = 1
clock = clock + 1000
check('remote delete bans the far owner', removeCar(900), true)
check('remote delete ban', bans[1] and bans[1].detection, 'AntiVehicleHijack')
check('remote delete ban src', bans[1] and bans[1].src, 1)
check('restore off: nothing is recreated', #created, 0)
parkedWorld()
clock = clock + 1000
check('the user deleting his own car is never judged', removeCar(900), false)
parkedWorld()
entities[900].owner = 1
entities[101].pos = vec(530, 0, 0)
check('an owner within 50m is never judged', removeCar(900), false)
parkedWorld()
entities[900].owner = 1
clock = clock + serverLaneState.hijackRemoveMs + 1000
check('a cleanup after the 5s window is never judged', removeCar(900), false)
parkedWorld()
entities[900].owner = 1
players[2] = nil
check('a car removed after its user dropped is never judged', removeCar(900), false)
-- A txAdmin admin who just used "delete vehicle" is not the remote deleter this lane is for.
parkedWorld()
entities[900].owner = 1
clock = clock + 1000
WailsSessionSecurityPrivate.txAdminGrants = function(target, action) return target == 1 and action == 'vehicle-delete' end
check('a txAdmin delete is never judged', removeCar(900), false)
check('and never bans', #bans, 0)
parkedWorld()
entities[900].owner = 1
clock = clock + 1000
WailsSessionSecurityPrivate.txAdminGrants = function(target, action) return target == 2 and action == 'vehicle-delete' end
check('the delete window of another admin excuses nobody else', removeCar(900), true)
WailsSessionSecurityPrivate.txAdminGrants = function(target, action) return action == 'vehicle' end
parkedWorld()
entities[900].owner = 1
clock = clock + 1000
check('a vehicle grant is not the delete window', removeCar(900), true)
WailsSessionSecurityPrivate.txAdminGrants = function() error('bridge unavailable') end
parkedWorld()
entities[900].owner = 1
clock = clock + 1000
check('a failing bridge never excuses', removeCar(900), true)
WailsSessionSecurityPrivate.txAdminGrants = nil
hjWorld()
car(900, { owner = 1, firstOwner = 1, pos = vec(0, 0, 0) })
sit(1, 900)
hjScan()
leave(1)
entities[101].pos = vec(70, 0, 0)
check('deleting an own car from afar is never judged', removeCar(900), false)
check('no ban on any lane 3 counter case', #bans, 0)

-- RestoreHijackedVehicles
parkedWorld()
enabledSet.RestoreHijackedVehicles = true
hjScan()
entities[900].owner = 1
removeCar(900)
check('restore recreates the removed car', #created, 1)
check('with its model', created[1] and created[1].model, 777)
check('where it stood', created[1] and created[1].x, 505)
check('with its plate', plates[created[1] and created[1].handle], 'VICTIM1')
check('with its colours', colours[created[1] and created[1].handle], 12034)
check('its last driver goes back in', seatedInto[1], 102)
check('after a movement grant', actionGrants[1], 'movement>2')
hjWorld()
enabledSet.RestoreHijackedVehicles = true
car(900)
hjScan()
sit(1, 900)
hjScan()
removeCar(900)
check('a car struck by the warp lane is recreated when the menu deletes it', #created, 1)
check('the warp-lane restore seats nobody (no driver used it)', #seatedInto, 0)
check('the warp lane bans once, the removal adds none', #bans, 1)
hjWorld()
enabledSet.RestoreHijackedVehicles = true
car(900)
hjScan()
removeCar(900)
check('an untracked car removal restores nothing', #created, 0)

-- ---- AntiPedClipping (a ped put inside another player's, which throws that player away) ----
-- Live 2026-09-28: the thrown victim was banned by NoClip V10 while the clipper walked away.
local function pcWorld()
    reset()
    enabledSet.AntiPedClipping = true
    serverLaneState.clipJudged = {}
    P.victimHistory, P.cheatIncidents = {}, {}
    player(1, 101, { pos = vec(40, 0, 0) })
    player(2, 102, { pos = vec(10, 0, 0) })
    P.admittedAt[1], P.admittedAt[2] = clock - 60000, clock - 60000
end
local function pcTick(times)
    for _ = 1, times or 1 do
        clock = clock + 250
        for src, p in pairs(players) do P.recordVictimHistory(src, p.ped, clock) end
        serverLaneState.scanPedClipping(clock)
    end
end
local function settle() pcTick(24) end
-- Teleport into the victim: the clipper lands in its spot, the victim flies off and ragdolls.
local function clipIn(fromX)
    entities[101].pos = vec(fromX + 0.2, 0, 0)
    entities[102].pos = vec(fromX + 8, 0, 2)
    entities[102].ragdoll = true
    pcTick()
    entities[102].pos = vec(fromX + 14, 0, 1)
    pcTick()
    entities[102].pos = vec(fromX + 16, 0, 0)
    pcTick()
    entities[102].ragdoll = false
    pcTick(6)
end
local function pcBans(detection)
    local count = 0
    for _, entry in ipairs(bans) do if entry.detection == (detection or 'AntiPedClipping') then count = count + 1 end end
    return count
end
-- A launch below clipHardRate (16m/s here, above the 12m/s launch floor).
local X = {}
function X.clipInSoft(fromX)
    entities[101].pos = vec(fromX + 0.2, 0, 0)
    entities[102].pos = vec(fromX + 4, 0, 1)
    entities[102].ragdoll = true
    pcTick()
    entities[102].pos = vec(fromX + 6, 0, 0)
    pcTick()
    entities[102].pos = vec(fromX + 7, 0, 0)
    pcTick()
    entities[102].ragdoll = false
    pcTick(6)
end

-- Bug Player, teleport variant: the clipper lands in the victim's spot by an unwitnessed jump and the
-- victim leaves at 32m/s. One launch is enough.
pcWorld()
settle()
clipIn(10)
check('a teleported-in hard launch bans on the first one', pcBans(), 1)
check('the hard launch bans the clipper', bans[1] and bans[1].src, 1)
check('the hard launch ban carries the teleport-in code', bans[1].reason, 'Player tried to use ped clipping (V251)')
check('the hard launch is an incident for the victim restore', #(P.cheatIncidents[1] or {}), 1)
-- The same launch without the teleport (walked in) or below the hard rate still needs two.
pcWorld()
settle()
X.clipInSoft(10)
check('one soft launch alone never bans', pcBans(), 0)
check('the launch is recorded as an incident against the clipper', #(P.cheatIncidents[1] or {}), 1)
check('the incident names the victim', P.cheatIncidents[1][1].victim, 2)
check('the incident is dated at the launch, before the scan', P.cheatIncidents[1][1].at < clock - 1000, true)
entities[101].pos = vec(60, 0, 0)
pcTick(4)
X.clipInSoft(17)
check('a second soft launch within the window bans', pcBans(), 1)
check('the clipper is banned', bans[1] and bans[1].src, 1)
check('never the thrown player', #bans, 1)
check('both launches are there for the victim restore', #P.cheatIncidents[1], 2)
check('the restore baseline sits before the launch', P.cheatIncidents[1][1].pos.x, 10)
check('a soft launch is not called a teleport-in', bans[1].reason, 'Player tried to use ped clipping (V252)')
-- A hard launch with a witnessed teleport is excused before it gets to the hard rule.
pcWorld()
settle()
witnessRecent = true
clipIn(10)
check('a witnessed teleport never takes the hard path', pcBans() + #(P.cheatIncidents[1] or {}), 0)

-- Walk in with collision off: inside the victim already on the sample before the throw.
pcWorld()
entities[101].pos = vec(13, 0, 0)
settle()
for step = 1, 5 do
    entities[101].pos = vec(13 - step * 0.55, 0, 0)
    pcTick()
end
entities[102].pos = vec(22, 0, 1)
entities[102].ragdoll = true
entities[101].pos = vec(11, 0, 0)
pcTick()
check('a walk-in launch strikes too', foreignEntityEventStrikes[1] and foreignEntityEventStrikes[1]['ped-clipping'].count, 1)
check('a walk-in launch is never the hard path, however fast the victim leaves', pcBans(), 0)

-- Counter cases.
pcWorld()
entities[101].pos = vec(10.7, 0, 0)
settle()
entities[102].pos = vec(11, 0, 0)
entities[102].ragdoll = true
pcTick(4)
check('a bump that knocks the other over never counts', next(P.cheatIncidents) == nil, true)
pcWorld()
entities[101].pos = vec(10.8, 0, 0)
settle()
entities[102].pos = vec(12.5, 0, 0)
entities[102].ragdoll = true
pcTick(4)
check('a melee knock-back never counts', next(P.cheatIncidents) == nil, true)
pcWorld()
entities[101].pos = vec(13, 0, 0)
settle()
entities[102].pos = vec(18, 0, 2)
entities[102].ragdoll = true
pcTick(4)
check('a player standing next to someone thrown by anything else never counts', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
entities[102].attachedTo = 101
clipIn(10)
entities[102].attachedTo = nil
entities[101].pos, entities[102].pos = vec(40, 0, 0), vec(10, 0, 0)
settle()
entities[101].attachedTo = 102
clipIn(10)
entities[101].attachedTo = nil
entities[101].pos, entities[102].pos = vec(40, 0, 0), vec(10, 0, 0)
settle()
X.clipInSoft(10)
check('carry, cuff, drag or tackle (attached) never counts', pcBans() + #(P.cheatIncidents[1] or {}), 1)
pcWorld()
settle()
entities[102].vehicle = 900
entities[101].vehicle = 900
clipIn(10)
check('two players entering one vehicle never count', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
entities[102].health = 100
pcTick(4)
entities[102].health = 200
pcTick(2)
clipIn(10)
check('a victim that just respawned there is excused', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
entities[101].health = 100
pcTick(4)
entities[101].health = 200
pcTick(2)
clipIn(10)
check('a clipper that just respawned there is excused', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
entities[102].pos = vec(-200, 0, 0)
pcTick(2)
entities[102].pos = vec(10, 0, 0)
pcTick(2)
clipIn(10)
check('a victim placed on the spot (elevator, spawn) is excused', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
witnessRecent = true
clipIn(10)
check('a witnessed teleport of the clipper is excused', next(P.cheatIncidents) == nil, true)
pcWorld()
P.admittedAt[1] = clock
settle()
clipIn(10)
check('a clipper still in the admission grace is never judged', next(P.cheatIncidents) == nil, true)
pcWorld()
P.admittedAt[2] = clock
settle()
clipIn(10)
check('a victim still in the admission grace is never judged', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
P.windows.AntiPedClipping = true
clipIn(10)
check('a server movement/protection grant excuses', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
bypass.AntiPedClipping = true
clipIn(10)
check('a bypass group exempts the clipper', next(P.cheatIncidents) == nil, true)
pcWorld()
settle()
entities[101].ragdoll = true
clipIn(10)
check('both thrown (explosion, car) is never a clipper', next(P.cheatIncidents) == nil, true)
pcWorld()
enabledSet.AntiPedClipping = false
serverLaneState.clipJudged[2] = { epoch = 2, at = 1 }
settle()
clipIn(10)
check('switch off judges nothing', next(P.cheatIncidents) == nil, true)
check('switch off forgets its state', next(serverLaneState.clipJudged), nil)

-- ---- Bug Player, car variant: a car the offender sat in, hung on another player (hijack lane 4) ----
function X.bugCarWorld()
    hjWorld()
    serverLaneState.attachedVictims = {}
    deleted = {}
    car(900, { owner = 1, firstOwner = 1, pos = vec(3, 0, 0) })
    sit(1, 900)
    hjScan()
    hjScan()
end
function X.bugCarLeave()
    leave(1)
    entities[101].pos = vec(0, 0, 0)
end
X.bugCarWorld()
X.bugCarLeave()
entities[900].attachedTo = 102
hjScan()
check('a car hung on another player by who sat in it bans in one sample', bans[1] and bans[1].detection, 'AntiVehicleHijack')
check('the one who sat in it is banned', bans[1] and bans[1].src, 1)
check('the ban carries the hung-vehicle code', bans[1].reason, 'Player tried to hijack vehicle (V291)')
check('the incident names the victim for the restore', P.cheatIncidents[1] and P.cheatIncidents[1][1].victim, 2)
check('the victim is remembered for the report guard', serverLaneState.attachedVictims[2] ~= nil, true)
check('restore off: the car is left alone', #deleted, 0)
for _ = 1, 8 do hjScan() end
check('the hung car is judged once', #bans, 1)
check('the offender is never the guarded victim', P.isForeignAttachVictim(1), false)
check('the victim is guarded', P.isForeignAttachVictim(2), true)

X.bugCarWorld()
enabledSet.RestoreHijackedVehicles = true
X.bugCarLeave()
entities[900].attachedTo = 102
hjScan()
check('restore on: the hung car is removed and comes back from its snapshot', deleted[1], 900)
check('restore on: the ban still lands', bans[1] and bans[1].src, 1)

-- Still seated while it hangs on the victim (x9, plaid): no distance rule applies.
X.bugCarWorld()
entities[101].pos = vec(501, 0, 0)
entities[900].attachedTo = 102
hjScan()
check('still sitting in the car that hangs on another player bans', bans[1] and bans[1].src, 1)

-- Hung on the car another player drives.
X.bugCarWorld()
car(901, { pos = vec(500, 0, 0) })
sit(2, 901)
X.bugCarLeave()
hjScan()
entities[900].attachedTo = 901
hjScan()
check('a car hung on the car the victim drives bans too', bans[1] and bans[1].src, 1)
check('the driver of that car is the victim', serverLaneState.attachedVictims[2] ~= nil, true)

-- Counter cases: nothing that looks like a hand-off, a carry or the victim's own car.
X.bugCarWorld()
X.bugCarLeave()
entities[101].pos = vec(502, 0, 0)
entities[900].attachedTo = 102
hjScan()
check('a rider who got off next to the player who picks the bike up is never judged', #bans, 0)
X.bugCarWorld()
X.bugCarLeave()
clock = clock + 8500
entities[900].attachedTo = 102
hjScan()
check('somebody who sat in it long ago is never judged', #bans, 0)
X.bugCarWorld()
entities[102].pos = vec(4, 0, 0)
hjScan()
sit(2, 900, false)
hjScan()
X.bugCarLeave()
entities[101].pos = vec(-100, 0, 0)
entities[900].attachedTo = 102
hjScan()
check('a car the victim sat in too is ambiguous and never judged', #bans, 0)
X.bugCarWorld()
X.bugCarLeave()
entities[900].attachedTo = 101
hjScan()
check('a car hung on the one who sat in it is a carry, not a bug', #bans, 0)
X.bugCarWorld()
X.bugCarLeave()
entities[900].attachedTo = 12345
hjScan()
check('a car hung on a non-player never counts', #bans + (next(serverLaneState.attachedVictims) and 1 or 0), 0)
do
    local uses = 1
    local stub = P.hasActionGrant
    P.hasActionGrant = function(src, action)
        if action == 'entity' and uses > 0 then uses = uses - 1 return true end
        return false
    end
    X.bugCarWorld()
    X.bugCarLeave()
    entities[900].attachedTo = 102
    for _ = 1, 4 do hjScan() end
    P.hasActionGrant = stub
end
check('a server entity grant excuses it', #bans, 0)
X.bugCarWorld()
X.bugCarLeave()
P.windows.AntiVehicleHijack = true
entities[900].attachedTo = 102
hjScan()
P.windows.AntiVehicleHijack = nil
check('a server action window excuses it', #bans, 0)
X.bugCarWorld()
bypass.AntiVehicleHijack = true
X.bugCarLeave()
entities[900].attachedTo = 102
hjScan()
check('a bypass group exempts it', #bans, 0)
-- Switch off: no verdict, but with Magneto on the victim is still recorded for the report guard.
X.bugCarWorld()
enabledSet.AntiVehicleHijack = false
enabledSet.Magneto = true
X.bugCarLeave()
entities[900].attachedTo = 102
hjScan()
check('AntiVehicleHijack off never bans', #bans, 0)
check('Magneto on still records the victim', P.isForeignAttachVictim(2), true)
enabledSet.Magneto = false
hjScan()
check('every switch off forgets the victim', next(serverLaneState.attachedVictims), nil)
check('every switch off keeps no records', next(serverLaneState.hijackVehicles), nil)

-- The report guard: only the victim, only the two reports, only while recorded.
X.bugCarWorld()
X.bugCarLeave()
entities[900].attachedTo = 102
hjScan()
do
local acknowledged = 0
local function guard(src, detection)
    return P.arbitrateForeignAttachReport(src, detection, 'x', function() acknowledged = acknowledged + 1 end)
end
check('a Magneto report of the victim is acknowledged, not banned', guard(2, 'Magneto'), true)
check('an AntiAttachVehicles report of the victim is acknowledged', guard(2, 'AntiAttachVehicles'), true)
check('both were acknowledged', acknowledged, 2)
check('the offender own report still goes on to a ban', guard(1, 'Magneto'), false)
check('another detection of the victim is untouched', guard(2, 'NoClip'), false)
clock = clock + serverLaneState.attachedVictimMs + 1000
check('the guard expires', guard(2, 'Magneto'), false)
end

-- ---- Bug Player, ped variant: hung on the victim's ped for a frame, the victim is thrown ----
function X.paWorld()
    reset()
    enabledSet.AntiAttachToPlayer = true
    serverLaneState.attachLaunchJudged = {}
    P.victimHistory, P.cheatIncidents = {}, {}
    player(1, 101, { pos = vec(40, 0, 0) })
    player(2, 102, { pos = vec(10, 0, 0) })
    P.admittedAt[1], P.admittedAt[2] = clock - 60000, clock - 60000
end
function X.paTick(times)
    for _ = 1, times or 1 do
        clock = clock + 250
        for src, p in pairs(players) do P.recordVictimHistory(src, p.ped, clock) end
        serverLaneState.scanPedAttachLaunch(clock)
    end
end
function X.paBans() local n = 0 for _, e in ipairs(bans) do if e.detection == 'AntiAttachToPlayer' then n = n + 1 end end return n end
-- The offender hangs on the victim for one sample while the victim leaves at 32m/s and ragdolls.
function X.paThrow(hungTicks)
    entities[101].attachedTo = 102
    entities[102].pos = vec(18, 0, 2)
    entities[102].ragdoll = true
    X.paTick()
    entities[101].attachedTo = nil
    entities[102].pos = vec(24, 0, 1)
    X.paTick()
    entities[102].pos = vec(26, 0, 0)
    X.paTick()
    entities[102].ragdoll = false
    X.paTick(6)
end
X.paWorld()
X.paTick(24)
X.paThrow()
check('a ped hung on a victim thrown at that moment bans in one sample', X.paBans(), 1)
check('the one who hung on is banned', bans[1] and bans[1].src, 1)
check('never the thrown player', #bans, 1)
check('the throw is an incident for the victim restore', P.cheatIncidents[1] and P.cheatIncidents[1][1].victim, 2)

X.paWorld()
X.paTick(24)
entities[102].pos = vec(18, 0, 2)
entities[102].ragdoll = true
X.paTick()
entities[102].pos = vec(24, 0, 1)
X.paTick(8)
check('a launch with nobody hung on the victim never counts', X.paBans(), 0)
X.paWorld()
X.paTick(24)
entities[101].attachedTo = 102
X.paTick(8)
entities[102].pos = vec(18, 0, 2)
entities[102].ragdoll = true
X.paTick()
entities[102].pos = vec(24, 0, 1)
X.paTick(8)
check('a carry, cuff or drag that was on for seconds never counts', X.paBans(), 0)
X.paWorld()
X.paTick(24)
entities[102].pos = vec(18, 0, 2)
entities[102].ragdoll = true
X.paTick()
entities[102].pos = vec(24, 0, 1)
X.paTick(6)
entities[101].attachedTo = 102
X.paTick(2)
check('an attach long after the launch never counts', X.paBans(), 0)
X.paWorld()
X.paTick(24)
entities[101].attachedTo = 999
X.paTick()
entities[102].pos = vec(18, 0, 2)
entities[102].ragdoll = true
X.paTick()
entities[102].pos = vec(24, 0, 1)
X.paTick(8)
check('hung on something else never counts', X.paBans(), 0)
X.paWorld()
X.paTick(2)
X.paThrow()
check('no history from before the attach is no verdict', X.paBans(), 0)
X.paWorld()
X.paTick(24)
entities[102].pos = vec(-200, 0, 0)
X.paTick(2)
entities[102].pos = vec(10, 0, 0)
X.paTick(2)
X.paThrow()
check('a victim placed on the spot a moment ago (elevator, spawn) is excused', X.paBans(), 0)
X.paWorld()
P.admittedAt[1] = clock
X.paTick(24)
X.paThrow()
check('an offender in the admission grace is never judged', X.paBans(), 0)
X.paWorld()
P.admittedAt[2] = clock
X.paTick(24)
X.paThrow()
check('a victim in the admission grace is never judged', X.paBans(), 0)
X.paWorld()
X.paTick(24)
P.windows.AntiAttachToPlayer = true
X.paThrow()
check('a server action window excuses it', X.paBans(), 0)
X.paWorld()
bypass.AntiAttachToPlayer = true
X.paTick(24)
X.paThrow()
check('a bypass group exempts it', X.paBans(), 0)
X.paWorld()
enabledSet.AntiAttachToPlayer = false
serverLaneState.attachLaunchJudged[2] = { epoch = 2, at = 1 }
X.paTick(24)
X.paThrow()
check('switch off judges nothing', X.paBans(), 0)
check('switch off forgets its state', next(serverLaneState.attachLaunchJudged), nil)

return cases
`;

// The client side of the camera anti-spoof reads the pinned private native, never a public global.
const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
assert.match(client, /Trusted\.pcall\(protectedDynamicFunctions\.GetGameplayCamRot, 2\)[\s\S]{0,400}state\.camRot = \{/);
// A local (non-networked) vehicle must never become an in-vehicle claim: the server cannot see it.
assert.match(client, /IsPedInAnyVehicle, ped, false\)[\s\S]{0,700}NetworkGetEntityIsNetworked, handle\)[\s\S]{0,200}state\.skip\.inVehicle = vehicleClaim/);
assert.match(client, /'GetVehiclePedIsIn', 'NetworkGetEntityIsNetworked',/, "NetworkGetEntityIsNetworked must be pinned");
// An attachment inside a vehicle or to a local parent is never claimed; a parentless one is.
assert.match(client, /IsEntityAttached, ped\)\s*local attachClaim = [^\n]*\n\s*and not \(inVehicleOk and \(inVehicle == true or inVehicle == 1\)\)[\s\S]{0,200}GetEntityAttachedTo, ped\)[\s\S]{0,200}NetworkGetEntityIsNetworked, parent\)[\s\S]{0,200}state\.skip\.attached = attachClaim/);
// The skip claims must come from the same pinned references the gameplay lanes skip on.
assert.match(client, /Trusted\.pcall\(protectedDynamicFunctions\.IsCutscenePlaying\)[\s\S]{0,200}Trusted\.pcall\(protectedDynamicFunctions\.IsPlayerSwitchInProgress\)[\s\S]{0,120}state\.skip = \{/);

// AntiVehicleHijack wiring the vectors above cannot reach: the removal judge runs from entityRemoved,
// the scan has its own 250ms thread, the per-player baseline is dropped with the player, and the
// Teleport warp-in check shares the foreign-vehicle helper instead of a second copy.
assert.match(server, /AddEventHandler\('entityRemoved', function\(entity\)[\s\S]{0,400}pcall\(serverLaneState\.judgeHijackRemoval, entity, GetGameTimer\(\)\)/);
assert.match(server, /Wait\(serverLaneState\.hijackScanMs\)\s*local scanOk, scanError = pcall\(serverLaneState\.scanVehicleHijack, GetGameTimer\(\)\)/);
assert.match(server, /serverLaneState\.hijackPlayers\[src\] = nil/);
assert.match(warpBlock, /serverLaneState\.foreignVehicleVictim\(vehicle, src, current\.ped, true\)/);
// V195 only: the hijack lane keeps treating an ambient car another client spawned as that player's.
assert.match(server, /local victim = lane\.foreignVehicleVictim\(vehicle, src, ped\)\n/);
// The boarding excuse is asked before the ban, an error or a stalled sample never bans, and a boarding
// the history explains is not handed to the strike path either.
assert.match(warpBlock, /pcall\(\s*serverLaneState\.boardedNearVehicle, src, current\.ped, vehicle, now\s*\)[\s\S]{0,900}elseif not boardedOk or sampleGapMs > serverLaneState\.warpStallMs then[\s\S]{0,400}else\s*warpedIntoForeignVehicle = true\s*ban\(src, 'Teleport', 'Player tried to teleport \(V195\)'\)/);
assert.match(warpBlock, /not warpedIntoForeignVehicle\s*and not boardedNearby/);
{
  const num = (key) => Number(server.match(new RegExp("\\b" + key + " = ([\\d.]+),"))[1]);
  const cadence = server.match(/nextMovementDelayMs = math\.random\((\d+), (\d+)\)/);
  // the lookback must reach behind the previous movement sample (slowest cadence, rounded up to the
  // 500ms loop) and stay inside the history the server keeps
  assert.ok(num("boardLookbackMs") >= Number(cadence[2]) + 500 + 500, "boardLookbackMs must reach the previous sample");
  assert.ok(num("boardLookbackMs") < num("historyMs"), "boardLookbackMs must stay inside the kept history");
  assert.ok(num("boardPairGapMs") >= 500 && num("boardPairGapMs") < 1000, "boardPairGapMs pairs samples of one loop pass");
  assert.ok(num("boardReach") <= num("hijackWarpFloor"), "boarding reach must not exceed the warp floor");
  assert.ok(num("boardFrozenRadius") <= 1.0, "a frozen run means the ped did not move");
  assert.ok(num("warpStallMs") > 2000, "the stall guard must sit above the 2s envelope cap");
}
assert.match(server, /onFoot = vehicleOk and vehicle == 0,\n\s*vehicle = vehicleOk and type\(vehicle\) == 'number' and vehicle ~= 0 and vehicle or nil,/);
assert.doesNotMatch(warpBlock, /for seat = -1, 31 do/, "the warp-in check must use the shared helper");
assert.equal(serverLaneStateHijackMs(), 250, "the hijack scan must sample every 250ms");
function serverLaneStateHijackMs() {
  const match = server.match(/hijackScanMs = (\d+),/);
  return match ? Number(match[1]) : NaN;
}

// Wiring of the round-4 lanes into the loops the vectors above cannot reach.
assert.match(server, /if activeFor\(src, 'AntiBlinkTeleport', now\) then\s*local blinkOk, blinkError = pcall\(serverLaneState\.sampleBlink, src, ped, now\)[\s\S]{0,200}elseif serverLaneState\.blink\[src\] then\s*serverLaneState\.blink\[src\] = nil/,
  "the blink sampler runs on the 250ms tick only while its switch is on, and forgets its baseline when off");
{
  const loopStart = server.indexOf("        while true do\n            Wait(500)");
  const sampleAt = server.indexOf("pcall(serverLaneState.sampleBlink, src, ped, now)");
  const movementGateAt = server.indexOf("local sampleMovement = now < lastMovementAt");
  assert.ok(loopStart > 0 && sampleAt > loopStart && movementGateAt > loopStart, "blink sampler must live in the 500ms loop");
  const sampleBlock = server.slice(sampleAt - 200, sampleAt);
  assert.doesNotMatch(sampleBlock, /if sampleMovement/, "blink must not be throttled to the 1s movement sample");
}
// A return must be distinguishable from a jump, and the window must hold a launch-player round trip
// (15 x 200ms at the victim, ~3.3s).
{
  const num = (key) => Number(server.match(new RegExp(`\\b${key} = ([\\d.]+),`))[1]);
  assert.ok(num("blinkReturnRadius") < num("blinkMinJump"), "blinkReturnRadius must stay below blinkMinJump");
  assert.ok(num("blinkWindowMs") >= 3500, "the blink window must hold a launch-player round trip");
  assert.ok(num("blinkStrikes") >= 2, "one blink alone must never ban");
  // Above a boosted sprint (7.1m/s x the 1.49 multiplier cap), below the 15m/s SpeedHack ceiling.
  assert.ok(num("fastRunMinRate") > 7.1 * 1.49 && num("fastRunMinRate") < 15, "fastRunMinRate out of band");
  assert.ok(num("fastRunStrikes") >= 3, "fast run needs a sustained series");
  // The lower band starts where the client lane's on-foot ceiling does, never below a real sprint.
  assert.ok(num("fastRunLowRate") >= 9.5 && num("fastRunLowRate") < num("fastRunMinRate"), "fastRunLowRate out of band");
  assert.ok(num("fastRunWitnessMs") >= 300000, "a drug effect lasts minutes; the witness must outlive it");
  assert.ok(num("attachStrikes") >= 2, "one attached prop alone must never ban");
}
assert.match(server, /local fastRunCandidate = noClipStableOnFoot\s*and not \(fallVelocityObserved or descentVelocityInconclusive\)\s*and horizontalDistance \/ elapsed >= serverLaneState\.fastRunLowRate\s*and activeFor\(src, 'AntiReplicatedFastRun', now\)\s*and \(horizontalDistance \/ elapsed >= serverLaneState\.fastRunMinRate\s*or not WailsSessionSecurityPrivate\.clientSprintWitnessRecent\(\s*src, serverLaneState\.fastRunWitnessMs\s*\)\)\s*and serverLaneState\.fastRunUnexplained\(current\.ped\)/,
  "the lower band only applies without a recent sprint witness; the upper band never looks at one");
assert.match(server, /or horizontalNoClipCandidate\s*or fastRunCandidate/, "a fast run spends a movement grant like every other movement candidate");
assert.match(server, /if not granted and fastRunCandidate then\s*local confirmed = strikeState\(serverMovementStrikes, src, 'fast-run',[\s\S]{0,400}ban\(src, 'AntiReplicatedFastRun'[\s\S]{0,300}elseif not granted and serverMovementStrikes\[src\] then\s*serverMovementStrikes\[src\]\['fast-run'\] = nil/,
  "the fast-run series must reset on any sample that is not one");
// Slow noclip (part of the NoClip switch since 2026-10-07, formerly AntiSlowNoClip). Flag every
// sample, ban on the second consecutive one (owner: never slower than
// ~2s). The window must hold two samples at the slowest 1150ms cadence, and the signal must be the
// replicated frozen/collision state: the removed drift lane judged displacement against replicated
// speed alone and banned clean players.
{
  const num = (key) => Number(server.match(new RegExp(`\\b${key} = ([\\d.]+),`))[1]);
  const cadence = server.match(/nextMovementDelayMs = math\.random\((\d+), (\d+)\)/);
  assert.ok(cadence, "movement cadence not found");
  const slowestSample = Number(cadence[2]);
  assert.equal(num("slowNoClipStrikes"), 2, "slow noclip bans on the second flag");
  assert.ok(num("slowNoClipWindowMs") > 2 * slowestSample, "the window must hold two samples at the slowest cadence");
  assert.ok(num("slowNoClipWindowMs") <= 3 * slowestSample, "the window must not reach a third sample");
  assert.ok(num("slowNoClipMinRate") >= 2, "slow noclip starts at 2m/s");
  assert.ok(num("slowNoClipMinRate") < num("fastRunLowRate"), "slow noclip must cover the band below every rate lane");
}
assert.match(server, /local slowNoClipSignal = nil\s*if slowNoClipActive and noClipStableOnFoot and not fallVelocityObserved\s*and movementRate >= serverLaneState\.slowNoClipMinRate\s*then\s*slowNoClipSignal = serverLaneState\.slowNoClipSignal\(current\.ped\)\s*if slowNoClipSignal and \(not serverLaneState\.fastRunUnexplained\(current\.ped\)\s*or WailsSessionSecurityPrivate\.clientMovementWitnessRecent\(\s*src, serverLaneState\.slowNoClipWitnessMs, current\.position\s*\)\)/,
  "slow noclip needs the replicated signal, no gravity, no attachment/ragdoll/vehicle and no recent movement witness");
assert.match(server, /or fastRunCandidate or slowNoClipCandidate/, "a server movement grant excuses slow noclip");
assert.match(server, /if not granted and slowNoClipCandidate then\s*local confirmed = strikeState\(serverMovementStrikes, src, 'slow-noclip',[\s\S]{0,400}ban\(src, 'NoClip'[\s\S]{0,600}elseif not granted and serverMovementStrikes\[src\] then\s*serverMovementStrikes\[src\]\['slow-noclip'\] = nil/,
  "the slow-noclip flags must be consecutive");
assert.match(server, /or healthTelemetryActive\s*or slowNoClipActive/, "the movement sample must run for slow noclip alone");
// The client never deletes a monitor-owned vehicle: txAdmin's server-side spawns are attributed to
// monitor on the client too. Deletion happens only on the server after creator confirmation.
{
  const monitorBranch = client.slice(client.indexOf("if firstObservedVehicle and monitorOn"),
    client.indexOf("state.magnetoAirborneStreaks = airborneStreaks"));
  assert.ok(monitorBranch.length > 0, "monitor vehicle branch not found");
  assert.doesNotMatch(monitorBranch, /deleteVehicle|DeleteEntity|DeleteVehicle/, "the client must never delete a monitor-owned vehicle");
}
assert.match(server, /AddEventHandler\('entityRemoved', function\(entity\)\s*if entity and entity ~= 0 then pcall\(WailsSessionSecurityPrivate\.forgetEntityCreator, entity\) end/,
  "creator records must be dropped when their entity is removed");
assert.match(server, /local recordCreator = enabled\('AntiSpawnIsolatedVehicles'\) or enabled\('AntiMonitorInjection'\)\s*or enabled\('AntiAttachToPlayer'\)/);
assert.match(server, /Wait\(serverLaneState\.attachScanMs\)\s*local scanOk, scanError = pcall\(serverLaneState\.scanAttachedToPlayers, GetGameTimer\(\)\)/);
assert.match(server, /if weaponSpoofActive and not \(judgedOk and spawnerBanned == true\) then\s*pcall\(WailsSessionSecurityPrivate\.judgeWeaponSpoof, src, mismatch, serverOnFoot, serverAlive\)/);
assert.match(server, /if \(heldWeaponActive or weaponSpoofActive\)\s*and heldRecord\.connectionEpoch == WailsSessionSecurityPrivate\.connectionEpochs\[src\]/);
assert.match(server, /Wait\(serverLaneState\.clipScanMs\)\s*local scanOk, scanError = pcall\(serverLaneState\.scanPedClipping, GetGameTimer\(\)\)/,
  "the ped clipping scan must run on its own thread");
assert.match(server, /attached = not parentOk or parent ~= 0,/, "the victim history must record attachment (carry, cuff, drag)");
for (const key of ["blink", "invisiblePos", "attachStruck", "clipJudged"]) {
  assert.match(server, new RegExp(`serverLaneState\\.${key}\\[src\\] = nil`), `${key} must be cleared when a player drops`);
  assert.match(server, new RegExp(`serverLaneState\\.${key} = \\{\\}`), `${key} must be cleared on a policy revision`);
}
// The kick-from-vehicle logger is a DevMode measurement: only under DEV, and it can never judge.
assert.match(server, /if DEV then\s*local jackOk, jackError = pcall\(serverLaneState\.logRemoteJack, src, ped, now\)/);
{
  const start = server.indexOf("function serverLaneState.logRemoteJack(src, ped, now)");
  const body = server.slice(start, server.indexOf("\n    end\n", server.indexOf("lane.jackSeats[src] = drivenVehicle", start)));
  assert.doesNotMatch(body, /\bban\(|reportAndBanPlayer|CancelEvent|strikeState/, "the jack logger must only log");
}
// A remote train is cancelled and logged and returns before any strike is scheduled.
assert.match(server, /isTrain and 'train' or 'entity'[\s\S]{0,200}if isTrain then return true end\s*local pending = lane\.remoteSpawnPending\[sender\]/);
// The sprint witness only comes from the three multiplier natives and is never a grant.
assert.match(server, /elseif nativeName == 'SetRunSprintMultiplierForPlayer' or nativeName == 'SetSwimMultiplierForPlayer'\s*or nativeName == 'SetPedMoveRateOverride'\s*then[\s\S]{0,200}recordClientSprintWitness\(src, originResource\)\s*elseif/);
// The blink excuse reads the witness without spending it; the Teleport lane keeps the single use.
{
  const recent = server.slice(server.indexOf("function WailsSessionSecurityPrivate.clientMovementWitnessRecent(target, withinMs, position)"));
  const body = recent.slice(0, recent.indexOf("\nend\n"));
  assert.doesNotMatch(body, /spent|expiresAt = nil/, "the recency check must never consume a witness");
  assert.match(server, /state\.resource = type\(originResource\) == 'string' and originResource:sub\(1, 128\) or nil\s*state\.recordedAt = now/);
}
// entityCreating runs after the create was accepted, so the current owner may already be the player
// a menu attached its spawn to. Creator records and remote-spawn judgement use the first owner only.
{
  const start = server.indexOf("AddEventHandler('entityCreating', function(entity)");
  const block = server.slice(start, server.indexOf("local isPed = entityType == 1", start));
  assert.match(block, /local creator = firstOk and validPlayer\(firstOwner\) or nil\s*if creator then/);
  assert.match(block, /recordEntityCreator\(entity, creator, entityType\)/);
  assert.match(block, /judgeRemoteSpawn\(entity, creator, entityType, creatorPopulation\)/);
  assert.doesNotMatch(block, /recordEntityCreator\(entity, sender|judgeRemoteSpawn\(entity, sender/,
    "the migrated-to owner must never be recorded as the creator");
}

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(program));
if (status !== lua.LUA_OK) {
  throw new Error(`server lane vector failed: ${to_jsstring(lua.lua_tostring(L, -1))}`);
}
const caseCount = lua.lua_tonumber(L, -1);
assert.ok(caseCount >= 50, `expected at least 50 cases, ran ${caseCount}`);
for (const [label, original, mutated] of [
  ["V183 can judge dead peds", "local unexplained = alive and signal", "local unexplained = signal"],
  ["a switched ped inherits a confirmation", "if state.subject ~= subject then", "if false then"],
  ["an infinite weapon modifier is a verdict", "weapon > lane.damageModifierCeiling and weapon < math.huge", "weapon > lane.damageModifierCeiling"],
  ["the melee modifier is not read", "(melee ~= nil and melee > lane.damageModifierCeiling and melee < math.huge)", "false"],
]) {
  assert.ok(program.includes(original), `replicated-state mutation anchor missing: ${label}`);
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  const changed = program.replace(original, mutated);
  assert.equal(lauxlib.luaL_loadstring(vm, to_luastring(changed)), lua.LUA_OK);
  assert.notEqual(lua.lua_pcall(vm, 0, 0, 0), lua.LUA_OK, `replicated-state mutation survived: ${label}`);
  lua.lua_close(vm);
}
console.log(`Server replicated-state and foreign-entity lanes (real Lua VM): PASS (${caseCount} cases)`);
