import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");

const start = client.indexOf("Trusted.STALL_NOTE_MS = 30\n");
const end = client.indexOf("reportTamper = function(context, key)", start);
assert.ok(start > 0 && end > start, "the stall diagnostic helpers must be found");
const helpers = client.slice(start, end);

// Every call site is gated by Trusted.PROFILER_SCOPES (DevMode), so nothing runs for a customer.
const waitStart = client.indexOf("    local function waitFn(workerName, duration, resumeOnly)\n");
const waitEnd = client.indexOf("    local function rosterAdvanced()", waitStart);
const waitFn = client.slice(waitStart, waitEnd);
assert.ok(waitFn.includes("if Trusted.PROFILER_SCOPES then Trusted.stallEnd(workerName) end\n        Trusted.Citizen.Wait(duration)"),
  "the slice ends before the wait");
assert.match(waitFn, /Trusted\.Citizen\.Wait\(duration\)\n\s+if Trusted\.PROFILER_SCOPES then\n\s+if workerName == 'legacyMain' then Trusted\.stallSlices\['legacyMain\/section'\] = nil end\n\s+Trusted\.stallBegin\(workerName\)\n\s+end/,
  "the slice starts right after the wait, so the fence is inside it");
const commitStart = client.indexOf("    local function commitFn(workerName, cycleOk, cycleError)\n");
assert.match(client.slice(commitStart, commitStart + 400), /if Trusted\.PROFILER_SCOPES then Trusted\.stallEnd\(workerName\) end/, "the commit ends the slice");
assert.match(client, /local function legacySection\(name\)(?: LPH_ATTRIBUTES\(PRESET\(FAST\)\))?\n\s+if Trusted\.PROFILER_SCOPES then Trusted\.stallSection\(name\) end/, "sections report to the diagnostic");
// The helpers themselves call each other; every call outside them has to sit under the DevMode gate.
const outside = client.replace(helpers, "");
let sites = 0;
for (const call of outside.matchAll(/Trusted\.stall(Begin|End|Section)\(/g)) {
  const line = outside.slice(outside.lastIndexOf("\n", call.index) + 1, outside.indexOf("\n", call.index));
  const before = outside.slice(Math.max(0, call.index - 160), call.index);
  const gated = /if Trusted\.PROFILER_SCOPES then/.test(line) || /if Trusted\.PROFILER_SCOPES then\n[^\n]*\n?[^\n]*$/.test(before);
  assert.ok(gated, "an ungated stall call: " + line.trim());
  sites += 1;
}
assert.equal(sites, 4, "the call sites are the wait end, the wait begin, the commit and the section hook");

const program = `
local clock, heap = 1000, 5000.0
local logs = {}
local function readClientTimer() return clock end
local Trusted = {
    type = type, pcall = pcall, tostring = tostring,
    string = string,
    collectgarbage = function(what) assert(what == 'count') return heap end,
    devLog = function(message) logs[#logs + 1] = message end,
}
${helpers}
local cases = 0
local function check(label, ok) assert(ok, label) cases = cases + 1 end

-- under the threshold: nothing
Trusted.stallBegin('noClipLegacy') clock = clock + 29
Trusted.stallEnd('noClipLegacy')
check('29 ms is not a stall', #logs == 0)

-- over the threshold: one line with worker, duration and both heap readings
Trusted.stallBegin('noClipLegacy') clock = clock + 137 heap = 3200.0
Trusted.stallEnd('noClipLegacy')
check('a stall is logged once', #logs == 1)
check('the line names the worker and the time', logs[1]:find('noClipLegacy', 1, true) and logs[1]:find('137 ms', 1, true))
check('the line shows the heap before and after', logs[1]:find('5000 -> 3200 KB', 1, true) and logs[1]:find('-1800 KB', 1, true))

-- ending a slice twice never logs twice
Trusted.stallEnd('noClipLegacy')
check('an ended slice stays ended', #logs == 1)

-- a second stall inside one second is dropped, one after it is logged
clock = clock + 100
Trusted.stallBegin('aimBot') clock = clock + 40
Trusted.stallEnd('aimBot')
check('a stall within a second of the last note is dropped', #logs == 1)
clock = clock + 1200
Trusted.stallBegin('aimBot') clock = clock + 40
Trusted.stallEnd('aimBot')
check('a later stall is logged', #logs == 2)

-- the timer wraps at 2^32 like every other clock here
clock = 4294967290 + 0
Trusted.stallLastNoteAt = 2000000000
Trusted.stallBegin('freeCam') clock = (clock + 60) % 4294967296
Trusted.stallEnd('freeCam')
check('a wrapped timer still measures the slice', #logs == 3 and logs[3]:find('60 ms', 1, true))

-- sections: the previous section is the one that is named, the next one starts
clock = 20000
Trusted.stallLastNoteAt = 0
Trusted.stallSection('legacy:setup') clock = clock + 5
Trusted.stallSection('legacy:pickups') clock = clock + 90
Trusted.stallSection('legacy:weaponScan')
check('the long section is named', #logs == 4 and logs[4]:find('legacy:pickups', 1, true) and not logs[4]:find('legacy:setup', 1, true))
clock = clock + 10
Trusted.stallSection(nil)
check('the section after it was short enough', #logs == 4)
clock = clock + 5000
Trusted.stallSection(nil)
check('a closed section is not measured again', #logs == 4)

-- a missing garbage collector never breaks the diagnostic
Trusted.collectgarbage = nil
clock = clock + 5000
Trusted.stallBegin('x') clock = clock + 50
Trusted.stallEnd('x')
check('without a collector the heap reads as zero', #logs == 5 and logs[5]:find('0 -> 0 KB', 1, true))

-- GetGameTimer stands still inside a frame; with os.clock an intra-frame stall is still measured
local wall = 100.0
Trusted.osClock = function() return wall end
Trusted.stallLastNoteAt = 0
local frozen = clock
Trusted.stallBegin('antiPlayerCrasher') wall = wall + 0.0314
Trusted.stallEnd('antiPlayerCrasher')
check('an intra-frame stall is measured with the real clock', clock == frozen and #logs == 6 and logs[6]:find('31 ms', 1, true))
return cases
`;

function run(text) {
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  try {
    const compiled = lauxlib.luaL_loadstring(vm, to_luastring(text));
    if (compiled !== lua.LUA_OK) return { ok: false, message: lua.lua_tojsstring(vm, -1) };
    const status = lua.lua_pcall(vm, 0, 1, 0);
    if (status !== lua.LUA_OK) return { ok: false, message: lua.lua_tojsstring(vm, -1) };
    return { ok: true, cases: lua.lua_tointeger(vm, -1) };
  } finally {
    lua.lua_close(vm);
  }
}

const shipped = run(program);
assert.ok(shipped.ok, shipped.message);

const mutations = [
  ["the threshold is ignored", (s) => s.replace("elapsed < Trusted.STALL_NOTE_MS or", "false or")],
  ["the throttle is gone", (s) => s.replace("or (now - Trusted.stallLastNoteAt) % 4294967296 < 1000", "")],
  ["the heap before is not recorded", (s) => s.replace("slice.at, slice.heap = Trusted.stallNow(), Trusted.stallHeap()", "slice.at, slice.heap = Trusted.stallNow(), 0")],
  ["the real clock is ignored", (s) => s.replace("    local clock = Trusted.osClock\n    if Trusted.type(clock) == 'function' then", "    local clock = nil\n    if Trusted.type(clock) == 'function' then")],
  ["a finished slice is not cleared", (s) => s.replace("    slice.at = nil\n", "")],
  ["the wrap is not handled", (s) => s.replace("local elapsed = (now - slice.at) % 4294967296", "local elapsed = now - slice.at")],
];
for (const [name, mutate] of mutations) {
  const mutated = mutate(helpers);
  assert.notEqual(mutated, helpers, `mutation anchor missing: ${name}`);
  const result = run(program.replace(helpers, mutated));
  assert.ok(!result.ok, `mutation not caught: ${name}`);
}

console.log(`Stall diagnostic: PASS (${shipped.cases} Lua cases, call sites gated by DevMode, ${mutations.length} mutations caught)`);
