#!/usr/bin/env node
// Routing secret for the tokenized-event signature. The substitution seed is published in
// GlobalState, so on its own it proves nothing: this pins that a seed-only forger is dropped once the
// client acknowledged its secret, that the check fails open everywhere else, and that a failed check
// is a drop and never a ban. Real Lua VM, independent re-implementation of the substitution; static
// only, never a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8").replace(/\r\n?/g, "\n");
const sharedLua = read("Wails", "stuff", "shared", "shared.lua");
const clientLua = read("Wails", "stuff", "client", "client.lua");
const serverLua = read("Wails", "stuff", "server", "server.lua");
const ingressJs = read("Wails", "stuff", "server", "ingress.js");

function runLuaVector(source, resultCount) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  source = "LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end " + source;
  const loadStatus = lauxlib.luaL_loadstring(state, to_luastring(source));
  const loadError = loadStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(loadStatus, lua.LUA_OK, `Lua vector must compile: ${loadError}`);
  const runStatus = lua.lua_pcall(state, 0, resultCount, 0);
  const runError = runStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(runStatus, lua.LUA_OK, `Lua vector must run: ${runError}`);
  const results = [];
  for (let offset = resultCount - 1; offset >= 0; offset -= 1) {
    const index = -1 - offset;
    results.push(lua.lua_isnumber(state, index)
      ? lua.lua_tonumber(state, index)
      : to_jsstring(lua.lua_tostring(state, index)));
  }
  lua.lua_close(state);
  return results;
}

function mutate(text, from, to) {
  assert.equal(text.split(from).length - 1, 1, `mutation anchor must occur exactly once: ${from.slice(0, 60)}`);
  return text.replace(from, () => to);
}

const SEED = "ab".repeat(32);
const SECRET = "0123456789abcdef0123456789abcdef";
const SECRET2 = "fedcba9876543210fedcba9876543210";
const SECRET3 = "00000000000000000000000000000001";

// Independent copy of generateSubstitution: the vectors below build and decode real signatures with it.
const substitutionLua = `
  local function maps(seed)
    local alphabet = ''
    for index = 32, 126 do
      local char = string.char(index)
      if char ~= '^' and char ~= ' ' and char ~= string.char(92) then alphabet = alphabet .. char end
    end
    local shuffled, hash = {}, 0
    for index = 1, #alphabet do shuffled[index] = alphabet:sub(index, index) end
    for index = 1, #seed do hash = (hash * 31 + seed:byte(index)) % 2 ^ 32 end
    for index = 1, #shuffled do
      local swapWith = (hash % (#shuffled - index + 1)) + index
      shuffled[index], shuffled[swapWith] = shuffled[swapWith], shuffled[index]
      hash = hash + index
    end
    local forward, inverse = {}, {}
    for index = 1, #alphabet do
      forward[alphabet:sub(index, index)] = shuffled[index]
      inverse[shuffled[index]] = alphabet:sub(index, index)
    end
    return forward, inverse
  end
  local function apply(mapping, value)
    local parts = {}
    for index = 1, #value do
      local char = value:sub(index, index)
      parts[index] = mapping[char] or char
    end
    return table.concat(parts)
  end
`;

// ---- 1. Server branch of shared.lua: enforcement, fail-open, drop-never-ban -------------------------
function serverVector(sharedSource) {
  return runLuaVector(`
  ${substitutionLua}
  local forward = maps('${SEED}')
  local callbacks, now, calls = {}, 1000, 0
  local violations, drops, asks = {}, {}, 0
  local answer = false
  GlobalState = {}
  source = 0
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetNetworkTime() return now end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return { name = eventName, key = #callbacks[eventName] }
  end
  function RegisterNetEvent() return true end
  RegisterServerEvent = RegisterNetEvent
  function RemoveEventHandler(handle)
    if type(handle) == 'table' and callbacks[handle.name] then callbacks[handle.name][handle.key] = nil end
  end
  exports = { Wails = {} }
  function exports.Wails:ReportInstalledEventViolation(_, violation) violations[#violations + 1] = violation return true end
  function exports.Wails:ReportInstalledDrop(kind, _, detail) drops[#drops + 1] = kind .. '|' .. detail return true end
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:RoutingSecretFor(sender)
    asks = asks + 1
    if type(answer) == 'function' then return answer(sender) end
    return answer
  end
  ${sharedSource}
  GlobalState.wailsEventSubstitutionSeed = '${SEED}'
  RegisterNetEvent('inventory:take', function() calls = calls + 1 end)
  local tokenName
  for name in pairs(callbacks) do
    if name ~= 'inventory:take' and name ~= 'inventory:temporary' then tokenName = name end
  end
  source = 44
  local sequence = 1000
  local function send(secret, reuse)
    if not reuse then sequence = sequence + 1 end
    local plain = string.format('%d:%d', now, sequence)
    if secret then plain = plain .. ':' .. secret end
    local signature = apply(forward, plain)
    calls = 0
    for _, callback in pairs(callbacks[tokenName] or {}) do callback(signature, 7) end
    return calls, signature
  end

  -- (a) Wails does not enforce for this sender: judged exactly as before, secret or not.
  local a1 = send(nil)
  local a2 = send('zz')
  -- (b) Enforcement on (cache expired). A seed-only forger has no secret.
  now = now + 6000
  answer = '${SECRET}'
  local b1 = send(nil)
  local b2 = send('${SECRET}')
  local b3 = send('${SECRET2}')
  local b4 = send('')
  -- (c) The secret rotated (reconnect, restart): a mismatch is re-asked once the entry is a second old.
  now = now + 1500
  answer = '${SECRET2}'
  local c1 = send('${SECRET2}')
  --     ...but not inside the same second: the cached value is believed.
  answer = '${SECRET3}'
  local c2 = send('${SECRET3}')
  -- (d) Wails errors or answers junk: fail open, nothing enforced.
  now = now + 6000
  answer = function() error('boom') end
  local d1 = send(nil)
  now = now + 6000
  answer = 12345
  local d2 = send(nil)
  -- (e) Enforcing again: the single-use ledger still applies to a correct signature.
  now = now + 6000
  answer = '${SECRET}'
  local e1, signature = send('${SECRET}')
  local e2 = send('${SECRET}', true)
  local drop = drops[1] or 'none'
  return a1, a2, b1, b2, b3, b4, c1, c2, d1, d2, e1, e2, #violations, violations[#violations] or 'none', #drops, drop
`, 16);
}

