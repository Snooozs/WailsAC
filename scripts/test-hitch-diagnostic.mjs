// DevMode hitch diagnostics and the two split workers (2026-10-25). The diag:* probes run only from the profiler
// scope helpers and the native wrappers while profiler scopes are on (DevMode), so a customer never runs them.
// This test drives the shipped diag block in a real Lua VM with a frame timer that stands still inside a frame
// and a wall clock that moves, and pins the noClipLegacy halves and the resourceLiveness batches.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const between = (from, to, label) => {
  const start = client.indexOf(from);
  const end = client.indexOf(to, start + from.length);
  assert.ok(start > 0 && end > start, `${label} must be found`);
  return client.slice(start, end);
};

const diagModule = between("-- DevMode only: runs from the profiler scope helpers", "\n-- DevMode only (gated by Trusted.PROFILER_SCOPES at every call site)", "diag module");
const stallHelpers = between("Trusted.STALL_NOTE_MS = 30\n", "reportTamper = function(context, key)", "stall helpers");
const scopeHelpers = between("Trusted.profilerScopeBegin = function(name)", "\n-- PRESET(FAST) on purpose, never VM(NONE) on the native dispatcher", "scope helpers");
const nativeWrapper = between("    local native = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))", "\n    end\n", "native wrapper") + "\n    end\n";
const legacyNcWrapper = between("    local legacyNcNative = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))", "\n    end\n", "legacyNcNative wrapper") + "\n    end\n";

function run(text) {
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  try {
    if (lauxlib.luaL_loadstring(vm, to_luastring(text)) !== lua.LUA_OK) return { ok: false, message: lua.lua_tojsstring(vm, -1) };
    if (lua.lua_pcall(vm, 0, 1, 0) !== lua.LUA_OK) return { ok: false, message: lua.lua_tojsstring(vm, -1) };
    return { ok: true, cases: lua.lua_tointeger(vm, -1) };
  } finally {
    lua.lua_close(vm);
  }
}

