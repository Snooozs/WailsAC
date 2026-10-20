import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

const root = new URL("../", import.meta.url);
const source = readFileSync(new URL("Wails/stuff/client/client.lua", root), "utf8").replace(/\r\n/g, "\n");
function between(text, start, end) {
  const first = text.indexOf(start);
  const last = text.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `missing source boundary: ${start}`);
  return text.slice(first, last);
}
function validator(text) {
  return between(text, "local WAILS_CLIENT_SCRIPT_PATH =", "    Trusted.rawset(privateInternalApis, 'NativeExecResourceCacheHandler', clearResourceCaches)")
    + between(text, "local function getResourceAndFileNamesOfSource", "    local wrappedNativeWrappers = {}");
}
const selective = "i == startLevel + 2 and 'SnlLt' or 'Snlt'";
assert.ok(source.includes(selective));
assert.equal((source.match(/Trusted\.pcall\(validateNativeCallStack, name, stacks, 0\)/g) || []).length, 1);
assert.equal((source.match(/validateActiveLines\(info\)/g) || []).length, 2, "only the definition and frame-3 call consume active lines");
const predicate = between(source, "local function isTrustedRuntimePrimitive(fn)", "    local provenancePrimitives =");
const threadEntry = source.match(/\{ 'Citizen\.CreateThreadNow', Citizen\.CreateThreadNow \},/);
assert.ok(threadEntry, "the immediate scheduler must participate in bootstrap admission");
const deny = between(source, "local blockedInternalApi = Trusted.PublicSurface.deny", "    local blockedEventBridge = Trusted.PublicSurface.deny");
const privateKeys = between(source, "local PRIVATE_NATIVE_KEYS =", "local function readonlyPublicNativePairs");
const publicUpdate = between(source, "local function updatePublicNativeEntry(", "\nend") + "\nend";

function run(script) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    assert.equal(lauxlib.luaL_dostring(state, to_luastring(script)), lua.LUA_OK, lua.lua_tojsstring(state, -1));
  } finally {
    lua.lua_close(state);
  }
}

const fixtures = ["", "\n", "a", "a\n", "\n\n", "a\r\nb\rc\n", "/*", "/*\n", " -- /*\n", "\t/*\n", "a\0b\n", "ä\n🙂", "x".repeat(4000) + "\n"];
// A byte-preserving independent oracle catches line-ending, empty-line and unterminated-line drift.
function luaBytes(value) {
  return '"' + [...Buffer.from(value)].map(byte => `\\${String(byte).padStart(3, "0")}`).join("") + '"';
}
const lineCases = fixtures.map(value => {
  const normalized = value.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const terminated = normalized.split("\n").slice(0, -1);
  const comments = terminated.some(line => {
    const trimmed = line.replace(/^[\t\v\f ]+|[\t\v\f ]+$/g, "");
    return !trimmed.startsWith("--") && trimmed.includes("/*");
  });
  return `{ ${luaBytes(value)}, {${lines.map(luaBytes).join(",")}}, ${comments} }`;
}).join(",\n");

