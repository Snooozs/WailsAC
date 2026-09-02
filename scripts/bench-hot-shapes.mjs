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
-- 4. The owner validator's five-way vote: a per-call table plus a 5x5 nested
--    loop against the allocation-free restatement. Two of these run per fence
--    crossing, and aimBot alone crosses about nine times a second.
----------------------------------------------------------------
local voteA = function() end
local voteB, voteC, voteD, voteE = voteA, voteA, voteA, voteA

local function voteTableLoop(n)
  local acc = 0
  for _ = 1, n do
    local readers = { voteA, voteB, voteC, voteD, voteE }
    local tripletReader, readerVotes = readers[1], 0
    for candidateIndex = 1, 5 do
      local votes = 0
      for comparisonIndex = 1, 5 do
        if readers[comparisonIndex] == readers[candidateIndex] then votes = votes + 1 end
      end
      if votes > readerVotes then
        tripletReader, readerVotes = readers[candidateIndex], votes
      end
    end
    if readerVotes >= 3 then acc = acc + 1 end
  end
  return acc
end

local function ownerMajorityFive(valueA, valueB, valueC, valueD, valueE)
  if valueA == valueB and valueA == valueC and valueA == valueD and valueA == valueE then
    return valueA, 5
  end
  local votesA = (valueA == valueA and 1 or 0) + (valueB == valueA and 1 or 0)
    + (valueC == valueA and 1 or 0) + (valueD == valueA and 1 or 0) + (valueE == valueA and 1 or 0)
  local votesB = (valueA == valueB and 1 or 0) + (valueB == valueB and 1 or 0)
    + (valueC == valueB and 1 or 0) + (valueD == valueB and 1 or 0) + (valueE == valueB and 1 or 0)
  local votesC = (valueA == valueC and 1 or 0) + (valueB == valueC and 1 or 0)
    + (valueC == valueC and 1 or 0) + (valueD == valueC and 1 or 0) + (valueE == valueC and 1 or 0)
  local votesD = (valueA == valueD and 1 or 0) + (valueB == valueD and 1 or 0)
    + (valueC == valueD and 1 or 0) + (valueD == valueD and 1 or 0) + (valueE == valueD and 1 or 0)
  local votesE = (valueA == valueE and 1 or 0) + (valueB == valueE and 1 or 0)
    + (valueC == valueE and 1 or 0) + (valueD == valueE and 1 or 0) + (valueE == valueE and 1 or 0)
  local value, votes = valueA, votesA
  if votesB > votes then value, votes = valueB, votesB end
  if votesC > votes then value, votes = valueC, votesC end
  if votesD > votes then value, votes = valueD, votesD end
  if votesE > votes then value, votes = valueE, votesE end
  return value, votes
end

local function voteAllocationFree(n)
  local acc = 0
  for _ = 1, n do
    local _, readerVotes = ownerMajorityFive(voteA, voteB, voteC, voteD, voteE)
    if readerVotes >= 3 then acc = acc + 1 end
  end
  return acc
end

----------------------------------------------------------------
-- 5. The commit path's roster capture: a fresh snapshot table per worker per
--    commit against reusing one slot per worker name.
----------------------------------------------------------------
local rosterNames = {
  'nativeInvariant', 'vanity', 'legacyLocalGuard', 'executorSampler', 'legacyMain',
  'aimBot', 'luaMenu', 'noClipV1V15', 'noClipLegacy', 'antiPlayerCrasher', 'resourceLiveness',
}
local function rosterFresh(n)
  for _ = 1, n do
    local snapshots = {}
    for i = 1, #rosterNames do
      snapshots[rosterNames[i]] = { pulse = i, committed = i }
    end
  end
end
local rosterPool = {}
for i = 1, #rosterNames do rosterPool[rosterNames[i]] = { pulse = 0, committed = 0 } end
local function rosterPooled(n)
  for _ = 1, n do
    for i = 1, #rosterNames do
      local slot = rosterPool[rosterNames[i]]
      slot.pulse, slot.committed = i, i
    end
  end
end

