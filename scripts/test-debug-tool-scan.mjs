#!/usr/bin/env node

// Two additions to the server-tamper path, both real code checked against the shipped file, not a
// live FXServer test:
// (1) the debug/analysis-tool scan (Wireshark/Fiddler/etc.) re-runs on a recurring timer instead
//     of only once at boot, so a tool started after boot is not missed for the rest of the session.
// (2) reportServerTamper itself is DevMode-aware: Anti-Crack's existing DevMode exemption
//     (Panel-side blacklistUnlessDevMode) already suppresses the ban this would cause, but the
//     LOCAL, immediate consequence (every current player kicked, gate locked) did not honour that
//     exemption yet - it does now, and only when two independently-written signals both agree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverLua = fs.readFileSync(path.join(ROOT, "Wails/stuff/server/server.lua"), "utf8").replace(/\r\n/g, "\n");

const between = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `markers not found: ${start} .. ${end}`);
  return source.slice(from, to);
};

const devModeConfirmedBlock = between(
  serverLua,
  "WailsSessionSecurityPrivate.devModeConfirmed = function()",
  "\nlocal function reportServerTamper(reason)",
);
assert.match(devModeConfirmedBlock, /return DEV == true and Wails\.RuntimeSettings\.DevMode == true/);

const tamperBlock = between(
  serverLua,
  "local function reportServerTamper(reason)",
  "\n    -- Retries a few times before giving up.",
);
assert.match(tamperBlock, /if WailsSessionSecurityPrivate\.devModeConfirmed\(\) then/);
assert.match(tamperBlock, /logDev\('server tamper suppressed by DevMode/);
// The suppression must return before the gate lock and before the network round-trip - not after,
// and not merely skip one of the two.
const suppressAt = tamperBlock.indexOf("if WailsSessionSecurityPrivate.devModeConfirmed()");
assert.ok(suppressAt < tamperBlock.indexOf("lockProtectionGate("), "suppression must precede lockProtectionGate");
assert.ok(tamperBlock.indexOf("return", suppressAt) < tamperBlock.indexOf("lockProtectionGate("), "the suppressed branch must return before the gate lock");

const scanBlock = between(
  serverLua,
  "local DEBUG_TOOL_RESCAN_INTERVAL_MS = 90000",
  "\n    scanDebugToolsPeriodically()\n",
);
assert.match(scanBlock, /Citizen\.SetTimeout\(DEBUG_TOOL_RESCAN_INTERVAL_MS, function\(\)/);
assert.match(scanBlock, /reportServerTamper\('debug\/analysis tool detected \(periodic scan\): ' \.\. tostring\(rescanTool\)\)/);
// A clean scan must reschedule itself (else the periodic re-check silently stops after the first
// clean tick, functionally reverting to the old boot-only behaviour).
assert.match(scanBlock, /scanDebugToolsPeriodically\(\)\s*\n\s*end\)\s*\n\s*end/);

function runLua(body) {
  // Extraction stops right at the DevMode branch (before the retry/blacklist round-trip further
  // down reportServerTamper, which is unrelated to what this test verifies) - closed with a plain
  // 'end' below. That is real, un-truncated code for every line this test asserts on; only the
  // retry loop past it is left out.
  const source = `
local events = {}
local Wails = { RuntimeSettings = { DevMode = false } }
local DEV = false
local WailsSessionSecurityPrivate = {}
local function logWarn(msg) events[#events + 1] = { 'warn', msg } end
local function logDev(msg) events[#events + 1] = { 'dev', msg } end
local function lockProtectionGate(reason, hard) events[#events + 1] = { 'lock', reason, hard } end
${devModeConfirmedBlock}
${tamperBlock}
end
${body}
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `debug-tool-scan vector must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
  } finally {
    lua.lua_close(state);
  }
}

runLua(`
-- DevMode off (either signal false, or both): full enforcement, exactly as before this change.
reportServerTamper('debug/analysis tool detected: fiddler.exe')
assert(#events == 2, 'expected warn+lock, got ' .. #events)
assert(events[1][1] == 'warn' and events[2][1] == 'lock' and events[2][3] == true)
`);

runLua(`
-- Only DEV true, Wails.RuntimeSettings.DevMode false: must NOT suppress (single-signal tamper of
-- just the local variable must not be enough to escape enforcement).
DEV = true
reportServerTamper('x')
assert(#events == 2 and events[2][1] == 'lock', 'a single true signal must not suppress enforcement')
`);

runLua(`
-- Only Wails.RuntimeSettings.DevMode true, DEV false: same, must not suppress either.
Wails.RuntimeSettings.DevMode = true
reportServerTamper('x')
assert(#events == 2 and events[2][1] == 'lock', 'a single true signal must not suppress enforcement')
`);

runLua(`
-- Both true: suppressed. No gate lock, no network round-trip - only a dev log.
DEV = true
Wails.RuntimeSettings.DevMode = true
reportServerTamper('debug/analysis tool detected: fiddler.exe')
assert(#events == 2, 'expected warn+dev only, got ' .. #events)
assert(events[1][1] == 'warn' and events[2][1] == 'dev')
assert(tostring(events[2][2]):find('debug/analysis tool detected: fiddler.exe', 1, true), 'the suppressed dev log must still name the real reason')
`);

console.log("Debug-tool scan + DevMode-aware server tamper: PASS (periodic rescan reschedules itself, suppression requires two independent DevMode signals, never a partial suppression)");
