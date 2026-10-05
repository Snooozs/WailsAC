#!/usr/bin/env node
// Equivalence of the shared.lua hot-path shortcuts found with `npm run bench:server -- --resources N`.
// Each one runs in a real Lua VM (fengari) next to the code it replaced, frozen below as REFERENCE_*,
// over randomized inputs, and must give the same answers and hold the same entries after every call:
//   1. consumeRoutingSignature keeps its replay ledger flat, keyed by sender, length-prefixed event
//      name and signature, instead of nested per sender and event (two tables built and pruned for
//      almost every event, since a player reaches any one resource only now and then).
// A mutation section proves the comparison would notice a wrong key or a wrong cleanup.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const shared = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(source, start, end) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return source.slice(first, last);
}

// ---- the replaced code, verbatim from 0a738b4 ---------------------------------------------------
const REFERENCE_CONSUME_ROUTING_SIGNATURE = String.raw`    local routingSignatures = {}
    local routingSignatureCleanup = 0

    local function consumeRoutingSignature(sender, eventName, signature)
        local now = originalGetGameTimer()
        if routingSignatures[sender] == nil then routingSignatures[sender] = {} end
        local perEvent = routingSignatures[sender]
        if perEvent[eventName] == nil then perEvent[eventName] = {} end
        if perEvent[eventName][signature] ~= nil then return false end
        perEvent[eventName][signature] = now
        if now - routingSignatureCleanup > 10000 then
            routingSignatureCleanup = now
            for senderId, events in pairs(routingSignatures) do
                for name, seen in pairs(events) do
                    for value, stamp in pairs(seen) do
                        if now - stamp > 10000 then seen[value] = nil end
                    end
                    if next(seen) == nil then events[name] = nil end
                end
                if next(events) == nil then routingSignatures[senderId] = nil end
            end
        end
        return true
    end

`;

const CURRENT_CONSUME_ROUTING_SIGNATURE = between(shared, "    -- One flat ledger keyed by sender, event and signature.", "    local function reportEventViolation(");

// The entries a ledger holds, as sorted "sender|event|signature=stamp" lines: the nested reference
// is walked, the flat one decoded from its keys. Equal text means equal entries, whatever the shape.
const DUMP = String.raw`
local function dumpLedger()
    local lines = {}
    for key, value in pairs(routingSignatures) do
        if type(value) == 'table' then
            for name, seen in pairs(value) do
                for signature, stamp in pairs(seen) do
                    lines[#lines + 1] = tostring(key) .. '|' .. name .. '|' .. signature .. '=' .. tostring(stamp)
                end
            end
        else
            local sender, length, rest = key:match('^([^:]+):(%d+):(.*)$')
            length = tonumber(length)
            if not sender or not length then
                lines[#lines + 1] = '?' .. key .. '=' .. tostring(value)
            else
                lines[#lines + 1] = sender .. '|' .. rest:sub(1, length) .. '|' .. rest:sub(length + 1) .. '=' .. tostring(value)
            end
        end
    end
    table.sort(lines)
    return table.concat(lines, '\n')
end
`;

function makeVm(block) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const chunk = `local now = 0
local function originalGetGameTimer() return now end
${block}
${DUMP}
return {
    setNow = function(value) now = value end,
    consume = function(sender, eventName, signature) return consumeRoutingSignature(sender, eventName, signature) end,
    dump = dumpLedger,
}`;
  if (lauxlib.luaL_loadstring(L, to_luastring(chunk)) !== lua.LUA_OK || lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
  lua.lua_setglobal(L, to_luastring("api"));
  function call(name, ...args) {
    lua.lua_getglobal(L, to_luastring("api"));
    lua.lua_getfield(L, -1, to_luastring(name));
    for (const arg of args) {
      if (typeof arg === "number") lua.lua_pushinteger(L, arg);
      else lua.lua_pushstring(L, to_luastring(arg));
    }
    if (lua.lua_pcall(L, args.length, 1, 0) !== lua.LUA_OK) throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
    let result;
    if (lua.lua_isboolean(L, -1)) result = lua.lua_toboolean(L, -1);
    else if (lua.lua_isstring(L, -1)) result = to_jsstring(lua.lua_tostring(L, -1));
    else result = null;
    lua.lua_pop(L, 2);
    return result;
  }
  return {
    setNow: (value) => call("setNow", value),
    consume: (sender, eventName, signature) => call("consume", sender, eventName, signature),
    dump: () => call("dump"),
  };
}

