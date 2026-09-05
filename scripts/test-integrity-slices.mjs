import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const names = ["baseline", "backing", "global", "dynamic", "freeze"];
const ranges = names.map((name) => {
  const start = client.indexOf(`        local ${name}Count = `);
  const end = client.indexOf("\n        for ", start);
  assert.ok(start >= 0 && end > start, `extract shipped ${name} range`);
  return client.slice(start, end);
});
assert.doesNotMatch(client, /\bintegritySlice\s*\(/, "all five local helper calls must be removed");

function vector(sources) {
  return `
local INTEGRITY_PHASES = 4
-- Frozen pre-change helper is the reference; all five tested expressions come from client.lua.
local function reference(count, phase)
    if count <= 0 then return 1, 0 end
    local first = math.floor(count * phase / INTEGRITY_PHASES) + 1
    local last = math.floor(count * (phase + 1) / INTEGRITY_PHASES)
    return first, last
end
local actual = {
${sources.map((source, index) => `function(count, phase)
    local lengthReads, floorCalls = 0, 0
    local list = setmetatable({}, { __len = function() lengthReads = lengthReads + 1; return count end })
    local protectedGlobalFunctions, PROTECTED_DYNAMIC_FUNCTION_NAMES, DEEP_FREEZE_TABLE_NAMES = list, list, list
    local publicBaselineKeyCount, publicBackingKeyCount = count, count
    local Trusted = { math = { floor = function(value) floorCalls = floorCalls + 1; return math.floor(value) end } }
    ${source}
    return ${names[index]}First, ${names[index]}Last, lengthReads, floorCalls
end`).join(",\n")}
}
local cases = 0
local function check(count)
    for index, fn in ipairs(actual) do
        local previousLast = 0
        for phase = 0, INTEGRITY_PHASES - 1 do
            local expectedFirst, expectedLast = reference(count, phase)
            local first, last, lengthReads, floorCalls = fn(count, phase)
            assert(first == expectedFirst and last == expectedLast,
                'range mismatch at position ' .. index .. ', count ' .. count .. ', phase ' .. phase)
            assert(lengthReads == (index <= 2 and 0 or 1), 'each source length is sampled exactly once')
            assert(floorCalls == (count <= 0 and 0 or 2), 'zero/negative ranges keep the original short circuit')
            if count >= 0 then
                assert(first == previousLast + 1 and last >= first - 1, 'partition has no gap or overlap')
                previousLast = last
            end
            cases = cases + 1
        end
        if count >= 0 then assert(previousLast == count, 'all keys covered after four phases') end
    end
end
for count = 0, 513 do check(count) end
for _, count in ipairs({ -17, -1, 1023, 4096, 65535, 1048576, 2147483647.0, 4294967295.0 }) do check(count) end
return cases
`;
}

function execute(source, expectedFailure = false) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "slice vector compiles" : to_jsstring(lua.lua_tostring(state, -1)));
    const ran = lua.lua_pcall(state, 0, 1, 0);
    if (expectedFailure) {
      assert.notEqual(ran, lua.LUA_OK, "source-position mutation must fail");
      assert.match(to_jsstring(lua.lua_tostring(state, -1)), /range mismatch/);
      return;
    }
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "slice vector runs" : to_jsstring(lua.lua_tostring(state, -1)));
    return lua.lua_tointeger(state, -1);
  } finally {
    lua.lua_close(state);
  }
}
const cases = execute(vector(ranges));
for (let index = 0; index < ranges.length; index += 1) {
  const mutated = [...ranges];
  assert.ok(mutated[index].includes("(phase + 1)"));
  mutated[index] = mutated[index].replace("(phase + 1)", "phase");
  execute(vector(mutated), true);
}
console.log(`Integrity slices source regressions: PASS (${cases} ranges, all five source-position mutations rejected; 5 helper calls/tick removed)`);
