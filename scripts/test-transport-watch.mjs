#!/usr/bin/env node
// The transport watch loop in server.lua wakes up every 100 ms and walks every connected player. For a
// player whose handshake is finished and whose readiness is confirmed, which is every player for almost
// all of a session, none of its checks can act (each one needs a missing handshake or a missing readiness
// confirmation), yet each used to be evaluated and a helper called. The loop now leaves such a player after
// two table reads.
//
// The per-player part of the loop is run in a real Lua VM (fengari) next to its frozen original
// (scripts/reference-lua/transport-watch-loop.lua) over randomized players and states, and must produce the
// same drops, support notices, log lines, helper calls and state. The one fact the skip relies on is that
// reassertBootstrapIsolation returns at once for a banning player or a confirmed one; that is pinned
// against the real function below.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const normalize = (text) => text.replace(/\r\n?/g, "\n");
const server = normalize(readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8"));
const referenceFile = normalize(readFileSync(new URL("./reference-lua/transport-watch-loop.lua", import.meta.url), "utf8"));

const START = "            for src in pairs(sessionTokens) do";
const END = "        end\n    end\nend)\n\nRegisterNetEvent('wails:transportInitFailed')";
const first = server.indexOf(START);
assert.ok(first >= 0, "loop start marker");
const last = server.indexOf(END, first);
assert.ok(last > first, "loop end marker");
const shipped = server.slice(first, last);
const reference = referenceFile.slice(referenceFile.indexOf(START));
assert.ok(reference.startsWith(START));
assert.notEqual(shipped, reference);

function luaLong(text) {
  let level = 1;
  while (text.includes(`]${"=".repeat(level)}]`)) level++;
  return `[${"=".repeat(level)}[\n${text}]${"=".repeat(level)}]`;
}
function run(label, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  try {
    const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
    assert.equal(loaded, lua.LUA_OK, loaded === lua.LUA_OK ? "" : `${label} must compile: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    const ran = lua.lua_pcall(L, 0, 1, 0);
    assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : `${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    return to_jsstring(lua.lua_tostring(L, -1));
  } finally {
    lua.lua_close(L);
  }
}

const program = (shippedSource, steps) => String.raw`
local rngState = 20261021
local function rand(n)
    rngState = (rngState * 16807.0) % 2147483647.0
    return math.floor(rngState / 2147483647.0 * n) + 1
end
local function pick(list) return list[rand(#list)] end
local function chance(p) return rand(1000) <= p * 1000 end

local function build(source)
    local I = { log = {} }
    local function L(...)
        local t = table.pack(...)
        for i = 1, t.n do t[i] = tostring(t[i]) end
        I.log[#I.log + 1] = table.concat(t, '|', 1, t.n)
    end
    local env = setmetatable({}, { __index = function(_, name)
        local value = _G[name]
        if value == nil then error('loop used an undefined global: ' .. tostring(name), 2) end
        return value
    end })
    local names = {}
    env.sessionTokens, env.transportWatch, env.crossChannelLiveness = {}, {}, {}
    env.TRANSPORT_INIT_TIMEOUT_MS, env.HEARTBEAT_FIRST_MISS_GRACE_MS = 180000, 180000
    env.now = 1000000
    env.GetPlayerName = function(src) return names[src] end
    env.ingress = function() return { wailsTransportDestroySession = function(_, src) L('destroy', src) end } end
    env.newTransportWatchState = function(src)
        L('new-state', src)
        return { ready = false, spawned = false, initDeadline = env.now + 1000, heartbeatDeadline = env.now + 1000 }
    end
    env.markSpawnedIfMoved = function(src, state, now)
        L('mark-spawned', src, now)
        if src % 2 == 0 then state.spawned = true state.initDeadline = now + 500 end
    end
    env.logPlayerDev = function(src, message) L('dev', src, message) end
    env.DropPlayer = function(src, message) L('drop', src, message) end
    env.WailsSessionSecurityPrivate = {
        timerReached = function(now, deadline) return type(deadline) == 'number' and now >= deadline end,
        emitSupportNotice = function(kind, text) L('notice', kind, text) end,
        supportStageSummary = function(state) return 'stages:' .. tostring(state.ready) end,
        -- the contract the skip leans on: a banning or a confirmed player returns at once, nothing else
        reassertBootstrapIsolation = function(src, state, now)
            local liveness = env.crossChannelLiveness[src]
            if state.banning or (liveness and liveness.clientReadyConfirmed) then return true end
            L('reassert', src)
            state.bootstrapIsolationReassertAt = now
            return (src + now) % 7 ~= 0
        end,
    }
    local chunk, problem = load('return function() ' .. source .. '\nend', '=loop', 't', env)
    if not chunk then error(problem) end
    I.body = chunk()
    I.env, I.names = env, names
    I.dump = function()
        local rows = {}
        for src, token in pairs(env.sessionTokens) do rows[#rows + 1] = 'token' .. src .. '=' .. tostring(token) end
        for src, s in pairs(env.transportWatch) do
            local keys = {}
            for k, v in pairs(s) do keys[#keys + 1] = k .. '=' .. tostring(v) end
            table.sort(keys)
            rows[#rows + 1] = 'watch' .. src .. '{' .. table.concat(keys, ',') .. '}'
        end
        table.sort(rows)
        return table.concat(rows, ';')
    end
    return I
end

local reference = build(${luaLong(reference)})
local shipped = build(${luaLong(shippedSource)})
local both = { reference, shipped }

for src = 1, 8 do
    for _, I in ipairs(both) do
        I.names[src] = 'player' .. src
        I.env.sessionTokens[src] = 'token'
    end
end

local drops, notices, skipped = 0, 0, 0
for step = 1, ${steps} do
    -- one set of random changes, applied to both worlds
    local ops = {}
    for _ = 1, rand(6) do
        local src = rand(8)
        local kind = rand(11)
        local value = chance(0.5)
        local deadline = pick({ -5000, -1, 0, 1, 500, 100000 })
        ops[#ops + 1] = { kind, src, value, deadline }
    end
    local advance = pick({ 0, 100, 100, 100, 600, 2000 })
    local function apply(I)
        local env = I.env
        env.now = env.now + advance
        for _, op in ipairs(ops) do
            local kind, src, value, deadline = op[1], op[2], op[3], op[4]
            local state = env.transportWatch[src]
            if kind == 1 then I.names[src] = value and ('player' .. src) or nil
            elseif kind == 2 then env.sessionTokens[src] = value or nil
            elseif kind == 3 then env.transportWatch[src] = value and { ready = chance(0.5) and true or false, spawned = false, initDeadline = env.now + deadline, heartbeatDeadline = env.now + deadline } or nil
            elseif kind == 4 and state then state.ready = value
            elseif kind == 5 and state then state.spawned = value
            elseif kind == 6 and state then state.banning = value or nil
            elseif kind == 7 then env.crossChannelLiveness[src] = value and { clientReadyConfirmed = true } or nil
            elseif kind == 8 then env.crossChannelLiveness[src] = { clientReadyConfirmed = value }
            elseif kind == 9 and state then state.initDeadline = env.now + deadline
            elseif kind == 10 and state then state.heartbeatDeadline = env.now + deadline
            elseif kind == 11 and state then state.ready = true env.crossChannelLiveness[src] = { clientReadyConfirmed = true } end
        end
    end
    -- chance() is the shared stream: draw the per-instance values once, in the same order, for both
    local savedState = rngState
    apply(reference)
    rngState = savedState
    apply(shipped)
    local logs = {}
    for index, I in ipairs(both) do
        I.log = {}
        I.body()
        logs[index] = table.concat(I.log, '\n')
    end
    if logs[1] ~= logs[2] then
        error(('loop output differs at step %d:\n--- reference\n%s\n--- shipped\n%s'):format(step, logs[1], logs[2]))
    end
    local a, b = reference.dump(), shipped.dump()
    if a ~= b then error(('loop state differs at step %d:\n--- reference\n%s\n--- shipped\n%s'):format(step, a, b)) end
    local _, dropCount = logs[1]:gsub('drop|', 'drop|')
    drops = drops + dropCount
    local _, noticeCount = logs[1]:gsub('notice|', 'notice|')
    notices = notices + noticeCount
    -- players the shipped loop did not have to look at: ready, confirmed, not banning
    for src, s in pairs(shipped.env.transportWatch) do
        local liveness = shipped.env.crossChannelLiveness[src]
        if s.ready and liveness and liveness.clientReadyConfirmed and not s.banning then skipped = skipped + 1 end
    end
end
return table.concat({ drops, notices, skipped }, ':')
`;

const STEPS = 6000;
const check = (source) => run("transport watch differential", program(source, STEPS));
const [drops, notices, skipped] = check(shipped).split(":").map(Number);
assert.ok(drops > 100, `the vectors must reach drops (${drops})`);
assert.ok(notices > 50, `the vectors must reach support notices (${notices})`);
assert.ok(skipped > 3000, `the vectors must reach the skipped players (${skipped})`);

// The skip is only right while reassertBootstrapIsolation does nothing for a banning or a confirmed player.
const reassert = server.slice(
  server.indexOf("WailsSessionSecurityPrivate.reassertBootstrapIsolation = function(src, state, now)"),
);
assert.ok(
  reassert.startsWith(
    "WailsSessionSecurityPrivate.reassertBootstrapIsolation = function(src, state, now)\n" +
      "    local liveness = crossChannelLiveness[src]\n" +
      "    if state.banning or (liveness and liveness.clientReadyConfirmed) then return true end\n",
  ),
  "reassertBootstrapIsolation must return at once for a banning or confirmed player",
);

const mutations = [
  ["a confirmed player is skipped even when its handshake is not done", (s) => s.replace("(state.ready and steadyLiveness and steadyLiveness.clientReadyConfirmed)", "(steadyLiveness and steadyLiveness.clientReadyConfirmed)")],
  ["a ready player is skipped even when readiness is not confirmed", (s) => s.replace("(state.ready and steadyLiveness and steadyLiveness.clientReadyConfirmed)", "state.ready")],
  ["a skipped player is not looked at for a missing handshake", (s) => s.replace("if not state.banning and not state.ready and not state.spawned then", "if false then")],
];
const uncaught = [];
for (const [name, mutate] of mutations) {
  const mutated = mutate(shipped);
  assert.notEqual(mutated, shipped, `mutation anchor missing: ${name}`);
  try {
    check(mutated);
    uncaught.push(name);
  } catch (error) {
    if (!/differs/.test(String(error.message))) throw error;
  }
}
assert.deepEqual(uncaught, [], `mutations not caught: ${uncaught.join("; ")}`);

console.log(`transport watch loop: shipped == reference over ${STEPS} rounds (${drops} drops, ${notices} notices, ${skipped} players skipped), ${mutations.length} mutations caught`);
