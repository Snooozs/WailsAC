// Legacy noclip check (client.lua, noClipLegacy late half): a teleport by an integrated script restarts its
// baselines instead of counting as noclip. Crimelife 2026-12-02: core moved a player with SetEntityCoordsNoOffset,
// the next sample measured the jump from the old safe position and two such teleports in 10 s kicked him (V31).
// ObserveInstalledAction stamps the target of an integrated movement native (after the marker and provenance
// checks); a sample within 5 s and 12 m (horizontal) of that target consumes the stamp once and resets the check.
// The same stamps keep the client teleport report V67 quiet for an announced jump, and Wails' own V13/V14
// reset leaves a stamp only V67 may use (2026-12-03, first unexplained teleport bans).
// Runs the shipped blocks in a real Lua VM. Static/fengari only: nothing here is a live client result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function extract(source, start, end, label) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return source.slice(first, last + end.length);
}
function between(source, start, endLine, label) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label})`);
  const last = source.indexOf(endLine, first);
  assert.ok(last > first, `missing end (${label})`);
  return source.slice(first, last + endLine.length);
}

const stampFns = between(
  client,
  "    function Trusted.noteInstalledMovement(",
  "    function Trusted.managedObservationResource",
  "stamp helpers",
).replace(/    function Trusted\.managedObservationResource$/, "");
const rebaseHandler = extract(client, "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.movementRebase)", "\nend)", "server rebase handler");
const variantSettle = between(client, "    local function universalTeleportSettling(", "\n    end\n", "V13/V14 settle");
const variantSite = between(
  client,
  "        if universalTeleportSettling(ped, coords, now, height) then",
  "        else\n            state.safeCoords = coords\n        end\n",
  "V13/V14 call site",
);
// V67 (legacyMain): a jump to an announced target, a server hint or Wails' own V13/V14 reset is no teleport.
const teleportSite = between(
  client,
  "                            local announced = Trusted.installedMovementRebase(",
  "                            teleportContinuityState('write', state, {\n",
  "V67 call site",
).replace(/                            teleportContinuityState\('write', state, \{\n$/, "");
assert.match(client, /privatePinnedNative\('SetEntityCoords'\)\(ped, state\.safeCoords\.x, state\.safeCoords\.y, state\.safeCoords\.z, false, false, false, false\)\n\s*Trusted\.noteOwnMovementReset\(state\.safeCoords, now, ped\)\n/);
const constants = extract(client, "    Trusted.INSTALLED_MOVEMENT_REBASE_MS = 5000", "Trusted.INSTALLED_MOVEMENT_RADIUS = 12.0", "constants");
const strike = between(client, "    local function legacyNcStrike(name, threshold, windowMs, reason)", "\n    end\n", "strike");
const reset = between(client, "    local function resetLegacyNc()", "\n    end\n", "reset");
const movement = between(client, "    local function legitimateLegacyMovement(", "\n    end\n", "movement");
const check = between(client, "        local function legacyNoClipCheck()", "\n        end\n", "check");
const confirmWindow = client.match(/local LEGACY_NC_CONFIRM_WINDOW_MS = (\d+)/)[1];

// The export stamps only after the integration marker and the provenance check, and only for movement natives.
const exportBody = extract(client, "Trusted.registerInstalledActionExport, 'ObserveInstalledAction'", "if action == 'movement' then Trusted.noteInstalledMovement(", "export");
assert.ok(exportBody.indexOf("unmanaged == true and Trusted.ProvenanceCheckedObservationNatives[nativeName] == true") > 0);
assert.ok(exportBody.indexOf("if not markerOk or marker ~= '6' then return false end") > 0);
assert.ok(exportBody.indexOf("resourceState ~= 'started'") > 0);

function program(parts) {
  return `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end
