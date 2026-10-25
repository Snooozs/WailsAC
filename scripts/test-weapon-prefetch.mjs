#!/usr/bin/env node
// legacyMain weapon ownership prefetch (Owner-Freigabe nach Regel Nr. 2, 2026-10-09).
//
// The catalog walk in legacyMain is most of that worker's cost, so its native reads now happen in
// slices before the cycle body, separated by resumeOnly fence crossings issued from the thread function,
// and the walk consumes them. These vectors run the SHIPPED text in a real Lua VM:
//   1. the thread-function block (when to prefetch, slicing, ped/catalog re-check after every yield),
//   2. weaponPrefetchSlice against the old per-candidate read,
//   3. the walk's consumer against the old live walk, including every fallback.
// Each vector is also run against weakened copies that must fail.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toLf = (text) => text.split("\r\n").join("\n");
const client = toLf(fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8"));

const between = (from, to, label, start = 0) => {
  const first = client.indexOf(from, start);
  assert.ok(first >= 0, `missing: ${label}`);
  const last = client.indexOf(to, first + from.length);
  assert.ok(last > first, `missing end: ${label}`);
  return client.slice(first, last);
};

const sliceFunction = between(
  "        local function weaponPrefetchSlice(job, count, hasFn, clipFn)",
  "        local SLOTS = Trusted.GAMEPLAY_SLOTS",
  "weaponPrefetchSlice",
);
// The prefetch moved with the weapon slice: it runs at that slice's slot, before the weapon sections.
const prefetchBlock = between(
  "                local weaponPrefetch = nil\n                do\n",
  "                if sliceReady() then",
  "prefetch block",
);
const consumer = between(
  "                        local prefetchedOwned = ",
  "                                if ownsWeapon then",
  "walk consumer",
);

function runLua(source, label) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
  if (loaded !== 0) throw new Error(`${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
  const status = lua.lua_pcall(L, 0, 0, 0);
  const message = status === 0 ? null : to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return message;
}

// ---------------------------------------------------------------------------------------------
// 1. The thread-function block.
const blockVector = (block, helper) => `
local Trusted = { type = type, math = math, pcall = pcall }
local now, ped, enabledNames, calls, waits = 1000, 7, { AntiWeaponSpawner = true }, {}, {}
local state = { weaponCatalog = nil, weaponInventoryNextCheckAt = 0 }
local suite = { states = state }
local hooks = {}
local function native(name, fallback, ...)
  if name == 'GetGameTimer' then return now end
  if name == 'PlayerPedId' then return ped end
  error('unexpected native ' .. name)
end
local function enabled(name) return enabledNames[name] == true end
local owned, clip, fail = {}, {}, {}
local function privatePinnedNative(name)
  if name == 'HasPedGotWeapon' then
    return function(p, hash, flag) calls[#calls + 1] = 'has'; if fail[hash] then error('x') end; return owned[hash] end
  end
  return function(p, hash) calls[#calls + 1] = 'clip'; return clip[hash] end
end
local function waitForGameplayDetection(name, delay, resumeOnly)
  waits[#waits + 1] = { name, delay, resumeOnly }
  if hooks.afterWait then hooks.afterWait(#waits) end
  coroutine.yield()
end
local function makeCatalog(n)
  local c = {}
  for i = 1, n do c[i] = { hash = 1000 + i, normalized = 'w' .. i } end
  return c
end
local result
local WEAPON_PREFETCH_SLICE = 40
local function cycle()
  ${helper}
  local weaponPrefetch = nil
  ${block.replace("                local weaponPrefetch = nil\n", "")}
  result = weaponPrefetch
end
local function run()
  result, calls, waits = nil, {}, {}
  local co = coroutine.create(cycle)
  while true do
    local ok, err = coroutine.resume(co)
    assert(ok, err)
    if coroutine.status(co) == 'dead' then return end
  end
end

-- Not due, disabled, no catalog, no ped: nothing is read and nothing waited for.
state.weaponCatalog = makeCatalog(100)
state.weaponInventoryNextCheckAt = 99999
run(); assert(result == nil and #calls == 0 and #waits == 0, 'not due must do nothing')
state.weaponInventoryNextCheckAt = 0
enabledNames = {}; run(); assert(result == nil and #calls == 0 and #waits == 0, 'disabled must do nothing')
enabledNames = { WeaponBlacklist = true }; run(); assert(result ~= nil, 'WeaponBlacklist alone also prefetches')
enabledNames = { AntiWeaponSpawner = true }
state.weaponCatalog = nil; run(); assert(result == nil and #calls == 0, 'no catalog yet: the walk builds and reads it')
state.weaponCatalog = {}; run(); assert(result == nil and #waits == 0, 'empty catalog')
state.weaponCatalog = makeCatalog(100)
ped = 0; run(); assert(result == nil and #calls == 0, 'no ped')
ped = 7

-- Due check runs 50ms ahead of the body's own clock.
state.weaponInventoryNextCheckAt = 1049; run(); assert(result ~= nil, 'due within 50ms')
state.weaponInventoryNextCheckAt = 1051; run(); assert(result == nil, 'not due beyond 50ms')
state.weaponInventoryNextCheckAt = 0

-- 100 entries in slices of 40: three slices, two crossings, both resumeOnly from this function.
run()
assert(result ~= nil and result.ped == 7 and result.catalog == state.weaponCatalog)
assert(#waits == 2, 'expected 2 crossings, got ' .. #waits)
for _, w in ipairs(waits) do assert(w[1] == 'legacyMain' and w[2] == 0 and w[3] == true, 'resumeOnly crossing') end
state.weaponCatalog = makeCatalog(40); run()
assert(result ~= nil and #waits == 0, 'a catalog that fits one slice needs no crossing')
state.weaponCatalog = makeCatalog(41); run()
assert(result ~= nil and #waits == 1)
state.weaponCatalog = makeCatalog(100)

-- The ped changes while the prefetch waits: the whole prefetch is dropped.
hooks.afterWait = function(n) if n == 1 then ped = 8 end end
run(); assert(result == nil, 'ped changed during the prefetch'); assert(#waits == 1, 'stops at the first re-check')
ped = 7
-- The catalog table is replaced while it waits.
hooks.afterWait = function(n) if n == 2 then state.weaponCatalog = makeCatalog(100) end end
run(); assert(result == nil, 'catalog replaced during the prefetch')
hooks.afterWait = nil; state.weaponCatalog = makeCatalog(100)

-- A failing read does not abort anything (the shipped slice pcalls the natives).
fail[1005] = true; run(); assert(result ~= nil and result.owned[1005] == false)
fail = {}
`;

const mutations = [
  ["no ped re-check after the yield", (b) => b.replace("if native('PlayerPedId', 0) ~= prefetchPed\n                                        or prefetchState.weaponCatalog ~= prefetchCatalog", "if prefetchState.weaponCatalog ~= prefetchCatalog")],
  ["no catalog re-check after the yield", (b) => b.replace("\n                                        or prefetchState.weaponCatalog ~= prefetchCatalog\n", "\n                                        or false\n")],
  ["crossing is not resumeOnly", (b) => b.replace("waitForGameplayDetection('legacyMain', 0, true)", "waitForGameplayDetection('legacyMain', 0)")],
  ["no due check", (b) => b.replace("if dueAt == 0 or (native('GetGameTimer', 0) + 50 - dueAt) % 4294967296 < 2147483648 then", "if true then")],
  ["prefetches with the detection off", (b) => b.replace("and (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))", "")],
  ["unbounded due margin", (b) => b.replace("+ 50 - dueAt", "+ 5000 - dueAt")],
];

assert.equal(runLua(blockVector(prefetchBlock, sliceFunction), "block vector"), null);
for (const [name, mutate] of mutations) {
  const weakened = mutate(prefetchBlock);
  assert.notEqual(weakened, prefetchBlock, `mutation did not apply: ${name}`);
  assert.notEqual(runLua(blockVector(weakened, sliceFunction), name), null, `weakened block passed: ${name}`);
}

// ---------------------------------------------------------------------------------------------
// 2. + 3. The slice reads exactly what the old walk read, and the consumer falls back correctly.
const consumerVector = (code, slice) => `
local Trusted = { type = type, math = math, pcall = pcall }
${slice}
local KINDS = { 'true', 'one', 'false', 'zero', 'nil', 'str', 'two', 'err' }
local function decode(kind)
  if kind == 'true' then return true elseif kind == 'one' then return 1 elseif kind == 'false' then return false
  elseif kind == 'zero' then return 0 elseif kind == 'str' then return 'yes' elseif kind == 'two' then return 2
  elseif kind == 'err' then error('read failed') end
  return nil
end
local function reference(hasFn, clipFn, ped, catalog)
  local out = {}
  for index = 1, #catalog do
    local h = catalog[index].hash
    if h ~= -1569615261 then
      local ok, owns = pcall(hasFn, ped, h, false)
      owns = ok and (owns == true or owns == 1)
      if not owns then
        local clipOk, hasClip = pcall(clipFn, ped, h)
        owns = clipOk and (hasClip == true or hasClip == 1)
      end
      out[h] = owns
    end
  end
  return out
end
local function makeFns(seed)
  local counts = { has = 0, clip = 0 }
  local function read(key, channel, name)
    counts[name] = counts[name] + 1
    local v = (key * 2654435761 + seed * 40503 + channel * 977) % 2147483647
    return decode(KINDS[(v % 8) + 1])
  end
  return function(p, h) return read(h, 1, 'has') end, function(p, h) return read(h, 2, 'clip') end, counts
end
local function catalogOf(n, withUnarmed)
  local c = {}
  for i = 1, n do c[i] = { hash = 500 + i, normalized = 'w' .. i } end
  if withUnarmed then c[#c + 1] = { hash = -1569615261, normalized = 'unarmed' } end
  return c
end

-- 2. slice == old read, for any slicing.
for seed = 1, 60 do
  local catalog = catalogOf(7 + seed * 3, seed % 2 == 0)
  local hasA, clipA = makeFns(seed)
  local expected = reference(hasA, clipA, 9, catalog)
  for _, size in ipairs({ 1, 5, 40, 1000 }) do
    local hasB, clipB = makeFns(seed)
    local job = { ped = 9, catalog = catalog, owned = {}, next = 1 }
    local steps = 0
    repeat local done = weaponPrefetchSlice(job, size, hasB, clipB); steps = steps + 1 until done
    for h, v in pairs(expected) do assert(job.owned[h] == v, 'slice differs for ' .. h) end
    for h in pairs(job.owned) do assert(expected[h] ~= nil, 'slice read an extra entry') end
    assert(steps == math.max(1, math.ceil(#catalog / size)), 'slice count')
  end
end

-- 3. consumer == live walk, with a matching prefetch and with every fallback.
local function consume(weaponPrefetch, ped, walkCatalog, hasFn, clipFn)
  local walkPcall = pcall
  local hasPedGotWeaponFn, getAmmoInClipFn = hasFn, clipFn
  local results = {}
  ${code}
      results[#results + 1] = ownsWeapon
    end
  end
  return results
end
local function liveResults(hasFn, clipFn, ped, catalog)
  local ref, list = reference(hasFn, clipFn, ped, catalog), {}
  for index = 1, #catalog do
    local h = catalog[index].hash
    if h ~= -1569615261 then list[#list + 1] = ref[h] end
  end
  return list
end
local function same(a, b, label)
  assert(#a == #b, label .. ': length ' .. #a .. ' vs ' .. #b)
  for i = 1, #a do assert(a[i] == b[i], label .. ': entry ' .. i) end
end
for seed = 1, 40 do
  local catalog = catalogOf(30 + seed, seed % 3 == 0)
  local hasR, clipR = makeFns(seed)
  local expected = liveResults(hasR, clipR, 9, catalog)
  -- no prefetch: the walk reads live
  local hasL, clipL, liveCounts = makeFns(seed)
  same(consume(nil, 9, catalog, hasL, clipL), expected, 'live ' .. seed)
  -- prefetch of the same ped and catalog: same answers, no native read in the walk
  local hasP, clipP = makeFns(seed)
  local job = { ped = 9, catalog = catalog, owned = {}, next = 1 }
  repeat until weaponPrefetchSlice(job, 40, hasP, clipP)
  local hasW, clipW, walkCounts = makeFns(seed)
  same(consume(job, 9, catalog, hasW, clipW), expected, 'prefetched ' .. seed)
  assert(walkCounts.has == 0 and walkCounts.clip == 0, 'a usable prefetch must not read natives again')
  -- another ped, another catalog table, no entries: everything reads live and still agrees
  local hasX, clipX, xCounts = makeFns(seed)
  same(consume(job, 10, catalog, hasX, clipX), expected, 'other ped ' .. seed)
  assert(xCounts.has > 0, 'other ped must read live')
  local copy = catalogOf(#catalog, false); for i = 1, #catalog do copy[i] = catalog[i] end
  local hasY, clipY, yCounts = makeFns(seed)
  same(consume(job, 9, copy, hasY, clipY), expected, 'other catalog table ' .. seed)
  assert(yCounts.has > 0, 'another catalog table must read live')
  -- a prefetch with holes: only the missing entries read live
  local holey = { ped = 9, catalog = catalog, owned = {}, next = 1 }
  for h, v in pairs(job.owned) do if h % 2 == 0 then holey.owned[h] = v end end
  local hasZ, clipZ, zCounts = makeFns(seed)
  same(consume(holey, 9, catalog, hasZ, clipZ), expected, 'holes ' .. seed)
end
`;

const consumerMutations = [
  ["ignores the ped", (c) => c.replace("weaponPrefetch.ped == ped\n", "true\n")],
  ["ignores the catalog table", (c) => c.replace("and weaponPrefetch.catalog == walkCatalog", "")],
  ["trusts a missing entry as not owned", (c) => c.replace("if ownsWeapon == nil then", "if false then")],
  ["reads live even with a prefetch", (c) => c.replace("local ownsWeapon = prefetchedOwned and prefetchedOwned[candidateHash]", "local ownsWeapon = nil")],
];

assert.equal(runLua(consumerVector(consumer, sliceFunction), "consumer vector"), null);
for (const [name, mutate] of consumerMutations) {
  const weakened = mutate(consumer);
  assert.notEqual(weakened, consumer, `mutation did not apply: ${name}`);
  assert.notEqual(runLua(consumerVector(weakened, sliceFunction), name), null, `weakened consumer passed: ${name}`);
}
const sliceMutations = [
  ["slice skips the clip fallback", (s) => s.replace("if not owns then", "if false then")],
  ["slice reads the unarmed hash", (s) => s.replace("if hash ~= -1569615261 then", "if true then")],
  ["slice never advances", (s) => s.replace("job.next = last + 1", "job.next = job.next")],
];
for (const [name, mutate] of sliceMutations) {
  const weakened = mutate(sliceFunction);
  assert.notEqual(weakened, sliceFunction, `mutation did not apply: ${name}`);
  // A slice that never advances would hang the vector, so cap it through the step guard inside the vector.
  const vector = consumerVector(consumer, weakened).replace("repeat local done =", "local guard = 0 repeat guard = guard + 1; assert(guard < 500, 'slice does not advance'); local done =");
  assert.notEqual(runLua(vector, name), null, `weakened slice passed: ${name}`);
}

// ---------------------------------------------------------------------------------------------
// Structure: the crossings come from the thread function, never from a nested closure.
assert.ok(!/\bfunction\s*[A-Za-z_.]*\s*\(/.test(prefetchBlock), "the prefetch block must not contain a closure: the fence binds a resume to the function that took the ticket");
assert.equal((prefetchBlock.match(/waitForGameplayDetection\('legacyMain', 0, true\)/g) || []).length, 1);
assert.match(prefetchBlock, /Trusted\.pcall\(\s*weaponPrefetchSlice/);
assert.match(sliceFunction, /privatePinnedNative|safePcall\(hasFn, ped, hash, false\)/);
assert.doesNotMatch(sliceFunction, /native\(/, "the slice reads only through the two pinned reads it is handed");
assert.match(client, /local WEAPON_PREFETCH_SLICE = 40/);
console.log("Weapon prefetch: PASS (block, slices and consumer in a real Lua VM; fallbacks; " +
  `${mutations.length + consumerMutations.length + sliceMutations.length} weakened variants all caught)`);
