// AntiHeadingNoClip and AntiNoGround: runs the shipped noClipV1V15 worker of client.lua in a real Lua
// VM against a stubbed ped and pins the rollout rules. Static/fengari only: nothing here is a live
// FXServer result, and the thresholds come from one menu's log, not from a fleet.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const server = read("../Wails/stuff/server/server.lua");
const types = read("../Panel/packages/types/src/index.ts");
const configurationPage = read("../Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx");

function extract(source, start, end, label) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker (${label}): ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker (${label}): ${end}`);
  return source.slice(first, last + end.length);
}

const worker = extract(
  client,
  "threadRuntime.create(function()\n    local state = {\n        ped = 0,",
  "end, 'noClipV1V15')",
  "noClipV1V15 worker",
);

// ---- Static: constants, relations (Falle Nr. 5) and the owner decisions -----------------------------
const headingBlock = extract(worker, "    local HEADING = {", "    local function groundBelow(ped)", "heading block");
const num = (block, name) => Number(block.match(new RegExp(`${name} = ([0-9.]+)`))[1]);
const toleranceDeg = num(headingBlock, "toleranceDeg");
const confirm = num(headingBlock, "confirm");
const hitWindowMs = num(headingBlock, "hitWindowMs");
// The worker polls at 950-1050ms (pinned elsewhere). A series window shorter than two polls would
// reset the count just short of the threshold on every slow tick and the check would stop firing.
assert.ok(hitWindowMs >= 2 * 1150, "the hit window must exceed two polls of the worker");
// Measured on a live menu: ped and camera differ by 1.5e-5 deg at rest and by up to ~0.5 deg while
// the camera turns. Below that the check never fires on a turning camera; far above it is a guess.
assert.ok(toleranceDeg >= 0.5 && toleranceDeg <= 2.0, "tolerance sits just above the measured turning lag");
assert.ok(confirm >= 2, "one sample must never ban");
assert.ok(num(extract(worker, "    local GROUND = {", "        ped = 0, hits = 0,", "ground block"), "confirm") >= 2, "one sample must never ban");

// Owner decision (2026-10-07): no falling/ragdoll/climbing skip in the heading check, because a noclip
// menu puts the ped into exactly those states. A skip a menu can switch on is a bypass.
const headingFn = extract(worker, "    local function sampleHeading(ped, now)", "    local function groundBelow(ped)", "sampleHeading");
assert.doesNotMatch(headingFn, /IsPedFalling|IsPedRagdoll|IsPedClimbing|IsEntityAttached|IsPedInCover|IsPedInMeleeCombat|IsPedUsingAnyScenario/,
  "the heading check must not skip states a noclip menu produces");
// Swimming is only excused in water, which a menu cannot fake on land.
assert.match(headingFn, /IsPedSwimming'\)\(ped\) and privatePinnedNative\('IsEntityInWater'\)\(ped\)/);
const extras = extract(worker, "    local HEADING = {", "    while true do", "extras");
assert.doesNotMatch(extras, /trustedBanPlayer\('NoClip'|reportTamper|secureSend|confirm\(/, "own report types, no borrowed transport");
assert.match(extras, /trustedBanPlayer\('AntiHeadingNoClip'/);
assert.match(extras, /trustedBanPlayer\('AntiNoGround'/);
// A failing native in a beta check must never become a worker fault.
assert.match(worker, /local extrasOk = Trusted\.pcall\(sampleNoClipExtras, headingActive, groundActive\)\n\s*if not extrasOk then resetNoClipExtras\(\) end\n\s*commitGameplayDetection\('noClipV1V15', cycleOk, cycleError\)/);
// Their own switches, evaluated after the trusted boundary like NoClip, and the idle backoff needs all three off.
assert.match(worker, /local headingActive = isDetectionEnabled\('AntiHeadingNoClip'\)\n\s*local groundActive = isDetectionEnabled\('AntiNoGround'\)/);
assert.match(worker, /if not noClipActive and not headingActive and not groundActive and clientFullyInitialized then Trusted\.Citizen\.Wait\(9000\) end/);

const protectedList = client.slice(
  client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {"),
  client.indexOf("\n}", client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")),
);
for (const name of ["GetEntityHeading", "StartShapeTestRay", "HasCollisionLoadedAroundEntity", "GetShapeTestResult",
  "GetFinalRenderedCamRot", "IsPedInParachuteFreeFall", "GetPedParachuteState", "IsEntityAttached"]) {
  assert.ok(protectedList.includes(`'${name}'`), `${name} must be in PROTECTED_DYNAMIC_FUNCTION_NAMES`);
}

// ---- Rollout: new detections start disabled, version-gated, Beta, own server category ----------------
for (const key of ["AntiHeadingNoClip", "AntiNoGround"]) {
  assert.match(types, new RegExp(`${key}: false,`), `${key}: a new detection starts disabled`);
  assert.match(types, new RegExp(`CONFIGURATION_KEYS_SINCE_WIDE_POLICY[^\\n]*"${key}"`), `${key}: version-gated (detection-key limit)`);
  const unverified = types.slice(types.indexOf("export const UNVERIFIED_DETECTIONS"), types.indexOf("];", types.indexOf("export const UNVERIFIED_DETECTIONS")));
  assert.ok(unverified.includes(`"${key}"`), `${key}: new licenses start without it (Beta list)`);
  assert.match(configurationPage, new RegExp(`"${key}"`), `${key}: configuration page`);
  assert.match(configurationPage, new RegExp(`key === "${key}"`), `${key}: description`);
  assert.match(server, new RegExp(`${key} = \\{ movement = true \\}`), `${key}: a server movement grant excuses the report`);
}

// ---- Behaviour (real Lua VM) -------------------------------------------------------------------------
function program(workerSource) {
  return `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end

