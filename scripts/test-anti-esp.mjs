// Anti ESP (Beta, RuntimeLicenseSettings.AntiESP): pins the rollout rules across Panel, ingress.js,
// server.lua and client.lua, and runs the shipped client block in a real Lua VM against a stubbed
// world. Static only: nothing here is a live FXServer or real-client result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const server = read("../Wails/stuff/server/server.lua");
const ingress = read("../Wails/stuff/server/ingress.js");
const types = read("../Panel/packages/types/src/index.ts");
const configurationPage = read("../Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx");
const bypassEditor = read("../Panel/apps/web/components/bypass-groups-editor.tsx");
const licensesRoute = read("../Panel/apps/server/src/routes/licenses.ts");
const storage = read("../Panel/apps/server/src/lib/license-configuration.ts");

// ---- Rollout: off by default, additive, version-gated, a setting and never a detection key ----
assert.match(types, /AntiESP\?: boolean;/, "AntiESP is an optional runtime setting");
assert.doesNotMatch(
  types.slice(types.indexOf("export const RUNTIME_LICENSE_SETTINGS_DEFAULTS"), types.indexOf("});", types.indexOf("export const RUNTIME_LICENSE_SETTINGS_DEFAULTS"))),
  /AntiESP/,
  "the runtime defaults must not carry it: `false` never travels to a resource that does not know the key",
);
assert.doesNotMatch(
  types.slice(types.indexOf("export const DEFAULT_LICENSE_CONFIGURATION"), types.indexOf("});", types.indexOf("export const DEFAULT_LICENSE_CONFIGURATION"))),
  /AntiESP/,
  "it is a setting, not a detection key",
);
assert.match(types, /if \(input\.AntiESP === true\) \{\s*\n\s*result\.AntiESP = true;\s*\n\s*\} else \{\s*\n\s*delete result\.AntiESP;/, "only an explicit true goes on the wire");
assert.match(types, /ANTI_ESP_SETTING_MIN_VERSION\) < 0\) \{\s*\n\s*delete runtimeSettings\.AntiESP;/, "older resources never see the key");
assert.match(storage, /AntiESP: false,/, "storage default is off");
assert.match(storage, /AntiESP: supportedSettings\.AntiESP === true,/, "a non-boolean stored value reads as off");
assert.match(licensesRoute, /settings\.AntiESP !== undefined && typeof settings\.AntiESP !== "boolean"/);
assert.match(ingress, /ROLLING_RUNTIME_SETTING_KEYS = new Set\(\[[\s\S]*?'AntiESP',[\s\S]*?\]\)/, "ingress.js allowlist");
assert.match(ingress, /value\.AntiESP === undefined \|\| typeof value\.AntiESP === 'boolean'/, "ingress.js validator");
assert.match(server, /AntiESP = true,\s*\n\s*RequireDiscord = true,/, "server.lua boolean key table");
assert.match(server, /if clean\.AntiESP == nil then clean\.AntiESP = false end/, "server.lua default");

