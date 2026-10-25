// Differential test for the three lossless changes to legacyMain's weapon baseline scan (2026-10-10):
//   1. Trusted.weaponCatalogPartition  - the catalog walk (miss-streak clear, unowned collection, suspect drop)
//   2. Trusted.weaponMissEvictions     - the miss counting that feeds eviction
//   3. the name -> hash cache in buildWeaponCatalog
// The shipped text is cut out of client.lua and run in a real Lua VM against the previous loops, which are
// embedded below, over random inputs. Mutations of each shipped piece must be caught.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");

function between(start, end) {
  const a = client.indexOf(start);
  assert.ok(a > -1, `missing in client.lua: ${start}`);
  const b = client.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end after ${start}: ${end}`);
  return client.slice(a, b);
}

const helpers = between("Trusted.weaponCatalogPartition = function", "Trusted.ExportRegistrations = {}");
const catalogBlock = between("    local weaponNameHashes, weaponNameHashCount", "    local function stateBagPayloadExceedsBounds");

const prelude = `
local Trusted = {}
LPH_ATTRIBUTES = function() end
VM = function() end
NONE = false
local seedState = 12345
local function rand(n)
  seedState = (seedState * 1103515245 + 12345) % 2147483648
  return (seedState // 65536) % n
end
local function sortedKeys(t)
  local keys = {}
  for k in pairs(t) do keys[#keys + 1] = k end
  table.sort(keys)
  return keys
end
local function dump(t)
  local parts = {}
  for _, k in ipairs(sortedKeys(t)) do parts[#parts + 1] = tostring(k) .. '=' .. tostring(t[k]) end
  return table.concat(parts, ',')
end
local function list(t) return table.concat(t, ',') end
`;

// The loops as they were before the extraction.
const reference = `
local function referencePartition(catalog, observed, missStreak, scanInterrupted, suspectAmmo, reportedAt, resets)
  local unownedWeapons = {}
  local unownedCount = 0
  local suspectIdle = next(suspectAmmo) == nil
  local reportedIdle = next(reportedAt) == nil
  for index = 1, #catalog do
    local normalized = catalog[index].normalized
    if normalized ~= nil and observed[normalized] == true then
      missStreak[normalized] = nil
    elseif normalized ~= nil and not scanInterrupted then
      unownedCount = unownedCount + 1
      unownedWeapons[unownedCount] = normalized
      if not suspectIdle and suspectAmmo[normalized] ~= nil then
        suspectAmmo[normalized] = nil
        resets[#resets + 1] = normalized
      end
      if not reportedIdle and reportedAt[normalized] ~= nil then
        reportedAt[normalized] = nil
      end
    end
  end
  return unownedWeapons
end
local function referenceEvictions(unownedWeapons, missStreak, limit)
  local evictableWeapons = {}
  for index = 1, #unownedWeapons do
    local normalized = unownedWeapons[index]
    local misses = (missStreak[normalized] or 0) + 1
    missStreak[normalized] = misses
    if misses >= limit then
      evictableWeapons[#evictableWeapons + 1] = normalized
    end
  end
  return evictableWeapons
end
`;

const partitionScenario = (shipped) => `${prelude}
${shipped}
${reference}
local function makeCase()
  local size = 20 + rand(150)
  local catalog, observed, missA, suspectA, reportedA = {}, {}, {}, {}, {}
  for index = 1, size do
    local normalized = 1000 + index * 7
    if rand(25) == 0 then normalized = nil end
    catalog[index] = { normalized = normalized }
    if normalized ~= nil then
      if rand(3) == 0 then observed[normalized] = true end
      if rand(3) == 0 then missA[normalized] = 1 + rand(5) end
      if rand(6) == 0 then suspectA[normalized] = rand(200) + 1 end
      if rand(6) == 0 then reportedA[normalized] = rand(200) + 1 end
    end
  end
  return catalog, observed, missA, suspectA, reportedA
end
local function copy(t) local c = {} for k, v in pairs(t) do c[k] = v end return c end
local out = {}
for round = 1, 400 do
  local catalog, observed, missA, suspectA, reportedA = makeCase()
  if rand(5) == 0 then suspectA = {} end
  if rand(5) == 0 then reportedA = {} end
  local interrupted = rand(4) == 0
  local limit = 1 + rand(5)
  local missB, suspectB, reportedB = copy(missA), copy(suspectA), copy(reportedA)

  local resetsA = {}
  local unownedA = referencePartition(catalog, observed, missA, interrupted, suspectA, reportedA, resetsA)
  local evictA = referenceEvictions(unownedA, missA, limit)

  local suspectIdle = next(suspectB) == nil
  local reportedIdle = next(reportedB) == nil
  local unownedB, droppedB = Trusted.weaponCatalogPartition(
    catalog, observed, missB, interrupted, suspectB, reportedB, suspectIdle, reportedIdle)
  local evictB = Trusted.weaponMissEvictions(unownedB, missB, limit)

  local a = table.concat({ list(unownedA), list(resetsA), list(evictA), dump(missA), dump(suspectA), dump(reportedA) }, '|')
  local b = table.concat({ list(unownedB), list(droppedB), list(evictB), dump(missB), dump(suspectB), dump(reportedB) }, '|')
  if a ~= b then return 'MISMATCH round ' .. round .. '\\n' .. a .. '\\n' .. b end
  out[#out + 1] = #unownedA + #evictA
end
return 'OK'
`;

const hashScenario = (block) => `${prelude}
local suite = { standardWeaponNames = {}, standardWeaponDamages = {} }
for i = 1, 60 do
  suite.standardWeaponNames[i] = 'WEAPON_STD_' .. i
  suite.standardWeaponDamages['WEAPON_STD_' .. i] = i
end
local trustedSessionState = { legacyDetectionPolicy = { AddonWeapons = {}, BlackListedWeapons = {} } }
Trusted.type = type
local nativeCalls = 0
local failing = {}
local function hashOf(name)
  local h = 0
  for i = 1, #name do h = (h * 31 + name:byte(i)) % 4294967296 end
  return h
end
local function native(_, default, name)
  nativeCalls = nativeCalls + 1
  if failing[name] then return nil end
  return hashOf(name)
end
local function normalizedWeaponHash(hash)
  if type(hash) ~= 'number' then return nil end
  return hash % 4294967296
end
${block}
-- the block above also defines the (unused here) state bag helpers only when cut too far; build is what we need
local function snapshot(catalog)
  local parts = {}
  for i, e in ipairs(catalog) do parts[i] = e.name .. ':' .. tostring(e.hash) .. ':' .. tostring(e.normalized) .. ':' .. tostring(e.defaultDamage) end
  return table.concat(parts, ';')
end
local results = {}
local first = buildWeaponCatalog()
local firstCalls = nativeCalls
results[#results + 1] = snapshot(first)
-- a rebuild over the same lists must not ask the native again
nativeCalls = 0
local second = buildWeaponCatalog()
results[#results + 1] = snapshot(second)
results[#results + 1] = 'secondCalls=' .. nativeCalls
-- policy lists change: only new names reach the native
trustedSessionState.legacyDetectionPolicy.AddonWeapons = { 'WEAPON_ADDON_A', 'WEAPON_ADDON_B', 'WEAPON_STD_3' }
trustedSessionState.legacyDetectionPolicy.BlackListedWeapons = { 'WEAPON_BAD_1', '', 42, 'WEAPON_ADDON_A' }
nativeCalls = 0
local third = buildWeaponCatalog()
results[#results + 1] = snapshot(third)
results[#results + 1] = 'thirdCalls=' .. nativeCalls
-- a failing native is not cached and is read live every time
failing['WEAPON_FAIL_X'] = true
trustedSessionState.legacyDetectionPolicy.AddonWeapons = { 'WEAPON_ADDON_A', 'WEAPON_ADDON_B', 'WEAPON_STD_3', 'WEAPON_FAIL_X' }
nativeCalls = 0
buildWeaponCatalog()
buildWeaponCatalog()
results[#results + 1] = 'failingCalls=' .. nativeCalls
failing['WEAPON_FAIL_X'] = nil
-- the cache stops growing at its cap but never changes the result
local many = {}
for i = 1, 1500 do many[i] = 'WEAPON_MANY_' .. i end
trustedSessionState.legacyDetectionPolicy.AddonWeapons = many
failing['WEAPON_ADDON_B'] = nil
local fourth = buildWeaponCatalog()
results[#results + 1] = snapshot(fourth)
nativeCalls = 0
local fifth = buildWeaponCatalog()
results[#results + 1] = snapshot(fifth)
results[#results + 1] = 'capCalls=' .. nativeCalls
return table.concat({ firstCalls, table.concat(results, '\\n') }, '\\n')
`;

function run(source, label) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  let status = lauxlib.luaL_loadstring(L, to_luastring(source));
  assert.equal(status, lua.LUA_OK, `${label} load: ` + to_jsstring(lua.lua_tostring(L, -1) ?? to_luastring("")));
  status = lua.lua_pcall(L, 0, 1, 0);
  assert.equal(status, lua.LUA_OK, `${label} run: ` + to_jsstring(lua.lua_tostring(L, -1) ?? to_luastring("")));
  const result = to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return result;
}

// 1+2: the shipped helpers equal the old loops over 400 random scans.
assert.equal(run(partitionScenario(helpers), "partition"), "OK");

// Mutations must be caught.
const mutations = [
  ["the partition ignores an interrupted scan", helpers.replace("elseif normalized ~= nil and not scanInterrupted then", "elseif normalized ~= nil then")],
  ["the partition forgets to clear the miss streak", helpers.replace("missStreak[normalized] = nil\n        elseif", "elseif")],
  ["the partition no longer reports dropped suspects", helpers.replace("droppedSuspects[droppedCount] = normalized", "local _ = normalized")],
  ["the partition no longer drops reported-at", helpers.replace("reportedAt[normalized] = nil\n            end\n        end\n    end\n    return unowned", "end\n        end\n    end\n    return unowned")],
  ["eviction compares with > instead of >=", helpers.replace("if misses >= limit then", "if misses > limit then")],
  ["eviction forgets to count the miss", helpers.replace("missStreak[normalized] = misses\n", "")],
];
for (const [label, mutated] of mutations) {
  assert.notEqual(mutated, helpers, `mutation did not apply: ${label}`);
  let caught = false;
  try {
    const result = run(partitionScenario(mutated), label);
    caught = result !== "OK";
  } catch {
    caught = true;
  }
  assert.ok(caught, `mutation survived: ${label}`);
}

// 3: the hash cache. The previous builder is the shipped one minus the cache.
const uncached = catalogBlock
  .replace(/    local weaponNameHashes, weaponNameHashCount, weaponNameHashCap = [^\n]*\n/, "")
  .replace(/            local hash = weaponNameHashes\[name\]\n            if hash == nil then\n[\s\S]*?\n            end\n(?=            local normalized)/, "            local hash = native('GetHashKey', nil, name)\n");
assert.notEqual(uncached, catalogBlock, "the uncached reference must differ from the shipped block");
const shippedRun = run(hashScenario(catalogBlock), "cached").split("\n");
const referenceRun = run(hashScenario(uncached), "uncached").split("\n");
// Catalog contents are identical at every step; only the number of native calls differs.
const stripCalls = (lines) => lines.slice(1).filter((l) => !/Calls=/.test(l));
assert.deepEqual(stripCalls(shippedRun), stripCalls(referenceRun), "the cache must not change the catalog");
const callsOf = (lines, key) => Number(lines.find((l) => l.startsWith(key + "="))?.split("=")[1]);
assert.equal(callsOf(shippedRun, "secondCalls"), 0, "a rebuild over the same lists must not call the native");
assert.ok(callsOf(referenceRun, "secondCalls") >= 60,"the reference asks for every name each time");
assert.equal(callsOf(shippedRun, "thirdCalls"), 3, "only names never seen before reach the native");
assert.ok(callsOf(shippedRun, "failingCalls") >= 2, "a failing native result is not cached");
assert.ok(callsOf(shippedRun, "capCalls") > 0 && callsOf(shippedRun, "capCalls") < callsOf(referenceRun, "capCalls"),
  "past the cap names are read live, below it they are served from the cache");

// Mutation: a cache that stores a failed (nil) read as a number, one that ignores the cap.
for (const [label, mutated] of [
  ["cache stores a wrong hash", catalogBlock.replace("weaponNameHashes[name] = hash\n", "weaponNameHashes[name] = hash + 1\n")],
  ["cache without the cap", catalogBlock.replace("and weaponNameHashCount < weaponNameHashCap then", "then")],
]) {
  assert.notEqual(mutated, catalogBlock, `mutation did not apply: ${label}`);
  let caught = false;
  try {
    const lines = run(hashScenario(mutated), label).split("\n");
    caught = JSON.stringify(stripCalls(lines)) !== JSON.stringify(stripCalls(referenceRun))
      || callsOf(lines, "failingCalls") < 2
      || callsOf(lines, "capCalls") === 0;
  } catch {
    caught = true;
  }
  assert.ok(caught, `mutation survived: ${label}`);
}

// 4: the pickup suppression slice. The shipped block (cut out of the sampler) runs against a clock with irregular
// cycle lengths: the first pass (and the pass after a reset, pickupNextCheckAt = 0) is spread over
// PICKUP_WARMUP_CYCLES cycles instead of one frame, afterwards each hash is switched off again about every 10s and
// a cycle never does more than its share; a long stall is paid back at the same capped rate, never in one cycle.
const sliceSource = between("local pickupTotal = #state.pickupHashes", "state.pickupSuppressionApplied = true");
const sliceHelper = between("Trusted.pickupSliceCount = function", "Trusted.ExportRegistrations = {}");
const sliceScenario = (block, helper) => `${prelude}
${helper}
Trusted.math = math
local TOTAL = 305
local state = { pickupHashes = {}, pickupNextCheckAt = 0 }
for i = 1, TOTAL do state.pickupHashes[i] = i end
local playerId = 1
local calls, lastApplied, maxGap, maxPerCycle = {}, {}, 0, 0
local detectionNow = 5000
local perCycle = 0
local function togglePickupForPlayer(_, hash, on)
  assert(on == false)
  perCycle = perCycle + 1
  if lastApplied[hash] then maxGap = math.max(maxGap, detectionNow - lastApplied[hash]) end
  lastApplied[hash] = detectionNow
end
local function cycle()
  perCycle = 0
  ${block}
  state.pickupSuppressionApplied = true
  maxPerCycle = math.max(maxPerCycle, perCycle)
  return perCycle
end
local WARM = Trusted.PICKUP_WARMUP_CYCLES
local warmCap = math.floor((TOTAL + WARM - 1) / WARM)
local first = cycle()
assert(first == warmCap, 'the first pass is spread: expected ' .. warmCap .. ', got ' .. first)
local total = first
for _ = 2, WARM do
  detectionNow = detectionNow + 800 + rand(500)
  local share = cycle()
  assert(share <= warmCap, 'a warm-up cycle never exceeds its share, got ' .. share)
  total = total + share
end
assert(total == TOTAL, 'the warm-up covers every hash exactly once, got ' .. total)
maxPerCycle = 0
for step = 1, 90 do
  detectionNow = detectionNow + 800 + rand(500)
  total = total + cycle()
end
local covered = 0
for i = 1, TOTAL do if lastApplied[i] and detectionNow - lastApplied[i] <= 11500 then covered = covered + 1 end end
local gapBeforeStall, peakBeforeStall = maxGap, maxPerCycle
-- a stall: 40s without a cycle is paid back at the capped rate, over several cycles
detectionNow = detectionNow + 40000
local stall = cycle()
local stallCycles, stallSum = 1, stall
while stallSum < TOTAL * 2 and stallCycles < 20 do
  detectionNow = detectionNow + 800 + rand(500)
  local share = cycle()
  if share > stall then stall = share end
  stallSum = stallSum + share
  stallCycles = stallCycles + 1
end
-- a reset starts a spread pass again: three cycles, every hash once
state.pickupNextCheckAt = 0
detectionNow = detectionNow + 1000
local afterReset, resetSum = cycle(), 0
resetSum = afterReset
for _ = 2, WARM do
  detectionNow = detectionNow + 800 + rand(500)
  local share = cycle()
  if share > afterReset then afterReset = share end
  resetSum = resetSum + share
end
return table.concat({ total, math.floor(gapBeforeStall), peakBeforeStall, covered, stall, afterReset, warmCap, resetSum }, ',')
`;
{
  const [total, maxGap, maxPerCycle, covered, stall, afterReset, warmCap, resetSum] = run(sliceScenario(sliceSource, sliceHelper), "slice").split(",").map(Number);
  // ~99 s of cycles at ~1.05s: every hash about 9.9 times, plus the first full pass
  assert.ok(total >= 305 * 9 && total <= 305 * 11.5, `each hash is re-applied about every 10s (calls ${total})`);
  assert.ok(maxGap <= 11500, `no hash waits much longer than its 10s period (${maxGap}ms)`);
  assert.ok(maxPerCycle <= 305 * 1.4 / 10 + 2, `a cycle does only its share (${maxPerCycle})`);
  assert.equal(covered, 305, "every hash was applied within the last 11.5s");
  assert.equal(warmCap, 102, "three warm-up cycles over 305 hashes");
  assert.ok(stall <= warmCap, `a 40s stall is paid back at the capped rate, not in one cycle (${stall})`);
  assert.ok(afterReset <= warmCap, `a reset spreads its full pass (${afterReset})`);
  assert.equal(resetSum, 305, "a reset still covers every hash within the warm-up");
  for (const [label, mutatedSource, mutatedHelper] of [
    ["the slice forgets to advance the cursor", sliceSource.replace(/if pickupTotal > 0 then state\.pickupCursor = [^\n]*\n/, ""), sliceHelper],
    ["the slice runs twice as fast", sliceSource, sliceHelper.replace("total * elapsedMs / periodMs", "total * elapsedMs * 2 / periodMs")],
    ["a reset applies everything at once", sliceSource.replace("state.pickupWarmupLeft = Trusted.PICKUP_WARMUP_CYCLES", "state.pickupWarmupLeft = 1"), sliceHelper],
    ["a stall is paid back in one cycle", sliceSource.replace("if pickupCount > pickupCap then pickupCount = pickupCap end", ""), sliceHelper],
    ["the warm-up forgets to count what it applied", sliceSource.replace("state.pickupWarmupDone = state.pickupWarmupDone + pickupCount", ""), sliceHelper],
  ]) {
    assert.ok(mutatedSource !== sliceSource || mutatedHelper !== sliceHelper, `mutation did not apply: ${label}`);
    let caught = false;
    try {
      const [mTotal, mGap, mPer, mCovered, mStall, mReset, mCap, mResetSum] = run(sliceScenario(mutatedSource, mutatedHelper), label).split(",").map(Number);
      caught = !(mTotal >= 305 * 9 && mTotal <= 305 * 11.5 && mGap <= 11500 && mCovered === 305 && mStall <= mCap && mReset <= mCap
        && mResetSum === 305 && mPer <= 305 * 1.4 / 10 + 2);
    } catch {
      caught = true;
    }
    assert.ok(caught, `mutation survived: ${label}`);
  }
}

console.log("Weapon baseline helpers: PASS (400 random scans identical to the previous loops, hash cache identical and cheaper, pickup slice keeps the 10s period and spreads resets and stalls, 13 mutations caught)");
