#!/usr/bin/env node

// Anti-Loop-Heartbeat (AGENTS.md "Resource-Interlock"): every heartbeat/liveness state is keyed by
// `src` and clears on reconnect, so nothing stopped a script from reconnecting indefinitely to
// dodge ever completing the heartbeat sequence. This is a persistent (per license, survives
// reconnect), non-ban retry throttle - runs the shipped functions in a real Lua VM, NOT a live
// FXServer test.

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

const limitsDecl = between(
  serverLua,
  "WailsSessionSecurityPrivate.admissionLoopLimits = {",
  "\n",
);
assert.match(limitsDecl, /failureWindowMs = 900000, failureThreshold = 8, cooldownMs = 600000/);

const functionsBlock = between(
  serverLua,
  "WailsSessionSecurityPrivate.recordAdmissionFailure = function(license)",
  "\nWailsSessionSecurityPrivate.disconnectClientSession = function(src, message)",
);
assert.match(functionsBlock, /WailsSessionSecurityPrivate\.recordAdmissionFailure = function/);
assert.match(functionsBlock, /WailsSessionSecurityPrivate\.clearAdmissionFailures = function/);
assert.match(functionsBlock, /WailsSessionSecurityPrivate\.admissionCoolingDown = function/);
// Deliberately never a ban path (recordAdmissionFailure only ever sets cooldownUntil, and
// admissionCoolingDown only ever gates connections) - a flaky connection can legitimately fail
// admission repeatedly, and turning that into a ban is a different, bigger decision.
assert.doesNotMatch(functionsBlock, /reportAndBanPlayer|BanPlayer|blacklist/i);

const disconnectBlock = between(
  serverLua,
  "WailsSessionSecurityPrivate.disconnectClientSession = function(src, message)",
  "\nWailsSessionSecurityPrivate.provenClientTamperContexts",
);
assert.match(disconnectBlock, /if not liveness or not liveness\.clientReadyIssued then\n\s+WailsSessionSecurityPrivate\.recordAdmissionFailure\(GetPlayerIdentifierByType\(src, 'license'\)\)/);

// The success path must clear the log, and it must sit inside the same admission gate
// (heartbeatTotal/liveState/policy all current) as the real ready_issued transition - not a
// separate, potentially-earlier hook that could clear a genuine attacker's count prematurely.
const readyBlock = between(serverLua, "state.clientReadyIssued = true", "\n    end\n    if state.heartbeatTotal >= CROSS_CHANNEL_REQUIRED_SUCCESSES");
assert.match(readyBlock, /WailsSessionSecurityPrivate\.clearAdmissionFailures\(GetPlayerIdentifierByType\(src, 'license'\)\)/);

// playerConnecting must gate on this before the bypass-exemptible checks (AntiConnectionDupe etc.)
// - same non-exemptible boundary as heartbeat/liveness itself.
const connectingBlock = between(serverLua, "AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)", "if not WailsSessionSecurityPrivate.hasGameplayBypass(src) then");
assert.match(connectingBlock, /WailsSessionSecurityPrivate\.admissionCoolingDown\(GetPlayerIdentifierByType\(src, 'license'\)\)/);
assert.match(connectingBlock, /deferrals\.done\('\[WailsAC\] Too many failed connection attempts/);

function runLua(body) {
  const source = `
local WailsSessionSecurityPrivate = { admissionFailureLog = {} }
function WailsSessionSecurityPrivate.timerElapsed(later, earlier)
  local modulus = 2^32
  local delta = ((later % modulus) - (earlier % modulus)) % modulus
  if delta >= modulus / 2 then delta = delta - modulus end
  return delta >= 0 and delta or 0
end
function WailsSessionSecurityPrivate.timerReached(now, deadline)
  local d = ((now % 2^32) - (deadline % 2^32)) % 2^32
  if d >= 2^32 / 2 then d = d - 2^32 end
  return d >= 0
end
local clock = 0
local GetGameTimer = function() return clock end
${limitsDecl}
${functionsBlock}
${body}
`;
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : `admission-loop vector must compile: ${to_jsstring(lua.lua_tostring(state, -1))}`);
    const ran = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
  } finally {
    lua.lua_close(state);
  }
}

runLua(`
-- below threshold: never cools down
for i = 1, 7 do WailsSessionSecurityPrivate.recordAdmissionFailure('lic1') end
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == false, '7 failures must not trigger a cooldown (threshold is 8)')
-- the 8th failure trips it
WailsSessionSecurityPrivate.recordAdmissionFailure('lic1')
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == true, 'the 8th failure within the window must trigger a cooldown')
-- a different license is never affected
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic2') == false, 'the cooldown must be per license')
`);

runLua(`
for i = 1, 8 do WailsSessionSecurityPrivate.recordAdmissionFailure('lic1') end
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == true)
clock = clock + 600000 - 1
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == true, 'cooldown must still hold 1ms before it elapses')
clock = clock + 1
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == false, 'cooldown must clear once elapsed')
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == false, 'a cleared cooldown must not resurrect itself')
`);

runLua(`
-- a successful admission (clearAdmissionFailures) resets an in-progress count, not just a tripped cooldown
for i = 1, 7 do WailsSessionSecurityPrivate.recordAdmissionFailure('lic1') end
WailsSessionSecurityPrivate.clearAdmissionFailures('lic1')
WailsSessionSecurityPrivate.recordAdmissionFailure('lic1')
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == false, 'a clear must reset the count, not just the cooldown flag')
`);

runLua(`
-- failures older than the window do not accumulate towards a fresh streak
for i = 1, 7 do WailsSessionSecurityPrivate.recordAdmissionFailure('lic1') end
clock = clock + 900001 -- just past failureWindowMs
WailsSessionSecurityPrivate.recordAdmissionFailure('lic1')
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == false, 'a failure after the window expired must start a fresh count, not extend the old one')
`);

runLua(`
-- GetGameTimer wraparound (AGENTS.md "keine stillen Zeitbasis-Annahmen"): a cooldown armed just
-- before wrap must still correctly clear once real elapsed time passes wrap.
clock = 2^32 - 100
for i = 1, 8 do WailsSessionSecurityPrivate.recordAdmissionFailure('lic1') end
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == true)
clock = (clock + 600000) % 2^32 -- wraps
assert(WailsSessionSecurityPrivate.admissionCoolingDown('lic1') == false, 'cooldown must clear correctly across a GetGameTimer wrap')
`);

runLua(`
-- non-string/empty license is a safe no-op everywhere, never throws, never blocks
WailsSessionSecurityPrivate.recordAdmissionFailure(nil)
WailsSessionSecurityPrivate.recordAdmissionFailure('')
WailsSessionSecurityPrivate.clearAdmissionFailures(nil)
assert(WailsSessionSecurityPrivate.admissionCoolingDown(nil) == false)
assert(WailsSessionSecurityPrivate.admissionCoolingDown('') == false)
`);

console.log("Anti-Loop-Heartbeat: PASS (persistent per-license retry throttle - threshold, cooldown, decay, window expiry, GetGameTimer wrap, never a ban path, wired into playerConnecting/disconnectClientSession/ready_issued)");