const serverBaseline = serverVector(sharedLua);
assert.deepEqual(serverBaseline, [
  1, 1,              // (a) not enforced: delivered with and without a secret
  0, 1, 0, 0,        // (b) enforced: missing, right, wrong, empty
  1, 0,              // (c) rotation re-asked after a second, believed inside it
  1, 1,              // (d) error / junk answer: fail open
  1, 0,              // (e) correct signature once, replay not at all
  1, "signature_replayed", // the only violation is the replay: a failed secret check never reports one
  1, "routing-secret|secret missing", // one throttled drop line, no ban path
], "the routing secret is enforced only while Wails enforces, and a failure drops without a violation");
console.log("Routing secret, server branch (real Lua VM): PASS (seed-only forger dropped, fail-open on every other path, no violation raised)");

// ---- 2. Client branch of shared.lua: the signature carries the secret --------------------------------
function clientVector(sharedSource) {
  return runLuaVector(`
  ${substitutionLua}
  local _, inverse = maps('${SEED}')
  GlobalState = { wailsEventSubstitutionSeed = '${SEED}' }
  local now, asks, answer, handlers = 5000, 0, nil, {}
  local sent = {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return now end
  function GetNetworkTime() return now end
  function AddEventHandler(eventName, callback)
    handlers[eventName] = handlers[eventName] or {}
    handlers[eventName][#handlers[eventName] + 1] = callback
    return { name = eventName, key = 1 }
  end
  function RegisterNetEvent() return true end
  function TriggerEvent() return true end
  function TriggerServerEvent(eventName, signature) sent[#sent + 1] = signature end
  function TriggerLatentServerEvent() end
  exports = { Wails = {} }
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:GetRoutingSecret()
    asks = asks + 1
    if type(answer) == 'function' then return answer() end
    return answer
  end
  ${sharedSource}
  local function signatureAfter(offsetMs)
    now = now + offsetMs
    sent = {}
    TriggerServerEvent('hardcap:playerActivated')
    return apply(inverse, sent[1] or '')
  end
  local function parts(decoded)
    local stamp, sequence, secret = decoded:match('^(%d+):(%d+):?(.*)$')
    return stamp ~= nil and (secret == '' and 'two' or secret) or decoded
  end
  -- Wails has no secret yet (old Wails, or nothing received): the classic two-part signature.
  local r1 = parts(signatureAfter(0))
  -- Junk answers are never used.
  answer = 'SHORT'
  local r2 = parts(signatureAfter(1100))
  answer = string.rep('A', 32)
  local r3 = parts(signatureAfter(1100))
  -- An erroring export is retried at most once a second.
  answer = function() error('boom') end
  local before = asks
  local r4 = parts(signatureAfter(1100))
  local r5 = parts(signatureAfter(10))
  local askedWhileThrottled = asks - before
  -- A real secret is used and then cached: later non-answers do not drop it.
  answer = '${SECRET}'
  local r6 = parts(signatureAfter(1100))
  answer = nil
  local r7 = parts(signatureAfter(1100))
  -- Wails stops: the cache is dropped, and the next ask is made fresh.
  for _, callback in pairs(handlers['onClientResourceStop'] or {}) do callback('Wails') end
  local r8 = parts(signatureAfter(1100))
  return r1, r2, r3, r4, r5, askedWhileThrottled, r6, r7, r8
`, 9);
}

const clientBaseline = clientVector(sharedLua);
assert.deepEqual(clientBaseline, [
  "two", "two", "two", "two", "two", 1, SECRET, SECRET, "two",
], "the client appends the secret only when Wails hands out a valid one, caches it and drops it with Wails");
console.log("Routing secret, client signature (real Lua VM): PASS (valid secret appended, junk and errors ignored, retry throttled, cache dropped with Wails)");

// ---- 3. server.lua: issue, acknowledge, enforce ----------------------------------------------------------
const serverStart = serverLua.indexOf("WailsSessionSecurityPrivate.routingSecrets = {}");
const serverEnd = serverLua.indexOf("--- Creates the per-player watchdog state", serverStart);
assert.ok(serverStart > 0 && serverEnd > serverStart, "routing secret block not found in server.lua");
const serverBlock = serverLua.slice(serverStart, serverEnd);
const hex = (n) => n.toString(16).padStart(32, "0");

