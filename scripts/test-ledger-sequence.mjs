#!/usr/bin/env node
// The protected-event ledger's validateSequence walks the record and retirement journals on every
// native-exec watchdog pass. It stops at the highest slot that can hold anything instead of always
// at 512. This runs the shipped function and the full-512 reference side by side on intact and
// tampered journals (gaps, stray and duplicate reverse entries, numeric keys beyond the count,
// forward repairs that write a numeric key further up, missing seals, wrong counts) and requires the
// same return values and the same table afterwards, repairs included.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib } from "fengari";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const client = fs.readFileSync(path.join(HERE, "../Wails/stuff/client/client.lua"), "utf8");

const start = client.indexOf("    local validateSequence = function(sequence, seal, expectedCount, bidirectional) LPH_ATTRIBUTES(VM(NONE))");
const end = client.indexOf("    local function compactRetiredRecords()", start);
assert.ok(start >= 0 && end > start, "validateSequence not found");
const shipped = client.slice(start, end);

// The walk as it was before the bound: every slot 1..512.
const reference = `
    local referenceValidateSequence = function(sequence, seal, expectedCount, bidirectional)
        local intact = sequence[seal] == seal
        if not intact then sequence[seal] = seal end
        local reverseByIndex = {}
        if bidirectional then
            for key, value in Trusted.next, sequence do
                if Trusted.type(key) == 'function'
                    and Trusted.type(value) == 'number'
                    and value == Trusted.math.floor(value)
                    and value >= 1 and value <= 512
                then
                    if reverseByIndex[value] and reverseByIndex[value] ~= key then
                        intact = false
                    else
                        reverseByIndex[value] = key
                    end
                elseif key ~= seal and Trusted.type(key) ~= 'number' then
                    intact = false
                end
            end
        end
        local highest = 0
        local sawGap = false
        for index = 1, 512 do
            local current = Trusted.rawget(sequence, index)
            local reverse = bidirectional and reverseByIndex[index] or nil
            if reverse and current ~= reverse then
                Trusted.rawset(sequence, index, reverse)
                current = reverse
                intact = false
            elseif bidirectional and current and reverse == nil then
                Trusted.rawset(sequence, current, index)
                intact = false
            end
            if current == nil then
                if index <= expectedCount then intact = false end
                sawGap = true
            else
                if bidirectional and Trusted.type(current) ~= 'function' then intact = false end
                if sawGap then intact = false end
                highest = index
            end
        end
        if highest ~= expectedCount then intact = false end
        return highest, intact
    end
`;

const script = `
local Trusted = { next = next, type = type, rawget = rawget, rawset = rawset, math = math }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
${shipped}
${reference}

local seed = 20261002
local function random(n)
    seed = (seed * 1103515245 + 12345) % 2147483648
    if n < 1 then n = 1 end
    return math.floor(seed / 65536) % n + 1
end

local pool = {}
local poolId = {}
for i = 1, 600 do
    local fn = function() return i end
    pool[i] = fn
    poolId[fn] = i
end
local sealA, sealB = {}, {}

local function describe(value)
    local kind = type(value)
    if kind == 'function' then return 'f' .. tostring(poolId[value]) end
    if value == sealA then return 'sealA' end
    if value == sealB then return 'sealB' end
    if kind == 'number' then return (math.type(value) or 'n') .. ':' .. string.format('%.17g', value) end
    return kind .. ':' .. tostring(value)
end

local function snapshot(t)
    local rows = {}
    for k, v in next, t do rows[#rows + 1] = describe(k) .. '=' .. describe(v) end
    table.sort(rows)
    return table.concat(rows, ',')
end

local mutations = {
    function(t, n) t[random(n + 2)] = nil end,
    function(t, n) local i = random(n) t[pool[i]] = nil end,
    function(t, n) local i, j = random(n), random(n) t[i], t[j] = t[j], t[i] end,
    function(t, n) local i = random(n) t[pool[i]] = random(n) end,
    function(t, n) t[n + random(40)] = pool[300 + random(200)] end,
    function(t, n) t[n + random(40)] = n + random(400) end,
    function(t, n) t[random(n)] = n + random(400) end,
    function(t, n) t[random(n)] = random(n) end,
    function(t, n) t[random(n)] = 600 + random(50) end,
    function(t, n) t[500 + random(30)] = pool[random(600)] end,
    function(t, n) t[n + 0.5] = pool[random(600)] end,
    function(t, n) t[-random(5)] = pool[random(600)] end,
    function(t, n) t['extra' .. random(5)] = true end,
    function(t, n) t[pool[400 + random(100)]] = n + random(400) end,
    function(t, n) t[pool[400 + random(100)]] = 400 + random(150) end,
    function(t, n) t[pool[random(n)]] = 1.5 end,
    function(t, n) t[sealA] = nil end,
    function(t, n) t[sealA] = sealB end,
    function(t, n) t[random(n)] = 'text' end,
    function(t, n) t[random(n)] = sealB end,
}

local function build(n, mutationCount)
    local t = {}
    for i = 1, n do
        t[i] = pool[i]
        t[pool[i]] = i
    end
    t[sealA] = sealA
    for _ = 1, mutationCount do mutations[random(#mutations)](t, n) end
    return t
end

local function copy(t)
    local c = {}
    for k, v in next, t do c[k] = v end
    return c
end

local cases, tampered = 0, 0
for round = 1, 6000 do
    local n = random(130) - 1
    if round % 50 == 0 then n = 512 end
    if round % 51 == 0 then n = 480 + random(32) end
    local mutationCount = round % 4 == 0 and 0 or random(5)
    local base = build(n, mutationCount)
    local counts = { n, n, n - 1, n + 1, n + random(20), 0, 512, 600 }
    local expected = counts[random(#counts)]
    for _, bidirectional in ipairs({ true, false }) do
        local a, b = copy(base), copy(base)
        local okA, highestA, intactA = pcall(validateSequence, a, sealA, expected, bidirectional)
        local okB, highestB, intactB = pcall(referenceValidateSequence, b, sealA, expected, bidirectional)
        assert(okA == okB, 'error parity, round ' .. round)
        if okA then
            assert(highestA == highestB, 'highest differs, round ' .. round .. ': ' .. tostring(highestA) .. ' vs ' .. tostring(highestB))
            assert(intactA == intactB, 'intact differs, round ' .. round)
            assert(snapshot(a) == snapshot(b), 'repairs differ, round ' .. round)
            if intactA == false then tampered = tampered + 1 end
        end
        cases = cases + 1
    end
end
assert(tampered > 1000, 'too few tampered journals were exercised')
return tostring(cases) .. ':' .. tostring(tampered)
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
if (lauxlib.luaL_dostring(L, Buffer.from(script, "utf8")) !== lua.LUA_OK) {
  throw new Error("Lua execution failed: " + lua.lua_tojsstring(L, -1));
}
const [cases, tampered] = lua.lua_tojsstring(L, -1).split(":");
assert.ok(shipped.includes("while index < bound do"), "the shipped walk is the bounded one");
console.log(`Ledger validateSequence bound matches the full 512-slot walk: PASS (${cases} cases, ${tampered} tampered)`);
