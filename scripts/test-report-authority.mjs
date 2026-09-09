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

const fences = [
  { prefix: "late-legacy-majority", groups: ["base", "gameEvent", "destroyedVehicle"],
    helpers: ["handleLegacyGameEvent", "deleteOwnedDestroyedVehicle"] },
  { prefix: "legacy-noclip-majority", groups: ["base", "enabled", "native", "strike", "reset", "movement"],
    helpers: ["legacyNcEnabled", "legacyNcNative", "legacyNcStrike", "resetLegacyNc", "legitimateLegacyMovement"] },
];
let fenceCases = 0;
for (const { prefix, groups, helpers } of fences) {
  const fenceMarker = "    privateInternalApis.LegacyDetectionAuthorityFence = ";
  const fenceStart = client.indexOf(fenceMarker + "(function(\n        baseA, baseB, baseC, baseD, baseE,\n        " + groups[1] + "A,");
  const fenceEnd = client.indexOf("\n    end)(", fenceStart);
  assert.ok(fenceStart >= 0 && fenceEnd > fenceStart, `extract full ${prefix} factory`);
  const current = client.slice(fenceStart + fenceMarker.length, fenceEnd) + "\n    end)";
  assert.doesNotMatch(current, /local function fail|return fail\(/);
  let restoredCalls = 0;
  const previous = current.replace(new RegExp(
    `if reportTamper then reportTamper\\('wails-private-state-leak', '${prefix}:([^']+)'\\) end\\n                return false`, "g"),
  (_, reason) => { restoredCalls++; return `return fail('${reason}')`; })
    .replace("            local expectedBase, baseVotes =", `            local function fail(name)
                if reportTamper then
                    reportTamper('wails-private-state-leak', '${prefix}:' .. name)
                end
                return false
            end
            local expectedBase, baseVotes =`);
  assert.equal(restoredCalls, groups.length + 1, "restore every original fail call and only those calls");
  const names = groups.flatMap(group => ["A", "B", "C", "D", "E"].map(letter => group + letter)).concat(helpers);
  const quoted = values => values.map(value => `'${value}'`).join(",");
  function fenceRunner(factory) {
    return `(function()
      local Trusted, reportTamper, ${helpers.join(", ")}
      local factory = ${factory}
      return function(shape, group, reporterMode, baseMode)
        local trace, values, labels, fence = {}, {}, {}
        local names, helpers = {${quoted(names)}}, {${quoted(helpers)}}
        local function label(value) return labels[value] or tostring(value) end
        local function fields()
            local found, result = {}, {}
            for index = 1, 80 do
                local name, value = debug.getupvalue(fence, index)
                if not name then break end
                found[name] = value
            end
            for _, name in ipairs(names) do result[#result + 1] = name .. '=' .. label(found[name]) end
            return table.concat(result, ',')
        end
        local function set(name, value)
            for index = 1, 80 do
                local key = debug.getupvalue(fence, index)
                if not key then break end
                if key == name then debug.setupvalue(fence, index, value) return end
            end
            error('missing fence cell: ' .. name)
        end
        local function results(packed)
            local output = { tostring(packed.n) }
            for index = 1, packed.n do output[#output + 1] = label(packed[index]) end
            return table.concat(output, ':')
        end
        local function reporter(tag, context, detail)
            trace[#trace + 1] = tag .. ':' .. context .. ':' .. detail .. '|' .. fields()
            if reporterMode == 'error' then error('report-error', 0) end
            if reporterMode == 'yield' then coroutine.yield('report') end
            return nil, false, 'ignored'
        end
        reportTamper = reporterMode ~= 'nil' and function(...) return reporter('report', ...) end or nil
        Trusted = {
            type = function(value) trace[#trace + 1] = 'type:' .. label(value) return type(value) end,
            pcall = function(fn, ...)
                trace[#trace + 1] = 'pcall:' .. label(fn) .. ':' .. results(table.pack(...))
                local result = table.pack(pcall(fn, ...))
                trace[#trace + 1] = 'pcall-result:' .. results(result)
                return table.unpack(result, 1, result.n)
            end,
        }
        for index = 1, ${groups.length} do
            values[index] = function(context)
                assert(index == 1, 'reader authorities must only be checked, never called')
                trace[#trace + 1] = 'base:' .. context
                if baseMode == 'error' then error('base-error', 0) end
                if baseMode == 'yield' then coroutine.yield('base') end
                if baseMode == 'replace' then
                    reportTamper = function(...) return reporter('replacement', ...) end
                    return false
                end
                if baseMode == 'remove' then reportTamper = nil return false end
                if baseMode == 'false' then return false, true end
                if baseMode == 'nil' then return nil, true end
                return true, nil, 'extra'
            end
            labels[values[index]] = 'function-' .. index
        end
        local alternate = function() error('minority must not execute', 0) end
        labels[alternate] = 'alternate'
        local args = {}
        for index = 1, ${groups.length} do
            for slot = 1, 5 do args[(index - 1) * 5 + slot] = values[index] end
        end
        fence = factory(table.unpack(args, 1, ${groups.length * 5}))
        for index, name in ipairs(helpers) do set(name, values[index + 1]) end
        local groupNames = {${quoted(groups)}}
        for slot, letter in ipairs({'A','B','C','D','E'}) do
            if shape == 'nil' then set(groupNames[group] .. letter, nil)
            elseif shape == 'false' then set(groupNames[group] .. letter, false)
            elseif shape == 'split' and slot <= 2 then set(groupNames[group] .. letter, alternate)
            elseif shape == 'split' and slot == 3 then set(groupNames[group] .. letter, nil)
            elseif shape == 'drift1' and slot == 1 then set(groupNames[group] .. letter, alternate)
            elseif shape == 'drift2' and slot <= 2 then set(groupNames[group] .. letter, alternate) end
        end
        if shape == 'local' then set(helpers[group - 1], alternate) end
        for invocation = 1, 2 do
            local co = coroutine.create(function() return pcall(fence, 'context') end)
            local resumes = 0
            repeat
                local result = table.pack(coroutine.resume(co))
                assert(result[1], tostring(result[2]))
                trace[#trace + 1] = coroutine.status(co) .. ':' .. results(result) .. '|' .. fields()
                resumes = resumes + 1
                assert(resumes < 32, 'bounded yield schedule')
            until coroutine.status(co) == 'dead'
        end
        return table.concat(trace, '\\n')
      end
    end)()`;
  }
  const fenceVector = `
    local function LPH_JIT_MAX(fn) return fn end
    local current, previous = ${fenceRunner(current)}, ${fenceRunner(previous)}
    local cases, seen = 0, {}
    for group = 1, ${groups.length} do
        for _, shape in ipairs({'healthy','nil','false','split','drift1','drift2','local'}) do
            if shape ~= 'local' or group > 1 then
                for _, reporter in ipairs({'normal','nil','error','yield'}) do
                    for _, base in ipairs({'true','false','nil','error','yield','replace','remove'}) do
                        local expected = previous(shape, group, reporter, base)
                        local actual = current(shape, group, reporter, base)
                        assert(actual == expected, shape .. '/' .. group .. '/' .. reporter .. '/' .. base
                            .. '\\nexpected=' .. expected .. '\\nactual=' .. actual)
                        for reason in actual:gmatch('${prefix.replace(/-/g, "%-")}:([^|\\n]+)') do seen[reason] = true end
                        cases = cases + 1
                    end
                end
            end
        end
    end
    for _, reason in ipairs({'base','base-call',${quoted(helpers)}}) do
        assert(seen[reason], 'unreached failure reason: ' .. reason)
    end
    return cases
  `;
  const fenceState = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(fenceState);
  const fenceCompiled = lauxlib.luaL_loadstring(fenceState, to_luastring(fenceVector));
  assert.equal(fenceCompiled, lua.LUA_OK, fenceCompiled === lua.LUA_OK ? "fence vector compiles"
    : to_jsstring(lua.lua_tostring(fenceState, -1)));
  const fenceRan = lua.lua_pcall(fenceState, 0, 1, 0);
  assert.equal(fenceRan, lua.LUA_OK, fenceRan === lua.LUA_OK ? "fence vector runs"
    : to_jsstring(lua.lua_tostring(fenceState, -1)));
  fenceCases += lua.lua_tointeger(fenceState, -1);
  lua.lua_close(fenceState);
}
assert.equal(fenceCases, (7 * 9 - 2) * 4 * 7);
console.log(`Late authority fence equivalence (real Lua VM): PASS (${fenceCases} cases, 11 failure reasons, repair snapshots, reporter mutation/yields and exact pcall returns)`);
