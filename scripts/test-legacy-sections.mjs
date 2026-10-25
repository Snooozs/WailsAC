import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");

const SECTIONS = [
  "setup", "movement", "speedHack", "freeCam", "invisible", "invincible", "health", "animation",
  "combatProofs", "spectateJumpStamina", "pedChecks", "pickups", "weaponScan", "weaponHeld", "weaponDamage",
  "hitbox", "executorApi", "nativeHookSpoof", "eventBlock", "soloSession", "voice", "vehicleMods", "inVehicle",
  "vehiclePool", "isolatedVehicle",
].map((name) => `legacy:${name}`);

const threadStart = client.indexOf("    threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))\n        local weaponOwnershipContext");
const threadEnd = client.indexOf("    end, 'legacyMain')", threadStart);
assert.ok(threadStart > 0 && threadEnd > threadStart, "legacyMain thread must be found");
const thread = client.slice(threadStart, threadEnd);

const bodyStart = thread.indexOf("local function sliceMovement() LPH_ATTRIBUTES(PRESET(FAST))\n                    if Trusted.PROFILER_SCOPES then legacySection('legacy:setup') end\n                    local state = suite.states");
// The body is six slice functions now, built once before the loop (see test-gameplay-slots.mjs); the
// section sites still sit inside them, in listed order, and the loop closes the open section after each slice.
const bodyEnd = thread.indexOf("        while true do\n            waitForGameplayDetection('legacyMain', slotClock.cycle())");
const tailStart = thread.indexOf("            if not cycleOk or nextWeaponOwnershipContext == nil then");
assert.ok(bodyStart > 0 && bodyEnd > bodyStart && tailStart > bodyEnd, "legacyMain body must be found");
const body = thread.slice(bodyStart, bodyEnd);
const loop = thread.slice(bodyEnd, tailStart);

