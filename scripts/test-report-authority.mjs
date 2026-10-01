import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const marker = "    local report = ";
const start = client.indexOf(marker + "(function(authorityA, authorityB, authorityC, authorityD, authorityE)");
const end = client.indexOf("\n    end)(", start);
assert.ok(start >= 0 && end > start, "extract the production report authority factory");
const production = client.slice(start + marker.length, end) + "\n    end)";
const fastStart = production.indexOf("            local candidate = authorityA");
const fastEnd = production.indexOf("            local balance = 1", fastStart);
assert.ok(fastStart >= 0 && fastEnd > fastStart, "extract only the new agreement fast path");
const reference = production.slice(0, fastStart)
  + "            local candidate, balance = authorityA, 1"
  + production.slice(fastEnd + "            local balance = 1".length);

function runner(factory) {
  return `(function()
    local Trusted = { type = type }
    local trustedBanPlayer, enabled, reportTamper
    local factory = ${factory}
    return function(slots, localIndex, gateMode, returnMode, equalityMode)
        local calls, findings, equalityCalls = {}, {}, 0
        local values = {}
        values[1] = function(name, reason)
            calls[#calls + 1] = 'A:' .. name .. ':' .. reason
            if returnMode == 'error' then error('report-error', 0) end
            if returnMode == 'nil' then return nil end
            if returnMode == 'string' then return 'true' end
            return true
        end
        values[2] = function(name, reason)
            calls[#calls + 1] = 'B:' .. name .. ':' .. reason
            return false
        end
        local mt = { __eq = function()
            equalityCalls = equalityCalls + 1
            if equalityMode == 1 then return equalityCalls % 2 == 1 end
            if equalityMode == 2 then return equalityCalls == 1 end
            return true
        end }
        -- Slot 3 is deliberately nil; table values have stateful equality and must never reach
        -- extra fast-path comparisons, even when every authority cell contains the same table.
        values[4], values[5] = setmetatable({ tag = 'X' }, mt), setmetatable({ tag = 'Y' }, mt)
        local function label(value)
            if type(value) == 'function' then return value == values[1] and 'A' or 'B' end
            if type(value) == 'table' then return rawget(value, 'tag') end
            return tostring(value)
        end
        trustedBanPlayer = values[localIndex]
        reportTamper = function(context, detail)
            findings[#findings + 1] = context .. ':' .. detail
        end
        local report = factory(values[slots[1]], values[slots[2]], values[slots[3]], values[slots[4]], values[slots[5]])
        local function setAuthority(name, value)
            for index = 1, 20 do
                local key = debug.getupvalue(report, index)
                if not key then break end
                if key == name then debug.setupvalue(report, index, value) return end
            end
            error('missing authority: ' .. name)
        end
        enabled = function(name)
            calls[#calls + 1] = 'enabled:' .. name .. ':target=' .. label(trustedBanPlayer)
            if gateMode == 'error' then error('enabled-error', 0) end
            if gateMode == 'mutate' then
                setAuthority('authorityA', values[2])
                trustedBanPlayer = values[2]
            end
            return gateMode ~= 'off' and name ~= '__wails_internal_authority_fence__'
        end
        local results = {}
        for index, name in ipairs({ 'Teleport', '__wails_internal_authority_fence__' }) do
            local ok, result = pcall(report, name, 'reason')
            results[index] = tostring(ok) .. ':' .. tostring(result)
        end
        -- Compare all repaired authority cells and the target after both a real report and the
        -- sentinel path. Finding order also proves target repair happened before enabled().
        local finalCells = {}
        for index = 1, 20 do
            local name, value = debug.getupvalue(report, index)
            if not name then break end
            finalCells[name] = value
        end
        local state = {}
        for _, name in ipairs({ 'authorityA', 'authorityB', 'authorityC', 'authorityD', 'authorityE' }) do
            state[#state + 1] = label(finalCells[name])
        end
        return table.concat(results, ',') .. '|' .. table.concat(calls, ',')
            .. '|' .. table.concat(findings, ',') .. '|' .. table.concat(state, ',')
            .. '|target=' .. label(trustedBanPlayer) .. '|equals=' .. equalityCalls
    end
end)()`;
}

const vector = `
local production = ${runner(production)}
local reference = ${runner(reference)}
local cases = 0
local function check(slots, localIndex, gateMode, returnMode, equalityMode)
    local expected = reference(slots, localIndex, gateMode, returnMode, equalityMode)
    local actual = production(slots, localIndex, gateMode, returnMode, equalityMode)
    assert(actual == expected, table.concat(slots, ',') .. '/' .. localIndex .. '/' .. gateMode
        .. '/' .. returnMode .. '\\nexpected=' .. expected .. '\\nactual=' .. actual)
    cases = cases + 1
end
for encoded = 0, 5^5 - 1 do
    local slots, rest = {}, encoded
    for index = 1, 5 do slots[index], rest = rest % 5 + 1, math.floor(rest / 5) end
    for localIndex = 1, 3 do
        for _, gateMode in ipairs({ 'on', 'off', 'error' }) do
            check(slots, localIndex, gateMode, 'true', 1)
        end
    end
end
-- Callback-side authority mutation must not change which candidate this invocation calls.
for _, slots in ipairs({ {1,1,1,1,1}, {1,1,1,2,3}, {2,1,1,1,3}, {2,2,2,2,2} }) do
    for localIndex = 1, 3 do
        for _, gateMode in ipairs({ 'on', 'off', 'error', 'mutate' }) do
            for _, returnMode in ipairs({ 'true', 'nil', 'string', 'error' }) do
                check(slots, localIndex, gateMode, returnMode, 1)
            end
        end
    end
end
for equalityMode = 0, 2 do
    for encoded = 0, 2^5 - 1 do
        local slots, rest = {}, encoded
        for index = 1, 5 do slots[index], rest = rest % 2 + 4, math.floor(rest / 2) end
        check(slots, 4, 'on', 'true', equalityMode)
    end
end
return cases
`;

const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
const compiled = lauxlib.luaL_loadstring(state, to_luastring(vector));
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "report vector compiles"
  : to_jsstring(lua.lua_tostring(state, -1)));
const ran = lua.lua_pcall(state, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "report vector runs"
  : to_jsstring(lua.lua_tostring(state, -1)));
const cases = lua.lua_tointeger(state, -1);
lua.lua_close(state);
assert.equal(cases, 5 ** 5 * 3 * 3 + 4 * 3 * 4 * 4 + 3 * 2 ** 5);
console.log(`Report authority equivalence (real Lua VM): PASS (${cases} cases, repair order, callback mutation and stateful equality)`);

// The two late authority fence layers (late-legacy helpers, legacy NoClip helpers) used to be
// pinned here as an equivalence between two formulations of their five-way vote and repair. Since
// 2026-10-01 they are detect-only and have no vote left to compare; scripts/test-lean-fences.mjs
// runs the shipped layers in a real Lua VM and checks every guarded helper is detected, named and
// left unrepaired, and that the outer layers pass a clean crossing through to the base fence.