function program(diag, wrappers) {
  return `
local wall, step, timer, heap = 10.0, 0.0001, 5000, 10000.0
local events, logs, metas = {}, {}, {}
local nativeSnapshot = { os = { clock = function() wall = wall + step return wall end } }
local function readClientTimer() return timer end
local Trusted = {
  pcall = pcall, type = type, tostring = tostring, string = string, math = math, table = table, coroutine = coroutine, pairs = pairs,
  setmetatable = function(t, mt) metas[#metas + 1] = mt return setmetatable(t, mt) end,
  collectgarbage = function(what) return heap end,
  devLog = function(message) logs[#logs + 1] = message end,
  GetGameTimer = function() return timer end,
  PROFILER_SCOPES = true, PROFILER_SCOPES_ANY = true,
}
Trusted.profilerScopeDepth = setmetatable({}, { __mode = 'k' })
local enterCost = 0
Trusted.profilerScopeNatives = {
  enter = function(name) wall = wall + enterCost events[#events + 1] = 'B ' .. tostring(name) end,
  exit = function() events[#events + 1] = 'E' end,
}
${diag}
${stallHelpers}
${scopeHelpers}
local cases = 0
local function check(label, ok) assert(ok, label) cases = cases + 1 end
local function marked(prefix)
  for index = 1, #events do
    if events[index]:sub(1, #prefix + 2) == 'B ' .. prefix then return events[index] end
  end
end
local function clear() events = {} end

Trusted.profilerScopeBegin('a')
check('the first scope names its clock', marked('diag:clock source=clock os=table') ~= nil)
check('the first scope calibrates the frame timer', marked('diag:calibration gameTimerPerFrame=true') ~= nil)
local calibrationLogged = false
for index = 1, #logs do if logs[index]:find('gameTimerPerFrame=true', 1, true) then calibrationLogged = true end end
check('the calibration reaches the dev log', calibrationLogged)
step = 0

clear() wall = wall + 0.017
Trusted.profilerScopeEnd()
local gap = marked('diag:gap')
check('a gap inside one frame is marked with the heap on both sides', gap and gap:find('17.0ms heap 10000->10000KB', 1, true))

clear() wall = wall + 0.001 Trusted.profilerScopeBegin('quiet') wall = wall + 0.001 Trusted.profilerScopeEnd()
check('a normal scope pair writes nothing', #events == 2)
clear() Trusted.profilerScopeBegin('b') timer = timer + 6 wall = wall + 0.006
Trusted.profilerScopeEnd()
check('a gap across frames is not a stall', marked('diag:gap') == nil)

clear() enterCost = 0.005
Trusted.profilerScopeBegin('c')
enterCost = 0
local block = marked('diag:profiler-block')
check('time inside the profiler native is its own marker', block and block:find('5.0ms heap', 1, true))
Trusted.profilerScopeEnd()

clear() heap = 9000.0
Trusted.profilerScopeBegin('d')
local drop = marked('diag:heap-drop')
check('a heap drop between two calls is marked', drop and drop:find('1000KB to 9000KB', 1, true))
Trusted.profilerScopeEnd()

local armed = #metas
check('a gc sentinel is armed', armed >= 1 and type(metas[armed].__gc) == 'function')
metas[armed].__gc({})
check('the sentinel re-arms itself while scopes are on', #metas == armed + 1)
clear() Trusted.profilerScopeBegin('e')
check('a finished gc cycle is marked at the next scope call', marked('diag:gc-cycle #1') ~= nil)
Trusted.profilerScopeEnd()

clear()
local ok, value = Trusted.diagTimedCall(function(x) wall = wall + 0.003 return x * 2 end, 'GetFoo', 21)
check('a timed call returns the native result', ok == true and value == 42)
local slow = marked('diag:slow-native')
check('a slow native is named', slow and slow:find('GetFoo 3.0ms', 1, true))
local failed = Trusted.diagTimedCall(function() error('boom') end, 'Bad')
check('a failing native reports failure', failed == false)

clear()
wall = wall + 2
for index = 1, 60 do
  wall = wall + 0.005
  Trusted.profilerScopeBegin('g' .. index)
end
local gaps = 0
for index = 1, #events do if events[index]:sub(1, 10) == 'B diag:gap' then gaps = gaps + 1 end end
check('markers are capped per second', gaps <= Trusted.diag.MARKS_PER_SECOND and Trusted.diag.dropped > 0)

local markFn = Trusted.diagMark
Trusted.diagMark = function() error('broken') end
wall = wall + 0.02
local survived = pcall(Trusted.profilerScopeBegin, 'h')
Trusted.diagMark = markFn
check('an error inside the probe never escapes', survived)
check('the probe is not left busy', Trusted.diag.busy == false)

-- Allocation attribution: growth between two scope calls of one coroutine in one frame goes to the open scope,
-- growth across a frame to '(between)', a shrink is only counted.
Trusted.diag.alloc, Trusted.diag.allocTotal, Trusted.diag.allocShrinks = {}, 0, 0
wall = wall + 1
Trusted.profilerScopeBegin('alloc-a') heap = heap + 100
Trusted.profilerScopeBegin('alloc-b') heap = heap + 50
Trusted.profilerScopeEnd() heap = heap + 30
Trusted.profilerScopeEnd()
check('growth inside a scope goes to that scope', Trusted.diag.alloc['alloc-a'] == 130 and Trusted.diag.alloc['alloc-b'] == 50)
Trusted.profilerScopeBegin('alloc-c') timer = timer + 16 heap = heap + 40
Trusted.profilerScopeEnd()
check('growth across a frame is not credited to the scope', Trusted.diag.alloc['alloc-c'] == nil and Trusted.diag.alloc['(between)'] == 40)
local beforeShrink = Trusted.diag.allocTotal
heap = heap - 100
Trusted.profilerScopeBegin('alloc-d')
check('a sweep is counted, not credited', Trusted.diag.allocShrinks == 1 and Trusted.diag.allocTotal == beforeShrink)
Trusted.profilerScopeEnd()
local co = coroutine.create(function()
  Trusted.profilerScopeBegin('alloc-co') heap = heap + 70 coroutine.yield() heap = heap + 5
  Trusted.profilerScopeEnd()
end)
coroutine.resume(co) heap = heap + 9
Trusted.profilerScopeBegin('alloc-main')
check('growth after a yield in another coroutine is not the yielded scope', Trusted.diag.alloc['alloc-co'] == nil)
Trusted.profilerScopeEnd()
coroutine.resume(co)
check('a coroutine switch is between', Trusted.diag.alloc['(between)'] == 40 + 79 + 5)

wall = wall + 11
Trusted.profilerScopeBegin('i')
local summary
for index = 1, #logs do if logs[index]:sub(1, 11) == 'diag: gaps=' then summary = logs[index] end end
check('a ten second summary reaches the dev log', summary ~= nil)
check('the ten second report names the top allocators', marked('diag:alloc alloc-a') ~= nil and marked('diag:alloc-total') ~= nil)
local allocLog
for index = 1, #logs do if logs[index]:sub(1, 12) == 'diag: alloc ' then allocLog = logs[index] end end
check('the allocation report reaches the dev log', allocLog ~= nil and allocLog:find('alloc-a=', 1, true) ~= nil)
check('the report starts a new window', Trusted.diag.allocTotal == 0)

${wrappers}
return cases
`;
}