const siteLine = (name) => `                    if Trusted.PROFILER_SCOPES then legacySection('${name}') end`;
const bodyLines = body.split("\n");
const siteIndexes = SECTIONS.map((name) => {
  const matches = bodyLines.flatMap((line, i) => (line === siteLine(name) ? [i] : []));
  assert.equal(matches.length, 1, `${name}: exactly one section site inside the body`);
  return matches[0];
});
assert.deepEqual([...siteIndexes].sort((a, b) => a - b), siteIndexes, "sections must appear in the order they are listed");
assert.equal(
  (thread.match(/legacySection\('/g) || []).length,
  SECTIONS.length,
  "no section call may sit outside the body",
);
// the definition, one call per section, six slice cleanups and the cycle-tail cleanup
assert.equal((client.match(/legacySection\(/g) || []).length, SECTIONS.length + 1 + 6 + 1, "legacySection is local to the legacyMain thread");
for (const index of siteIndexes) {
  assert.ok(bodyLines[index + 1] && !/^\s*(and\b|or\b|then\b|else\b|elseif\b|end\b|\.\.|,|\))/.test(bodyLines[index + 1]),
    "a section site must not sit in front of a continuation line");
}

const sliceCleanup = "if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end";
assert.equal(loop.split(sliceCleanup).length - 1, 6, "the loop closes the open section after each of the six slices");
assert.equal(body.split(sliceCleanup).length - 1, 0, "the slice functions leave closing to the loop");
const cleanup = "            if Trusted.PROFILER_SCOPES_ANY and legacySectionOpen then legacySection(nil) end";
const afterBody = thread.slice(tailStart);
const cleanupAt = afterBody.indexOf(cleanup);
const tailAt = afterBody.indexOf("if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('legacy:tail') end");
assert.ok(cleanupAt > 0 && tailAt > cleanupAt, "the open section is closed after the pcall and before legacy:tail");
assert.equal(afterBody.split(cleanup).length, 2, "one cleanup");

const helperStart = thread.indexOf("        local legacySectionOpen = false\n");
const helperEnd = thread.indexOf("        local SLOTS = Trusted.GAMEPLAY_SLOTS", helperStart);
assert.ok(helperStart > 0 && helperEnd > helperStart && helperStart < bodyStart, "section helper sits before the loop");
const helper = thread.slice(helperStart, helperEnd);

const profilerStart = client.indexOf("Trusted.PROFILER_SCOPES_BUILD = false");
const profilerEnd = client.indexOf("local privatePinnedNative = function(name) LPH_ATTRIBUTES(PRESET(FAST))", profilerStart);
assert.ok(profilerStart >= 0 && profilerEnd > profilerStart);
const profilerHelpers = client.slice(profilerStart, profilerEnd);

function vector(profilerText, cleanupText) {
  return `
local SECTIONS = { ${SECTIONS.map((name) => `'${name}'`).join(", ")} }
local function makeEnv(failAfterOuter)
    local stack, events, maxDepth = {}, {}, 0
    local activeThread = {}
    local failing = false
    local function enter(name)
        if failing then error('enter failed') end
        stack[#stack + 1] = name
        if #stack > maxDepth then maxDepth = #stack end
        events[#events + 1] = '+' .. name
    end
    local function exit()
        if failing then error('exit failed') end
        local top = stack[#stack]
        stack[#stack] = nil
        events[#events + 1] = '-' .. tostring(top)
    end
    local Trusted = {
        type = type, pcall = pcall, setmetatable = setmetatable,
        coroutine = { running = function() return activeThread end },
        print = function() end, ProfilerEnterScope = enter, ProfilerExitScope = exit,
        stallSection = function() end,
    }
    ${profilerText}
    ${helper}
    return Trusted, stack, events, function() return maxDepth end, legacySection, function(value) failing = value end,
        function() return legacySectionOpen end
end

-- One legacyMain cycle the way the shipped thread runs it: the fence opens the body scope, the body walks the
-- sections, the pcall returns (or fails), the cleanup runs, the commit closes the body scope.
local function cycle(Trusted, legacySection, isOpen, options)
    if Trusted.PROFILER_SCOPES then Trusted.profilerScopeBegin('wails-body:legacyMain') end
    local function body()
        for index, name in ipairs(SECTIONS) do
            if options.switchAt == index then Trusted.PROFILER_SCOPES = options.switchTo end
            if Trusted.PROFILER_SCOPES then legacySection(name) end
            if options.returnAt == index then return end
            if options.errorAt == index then error('boom') end
        end
    end
    local cycleOk = pcall(body)
    local legacySectionOpen = isOpen()
    ${cleanupText.trim()}
    if Trusted.PROFILER_SCOPES_ANY then Trusted.profilerScopeEnd() end
    return cycleOk
end

local cases = 0
local function check(label, options, expectOuterOnly)
    local Trusted, stack, events, depth, legacySection, setFailing, isOpen = makeEnv()
    Trusted.PROFILER_SCOPES = options.scopes ~= false
    if options.failing then setFailing(true) end
    cycle(Trusted, legacySection, isOpen, options)
    cycle(Trusted, legacySection, isOpen, {})
    if (options.scopes == false and not options.switchTo) or options.failing then
        assert(#events == 0, label .. ': nothing may be opened or closed')
    end
    local pushes, pops = 0, 0
    for _, event in ipairs(events) do
        if event:sub(1, 1) == '+' then pushes = pushes + 1 else pops = pops + 1 end
    end
    assert(#stack == 0 and pushes == pops, label .. ': every scope opened must be closed, left ' .. table.concat(stack, ','))
    assert(not isOpen(), label .. ': no section may stay marked open')
    assert(depth() <= 2, label .. ': a section nests only in the body scope (depth ' .. depth() .. ')')
    cases = cases + 1
end
check('normal cycle', {})
check('error in the middle', { errorAt = 5 })
check('early return', { returnAt = 1 })
check('error in the last section', { errorAt = #SECTIONS })
check('scopes off', { scopes = false })
check('switched off mid-body', { switchAt = 4, switchTo = false })
check('switched on mid-body', { scopes = false, switchAt = 4, switchTo = true })
check('natives failing', { failing = true })
return cases
`;
}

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

const shipped = run(vector(profilerHelpers, cleanup));
assert.ok(shipped.ok, shipped.message);
assert.equal(shipped.cases, 8);

// The test must be able to fail: drop the cleanup, or make the begin report nothing.
const withoutCleanup = run(vector(profilerHelpers, "-- no cleanup"));
assert.ok(!withoutCleanup.ok && /must be closed|stay marked open/.test(withoutCleanup.message),
  "a missing cleanup must unbalance the scopes");
assert.ok(profilerHelpers.includes("    return true\nend\nTrusted.profilerScopeEnd"), "profilerScopeBegin reports an opened scope");
const silentBegin = run(vector(profilerHelpers.replace("    return true\nend\nTrusted.profilerScopeEnd", "end\nTrusted.profilerScopeEnd"), cleanup));
assert.ok(!silentBegin.ok, "a begin that reports nothing must leave sections open and be caught");

console.log(`Legacy main sections: PASS (${SECTIONS.length} sections in order, ${shipped.cases} Lua cases balanced, 2 mutations caught)`);
