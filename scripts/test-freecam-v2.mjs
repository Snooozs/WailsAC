// Freecam movement-key and look-away signatures (part of the AntiFreeCam switch since 2026-10-07): runs the shipped `freeCam` worker block in a real Lua VM
// against a stubbed world and pins the timing relations the worker depends on.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs
  .readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8")
  .replace(/\r\n?/g, "\n");
const blockStart = client.indexOf("    do\n        local FC = {");
const blockEnd = client.indexOf("        end, 'freeCam')\n    end\n", blockStart);
assert.ok(blockStart > 0 && blockEnd > blockStart, "freeCam worker block not found");
const block = client.slice(blockStart, blockEnd + "        end, 'freeCam')\n    end\n".length);

// Timing relations (Falle Nr. 5): three contiguous hits must fit the confirm window even at the
// largest accepted gap, and the gap must tolerate the slowest poll.
const num = (name) => Number(block.match(new RegExp(`${name} = (\\d+(?:\\.\\d+)?)`))[1]);
assert.ok(num("maxGapMs") > num("pollMaxMs"), "maxGapMs must exceed the slowest poll");
assert.ok(num("windowMs") >= num("samples") * num("maxGapMs"), "window must hold samples x maxGapMs");
assert.ok(num("samples") >= 2, "one sample is never enough: a camera switch spans one frame");
// camStepMin and pedStepMax are distances per sample and so really speeds: they scale with the poll. At the
// 400-600ms poll (Owner-Freigabe 2026-10-22, was 200-300ms) they keep the speeds the 250ms worker had.
const meanPollMs = (num("pollMinMs") + num("pollMaxMs")) / 2;
assert.ok(Math.abs((num("camStepMin") * 1000) / meanPollMs - 3.0) < 0.05, "camStepMin must stay 3 m/s of camera travel");
assert.ok(Math.abs((num("pedStepMax") * 1000) / meanPollMs - 1.2) < 0.05, "pedStepMax must stay 1.2 m/s of ped travel");
assert.ok(num("pollMinMs") * 2 > num("pollMaxMs"), "the jitter band must stay narrow enough for the window");
assert.ok(num("maxGapMs") - num("pollMaxMs") >= 200, "a slow poll plus a hitch must stay contiguous");
assert.ok(num("resourceGraceMs") === 2000 && num("scriptCamSettleMs") === 2000);
// Both reports honour the server camera grant, and the gameplay roster knows the worker.
assert.match(block, /confirm\('AntiFreeCam', 'freecam-input', FC\.samples, FC\.windowMs,[\s\S]{0,160}'camera'\)/);
assert.match(block, /confirm\('AntiFreeCam', 'freecam-look-away', FC\.samples, FC\.windowMs,[\s\S]{0,120}'camera'\)/);
assert.match(client, /freeCam = \{ pulse = 0, committed = 0 \}/);
assert.match(client, /advanced\('freeCam'\)/);
assert.match(client, /commit\('freeCam'\)/);
const server = fs.readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8");
assert.match(server, /AntiFreeCam = \{ camera = true \}/);
assert.doesNotMatch(server, /AntiFreeCamInput|AntiFreeCamLookAway/, "no report type of their own");
assert.doesNotMatch(block, /isDetectionEnabled\('AntiFreeCamInput'\)|isDetectionEnabled\('AntiFreeCamLookAway'\)/, "no switch of their own");
assert.match(block, /local active = isDetectionEnabled\('AntiFreeCam'\)/);
// The installer side: camera natives are provenance-checked on both ends, so an injected camera
// call earns neither attribution nor the settle window.
const shared = fs.readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8");
for (const source of [shared, client]) {
  for (const name of ["CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams",
    "DestroyCam", "DestroyAllCams", "RenderScriptCams"]) {
    assert.match(source, new RegExp(`\\b${name} = true`), `${name} must be provenance-checked`);
  }
}
// TrackInstalledCamera resolves DoesCamExist through the protected list; missing, it never tracked.
const protectedList = client.slice(
  client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {"),
  client.indexOf("\n}", client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")),
);
for (const name of ["DoesCamExist", "GetFollowVehicleCamViewMode", "IsGameplayHintActive", "IsScreenFadingOut",
  "GetFinalRenderedCamCoord", "GetFinalRenderedCamRot", "GetRenderingCam", "GetDisabledControlNormal"]) {
  assert.ok(protectedList.includes(`'${name}'`), `${name} must be in PROTECTED_DYNAMIC_FUNCTION_NAMES`);
}

const vector = `
local now = 1000
local world, config, reports, strikes = {}, {}, {}, {}
local function v(x, y, z) return { x = x, y = y, z = z } end
local Trusted = {
    type = type, pcall = pcall, math = math, string = string,
    IsWhitelistedFreeCamera = function() return false end,
    GAMEPLAY_SAMPLE_BATCH_MS = 1000,
}
local trustedSessionState = { installedCameras = {}, installedCameraActionAt = nil }
local function privatePinnedNative(name)
    if world[name] == nil then return nil end
    -- a real native never changes, the test world does: look the value up when the call happens
    return function(...)
        local value = world[name]
        if type(value) == 'function' then return value(...) end
        return value
    end
end
local function native(name, default, ...)
    local value = world[name]
    if type(value) == 'function' then return value(...) end
    if value == nil then return default end
    return value
end
Trusted.foreignNuiFocusExcuses = function()
    return native('IsNuiFocused', true) and not trustedSessionState.nuiFocusOwned
end
local function isDetectionEnabled(name) return config[name] == true end
local enabled = isDetectionEnabled
local function resetStrike(key) strikes[key] = nil end
local function confirm(name, key, threshold, windowMs, reason, grant)
    assert(grant == 'camera')
    if not enabled(name) then strikes[key] = nil return false end
    local s = strikes[key]
    if not s or now - s.start > windowMs then s = { start = now, count = 0 } strikes[key] = s end
    s.count = s.count + 1
    if s.count >= threshold then reports[#reports + 1] = name .. ': ' .. reason strikes[key] = nil return true end
    return false
end
local worker
local threadRuntime = { create = function(fn, name) assert(name == 'freeCam') worker = coroutine.create(fn) end }
local function waitForGameplayDetection(name, ms) assert(name == 'freeCam') coroutine.yield(ms) end
local function commitGameplayDetection(name, ok, err) assert(name == 'freeCam') assert(ok, err) end

${block}

local function base()
    for key in pairs(world) do world[key] = nil end
    for key in pairs(reports) do reports[key] = nil end
    for key in pairs(strikes) do strikes[key] = nil end
    trustedSessionState.installedCameras = {}
    trustedSessionState.installedCameraActionAt = nil
    world.PlayerPedId = 7
    world.GetGameTimer = now
    world.GetRenderingCam = -1
    world.GetEntityCoords = v(0, 0, 0)
    world.GetFinalRenderedCamCoord = v(0, -4, 1)
    world.GetFinalRenderedCamRot = v(0, 0, 0)
    world.GetPedBoneCoords = v(0, 0, 0.7)
    world.GetFollowPedCamViewMode = 1
    world.GetFollowVehicleCamViewMode = 1
    world.IsEntityOnScreen = true
    world.IsPedInAnyVehicle = false
    world.GetDisabledControlNormal = function() return 0.0 end
    for _, name in ipairs({ 'IsPedDeadOrDying', 'IsEntityDead', 'NetworkIsInSpectatorMode',
        'IsPlayerSwitchInProgress', 'IsCutscenePlaying', 'IsNuiFocused', 'IsScreenFadedOut',
        'IsScreenFadingOut', 'IsScreenFadingIn', 'IsCinematicCamRendering',
        'IsCinematicIdleCamRendering', 'IsGameplayHintActive', 'IsFirstPersonAimCamActive',
        'IsCamInterpolating' }) do world[name] = false end
    world.GetNumResources = 0
    config.AntiFreeCam = true
end
local POLL = ${(num("pollMinMs") + num("pollMaxMs")) / 2}
local FLY = ${num("camStepMin") * 2}
local function tick(step)
    now = now + (step or POLL)
    world.GetGameTimer = now
    local ok, err = coroutine.resume(worker)
    assert(ok, err)
end
local function input(ud, lr, lookX)
    world.GetDisabledControlNormal = function(_, control)
        if control == 31 then return ud end
        if control == 30 then return lr end
        return lookX or 0.0
    end
end
local function flyForward(samples, step)
    for _ = 1, samples do
        local c = world.GetFinalRenderedCamCoord
        world.GetFinalRenderedCamCoord = v(c.x, c.y + (step or FLY), c.z)
        tick()
    end
end

base()
world.GetGameTimer = now
assert(coroutine.resume(worker))
tick(3000) -- past the startup settle; this sample is the baseline

-- 1. Gameplay camera flies forward with W, ped stands, no look input: third sample reports.
input(-1.0, 0.0)
flyForward(2)
assert(#reports == 0, "two samples are not enough: " .. table.concat(reports, " | "))
flyForward(1)
assert(#reports == 1 and reports[1]:find('movement keys', 1, true), 'WASD-driven gameplay camera')

-- 2. The same with mouse look input is an orbit, never judged.
input(-1.0, 0.0, 0.4); flyForward(6)
assert(#reports == 1, 'look input excuses the gameplay camera')

-- 3. Camera moves against the input direction: not the input driving it.
input(-1.0, 0.0); flyForward(6, -FLY)
assert(#reports == 1, 'movement opposite to the input')

-- 4. Ped walks with the camera: not a freecam.
for _ = 1, 6 do
    local p = world.GetEntityCoords
    world.GetEntityCoords = v(p.x, p.y + FLY / 2, p.z)
    flyForward(1)
end
assert(#reports == 1, 'ped moving with the camera')

-- 5. A gap beyond maxGapMs breaks the streak.
world.GetEntityCoords = v(0, 0, 0)
flyForward(2); now = now + POLL; flyForward(2)
assert(#reports == 1, 'a stalled sample must restart the series')
flyForward(2)
assert(#reports == 2, 'a contiguous series after the stall still reports')

-- 6. A managed resource camera action opens a 2000ms window.
trustedSessionState.installedCameraActionAt = now
flyForward(math.floor(2000 / POLL) - 1)
assert(#reports == 2, 'no judgement inside the resource camera window')
tick(2000); flyForward(4)
assert(#reports == 3, 'judged again after the window')

-- 7. A script camera the installer attributed to a resource is never judged.
world.GetRenderingCam = 42
trustedSessionState.installedCameras[42] = { resource = 'shop', cameraType = 1 }
flyForward(6)
assert(#reports == 3, 'attributed script camera')

-- 8. Unattributed script camera while an uninstrumented client resource runs: WASD only counts
--    outside the AntiFreeCam distance.
trustedSessionState.installedCameras[42] = nil
world.GetNumResources = 1
world.GetResourceByFindIndex = 'escrowed_housing'
world.GetResourceState = 'started'
world.GetResourceMetadata = function(_, key) return nil end
world.GetNumResourceMetadata = function(_, key) return key == 'client_script' and 1 or 0 end
world.GetFinalRenderedCamCoord = v(0, 0, 1)
tick()
flyForward(5, FLY * 0.7) -- camera stays within 25m of the ped (0..10m), steps still above camStepMin
assert(#reports == 3, 'close unattributed script camera with escrowed resources present')
world.GetFinalRenderedCamCoord = v(0, 30, 1)
tick()
flyForward(3)
assert(#reports == 4, 'unattributed script camera beyond the distance')
-- ... and never the look-away signature in that mode.
input(0.0, 0.0)
world.GetFinalRenderedCamCoord = v(0, 30, 1)
world.IsEntityOnScreen = false
for _ = 1, 6 do tick() end
assert(#reports == 4, 'look-away is not judged on a script camera while attribution is incomplete')

-- 9. Once every client resource is instrumented, an unattributed script camera is judged close too.
world.GetResourceMetadata = function(_, key) return key == 'wails_shared_integration' and '6' or nil end
tick(10001)
for _ = 1, 3 do tick() end
assert(#reports == 5 and reports[5]:find('faced away', 1, true), 'unattributed script camera facing away')

-- 10. Back to the gameplay camera: the ease is settled for 2000ms before any judgement.
world.GetRenderingCam = -1
world.GetFinalRenderedCamCoord = v(0, 4, 1) -- the ped (0,0,0.7) is behind this camera
world.IsEntityOnScreen = false
for _ = 1, math.floor(2000 / POLL) - 1 do tick() end
assert(#reports == 5, 'gameplay camera settling after a script camera')
for _ = 1, 3 do tick() end
assert(#reports == 6 and reports[6]:find('faced away', 1, true), 'gameplay camera facing away')

-- 11. Look-away exclusions: on screen, first person, cinematic, too close, driven vehicle's view mode 4.
for _, setup in ipairs({
    function() world.IsEntityOnScreen = true end,
    function() world.GetFollowPedCamViewMode = 4 end,
    function() world.IsFirstPersonAimCamActive = true end,
    function() world.IsCinematicCamRendering = true end,
    function() world.GetFinalRenderedCamCoord = v(0, 1.0, 1) end,
    function() world.IsPedInAnyVehicle = true; world.GetVehiclePedIsIn = 9
        world.GetPedInVehicleSeat = 7; world.GetFollowVehicleCamViewMode = 4 end,
    function() world.IsPedInAnyVehicle = true; world.GetVehiclePedIsIn = 9
        world.GetPedInVehicleSeat = 8 end,
}) do
    world.IsEntityOnScreen = false; world.GetFollowPedCamViewMode = 1
    world.IsFirstPersonAimCamActive = false; world.IsCinematicCamRendering = false
    world.GetFinalRenderedCamCoord = v(0, 4, 1); world.IsPedInAnyVehicle = false
    world.GetFollowVehicleCamViewMode = 1
    setup()
    for _ = 1, 5 do tick() end
    assert(#reports == 6, 'look-away exclusion')
end

-- 12. The driver's vehicle is the target: a camera 20m ahead of it facing away is judged.
world.IsPedInAnyVehicle = true; world.GetVehiclePedIsIn = 9; world.GetPedInVehicleSeat = 7
world.GetFollowVehicleCamViewMode = 1; world.IsEntityOnScreen = false
world.GetFinalRenderedCamCoord = v(0, 20, 1)
for _ = 1, 3 do tick() end
assert(#reports == 7, 'driver camera facing away from the vehicle')

-- 13. The AntiFreeCam switch off: the worker idles without judging.
config.AntiFreeCam = false
for _ = 1, 5 do tick() end
assert(#reports == 7)
return #reports
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const compiled = lauxlib.luaL_loadstring(L, to_luastring(vector));
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1)));
const ran = lua.lua_pcall(L, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1)));
assert.equal(lua.lua_tointeger(L, -1), 7);
lua.lua_close(L);
console.log("Freecam movement-key / look-away worker under AntiFreeCam (real Lua VM): PASS (13 scenarios)");
