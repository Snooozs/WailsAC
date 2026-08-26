#!/usr/bin/env node
//
// Behavioural test for shared.lua's observation throttle.
//
// Everything else that covers this code is a source assertion. This one lifts the real throttle
// out of shared.lua and runs it in a Lua VM, because two properties of it are load-bearing and
// neither is visible in the source shape:
//
//   - the interval and the detail comparison decide whether ObserveInstalledAction fires, and that
//     call is what opens the 3000ms authorised-action window. Suppress one wrongly and a legitimate
//     action becomes a ban.
//   - the throttle is keyed per target on the server. Collapsing two players into one slot is the
//     false-positive that shipped on 2026-08-26.
//
// It is deliberately independent of how the key is built, so the allocation-free rewrite and any
// future one have to keep the behaviour rather than the shape.
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

const src = readFileSync("Wails/stuff/shared/shared.lua", "utf8");
const throttle = src.slice(
  src.indexOf("local function throttleObservation("),
  src.indexOf("local function reportInstrumentationProfile("),
);

const vector = `
local isServer = ...
local now = 0
local lastObservation = {}
local persistentObservationNatives = { SetEntityInvincible = true }
local wailsRuntimeExportsReady = true
local originalType, originalTostring = type, tostring
function GetGameTimer() return now end
local function observationDetailKey(nativeName, detail) return originalTostring(detail) end
local passed = 0
${throttle}
local function observe(action, nativeName, target, detail)
  if throttleObservation(action, nativeName, target, detail, now) then return end
  passed = passed + 1
end
local function step(ms) now = now + ms end
-- same detail inside the window is suppressed
observe('ui', 'DrawSprite', 1, 'tex'); assert(passed == 1, 'first call must pass')
observe('ui', 'DrawSprite', 1, 'tex'); assert(passed == 1, 'repeat inside window must be dropped')
-- a changed detail is never throttled
observe('ui', 'DrawSprite', 1, 'other'); assert(passed == 2, 'changed detail must pass')
-- the window reopens
step(260); observe('ui', 'DrawSprite', 1, 'other'); assert(passed == 3, 'window must reopen at 250ms')
-- persistent natives use the longer interval
step(300); observe('protection', 'SetEntityInvincible', 1, true); assert(passed == 4)
observe('protection', 'SetEntityInvincible', 1, true); assert(passed == 4, '1000ms interval')
step(1100); observe('protection', 'SetEntityInvincible', 1, true); assert(passed == 5)
-- two targets must never share a slot on the server
step(2000)
observe('movement', 'StartPlayerTeleport', 7, 'x'); observe('movement', 'StartPlayerTeleport', 8, 'x')
if isServer then assert(passed == 7, 'server: each target observed') else assert(passed == 6, 'client: one slot') end
return passed
`;

for (const server of [true, false]) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadstring(L, to_luastring(vector));
  if (status !== lua.LUA_OK) throw new Error("compile: " + lua.lua_tojsstring(L, -1));
  lua.lua_pushboolean(L, server);
  const run = lua.lua_pcall(L, 1, 1, 0);
  if (run !== lua.LUA_OK) throw new Error(`isServer=${server}: ${lua.lua_tojsstring(L, -1)}`);
  console.log(`  isServer=${server}: ${lua.lua_tointeger(L, -1)} observations passed the throttle`);
}

console.log("shared observation throttle semantics: PASS");
