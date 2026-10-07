// Admission while a locally accepted ban is still being reconciled: runs the shipped readiness
// predicate and localBanAdmissionWindow from server.lua in a real Lua VM. A ban this server accepted
// must not turn away players who are loading in; every real reconciliation problem still must.
// Static/fengari only: nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const server = fs.readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const startMarker = "WailsSessionSecurityPrivate.isProtectionReadyForAdmission = function(requireOpenGate)";
const endMarker = "local function openProtectionGate()";
const start = server.indexOf(startMarker);
const end = server.indexOf(endMarker, start);
assert.ok(start > 0 && end > start, "admission block not found");
const block = server.slice(start, end);

const program = `
local protectionGateOpen = true
local banListLoaded = true
local connected = true
local clock = 1000
local function GetGameTimer() return clock end
local function ingress() return { wailsIsConnected = function() return connected end } end
local OFFLINE_STATE
local function fresh()
    OFFLINE_STATE = {
        active = false, spoolHealthy = true, pendingBans = {}, queueOverflowed = false,
        faultLatched = false, interruptionActive = false, localBanOnly = false, deadline = 0,
    }
end
local WailsSessionSecurityPrivate = {
    authConfigurationReady = true, policySynchronized = true, integrityAccepted = true,
    bootPreflightComplete = true, requiredServerPermissionsReady = true, updatePending = false,
    fxServerDetectionProtectionsReady = true, sharedInstallerAdmissionState = 'strict_ready',
    timerReached = function(now, deadline) return now >= deadline end,
}
${block}
local function ready() return WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true) end
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end
local function acceptLocalBan()
    OFFLINE_STATE.active = true
    OFFLINE_STATE.localBanOnly = true
    OFFLINE_STATE.deadline = clock + 120000
    OFFLINE_STATE.pendingBans = { { banId = 'a' } }
end

fresh()
check('idle server admits', ready(), true)

fresh() acceptLocalBan()
check('a locally accepted ban keeps admission open', ready(), true)

fresh() acceptLocalBan() clock = clock + 119999
check('still open just before the grace deadline', ready(), true)
clock = clock + 1
check('closed once the grace deadline passes', ready(), false)
clock = 1000

fresh() acceptLocalBan() OFFLINE_STATE.interruptionActive = true
check('a connection interruption closes admission', ready(), false)

fresh() acceptLocalBan() OFFLINE_STATE.localBanOnly = false
check('a backlog that was not opened by a live ban stays closed', ready(), false)

fresh() acceptLocalBan() OFFLINE_STATE.faultLatched = true
check('a latched fault closes admission', ready(), false)

fresh() acceptLocalBan() OFFLINE_STATE.queueOverflowed = true
check('a queue overflow closes admission', ready(), false)

fresh() acceptLocalBan() OFFLINE_STATE.spoolHealthy = false
check('an unhealthy spool closes admission', ready(), false)

fresh() acceptLocalBan() connected = false
check('a dead socket still closes admission', ready(), false)
connected = true

fresh() acceptLocalBan() banListLoaded = false
check('an unloaded ban list still closes admission', ready(), false)
banListLoaded = true

fresh() acceptLocalBan() protectionGateOpen = false
check('a closed gate still closes admission', ready(), false)
protectionGateOpen = true

-- Pending bans without the local-ban window (restart recovery) must not admit even when not active.
fresh() OFFLINE_STATE.pendingBans = { { banId = 'b' } }
check('queued bans from a previous boot keep admission closed', ready(), false)

fresh() OFFLINE_STATE.active = true
check('an active offline mode without a local ban stays closed', ready(), false)
return cases
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
assert.equal(lauxlib.luaL_loadstring(L, to_luastring(program)), lua.LUA_OK, to_jsstring(lua.lua_tostring(L, -1) || to_luastring("")));
const status = lua.lua_pcall(L, 0, 1, 0);
if (status !== lua.LUA_OK) throw new Error(`admission window vector failed: ${to_jsstring(lua.lua_tostring(L, -1))}`);
console.log(`Admission window for locally accepted bans (real Lua VM): PASS (${lua.lua_tointeger(L, -1)} cases)`);
lua.lua_close(L);
