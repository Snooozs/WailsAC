import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function extract(start, end) {
  const first = client.indexOf(start);
  const last = client.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return client.slice(first, last);
}
const triplet = extract("    local function readTriplet(", "\n    local function readProgress(");
const progress = extract("    local function readProgress(", "\n    local function registerOwner(");
const oldTripletDecoder = "        local function decode(capsule)\n            if Trusted.type(capsule) ~= 'function' then return false end\n            local ok, nameValue, threadValue, callerValue, generationValue = Trusted.pcall(capsule)\n            if not ok or nameValue ~= workerName or Trusted.type(callerValue) ~= 'function'\n                or Trusted.type(generationValue) ~= 'number'\n                or generationValue ~= Trusted.math.floor(generationValue)\n                or generationValue < 0 or generationValue > 2147483646\n            then\n                return false\n            end\n            return true, nameValue, threadValue, callerValue, generationValue\n        end\n\n        local validA, nameA, threadA, callerA, generationA = decode(capsuleA)\n        local validB, nameB, threadB, callerB, generationB = decode(capsuleB)\n        local validC, nameC, threadC, callerC, generationC = decode(capsuleC)";
const oldProgressDecoder = "        local function decode(capsule)\n            if Trusted.type(capsule) ~= 'function' then return false end\n            local ok, nameValue, pulseValue, committedValue = Trusted.pcall(capsule)\n            if not ok or nameValue ~= workerName\n                or Trusted.type(pulseValue) ~= 'number'\n                or pulseValue ~= Trusted.math.floor(pulseValue)\n                or pulseValue < 0 or pulseValue > 2147483646\n                or Trusted.type(committedValue) ~= 'number'\n                or committedValue ~= Trusted.math.floor(committedValue)\n                or committedValue < 0 or committedValue > pulseValue\n            then\n                return false\n            end\n            return true, pulseValue, committedValue\n        end\n\n        local validA, pulseA, committedA = decode(capsuleA)\n        local validB, pulseB, committedB = decode(capsuleB)\n        local validC, pulseC, committedC = decode(capsuleC)";