const wrapperCases = `
local protectedDynamicFunctions = {
  Value = function(x) return x end, False = function() return false end, Nil = function() return nil end,
  Multi = function() return 1, 2 end, Throw = function() error('x') end,
}
${nativeWrapper}
${legacyNcWrapper}
local function pack(...) return { n = select('#', ...), ... } end
for _, wrapper in ipairs({ native, legacyNcNative }) do
  for _, name in ipairs({ 'Value', 'False', 'Nil', 'Multi', 'Throw', 'Missing' }) do
    for _, fallback in ipairs({ 'fb', false, 0 }) do
      Trusted.PROFILER_SCOPES = false
      local plain = pack(wrapper(name, fallback, 7))
      Trusted.PROFILER_SCOPES = true
      local timed = pack(wrapper(name, fallback, 7))
      check('DevMode timing keeps the wrapper result: ' .. name .. '/' .. tostring(fallback),
        plain.n == timed.n and plain[1] == timed[1] and plain[2] == timed[2])
    end
  end
end
-- FiveM's client has no wall clock: the timed call would only add a virtualised vararg call per native there.
local clockBefore, timedBefore = Trusted.osClock, Trusted.diagTimedCall
Trusted.osClock = nil
Trusted.diagTimedCall = function() error('timed without a clock') end
for _, wrapper in ipairs({ native, legacyNcNative }) do
  for _, name in ipairs({ 'Value', 'False', 'Nil', 'Multi', 'Throw', 'Missing' }) do
    Trusted.PROFILER_SCOPES = false
    local plain = pack(wrapper(name, 'fb', 7))
    Trusted.PROFILER_SCOPES = true
    local untimed = pack(wrapper(name, 'fb', 7))
    check('without a clock DevMode calls the native directly: ' .. name,
      plain.n == untimed.n and plain[1] == untimed[1] and plain[2] == untimed[2])
  end
end
Trusted.osClock, Trusted.diagTimedCall = clockBefore, timedBefore
`;

const shipped = run(program(diagModule, wrapperCases));
assert.ok(shipped.ok, shipped.message);