local vmeta = {}
vmeta.__sub = function(a, b) return setmetatable({ x = a.x - b.x, y = a.y - b.y, z = a.z - b.z }, vmeta) end
vmeta.__len = function(v) return math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) end
local function vec(x, y, z) return setmetatable({ x = x, y = y, z = z }, vmeta) end
local trustedSessionState = {}
local function LPH_ATTRIBUTES() end
local function PRESET() end
local FAST = false
local Trusted = { type = type, math = math, pcall = pcall, table = table }
local world, bans = {}, {}
local state, PN = {}, { HasCollisionLoadedAroundEntity = function() return world.collision end }
local sessionToken, rebase = 'current', nil
local AUTHORITATIVE_CLIENT_EVENTS = { movementRebase = 'test-rebase' }
local function internalRegisterNetEvent() end
local function internalAddEventHandler(_, handler) rebase = handler end
local function isAuthoritativeServerEvent() return world.authoritative end
local protectedDynamicFunctions = {
    PlayerPedId = function() return 1 end,
    NetworkGetNetworkIdFromEntity = function() return 91 end,
}
local LEGACY_NC_CONFIRM_WINDOW_MS = ${confirmWindow}
local legacyNc = { counters = {}, counterTimes = {}, warns = 0, suspectA = 0, lastSampleAt = 0, lastWarnTime = 0 }
local function trustedBanPlayer(name, reason) bans[#bans + 1] = reason end
local defaults = {
    PlayerPedId = 1, DoesEntityExist = true, PlayerId = 7, IsPedDeadOrDying = false, IsPedInAnyVehicle = false,
    GetVehiclePedIsIn = 0, IsPedOnFoot = true, IsPedFalling = false, IsPedRagdoll = false,
    IsPedRunningRagdollTask = false, IsPedClimbing = false, IsPedJumping = false, IsPedOnVehicle = false,
    IsEntityAttached = false, GetVehiclePedIsEntering = 0, GetPedType = 0, IsCutscenePlaying = false,
    IsPlayerSwitchInProgress = false, IsPedSwimming = false, IsPedSwimmingUnderWater = false,
    IsEntityInWater = false, IsEntityInAir = false, IsPedWalking = true, IsPedRunning = false,
    IsPedVaulting = false, IsPedGettingUp = false, IsPedInParachuteFreeFall = false, GetEntityAttachedTo = 0,
    IsEntityPositionFrozen = false, GetEntityCollisionDisabled = false, GetIsTaskActive = false,
    GetPedConfigFlag = false, CanPedRagdoll = true, GetClosestVehicle = 0,
}
local function legacyNcNative(name, fallback, ...)
    if name == 'GetGameTimer' then return world.clock end
    if name == 'GetEntityCoords' then return world.pos end
    if name == 'GetEntitySpeed' then return world.speed end
    if name == 'GetEntityHeightAboveGround' then return world.height end
    local value = defaults[name]
    if value == nil then return fallback end
    return value
end
local function privatePinnedNative(name)
    if name == 'GetGameTimer' then return function() return world.clock end end
    if name == 'SetEntityCoords' then
        return function(_, x, y, z) world.resets[#world.resets + 1] = vec(x, y, z) end
    end
    assert(name == 'GetGroundZFor_3dCoord', name)
    return function(x, y, z) return true, z - world.height end
end
${parts.constants}
${parts.stampFns}
${parts.rebaseHandler}
${parts.variantSettle}
local function universalStep(ped, coords, now, height, universalAnomaly)
${parts.variantSite}
end
${parts.strike}
${parts.reset}
${parts.movement}
${parts.check}
local reports = {}
local function report(name, reason) reports[#reports + 1] = reason end
local function teleportSample(ped, fromPos, toPos, at)
    local teleportState = { valid = fromPos ~= nil, x = fromPos and fromPos.x, y = fromPos and fromPos.y,
        z = fromPos and fromPos.z, at = at - 1500, speed = 0.0 }
    local previousFinite = fromPos ~= nil
    local coords, currentCoords, movementNow = toPos, { x = toPos.x, y = toPos.y, z = toPos.z }, at
    local movementSpeed, inVehicle = 0.0, false
${parts.teleportSite}
end

local function fresh()
    world = { clock = 100000, pos = vec(0, 0, 30), speed = 1.2, height = 1.0, resets = {} }
    trustedSessionState.installedMovement = nil
    trustedSessionState.movementRebaseSequence = nil
    state = {}
    bans = {}
    resetLegacyNc()
    legacyNc.ped = 0
end
-- a sample every 1.5 s, walking on the ground
local function walk(n)
    for _ = 1, n do
        world.clock = world.clock + 1500
        world.pos = vec(world.pos.x + 1.5, world.pos.y, world.pos.z)
        world.height = 1.0
        legacyNoClipCheck()
    end
end
-- a script teleport to (x, y): the export stamps the target, the ped lands slightly above the ground
local function teleport(x, y, stamp, landX, landY)
    if stamp then Trusted.noteInstalledMovement({ x = x, y = y, z = 30 }, world.clock, 1, stamp == 'server') end
    world.clock = world.clock + 1500
    world.pos = vec(landX or x, landY or y, 31)
    world.height = 2.0
    legacyNoClipCheck()
end
local V31 = 'Player tried to use noclip (V31)'

fresh() walk(3)
teleport(300, 0, false) walk(1) teleport(600, 0, false) walk(1)
check('two unexplained teleports in ten seconds kick (the live case)', bans[1], V31)

fresh() walk(3)
teleport(300, 0, true) walk(1) teleport(600, 0, true) walk(1)
check('two script teleports never kick', #bans, 0)
fresh() walk(3)
teleport(300, 0, 'server') walk(2) teleport(600, 0, 'server') walk(1)
check('two server teleports 4.5 seconds apart do not add a strike', #bans, 0)

-- gaps of 3, 4.5, 6, 7.5 and 9 s between two teleports: inside the 10 s V31 window and past the 3 s settle
for gap = 1, 5 do
    for _, origin in ipairs({ 'client', 'server' }) do
        fresh() walk(3)
        teleport(300, 0, origin) walk(gap) teleport(600, 0, origin) walk(1)
        check(origin .. ' teleports ' .. (gap + 1) * 1.5 .. ' s apart never kick', #bans, 0)
    end
    fresh() walk(3)
    teleport(300, 0, false) walk(gap) teleport(600, 0, false) walk(1)
    check('unexplained teleports ' .. (gap + 1) * 1.5 .. ' s apart still kick', bans[1], V31)
end

-- txAdmin and server natives: the hint can reach the client before the faded jump
local function slowTeleport(x, y)
    Trusted.noteInstalledMovement({ x = x, y = y, z = 30 }, world.clock, 1, true)
    world.clock = world.clock + 1500
    legacyNoClipCheck()
    world.clock = world.clock + 1500
    world.pos = vec(x, y, 31)
    world.height = 2.0
    legacyNoClipCheck()
end
fresh() walk(3)
slowTeleport(300, 0) walk(1) slowTeleport(600, 0) walk(1)
check('a server hint waits for the jump that follows it', #bans, 0)
fresh() walk(3)
teleport(300, 0, false)
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock, 1, true)
walk(1) teleport(600, 0, false) walk(1)
check('a server hint after the landing sample never rebases a standing ped', bans[1], V31)

fresh() walk(3)
for index = 1, 6 do teleport(300 * index, 0, true) walk(1) end
check('a chain of script teleports never kicks', #bans, 0)

fresh() walk(3)
teleport(300, 0, true, 300, 400) walk(1) teleport(600, 0, true, 600, 800) walk(1)
check('landing far from the announced target is still judged', bans[1], V31)

fresh() walk(3)
teleport(300, 0, true, 305, 8) walk(1) teleport(600, 0, true, 595, -9) walk(1)
check('landing within twelve metres of the target is the teleport', #bans, 0)

fresh() walk(3)
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock - 5600, 1)
teleport(300, 0, false) walk(1)
teleport(600, 0, false) walk(1)
check('stale stamp: both jumps count', bans[1], V31)

fresh()
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock, 1)
check('a fresh stamp near the ped rebases', Trusted.installedMovementRebase(vec(305, 3, 31), world.clock + 1500, 1, 'legacy'), true)
check('a stamp is used once in a lane', Trusted.installedMovementRebase(vec(305, 3, 31), world.clock + 1600, 1, 'legacy'), false)
check('the same stamp is available independently to variants', Trusted.installedMovementRebase(vec(300, 0, 900), world.clock + 1600, 1, 'variants'), true)
check('the variants lane consumes its copy once', Trusted.installedMovementRebase(vec(300, 0, 900), world.clock + 1700, 1, 'variants'), false)

fresh()
local landing, origin = vec(300, 0, 50), vec(0, 0, 30)
local function airborneAt(ped, at, delta, height)
    return universalTeleportSettling(ped, at, world.clock + delta, height or 10)
end
state.lastCoords, state.safeCoords, state.universalWarns = origin, origin, 2
world.collision, world.authoritative = true, false
rebase('current', 1, 91, 300, 0, 50)
check('local delivery cannot set a server rebase', airborneAt(1, landing, 0), false)
world.authoritative = true
rebase('old', 1, 91, 300, 0, 50)
check('another session cannot set a rebase', airborneAt(1, landing, 0), false)
rebase('current', 1, 92, 300, 0, 50)
check('wrong ped network ID cannot set a rebase', airborneAt(1, landing, 0), false)
rebase('current', 2, 91, 300, 0, 50)
state.lastCoords = landing
check('an unchanged position cannot use a server waypoint hint', airborneAt(1, landing, 0), false)
state.lastCoords = origin
check('respawned ped cannot use a previous ped mark', airborneAt(2, landing, 0), false)
check('above-ground arrival settles even with loaded collision', airborneAt(1, landing, 0), true)
check('stale safe position discarded', state.safeCoords, nil)
check('old anomaly flags cleared', state.universalWarns, 0)
check('settle persists briefly', airborneAt(1, landing, 2000), true)
rebase('current', 2, 91, 300, 0, 50)
check('expiry and replay do not extend settle', airborneAt(1, landing, 3000), false)
rebase('current', 3, 91, 300, 0, 50)
check('fresh server mark can settle again', airborneAt(1, landing, 0), true)
check('loaded ground ends settling', airborneAt(1, landing, 1000, 1), false)
rebase('current', 4, 91, 300, 0, 50)
check('a new genuine movement may settle', airborneAt(1, landing, 0), true)
check('leaving the destination ends settling', airborneAt(1, vec(318, 0, 50), 1000), false)

-- the V13/V14 call site: a confirmed arrival drops the old reset position, everything else is judged
local function v1315(coords, height, anomaly, collision)
    world.clock = world.clock + 1500
    world.collision = collision ~= false
    universalStep(1, coords, world.clock, height, anomaly)
    state.lastCoords = coords
end
local function v1315Fresh()
    fresh()
    world.authoritative = true
    state = { universalWarns = 0 }
    v1315(vec(0, 0, 30), 1.0, false)
    v1315(vec(1, 0, 30), 1.0, false)
end
local up = vec(300, 0, 60)
v1315Fresh()
v1315(up, 30, true) v1315(up, 30, true)
check('an unconfirmed jump is pulled back to the last ground position', #world.resets, 2)
check('the pull-back target is the old ground position', world.resets[1].x, 1)
v1315(up, 30, true)
check('the third unconfirmed anomaly is V13', bans[1], 'Player tried to use noclip (V13)')

v1315Fresh()
rebase('current', 10, 91, 300, 0, 60)
v1315(up, 30, true) v1315(up, 30, true)
check('a confirmed arrival is never pulled back to the old position', #world.resets, 0)
check('no flag while the arrival settles', state.universalWarns, 0)
v1315(up, 30, true) v1315(up, 30, true) v1315(up, 30, true)
check('after the settle window the samples are judged again', bans[1], 'Player tried to use noclip (V14)')
check('without a ground position there is nothing to pull back to', #world.resets, 0)

v1315Fresh()
rebase('current', 11, 91, 300, 0, 31)
v1315(vec(300, 0, 31), 1.0, false)
check('landing on loaded ground stores the new reset position', state.safeCoords and state.safeCoords.x, 300)
v1315(up, 30, true) v1315(up, 30, true)
check('a later anomaly at the target uses the new ground position', world.resets[1] and world.resets[1].x, 300)

v1315Fresh()
rebase('current', 12, 91, 300, 0, 60)
world.authoritative = false
rebase('current', 13, 91, 900, 0, 60)
world.authoritative = true
v1315(vec(900, 0, 60), 30, true) v1315(vec(900, 0, 60), 30, true)
check('a forged hint does not settle its destination', #world.resets, 2)

-- V67: Wails' own V13/V14 reset, script teleports and server hints are no teleport report
local V67 = 'Player tried to teleport (V67)'
v1315Fresh()
v1315(up, 30, true)
check('the reset leaves a stamp for the teleport lane only', Trusted.installedMovementRebase(vec(1, 0, 30), world.clock, 1, 'legacy'), false)
check('V13/V14 never settle on their own reset', Trusted.installedMovementRebase(vec(1, 0, 30), world.clock, 1, 'variants'), false)
reports = {}
teleportSample(1, up, vec(1, 0, 30), world.clock + 1000)
check('the jump back from an own reset is no V67', #reports, 0)
teleportSample(1, up, vec(1, 0, 30), world.clock + 1100)
check('an own reset excuses one jump only', reports[1], V67)
v1315Fresh()
v1315(up, 30, true)
reports = {}
teleportSample(1, up, vec(200, 0, 30), world.clock + 1000)
check('landing somewhere else after a reset is still V67', reports[1], V67)
v1315Fresh()
v1315(up, 30, true)
reports = {}
teleportSample(2, up, vec(1, 0, 30), world.clock + 1000)
check('a new ped cannot use the reset of the old one', reports[1], V67)

fresh() reports = {}
teleportSample(1, vec(0, 0, 30), vec(300, 0, 31), world.clock)
check('an unannounced jump is V67', reports[1], V67)
fresh() reports = {}
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock, 1)
teleportSample(1, vec(0, 0, 30), vec(305, 4, 31), world.clock + 200)
check('a script teleport to its announced target is no V67', #reports, 0)
fresh() reports = {}
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock, 1)
teleportSample(1, vec(0, 0, 30), vec(300, 300, 31), world.clock + 200)
check('landing far from the announced target is V67', reports[1], V67)
fresh() reports = {}
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock - 5600, 1)
teleportSample(1, vec(0, 0, 30), vec(300, 0, 31), world.clock)
check('a stale announcement is V67', reports[1], V67)
fresh() reports = {}
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock, 1, true)
teleportSample(1, vec(300, 0, 31), vec(300, 0, 31), world.clock + 200)
teleportSample(1, vec(0, 0, 30), vec(300, 0, 31), world.clock + 1700)
check('a server hint waits for the jump and then excuses it', #reports, 0)
fresh() reports = {}
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock, 1)
teleportSample(1, vec(0, 0, 30), vec(300, 0, 31), world.clock + 200)
check('the legacy lane keeps its own copy of the announcement', Trusted.installedMovementRebase(vec(300, 0, 31), world.clock + 300, 1, 'legacy'), true)

return cases
`;
}

function run(parts) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  if (lauxlib.luaL_loadstring(L, to_luastring(program(parts))) !== lua.LUA_OK) {
    throw new Error(`compile: ${to_jsstring(lua.lua_tostring(L, -1))}`);
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  return lua.lua_tonumber(L, -1);
}

const parts = { constants, stampFns, rebaseHandler, variantSettle, variantSite, strike, reset, movement, check, teleportSite };
const cases = run(parts);

const mutations = [
  [
    "no rebase in the check",
    "check",
    (s) => s.replace(/elseif Trusted\.installedMovementRebase\([\s\S]*?\) then/, "elseif false then"),
  ],
  ["no radius", "stampFns", (s) => s.replace("dx * dx + dy * dy <= radiusSquared", "true")],
  ["no age limit", "stampFns", (s) => s.replace("> Trusted.INSTALLED_MOVEMENT_REBASE_MS", "> 1e12")],
  ["stamp reused", "stampFns", (s) => s.replace("stamp[lane] = true", "")],
  ["same position accepted", "stampFns", (s) => s.replace("(not stamp.server or (previous and jx * jx + jy * jy + jz * jz > 25.0))", "true")],
  ["V67 ignores announcements", "teleportSite", (s) => s.replace("previousFinite and not announced then", "previousFinite then")],
  ["the own reset is open to every lane", "stampFns", (s) => s.replace("        stamp.legacy = true\n        stamp.variants = true\n", "")],
  ["the reset leaves no stamp", "variantSite", (s) => s.replace("Trusted.noteOwnMovementReset(state.safeCoords, now, ped)", "")],
  ["forged server origin", "rebaseHandler", (s) => s.replace("not isAuthoritativeServerEvent('movement-rebase') or ", "")],
  ["replayed server event accepted", "rebaseHandler", (s) => s.replace("sequence <= (trustedSessionState.movementRebaseSequence or 0) or ", "")],
  ["unbounded V13/V14 settle", "variantSettle", (s) => s.replace(">= 3000", ">= 30000")],
  ["settle keeps the stale reset position", "variantSettle", (s) => s.replace("            state.safeCoords = nil\n", "")],
  ["the call site ignores the settle", "variantSite", (s) => s.replace("if universalTeleportSettling(ped, coords, now, height) then", "if false then")],
  ["a respawned ped uses an old hint", "stampFns", (s) => s.replace("and stamp.ped == ped then", "then")],
];
let caught = 0;
for (const [name, key, mutate] of mutations) {
  const mutated = mutate(parts[key]);
  assert.notEqual(mutated, parts[key], `mutation anchor missing: ${name}`);
  assert.throws(() => run({ ...parts, [key]: mutated }), undefined, `mutation survived: ${name}`);
  caught += 1;
}
console.log(`Script teleport rebase of the legacy noclip check (real Lua VM): PASS (${cases} cases, ${caught} mutations caught)`);
