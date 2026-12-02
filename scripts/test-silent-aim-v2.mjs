// SilentAimV2 (client.lua, legacy suite): a bullet hit on a player counts as unexplained when the crosshair was
// on neither the victim nor its vehicle at the shot (300 ms before the hit) or at the hit, and no lock-on held
// it; 6 unexplained of the last 8 judged hits within 30 s report V297. Fail-open: no fresh own shot, a shotgun,
// close range, ragdoll, drive-by or an open weapon grant are never judged.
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

const limits = extract(client, "        silentAimV2 = {", "        },", "limits");
const recorder = extract(
  client,
  "        if enabled('SilentAimV2') then\n            local target = suite.states.silentAimTarget",
  "            while #shots > suite.silentAimV2.shotSamples do Trusted.table.remove(shots, 1) end\n        end",
  "gunshot recorder",
);
const judge = extract(
  client,
  "            if silentAimV2 and not hasGrant('weapon') then",
  "            if not (antiKill or aimlessHits or wallHits) then return end",
  "damage judge",
);
// The judge sits after the bullet-only and on-foot filters of the damage branch, which it shares.
const damageBranch = extract(client, "if eventName == 'CEventNetworkEntityDamage' then", "if silentAimV2 and not hasGrant('weapon') then", "branch head");
assert.match(damageBranch, /GetWeaponDamageType', 0, weaponHash\) ~= 3/);
assert.match(damageBranch, /IsPedInAnyVehicle', false, ped, false\) == true/);
assert.match(damageBranch, /if not \(antiKill or aimlessHits or wallHits or silentAimV2\) then return end/);
// The recorder runs for every own armed shot, before the 25 ms duplicate-shot return.
const gunshot = extract(client, "Trusted.ownArmedSeenAt = gunshotAt", "local ammo = native('GetAmmoInPedWeapon'", "gunshot order");
assert.ok(gunshot.includes("if enabled('SilentAimV2') then"), "the recorder is ahead of the duplicate-shot return");

function program(limitsSource, recorderSource, judgeSource) {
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
local suite = {
${limitsSource}
    states = { silentAimTarget = { shots = {}, hits = {} } },
}
local world, reports, grant, switchOn = {}, {}, false, true
local function resetWorld()
    world = {
        clock = 100000, aimEntity = 0, aiming = true, lockOn = false, ragdoll = false, driveby = false,
        group = 'GROUP_PISTOL', shooter = vec(0, 0, 0), victimPos = vec(20, 0, 0), victimVehicle = 0,
    }
    suite.states.silentAimTarget = { shots = {}, hits = {} }
    reports = {}
    grant = false
end
local hashes = {}
local function hashOf(name) hashes[name] = hashes[name] or (#hashes + 1000 + string.len(name)) return name end
local values = {
    GetGameTimer = function() return world.clock end,
    PlayerId = function() return 7 end,
    GetWeapontypeGroup = function() return world.group end,
    GetHashKey = function(_, name) return name end,
    GetEntityCoords = function(_, entity) if entity == 1 then return world.shooter end return world.victimPos end,
    IsPedRagdoll = function() return world.ragdoll end,
    IsPedDoingDriveby = function() return world.driveby end,
    GetVehiclePedIsIn = function() return world.victimVehicle end,
    IsPlayerTargettingEntity = function(_, _, entity) return world.lockOn and entity == 2 end,
}
local function native(name, fallback, ...)
    local fn = values[name]
    if not fn then error('unexpected native ' .. name) end
    return fn(fallback, ...)
end
local function privatePinnedNative(name)
    assert(name == 'GetEntityPlayerIsFreeAimingAt', name)
    return function(playerId)
        assert(playerId == 7)
        return world.aiming, world.aimEntity
    end
end
local Trusted = { pcall = pcall, table = table, string = string, devLog = function() end, type = type }
local function enabled(name) assert(name == 'SilentAimV2') return switchOn end
local function hasGrant(action) assert(action == 'weapon') return grant end
local function report(name, reason) reports[#reports + 1] = name .. '|' .. reason return true end

local function shoot(aimEntity)
    world.aimEntity = aimEntity
    local gunshotAt = world.clock
${recorderSource}
end
local function hit()
    local ped, victim, weaponHash = 1, 2, 453432689
    local antiKill, aimlessHits, wallHits = false, false, false
    local silentAimV2 = enabled('SilentAimV2')
    repeat
${judgeSource}
    until true
end
-- one exchange: shoot with the crosshair on aimAt, the hit lands 60 ms later with the crosshair on hitAim
local function exchange(aimAt, hitAim)
    world.clock = world.clock + 400
    shoot(aimAt)
    world.clock = world.clock + 60
    world.aimEntity = hitAim or aimAt
    hit()
end

resetWorld()
for _ = 1, 12 do exchange(2) end
check('hits with the crosshair on the victim never report', #reports, 0)

resetWorld()
for _ = 1, 7 do exchange(0) end
check('seven unexplained hits wait for the full sample', #reports, 0)
exchange(0)
check('eight unexplained hits report', reports[1], 'SilentAimV2|Player tried to use silent aim (V297)')
check('the sample restarts after a report', #suite.states.silentAimTarget.hits, 0)

resetWorld()
for index = 1, 8 do exchange(index <= 5 and 0 or 2) end
check('five unexplained of eight stay below the limit', #reports, 0)
resetWorld()
for index = 1, 8 do exchange(index <= 6 and 0 or 2) end
check('six unexplained of eight report', #reports, 1)

resetWorld()
world.victimVehicle = 50
for _ = 1, 10 do exchange(50, 0) end
check('aiming at the victim vehicle at the shot explains the hit', #reports, 0)
resetWorld()
world.victimVehicle = 50
for _ = 1, 10 do exchange(0, 50) end
check('aiming at the victim vehicle at the hit explains it', #reports, 0)

resetWorld()
world.lockOn = true
for _ = 1, 10 do exchange(0) end
check('a lock-on on the victim explains the hit', #reports, 0)

resetWorld()
for _ = 1, 10 do exchange(0, 2) end
check('the crosshair on the victim at the hit explains it', #reports, 0)

resetWorld()
world.aiming = false
for _ = 1, 10 do exchange(2) end
check('not free-aiming at all is unexplained', #reports, 1)

resetWorld()
for _ = 1, 10 do
    world.clock = world.clock + 400
    shoot(0)
    world.clock = world.clock + 400
    world.aimEntity = 0
    hit()
end
check('a hit with no own shot in the last 300 ms is never judged', #suite.states.silentAimTarget.hits, 0)
check('and never reports', #reports, 0)

resetWorld()
for _ = 1, 10 do
    world.clock = world.clock + 400
    world.aimEntity = 0
    hit()
end
check('a hit without any recorded shot is never judged', #suite.states.silentAimTarget.hits, 0)

resetWorld()
world.group = 'GROUP_SHOTGUN'
for _ = 1, 10 do exchange(0) end
check('shotguns are never judged', #suite.states.silentAimTarget.hits, 0)

resetWorld()
world.victimPos = vec(4, 0, 0)
for _ = 1, 10 do exchange(0) end
check('hits closer than five metres are never judged', #suite.states.silentAimTarget.hits, 0)

resetWorld()
world.ragdoll = true
for _ = 1, 10 do exchange(0) end
check('a ragdolled shooter is never judged', #suite.states.silentAimTarget.hits, 0)

resetWorld()
world.driveby = true
for _ = 1, 10 do exchange(0) end
check('a drive-by is never judged', #suite.states.silentAimTarget.hits, 0)

resetWorld()
grant = true
for _ = 1, 10 do exchange(0) end
check('an open weapon grant is never judged', #suite.states.silentAimTarget.hits, 0)

resetWorld()
for _ = 1, 5 do exchange(0) end
world.clock = world.clock + 31000
for _ = 1, 5 do exchange(0) end
check('hits older than thirty seconds drop out', #reports, 0)

resetWorld()
switchOn = false
shoot(0)
check('the recorder is silent while the switch is off', #suite.states.silentAimTarget.shots, 0)
switchOn = true

resetWorld()
for _ = 1, 20 do world.clock = world.clock + 10 shoot(2) end
check('the shot ring stays bounded', #suite.states.silentAimTarget.shots, suite.silentAimV2.shotSamples)

return cases
`;
}

function run(limitsSource, recorderSource, judgeSource) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const chunk = program(limitsSource, recorderSource, judgeSource);
  if (lauxlib.luaL_loadstring(L, to_luastring(chunk)) !== lua.LUA_OK) {
    throw new Error(`compile: ${to_jsstring(lua.lua_tostring(L, -1))}`);
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  return lua.lua_tonumber(L, -1);
}

const cases = run(limits, recorder, judge);

const mutations = [
  ["no vehicle explanation", (j) => j.replace(" or shot.entity == victimVehicle", "")],
  ["no lock-on explanation", (j) => j.replace("native('IsPlayerTargettingEntity', false, playerId, victim) == true", "false")],
  ["no aim check at the hit", (j) => j.replace("and (aimEntity == victim or (victimVehicle ~= 0 and aimEntity == victimVehicle))", "and false")],
  ["judged without a fresh shot", (j) => j.replace("if recentShot then\n", "if judged then\n")],
  ["no distance floor", (j) => j.replace("and #(shooterCoords - victimCoords) >= limits.minDistance", "")],
  ["no shotgun exclusion", (j) => j.replace("group ~= native('GetHashKey', 0, 'GROUP_SHOTGUN')", "true")],
  ["no full sample", (j) => j.replace("#hits >= limits.hitSamples and ", "")],
  ["no age limit", (j) => j.replace("> limits.hitWindowMs then", "> 1e12 then")],
];
let caught = 0;
for (const [name, mutate] of mutations) {
  const mutated = mutate(judge);
  assert.notEqual(mutated, judge, `mutation anchor missing: ${name}`);
  assert.throws(() => run(limits, recorder, mutated), undefined, `mutation survived: ${name}`);
  caught += 1;
}
const limitMutation = limits.replace("unexplainedLimit = 6", "unexplainedLimit = 5");
assert.notEqual(limitMutation, limits);
assert.throws(() => run(limitMutation, recorder, judge), undefined, "mutation survived: limit 5");
caught += 1;
const recorderMutation = recorder.replace("if enabled('SilentAimV2') then", "if true then");
assert.throws(() => run(limits, recorderMutation, judge), undefined, "mutation survived: recorder ignores the switch");
caught += 1;

console.log(`SilentAimV2 aimed-at check (real Lua VM): PASS (${cases} cases, ${caught} mutations caught)`);