// FiveM did not give the probes os.clock (2026-10-25 capture: no marker at all). Without any wall clock the probe must
// still name its clock and keep writing heap and gc markers, which the trace timestamps by itself; with os.nanotime it
// measures gaps like with os.clock.
const variant = (osTable, checks) => `
local wall, timer, heap = 10.0, 5000, 10000.0
local events, logs, metas = {}, {}, {}
local nativeSnapshot = { os = ${osTable} }
local function readClientTimer() return timer end
local Trusted = {
  pcall = pcall, type = type, tostring = tostring, string = string, math = math, table = table, coroutine = coroutine, pairs = pairs,
  setmetatable = function(t, mt) metas[#metas + 1] = mt return setmetatable(t, mt) end,
  collectgarbage = function(what) return heap end,
  devLog = function(message) logs[#logs + 1] = message end,
  GetGameTimer = function() return timer end,
  PROFILER_SCOPES = true, PROFILER_SCOPES_ANY = true,
}
Trusted.profilerScopeDepth = setmetatable({}, { __mode = 'k' })
Trusted.profilerScopeNatives = {
  enter = function(name) events[#events + 1] = 'B ' .. tostring(name) end,
  exit = function() events[#events + 1] = 'E' end,
}
${diagModule}
${stallHelpers}
${scopeHelpers}
local cases = 0
local function check(label, ok) assert(ok, label) cases = cases + 1 end
local function count(prefix)
  local n = 0
  for index = 1, #events do if events[index]:sub(1, #prefix + 2) == 'B ' .. prefix then n = n + 1 end end
  return n
end
${checks}
return cases
`;
const noClock = run(variant("{ time = os.time }", `
Trusted.profilerScopeBegin('a')
check('without a clock the first scope still names the clock', count('diag:clock source=none os=table nanotime=nil microtime=nil clock=nil time=function') == 1)
check('without a clock nothing is calibrated', count('diag:calibration') == 0 and Trusted.diag.perFrameTimer == 'no-clock')
wall = wall + 0.017
Trusted.profilerScopeEnd()
check('without a clock no gap is guessed', count('diag:gap') == 0)
heap = 8000.0
Trusted.profilerScopeBegin('b')
check('a heap drop needs no clock', count('diag:heap-drop 2000KB to 8000KB') == 1)
metas[#metas].__gc({})
Trusted.profilerScopeEnd()
check('a gc cycle needs no clock', count('diag:gc-cycle #1') == 1)
local before = count('diag:heap ')
timer = timer + 300
Trusted.profilerScopeBegin('c')
check('heap markers follow the game timer and carry it', count('diag:heap ') == before + 1 and count('diag:heap 8000KB t=5300') == 1)
local ok, value = Trusted.diagTimedCall(function(x) return x + 1 end, 'Plain', 1)
check('a native without a clock is a plain call', ok == true and value == 2)
`));
assert.ok(noClock.ok, noClock.message);
const nano = run(variant("{ nanotime = function() return math.floor(wall * 1e9) end }", `
local spinner = Trusted.osClock
Trusted.osClock = function() wall = wall + 0.0001 return spinner() end
Trusted.profilerScopeBegin('a')
Trusted.osClock = spinner
check('os.nanotime is preferred', Trusted.osClockSource == 'nanotime' and count('diag:clock source=nanotime') == 1)
wall = wall + 0.017
Trusted.profilerScopeEnd()
check('with os.nanotime a gap is measured', count('diag:gap 17.0ms') == 1)
`));
assert.ok(nano.ok, nano.message);

const mutations = [
  ["cross-frame gaps are reported", "diag", (s) => s.replace("and (diag.perFrameTimer ~= true or timer == diag.lastTimer)", "")],
  ["the probe error escapes", "diag", (s) => s.replace("Trusted.pcall(Trusted.diagSlow, startedAt, nowS, timer, heap)", "Trusted.diagSlow(startedAt, nowS, timer, heap)")],
  ["a gap is never looked at", "diag", (s) => s.replace(" or (lastAt ~= nil and startedAt - lastAt >= diag.gapS)))", "))")],
  ["the clock is never announced", "diag", (s) => s.replace("    if not diag.clockAnnounced then\n", "    if false then\n")],
  ["markers are not capped", "diag", (s) => s.replace("if diag.marks >= diag.MARKS_PER_SECOND then", "if false then")],
  ["the sentinel does not re-arm", "diag", (s) => s.replace("if Trusted.PROFILER_SCOPES then Trusted.diagArmGc() else diag.gcArmed = false end", "diag.gcArmed = false")],
  ["the native wrapper drops a false result", "native", (s) => s.replace("            if not timedOk then return fallback end\n            return timedValue", "            return timedOk and timedValue or fallback")],
  ["legacyNcNative keeps a false result", "legacyNc", (s) => s.replace("            return timedOk and timedValue or fallback", "            if not timedOk then return fallback end\n            return timedValue")],
  ["the native wrapper times without a clock", "native", (s) => s.replace("if Trusted.PROFILER_SCOPES and Trusted.osClock then", "if Trusted.PROFILER_SCOPES then")],
  ["legacyNcNative times without a clock", "legacyNc", (s) => s.replace("if Trusted.PROFILER_SCOPES and Trusted.osClock then", "if Trusted.PROFILER_SCOPES then")],
];
for (const [label, target, mutate] of mutations) {
  let text;
  if (target === "diag") {
    const mutated = mutate(diagModule);
    assert.notEqual(mutated, diagModule, `mutation anchor missing: ${label}`);
    text = program(mutated, wrapperCases);
  } else {
    const source = target === "native" ? nativeWrapper : legacyNcWrapper;
    const mutated = mutate(source);
    assert.notEqual(mutated, source, `mutation anchor missing: ${label}`);
    text = program(diagModule, wrapperCases.replace(source, mutated));
  }
  assert.ok(!run(text).ok, `mutation not caught: ${label}`);
}