function issuerVector(blockSource) {
  return runLuaVector(`
  local now = 1000
  function GetGameTimer() return now end
  WailsSessionSecurityPrivate = {
    connectionEpochs = {},
    ensureConnectionEpoch = function() return nil end,
    timerElapsed = function(later, earlier) return later - earlier end,
  }
  local ingressMode, counter, present = 'ok', 0, { [5] = true }
  function ingress()
    return {
      wailsRoutingSecret = function()
        if ingressMode == 'error' then error('ingress down') end
        if ingressMode == 'short' then return 'abc' end
        counter = counter + 1
        return string.format('%032x', counter)
      end,
    }
  end
  function GetPlayerName(target) return present[target] and 'p' or nil end
  ${blockSource}
  local P = WailsSessionSecurityPrivate
  local function env(target)
    local envelope = P.routingEnvelope(target)
    if envelope == nil then return 'nil' end
    return envelope.secret .. (envelope.seed and ('+' .. envelope.seed) or '')
  end
  local function enforced(target) return tostring(P.enforcedRoutingSecret(target or 5)) end
  local function sec(n) return string.format('%032x', n) end
  local r = {}
  r[#r + 1] = env(5)                                                 -- 1 no epoch yet
  P.connectionEpochs[5] = 1
  r[#r + 1] = env(5)                                                 -- 2 issued with the init
  r[#r + 1] = env(5)                                                 -- 3 a repeated init carries the same value
  r[#r + 1] = enforced()                                             -- 4 not enforced before the ack
  r[#r + 1] = tostring(P.confirmRoutingSecret(5, { secret = sec(99) })) -- 5 wrong secret
  r[#r + 1] = tostring(P.confirmRoutingSecret(5, 'x'))               -- 6 not a table
  r[#r + 1] = tostring(P.confirmRoutingSecret(6, { secret = sec(1) })) -- 7 no record
  r[#r + 1] = enforced()                                             -- 8 still off
  r[#r + 1] = tostring(P.confirmRoutingSecret(5, { secret = sec(1) })) -- 9 right secret
  r[#r + 1] = enforced()                                             -- 10 on
  present[5] = nil
  r[#r + 1] = enforced()                                             -- 11 player gone
  present[5] = true
  r[#r + 1] = env(5)                                                 -- 12 another init: same value ...
  r[#r + 1] = enforced()                                             -- 13 ... and still enforced
  P.connectionEpochs[5] = 2                                          -- reconnect: new connection epoch
  r[#r + 1] = enforced()                                             -- 14 stale record never enforces
  r[#r + 1] = env(5)                                                 -- 15 a new secret for the new epoch
  ingressMode = 'error'
  P.connectionEpochs[5] = 3
  r[#r + 1] = env(5)                                                 -- 16 CSPRNG unavailable: no field
  r[#r + 1] = enforced()                                             -- 17 and nothing is enforced
  ingressMode = 'short'
  r[#r + 1] = env(5)                                                 -- 18 malformed value refused
  ingressMode = 'ok'
  r[#r + 1] = env(5)                                                 -- 19 issued again
  r[#r + 1] = enforced()                                             -- 20 unconfirmed
  -- The acknowledgement is client-controlled, so it cannot be waited for forever.
  present[7], P.connectionEpochs[7] = true, 1
  local function plain() return P.plaintextRouteState(7) end
  r[#r + 1] = plain()                                                -- 21 no record: allow
  env(7)
  local secret7 = P.routingSecrets[7].secret
  r[#r + 1] = tostring(P.enforcedRoutingSecret(7))                   -- 22 not yet
  now = now + 29999
  r[#r + 1] = tostring(P.enforcedRoutingSecret(7)) .. '/' .. plain() -- 23 one ms before the deadline
  now = now + 1
  r[#r + 1] = (P.enforcedRoutingSecret(7) == secret7 and 'enforced' or 'off') .. '/' .. plain() -- 24 deadline: enforced, plaintext dropped
  P.confirmRoutingSecret(7, { secret = secret7 })
  r[#r + 1] = plain()                                                -- 25 acknowledged: still allowed inside the grace
  now = now + 9999
  r[#r + 1] = plain()                                                -- 26 one ms before the grace ends
  now = now + 1
  r[#r + 1] = plain()                                                -- 27 honeypot armed
  env(7)
  r[#r + 1] = plain()                                                -- 28 another init does not disarm it
  present[8], P.connectionEpochs[8] = true, 1
  P.routingSeeds = { real = string.rep('a', 64), decoy = string.rep('b', 64) }
  r[#r + 1] = env(8)                                                 -- 29 private routing: the real seed rides the field
  return table.concat(r, '|')
`, 1)[0];
}

const issuerBaseline = issuerVector(serverBlock);
assert.equal(issuerBaseline, [
  "nil", hex(1), hex(1), "false", "false", "false", "false", "false", "true", hex(1),
  "false", hex(1), hex(1), "false", hex(2),
  "nil", "false", "nil", hex(3), "false",
  "allow", "false", "false/allow", "enforced/drop", "allow", "allow", "ban", "ban",
  `${hex(5)}+${"a".repeat(64)}`,
].join("|"), "issue, acknowledge, deadline and plaintext state follow the documented rules");
console.log("Routing secret, server.lua issue/ack/enforce (real Lua VM): PASS (issued with the init, unarmed until acknowledged or overdue, never for a stale epoch)");

// ---- 4. client.lua: validate, store, acknowledge, hand out only to integrated resources --------------------
const SEED64 = "5e".repeat(32);
const clientStart = clientLua.indexOf("-- Routing secret (server.lua routingEnvelope");
const clientEnd = clientLua.indexOf("-- Ban hologram: purely cosmetic", clientStart);
assert.ok(clientStart > 0 && clientEnd > clientStart, "routing secret block not found in client.lua");
const clientBlock = clientLua.slice(clientStart, clientEnd);

