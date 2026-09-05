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

const sampleElapsed = `            local elapsedMs
            if endedAt >= startedAt then
                elapsedMs = endedAt - startedAt
            else
                elapsedMs = profileState.timerWrapMs - startedAt + endedAt
            end`;
const windowElapsed = `            local windowStartedAt = profileState.windowStartedAt
            local windowElapsedMs
            if endedAt >= windowStartedAt then
                windowElapsedMs = endedAt - windowStartedAt
            else
                windowElapsedMs = profileState.timerWrapMs - windowStartedAt + endedAt
            end
            if windowElapsedMs < profileState.windowMs then return end`;
assert.ok(profiler.includes(sampleElapsed) && profiler.includes(windowElapsed));
assert.doesNotMatch(profiler, /\belapsed\(/, "both private elapsed calls must be gone");
// Restore only the previous call boundary; the record body and all diagnostic gates come from source.
const previousProfiler = profiler
  .replace(sampleElapsed, '            local elapsedMs = elapsed(startedAt, endedAt)')
  .replace(windowElapsed, '            if elapsed(profileState.windowStartedAt, endedAt) < profileState.windowMs then return end')
  .replace('    Trusted.clientProfiler = {', `    local function elapsed(startedAt, endedAt)
        elapsedCalls = elapsedCalls + 1
        if endedAt >= startedAt then return endedAt - startedAt end
        return profileState.timerWrapMs - startedAt + endedAt
    end
    Trusted.clientProfiler = {`);
const elapsedVector = `
local function run(reference, scenario, mutation)
    local nativeWatchExpectedEnabled = scenario ~= 'disabled'
    local trace, elapsedCalls, profileState, summaries = {}, 0, nil, 0
    local now, startedAt, windowStartedAt, lane = 110, 100, 100, 'heartbeat'
    if scenario == 'first' or scenario == 'unknown-first' then windowStartedAt = 0 end
    if scenario == 'unknown' or scenario == 'unknown-first' then lane = 'unknown' end
    if scenario == 'start-zero' then startedAt = 0 end
    if scenario == 'start-negative' then startedAt = -1 end
    if scenario == 'start-nil' or scenario == 'disabled' then startedAt = nil end
    if scenario == 'start-false' then startedAt = false end
    if scenario == 'start-string' then startedAt = '100' end
    if scenario == 'start-nan' then startedAt = 0 / 0 end
    if scenario == 'timer-zero' then now = 0 end
    if scenario == 'timer-negative' then now = -1 end
    if scenario == 'timer-nil' then now = nil end
    if scenario == 'timer-false' then now = false end
    if scenario == 'timer-nan' then now = 0 / 0 end
    if scenario == 'timer-infinite' then now = math.huge end
    if scenario == 'wrap' then now, startedAt, windowStartedAt = 10, 4294967290, 4294967290 end
    if scenario == 'window-edge' then now, startedAt, windowStartedAt = 60110, 60100, 110 end
    if scenario == 'window-string' then windowStartedAt = 'invalid' end
    if scenario == 'too-long' then now, startedAt = 70001, 1 end
    if scenario == 'backwards' then now, startedAt = 90, 100 end
    local Trusted = { ipairs = ipairs, math = math, tostring = tostring, table = table }
    local function readClientTimer()
        trace[#trace + 1] = 'timer'
        if scenario == 'timer-error' then error('timer failure') end
        return now
    end
    local function queueLiveStateDevLog(level, message)
        summaries = summaries + 1
        trace[#trace + 1] = level .. ':' .. message
    end
    local current = function() ${profiler.replace('local profileState =', 'profileState =')} end
    local previous = function() ${previousProfiler.replace('local profileState =', 'profileState =')} end
    if reference then previous() else current() end
    Trusted.clientProfiler.reset()
    profileState.windowStartedAt = windowStartedAt
    if mutation ~= 0 then
        local backing = profileState.samples.heartbeat
        profileState.samples.heartbeat = setmetatable({}, {
            __index = function(_, key)
                trace[#trace + 1] = 'read:' .. key
                return backing[key]
            end,
            __newindex = function(_, key, value)
                trace[#trace + 1] = 'write:' .. key .. ':' .. tostring(value)
                if key == 'count' then
                    if mutation == 1 then profileState.windowStartedAt = now end
                    if mutation == 2 then profileState.timerWrapMs = 20 end
                    if mutation == 3 then error('sample write failure') end
                end
                backing[key] = value
            end,
        })
    end
    local function record(name, start)
        local results = table.pack(pcall(Trusted.clientProfiler.record, name, start))
        trace[#trace + 1] = 'return:' .. tostring(results[1]) .. ':' .. results.n .. ':'
            .. tostring(results[2]):gsub('^.-:%d+: ', '')
    end
    record(lane, startedAt)
    if scenario == 'summary' then
        for _, name in ipairs(profileState.lanes) do record(name, 100) end
        now = 60110
        record('heartbeat', 60100)
        if mutation == 0 then assert(summaries == 1 and profileState.windowStartedAt == now) end
        Trusted.clientProfiler.reset()
        assert(profileState.windowStartedAt == 0)
        now = 60120
        record('heartbeat', 60110)
    end
    trace[#trace + 1] = 'window:' .. tostring(profileState.windowStartedAt)
    for _, name in ipairs(profileState.lanes) do
        local sample = profileState.samples[name]
        trace[#trace + 1] = name .. ':' .. tostring(sample.count) .. ':' .. tostring(sample.totalMs)
            .. ':' .. tostring(sample.maxMs)
    end
    return table.concat(trace, '|'), elapsedCalls, summaries
end
local cases = 0
for _, scenario in ipairs({ 'normal', 'first', 'unknown', 'unknown-first', 'disabled', 'start-zero',
    'start-negative', 'start-nil', 'start-false', 'start-string', 'start-nan', 'timer-zero', 'timer-negative',
    'timer-nil', 'timer-false', 'timer-nan', 'timer-infinite', 'timer-error', 'wrap', 'window-edge',
    'window-string', 'too-long', 'backwards', 'summary' }) do
    for mutation = 0, 3 do
        local oldTrace, oldCalls, oldSummaries = run(true, scenario, mutation)
        local newTrace, newCalls, newSummaries = run(false, scenario, mutation)
        assert(oldTrace == newTrace and oldSummaries == newSummaries, scenario .. ': elapsed effects changed')
        assert(newCalls == 0, 'inlined profiler must not call elapsed')
        if mutation == 0 then
            if scenario == 'normal' or scenario == 'wrap' then assert(oldCalls == 2) end
            if scenario == 'too-long' or scenario == 'backwards' then assert(oldCalls == 1) end
            if scenario == 'disabled' or scenario == 'unknown' then assert(oldCalls == 0) end
        end
        if scenario == 'window-edge' and mutation == 1 then
            assert(newSummaries == 0, 'window start must be read after the sample-field mutation')
        end
        cases = cases + 1
    end
end
return cases
`;
const elapsedState = lauxlib.luaL_newstate();
lualib.luaL_openlibs(elapsedState);
const elapsedCompiled = lauxlib.luaL_loadstring(elapsedState, to_luastring(elapsedVector));
assert.equal(elapsedCompiled, lua.LUA_OK,
  elapsedCompiled === lua.LUA_OK ? '' : to_jsstring(lua.lua_tostring(elapsedState, -1)));
const elapsedRan = lua.lua_pcall(elapsedState, 0, 1, 0);
assert.equal(elapsedRan, lua.LUA_OK,
  elapsedRan === lua.LUA_OK ? '' : to_jsstring(lua.lua_tostring(elapsedState, -1)));
assert.equal(lua.lua_tointeger(elapsedState, -1), 96);
lua.lua_close(elapsedState);
console.log('Client profiler elapsed: PASS (96 Lua cases; active sample helper calls 2 -> 0, live windows unchanged)');