const factory = `
local function make(previous, contents, getter)
    local Trusted = { string = string, table = table, pairs = pairs, ipairs = ipairs,
        pcall = pcall, type = type, tostring = tostring, debug = { getinfo = getter or debug.getinfo } }
    local resourceName = 'Wails'
    local function trustedGetResourceState() return 'started' end
    local reads = 0
    local function trustedLoadResourceFile()
        reads = reads + 1
        if contents == false then error('read failed') end
        return contents
    end
    local function old() ${validator(source).replace(selective, "'SnlLt'")}
        return { lines = getCachedFileLines, gather = gatherStack, validate = validateNativeCallStack,
            clear = clearResourceCaches, reads = function() return reads end }
    end
    local function current() ${validator(source)}
        return { lines = getCachedFileLines, gather = gatherStack, validate = validateNativeCallStack,
            clear = clearResourceCaches, reads = function() return reads end }
    end
    return previous and old() or current()
end
`;
run(`
${factory}
for _, case in ipairs({${lineCases}}) do
    local api = make(false, case[1])
    local lines, comments = api.lines('Wails', 'fixture.lua')
    assert(#lines == #case[2] and comments == case[3], 'line shape/comment flag')
    for index, expected in ipairs(case[2]) do assert(lines[index] == expected, 'line bytes') end
    assert(api.lines('Wails', 'fixture.lua') == lines and api.reads() == 1, 'cache reuse')
    api.clear('Wails')
    assert(api.lines('Wails', 'fixture.lua') ~= lines and api.reads() == 2, 'cache invalidation')
end
for _, contents in ipairs({false}) do
    local api = make(false, contents)
    local lines, comments = api.lines('Wails', 'missing.lua')
    assert(lines == nil and comments == false)
    assert(api.lines('Wails', 'missing.lua') == nil and api.reads() == 2, 'failed reads are retryable')
end
local frames, requests = {}, {}
local function getinfo(level, options)
    requests[#requests + 1] = options
    local frame = frames[level - 1]
    if not frame then return nil end
    local copy = {}
    for key, value in pairs(frame) do
        if key ~= 'activelines' or options:find('L', 1, true) then copy[key] = value end
    end
    return copy
end
local content = 'function test()\\n SetEntityHealth()\\nend\\n'
for case = 1, 12 do
    frames = {
        { istailcall = false },
        { short_src = '@Wails/stuff/client/client.lua', currentline = 2, name = 'SetEntityHealth', namewhat = 'global' },
        { short_src = '@Wails/stuff/client/client.lua', source = '@Wails/stuff/client/client.lua',
            what = 'Lua', namewhat = 'local', linedefined = 1, lastlinedefined = 3, currentline = 2,
            activelines = {[1] = true, [2] = true, [3] = true} },
        { what = 'C', short_src = '[C]' },
    }
    local expected = case == 1 or case == 2
    if case == 2 then frames[3].short_src = 'citizen:/scripting/lua/scheduler.lua' end
    if case == 3 then frames[1].istailcall = true end
    if case == 4 then frames[2].short_src = '?' end
    if case == 5 then frames[2].short_src = '[C]' end
    if case == 6 then frames[2].short_src = 'citizen:/scripting/lua/scheduler.lua' end
    if case == 7 then frames[2].short_src = '@foreign/stuff/client/client.lua' end
    if case == 8 then frames[2].currentline = 0 end
    if case == 9 then frames[3].activelines[2] = nil end
    if case == 10 then frames[3].short_src = '?' end
    if case == 11 then frames[3].short_src = '[string ""]' end
    if case == 12 then frames[3].source = 'Luraph invalid' end
    local before, after = make(true, content, getinfo), make(false, content, getinfo)
    local oldOk, oldReason = before.validate('SetEntityHealth', before.gather(2), 0)
    local newOk, newReason = after.validate('SetEntityHealth', after.gather(2), 0)
    assert(oldOk == expected, 'fixture must exercise its intended verdict: ' .. case .. ':' .. tostring(oldReason))
    assert(newOk == oldOk and newReason == oldReason, 'verdict/reason changed: ' .. case)
end
for i = 1, 30 do frames[i] = { currentline = i, activelines = {[i] = true}, istailcall = i == 9 } end
requests = {}
local api = make(false, content, getinfo)
local stack = api.gather(2)
assert(#stack == 25 and #requests == 25, 'bounded full stack')
for i = 1, 25 do
    assert(stack[i].currentline == i and stack[i].istailcall == (i == 9), 'fresh metadata')
    assert((stack[i].activelines ~= nil) == (i == 3), 'only the consumed active-lines table')
end
frames[3].activelines = {[77] = true}
assert(api.gather(2)[3].activelines[77], 'active lines must be refreshed')
frames = {frames[1]}
assert(api.gather(2) == stack and #stack == 1 and stack[25] == nil, 'reused buffer clears stale frames')
frames = {}
assert(#api.gather(2) == 0)
local real = make(false, content)
local function wrapper() local result = real.gather(2); return result end
local function caller() local result = wrapper(); return result end
local function owner() local result = caller(); return result end
local actual = owner()
local expectedLines = debug.getinfo(owner, 'L').activelines
assert(actual[1].activelines == nil and actual[2].activelines == nil)
for line, value in pairs(expectedLines) do assert(actual[3].activelines[line] == value) end
for line, value in pairs(actual[3].activelines) do assert(expectedLines[line] == value) end

-- Exercise the production deny installation and public-view filtering, including an absent API.
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${privateKeys}
for _, present in ipairs({true, false}) do
    local calls = 0
    local original = function() calls = calls + 1; return true end
    local globalEnvironment = { RegisterNuiCallback = present and original or nil }
    local publicNativeBacking, publicNativeBaseline = {}, {}
    local nativeSnapshot = { type = type, RegisterNuiCallback = present and original or nil }
    ${publicUpdate}
    updatePublicNativeEntry('RegisterNuiCallback', original)
    assert(publicNativeBacking.RegisterNuiCallback == nil, 'no convenience-proxy capability')
    local Trusted = { type = type, rawset = rawset, ipairs = ipairs,
        PublicSurface = { deny = function() return nil end } }
    local protectedDynamicFunctions = { RegisterNuiCallback = present and original or nil }
    local wrappedNativeWrappers = {}
    ${deny}
    assert(globalEnvironment.RegisterNuiCallback('test', original) == nil and calls == 0)
    assert(nativeSnapshot.RegisterNuiCallback == Trusted.PublicSurface.deny)
    assert(wrappedNativeWrappers.RegisterNuiCallback == Trusted.PublicSurface.deny, 'watchdog tracks denial')
    assert(publicNativeBacking.RegisterNuiCallback == nil and publicNativeBaseline.RegisterNuiCallback == nil)
    assert(debug.getupvalue(globalEnvironment.RegisterNuiCallback, 1) == nil, 'no raw capability upvalue')
end

-- Fengari labels its host builtins J, so translate host metadata only; Lua wrappers stay Lua.
local bootstrapType, bootstrapPcall, bootstrapStringDump = type, pcall, string.dump
local function bootstrapDebugGetInfo(fn, options)
    local info = debug.getinfo(fn, options)
    if info.what == 'J' then info.what = 'C'; info.source = '=[C]'; info.short_src = '[C]' end
    return info
end
${predicate}
local function admits(candidate)
    local Citizen = { CreateThreadNow = candidate }
    local primitives = { ${threadEntry[0]} }
    return isTrustedRuntimePrimitive(primitives[1][2])
end
assert(admits(string.byte), 'host runtime primitive admitted')
assert(not admits(function(...) return string.byte(...) end), 'preboot forwarding Lua wrapper rejected')
assert(not admits(nil) and not admits({}), 'missing or substituted primitive rejected')
`);
console.log("Native execution checks passed: source lines/cache, stack verdicts, fresh frame-3 lines, NUI closure and scheduler admission.");

