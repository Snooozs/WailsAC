import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const profilerStart = client.indexOf("do\n    local profileState = {");
const profilerEnd = client.indexOf("\ninternalRegisterNUICallback('secure_transport_control'", profilerStart);
assert.ok(profilerStart > 0 && profilerEnd > profilerStart);
const profiler = client.slice(profilerStart, profilerEnd);
assert.match(profiler, /record = function\(lane, startedAt\)\s+if not nativeWatchExpectedEnabled or startedAt <= 0 then return end\s+local endedAt = readClientTimer\(\)/,
  "disabled diagnostics must return before any timer, state change, or logging");

const sites = [
  ["heartbeat-config", "configProfileStartedAt"], ["heartbeat-mac", "macProfileStartedAt"],
  ["heartbeat-send", "sendProfileStartedAt"], ["heartbeat", "profileStartedAt"],
  ["live-state", "profileStartedAt"],
];
const lines = client.split("\n");
const snippets = sites.map(([lane, clock], index) => {
  const call = `Trusted.clientProfiler.record('${lane}', ${clock})`;
  const gated = `if nativeWatchExpectedEnabled then ${call} end`;
  const matches = lines.flatMap((line, i) => line.includes(call) ? [i] : []);
  assert.equal(matches.length, 1, `${lane}: one diagnostic call site`);
  const line = matches[0];
  assert.equal(lines[line].trim(), gated, `${lane}: gate only the diagnostic call`);
  // Keep the actual neighbouring scope end, including the heartbeat's unconditional clock read.
  const snippet = index < 3 ? lines.slice(line - 1, line + 1).join("\n")
    : lines.slice(line, line + (lane === "heartbeat" ? 3 : 2)).join("\n");
  assert.equal((snippet.match(/Trusted\.profilerScopeEnd\(\)/g) || []).length, 1);
  assert.match(snippet, /if Trusted\.PROFILER_SCOPES_ANY then Trusted\.profilerScopeEnd\(\) end/);
  if (lane === "heartbeat") assert.ok(snippet.includes("Trusted.lastHeartbeatCompletedAt = readClientTimer()"));
  return { current: snippet, previous: snippet.replace(gated, call) };
});
function callbacks(version) {
  return snippets.map((snippet) => `function(startedAt)
    local configProfileStartedAt, macProfileStartedAt, sendProfileStartedAt, profileStartedAt =
        startedAt, startedAt, startedAt, startedAt
    ${snippet[version]}
end`).join(",\n");
}

const vector = `
local names = { ${sites.map(([lane]) => `'${lane}'`).join(", ")} }
local function run(version, mask, scopes, startMode, clockValid)
    local nativeWatchExpectedEnabled = false
    local trace, active, summaries, totalCalls, enabledCalls, step, now = {}, {}, 0, 0, 0, '', 0
    local Trusted = { ipairs = ipairs, math = math, tostring = tostring, table = table,
        PROFILER_SCOPES_ANY = scopes }
    Trusted.profilerScopeEnd = function() trace[#trace + 1] = 'scope-end:' .. step end
    local function readClientTimer()
        trace[#trace + 1] = 'clock:' .. step
        return now
    end
    local function queueLiveStateDevLog(level, message)
        summaries = summaries + 1
        trace[#trace + 1] = level .. ':' .. message
    end
    ${profiler}
    local originalRecord = Trusted.clientProfiler.record
    Trusted.clientProfiler.record = function(lane, startedAt)
        totalCalls = totalCalls + 1
        if nativeWatchExpectedEnabled then
            active[#active + 1] = lane .. ':' .. startedAt
            trace[#trace + 1] = 'record:' .. lane
        end
        return originalRecord(lane, startedAt)
    end
    local previous, current = { ${callbacks("previous")} }, { ${callbacks("current")} }
    local calls = version == 'old' and previous or current
    local expectedActive, expectedTrace = {}, {}
    for round = 1, 2 do
        now = clockValid and (round == 1 and 110 or 60111) or 0
        local startedAt = startMode <= 0 and startMode or (round == 1 and 100 or 60101)
        for index, call in ipairs(calls) do
            step = names[index]
            -- Read the diagnostic flag afresh at every site, including enabled -> disabled.
            nativeWatchExpectedEnabled = (mask >> (index - 1)) & 1 == 1
            if scopes and index <= 3 then expectedTrace[#expectedTrace + 1] = 'scope-end:' .. step end
            if nativeWatchExpectedEnabled then
                enabledCalls = enabledCalls + 1
                expectedActive[#expectedActive + 1] = step .. ':' .. startedAt
                expectedTrace[#expectedTrace + 1] = 'record:' .. step
                if startedAt > 0 then expectedTrace[#expectedTrace + 1] = 'clock:' .. step end
            end
            if index == 4 then expectedTrace[#expectedTrace + 1] = 'clock:' .. step end
            if scopes and index >= 4 then expectedTrace[#expectedTrace + 1] = 'scope-end:' .. step end
            call(startedAt)
        end
    end
    assert(totalCalls == (version == 'old' and 10 or enabledCalls), 'only disabled calls may disappear')
    assert(table.concat(active, '|') == table.concat(expectedActive, '|'), 'active record order/arguments')
    local effects = {}
    for _, item in ipairs(trace) do
        if item:sub(1, 4) ~= 'dev:' then effects[#effects + 1] = item end
    end
    assert(table.concat(effects, '|') == table.concat(expectedTrace, '|'), 'scope/clock ordering')
    assert(summaries == ((mask > 0 and startMode > 0 and clockValid) and 1 or 0), 'summary window unchanged')
    assert(Trusted.lastHeartbeatCompletedAt == now, 'heartbeat completion clock must stay unconditional')
    return table.concat(trace, '|')
end
local cases = 0
for mask = 0, 31 do
    for _, scopes in ipairs({ false, true }) do
        for _, startedAt in ipairs({ -1, 0, 1 }) do
            for _, clockValid in ipairs({ false, true }) do
                assert(run('new', mask, scopes, startedAt, clockValid)
                    == run('old', mask, scopes, startedAt, clockValid), 'diagnostic effects differ')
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
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
const ran = lua.lua_pcall(state, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
assert.equal(lua.lua_tointeger(state, -1), 384);
lua.lua_close(state);
console.log("Client profiler gates: PASS (384 Lua cases; disabled calls removed, active effects and scope ends unchanged)");
