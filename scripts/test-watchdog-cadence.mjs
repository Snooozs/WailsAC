// Pins the two watchdog changes made on 2026-09-02, both of which trade coverage frequency for
// frame time and therefore must not be allowed to drift silently.
//
// 1. The banPlayer authority vote was a five-entry table plus a 5x5 nested loop, rebuilt on every
//    sub-tick. It is now allocation-free and index-free. This file proves the rewrite is exact over
//    all 3125 five-slot patterns, in a real Lua VM, against the loop it replaced - the same way the
//    gameplay owner vote is pinned in test-wails-security.mjs.
//
// 2. The callback-cell verification inside the protected-event record audit now runs on a period
//    DERIVED from NATIVE_SLOT_GUARD_INTERVAL_MS rather than every pass. The relationship is the
//    thing under test, not the two numbers: a later change to the watchdog interval must not
//    silently stretch the window in which a swapped handler body goes unnoticed.

import assert from "node:assert";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8");

// --- 1. banPlayer authority vote, exhaustively, in a real Lua VM -------------------------------

const voteStart = client.indexOf("                local authorityA = trustedDebugReferenceBaseline.banPlayerAuthorityA");
assert.ok(voteStart > 0, "could not find the banPlayer authority vote block");
const voteEnd = client.indexOf("                expectedBanPlayer = bestCandidate", voteStart);
assert.ok(voteEnd > voteStart, "could not find the end of the banPlayer authority vote block");

let voteBody = client.slice(voteStart, voteEnd);
// Feed the five slots in as parameters instead of reading them off the baseline table. Only the
// five reads are substituted; the tally and the tie-break below them are used verbatim.
for (const slot of ["A", "B", "C", "D", "E"]) {
  const read = `local authority${slot} = trustedDebugReferenceBaseline.banPlayerAuthority${slot}`;
  assert.ok(voteBody.includes(read), `vote block no longer reads banPlayerAuthority${slot} directly`);
  voteBody = voteBody.replace(read, `local authority${slot} = slot${slot}`);
}
assert.ok(
  voteBody.includes("bestCandidate, bestVotes = authorityA, votesA"),
  "vote block no longer seeds the tie-break from position A",
);

