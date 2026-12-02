// Legacy noclip check (client.lua, noClipLegacy late half): a teleport by an integrated script restarts its
// baselines instead of counting as noclip. Crimelife 2026-12-02: core moved a player with SetEntityCoordsNoOffset,
// the next sample measured the jump from the old safe position and two such teleports in 10 s kicked him (V31).
// ObserveInstalledAction stamps the target of an integrated movement native (after the marker and provenance
// checks); a sample within 5 s and 12 m (horizontal) of that target consumes the stamp once and resets the check.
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

const stampFns = extract(
  client,
  "    function Trusted.noteInstalledMovement(detail, now)",
  "        stamp.used = true\n        return true\n    end",
  "stamp helpers",
);
const constants = extract(client, "    Trusted.INSTALLED_MOVEMENT_REBASE_MS = 5000", "Trusted.INSTALLED_MOVEMENT_RADIUS = 12.0", "constants");
const strike = between(client, "    local function legacyNcStrike(name, threshold, windowMs, reason)", "\n    end\n", "strike");
const reset = between(client, "    local function resetLegacyNc()", "\n    end\n", "reset");
const movement = between(client, "    local function legitimateLegacyMovement(", "\n    end\n", "movement");
const check = between(client, "        local function legacyNoClipCheck()", "\n        end\n", "check");
const confirmWindow = client.match(/local LEGACY_NC_CONFIRM_WINDOW_MS = (\d+)/)[1];

// The export stamps only after the integration marker and the provenance check, and only for movement natives.
const exportBody = extract(client, "Trusted.registerInstalledActionExport, 'ObserveInstalledAction'", "if action == 'movement' then Trusted.noteInstalledMovement(detail, now) end", "export");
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
local Trusted = { type = type, math = math, pcall = pcall }
local world, bans = {}, {}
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
    assert(name == 'GetGroundZFor_3dCoord', name)
    return function(x, y, z) return true, z - world.height end
end
${parts.constants}
${parts.stampFns}
${parts.strike}
${parts.reset}
${parts.movement}
${parts.check}

local function fresh()
    world = { clock = 100000, pos = vec(0, 0, 30), speed = 1.2, height = 1.0 }
    trustedSessionState.installedMovement = nil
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
    if stamp then Trusted.noteInstalledMovement({ x = x, y = y, z = 30 }, world.clock) end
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
for index = 1, 6 do teleport(300 * index, 0, true) walk(1) end
check('a chain of script teleports never kicks', #bans, 0)

fresh() walk(3)
teleport(300, 0, true, 300, 400) walk(1) teleport(600, 0, true, 600, 800) walk(1)
check('landing far from the announced target is still judged', bans[1], V31)

fresh() walk(3)
teleport(300, 0, true, 305, 8) walk(1) teleport(600, 0, true, 595, -9) walk(1)
check('landing within twelve metres of the target is the teleport', #bans, 0)

fresh() walk(3)
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock - 5600)
teleport(300, 0, false) walk(1)
teleport(600, 0, false) walk(1)
check('stale stamp: both jumps count', bans[1], V31)

fresh()
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock)
check('a fresh stamp near the ped rebases', Trusted.installedMovementRebase(vec(305, 3, 31), world.clock + 1500), true)
check('a stamp is used once', Trusted.installedMovementRebase(vec(305, 3, 31), world.clock + 1600), false)
Trusted.noteInstalledMovement({ x = 300, y = 0, z = 30 }, world.clock)
check('height is not part of the match', Trusted.installedMovementRebase(vec(300, 0, 900), world.clock + 100), true)
check('no stamp, no rebase', (function() trustedSessionState.installedMovement = nil return Trusted.installedMovementRebase(vec(0, 0, 0), world.clock) end)(), false)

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

const parts = { constants, stampFns, strike, reset, movement, check };
const cases = run(parts);

const mutations = [
  [
    "no rebase in the check",
    "check",
    (s) => s.replace("elseif Trusted.installedMovementRebase(coords, legacyNcNative('GetGameTimer', 0)) then", "elseif false then"),
  ],
  ["no radius", "stampFns", (s) => s.replace("if dx * dx + dy * dy > Trusted.INSTALLED_MOVEMENT_RADIUS * Trusted.INSTALLED_MOVEMENT_RADIUS then", "if false then")],
  ["no age limit", "stampFns", (s) => s.replace("> Trusted.INSTALLED_MOVEMENT_REBASE_MS then return false end", "> 1e12 then return false end")],
  ["stamp reused", "stampFns", (s) => s.replace("or stamp.used or", "or")],
];
let caught = 0;
for (const [name, key, mutate] of mutations) {
  const mutated = mutate(parts[key]);
  assert.notEqual(mutated, parts[key], `mutation anchor missing: ${name}`);
  assert.throws(() => run({ ...parts, [key]: mutated }), undefined, `mutation survived: ${name}`);
  caught += 1;
}
console.log(`Script teleport rebase of the legacy noclip check (real Lua VM): PASS (${cases} cases, ${caught} mutations caught)`);