----------------------------------------------------------------
-- 6. bytesToHex: the per-byte string.format loop against one gsub through a
--    256-entry pair table. The encoding half of the hexToBytes rewrite.
----------------------------------------------------------------
local hexInput = string.rep('\91', 16)
local function hexPerByte(n)
  for _ = 1, n do
    local parts = {}
    for i = 1, #hexInput do
      parts[i] = string.format('%02x', string.byte(hexInput, i))
    end
    local _ = table.concat(parts)
  end
end
local byteToHexPair = {}
for byteValue = 0, 255 do
  byteToHexPair[string.char(byteValue)] = string.format('%02x', byteValue)
end
local function hexGsub(n)
  for _ = 1, n do
    local encoded, replaced = string.gsub(hexInput, '.', byteToHexPair)
    if replaced ~= #hexInput then error('short pass') end
    local _ = encoded
  end
end

----------------------------------------------------------------
-- 7. polyBytesToLimbs: the push closure declared and called once per byte
--    against the inlined packing. One unit is one padded 16-byte block, the
--    Poly1305 inner loop.
----------------------------------------------------------------
local POLY_LIMB_BITS, POLY_NUM_LIMBS = 13, 10
local POLY_LIMB_SIZE = 2 ^ POLY_LIMB_BITS
local polyInput = string.rep('\170', 16)

local function limbsClosure(data, addPadBit)
  local limbs = {}
  for i = 1, POLY_NUM_LIMBS do limbs[i] = 0 end
  local bitBuffer, bitCount, limbIndex = 0, 0, 1
  local function push(value, nbits)
    bitBuffer = bitBuffer + value * (2 ^ bitCount)
    bitCount = bitCount + nbits
    while bitCount >= POLY_LIMB_BITS and limbIndex <= POLY_NUM_LIMBS do
      limbs[limbIndex] = bitBuffer % POLY_LIMB_SIZE
      bitBuffer = math.floor(bitBuffer / POLY_LIMB_SIZE)
      bitCount = bitCount - POLY_LIMB_BITS
      limbIndex = limbIndex + 1
    end
  end
  for i = 1, #data do push(string.byte(data, i), 8) end
  if addPadBit then push(1, 1) end
  if bitCount > 0 and limbIndex <= POLY_NUM_LIMBS then
    limbs[limbIndex] = bitBuffer % POLY_LIMB_SIZE
  end
  return limbs
end

local reusableLimbs = {}
local function limbsInline(limbs, data, first, last, addPadBit)
  local floor, byte = math.floor, string.byte
  local limbSize, limbBits, numLimbs = POLY_LIMB_SIZE, POLY_LIMB_BITS, POLY_NUM_LIMBS
  for i = 1, numLimbs do limbs[i] = 0 end
  local bitBuffer, bitCount, limbIndex = 0, 0, 1
  for i = first, last do
    bitBuffer = bitBuffer + byte(data, i) * (2 ^ bitCount)
    bitCount = bitCount + 8
    while bitCount >= limbBits and limbIndex <= numLimbs do
      limbs[limbIndex] = bitBuffer % limbSize
      bitBuffer = floor(bitBuffer / limbSize)
      bitCount = bitCount - limbBits
      limbIndex = limbIndex + 1
    end
  end
  if addPadBit then
    bitBuffer = bitBuffer + (2 ^ bitCount)
    bitCount = bitCount + 1
    while bitCount >= limbBits and limbIndex <= numLimbs do
      limbs[limbIndex] = bitBuffer % limbSize
      bitBuffer = floor(bitBuffer / limbSize)
      bitCount = bitCount - limbBits
      limbIndex = limbIndex + 1
    end
  end
  if bitCount > 0 and limbIndex <= numLimbs then
    limbs[limbIndex] = bitBuffer % limbSize
  end
  return limbs
end

local function limbsClosureBench(n) for _ = 1, n do limbsClosure(polyInput, true) end end
local function limbsInlineBench(n)
  for _ = 1, n do limbsInline(reusableLimbs, polyInput, 1, 16, true) end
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
report('owner vote: table+5x5 -> allocation free (200k)', voteTableLoop, voteAllocationFree, 200000)
report('roster capture: fresh -> pooled (11 x 100k)', rosterFresh, rosterPooled, 100000)
report('bytesToHex 16B: per-byte loop -> gsub (200k)', hexPerByte, hexGsub, 200000)
report('polyBytesToLimbs: push closure -> inline (200k blk)', limbsClosureBench, limbsInlineBench, 200000)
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
