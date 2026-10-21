#!/usr/bin/env node
// Two shortcuts in the private detection-state authorities skip work that cannot change anything:
// resetting a strike key nothing holds, and the batch removal of a weapon key no copy holds. This
// runs the shipped authorities against references made from the same source with the shortcut
// taken out, on clean and tampered state (mirror values, mirror identity, private copies, the
// containers themselves), and requires identical results and identical state afterwards.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function extract(start, end) {
  const first = client.indexOf(start);
  const last = client.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `extract ${start.trim()}`);
  return client.slice(first, last);
}
function without(source, shortcut, replacement) {
  assert.equal(source.split(shortcut).length, 2, "shortcut must appear exactly once");
  return source.replace(shortcut, replacement);
}

const ledger = extract("    local strikeLedger, strikeLedgerMutation = (function()", "\n    local allowedWeaponsAuthority, allowedWeaponsMutation,");
const ledgerShortcut = `            if operation == 'reset' and packedA == nil and packedB == nil
                and Trusted.rawget(strikeMirror, key) == nil and Trusted.rawget(timeMirror, key) == nil
            then
                return true, containersIntact and mirrorIdentityIntact
            end
`;
const ledgerReference = without(ledger, ledgerShortcut, "");

const authorities = extract("    local allowedWeaponsAuthority, allowedWeaponsMutation,", "\n    local function resetStrike(key)");
const batchShortcut = /                    if operation == 'remove' and keyKind == 'weapon'[\s\S]*?                    else\n                        local _, keyIntact = applyKey\(\n                            operation, key, containersIntact, mirrorIdentityIntact\n                        \)\n                        if keyIntact ~= true then batchIntact = false end\n                    end\n/;
assert.match(authorities, batchShortcut);
const authoritiesReference = authorities.replace(batchShortcut, `                    local _, keyIntact = applyKey(
                        operation, key, containersIntact, mirrorIdentityIntact
                    )
                    if keyIntact ~= true then batchIntact = false end
`);

function instance(ledgerSource, authoritySource) {
  return `(function()
    local suite = { states = { strikes = {}, strikeTimes = {}, allowedWeapons = {}, textureBaseline = {} } }
    local Trusted = { type = type, tostring = tostring, math = math, string = string, next = next,
        rawget = rawget, rawset = rawset, pcall = pcall, coroutine = coroutine, WailsCoroutines = {} }
    ${ledgerSource}
    ${authoritySource}
    return {
        suite = suite, Trusted = Trusted,
        strikeLedger = strikeLedger, strikeLedgerMutation = strikeLedgerMutation,
        allowedWeaponsAuthority = allowedWeaponsAuthority, allowedWeaponsMutation = allowedWeaponsMutation,
        allowedWeaponsBatch = allowedWeaponsBatch,
    }
end)()`;
}