function holderVector(blockSource) {
  return runLuaVector(`
  local invoker, acks, registered = nil, {}, {}
  local Trusted = {
    type = type, string = string,
    registerInstalledActionExport = function(name, fn) registered[name] = fn return true end,
    managedObservationResource = function() return invoker end,
  }
  local function secureSend(kind, body, priority) acks[#acks + 1] = kind .. ':' .. tostring(body.secret) .. ':' .. priority return true end
  ${blockSource}
  local secretFn, seedFn = registered.GetRoutingSecret, registered.GetRoutingSeed
  local valid, store, ack = Trusted.validRoutingEnvelope, Trusted.storeRoutingEnvelope, Trusted.sendRoutingAck
  local r = {}
  r[#r + 1] = tostring(valid(nil))                                   -- 1 no field is valid
  local bad = {
    'x', {}, { secret = 5 }, { secret = 'abc' }, { secret = string.rep('A', 32) },
    { secret = string.rep('a', 33) }, { secret = string.rep('g', 32) },
    { secret = '${SECRET}', seed = 'abc' }, { secret = '${SECRET}', seed = string.rep('A', 64) },
    { secret = '${SECRET}', seed = 5 }, { secret = '${SECRET}', seed = string.rep('a', 63) },
  }
  local refused = 0
  for _, envelope in ipairs(bad) do if not valid(envelope) then refused = refused + 1 end end
  r[#r + 1] = refused                                                -- 2 all eleven refused
  r[#r + 1] = tostring(valid({ secret = '${SECRET}' })) .. '/' .. tostring(valid({ secret = '${SECRET}', seed = '${SEED64}' })) -- 3
  invoker = 'esx_core'
  r[#r + 1] = tostring(secretFn()) .. '/' .. tostring(seedFn())     -- 4 nothing held yet
  ack()
  r[#r + 1] = #acks                                                  -- 5 nothing to acknowledge
  store(nil)
  r[#r + 1] = tostring(secretFn())                                   -- 6 nil stores nothing
  store({ secret = '${SECRET}' })
  r[#r + 1] = tostring(secretFn()) .. '/' .. tostring(seedFn())     -- 7 public routing: a secret, no seed
  ack()
  r[#r + 1] = acks[1]                                                -- 8 acknowledged on the encrypted channel
  store({ secret = '${SECRET2}', seed = '${SEED64}' })
  r[#r + 1] = tostring(secretFn()) .. '/' .. tostring(seedFn())     -- 9 private routing: both
  store(nil)
  r[#r + 1] = tostring(secretFn())                                   -- 10 an init without the field keeps them
  invoker = nil
  r[#r + 1] = tostring(secretFn()) .. '/' .. tostring(seedFn())     -- 11 monitor / unintegrated: nothing
  return table.concat(r, '|')
`, 1)[0];
}

const holderBaseline = holderVector(clientBlock);
assert.equal(holderBaseline, [
  "true", 11, "true/true", "nil/nil", 0, "nil", `${SECRET}/nil`, `routing_secret_ack:${SECRET}:critical`,
  `${SECRET2}/${SEED64}`, SECRET2, "nil/nil",
].join("|"), "the client validates the init field, keeps it, acknowledges it and hands it only to an integrated resource");
console.log("Routing secret, client.lua holder (real Lua VM): PASS (malformed field refused, an init without it keeps the old one, nil for monitor and unintegrated callers)");

// ---- 4c. server.lua: decoy in GlobalState, real seed only through the integrated-only export ------------
const seedStart = serverLua.indexOf("do\n    -- Private routing (opt-in, convar `wails_decoy_seed 1`");
const seedEnd = serverLua.indexOf("if not internalCapabilityOk", seedStart);
assert.ok(seedStart > 0 && seedEnd > seedStart, "seed block not found in server.lua");
const seedBlock = serverLua.slice(seedStart, seedEnd);

function seedBlockVector(blockSource, { convar, randomFails = false, constant = false }) {
  return runLuaVector(`
  local order, written, printed, exportsTable, calls, invoker = {}, {}, {}, {}, 0, 'esx_core'
  GlobalState = setmetatable({}, { __newindex = function(t, key, value)
    order[#order + 1] = key .. '=' .. tostring(value)
    written[#written + 1] = tostring(value)
    rawset(t, key, value)
  end })
  local trustedPcall = pcall
  local trustedGetInvokingResource = function() return invoker end
  WailsSessionSecurityPrivate = { isInstalledIntegrationResource = function(resource) return resource == 'esx_core' end }
  function GetConvarInt(name, default) assert(name == 'wails_decoy_seed') return ${convar} end
  function exports(name, fn) exportsTable[name] = fn end
  function print(...) printed[#printed + 1] = table.concat({ ... }, ' ') end
  function ingress()
    return {
      wailsRoutingSecret = function()
        calls = calls + 1
        if ${randomFails} then error('no entropy') end
        return string.format('%032x', ${constant} and 7 or calls)
      end,
      wailsResourceBootId = function() return string.rep('c', 64) end,
    }
  end
  ${blockSource}
  local P = WailsSessionSecurityPrivate
  local seeds = P.routingSeeds
  local viaExport = exportsTable.RoutingSeeds()
  invoker = 'monitor'
  local viaMonitor = exportsTable.RoutingSeeds()
  local realLeaked = 'n/a'
  if seeds then
    realLeaked = 'no'
    for _, value in ipairs(written) do if value == seeds.real then realLeaked = 'yes' end end
  end
  return table.concat(order, ','), 's' .. tostring(seeds and seeds.real), 's' .. tostring(seeds and seeds.decoy),
    tostring(type(viaExport) == 'table' and (viaExport.real .. '/' .. viaExport.decoy) or viaExport),
    tostring(viaMonitor), realLeaked, #printed
`, 7);
}
const bootId = "c".repeat(64);
const seedPublic = seedBlockVector(seedBlock, { convar: 0 });
assert.deepEqual(seedPublic, [
  `wailsEventRoutingMode=nil,wailsEventSubstitutionSeed=${bootId}`, "snil", "snil", "false", "false", "n/a", 0,
], "with the convar off the seed is the boot id and the mode flag is cleared, exactly as before");
const seedPrivate = seedBlockVector(seedBlock, { convar: 1 });
const realSeedExpected = hex(1) + hex(2);
const decoySeedExpected = hex(3) + hex(4);
assert.deepEqual(seedPrivate, [
  `wailsEventRoutingMode=private,wailsEventSubstitutionSeed=${decoySeedExpected}`,
  `s${realSeedExpected}`, `s${decoySeedExpected}`, `${realSeedExpected}/${decoySeedExpected}`, "false", "no", 0,
], "private routing: mode flag first, the decoy under the well-known key, the real seed never written to GlobalState");
const seedNoEntropy = seedBlockVector(seedBlock, { convar: 1, randomFails: true });
assert.deepEqual(seedNoEntropy, [
  `wailsEventRoutingMode=nil,wailsEventSubstitutionSeed=${bootId}`, "snil", "snil", "false", "false", "n/a", 1,
], "no randomness means public routing, loudly, never a half-private state");
const seedSame = seedBlockVector(seedBlock, { convar: 1, constant: true });
assert.equal(seedSame[1], "snil", "a real seed equal to the decoy is refused");
console.log("Private routing, server.lua seed block (real Lua VM): PASS (off by default, decoy under the key, real seed only via the integrated export, fail back to public)");

