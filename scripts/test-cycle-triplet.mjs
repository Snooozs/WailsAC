import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8");
const start = client.indexOf("    local function readTriplet(");
const end = client.indexOf("\n    local function readProgress(", start);
assert.ok(start >= 0 && end > start, "extract the production triplet reader");
const production = client.slice(start, end);
const compareStart = production.indexOf("\n        local nameValue, threadValue, callerValue, generationValue");
const compareEnd = production.indexOf("\n        if not fullyIntact then", compareStart);
assert.ok(compareStart >= 0 && compareEnd > compareStart);
assert.doesNotMatch(production, /local function same\(/, "the per-read comparison closure must stay removed");

// Only the comparison shape changed. Keep the production decoder and per-call repair factories,
// but restore the independent original comparison function and call order as the reference.
const reference = production.slice(0, compareStart) + `
        local function same(validLeft, nameLeft, threadLeft, callerLeft, generationLeft,
                            validRight, nameRight, threadRight, callerRight, generationRight)
            return validLeft == true and validRight == true
                and nameLeft == nameRight and threadLeft == threadRight
                and callerLeft == callerRight and generationLeft == generationRight
        end
        local nameValue, threadValue, callerValue, generationValue
        if same(validA, nameA, threadA, callerA, generationA,
                validB, nameB, threadB, callerB, generationB) then
            nameValue, threadValue, callerValue, generationValue = nameA, threadA, callerA, generationA
        elseif same(validA, nameA, threadA, callerA, generationA,
                validC, nameC, threadC, callerC, generationC) then
            nameValue, threadValue, callerValue, generationValue = nameA, threadA, callerA, generationA
        elseif same(validB, nameB, threadB, callerB, generationB,
                validC, nameC, threadC, callerC, generationC) then
            nameValue, threadValue, callerValue, generationValue = nameB, threadB, callerB, generationB
        else
            return nil, nil, nil, nil, true, false
        end
        local fullyIntact = same(validA, nameA, threadA, callerA, generationA,
            true, nameValue, threadValue, callerValue, generationValue)
            and same(validB, nameB, threadB, callerB, generationB,
                true, nameValue, threadValue, callerValue, generationValue)
            and same(validC, nameC, threadC, callerC, generationC,
                true, nameValue, threadValue, callerValue, generationValue)
` + production.slice(compareEnd);

const vector = `
local Trusted = { rawget = rawget, rawset = rawset, type = type, pcall = pcall, math = math }
local production = (function() ${production}; return readTriplet end)()
local reference = (function() ${reference}; return readTriplet end)()
local worker = 'worker'
local threadA, threadB = coroutine.create(function() end), coroutine.create(function() end)
local callerA, callerB = function() end, function() end
local nan = 0 / 0
local function encode(value)
    if value == threadA then return 'threadA' end
    if value == threadB then return 'threadB' end
    if value == callerA then return 'callerA' end
    if value == callerB then return 'callerB' end
    if type(value) == 'number' and value ~= value then return 'NaN' end
    if type(value) == 'table' then return 'table:' .. rawget(value, 'tag') end
    return tostring(value)
end
local function tuple(values)
    local parts = {}
    for i = 1, values.n do parts[i] = encode(values[i]) end
    return table.concat(parts, ',')
end
local function run(reader, a, b, c, equalityMode)
    local equalityCalls, reads, writes = 0, 0, 0
    local equality = {
        __eq = function(left, right)
            equalityCalls = equalityCalls + 1
            if equalityMode == 1 then return equalityCalls % 2 == 1 end
            if equalityMode == 2 then return equalityCalls == 1 end
            return true
        end,
    }
    local hostileA = setmetatable({ tag = 'A' }, equality)
    local hostileB = setmetatable({ tag = 'B' }, equality)
    local hostileC = setmetatable({ tag = 'C' }, equality)
    local function capsule(kind)
        if kind == 1 then return nil end
        if kind == 2 then return false end
        if kind == 3 then return function() error('unreadable capsule') end end
        local name, thread, caller, generation = worker, threadA, callerA, 0
        if kind == 5 then thread = threadB end
        if kind == 6 then caller = callerB end
        if kind == 7 then generation = 1 end
        if kind == 8 then name = 'wrong-worker' end
        if kind == 9 then caller = false end
        if kind == 10 then generation = '1' end
        if kind == 11 then generation = nan end
        if kind == 12 then generation = -1 end
        if kind == 13 then generation = 0.5 end
        if kind == 14 then generation = 2147483647 end
        if kind == 15 then generation = math.huge end
        if kind == 16 then thread = nan end
        if kind == 17 then thread = hostileA end
        if kind == 18 then thread = hostileB end
        if kind == 19 then thread = hostileC end
        return function() return name, thread, caller, generation end
    end
    local tableA, tableB, tableC = { [worker] = capsule(a) }, { [worker] = capsule(b) }, { [worker] = capsule(c) }
    Trusted.pcall = function(fn, ...)
        reads = reads + 1
        return pcall(fn, ...)
    end
    Trusted.rawset = function(target, key, value)
        writes = writes + 1
        return rawset(target, key, value)
    end
    local first = tuple(table.pack(reader(tableA, tableB, tableC, worker)))
    local second = tuple(table.pack(reader(tableA, tableB, tableC, worker)))
    local states = {}
    for index, target in ipairs({ tableA, tableB, tableC }) do
        local value = rawget(target, worker)
        states[index] = type(value) == 'function' and tuple(table.pack(pcall(value))) or encode(value)
    end
    -- A new discrepancy after a successful read must still be observed on the next call.
    tableB[worker] = capsule(7)
    local afterMutation = tuple(table.pack(reader(tableA, tableB, tableC, worker)))
    return table.concat({ first, second, table.concat(states, '/'), afterMutation,
        'reads=' .. reads, 'writes=' .. writes, 'equals=' .. equalityCalls }, '|')
end
local cases = 0
for a = 1, 19 do
    for b = 1, 19 do
        for c = 1, 19 do
            local expected = run(reference, a, b, c, 0)
            local actual = run(production, a, b, c, 0)
            assert(actual == expected, a .. '/' .. b .. '/' .. c .. '\\n' .. expected .. '\\n' .. actual)
            cases = cases + 1
        end
    end
end
-- Reusing a previous AB/AC comparison changes these stateful __eq sequences. Re-evaluate the
-- original comparisons, even after selecting the majority, to preserve malformed-capsule behavior.
for mode = 1, 2 do
    for a = 17, 19 do
        for b = 17, 19 do
            for c = 17, 19 do
                assert(run(production, a, b, c, mode) == run(reference, a, b, c, mode),
                    'stateful equality ' .. mode .. ':' .. a .. '/' .. b .. '/' .. c)
                cases = cases + 1
            end
        end
    end
end
return cases
`;

const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
const compiled = lauxlib.luaL_loadstring(state, to_luastring(vector));
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "triplet vector compiles"
  : to_jsstring(lua.lua_tostring(state, -1)));
const ran = lua.lua_pcall(state, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "triplet vector runs"
  : to_jsstring(lua.lua_tostring(state, -1)));
const cases = lua.lua_tointeger(state, -1);
lua.lua_close(state);
assert.equal(cases, 19 ** 3 + 2 * 3 ** 3);
console.log(`Cycle triplet equivalence (real Lua VM): PASS (${cases} patterns, live repairs and stateful equality)`);
