#!/usr/bin/env node
// legacyMain weapon component sweep in slices (Owner-Freigabe 2026-10-22: lossless performance work).
//
// AntiWeaponComponentModifier read 64 components in one frame every ~10 s (1.7 ms in a Luraph profile, the
// largest single piece of legacyMain). The sweep still starts at the same 10 s gate and visits the same
// components in the same order with the same verdicts, but now spans five consecutive cycles. These vectors
// run the SHIPPED text in a real Lua VM against the previous single-pass code (embedded below):
//   1. random worlds: identical native-call and report sequences, never more than 13 components per cycle,
//   2. a finding still ends the sweep, a disabled switch drops it, a reset restarts it, a stall resumes it,
//   3. the slice arithmetic covers every component exactly once.
// Weakened copies of the shipped text must fail.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8").split("\r\n").join("\n");

const between = (from, to, label) => {
  const first = client.indexOf(from);
  assert.ok(first >= 0, `missing: ${label}`);
  assert.equal(client.indexOf(from, first + 1), -1, `ambiguous: ${label}`);
  const last = client.indexOf(to, first + from.length);
  assert.ok(last > first, `missing end: ${label}`);
  return client.slice(first, last);
};

const helpers = between("Trusted.WEAPON_COMPONENT_SLICES = 5", "Trusted.ExportRegistrations = {}", "slice helper");
const block = between(
  "                    local weaponDamageDue = ",
  "                    if weaponDamageDue then\n                        if enabled('AntiWeaponDamagesModifier') and holding",
  "slice block",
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

// The sweep as it was before the slicing: one pass over all components at the gate.
const referenceSweep = `
    local due = (enabled('AntiWeaponDamagesModifier') or enabled('AntiWeaponComponentModifier'))
        and (state.weaponDamageNextCheckAt == 0
            or (detectionNow - state.weaponDamageNextCheckAt) % 4294967296 < 2147483648)
    if due then
        state.weaponDamageNextCheckAt = (detectionNow + (state.weaponDamageNextCheckAt == 0 and 14500 or 10000)) % 4294967296
        if enabled('AntiWeaponComponentModifier') then
            if Trusted.type(state.weaponComponentHashes) ~= 'table' then
                state.weaponComponentHashes = {}
                for componentIndex = 1, #suite.weaponComponentNames do
                    state.weaponComponentHashes[componentIndex] = native(
                        'GetHashKey', 0, suite.weaponComponentNames[componentIndex]
                    )
                end
            end
            local componentHudStatsFn = privatePinnedNative('GetWeaponComponentHudStats')
            local componentDamageEnabled = enabled('AntiWeaponDamagesModifier')
            for componentIndex = 1, #suite.weaponComponentNames do
                local componentName = suite.weaponComponentNames[componentIndex]
                local componentHash = state.weaponComponentHashes[componentIndex]
                local statsOk, componentExists = Trusted.pcall(
                    componentHudStatsFn,
                    componentHash
                )
                if statsOk and (componentExists == true or componentExists == 1) then
                    local damageModifier = native('GetWeaponComponentDamageModifier', 1.0, componentHash)
                    local accuracyModifier = native('GetWeaponComponentAccuracyModifier', 1.0, componentHash)
                    local rangeDamageModifier = native(
                        'GetWeaponComponentRangeDamageModifier',
                        1.0,
                        componentHash
                    )
                    local rangeModifier = native('GetWeaponComponentRangeModifier', 1.0, componentHash)
                    if componentDamageEnabled and damageModifier > 1.1 then
                        report('AntiWeaponDamagesModifier', Trusted.string.format(
                            'Weapon component %s damage modifier %.2f exceeded 1.10',
                            componentName,
                            damageModifier
                        ))
                        break
                    elseif accuracyModifier > 1.2 or rangeDamageModifier > 1.0
                        or rangeModifier > 1.0
                    then
                        report('AntiWeaponComponentModifier', Trusted.string.format(
                            'Weapon component %s modifiers accuracy=%.2f rangeDamage=%.2f range=%.2f',
                            componentName,
                            accuracyModifier,
                            rangeDamageModifier,
                            rangeModifier
                        ))
                        break
                    end
                end
            end
        end
    end
    return due
`;

const luaScript = (shippedBlock, shippedHelpers) => `
local Trusted = { math = math, pcall = pcall, type = type, string = string, PROFILER_SCOPES = false }
LPH_ATTRIBUTES = function() end
VM = function() end
NONE = false
${shippedHelpers}

local TOTAL = 64
local names = {}
for i = 1, TOTAL do names[i] = 'COMP_' .. i end

local seed = 1
local function rand(n)
  seed = (seed * 1103515245 + 12345) % 2147483648
  return (seed // 65536) % n
end

local function newWorld(badRate, forced)
  local world = { exists = {}, damage = {}, accuracy = {}, rangeDamage = {}, range = {}, statsFail = {} }
  for i = 1, TOTAL do
    local hash = 5000 + i
    world.exists[hash] = rand(10) < 4 and (rand(2) == 0 and true or 1) or false
    world.damage[hash] = badRate > 0 and rand(badRate) == 0 and 1.5 or 1.0
    world.accuracy[hash] = badRate > 0 and rand(badRate) == 0 and 1.5 or 1.0
    world.rangeDamage[hash] = badRate > 0 and rand(badRate * 2) == 0 and 1.5 or 1.0
    world.range[hash] = badRate > 0 and rand(badRate * 2) == 0 and 1.5 or 1.0
    world.statsFail[hash] = rand(40) == 0
  end
  if forced then
    local hash = 5000 + forced
    world.exists[hash] = true
    world.statsFail[hash] = false
    world.accuracy[hash] = 1.5
  end
  return world
end

local function makeEnv(world, enabledNames)
  local env = { log = {}, state = { weaponDamageNextCheckAt = 0 }, enabledNames = enabledNames, world = world }
  local log = env.log
  env.suite = { weaponComponentNames = names }
  env.enabled = function(name) return env.enabledNames[name] == true end
  env.native = function(name, fallback, a)
    if name == 'GetHashKey' then
      log[#log + 1] = 'GK:' .. tostring(a)
      return 5000 + tonumber(string.match(a, '%d+'))
    end
    local hash = a
    if name == 'GetWeaponComponentDamageModifier' then log[#log + 1] = 'D:' .. hash; return world.damage[hash] end
    if name == 'GetWeaponComponentAccuracyModifier' then log[#log + 1] = 'A:' .. hash; return world.accuracy[hash] end
    if name == 'GetWeaponComponentRangeDamageModifier' then log[#log + 1] = 'RD:' .. hash; return world.rangeDamage[hash] end
    if name == 'GetWeaponComponentRangeModifier' then log[#log + 1] = 'R:' .. hash; return world.range[hash] end
    error('unexpected native ' .. tostring(name))
  end
  env.privatePinnedNative = function(name)
    assert(name == 'GetWeaponComponentHudStats', 'unexpected pinned native ' .. tostring(name))
    return function(hash)
      log[#log + 1] = 'H:' .. hash
      if world.statsFail[hash] then error('hud stats failed') end
      return world.exists[hash]
    end
  end
  env.report = function(kind, message) log[#log + 1] = 'REPORT:' .. kind .. ':' .. message end
  env.legacySection = function() end
  return env
end

local function makeShipped(env)
  local state, enabled, native, privatePinnedNative = env.state, env.enabled, env.native, env.privatePinnedNative
  local suite, report, legacySection = env.suite, env.report, env.legacySection
  return function(detectionNow)
${shippedBlock}
    return weaponDamageDue
  end
end

local function makeReference(env)
  local state, enabled, native, privatePinnedNative = env.state, env.enabled, env.native, env.privatePinnedNative
  local suite, report = env.suite, env.report
  return function(detectionNow)
${referenceSweep}
  end
end

local function hudCalls(log, from, to)
  local n = 0
  for i = from, to do if string.sub(log[i], 1, 2) == 'H:' then n = n + 1 end end
  return n
end

local function firstHud(log, from, to)
  for i = from, to do if string.sub(log[i], 1, 2) == 'H:' then return tonumber(string.sub(log[i], 3)) end end
  return nil
end

-- Drives one implementation for a number of cycles; after the last cycle the gate is parked in the future
-- so a sweep that is still in progress finishes without a new one starting.
local function drive(maker, world, enabledNames, cycles, driverSeed)
  seed = driverSeed
  local env = makeEnv(world, enabledNames)
  local fn = maker(env)
  local now, maxPerCycle = 100000, 0
  for _ = 1, cycles do
    local before = #env.log
    fn(now)
    local calls = hudCalls(env.log, before + 1, #env.log)
    if calls > maxPerCycle then maxPerCycle = calls end
    now = now + 950 + rand(101)
  end
  env.state.weaponDamageNextCheckAt = (now + 1000000000) % 4294967296
  for _ = 1, 8 do
    local before = #env.log
    fn(now)
    local calls = hudCalls(env.log, before + 1, #env.log)
    if calls > maxPerCycle then maxPerCycle = calls end
    now = now + 1000
  end
  return env, maxPerCycle
end

-- 1. Random worlds: the sliced sweep produces exactly the old sequence of reads and reports.
local identical, withFinding, sweepsSeen = 0, 0, 0
for scenario = 1, 240 do
  local badRate = ({ 0, 0, 400, 150, 60 })[scenario % 5 + 1]
  local world = newWorld(badRate)
  local enabledNames = scenario % 2 == 0
    and { AntiWeaponComponentModifier = true }
    or { AntiWeaponComponentModifier = true, AntiWeaponDamagesModifier = true }
  if scenario % 7 == 0 then world.damage[5000 + 3 + scenario % 50] = 1.5 end
  local ref = drive(makeReference, world, enabledNames, 66, scenario)
  local shipped, maxPerCycle = drive(makeShipped, world, enabledNames, 66, scenario)
  local a, b = table.concat(ref.log, '|'), table.concat(shipped.log, '|')
  if a ~= b then
    error('scenario ' .. scenario .. ' differs:\\nref     ' .. string.sub(a, 1, 400) .. '\\nshipped ' .. string.sub(b, 1, 400))
  end
  assert(maxPerCycle <= 13, 'scenario ' .. scenario .. ' read ' .. maxPerCycle .. ' components in one cycle')
  assert(#ref.log > 0, 'scenario produced no reads')
  identical = identical + 1
  for _, entry in ipairs(ref.log) do
    if string.sub(entry, 1, 7) == 'REPORT:' then withFinding = withFinding + 1; break end
  end
  for _, entry in ipairs(ref.log) do if entry == 'GK:COMP_1' or string.sub(entry, 1, 7) == 'H:5001' then sweepsSeen = sweepsSeen + 1 end end
end
assert(identical == 240 and withFinding >= 20 and withFinding <= 200, 'scenario mix: ' .. withFinding .. ' with findings')

-- 2a. A finding ends the sweep: nothing after the flagged component is read until the next gate.
do
  local world = newWorld(0, 20)
  local env = makeEnv(world, { AntiWeaponComponentModifier = true, AntiWeaponDamagesModifier = true })
  local fn = makeShipped(env)
  local now = 100000
  local perCycle = {}
  for cycle = 1, 6 do
    local before = #env.log
    fn(now)
    perCycle[cycle] = { from = before + 1, to = #env.log }
    now = now + 1000
  end
  local reports = 0
  for _, entry in ipairs(env.log) do if string.sub(entry, 1, 7) == 'REPORT:' then reports = reports + 1 end end
  assert(reports == 1, 'one report for the flagged component, got ' .. reports)
  local lastHud
  for index = 1, #env.log do if string.sub(env.log[index], 1, 2) == 'H:' then lastHud = tonumber(string.sub(env.log[index], 3)) end end
  assert(lastHud == 5020, 'sweep must stop at the flagged component, last read ' .. tostring(lastHud))
  assert(env.state.weaponComponentCursor == nil, 'cursor cleared by the finding')
  assert(hudCalls(env.log, perCycle[5].from, perCycle[6].to) == 0, 'no reads after the finding until the next gate')
end

-- 2b. Switching the detection off drops the sweep; switching it on again waits for the next gate.
do
  local world = newWorld(0)
  local enabledNames = { AntiWeaponComponentModifier = true, AntiWeaponDamagesModifier = true }
  local env = makeEnv(world, enabledNames)
  local fn = makeShipped(env)
  local now = 100000
  fn(now); now = now + 1000
  fn(now); now = now + 1000
  assert(env.state.weaponComponentCursor == 27, 'two slices done, cursor at 27, got ' .. tostring(env.state.weaponComponentCursor))
  enabledNames.AntiWeaponComponentModifier = nil
  local before = #env.log
  fn(now); now = now + 1000
  assert(#env.log == before, 'a disabled detection reads nothing')
  assert(env.state.weaponComponentCursor == nil, 'a disabled detection drops the sweep')
  enabledNames.AntiWeaponComponentModifier = true
  before = #env.log
  fn(now); now = now + 1000
  assert(hudCalls(env.log, before + 1, #env.log) == 0, 'no sweep until the next gate after re-enabling')
end

-- 2c. A policy or ped reset restarts the sweep from the first component in the next cycle.
do
  local world = newWorld(0)
  local env = makeEnv(world, { AntiWeaponComponentModifier = true })
  local fn = makeShipped(env)
  local now = 100000
  fn(now); now = now + 1000
  fn(now); now = now + 1000
  env.state.weaponComponentCursor = nil
  env.state.weaponDamageNextCheckAt = 0
  local before = #env.log
  fn(now)
  assert(firstHud(env.log, before + 1, #env.log) == 5001, 'restart from component 1 after a reset')
end

-- 2d. A stall that lets the gate fire again mid-sweep resumes instead of restarting: nothing is read twice.
do
  local world = newWorld(0)
  local env = makeEnv(world, { AntiWeaponComponentModifier = true })
  local fn = makeShipped(env)
  local now = 100000
  fn(now)
  now = now + 25000
  local before = #env.log
  fn(now)
  assert(firstHud(env.log, before + 1, #env.log) == 5014, 'resume at the next slice after a stall')
  for _ = 1, 4 do now = now + 1000; fn(now) end
  local seen = {}
  local firstSweepEnd = nil
  for index = 1, #env.log do
    local entry = env.log[index]
    if string.sub(entry, 1, 2) == 'H:' then
      local hash = tonumber(string.sub(entry, 3))
      assert(not seen[hash], 'component ' .. hash .. ' read twice in one sweep')
      seen[hash] = true
    end
  end
  local count = 0
  for _ in pairs(seen) do count = count + 1 end
  assert(count == 64, 'every component read exactly once, got ' .. count)
end

-- 3. Slice arithmetic: for every list size the slices partition 1..total in at most five steps.
for total = 0, 200 do
  local cursor, covered, steps, expected = 1, 0, 0, 1
  while cursor ~= nil do
    local last = Trusted.weaponComponentSliceEnd(cursor, total)
    assert(last >= cursor - 1 and last <= total, 'slice end out of range for total ' .. total)
    assert(last - cursor + 1 <= math.ceil(total / 5), 'slice too large for total ' .. total)
    for _ = cursor, last do covered = covered + 1; assert(expected <= total); expected = expected + 1 end
    steps = steps + 1
    cursor = last < total and last + 1 or nil
    assert(steps <= 5, 'more than five slices for total ' .. total)
  end
  assert(covered == total, 'slices cover ' .. covered .. ' of ' .. total)
end
`;

assert.equal(runLua(luaScript(block, helpers), "shipped"), null);

const mutations = [
  ["a finding no longer ends the sweep", (b) => b.split("state.weaponComponentCursor = nil\n                                        break").join("break"), "block"],
  ["the last component of a slice is read twice", (b) => b.replace("componentLast + 1 or nil", "componentLast or nil"), "block"],
  ["a stalled gate restarts the sweep", (b) => b.replace("if state.weaponComponentCursor == nil and enabled('AntiWeaponComponentModifier') then", "if enabled('AntiWeaponComponentModifier') then"), "block"],
  ["a disabled switch keeps the sweep", (b) => b.replace("                        else\n                            state.weaponComponentCursor = nil\n                        end", "                        end"), "block"],
  ["every slice starts at the first component", (b) => b.replace("for componentIndex = componentFirst, componentLast do", "for componentIndex = 1, componentLast do"), "block"],
  ["the damage gate is always on", (b) => b.replace("local componentDamageEnabled = enabled('AntiWeaponDamagesModifier')", "local componentDamageEnabled = true"), "block"],
  ["slices walk backwards", (b) => b.replace("for componentIndex = componentFirst, componentLast do", "for componentIndex = componentLast, componentFirst, -1 do"), "block"],
  ["the sweep never advances", (b) => b.replace("state.weaponComponentCursor = componentLast < componentTotal and componentLast + 1 or nil", "state.weaponComponentCursor = componentFirst"), "block"],
  ["one slice covers everything", (h) => h.replace("Trusted.WEAPON_COMPONENT_SLICES = 5", "Trusted.WEAPON_COMPONENT_SLICES = 1"), "helpers"],
  ["slices are too small to finish", (h) => h.replace("Trusted.WEAPON_COMPONENT_SLICES = 5", "Trusted.WEAPON_COMPONENT_SLICES = 9"), "helpers"],
  ["the slice end ignores the list size", (h) => h.replace("return last < total and last or total", "return last"), "helpers"],
];

for (const [label, mutate, target] of mutations) {
  const mutatedBlock = target === "block" ? mutate(block) : block;
  const mutatedHelpers = target === "helpers" ? mutate(helpers) : helpers;
  assert.notEqual(target === "block" ? mutatedBlock : mutatedHelpers, target === "block" ? block : helpers, `mutation did not apply: ${label}`);
  const message = runLua(luaScript(mutatedBlock, mutatedHelpers), label);
  assert.notEqual(message, null, `mutation survived: ${label}`);
}

// Wiring: the profiler scope stays around each slice, the reset clears the cursor, and the old single-pass loop is gone.
assert.match(client, /state\.weaponDamageNextCheckAt = 0\n\s+state\.weaponComponentCursor = nil/);
assert.doesNotMatch(block, /for componentIndex = 1, #suite\.weaponComponentNames do\n\s+local componentName/);
assert.match(block, /Trusted\.profilerScopeBegin\('legacy:weaponComponents'\)[\s\S]*Trusted\.profilerScopeEnd\(\)/);
assert.match(helpers, /LPH_ATTRIBUTES\(VM\(NONE\)\)/);

console.log(`Weapon component slices: PASS (240 random worlds identical to the single pass, <= 13 components per cycle, finding/disable/reset/stall cases, ${mutations.length} mutations caught)`);
