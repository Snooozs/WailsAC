// Heading and no-ground NoClip checks: runs the shipped noClipV1V15 worker of client.lua in a real Lua
// VM against a stubbed ped and pins the rollout rules. They are part of the NoClip switch (owner
// decision 2026-10-07) and report as NoClip. Static/fengari only: nothing here is a live FXServer
// result, and the thresholds come from one menu's log, not from a fleet.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
import { slotPoll } from "./gameplay-slots-helper.mjs";
installDevShim(lauxlib);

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
const wideToleranceDeg = num(headingBlock, "wideToleranceDeg");
const wideMaxSpeed = num(headingBlock, "wideMaxSpeed");
const combatGraceMs = num(headingBlock, "combatGraceMs");
// The grace has to outlast a poll, otherwise a firefight sampled between two shots is judged.
const slowestPollMs = slotPoll(client).maxMs;
assert.ok(combatGraceMs >= 2 * slowestPollMs && combatGraceMs <= 10000, "the combat grace covers two polls and stays short");
// The worker polls on its slot, 0.95-1.05s apart (pinned in test-gameplay-slots). A series window shorter than
// two polls would reset the count just short of the threshold on every slow tick and the check would stop firing.
assert.ok(hitWindowMs >= 2 * slowestPollMs, "the hit window must exceed two polls of the worker");
// Measured on a live menu: ped and camera differ by 1.5e-5 deg at rest and by up to ~0.5 deg while
// the camera turns. Below that the check never fires on a turning camera; far above it is a guess.
assert.ok(toleranceDeg >= 0.5 && toleranceDeg <= 2.0, "tolerance sits just above the measured turning lag");
assert.ok(confirm >= 2, "one sample must never ban");
// The wide band exists because a public menu keeps the heading 3.5-5.5 degrees off the camera: it has to
// cover that, but not so far that an ordinary camera swing counts. And the speed gate has to sit below a
// walk, otherwise a player turning the camera while walking would be judged.
assert.ok(wideToleranceDeg > 5.5 && wideToleranceDeg <= 12, "the wide band covers the measured menu offset and no more");
assert.ok(wideToleranceDeg > toleranceDeg, "the wide band is wider than the narrow one");
assert.ok(wideMaxSpeed > 0 && wideMaxSpeed <= 1.0, "the speed gate sits below a walk");
// Dormant since 2026-11-05: honest players on a live server hit it (gaps of 2.5 and 6.6 degrees on a
// standing ped); it came from one menu's log and was never measured on a fleet. Re-enable only with data.
assert.match(headingBlock, /wideBand = false/, "the wide band ships dormant");
assert.ok(num(extract(worker, "    local GROUND = {", "        ped = 0, hits = 0,", "ground block"), "confirm") >= 2, "one sample must never ban");

// Owner decision (2026-10-07): no falling/ragdoll/climbing skip in the heading check, because a noclip
// menu puts the ped into exactly those states. A skip a menu can switch on is a bypass.
const headingFn = extract(worker, "    local function sampleHeading(ped, now)", "    local function groundBelow(ped)", "sampleHeading");
assert.doesNotMatch(headingFn, /IsPedFalling|IsPedRagdoll|IsPedClimbing|IsEntityAttached|IsPedInCover|IsPedInMeleeCombat|IsPedUsingAnyScenario/,
  "the heading check must not skip states a noclip menu produces");