// ---- 4d. shared.lua server VM: routes, decoy handlers, plaintext states, reseed, retry, Wails stop ----------
const REAL = "1a".repeat(32);
const DECOY = "2b".repeat(32);
const REAL2 = "3c".repeat(32);
const DECOY2 = "4d".repeat(32);
const REAL3 = "5e".repeat(32);
const DECOY3 = "6f".repeat(32);
function privateServerVector(sharedSource) {
  return runLuaVector(`
  ${substitutionLua}
  local REAL, DECOY, REAL2, DECOY2, REAL3, DECOY3 = '${REAL}', '${DECOY}', '${REAL2}', '${DECOY2}', '${REAL3}', '${DECOY3}'
  local realF, decoyF = maps(REAL), maps(DECOY)
  local real2F, decoy2F = maps(REAL2), maps(DECOY2)
  local real3F, decoy3F = maps(REAL3), maps(DECOY3)
  local callbacks, handlers, threads = {}, {}, {}
  local now, calls = 1000, 0
  local violations, drops = {}, {}
  local seedsAnswer, stateAnswer = false, 'allow'
  GlobalState = {}
  source = 0
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetNetworkTime() return now end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return { name = eventName, key = #callbacks[eventName] }
  end
  function RegisterNetEvent() return true end
  RegisterServerEvent = RegisterNetEvent
  function RemoveEventHandler(handle)
    if type(handle) == 'table' and callbacks[handle.name] then callbacks[handle.name][handle.key] = nil end
  end
  function AddStateBagChangeHandler(key, bag, handler)
    assert(key == 'wailsEventSubstitutionSeed' and bag == 'global')
    handlers[#handlers + 1] = handler
    return #handlers
  end
  function CreateThread(fn) threads[#threads + 1] = coroutine.create(fn) end
  function Wait() coroutine.yield() end
  local function pump(times)
    for _ = 1, times do
      for _, thread in ipairs(threads) do
        if coroutine.status(thread) == 'suspended' then coroutine.resume(thread) end
      end
    end
  end
  exports = { Wails = {} }
  function exports.Wails:ReportInstalledEventViolation(_, violation, eventName)
    violations[#violations + 1] = violation .. '@' .. eventName
    return true
  end
  function exports.Wails:ReportInstalledDrop(kind, _, detail) drops[#drops + 1] = kind .. '|' .. detail return true end
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:RoutingSecretFor() return false end
  function exports.Wails:RoutingSeeds()
    if type(seedsAnswer) == 'function' then return seedsAnswer() end
    return seedsAnswer
  end
  function exports.Wails:PlaintextRouteState()
    if type(stateAnswer) == 'function' then return stateAnswer() end
    return stateAnswer
  end
  ${sharedSource}
  local function token(forward, name) return apply(forward, '_WS:' .. name) end
  local function live(name)
    local count = 0
    for _ in pairs(callbacks[name] or {}) do count = count + 1 end
    return count
  end
  local function fire(name, ...)
    calls = 0
    for _, callback in pairs(callbacks[name] or {}) do callback(...) end
    return calls
  end
  local function sign(forward, sequence) return apply(forward, string.format('%d:%d', now, sequence)) end
  local function publish(decoy)
    GlobalState.wailsEventSubstitutionSeed = decoy
    for _, handler in ipairs(handlers) do handler('global', 'wailsEventSubstitutionSeed', decoy, 0, false) end
  end
  local r = {}
  -- A resource that registered before Wails existed has no routes yet.
  RegisterNetEvent('inventory:take', function() calls = calls + 1 end)
  source = 44
  r[#r + 1] = live(token(realF, 'inventory:take')) + live(token(decoyF, 'inventory:take'))            -- 1
  -- Wails boots in private routing: the key holds the decoy, Wails holds the real seed.
  GlobalState.wailsEventRoutingMode = 'private'
  seedsAnswer = { real = REAL, decoy = DECOY }
  publish(DECOY)
  r[#r + 1] = live(token(realF, 'inventory:take'))                                                  -- 2 real route
  r[#r + 1] = live(token(decoyF, 'inventory:take'))                                                 -- 3 decoy handler
  r[#r + 1] = fire(token(realF, 'inventory:take'), sign(realF, 1), 7)                               -- 4 delivered
  r[#r + 1] = fire(token(decoyF, 'inventory:take'), sign(decoyF, 2), 7)                             -- 5 never delivered
  r[#r + 1] = violations[#violations] or 'none'                                                     -- 6
  -- Plaintext arrivals: only Wails' 'ban' reaches the honeypot.
  now = now + 1100 stateAnswer = 'allow'
  r[#r + 1] = fire('inventory:take', 7)                                                             -- 7 delivered
  now = now + 1100 stateAnswer = 'ban'
  r[#r + 1] = fire('inventory:take', 7)                                                             -- 8 refused
  r[#r + 1] = violations[#violations] or 'none'                                                     -- 9
  local violationsAfterBan = #violations
  now = now + 1100 stateAnswer = 'drop'
  r[#r + 1] = fire('inventory:take', 7)                                                             -- 10 refused
  r[#r + 1] = drops[#drops] or 'none'                                                               -- 11
  r[#r + 1] = #violations - violationsAfterBan                                                      -- 12 a drop reports nothing
  now = now + 1100 stateAnswer = function() error('boom') end
  r[#r + 1] = fire('inventory:take', 7)                                                             -- 13 error: allow
  now = now + 1100 stateAnswer = 'weird'
  r[#r + 1] = fire('inventory:take', 7)                                                             -- 14 junk: allow
  -- restart Wails: both seeds change, every old route goes, the new ones appear.
  seedsAnswer = { real = REAL2, decoy = DECOY2 }
  publish(DECOY2)
  r[#r + 1] = live(token(realF, 'inventory:take')) + live(token(decoyF, 'inventory:take'))          -- 15
  r[#r + 1] = live(token(real2F, 'inventory:take')) + live(token(decoy2F, 'inventory:take'))        -- 16
  -- Wails does not answer when the key changes: nothing is derived from the decoy meanwhile, and the
  -- retry registers the routes as soon as it does.
  seedsAnswer = false
  publish(DECOY3)
  r[#r + 1] = live(token(real3F, 'inventory:take')) + live(token(decoy3F, 'inventory:take'))        -- 17
  local asks = 0
  seedsAnswer = function()
    asks = asks + 1
    if asks < 3 then return false end
    return { real = REAL3, decoy = DECOY3 }
  end
  pump(8)
  r[#r + 1] = live(token(real3F, 'inventory:take'))                                                 -- 18
  r[#r + 1] = asks                                                                                  -- 19
  -- A resource that starts after Wails gets both routes from its first registration.
  RegisterNetEvent('garage:open', function() calls = calls + 1 end)
  r[#r + 1] = live(token(real3F, 'garage:open')) + live(token(decoy3F, 'garage:open'))              -- 20
  -- Wails stops: the routes are dead, plaintext is not a honeypot while nothing is tokenized.
  seedsAnswer = false
  stateAnswer = 'ban'
  now = now + 1100
  for _, callback in pairs(callbacks['onServerResourceStop'] or {}) do callback('Wails') end
  r[#r + 1] = fire(token(real3F, 'inventory:take'), sign(real3F, 9), 7)                             -- 21
  r[#r + 1] = fire('inventory:take', 7)                                                             -- 22
  return table.concat(r, '|')
`, 1)[0];
}
const privateServerBaseline = privateServerVector(sharedLua);
assert.equal(privateServerBaseline, [
  0, 1, 1, 1, 0, "decoy_route@inventory:take",
  1, 0, "plaintext_route@inventory:take", 0, "routing-plaintext|seed never acknowledged", 0, 1, 1,
  0, 2, 0, 1, 3, 2, 0, 1,
].join("|"), "private routing on the server VM follows the documented rules");
console.log("Private routing, shared.lua server VM (real Lua VM): PASS (real route works, decoy route reports and delivers nothing, plaintext allow/ban/drop, reseed, retry, Wails stop)");