// ---- Panel: Beta card, performance confirmation before the first enable, bypass scope ----
assert.match(configurationPage, /id="setting-AntiESP"[\s\S]{0,400}\bbeta\b[\s\S]{0,400}warningLabel="Performance"/, "Beta badge and a visible performance warning");
assert.match(configurationPage, /onCheckedChange=\{setAntiEsp\}/, "enabling goes through the confirmation");
assert.match(configurationPage, /const setAntiEsp = \(checked: boolean\) => \{\s*\n\s*if \(checked\) \{[\s\S]{0,200}setAntiEspDialogOpen\(true\);\s*\n\s*return;/, "enabling only opens the dialog");
assert.match(configurationPage, /Enable Anti ESP Beta\?/);
assert.match(configurationPage, /disabled=\{!allAntiEspWarningsAccepted\}/, "every acknowledgement is required");
assert.match(bypassEditor, /item: "AntiESP"/, "a bypass group can be scoped to AntiESP");
// A customer-facing text never explains how it works (AGENTS.md).
const description = configurationPage.match(/key === "AntiESP"\) \{\s*\n\s*return "([^"]+)"/)[1];
assert.doesNotMatch(description, /origin|0,0,0|coordinate|occlu|native|teleport|position/i, "the description must not explain the mechanism");

// ---- Client: pinned natives, literal exec call outside pcall, view-only block ----
const startMarker = "-- Anti ESP (Beta, RuntimeLicenseSettings.AntiESP";
const endMarker = "-- Victim restore:";
const start = client.indexOf(startMarker);
const end = client.indexOf(endMarker, start);
assert.ok(start > 0 && end > start, "Anti ESP block not found");
const segment = client.slice(start, end);
const block = segment.slice(segment.indexOf("\ndo\n") + 1);

const protectedList = client.slice(
  client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {"),
  client.indexOf("\n}", client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")),
);
for (const name of ["GetActivePlayers", "NetworkGetPlayerCoords", "GetPlayerPed", "PlayerId", "IsEntityOccluded",
  "IsEntityVisible", "GetScreenCoordFromWorldCoord", "SetEntityCoords", "GetGameTimer"]) {
  assert.ok(protectedList.includes(`'${name}'`), `${name} must be pinned`);
}
const setCalls = block.match(/privatePinnedNative\('SetEntityCoords'\)\(/g) ?? [];
assert.equal(setCalls.length, 1, "exactly one SetEntityCoords call, as a literal pinned call");
assert.doesNotMatch(
  block.split("\n").filter((line) => line.includes("privatePinnedNative('SetEntityCoords')(")).join("\n"),
  /pcall/,
  "the guarded native must not run inside a pcall frame",
);
assert.match(block, /Trusted\.pcall\(E\.sweep\)/, "all reads run in one pcall per pass");
assert.doesNotMatch(block.replace(/--[^\n]*/g, ""), /GetEntityCoords|IsEntityOnScreen/, "the in-view question never reads the hidden ped's own position");
assert.doesNotMatch(block.replace(/--[^\n]*/g, ""), /secureSend|TriggerServerEvent|reportTamper|trustedBanPlayer|report\(/, "view-only: no report, no ban, no server traffic");
assert.match(block, /if Trusted\.type\(data\.enabled\) ~= 'boolean' then return false, 'invalid_enabled' end/);
assert.match(block, /if trustedSessionState\.sessionAdmittedAt == 0 then return true end/, "not before admission");
assert.match(block, /NetworkIsInSpectatorMode/, "never while spectating");
// AntiWallHits must not judge a victim this feature holds at the origin.
assert.match(
  client,
  /if wallHits and not \(Trusted\.type\(Trusted\.IsAntiEspHidden\) == 'function'\s*\n\s*and Trusted\.IsAntiEspHidden\(victim\)\)/,
);
// Cost levers keep their documented shape.
const constant = (name) => Number(block.match(new RegExp(`${name} = ([0-9.]+)`))[1]);
assert.ok(constant("MARGIN") > 0 && constant("MARGIN") < 0.5);
assert.ok(constant("CHECK_EVERY") >= 1);
assert.ok(constant("IDLE_WAIT_MS") >= 500, "disabled means asleep");

// ---- Behaviour ----
// Every scenario loads a fresh copy of the shipped block against its own stubbed world: the block
// binds its natives once per thread start, so replacing a stub afterwards goes through `impl`.
assert.ok(!block.includes("]==]"), "the block must be embeddable in a Lua long string");
const program = `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end

local BLOCK = [==[
${block}
]==]

local NATIVES = {
    'GetActivePlayers', 'PlayerId', 'GetPlayerPed', 'GetGameTimer', 'IsEntityOccluded', 'IsEntityVisible',
    'NetworkGetPlayerCoords', 'GetScreenCoordFromWorldCoord', 'NetworkIsInSpectatorMode',
    'IsCutscenePlaying', 'IsPlayerSwitchInProgress', 'SetEntityCoords',
}

local function new()
    local S = { clock = 10000, sets = {}, occluded = {}, invisible = {}, screen = {}, asked = {} }
    S.impl = {
        GetActivePlayers = function() return { 1, 2, 3 } end,
        PlayerId = function() return 1 end,
        GetPlayerPed = function(id) return 100 + id end,
        GetGameTimer = function() return S.clock end,
        IsEntityOccluded = function(ped) return S.occluded[ped] == true end,
        IsEntityVisible = function(ped) return S.invisible[ped] ~= true end,
        NetworkGetPlayerCoords = function() return { x = 10.0, y = 20.0, z = 30.0 } end,
        GetScreenCoordFromWorldCoord = function(x)
            S.asked[#S.asked + 1] = x
            local s = S.screen[x] or { true, 0.5, 0.5 }
            return s[1], s[2], s[3]
        end,
        NetworkIsInSpectatorMode = function() return false end,
        IsCutscenePlaying = function() return false end,
        IsPlayerSwitchInProgress = function() return false end,
        SetEntityCoords = function(ped, x, y, z) S.sets[#S.sets + 1] = { ped = ped, x = x, y = y, z = z } end,
    }
    S.world = {}
    for _, name in ipairs(NATIVES) do
        S.world[name] = function(...) return S.impl[name](...) end
    end
    S.handlers = {}
    S.admission = { sessionAdmittedAt = 1 }
    local env = {
        Trusted = {
            type = type, pcall = pcall, math = math, string = string,
            Citizen = { Wait = function(ms) coroutine.yield(ms) end },
            devLog = function() end,
        },
        protectedDynamicFunctions = S.world,
        privatePinnedNative = function(name)
            local fn = S.world[name]
            if type(fn) == 'function' then return fn end
            return nil
        end,
        secureControlHandlers = S.handlers,
        trustedSessionState = S.admission,
        clientDevMode = false,
        threadRuntime = { create = function(fn) S.thread = coroutine.create(fn) end },
    }
    S.env = env
    assert(load(BLOCK, 'anti-esp-block', 't', env))()
    function S.pump(passes)
        for _ = 1, passes do
            local ok, wait = coroutine.resume(S.thread)
            if not ok then error('thread died: ' .. tostring(wait), 0) end
            S.clock = S.clock + (type(wait) == 'number' and wait or 0) + 1
        end
    end
    function S.count(ped)
        local n = 0
        for _, set in ipairs(S.sets) do if set.ped == ped then n = n + 1 end end
        return n
    end
    function S.hidden(ped) return env.Trusted.IsAntiEspHidden(ped) end
    function S.enable(on) return S.handlers.anti_esp({ enabled = on }) end
    return S
end

-- Off by default: asleep, nothing moves, nothing is even read.
do
    local S = new()
    local reads = 0
    S.impl.IsEntityOccluded = function() reads = reads + 1; return true end
    S.pump(40)
    check('disabled by default: no set', #S.sets, 0)
    check('and no player is read', reads, 0)
end

-- The handler only accepts a boolean.
do
    local S = new()
    local ok, why = S.handlers.anti_esp({ enabled = 'yes' })
    check('a non-boolean is rejected', ok, false)
    check('with a reason', why, 'invalid_enabled')
    check('a missing field is rejected', (S.handlers.anti_esp({})), false)
    check('a boolean is accepted', S.enable(true), true)
end

-- Not before admission.
do
    local S = new()
    S.admission.sessionAdmittedAt = 0
    S.enable(true)
    S.occluded[102] = true
    S.pump(60)
    check('not admitted: nothing is hidden', #S.sets, 0)
    S.admission.sessionAdmittedAt = 1
    S.pump(60)
    check('admitted: hidden', S.count(102) > 20, true)
end

-- A player in view and occluded is held at the origin every pass, a visible one is left alone.
do
    local S = new()
    S.enable(true)
    S.occluded[102] = true
    S.pump(80)
    check('an occluded player in view is hidden', S.count(102) > 20, true)
    check('at the origin', S.sets[1].x == 0.0 and S.sets[1].y == 0.0 and S.sets[1].z == 0.0, true)
    check('a visible player is left alone', S.count(103), 0)
    check('the hidden player is reported to AntiWallHits', S.hidden(102), true)
    check('the visible one is not', S.hidden(103), false)
    check('the screen test uses the network position', S.asked[1], 10.0)
end

-- Leaving the view ends the hiding within one poll interval; behind the camera counts too; the
-- edge margin protects again before the player is really on screen.
do
    local S = new()
    S.enable(true)
    S.occluded[102] = true
    S.pump(60)
    check('hidden while in view', S.count(102) > 10, true)
    S.screen[10.0] = { true, 1.6, 0.5 }
    S.pump(40)
    local before = #S.sets
    S.pump(60)
    check('out of view: no more sets', #S.sets, before)
    check('and no longer reported as hidden', S.hidden(102), false)
    S.screen[10.0] = { false, 0.0, 0.0 }
    S.pump(40)
    before = #S.sets
    S.pump(40)
    check('behind the camera: untouched', #S.sets, before)
    S.screen[10.0] = { true, 1.05, 0.5 }
    S.pump(60)
    check('inside the margin: protected again', #S.sets > before, true)
end

-- An occluded player that was never in view is never moved, however long we watch.
do
    local S = new()
    S.enable(true)
    S.occluded[102] = true
    S.screen[10.0] = { true, -0.5, 0.5 }
    S.pump(200)
    check('an occluded player out of view is never touched', #S.sets, 0)
end

-- Unreadable positions fail open: protected, never ignored.
do
    local S = new()
    S.enable(true)
    S.occluded[102] = true
    S.impl.NetworkGetPlayerCoords = function() return nil end
    S.pump(80)
    check('an unreadable network position keeps the player protected', S.count(102) > 20, true)
    local S2 = new()
    S2.enable(true)
    S2.occluded[102] = true
    S2.impl.NetworkGetPlayerCoords = function() return { x = 0.0, y = 0.0, z = 0.0 } end
    S2.pump(80)
    check('a zero position is treated as unreadable', S2.count(102) > 20, true)
end

-- Without the optional native the gate is off and every occluded player is protected.
do
    local S = new()
    S.world.NetworkGetPlayerCoords = nil
    S.enable(true)
    S.occluded[102] = true
    S.screen[10.0] = { true, -0.5, 0.5 }
    S.pump(80)
    check('no gate: still protected', S.count(102) > 20, true)
end

-- An invisible player is held too; an unknown answer never hides anyone.
do
    local S = new()
    S.enable(true)
    S.invisible[102] = true
    S.pump(80)
    check('an invisible player is hidden', S.count(102) > 20, true)
    local S2 = new()
    S2.enable(true)
    S2.impl.IsEntityVisible = function() return nil end
    S2.pump(80)
    check('an unknown visibility answer hides nobody', #S2.sets, 0)
end

-- BOOL natives that answer 1/0 behave like true/false.
do
    local S = new()
    S.enable(true)
    S.impl.IsEntityOccluded = function(ped) return ped == 102 and 1 or 0 end
    S.pump(80)
    check('numeric true hides', S.count(102) > 20, true)
    check('numeric false does not', S.count(103), 0)
end

-- Spectating suspends it and drops the state; it resumes afterwards.
do
    local S = new()
    S.enable(true)
    S.occluded[102] = true
    S.pump(60)
    check('hiding before the suspend', S.count(102) > 20, true)
    S.impl.NetworkIsInSpectatorMode = function() return true end
    S.pump(220) -- the suspend check runs every 500 ms of game time
    local before = #S.sets
    S.pump(60)
    check('spectating: nothing is hidden', #S.sets, before)
    check('and the state is dropped', S.hidden(102), false)
    S.impl.NetworkIsInSpectatorMode = function() return false end
    S.pump(260)
    check('it resumes afterwards', #S.sets > before, true)
    S.impl.IsCutscenePlaying = function() return true end
    S.pump(220)
    before = #S.sets
    S.pump(60)
    check('a cutscene suspends it too', #S.sets, before)
end

-- A switch-off from the server stops everything and clears the state.
do
    local S = new()
    S.enable(true)
    S.occluded[102] = true
    S.pump(60)
    S.enable(false)
    S.pump(30)
    local before = #S.sets
    S.pump(60)
    check('disabled again: no more sets', #S.sets, before)
    check('and no hidden state', S.hidden(102), false)
end

-- A sweep that keeps failing stops the feature instead of looping on errors; off and on recovers.
do
    local S = new()
    S.enable(true)
    S.impl.IsEntityOccluded = function() error('boom') end
    S.pump(400)
    check('repeated errors stop the feature', #S.sets, 0)
    S.impl.IsEntityOccluded = function(ped) return ped == 102 end
    S.pump(40)
    check('it stays stopped until the server switches it', #S.sets, 0)
    S.enable(false)
    S.enable(true)
    S.pump(80)
    check('a switch off and on recovers it', S.count(102) > 20, true)
end

-- A missing required native turns the feature off for good rather than guessing.
do
    local S = new()
    S.world.IsEntityVisible = nil
    S.enable(true)
    S.occluded[102] = true
    S.pump(120)
    check('a missing required native disables it', #S.sets, 0)
end

return cases
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const status = lauxlib.luaL_dostring(L, to_luastring(program));
if (status !== lua.LUA_OK) {
  const message = to_jsstring(lua.lua_tostring(L, -1));
  assert.fail(`anti-esp vector failed: ${message}`);
}
const cases = lua.lua_tointeger(L, -1);
console.log(`Anti ESP (real Lua VM): PASS (${cases} cases)`);