// The probes only run where profiler scopes are recorded.
assert.match(scopeHelpers, /local startedAt = clock and clock\(\)\n\s+if not Trusted\.pcall\(natives\.enter, name\) then return end/, "begin times the enter native");
assert.match(scopeHelpers, /local startedAt = clock and clock\(\)\n\s+if not Trusted\.pcall\(natives\.exit\) then return end/, "end times the exit native");
assert.match(nativeWrapper, /if Trusted\.PROFILER_SCOPES and Trusted\.osClock then\n\s+local timedOk, timedValue = Trusted\.diagTimedCall\(fn, name, \.\.\.\)/, "the native wrapper times only in DevMode with a clock");
assert.match(legacyNcWrapper, /if Trusted\.PROFILER_SCOPES and Trusted\.osClock then\n\s+local timedOk, timedValue = Trusted\.diagTimedCall\(fn, name, \.\.\.\)/, "legacyNcNative times only in DevMode with a clock");
for (const call of client.matchAll(/Trusted\.diag(Observe|TimedCall|Emit|Mark|Calibrate|ArmGc)\(/g)) {
  const at = call.index;
  const inside = [diagModule, scopeHelpers, nativeWrapper, legacyNcWrapper].some((block) => {
    const start = client.indexOf(block);
    return at >= start && at < start + block.length;
  });
  assert.ok(inside, `a diag call outside the DevMode paths at offset ${at}`);
}

// The completion fence of a gameplay commit is a scope of its own; the commit is never wrapped, so the caller
// check (debug.getinfo(2)) still sees the worker.
const commit = between("    local function commitFn(workerName, cycleOk, cycleError)", "    return waitFn, commitFn", "commitFn");
assert.match(commit, /Trusted\.stallEnd\(workerName\) end\n\s+local commitScope = Trusted\.PROFILER_SCOPES\n\s+and Trusted\.profilerScopeBegin\(gameplayCycleLabel\(workerName, 'wails-commit:'\)\) == true/);
assert.match(commit, /gameplay completion authority fence failed', 2\)\n\s+end\n\s+if commitScope then Trusted\.profilerScopeEnd\(\) end\n\s+if cycleOk ~= true then/);
assert.ok(commit.includes("local callerInfo = Trusted.debug.getinfo(2, 'f')"), "the commit still checks its own caller");

// B: noClipLegacy runs its four checks in two halves two slots apart (frozen flight, movement state and outfit, then
// the legacy block, about half the natives each), all four built once before the loop.
const slotsText = between("Trusted.GAMEPLAY_SLOTS = {", "}\n", "slot table");
const slotOf = (name) => Number(new RegExp(`${name} = (\\d+)`).exec(slotsText)[1]);
const slotSpacing = slotOf("noClipV1V15") - slotOf("legacyMovement");
assert.equal(slotOf("noClipLegacyLate") - slotOf("noClipLegacy"), 2 * slotSpacing, "the late half runs two slots after the first");
const nc = between("        local slotClock = Trusted.newSlotClock(Trusted.GAMEPLAY_SLOTS.noClipLegacy)", "    end, 'noClipLegacy')", "noClipLegacy");
const ncLoopAt = nc.indexOf("        while true do\n            waitForGameplayDetection('noClipLegacy', slotClock.cycle())");
assert.ok(ncLoopAt > 0, "noClipLegacy loop found");
const ncFunctions = nc.slice(0, ncLoopAt);
const ncLoop = nc.slice(ncLoopAt);
const checks = ["frozenFlightCheck", "movementStateCheck", "outfitCheck", "legacyNoClipCheck"];
checks.reduce((previous, name) => {
  const at = ncFunctions.indexOf(`local function ${name}()`);
  assert.ok(at > previous, `${name} is built once, in order`);
  return at;
}, -1);
assert.ok(!ncLoop.includes("Trusted.pcall(function"), "the loop builds no closure per cycle");
const lateWait = ncLoop.indexOf("waitForGameplayDetection('noClipLegacy', slotClock.within(LATE_OFFSET_MS), true)");
const order = [
  ncLoop.indexOf("Trusted.pcall(frozenFlightCheck)"), ncLoop.indexOf("Trusted.pcall(movementStateCheck)"),
  ncLoop.indexOf("Trusted.pcall(outfitCheck)"), lateWait, ncLoop.indexOf("Trusted.pcall(legacyNoClipCheck)"),
  ncLoop.indexOf("commitGameplayDetection('noClipLegacy', cycleOk, cycleError)"),
];
order.forEach((at, index) => assert.ok(at > 0 && (index === 0 || at > order[index - 1]), `noClipLegacy step ${index} in order`));
assert.ok(ncLoop.slice(0, lateWait).endsWith("if Trusted.PROFILER_SCOPES_ANY and ncSectionOpen then ncSection(nil) end\n            "), "the section closes before the late crossing");
assert.match(ncLoop, /if Trusted\.PROFILER_SCOPES_ANY and ncSectionOpen then ncSection\(nil\) end\n\s+commitGameplayDetection\('noClipLegacy'/, "the section closes before the commit");

// A: resourceLiveness spreads the injection scan and the own-export probes over several frames. Every crossing is
// made by the thread function itself, the own-export loop walks a snapshot (never pairs() across a yield) and
// stops at the first hit like judgeOwn did.
const rl = between("        local INJECTION_BATCH, OWN_EXPORT_BATCH = 25, 5", "    end, 'resourceLiveness')", "resourceLiveness");
assert.match(rl, /if index > 0 and index % INJECTION_BATCH == 0 then\n\s+if Trusted\.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection\(nil\) end\n\s+waitForGameplayDetection\('resourceLiveness', 10, true\)/);
assert.match(rl, /for name in Trusted\.pairs\(registrations\) do ownNames\[#ownNames \+ 1\] = name end\n\s+for ownIndex = 1, #ownNames do/);
assert.match(rl, /exportName, found, expected = ownership\.judgeOwnOne\(name, registered, probe, observed\)\n\s+if exportName ~= nil then break end/);
assert.match(rl, /if ownIndex % OWN_EXPORT_BATCH == 0 and ownIndex < #ownNames then\n\s+if Trusted\.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection\(nil\) end\n\s+waitForGameplayDetection\('resourceLiveness', 10, true\)/);
assert.ok(!rl.includes("ownership.judgeOwn("), "the worker probes one export at a time");
const crossings = [...rl.matchAll(/waitForGameplayDetection\('resourceLiveness', 10, true\)/g)];
assert.equal(crossings.length, 4, "injection, stop, own exports and resource exports cross the fence");
for (const crossing of crossings) {
  const before = rl.slice(Math.max(0, crossing.index - 120), crossing.index);
  assert.match(before, /if Trusted\.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection\(nil\) end\n\s+$/, "a section never stays open across a crossing");
}
assert.match(rl, /::continueResourceScan::\n\s+if Trusted\.PROFILER_SCOPES_ANY and lvSectionOpen then lvSection\(nil\) end\n\s+commitGameplayDetection\('resourceLiveness', true\)/);
const judgeOwn = between("function Trusted.ExportOwnership.judgeOwnOne(", "function Trusted.ExportOwnership.declaredCopies(", "judgeOwn");
assert.match(judgeOwn, /local hit, found, wanted = Trusted\.ExportOwnership\.judgeOwnOne\(name, expected, probe, observed\)\n\s+if hit ~= nil then return hit, found, wanted end/, "judgeOwn is judgeOwnOne in a loop");

console.log(`Hitch diagnostics and split workers: PASS (${shipped.cases + noClock.cases + nano.cases} Lua cases in three clock setups, ${mutations.length} mutations caught)`);