// ---- 4e. shared.lua client VM: never derives from GlobalState once the mode is private -----------------------
function privateClientVector(sharedSource) {
  return runLuaVector(`
  ${substitutionLua}
  local REAL, DECOY = '${SEED64}', '${DECOY}'
  local realF, decoyF = maps(REAL), maps(DECOY)
  local _, realInverse = maps(REAL)
  GlobalState = { wailsEventRoutingMode = 'private', wailsEventSubstitutionSeed = DECOY }
  local now, answer, asks, handlers, sent = 5000, nil, 0, {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return now end
  function GetNetworkTime() return now end
  function AddEventHandler(eventName, callback)
    handlers[eventName] = handlers[eventName] or {}
    handlers[eventName][#handlers[eventName] + 1] = callback
    return { name = eventName, key = 1 }
  end
  function RegisterNetEvent() return true end
  function TriggerEvent() return true end
  function TriggerServerEvent(eventName, ...) sent[#sent + 1] = { name = eventName, count = select('#', ...), sig = (...) } end
  function TriggerLatentServerEvent() end
  exports = { Wails = {} }
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:GetRoutingSecret() return nil end
  function exports.Wails:GetRoutingSeed() asks = asks + 1 return answer end
  ${sharedSource}
  local function send()
    sent = {}
    TriggerServerEvent('hardcap:playerActivated')
    return sent[1]
  end
  local plainName = 'hardcap:playerActivated'
  local r = {}
  local first = send()
  r[#r + 1] = (first.name == plainName and 'plain' or 'tokenized') .. '/' .. first.count   -- 1 no seed yet
  local before = asks
  send()
  r[#r + 1] = asks - before                                                                  -- 2 throttled
  answer = 'SHORT'
  now = now + 600
  r[#r + 1] = send().name == plainName and 'plain' or 'tokenized'                            -- 3 junk refused
  answer = '${SEED64.toUpperCase()}'
  now = now + 600
  r[#r + 1] = send().name == plainName and 'plain' or 'tokenized'                            -- 4 uppercase refused
  answer = REAL
  now = now + 600
  local third = send()
  r[#r + 1] = third.name == apply(realF, '_WS:' .. plainName) and 'real' or (third.name == apply(decoyF, '_WS:' .. plainName) and 'DECOY' or 'other') -- 5
  r[#r + 1] = apply(realInverse, third.sig):match('^%d+:%d+$') and 'signed' or 'unsigned'    -- 6
  for _, callback in pairs(handlers['onClientResourceStop'] or {}) do callback('Wails') end
  answer = nil
  now = now + 600
  r[#r + 1] = send().name == plainName and 'plain' or 'tokenized'                            -- 7 Wails stopped
  return table.concat(r, '|')
`, 1)[0];
}
const privateClientBaseline = privateClientVector(sharedLua);
assert.equal(privateClientBaseline, [
  "plain/0", 0, "plain", "plain", "real", "signed", "plain",
].join("|"), "a private-routing client uses only the seed Wails hands it, never the decoy in GlobalState");
console.log("Private routing, shared.lua client VM (real Lua VM): PASS (plaintext until the seed arrives, junk refused, never the decoy, back to plaintext when Wails stops)");