// Swimming is only excused in water, which a menu cannot fake on land.
assert.match(headingFn, /PN\.IsPedSwimming\(ped\) and PN\.IsEntityInWater\(ped\)/);
const extras = extract(worker, "    local HEADING = {", "    while true do", "extras");
// Owner decision (2026-10-07): part of NoClip, so they report as NoClip and never under a type or
// switch of their own; they bring no transport of their own either.
assert.match(extras, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V17\)'\)/);
assert.match(extras, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V18\)'\)/);
assert.doesNotMatch(extras, /reportTamper|secureSend|confirm\(|isDetectionEnabled/, "no transport and no switch of their own");
assert.doesNotMatch(client, /AntiHeadingNoClip|AntiNoGround'|'AntiNoGround/, "no switch or report type of their own");
// They run inside the NoClip branch, in their own pcall: a failing native in a check that has never
// run live must not become a worker fault (reportScriptError, session isolation).
assert.match(
  worker,
  /local extrasOk = Trusted\.pcall\(sampleNoClipExtras\)\n\s*if extrasScope then Trusted\.profilerScopeEnd\(\) end\n\s*if not extrasOk then resetNoClipExtras\(\) end\n\s*end\n\s*commitGameplayDetection\('noClipV1V15', cycleOk, cycleError\)/,
);
assert.match(worker, /if not noClipActive then\n\s*state\.armed = false\n\s*resetCurrentNoClip\(0\)\n\s*resetNoClipExtras\(\)/);
// The worker's idle backoff is the original one: only the NoClip switch keeps it polling.
assert.match(worker, /if not noClipActive and clientFullyInitialized then Trusted\.Citizen\.Wait\(9000\) end/);

const protectedList = client.slice(
  client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {"),
  client.indexOf("\n}", client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")),
);
for (const name of ["GetEntityHeading", "StartShapeTestRay", "HasCollisionLoadedAroundEntity", "GetShapeTestResult",
  "GetFinalRenderedCamRot", "IsPedInParachuteFreeFall", "GetPedParachuteState", "IsEntityAttached"]) {
  assert.ok(protectedList.includes(`'${name}'`), `${name} must be in PROTECTED_DYNAMIC_FUNCTION_NAMES`);
}

// ---- Rollout: the folded keys are gone everywhere, the NoClip switch carries them ------------------
const folded = ["AntiHeadingNoClip", "AntiNoGround", "AntiFrozenNoClip", "AntiMovementStateAbuse", "AntiSlowNoClip",
  "AntiFreeCamInput", "AntiFreeCamLookAway"];
for (const key of folded) {
  assert.doesNotMatch(types, new RegExp(`\\b${key}\\b`), `${key}: removed from the catalog, defaults, Beta list and wide-policy list`);
  assert.doesNotMatch(configurationPage, new RegExp(`\\b${key}\\b`), `${key}: removed from the configuration page`);
  assert.doesNotMatch(server, new RegExp(`${key} = \\{`), `${key}: no report category of its own`);
}
assert.match(configurationPage, /if \(key === "NoClip"\) \{/, "the NoClip switch explains what it carries");
assert.match(server, /NoClip = \{ movement = true \}/, "a server movement grant excuses NoClip reports");

// ---- Behaviour (real Lua VM) -------------------------------------------------------------------------
function program(workerSource) {
  // The wide band ships dormant; installWide() runs the same worker with it switched on, so the dormant
  // logic stays tested for the day measured data justifies turning it back on.
  const wideSource = workerSource.replace("wideBand = false", "wideBand = true");
  const stepper = `local co = coroutine.create(workerFn)
    assert(coroutine.resume(co))
    return function(times)
        for _ = 1, times or 1 do
            clock = clock + 1000
            rayBase = #rays
            local ok, err = coroutine.resume(co)
            if not ok then error(err, 0) end
        end
    end`;
  return `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end

local clock, world, bans, rays, rayBase, idleWaits, pinned, enabled = 1000000, nil, {}, {}, 0, 0, {}, {}
local function reset(switches)
    clock = clock + 1000000
    world = { ped = 1, rot = 100.0, cam = 100.0, viewMode = 0, ground = true, collision = true, parachute = -1, speed = 0.0 }
    bans, rays, rayBase, idleWaits, pinned = {}, {}, 0, 0, {}
    enabled = switches or { NoClip = true }
end
local V = {}
local function vec(x, y, z) return setmetatable({ x = x, y = y, z = z }, V) end
V.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y, a.z - b.z) end
V.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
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
    IsPlayerTargettingAnything = flag('targetting'), IsAimCamActive = flag('aimCam'),
    IsFirstPersonAimCamActive = flag('fpAimCam'), IsPedShooting = flag('shooting'), IsPedReloading = flag('reloading'),
    IsPedSwimming = flag('swimming'), IsEntityInWater = flag('inWater'),
    IsPedFalling = flag('falling'), IsPedRagdoll = flag('ragdoll'), IsPedClimbing = flag('climbing'),
    IsEntityAttached = flag('attached'), IsEntityPositionFrozen = flag('frozen'), IsScreenFadedOut = flag('faded'),
    IsPedInParachuteFreeFall = flag('freefall'), GetPedParachuteState = function() return world.parachute end,
    HasCollisionLoadedAroundEntity = function() return world.collision ~= false end,
    GetEntityCoords = function() return vec(10.0, 20.0, 30.0) end,
    StartShapeTestRay = function(x1, y1, z1, x2, y2, z2, flags, ignore)
        rays[#rays + 1] = { x1 = x1, y1 = y1, z1 = z1, z2 = z2, flags = flags, ignore = ignore }
        return #rays
    end,
    GetShapeTestResult = function(handle)
        -- 1 = the probe has not finished yet (no hit is known), 2 = finished.
        if world.pending then return 1, 0 end
        local hit = world.ground
        if world.groundRay then hit = (handle - rayBase) == world.groundRay end
        return 2, hit and 1 or 0
    end,
    -- What the V1-V15 body of the same worker reads. Quiet defaults: nothing here may ban.
    GetEntityHeightAboveGround = function() return 0.5 end, GetEntityVelocity = function() return vec(0, 0, 0) end,
    IsPlayerClimbing = function() return false end, GetEntityCollisionDisabled = function() return false end,
    GetEntityMatrix = function() return nil end, GetFinalRenderedCamCoord = function() return nil end,
    IsPedRunningRagdollTask = function() return false end, CanPedRagdoll = function() return true end,
    IsPedGettingUp = function() return false end, IsPedOnFoot = function() return true end,
    IsEntityInAir = function() return false end, IsPedJumping = function() return false end,
    IsPedVaulting = function() return false end, GetGamePool = function() return {} end,
    GetEntitySpeed = function() return world.speed or 0.0 end,
}
function privatePinnedNative(name)
    local fn = natives[name]
    if fn == nil then return nil end
    -- the worker resolves its natives once; what counts as a read is a call
    return function(...)
        pinned[name] = (pinned[name] or 0) + 1
        return fn(...)
    end
end
Trusted = {
    pcall = pcall, ipairs = ipairs, math = math, string = string, type = type,
    Citizen = { Wait = function() idleWaits = idleWaits + 1 end },
    GAMEPLAY_SLOTS = { noClipV1V15 = 285 },
    newSlotClock = function() return { cycle = function() return 2000 end } end,
    INSTALLED_MOVEMENT_RADIUS = 12.0,
    installedMovementRebase = function() return false end,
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
    ${stepper}
end
local function installWide()
${wideSource}
    ${stepper}
end

-- both ped and camera turn by delta; the camera leads the heading by gap degrees
local function turn(delta, gap)
    world.rot = (world.rot + delta) % 360.0
    world.cam = (world.rot + (gap or 0.0)) % 360.0
end
-- Only the two new checks are counted: the V1-V15 body of the same worker may ban for its own reasons.
local function count(kind)
    local needle = kind == 'heading' and '(V17)' or '(V18)'
    local n = 0
    for _, ban in ipairs(bans) do
        if ban.reason:find(needle, 1, true) then
            n = n + 1
            if ban.kind ~= 'NoClip' then error('reported as ' .. ban.kind, 0) end
        end
    end
    return n
end
local function mine() return count('heading') + count('ground') end
local H, G = 'heading', 'ground'

-- ===== heading =====
-- A noclip menu: the ped follows the camera. The first sample is the baseline, three turning samples ban.
reset()
local sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
check('two samples are not a confirmation', mine(), 0)
turn(5.0) sample(1)
check('three samples ban', count(H), 1)
check('the reason carries its code', bans[1].reason:find('(V17)', 1, true) ~= nil, true)
turn(5.0) sample(1)
check('the series restarts after a ban', count(H), 1)

-- The measured live lag: the heading trails the camera by up to ~0.5 degrees while it turns.
reset()
sample = install()
sample(1)
for _ = 1, 3 do turn(8.0, 0.4) sample(1) end
check('a 0.4 degree lag still counts as following', count(H), 1)
-- The narrow band does not depend on the speed gate: a ped the server sees moving still counts.
reset()
sample = install()
world.speed = 3.0
sample(1)
for _ = 1, 3 do turn(8.0, 0.4) sample(1) end
check('the narrow band counts a moving ped too', count(H), 1)
-- A moving player whose camera and body disagree is an ordinary player, however small the gap.
reset()
sample = install()
world.speed = 1.5
sample(1)
for _ = 1, 12 do turn(8.0, 1.0) sample(1) end
check('a 1 degree gap on a moving ped never bans', mine(), 0)

-- Shipped default: the wide band is dormant. A standing ped within a few degrees of the camera is what
-- honest players produced live (gaps of 2.5 and 6.6 degrees on a standing ped), so it never bans.
for _, gap in ipairs({ 2.487, 3.7, 5.2, 6.613, 7.9 }) do
    reset()
    sample = install()
    sample(1)
    for _ = 1, 12 do turn(8.0, gap) sample(1) end
    check('shipped: a ' .. gap .. ' degree offset on a standing ped never bans', mine(), 0)
end
reset()
sample = install()
sample(1)
for _, gap in ipairs({ 3.7, 5.2, 4.1, 5.4 }) do turn(8.0, gap) sample(1) end
check('shipped: the menu offset series from the wide band never bans', mine(), 0)

-- Wide band switched on: a menu that keeps the heading a few degrees off the camera, re-rolled every second or so.
reset()
sample = installWide()
sample(1)
for _, gap in ipairs({ 3.7, 5.2, 4.1, 5.4 }) do turn(8.0, gap) sample(1) end
check('a 3.5-5.5 degree offset on a standing ped bans', count(H) >= 1, true)
check('the wide band reports as NoClip', bans[1].kind, 'NoClip')
reset()
sample = installWide()
sample(1)
for _ = 1, 3 do turn(8.0, ${wideToleranceDeg} - 0.1) sample(1) end
check('just inside the wide band bans', count(H), 1)
reset()
sample = installWide()
sample(1)
for _ = 1, 12 do turn(8.0, ${wideToleranceDeg} + 0.1) sample(1) end
check('just outside the wide band never bans', mine(), 0)
-- The speed gate: a ped that moves is not judged in the wide band, a ped just under the gate is.
reset()
sample = installWide()
world.speed = ${wideMaxSpeed}
sample(1)
for _ = 1, 12 do turn(8.0, 4.5) sample(1) end
check('a ped at the speed gate is not judged in the wide band', mine(), 0)
reset()
sample = installWide()
world.speed = ${wideMaxSpeed} - 0.01
sample(1)
for _ = 1, 3 do turn(8.0, 4.5) sample(1) end
check('a ped just under the speed gate is', count(H), 1)
-- A walking player turning the camera trails it by several degrees: the walking gate still comes first.
reset()
sample = installWide()
world.walking, world.speed = true, 0.0
sample(1)
for _ = 1, 12 do turn(8.0, 4.5) sample(1) end
check('a walking ped is excused in the wide band too', mine(), 0)

-- The camera turns, the ped stands: the normal game.
reset()
sample = install()
sample(1)
for _ = 1, 12 do world.cam = (world.cam + 6.0) % 360.0 sample(1) end
check('a standing ped under a turning camera never bans', mine(), 0)

-- What really steers the heading from the camera.
for _, state in ipairs({ 'walking', 'running', 'sprinting', 'aiming',
    'targetting', 'aimCam', 'fpAimCam', 'shooting', 'reloading' }) do
    reset()
    sample = install()
    sample(1)
    world[state] = true
    for _ = 1, 8 do turn(5.0) sample(1) end
    check(state .. ' is excused', mine(), 0)
end
reset()
sample = install()
sample(1)
world.viewMode = 4
for _ = 1, 8 do turn(5.0) sample(1) end
check('first person is excused', mine(), 0)
-- A firefight: the worker samples once a second and misses most shots, so a ped that fired within
-- combatGraceMs is not judged (live false ban 2026-10-09, gap 0.000 while shooting).
reset()
sample = install()
sample(1)
for _ = 1, 12 do Trusted.ownShotAt = clock turn(5.0) sample(1) end
check('a ped that keeps firing never bans', mine(), 0)
reset()
sample = install()
sample(1)
Trusted.ownShotAt = clock
for _ = 1, 4 do turn(5.0) sample(1) end
check('the samples right after a shot are excused', mine(), 0)
reset()
sample = install()
sample(1)
Trusted.ownShotAt = clock - ${combatGraceMs} - 1000
for _ = 1, 3 do turn(5.0) sample(1) end
check('a shot older than the grace excuses nothing', count(H), 1)
Trusted.ownShotAt = nil
reset()
sample = install()
sample(1)
world.swimming, world.inWater = true, true
for _ = 1, 8 do turn(5.0) sample(1) end
check('swimming in water is excused', mine(), 0)
reset()
sample = install()
sample(1)
world.swimming, world.inWater = true, false
for _ = 1, 4 do turn(5.0) sample(1) end
check('a swim flag on land excuses nothing', count(H), 1)

-- Owner decision: the states a noclip menu produces are never an excuse for the heading check.
for _, state in ipairs({ 'falling', 'ragdoll', 'climbing', 'attached', 'frozen' }) do
    reset()
    sample = install()
    sample(1)
    world[state] = true
    for _ = 1, 4 do turn(5.0) sample(1) end
    check(state .. ' is not an excuse for the heading check', count(H), 1)
end

-- Not judged at all: gone, dead, in a vehicle, in a scene. And the series does not survive it.
for _, state in ipairs({ 'dead', 'vehicle', 'cutscene', 'switching' }) do
    reset()
    sample = install()
    sample(1)
    world[state] = true
    for _ = 1, 8 do turn(5.0) sample(1) end
    check(state .. ' is not judged', mine(), 0)
end
reset()
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
world.vehicle = true turn(5.0) sample(1)
world.vehicle = false turn(5.0) sample(1)
check('a vehicle in between drops the series and the baseline', mine(), 0)

-- A sample in which only one of the two turned holds the series; a long silence drops it.
reset()
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
world.rot = (world.rot + 5.0) % 360.0 sample(1)
check('only the ped turned: nothing yet', mine(), 0)
turn(5.0) sample(1)
check('the held series completes', count(H), 1)
reset()
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
clock = clock + 6000
turn(5.0) sample(1)
check('a series older than the window starts again', mine(), 0)

-- The 0/360 seam.
reset()
world.rot, world.cam = 359.0, 359.2
sample = install()
sample(1)
for _ = 1, 3 do turn(2.0, 0.2) sample(1) end
check('the north seam does not hide it', count(H), 1)

-- Ped replaced (model change, respawn): fresh baseline.
reset()
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
world.ped = 2
turn(5.0) sample(1)
check('a new ped starts over', mine(), 0)

-- A failing native is never a worker fault, and the check recovers.
reset()
sample = install()
sample(1)
world.camError = true
for _ = 1, 3 do turn(5.0) sample(1) end
check('a native error is swallowed', mine(), 0)
world.camError = false
sample(1)
for _ = 1, 3 do turn(5.0) sample(1) end
check('and the check works again afterwards', count(H), 1)

-- ===== The NoClip switch and idle =====
reset({})
sample = install()
for _ = 1, 5 do turn(5.0) sample(1) end
check('NoClip off: nothing judged', mine(), 0)
check('NoClip off: no native read at all', (pinned.GetEntityHeading or 0) + (pinned.StartShapeTestRay or 0) + (pinned.PlayerPedId or 0), 0)
check('NoClip off: the worker backs off', idleWaits, 5)
reset()
sample = install()
for _ = 1, 5 do sample(1) end
check('NoClip on: the worker keeps polling', idleWaits, 0)
-- Toggled off in between: the series does not survive.
reset()
sample = install()
sample(1)
turn(5.0) sample(1) turn(5.0) sample(1)
enabled = {}
sample(1)
enabled = { NoClip = true }
turn(5.0) sample(1)
check('switching NoClip off and on drops the series', mine(), 0)

-- ===== no ground =====
reset()
sample = install()
world.ground = false
sample(1)
check('one sample is not a confirmation', mine(), 0)
check('nine rays per sample', #rays, 9)
check('ray flags are map + vehicles + objects', rays[1].flags, 19)
check('the ped itself is ignored', rays[1].ignore, 1)
check('rays span 5m above to 20m below', rays[1].z1 - rays[1].z2, 25.0)
sample(1)
check('two samples ban', count(G), 1)
check('the reason carries its code', bans[#bans].reason:find('(V18)', 1, true) ~= nil, true)

reset()
sample = install()
world.ground = false sample(1)
world.ground = true sample(1)
world.ground = false sample(1)
check('ground in between resets the series', mine(), 0)

-- One ray out of nine finding ground is ground: the ped stands on something.
reset()
sample = install()
world.ground, world.groundRay = false, 5
sample(4)
check('a single ray hit is ground', mine(), 0)

-- A probe that has not finished says nothing about the ground. Reading it as "no hit" banned every
-- player standing on the ground whenever the probe lagged behind the read.
reset()
sample = install()
world.ground, world.pending = false, true
sample(6)
check('pending probes never count as missing ground', count(G), 0)
world.pending = false
sample(1)
check('the first finished miss after pending is only a sample', count(G), 0)
sample(1)
check('finished misses still ban after pending samples', count(G), 1)

-- States in which being far from ground is normal, or in which collision is not there yet.
local excuses = {
    { 'ragdoll' }, { 'falling' }, { 'swimming' }, { 'climbing' }, { 'attached' }, { 'frozen' }, { 'faded' }, { 'freefall' },
    { 'parachute', 2 }, { 'collision', false }, { 'vehicle' }, { 'dead' },
}
for _, excuse in ipairs(excuses) do
    reset()
    sample = install()
    world.ground = false
    world[excuse[1]] = excuse[2] == nil and true or excuse[2]
    sample(5)
    check(excuse[1] .. ' is excused', mine(), 0)
    check(excuse[1] .. ' casts no ray', #rays, 0)
end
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
assert.ok(baseline.ok, `heading / no-ground vector failed: ${baseline.message}`);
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
mutate("walking no longer excused", "PN.IsPedWalking(ped) or ", "false or ");
mutate("water-less swimming excused", "(PN.IsPedSwimming(ped) and PN.IsEntityInWater(ped))", "PN.IsPedSwimming(ped)");
mutate("a falling skip sneaks into the heading check", "            or PN.GetFollowPedCamViewMode() == 4", "            or PN.IsPedFalling(ped)\n            or PN.GetFollowPedCamViewMode() == 4");
mutate("shooting is no longer excused", "            or PN.IsPedShooting(ped)\n", "\n");
mutate("the combat grace is gone", "and (now - Trusted.ownShotAt) % 4294967296 <= HEADING.combatGraceMs)", "and false)");
mutate("one sample bans the ground check", "        confirm = 2, rayUp", "        confirm = 1, rayUp");
mutate("a launched (ragdolling) player is judged", "        if PN.IsPedRagdoll(ped) or PN.IsPedFalling(ped)", "        if PN.IsPedFalling(ped)");
mutate("collision-not-loaded no longer excused", "            or not PN.HasCollisionLoadedAroundEntity(ped)\n", "\n");
mutate("a one-sided turn resets the series", "<= HEADING.movedDeg then\n            return", "<= HEADING.movedDeg then\n            HEADING.hits = 0\n            return");
mutate("the series never expires", "(now - HEADING.lastHitAt) % 4294967296 > HEADING.hitWindowMs", "false");
mutate("a failing native is a worker fault", "local extrasOk = Trusted.pcall(sampleNoClipExtras)", "sampleNoClipExtras() local extrasOk = true");
mutate("the wide band ignores the speed gate", "or PN.GetEntitySpeed(ped) >= HEADING.wideMaxSpeed", "or false");
mutate("the wide band collapses to the narrow one", `wideToleranceDeg = ${wideToleranceDeg}`, `wideToleranceDeg = ${toleranceDeg}`);
mutate("the wide band has no upper edge", "or gap >= HEADING.wideToleranceDeg\n                or ", "or false\n                or ");
mutate("the wide band ships on", "wideBand = false", "wideBand = true");
mutate("the dormant switch is ignored", "(not HEADING.wideBand\n                or ", "(false\n                or ");
mutate("the checks run without the NoClip switch", "            resetNoClipExtras()\n        else", "            resetNoClipExtras()\n            Trusted.pcall(sampleNoClipExtras)\n        else");

console.log(`Heading / no-ground NoClip checks (real Lua VM): PASS (${baseline.cases} cases, 18 rejected mutations)`);