function reference(source, nextStatement, decoder) {
  const first = source.indexOf("        local validA,");
  const last = source.indexOf(nextStatement, first);
  assert.ok(first >= 0 && last > first);
  assert.doesNotMatch(source, /local function decode\(/);
  for (const slot of ["A", "B", "C"]) {
    assert.ok(source.includes("Trusted.pcall(capsule" + slot + ")"),
      "each independent capsule must still be read through pcall");
  }
  return source.slice(0, first) + decoder + "\n" + source.slice(last);
}
const oldTriplet = reference(triplet,
  "        local nameValue, threadValue, callerValue, generationValue", oldTripletDecoder);
const oldProgress = reference(progress, "        local pulse, committed\n", oldProgressDecoder);

const vector = `
local Trusted = { rawget = rawget, rawset = rawset, type = type, pcall = pcall, math = math }
local originalPcall = pcall
local worker = 'worker'
local callerA, callerB = function() end, function() end
local threadA, threadB = coroutine.create(function() end), coroutine.create(function() end)
local progressA, progressB, progressC, securityThreadPulses
local newTriplet = (function() ${triplet}; return readTriplet end)()
local oldTriplet = (function() ${oldTriplet}; return readTriplet end)()
local newProgress = (function() ${progress}; return readProgress end)()
local oldProgress = (function() ${oldProgress}; return readProgress end)()
local nan = 0 / 0
local function encode(v)
    if v == callerA then return 'callerA' end
    if v == callerB then return 'callerB' end
    if v == threadA then return 'threadA' end
    if v == threadB then return 'threadB' end
    if type(v) == 'number' and v ~= v then return 'nan' end
    if type(v) == 'table' then return 'table' end
    return type(v) .. ':' .. tostring(v)
end
local function tuple(...)
    local n, values, out = select('#', ...), {...}, {}
    for i = 1, n do out[i] = encode(values[i]) end
    return n .. ':' .. table.concat(out, ',')
end
local function run(reader, kind, a, b, c)
    local reads, writes, trace, invoked = 0, 0, {}, 0
    local tables
    local function capsule(which)
        if which == 1 then return nil end
        if which == 2 then return false end
        if which == 3 then return setmetatable({}, { __call = function()
            error('a non-function capsule must never execute')
        end }) end
        return function()
            invoked = invoked + 1
            trace[#trace + 1] = which
            if which == 4 then error('fixture') end
            if which == 20 then return end
            if which == 21 then return nil end
            if which == 23 then error(nil, 0) end
            if which == 24 then error({}, 0) end
            if which == 25 then tables[2][worker] = capsule(13) end
            local name = which == 6 and 'other' or worker
            if kind == 'triplet' then
                local caller, generation, thread = callerA, 1, threadA
                if which == 7 then generation = '1' end
                if which == 8 then generation = -1 end
                if which == 9 then generation = 1.5 end
                if which == 10 then generation = 2147483647 end
                if which == 11 then generation = nan end
                if which == 12 then generation = math.huge end
                if which == 13 then caller = callerB end
                if which == 14 then caller = nil end
                if which == 15 then thread = threadB end
                if which == 16 then generation = 0 end
                if which == 17 then generation = 2147483646 end
                if which == 18 then generation = nil end
                if which == 19 then generation = invoked % 2 end
                if which == 22 then return name, thread, caller, generation, nil, 'tail' end
                return name, thread, caller, generation
            end
            local pulse, committed = 2, 1
            if which == 7 then pulse = '2' end
            if which == 8 then pulse = -1 end
            if which == 9 then pulse = 2.5 end
            if which == 10 then pulse = 2147483647 end
            if which == 11 then pulse = nan end
            if which == 12 then pulse = math.huge end
            if which == 13 then pulse = 3 end
            if which == 14 then committed = nil end
            if which == 15 then committed = 3 end
            if which == 16 then committed = -1 end
            if which == 17 then committed = 0.5 end
            if which == 18 then committed = '1' end
            if which == 19 then committed = invoked % 2 end
            if which == 22 then return name, pulse, committed, nil, 'tail' end
            return name, pulse, committed
        end
    end
    tables = {{[worker] = capsule(a)}, {[worker] = capsule(b)}, {[worker] = capsule(c)}}
    progressA, progressB, progressC = tables[1], tables[2], tables[3]
    securityThreadPulses = { gameplayWorkers = { [worker] = { pulse = 2, committed = 1 } } }
    Trusted.pcall = function(fn, ...)
        reads = reads + 1
        return originalPcall(fn, ...)
    end
    Trusted.rawset = function(...)
        writes = writes + 1
        return rawset(...)
    end
    local function read()
        if kind == 'triplet' then return tuple(reader(tables[1], tables[2], tables[3], worker)) end
        return tuple(reader(worker))
    end
    local first, second = read(), read()
    tables[2][worker] = capsule(13)
    securityThreadPulses.gameplayWorkers = false
    local changed = read()
    local result = { first, second, changed, 'reads=' .. reads, 'writes=' .. writes }
    for i = 1, 3 do
        local v = tables[i][worker]
        result[#result + 1] = type(v) == 'function' and tuple(originalPcall(v)) or encode(v)
    end
    local mirror = securityThreadPulses.gameplayWorkers
    result[#result + 1] = type(mirror) == 'table' and tuple(mirror[worker].pulse, mirror[worker].committed)
        or encode(mirror)
    result[#result + 1] = table.concat(trace, ',')
    return table.concat(result, '|')
end
local cases = 0
for a = 1, 19 do
    for b = 1, 19 do
        for c = 1, 19 do
            for _, pair in ipairs({
                { newTriplet, oldTriplet, 'triplet' },
                { newProgress, oldProgress, 'progress' },
            }) do
                local expected = run(pair[2], pair[3], a, b, c)
                local actual = run(pair[1], pair[3], a, b, c)
                assert(actual == expected, pair[3] .. ':' .. a .. '/' .. b .. '/' .. c
                    .. '\\n' .. expected .. '\\n' .. actual)
                cases = cases + 1
            end
        end
    end
end
for unusual = 20, 25 do
    for _, slots in ipairs({ { unusual, 5, 5 }, { 5, unusual, 5 }, { 5, 5, unusual },
        { unusual, unusual, unusual } }) do
        for _, pair in ipairs({ { newTriplet, oldTriplet, 'triplet' }, { newProgress, oldProgress, 'progress' } }) do
            assert(run(pair[1], pair[3], table.unpack(slots)) == run(pair[2], pair[3], table.unpack(slots)),
                'arity/error/in-read mutation: ' .. pair[3] .. '/' .. unusual)
            cases = cases + 1
        end
    end
end
return cases
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
const compiled = lauxlib.luaL_loadstring(state, to_luastring(vector));
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? ""
  : to_jsstring(lua.lua_tostring(state, -1)));
const ran = lua.lua_pcall(state, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? ""
  : to_jsstring(lua.lua_tostring(state, -1)));
assert.equal(lua.lua_tointeger(state, -1), 2 * 19 ** 3 + 48);
lua.lua_close(state);
console.log("Capsule decoder equivalence: PASS (13766 cases; three local decoder calls -> zero, independent pcalls preserved)");