// ---- 5. Mutations: each weakened variant must change a result -------------------------------------------
const mutations = [
  ["shared server: a mismatch no longer drops",
    () => serverVector(mutate(sharedLua,
      "presentedSecret == '' and 'secret missing' or 'secret mismatch', sender)\n                return nil",
      "presentedSecret == '' and 'secret missing' or 'secret mismatch', sender)")), serverBaseline],
  ["shared client: the secret is not appended",
    () => clientVector(mutate(sharedLua,
      "if secret ~= nil then plain = plain .. ':' .. secret end", "")), clientBaseline],
  ["shared client: junk answers are accepted",
    () => clientVector(mutate(sharedLua,
      "if originalType(secret) == 'string' and #secret == 32 and originalStringFind(secret, '^[0-9a-f]+$') ~= nil then\n        routingSecretState.value = secret",
      "if originalType(secret) == 'string' then\n        routingSecretState.value = secret")), clientBaseline],
  ["server.lua: an acknowledgement need not match the secret",
    () => issuerVector(mutate(serverBlock, "or body.secret ~= record.secret", "")), issuerBaseline],
  ["server.lua: a stale connection epoch still enforces",
    () => issuerVector(mutate(serverBlock,
      "or record.epoch ~= WailsSessionSecurityPrivate.connectionEpochs[target]\n        or GetPlayerName(target) == nil",
      "or GetPlayerName(target) == nil")), issuerBaseline],
  ["server.lua: a repeated init issues a new secret",
    () => issuerVector(mutate(serverBlock, "if record == nil or record.epoch ~= epoch then", "if true then")), issuerBaseline],
  ["client.lua: any caller gets the secret",
    () => holderVector(mutate(clientBlock,
      "if R.secret == nil or Trusted.managedObservationResource(false) == nil then return nil end",
      "if R.secret == nil then return nil end")), holderBaseline],
  ["client.lua: no acknowledgement",
    () => holderVector(mutate(clientBlock, "secureSend('routing_secret_ack', { secret = R.secret }, 'critical')", "")), holderBaseline],
  ["client.lua: a repeated init without the field erases the secret",
    () => holderVector(mutate(clientBlock,
      "if Trusted.type(envelope) == 'table' then\n            R.secret, R.seed = envelope.secret, envelope.seed\n        end",
      "R.secret, R.seed = envelope and envelope.secret, envelope and envelope.seed")), holderBaseline],
  ["server.lua: the acknowledgement deadline is gone",
    () => issuerVector(mutate(serverBlock,
      "    if record.pushedAt ~= nil and WailsSessionSecurityPrivate.timerElapsed(\n        GetGameTimer(), record.pushedAt\n    ) >= WailsSessionSecurityPrivate.ROUTING_ACK_DEADLINE_MS then\n        return record.secret\n    end\n",
      "")), issuerBaseline],
  ["server.lua: plaintext is banned without the grace",
    () => issuerVector(mutate(serverBlock,
      ") >= WailsSessionSecurityPrivate.ROUTING_PLAINTEXT_GRACE_MS then\n            return 'ban'", ") >= 0 then\n            return 'ban'")), issuerBaseline],
  ["server.lua: the init field carries no real seed",
    () => issuerVector(mutate(serverBlock, "if seeds ~= nil then envelope.seed = seeds.real end", "")), issuerBaseline],
  ["client.lua: a malformed seed is accepted",
    () => holderVector(mutate(clientBlock, "if seed ~= nil and (Trusted.type(seed) ~= 'string'", "if false and (Trusted.type(seed) ~= 'string'")), holderBaseline],
  ["client.lua: any caller gets the seed",
    () => holderVector(mutate(clientBlock,
      "if R.seed == nil or Trusted.managedObservationResource(false) == nil then return nil end",
      "if R.seed == nil then return nil end")), holderBaseline],
  ["server.lua: the real seed is published instead of the decoy",
    () => seedBlockVector(mutate(seedBlock, "GlobalState.wailsEventSubstitutionSeed = decoySeed", "GlobalState.wailsEventSubstitutionSeed = realSeed"), { convar: 1 }), seedPrivate],
  ["server.lua: anyone may ask for the seeds",
    () => seedBlockVector(mutate(seedBlock,
      "if seeds == nil or not WailsSessionSecurityPrivate.isInstalledIntegrationResource(invokingResource) then",
      "if seeds == nil then"), { convar: 1 }), seedPrivate],
  ["shared server: a trigger on a decoy route reports nothing",
    () => privateServerVector(mutate(sharedLua,
      "if sender and sender > 0 then reportEventViolation(sender, 'decoy_route', eventName) end", "")), privateServerBaseline],
  ["shared server: an allowed plaintext arrival is judged anyway",
    () => privateServerVector(mutate(sharedLua, "            if state == 'allow' then return false end\n", "")), privateServerBaseline],
  ["shared server: a dropped plaintext arrival is banned",
    () => privateServerVector(mutate(sharedLua,
      "            if state == 'drop' then\n                dropDiagnostics.report('routing-plaintext', eventName, 'seed never acknowledged', sender)\n                return true\n            end\n",
      "")), privateServerBaseline],
  ["shared server: the seed key is believed in private mode",
    () => privateServerVector(mutate(sharedLua,
      "        if privateRouting.mode() then\n            -- The key now holds the decoy; never derive from it.", "        if false then\n            -- The key now holds the decoy; never derive from it.")), privateServerBaseline],
  ["shared server: no retry when Wails does not answer",
    () => privateServerVector(mutate(sharedLua, "                privateRouting.retry()\n", "")), privateServerBaseline],
  ["shared server: old decoy handlers survive a reseed",
    () => privateServerVector(mutate(sharedLua,
      "            privateRouting.decoyDispatchers[eventName] = nil\n        end\n        if not eventTokenizationReady() then return end",
      "        end\n        if not eventTokenizationReady() then return end")), privateServerBaseline],
  ["shared client: the decoy in GlobalState is believed",
    () => privateClientVector(mutate(mutate(sharedLua,
      "    if eventTokenizationReady() then return true end\n    if privateRouting.mode() then return privateRouting.acquire() end\n    local seed = nil",
      "    if eventTokenizationReady() then return true end\n    local seed = nil"),
      "    if privateRouting.mode() then return privateRouting.acquire() end\n    eventSubstitution, eventInverseSubstitution = generateSubstitution(seed)\n    return true",
      "    eventSubstitution, eventInverseSubstitution = generateSubstitution(seed)\n    return true")), privateClientBaseline],
  ["shared client: a junk seed from Wails is accepted",
    () => privateClientVector(mutate(sharedLua,
      "if not privateRouting.valid(seed, 64) or originalStringFind(seed, '^[0-9a-f]+$') == nil then return false end",
      "if not privateRouting.valid(seed) then return false end")), privateClientBaseline],
];
for (const [label, run, baseline] of mutations) {
  assert.notDeepEqual(run(), baseline, `mutation not caught: ${label}`);
}
console.log(`Routing secret mutations: ${mutations.length} weakened variants all caught`);

