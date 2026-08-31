import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

// A/B shapes of the changes whose in-game effect could not be measured. Absolute numbers from
// fengari mean nothing; the ratio between two shapes run in the same VM is the point.
const script = String.raw`
local clock = os.clock

local function bench(fn, iterations)
  local best = math.huge
  for _ = 1, 3 do
    local started = clock()
    fn(iterations)
    local took = clock() - started
    if took < best then best = took end
  end
  return best
end

----------------------------------------------------------------
-- 1. native() helper vs a hoisted reference, the shape used in the ped,
--    resource and weapon-inventory loops.
----------------------------------------------------------------
local protectedDynamicFunctions = {}
local function targetNative(a) return a end
protectedDynamicFunctions.IsPedAPlayer = targetNative

local function privatePinnedNative(name)
  local fn = protectedDynamicFunctions[name]
  if type(fn) ~= 'function' then return nil end
  return fn
end

local function nativeHelper(name, fallback, ...)
  local fn = privatePinnedNative(name)
  if fn == nil then return fallback end
  local ok, value = pcall(fn, ...)
  if not ok then return fallback end
  return value
end

local perIteration = function(n)
  local acc = 0
  for i = 1, n do acc = acc + (nativeHelper('IsPedAPlayer', 0, i) or 0) end
  return acc
end

local hoisted = function(n)
  local fn = privatePinnedNative('IsPedAPlayer')
  local acc = 0
  for i = 1, n do
    local ok, v = pcall(fn, i)
    acc = acc + ((ok and v) or 0)
  end
  return acc
end

----------------------------------------------------------------
-- 2. Authority prologue per key vs once per batch, the weapon clear.
----------------------------------------------------------------
local mapA, mapB, mapC, mapD, mapE = {}, {}, {}, {}, {}
local mirror = {}
local state = { allowedWeapons = mirror }
local capability = function() end

local function verifyContainers(st)
  local intact = type(mapA) == 'table' and type(mapB) == 'table' and type(mapC) == 'table'
    and type(mapD) == 'table' and type(mapE) == 'table'
  if type(mapA) ~= 'table' then mapA = {} end
  if type(mapB) ~= 'table' then mapB = {} end
  if type(mapC) ~= 'table' then mapC = {} end
  if type(mapD) ~= 'table' then mapD = {} end
  if type(mapE) ~= 'table' then mapE = {} end
  local mirrorIntact = rawget(st, 'allowedWeapons') == mirror
  if not mirrorIntact then rawset(st, 'allowedWeapons', mirror) end
  return intact, mirrorIntact
end

local function gateOperation(op, provided)
  if op == 'contains' then return true end
  if provided ~= capability then return false end
  return true
end

local function applyKey(op, key, containersIntact, mirrorIdentityIntact)
  local valid = type(key) == 'number' and key == key and key == math.floor(key)
    and key >= 0 and key <= 4294967295
  if not valid then return false, false end
  local rawA, rawB, rawC = rawget(mapA, key), rawget(mapB, key), rawget(mapC, key)
  local rawD, rawE = rawget(mapD, key), rawget(mapE, key)
  local votes = (rawA == true and 1 or 0) + (rawB == true and 1 or 0) + (rawC == true and 1 or 0)
    + (rawD == true and 1 or 0) + (rawE == true and 1 or 0)
  local present = votes >= 3
  local expected = present and true or nil
  local privateIntact = rawA == expected and rawB == expected and rawC == expected
    and rawD == expected and rawE == expected
  local mirrorIntact = rawget(mirror, key) == expected
  if expected == nil and privateIntact and mirrorIntact then
    return true, containersIntact and mirrorIdentityIntact
  end
  rawset(mapA, key, expected) rawset(mapB, key, expected) rawset(mapC, key, expected)
  rawset(mapD, key, expected) rawset(mapE, key, expected) rawset(mirror, key, expected)
  return true, containersIntact and mirrorIdentityIntact and privateIntact and mirrorIntact
end

local function accessSingle(op, st, key, provided)
  if not gateOperation(op, provided) then return false, false end
  local a, b = verifyContainers(st)
  return applyKey(op, key, a, b)
end

local function accessBatch(op, st, keys, provided)
  if not gateOperation(op, provided) then return false, false end
  local a, b = verifyContainers(st)
  local intact = true
  for i = 1, #keys do
    local _, keyIntact = applyKey(op, keys[i], a, b)
    if keyIntact ~= true then intact = false end
  end
  return true, intact
end

local weaponKeys = {}
for i = 1, 115 do weaponKeys[i] = 1000 + i end

local perKeyClear = function(n)
  for _ = 1, n do
    for i = 1, #weaponKeys do accessSingle('remove', state, weaponKeys[i], capability) end
  end
end
local batchClear = function(n)
  for _ = 1, n do accessBatch('remove', state, weaponKeys, capability) end
end


----------------------------------------------------------------
-- 3. Capsule constructor declared per call vs shared, the fence's
--    materializeCycle. One crossing declares it once and calls it three
--    times, so that is what a single unit of work here is.
----------------------------------------------------------------
local sinkA, sinkB, sinkC = {}, {}, {}

local sharedMaterialize = function(nameValue, threadValue, callerValue, generationValue)
  return function() return nameValue, threadValue, callerValue, generationValue end
end

local function crossingShared(n)
  for i = 1, n do
    sinkA[1] = sharedMaterialize('aimBot', false, crossingShared, i)
    sinkB[1] = sharedMaterialize('aimBot', false, crossingShared, i)
    sinkC[1] = sharedMaterialize('aimBot', false, crossingShared, i)
  end
end

local function crossingPerCall(n)
  for i = 1, n do
    local materialize = function(nameValue, threadValue, callerValue, generationValue)
      return function() return nameValue, threadValue, callerValue, generationValue end
    end
    sinkA[1] = materialize('aimBot', false, crossingPerCall, i)
    sinkB[1] = materialize('aimBot', false, crossingPerCall, i)
    sinkC[1] = materialize('aimBot', false, crossingPerCall, i)
  end
end
----------------------------------------------------------------
local results = {}
local function report(label, slow, fast, iterations)
  local a = bench(slow, iterations)
  local b = bench(fast, iterations)
  results[#results + 1] = string.format('%-46s %7.1f  ->%7.1f  = %4.2fx',
    label, a * 1000, b * 1000, a / b)
end

report('native() per iteration -> hoisted (200k)', perIteration, hoisted, 200000)
report('authority per key -> one batch (115 keys x2k)', perKeyClear, batchClear, 2000)
report('capsule per call -> shared (3x per crossing, 200k)', crossingPerCall, crossingShared, 200000)
return table.concat(results, '\n')
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
if (lauxlib.luaL_dostring(L, to_luastring(script)) !== lua.LUA_OK) {
  console.log("ERR " + lua.lua_tojsstring(L, -1));
  process.exit(1);
}
console.log("Shape                                            vorher ->  nachher   Faktor");
console.log(to_jsstring(lua.lua_tostring(L, -1)));