local clock, world, bans, rays, rayBase, idleWaits, pinned, enabled = 1000000, nil, {}, {}, 0, 0, {}, {}
local function reset(switches)
    clock = clock + 1000000
    world = { ped = 1, rot = 100.0, cam = 100.0, viewMode = 0, ground = true, collision = true, parachute = -1 }
    bans, rays, rayBase, idleWaits, pinned, enabled = {}, {}, 0, 0, {}, switches or {}
end
local function flag(key) return function() return world[key] == true end end
local natives = {
    PlayerPedId = function() return world.ped end, PlayerId = function() return 1 end,
    DoesEntityExist = function() return world.exists ~= false end,
    IsPedDeadOrDying = flag('dead'), IsPedInAnyVehicle = flag('vehicle'), IsCutscenePlaying = flag('cutscene'),
    IsPlayerSwitchInProgress = flag('switching'), GetGameTimer = function() return clock end,
    GetEntityHeading = function() return world.rot end,
    GetFinalRenderedCamRot = function()
        if world.camError then error('boom', 0) end
        return { z = world.cam }
    end,
    IsPedWalking = flag('walking'), IsPedRunning = flag('running'), IsPedSprinting = flag('sprinting'),
    GetFollowPedCamViewMode = function() return world.viewMode end, IsPlayerFreeAiming = flag('aiming'),
    IsPedSwimming = flag('swimming'), IsEntityInWater = flag('inWater'),
    -- Read by the ground check only. A heading check that consulted them would skip below.
    IsPedFalling = flag('falling'), IsPedRagdoll = flag('ragdoll'), IsPedClimbing = flag('climbing'),
    IsEntityAttached = flag('attached'), IsEntityPositionFrozen = flag('frozen'), IsScreenFadedOut = flag('faded'),
    IsPedInParachuteFreeFall = flag('freefall'), GetPedParachuteState = function() return world.parachute end,
    HasCollisionLoadedAroundEntity = function() return world.collision ~= false end,
    GetEntityCoords = function() return { x = 10.0, y = 20.0, z = 30.0 } end,
    StartShapeTestRay = function(x1, y1, z1, x2, y2, z2, flags, ignore)
        rays[#rays + 1] = { x1 = x1, y1 = y1, z1 = z1, z2 = z2, flags = flags, ignore = ignore }
        return #rays
    end,
    GetShapeTestResult = function(handle)
        local hit = world.ground
        if world.groundRay then hit = (handle - rayBase) == world.groundRay end
        return 2, hit and 1 or 0
    end,
}
function privatePinnedNative(name)
    pinned[name] = (pinned[name] or 0) + 1
    return natives[name] or error('unpinned native ' .. name, 0)
end
Trusted = {
    pcall = pcall, ipairs = ipairs, math = math, string = string,
    Citizen = { Wait = function() idleWaits = idleWaits + 1 end },
}
function trustedBanPlayer(kind, reason) bans[#bans + 1] = { kind = kind, reason = reason } end
function isDetectionEnabled(name) return enabled[name] == true end
function waitForGameplayDetection() coroutine.yield() end
function commitGameplayDetection(_, ok, err) if not ok then error('noclip cycle failed: ' .. tostring(err), 0) end end
clientFullyInitialized = true
local workerFn
threadRuntime = { create = function(fn) workerFn = fn end }
local function install()
${workerSource}
    local co = coroutine.create(workerFn)
    assert(coroutine.resume(co))
    return function(times)
        for _ = 1, times or 1 do
            clock = clock + 1000
            rayBase = #rays
            local ok, err = coroutine.resume(co)
            if not ok then error(err, 0) end
        end
    end
end

-- both ped and camera turn by delta; the camera leads the heading by gap degrees
local function turn(delta, gap)
    world.rot = (world.rot + delta) % 360.0
    world.cam = (world.rot + (gap or 0.0)) % 360.0
end
local function count(kind)
    local n = 0
    for _, ban in ipairs(bans) do if ban.kind == kind then n = n + 1 end end
    return n
end
local HEADING = 'AntiHeadingNoClip'
local GROUND = 'AntiNoGround'

-- ===== AntiHeadingNoClip =====
-- A noclip menu: the ped follows the camera. The first sample is the baseline, three turning samples ban.
reset({ [HEADING] = true })
local sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
check('two samples are not a confirmation', #bans, 0)
turn(5.0) sample(1)
check('three samples ban', count(HEADING), 1)
check('the reason names the gap', bans[1].reason:find('gap', 1, true) ~= nil, true)
check('never reports NoClip', count('NoClip'), 0)
turn(5.0) sample(1)
check('the series restarts after a ban', #bans, 1)

-- The measured live lag: the heading trails the camera by up to ~0.5 degrees while it turns.
reset({ [HEADING] = true })
sample = install()
sample(1)
for _ = 1, 3 do turn(8.0, 0.4) sample(1) end
check('a 0.4 degree lag still counts as following', count(HEADING), 1)
-- Far enough apart is an ordinary player whose camera and body disagree.
reset({ [HEADING] = true })
sample = install()
sample(1)
for _ = 1, 12 do turn(8.0, 1.0) sample(1) end
check('a 1 degree gap never bans', #bans, 0)

-- The camera turns, the ped stands: the normal game.
reset({ [HEADING] = true })
sample = install()
sample(1)
for _ = 1, 12 do world.cam = (world.cam + 6.0) % 360.0 sample(1) end
check('a standing ped under a turning camera never bans', #bans, 0)

-- What really steers the heading from the camera.
for _, state in ipairs({ 'walking', 'running', 'sprinting', 'aiming' }) do
    reset({ [HEADING] = true })
    sample = install()
    sample(1)
    world[state] = true
    for _ = 1, 8 do turn(5.0) sample(1) end
    check(state .. ' is excused', #bans, 0)
end
reset({ [HEADING] = true })
sample = install()
sample(1)
world.viewMode = 4
for _ = 1, 8 do turn(5.0) sample(1) end
check('first person is excused', #bans, 0)
reset({ [HEADING] = true })
sample = install()
sample(1)
world.swimming, world.inWater = true, true
for _ = 1, 8 do turn(5.0) sample(1) end
check('swimming in water is excused', #bans, 0)
reset({ [HEADING] = true })
sample = install()
sample(1)
world.swimming, world.inWater = true, false
for _ = 1, 4 do turn(5.0) sample(1) end
check('a swim flag on land excuses nothing', count(HEADING), 1)

-- Owner decision: the states a noclip menu produces are never an excuse.
for _, state in ipairs({ 'falling', 'ragdoll', 'climbing', 'attached', 'frozen' }) do
    reset({ [HEADING] = true })
    sample = install()
    sample(1)
    world[state] = true
    for _ = 1, 4 do turn(5.0) sample(1) end
    check(state .. ' is not an excuse for the heading check', count(HEADING), 1)
end

-- Not judged at all: gone, dead, in a vehicle, in a scene. And the series does not survive it.
for _, state in ipairs({ 'dead', 'vehicle', 'cutscene', 'switching' }) do
    reset({ [HEADING] = true })
    sample = install()
    sample(1)
    world[state] = true
    for _ = 1, 8 do turn(5.0) sample(1) end
    check(state .. ' is not judged', #bans, 0)
end
reset({ [HEADING] = true })
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
world.vehicle = true turn(5.0) sample(1)
world.vehicle = false turn(5.0) sample(1)
check('a vehicle in between drops the series and the baseline', #bans, 0)

-- A sample in which only one of the two turned holds the series; a long silence drops it.
reset({ [HEADING] = true })
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
world.rot = (world.rot + 5.0) % 360.0 sample(1)
check('only the ped turned: nothing yet', #bans, 0)
turn(5.0) sample(1)
check('the held series completes', count(HEADING), 1)
reset({ [HEADING] = true })
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
clock = clock + 6000
turn(5.0) sample(1)
check('a series older than the window starts again', #bans, 0)

-- The 0/360 seam.
reset({ [HEADING] = true })
world.rot, world.cam = 359.0, 359.2
sample = install()
sample(1)
for _ = 1, 3 do turn(2.0, 0.2) sample(1) end
check('the north seam does not hide it', count(HEADING), 1)

-- Ped replaced (model change, respawn): fresh baseline.
reset({ [HEADING] = true })
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
world.ped = 2
turn(5.0) sample(1)
check('a new ped starts over', #bans, 0)

-- A failing native is never a worker fault, and the check recovers.
reset({ [HEADING] = true })
sample = install()
sample(1)
world.camError = true
for _ = 1, 3 do turn(5.0) sample(1) end
check('a native error is swallowed', #bans, 0)
world.camError = false
sample(1)
for _ = 1, 3 do turn(5.0) sample(1) end
check('and the check works again afterwards', count(HEADING), 1)

-- ===== Switches and idle =====
reset({})
sample = install()
for _ = 1, 5 do turn(5.0) sample(1) end
check('both off: nothing judged', #bans, 0)
check('both off: no native read', (pinned.GetEntityHeading or 0) + (pinned.StartShapeTestRay or 0) + (pinned.PlayerPedId or 0), 0)
check('all three off: the worker backs off', idleWaits, 5)
reset({ [HEADING] = true })
sample = install()
for _ = 1, 5 do sample(1) end
check('an enabled beta check keeps the worker polling', idleWaits, 0)
reset({ [GROUND] = true })
sample = install()
for _ = 1, 5 do sample(1) end
check('the ground check alone keeps it polling too', idleWaits, 0)

-- ===== AntiNoGround =====
reset({ [GROUND] = true })
sample = install()
world.ground = false
sample(1)
check('one sample is not a confirmation', #bans, 0)
check('nine rays per sample', #rays, 9)
check('ray flags are map + vehicles + objects', rays[1].flags, 19)
check('the ped itself is ignored', rays[1].ignore, 1)
check('rays span 5m above to 20m below', rays[1].z1 - rays[1].z2, 25.0)
sample(1)
check('two samples ban', count(GROUND), 1)
check('the reason names the distance', bans[1].reason:find('20m', 1, true) ~= nil, true)
check('never reports NoClip', count('NoClip'), 0)

reset({ [GROUND] = true })
sample = install()
world.ground = false sample(1)
world.ground = true sample(1)
world.ground = false sample(1)
check('ground in between resets the series', #bans, 0)

-- One ray out of nine finding ground is ground: the ped stands on something.
reset({ [GROUND] = true })
sample = install()
world.ground, world.groundRay = false, 5
sample(4)
check('a single ray hit is ground', #bans, 0)

-- States in which being far from ground is normal, or in which collision is not there yet.
local excuses = {
    { 'falling' }, { 'swimming' }, { 'climbing' }, { 'attached' }, { 'frozen' }, { 'faded' }, { 'freefall' },
    { 'parachute', 2 }, { 'collision', false }, { 'vehicle' }, { 'dead' },
}
for _, excuse in ipairs(excuses) do
    reset({ [GROUND] = true })
    sample = install()
    world.ground = false
    world[excuse[1]] = excuse[2] == nil and true or excuse[2]
    sample(5)
    check(excuse[1] .. ' is excused', #bans, 0)
    check(excuse[1] .. ' casts no ray', #rays, 0)
end

-- The two checks are independent switches.
reset({ [HEADING] = true })
sample = install()
world.ground = false
sample(5)
check('ground off: no ray and no ban', #rays + #bans, 0)
reset({ [GROUND] = true })
sample = install()
sample(1)
for _ = 1, 6 do turn(5.0) sample(1) end
check('heading off: no ban', count(HEADING), 0)
return cases
`;
}

function run(workerSource) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, to_luastring(program(workerSource)));
  if (status !== lua.LUA_OK) return { ok: false, message: to_jsstring(lua.lua_tostring(L, -1)) };
  return { ok: true, cases: lua.lua_tonumber(L, -1) };
}

const baseline = run(worker);
assert.ok(baseline.ok, `AntiHeadingNoClip / AntiNoGround vector failed: ${baseline.message}`);
assert.ok(baseline.cases >= 60, `expected at least 60 cases, ran ${baseline.cases}`);

// ---- Mutations: the test must notice each of these -----------------------------------------------------
function mutate(label, from, to) {
  const index = worker.indexOf(from);
  assert.ok(index >= 0, `mutation anchor missing: ${label}`);
  const mutated = worker.slice(0, index) + to + worker.slice(index + from.length);
  const result = run(mutated);
  assert.equal(result.ok, false, `mutation not caught: ${label}`);
}
mutate("tolerance far too small", `toleranceDeg = ${toleranceDeg}`, "toleranceDeg = 0.01");
mutate("walking no longer excused", "privatePinnedNative('IsPedWalking')(ped) or ", "false or ");
mutate("water-less swimming excused", "(privatePinnedNative('IsPedSwimming')(ped) and privatePinnedNative('IsEntityInWater')(ped))", "privatePinnedNative('IsPedSwimming')(ped)");
mutate("a falling skip sneaks into the heading check", "            or privatePinnedNative('GetFollowPedCamViewMode')() == 4", "            or privatePinnedNative('IsPedFalling')(ped)\n            or privatePinnedNative('GetFollowPedCamViewMode')() == 4");
mutate("one sample bans the ground check", "        confirm = 2, rayUp", "        confirm = 1, rayUp");
mutate("collision-not-loaded no longer excused", "            or not privatePinnedNative('HasCollisionLoadedAroundEntity')(ped)\n", "\n");
mutate("a one-sided turn resets the series", "<= HEADING.movedDeg then\n            return", "<= HEADING.movedDeg then\n            HEADING.hits = 0\n            return");
mutate("the series never expires", "(now - HEADING.lastHitAt) % 4294967296 > HEADING.hitWindowMs", "false");
mutate("a failing native is a worker fault", "local extrasOk = Trusted.pcall(sampleNoClipExtras, headingActive, groundActive)", "sampleNoClipExtras(headingActive, groundActive) local extrasOk = true");

console.log(`AntiHeadingNoClip / AntiNoGround (real Lua VM): PASS (${baseline.cases} cases, 9 rejected mutations)`);