const script = `
local shipped = ${instance(ledger, authorities)}
local reference = ${instance(ledgerReference, authoritiesReference)}

local seed = 7
local function random(n)
    seed = (seed * 1103515245 + 12345) % 2147483648
    return math.floor(seed / 65536) % n + 1
end

local function upvalue(fn, wanted)
    for index = 1, 64 do
        local name, value = debug.getupvalue(fn, index)
        if name == nil then return nil end
        if name == wanted then return index, value end
    end
end
-- The authority closures capture their maps one level down (applyKey -> mapA/mapB/mirror).
local function findUpvalue(fn, wanted, depth)
    local index, value = upvalue(fn, wanted)
    if index then return fn, index, value end
    if depth <= 0 then return nil end
    for i = 1, 64 do
        local name, inner = debug.getupvalue(fn, i)
        if name == nil then break end
        if type(inner) == 'function' then
            local f, j, v = findUpvalue(inner, wanted, depth - 1)
            if f then return f, j, v end
        end
    end
end

local function dump(value, seen)
    local kind = type(value)
    if kind ~= 'table' then
        if kind == 'function' then return 'fn' end
        if kind == 'number' then return string.format('%.17g', value) end
        return kind .. ':' .. tostring(value)
    end
    local rows = {}
    for k, v in next, value do rows[#rows + 1] = dump(k) .. '=' .. dump(v) end
    table.sort(rows)
    return '{' .. table.concat(rows, ',') .. '}'
end

local function observe(world)
    local _, _, ledgerA = findUpvalue(world.strikeLedger, 'ledgerA', 0)
    local _, _, ledgerB = findUpvalue(world.strikeLedger, 'ledgerB', 0)
    local _, _, mapA = findUpvalue(world.allowedWeaponsBatch, 'mapA', 2)
    local _, _, mapB = findUpvalue(world.allowedWeaponsBatch, 'mapB', 2)
    local _, _, mirror = findUpvalue(world.allowedWeaponsBatch, 'mirror', 2)
    return table.concat({ dump(world.suite.states.strikes), dump(world.suite.states.strikeTimes),
        dump(ledgerA), dump(ledgerB), dump(mapA), dump(mapB), dump(mirror),
        dump(world.suite.states.allowedWeapons) }, '|')
end

local strikeKeys = { 'a', 'b', 'c', 'weapon-unattributed:1', '' }
local weaponKeys = { 1, 2, 3, 4, 5, 3.5, -1, 'x', 4294967296 }

-- One step applied identically to both worlds. Tampering writes the same values into both.
local function step(world, plan)
    local states = world.suite.states
    local kind = plan[1]
    if kind == 'increment' or kind == 'reset' then
        return { world.strikeLedger(kind, states, plan[2], plan[3], 10000, world.strikeLedgerMutation) }
    elseif kind == 'clear-all' then
        return { world.strikeLedger('clear-all', states, nil, nil, nil, world.strikeLedgerMutation) }
    elseif kind == 'allow' or kind == 'remove-one' then
        return { world.allowedWeaponsAuthority(kind == 'allow' and 'allow' or 'remove', states, plan[2], world.allowedWeaponsMutation) }
    elseif kind == 'contains' then
        return { world.allowedWeaponsAuthority('contains', states, plan[2]) }
    elseif kind == 'batch' then
        return { world.allowedWeaponsBatch('remove', states, plan[2], world.allowedWeaponsMutation) }
    elseif kind == 'tamper-mirror' then
        states.strikes[plan[2]] = plan[3]
        states.strikeTimes[plan[2]] = plan[4]
    elseif kind == 'tamper-mirror-identity' then
        states.strikes = {}
    elseif kind == 'tamper-private' then
        local _, _, ledgerA = findUpvalue(world.strikeLedger, 'ledgerA', 0)
        ledgerA[plan[2]] = plan[3]
    elseif kind == 'tamper-container' then
        local fn, index = findUpvalue(world.strikeLedger, 'ledgerB', 0)
        debug.setupvalue(fn, index, 'not a table')
    elseif kind == 'tamper-weapon-mirror' then
        local _, _, mirror = findUpvalue(world.allowedWeaponsBatch, 'mirror', 2)
        mirror[plan[2]] = plan[3]
    elseif kind == 'tamper-weapon-private' then
        local _, _, mapB = findUpvalue(world.allowedWeaponsBatch, 'mapB', 2)
        mapB[plan[2]] = plan[3]
    elseif kind == 'tamper-weapon-container' then
        local fn, index = findUpvalue(world.allowedWeaponsBatch, 'mapA', 2)
        debug.setupvalue(fn, index, 42)
    elseif kind == 'tamper-weapon-mirror-identity' then
        states.allowedWeapons = {}
    end
    return {}
end

local function plan()
    local r = random(100)
    if r <= 25 then return { 'reset', strikeKeys[random(#strikeKeys)] } end
    if r <= 40 then return { 'increment', strikeKeys[random(#strikeKeys)], random(100000) } end
    if r <= 42 then return { 'clear-all' } end
    if r <= 52 then return { 'allow', weaponKeys[random(#weaponKeys)] } end
    if r <= 56 then return { 'remove-one', weaponKeys[random(#weaponKeys)] } end
    if r <= 60 then return { 'contains', weaponKeys[random(#weaponKeys)] } end
    if r <= 78 then
        local keys = {}
        for i = 1, random(6) do keys[i] = weaponKeys[random(#weaponKeys)] end
        return { 'batch', keys }
    end
    if r <= 84 then return { 'tamper-mirror', strikeKeys[random(4)], random(3) - 1, random(3) == 1 and nil or random(5000) } end
    if r <= 85 then return { 'tamper-mirror-identity' } end
    if r <= 88 then return { 'tamper-private', strikeKeys[random(4)], random(2) == 1 and nil or random(3) * 4294967296 + random(1000) } end
    if r <= 89 then return { 'tamper-container' } end
    if r <= 94 then return { 'tamper-weapon-mirror', random(5), random(2) == 1 and true or nil } end
    if r <= 97 then return { 'tamper-weapon-private', random(5), random(2) == 1 and true or nil } end
    if r <= 98 then return { 'tamper-weapon-container' } end
    return { 'tamper-weapon-mirror-identity' }
end

-- The observers must really see the private maps, or the state comparison would compare nils.
for _, world in ipairs({ shipped, reference }) do
    for _, probe in ipairs({ { world.strikeLedger, 'ledgerA', 0 }, { world.strikeLedger, 'ledgerB', 0 },
        { world.allowedWeaponsBatch, 'mapA', 2 }, { world.allowedWeaponsBatch, 'mapB', 2 },
        { world.allowedWeaponsBatch, 'mirror', 2 } }) do
        local _, _, value = findUpvalue(probe[1], probe[2], probe[3])
        assert(type(value) == 'table', 'private state not reachable: ' .. probe[2])
    end
end

-- Fixed cases for the two shortcut outcomes: absent keys report the container half and nothing else.
local function inOwnedThread(world, fn)
    local co = coroutine.create(fn)
    world.Trusted.WailsCoroutines[co] = true
    local ok, a, b = coroutine.resume(co)
    assert(ok, tostring(a))
    return a, b
end
for _, label in ipairs({ 'shipped', 'reference' }) do
    local world = label == 'shipped' and ${instance(ledger, authorities)} or ${instance(ledgerReference, authoritiesReference)}
    local states = world.suite.states
    local done, intact = inOwnedThread(world, function()
        return world.allowedWeaponsBatch('remove', states, { 1, 2, 3 }, world.allowedWeaponsMutation)
    end)
    assert(done == true and intact == true, label .. ': clean absent batch')
    states.allowedWeapons = {}
    done, intact = inOwnedThread(world, function()
        return world.allowedWeaponsBatch('remove', states, { 1, 2, 3 }, world.allowedWeaponsMutation)
    end)
    assert(done == true and intact == false, label .. ': absent batch after mirror swap must report it')
    local fn, index = findUpvalue(world.allowedWeaponsBatch, 'mapA', 2)
    debug.setupvalue(fn, index, 42)
    done, intact = inOwnedThread(world, function()
        return world.allowedWeaponsBatch('remove', states, { 4 }, world.allowedWeaponsMutation)
    end)
    assert(done == true and intact == false, label .. ': absent batch after container swap must report it')
    done, intact = inOwnedThread(world, function()
        return world.strikeLedger('reset', states, 'quiet', nil, nil, world.strikeLedgerMutation)
    end)
    assert(done == true and intact == true, label .. ': clean absent reset')
    states.strikes = {}
    done, intact = inOwnedThread(world, function()
        return world.strikeLedger('reset', states, 'quiet', nil, nil, world.strikeLedgerMutation)
    end)
    assert(done == true and intact == false, label .. ': absent reset after mirror swap must report it')
    states.strikeTimes.quiet = 5
    done, intact = inOwnedThread(world, function()
        return world.strikeLedger('reset', states, 'quiet', nil, nil, world.strikeLedgerMutation)
    end)
    assert(done == true and intact == false and states.strikeTimes.quiet == nil,
        label .. ': a stray mirror entry is not absent and is cleared and reported')
end

local steps, falseIntact = 0, 0
for run = 1, 400 do
    local worlds = { ${instance(ledger, authorities)}, ${instance(ledgerReference, authoritiesReference)} }
    for _, world in ipairs(worlds) do
        local co = coroutine.create(function() end)
        world.thread = co
        world.Trusted.WailsCoroutines[co] = true
    end
    for _ = 1, 40 do
        local p = plan()
        local results = {}
        for w = 1, 2 do
            local world = worlds[w]
            local co = coroutine.create(function() return step(world, p) end)
            world.Trusted.WailsCoroutines[co] = true
            local ok, value = coroutine.resume(co)
            assert(ok, tostring(value))
            results[w] = dump(value)
        end
        assert(results[1] == results[2], 'results differ for ' .. p[1] .. ': ' .. results[1] .. ' vs ' .. results[2])
        assert(observe(worlds[1]) == observe(worlds[2]), 'state differs after ' .. p[1])
        if results[1]:find('boolean:false', 1, true) then falseIntact = falseIntact + 1 end
        steps = steps + 1
    end
end
assert(falseIntact > 500, 'too few tampered outcomes were exercised: ' .. falseIntact)
return tostring(steps) .. ':' .. tostring(falseIntact)
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
if (lauxlib.luaL_dostring(L, Buffer.from(script, "utf8")) !== lua.LUA_OK) {
  throw new Error("Lua execution failed: " + lua.lua_tojsstring(L, -1));
}
const [steps, flagged] = lua.lua_tojsstring(L, -1).split(":");
console.log(`Strike-reset and batch-remove shortcuts match the full paths: PASS (${steps} steps, ${flagged} with a false result)`);

// Integrity watchdog: the extra-key walk over the public detection-config backing only runs when the
// backing holds more keys than the baseline. Same repairs and the same findings as the two
// unconditional walks, on random value changes, removed keys and added keys.
{
  // Since 2026-10-02 the walk sits inside integrity window step 2, so it ends at that step's `end`.
  const start = client.indexOf("            if trustedDetectionConfigPublicBacking and trustedDetectionConfigPublicBaseline then");
  const end = client.indexOf("\n        end", start);
  assert.ok(start >= 0 && end > start, "public backing sweep not found");
  const shippedSweep = client.slice(start, end);
  assert.match(shippedSweep, /if backingCount ~= baselineCount then/);
  const referenceSweep = `
        if trustedDetectionConfigPublicBacking and trustedDetectionConfigPublicBaseline then
            for key, expected in sweepNext, trustedDetectionConfigPublicBaseline do
                if sweepRawget(trustedDetectionConfigPublicBacking, key) ~= expected then
                    sweepRawset(trustedDetectionConfigPublicBacking, key, expected)
                    if reportTamper then reportTamper('detection-config-public-backing', sweepTostring(key)) end
                end
            end
            for key in sweepNext, trustedDetectionConfigPublicBacking do
                if sweepRawget(trustedDetectionConfigPublicBaseline, key) == nil then
                    sweepRawset(trustedDetectionConfigPublicBacking, key, nil)
                    if reportTamper then reportTamper('detection-config-public-extra', sweepTostring(key)) end
                end
            end
        end