// Optional source benchmark: node scripts/test-native-execution.mjs --bench <baseline-commit>
// This measures the local Lua VM, not FiveM/Luraph frame time.
if (process.argv[2] === "--bench") {
  const baseline = process.argv[3];
  assert.ok(baseline && !baseline.startsWith("-"));
  const old = execFileSync("git", ["show", `${baseline}:Wails/stuff/client/client.lua`], { cwd: root, encoding: "utf8" }).replace(/\r\n/g, "\n");
  run(`
    local Trusted = { string = string, table = table, pairs = pairs, ipairs = ipairs,
        pcall = pcall, type = type, tostring = tostring, debug = debug }
    local resourceName = 'Wails'
    local function trustedLoadResourceFile() return string.rep('local value = 1 -- sample source line\\n', 2000) end
    local function before() ${validator(old)} return getCachedFileLines, clearResourceCaches end
    local function after() ${validator(source)} return getCachedFileLines, clearResourceCaches end
    local oldRead, oldClear = before()
    local newRead, newClear = after()
    local function elapsed(read, clear)
        local started = os.clock()
        for _ = 1, 5 do clear('Wails'); read('Wails', 'fixture.lua') end
        return (os.clock() - started) * 200
    end
    local oldTimes, newTimes = {}, {}
    elapsed(oldRead, oldClear); elapsed(newRead, newClear)
    for round = 1, 5 do
        if round % 2 == 1 then
            oldTimes[round] = elapsed(oldRead, oldClear); newTimes[round] = elapsed(newRead, newClear)
        else
            newTimes[round] = elapsed(newRead, newClear); oldTimes[round] = elapsed(oldRead, oldClear)
        end
    end
    table.sort(oldTimes); table.sort(newTimes)
    print(string.format('Source line-cache cold fill (2000 lines): %.2f -> %.2f ms, %.1f%% less (Fengari median)',
        oldTimes[3], newTimes[3], 100 * (1 - newTimes[3] / oldTimes[3])))
  `);
}