const harness = `
local function productionVote(slotA, slotB, slotC, slotD, slotE)
${voteBody}
    return bestCandidate, bestVotes
end

-- The exact loop the rewrite replaced, kept here as the reference.
local function referenceVote(slotA, slotB, slotC, slotD, slotE)
    local authorities = { slotA, slotB, slotC, slotD, slotE }
    local bestCandidate, bestVotes = authorities[1], 0
    for candidateIndex = 1, 5 do
        local votes = 0
        for comparisonIndex = 1, 5 do
            if authorities[comparisonIndex] == authorities[candidateIndex] then
                votes = votes + 1
            end
        end
        if votes > bestVotes then
            bestCandidate, bestVotes = authorities[candidateIndex], votes
        end
    end
    return bestCandidate, bestVotes
end

-- Five distinct sentinel values stand in for the five distinct function references the real slots
-- hold. Identity comparison is all either implementation does with them.
local values = { 'a', 'b', 'c', 'd', 'e' }
local checked = 0
for a = 1, 5 do
  for b = 1, 5 do
    for c = 1, 5 do
      for d = 1, 5 do
        for e = 1, 5 do
          local pa, pv = productionVote(values[a], values[b], values[c], values[d], values[e])
          local ra, rv = referenceVote(values[a], values[b], values[c], values[d], values[e])
          if pa ~= ra or pv ~= rv then
            return 'MISMATCH at ' .. a .. b .. c .. d .. e
              .. ' production=' .. tostring(pa) .. '/' .. tostring(pv)
              .. ' reference=' .. tostring(ra) .. '/' .. tostring(rv)
          end
          checked = checked + 1
        end
      end
    end
  end
end
return 'OK ' .. checked
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
assert.equal(
  lauxlib.luaL_loadstring(L, to_luastring(harness)),
  lua.LUA_OK,
  "banPlayer vote harness failed to compile: " + to_jsstring(lua.lua_tostring(L, -1) || to_luastring("")),
);
assert.equal(
  lua.lua_pcall(L, 0, 1, 0),
  lua.LUA_OK,
  "banPlayer vote harness raised: " + to_jsstring(lua.lua_tostring(L, -1) || to_luastring("")),
);
const voteResult = to_jsstring(lua.lua_tostring(L, -1));
assert.ok(voteResult.startsWith("OK "), voteResult);
assert.equal(voteResult, "OK 3125", "expected all 3125 five-slot patterns to be covered");

// The whole point of the rewrite: no per-tick table, no 50 table indices.
assert.doesNotMatch(
  voteBody,
  /local authorities = \{/,
  "the authority vote must not rebuild a table on every sub-tick again",
);
assert.doesNotMatch(
  voteBody,
  /for candidateIndex = 1, 5 do/,
  "the authority vote must not go back to the nested index loop",
);

// --- 2. Callback-cell cadence is a relationship, not a second magic number ---------------------

// Both slot watchdogs run one full pass per WATCHDOG_SWEEP_PERIOD_MS (since 2026-10-01; before that
// they shared NATIVE_SLOT_GUARD_INTERVAL_MS with the tamper flush).
const intervalMatch = client.match(/^Trusted\.WATCHDOG_SWEEP_PERIOD_MS = (\d+)$/m);
assert.ok(intervalMatch, "could not read WATCHDOG_SWEEP_PERIOD_MS");
const intervalMs = Number(intervalMatch[1]);
assert.match(client, /local sweepInterval = Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ SWEEP_PHASES\)/);
assert.match(client, /local integrityInterval = Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ INTEGRITY_PHASES\)/);
{
  // The first five windows of both watchdogs run at boot pace (one full sweep every 2 s) so the first security
  // pulse (which the server waits for before releasing the spawn bucket) does not take a full period. The sweep
  // is the same, only its first 5 x eight ticks sit closer together; afterwards each loop falls back to its steady
  // interval.
  const bootMatch = client.match(/^Trusted\.WATCHDOG_BOOT_STEP_MS = (\d+)$/m);
  assert.ok(bootMatch, "could not read WATCHDOG_BOOT_STEP_MS");
  const bootStepMs = Number(bootMatch[1]);
  const bootWindows = Number(client.match(/^Trusted\.WATCHDOG_BOOT_WINDOWS = (\d+)$/m)?.[1]);
  assert.equal(bootWindows, 5, "the owner asked for exactly the first five windows at boot pace");
  assert.ok(bootStepMs >= 125 && bootStepMs * 8 < intervalMs, "a boot window must be shorter than a steady period but not busy-loop");
  assert.equal(bootStepMs * 8, 2000, "a boot window is two seconds");
  assert.match(client, /local integrityWait = Trusted\.WATCHDOG_BOOT_STEP_MS\s*\n\s*local integrityBootTicks = INTEGRITY_WINDOW_STEPS \* Trusted\.WATCHDOG_BOOT_WINDOWS/);
  assert.match(client, /Trusted\.Citizen\.Wait\(integrityWait\)[\s\S]{0,260}?if integrityBootTicks == 0 then integrityWait = integrityInterval end/);
  assert.match(client, /local sweepWait = Trusted\.WATCHDOG_BOOT_STEP_MS\s*\n\s*local sweepBootTicks = SWEEP_WINDOW_STEPS \* Trusted\.WATCHDOG_BOOT_WINDOWS/);
  assert.match(client, /Trusted\.Citizen\.Wait\(sweepWait\)[\s\S]{0,260}?if sweepBootTicks == 0 then sweepWait = sweepInterval end/);
  assert.doesNotMatch(client, /Trusted\.Citizen\.Wait\((integrityInterval|sweepInterval)\)/, "steady interval must only be reached through the boot switch");
}
const flushMatch = client.match(/^local NATIVE_SLOT_GUARD_INTERVAL_MS = (\d+)$/m);
assert.ok(flushMatch, "could not read NATIVE_SLOT_GUARD_INTERVAL_MS");
const windowMs2s = Number(flushMatch[1]);
{
  // Since 2026-10-02 both watchdogs tick many times per period, and the pulse advances once per
  // window of NATIVE_SLOT_GUARD_INTERVAL_MS (when every tick of the window ran). That window must stay
  // well inside the server's security-pulse stall window, or a slow sweep reads as a dead watchdog.
  // The margin was 10x at the 2s window and 6x at the 5s window (2026-10-02); the owner's 10s window
  // (2026-10-22, the longest self-protection interval he allows) leaves 3x, so the floor is 3x: two
  // full windows plus one late one still advance the pulse in time. Do not lower it further, and do not
  // lengthen the window without raising the server's pulse timeout first.
  const server = fs.readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8");
  const stall = server.match(/^local HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS = (\d+)$/m);
  assert.ok(stall, "could not read HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS");
  assert.ok(
    windowMs2s * 3 <= Number(stall[1]),
    `watchdog pulse window ${windowMs2s}ms is too close to the ${stall[1]}ms pulse stall window`,
  );
  // The window is a whole number of periods' sub-divisions, or the window steps drift against the
  // period and a fixed step stops landing at the same place in every period.
  assert.equal(intervalMs % windowMs2s, 0, "the sweep period must be a whole number of 2s windows");
}

const windowMatch = client.match(/local CELL_AUDIT_WINDOW_MS = (\d+)/);
assert.ok(windowMatch, "could not read CELL_AUDIT_WINDOW_MS");
const windowMs = Number(windowMatch[1]);

// Derived, never hardcoded. A literal "every 4th period" here is what would turn a doubling of the
// watchdog interval into a silent doubling of this window.
assert.match(
  client,
  /local cellAuditEveryNPeriods = Trusted\.math\.floor\(\s*CELL_AUDIT_WINDOW_MS \/ Trusted\.WATCHDOG_SWEEP_PERIOD_MS\s*\)/,
  "the cell-audit cadence must be derived from the watchdog interval, not written as its own number",
);
assert.match(
  client,
  /if cellAuditEveryNPeriods < 1 then cellAuditEveryNPeriods = 1 end/,
  "a watchdog interval longer than the window must clamp to every period, not to zero",
);

// The relationship must hold at the shipped interval and at any other plausible one.
for (const candidateInterval of [250, 500, 1000, 2000, 4000, 8000]) {
  const everyN = Math.max(1, Math.floor(windowMs / candidateInterval));
  const effectiveWindow = everyN * candidateInterval;
  assert.ok(
    effectiveWindow <= windowMs || everyN === 1,
    `interval ${candidateInterval}ms would give a ${effectiveWindow}ms cell window, above the ${windowMs}ms budget`,
  );
}
const shippedEveryN = Math.max(1, Math.floor(windowMs / intervalMs));
const shippedWindow = shippedEveryN * intervalMs;
assert.ok(
  shippedWindow <= windowMs,
  `shipped configuration gives a ${shippedWindow}ms cell window, above the ${windowMs}ms budget`,
);

// Decided once per pass, so both halves of the same pass agree. Deciding per half would check part
// of the ledger and skip the rest inside one period, which is a hole rather than a cadence.
//
// Bounded by the branch itself rather than by a character budget: the first version of this used
// `[\s\S]{0,400}` and started failing the moment the explanatory comment in that branch grew past
// it, which tests comment length rather than the property.
{
  const passStart = client.indexOf("if auditPhase == 0 then");
  assert.ok(passStart > 0, "could not find the start of the record-audit pass");
  const passEnd = client.indexOf("elseif auditExpected ~= nil and auditCount ~= protectedCount", passStart);
  assert.ok(passEnd > passStart, "could not find the end of the pass-start branch");
  const passStartBranch = client.slice(passStart, passEnd);
  assert.match(
    passStartBranch,
    /cellAuditDue = cellAuditCountdown <= 0/,
    "the cell-audit decision must be taken inside the phase-0 branch, so both halves of one pass agree",
  );
  assert.match(
    passStartBranch,
    /cellAuditCountdown = cellAuditDue/,
    "the countdown must be advanced in the same branch that takes the decision",
  );
}
assert.match(
  client,
  /local callbackCells = cellAuditDue and record\.callbackCells or nil/,
  "the callback-cell loop must be gated on the cadence decision",
);

// Everything else in the record audit still runs every pass - only the debug-library reads are
// gated. If shape validation or the alias/duplicate-key checks ever end up behind the same gate,
// this stops being a cadence change and becomes a coverage cut.
const recordAuditStart = client.indexOf("for recordIndex = recordFirst, recordLast do");
assert.ok(recordAuditStart > 0);
const recordAuditEnd = client.indexOf("if auditPhase == AUDIT_SLICES - 1 and auditExpected ~= nil", recordAuditStart);
assert.ok(recordAuditEnd > recordAuditStart, "could not bound the record audit loop");
const recordAuditBody = client.slice(recordAuditStart, recordAuditEnd);
for (const stillEveryPass of [
  "event-canonical-record:",
  "event-canonical-alias:",
  "event-canonical-key:",
]) {
  const at = recordAuditBody.indexOf(stillEveryPass);
  assert.ok(at > 0, `record audit no longer contains ${stillEveryPass}`);
  const before = recordAuditBody.slice(0, at);
  const opened = (before.match(/if cellAuditDue/g) || []).length;
  assert.equal(opened, 0, `${stillEveryPass} must not sit behind the cell-audit gate`);
}

// --- 3. The watchdog period itself is still sliced the way both loops assume -------------------
// Both tick counts are derived: window steps times the number of 2s windows per period. A literal
// tick count here is what would let the period change without the per-window work following it.
const integritySteps = Number((client.match(/local INTEGRITY_WINDOW_STEPS = (\d+)/) || [])[1]);
const sweepSteps = Number((client.match(/local SWEEP_WINDOW_STEPS = (\d+)/) || [])[1]);
assert.ok(integritySteps >= 8, "the integrity window needs a step for each of its eight pieces");
assert.ok(sweepSteps >= 1, "could not read SWEEP_WINDOW_STEPS");
assert.match(
  client,
  /local INTEGRITY_PHASES = INTEGRITY_WINDOW_STEPS\s*\n\s*\* Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ NATIVE_SLOT_GUARD_INTERVAL_MS\)/,
);
assert.match(
  client,
  /local SWEEP_PHASES = SWEEP_WINDOW_STEPS\s*\n\s*\* Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ NATIVE_SLOT_GUARD_INTERVAL_MS\)/,
);
assert.match(client, /local AUDIT_SLICES = Trusted\.math\.floor\(SWEEP_PHASES \/ 2\)/);
const integrityPhases = integritySteps * (intervalMs / windowMs2s);
const sweepPhases = sweepSteps * (intervalMs / windowMs2s);
for (const [label, phases] of [["integrity", integrityPhases], ["native-exec", sweepPhases]]) {
  assert.equal(intervalMs % phases, 0, `${label}: the period must divide evenly into ${phases} ticks`);
  // A window must be a whole number of ticks, or a per-window step lands in a different tick of
  // each window and the per-window work runs more or less often than once per 2s.
  assert.equal(windowMs2s % (intervalMs / phases), 0, `${label}: a 2s window must be whole ticks`);
}
// The record audit and its cross-check each take half the ticks; an odd tick count would leave one
// cross-check slice without a tick.
assert.equal(sweepPhases % 2, 0, "SWEEP_PHASES must split evenly into record and cross-check halves");

console.log(
  `watchdog vote equivalence and cell-audit cadence: PASS `
  + `(3125 vote patterns in a real Lua VM, ${intervalMs}ms period -> every ${shippedEveryN} `
  + `period(s) = ${shippedWindow}ms cell window)`,
);