// Deterministic PRNG so a failure reproduces.
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const traceStats = { refused: 0, backwards: 0, cleanups: 0 };
/** Runs one random trace against both blocks; returns the first divergence or null. */
function runTrace(referenceBlock, currentBlock, seed, { backwards }) {
  const reference = makeVm(referenceBlock);
  const current = makeVm(currentBlock);
  const random = prng(seed);
  // Event names that share prefixes, and signatures that contain ':' and look like name tails.
  const events = ["res:action1", "res:action12", "res:action", "esx:a", "esx:a:b"];
  let now = 1000 + Math.floor(random() * 50000);
  let lastCleanup = 0;
  for (let step = 0; step < 2500; step++) {
    const roll = random();
    if (roll < 0.55) now += Math.floor(random() * 40);
    else if (roll < 0.9) now += Math.floor(random() * 900);
    else if (roll < 0.985) now += 9000 + Math.floor(random() * 3000);
    else if (backwards) { now -= Math.floor(random() * 30000); traceStats.backwards++; }
    reference.setNow(now);
    current.setNow(now);
    if (now - lastCleanup > 10000) { lastCleanup = now; traceStats.cleanups++; }
    const sender = 1 + Math.floor(random() * 12);
    const eventName = events[Math.floor(random() * events.length)];
    // A small signature space, so replays (false answers) are frequent.
    const signature = `${Math.floor(now / 997) % 7}:${Math.floor(random() * 12)}`;
    const a = reference.consume(sender, eventName, signature);
    let b;
    try {
      b = current.consume(sender, eventName, signature);
    } catch (error) {
      return `step ${step} (now ${now}, sender ${sender}, ${eventName}, ${signature}): ${error.message}`;
    }
    if (a !== b) return `step ${step}: answer ${a} vs ${b}`;
    if (a === false) traceStats.refused++;
    if (reference.dump() !== current.dump()) return `step ${step}: ledger entries differ`;
  }
  return null;
}

/** Senders, event names and signatures that run into each other once the key loses a delimiter. */
function collisionTrace(block) {
  const reference = makeVm(REFERENCE_CONSUME_ROUTING_SIGNATURE);
  const current = makeVm(block);
  const calls = [
    [7, "ab", "c:1"], [7, "a", "bc:1"], [7, "abc", ":1"], [7, "a", "b"], [7, "a:", "b"],
    [71, "a", "x"], [7, "1:a", "x"], [7, "1", ":ax"], [1, "1a", "x"], [11, "a", "x"],
  ];
  for (const [sender, eventName, signature] of calls) {
    reference.setNow(5000);
    current.setNow(5000);
    const a = reference.consume(sender, eventName, signature);
    const b = current.consume(sender, eventName, signature);
    if (a !== b) return `${sender}/${eventName}/${signature}: ${a} vs ${b}`;
  }
  return reference.dump() === current.dump() ? null : "ledger entries differ";
}

// ---- 1. equivalence -----------------------------------------------------------------------------
{
  for (let seed = 1; seed <= 24; seed++) {
    const divergence = runTrace(REFERENCE_CONSUME_ROUTING_SIGNATURE, CURRENT_CONSUME_ROUTING_SIGNATURE, seed, { backwards: seed % 3 === 0 });
    assert.equal(divergence, null, `consumeRoutingSignature diverges (seed ${seed}): ${divergence}`);
  }
  assert.equal(collisionTrace(CURRENT_CONSUME_ROUTING_SIGNATURE), null, "colliding names and signatures stay apart");
  // The traces must actually exercise replays, cleanups and a timer going backwards.
  assert.ok(traceStats.refused > 150, `traces refused only ${traceStats.refused} replays`);
  assert.ok(traceStats.cleanups > 500, `traces ran only ${traceStats.cleanups} cleanups`);
  assert.ok(traceStats.backwards > 20, `traces went backwards only ${traceStats.backwards} times`);
  const vm = makeVm(CURRENT_CONSUME_ROUTING_SIGNATURE);
  vm.setNow(20000);
  assert.equal(vm.consume(1, "e", "1:1"), true);
  assert.equal(vm.consume(1, "e", "1:1"), false, "a replay inside the window is refused");
  vm.setNow(30001);
  assert.equal(vm.consume(2, "e", "x"), true);
  assert.equal(vm.dump(), "2|e|x=30001", "the 10s cleanup dropped the expired entry");
  assert.equal(vm.consume(1, "e", "1:1"), true, "an expired signature is accepted again");
}

// ---- 2. mutations: a wrong key or cleanup must be caught ----------------------------------------
{
  const key = "local key = sender .. ':' .. #eventName .. ':' .. eventName .. signature";
  const mutations = [
    ["expiry boundary", "if now - stamp > 10000 then routingSignatures[entry] = nil end", "if now - stamp >= 10000 then routingSignatures[entry] = nil end"],
    ["cleanup every call", "            routingSignatureCleanup = now\n", ""],
    ["no length prefix", key, "local key = sender .. ':' .. eventName .. signature"],
    ["sender not delimited", key, "local key = sender .. #eventName .. ':' .. eventName .. signature"],
  ];
  for (const [name, from, to] of mutations) {
    assert.ok(CURRENT_CONSUME_ROUTING_SIGNATURE.includes(from), `mutation anchor missing: ${name}`);
    const mutated = CURRENT_CONSUME_ROUTING_SIGNATURE.replace(from, () => to);
    let caught = collisionTrace(mutated) !== null;
    for (let seed = 1; seed <= 24 && !caught; seed++) {
      if (runTrace(REFERENCE_CONSUME_ROUTING_SIGNATURE, mutated, seed, { backwards: seed % 3 === 0 }) !== null) caught = true;
    }
    assert.ok(caught, `mutation not caught: ${name}`);
  }
}

// ---- 3. it stays a virtualized decision function ------------------------------------------------
assert.match(shared, /\n    local function consumeRoutingSignature\(sender, eventName, signature\)\n/,
  "consumeRoutingSignature stays a plain (virtualized) local function");

console.log("shared hot paths: flat routing-signature ledger equivalent over 24 traces and a collision set, 4 mutations caught");