`;
  const sweep = (body) => `function(trustedDetectionConfigPublicBacking, trustedDetectionConfigPublicBaseline)
    local sweepNext, sweepRawget, sweepRawset, sweepTostring = next, rawget, rawset, tostring
    local found = {}
    local function reportTamper(context, detail) found[#found + 1] = context .. ':' .. detail end
${body}
    table.sort(found)
    return table.concat(found, ',')
end`;
  const vector = `
local shippedSweep = ${sweep(shippedSweep)}
local referenceSweep = ${sweep(referenceSweep)}
local seed = 11
local function random(n)
    seed = (seed * 1103515245 + 12345) % 2147483648
    return math.floor(seed / 65536) % n + 1
end
local function dump(t)
    local rows = {}
    for k, v in next, t do rows[#rows + 1] = tostring(k) .. '=' .. tostring(v) end
    table.sort(rows)
    return table.concat(rows, ',')
end
local findings = 0
for round = 1, 3000 do
    local baseline, backing = {}, {}
    for i = 1, random(40) do
        local key = 'Detection' .. i
        baseline[key] = random(2) == 1
        backing[key] = baseline[key]
    end
    for _ = 1, (round % 5 == 0) and 0 or random(4) do
        local r = random(4)
        local key = 'Detection' .. random(45)
        if r == 1 then backing[key] = nil
        elseif r == 2 then backing[key] = random(2) == 1
        elseif r == 3 then backing['Extra' .. random(5)] = true
        else backing[key] = 'tampered' end
    end
    local backingA, backingB = {}, {}
    for k, v in next, backing do backingA[k] = v; backingB[k] = v end
    local a = shippedSweep(backingA, baseline)
    local b = referenceSweep(backingB, baseline)
    assert(a == b, 'findings differ in round ' .. round .. ': ' .. a .. ' vs ' .. b)
    assert(dump(backingA) == dump(backingB) and dump(backingA) == dump(baseline), 'repair differs in round ' .. round)
    if a ~= '' then findings = findings + 1 end
end
assert(findings > 1000, 'too few tampered backings were exercised')
return tostring(findings)
`;
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  if (lauxlib.luaL_dostring(L, Buffer.from(vector, "utf8")) !== lua.LUA_OK) {
    throw new Error("Lua execution failed: " + lua.lua_tojsstring(L, -1));
  }
  console.log(`Integrity public-backing sweep matches the two full walks: PASS (3000 rounds, ${lua.lua_tojsstring(L, -1)} tampered)`);
}