// ---- 6. Wiring and boundaries (static) ----------------------------------------------------------------------
assert.match(ingressJs, /registerPrivateExport\('wailsRoutingSecret', \(\) => nodeCrypto\.randomBytes\(16\)\.toString\('hex'\)\)/,
  "the secret comes from the CSPRNG in ingress.js");
// The value rides the one-shot Lua-only wails:init and never the control channel, which the NUI page decrypts.
assert.match(serverLua, /DEV,\s*\n\s*--[^\n]*\n\s*WailsSessionSecurityPrivate\.routingEnvelope\(src\)\s*\n\s*\)/, "last field of wails:init");
assert.doesNotMatch(serverLua.replace(/--[^\n]*/g, ""), /sendSecureControl\([^)]*routing_secret'/, "never sent over the control channel");
assert.doesNotMatch(clientLua.replace(/--[^\n]*/g, ""), /secureControlHandlers\.routing_secret/, "no control-channel handler for it");
assert.match(clientLua, /devModeEnvelope,\s*\n\s*routingEnvelope\s*\n\)/, "the init handler takes the field");
assert.match(clientLua, /if not Trusted\.validRoutingEnvelope\(routingEnvelope\) then\s*\n\s*Trusted\.ReportClientProtocolFailure\('invalid-routing-envelope'\)/,
  "a malformed field fails the init before anything commits");
assert.match(clientLua, /sessionToken = token\s*\n\s*trustedSessionState\.token = token\s*\n\s*Trusted\.storeRoutingEnvelope\(routingEnvelope\)/,
  "stored only together with the committed session");
assert.match(clientLua, /secureSend\('transport_ready', \{ clientTimer = readClientTimer\(\) \}, 'critical'\)\s*\n\s*if Trusted\.sendRoutingAck then Trusted\.sendRoutingAck\(\) end/,
  "acknowledged right after transport_ready");
assert.match(serverLua, /routing_secret_ack = function\(src, body\)\s*\n\s*if not allowRequest\(src, 'routingsecret'\) then return end/,
  "the acknowledgement is rate limited in its own class");
assert.match(serverLua, /routingsecret = \{ burst = 4, window = 30000 \}/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.routingSecrets\[src\] = nil\s*\n\s*if Wails\.RuntimeSettings\.LogConnectionsToConsole/,
  "dropped with the player");
const exportBody = serverLua.slice(serverLua.indexOf("exports('RoutingSecretFor'"), serverLua.indexOf("exports('ObserveInstalledAction'"));
assert.match(exportBody, /isInstalledIntegrationResource\(invokingResource\) then\s*\n\s*return false/,
  "only an integrated resource may ask, and a refusal means 'do not enforce'");
assert.doesNotMatch(exportBody, /return nil/, "every refusal answers false, never nil");
// Secret never reaches a world-readable channel.
for (const [name, source] of [["server.lua", serverLua], ["client.lua", clientLua], ["shared.lua", sharedLua]]) {
  const stripped = source.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(stripped, /GlobalState[.\[][^\n]*(?:ecret|routingSeeds|realSeed)/i, `${name} must not publish the secret or the real seed through GlobalState`);
  assert.doesNotMatch(stripped, /SetResourceKvp[^\n]*[Rr]outingSecret|SetConvar[^\n]*[Rr]outingSecret/, `${name} must not persist the secret`);
}
// Private routing is opt-in and stays off unless the operator sets the convar.
assert.match(serverLua, /GetConvarInt\('wails_decoy_seed', 0\) == 1/, "off by default");
assert.match(serverLua, /decoy_route = 'Triggered a protected server event on a decoy routing name'/, "a decoy trigger has its own reason");
assert.doesNotMatch(serverLua.replace(/--[^\n]*/g, ""), /GlobalState\.wailsEventSubstitutionSeed = (?:realSeed|WailsSessionSecurityPrivate\.routingSeeds\.real)/,
  "the real seed is never published");
const plaintextExport = serverLua.slice(serverLua.indexOf("exports('PlaintextRouteState'"), serverLua.indexOf("exports('ObserveInstalledAction'"));
assert.match(plaintextExport, /isInstalledIntegrationResource\(invokingResource\) then\s*\n\s*return 'allow'/, "a refusal answers allow, never ban");
assert.doesNotMatch(plaintextExport, /allowIntegrationRequest/, "a flood must not turn a drop into an allow through a rate limit");
// A drop of an unacknowledged plaintext arrival is a log line and a refusal, never a report.
const dropStart = sharedLua.indexOf("if state == 'drop' then");
assert.ok(dropStart > 0);
assert.doesNotMatch(sharedLua.slice(dropStart, dropStart + 260), /reportEventViolation/, "'drop' never reports");
// The check drops; it must never take the ban path or report a violation.
const checkStart = sharedLua.indexOf("local enforcedSecret = routingSecretState.server(sender, false)");
const checkEnd = sharedLua.indexOf("if not consumeRoutingSignature(sender, eventName, decoded) then", checkStart);
assert.ok(checkStart > 0 && checkEnd > checkStart);
assert.doesNotMatch(sharedLua.slice(checkStart, checkEnd), /reportEventViolation|ReportInstalledEventViolation|reportAndBan|BanPlayer/,
  "a failed routing-secret check is a drop and a log line, never a ban");
assert.ok(checkStart < sharedLua.indexOf("if not consumeRoutingSignature(sender, eventName, decoded) then", checkStart),
  "a forged signature is refused before it can fill the replay ledger");
console.log("Routing secret wiring: PASS (CSPRNG source, own rate class, integrated-only export, never in GlobalState, no ban path)");
