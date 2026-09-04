import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function extract(start, end, from = 0) {
  const first = client.indexOf(start, from);
  const last = client.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `extract production ${start.trim()}`);
  return client.slice(first, last);
}
const native = extract("    local native = LPH_JIT_MAX(function", "\n    -- These side-effect natives");
const ledger = extract("    local strikeLedger, strikeLedgerMutation = (function()", "\n    -- Per-key boolean authorities");
const confirmation = extract("    local function resetStrike(key)", "    local function policyHashName(");
const hash = extract("    local function normalizedWeaponHash(value)", "    local function buildWeaponCatalog()");
const prefix = extract("    threadRuntime.create(function()\n        local weaponOwnershipContext", "                    local state = suite.states");
const ownership = extract("                    local selectedWeapon = native('GetSelectedPedWeapon', 0, ped)", "                    if holding and weapon ~= 0 and weapon ~= -1569615261 then");
const blacklistStart = client.indexOf("                    if holding and weapon ~= 0 and weapon ~= -1569615261 then", client.indexOf(ownership));
const blacklist = extract("                    if holding and weapon ~= 0 and weapon ~= -1569615261 then", "                        local damageType =", blacklistStart);
assert.equal(blacklist.trim(), `if holding and weapon ~= 0 and weapon ~= -1569615261 then
                        local blacklistedWeapon = policyHashName('BlackListedWeapons', weapon)
                        if enabled('WeaponBlacklist') and blacklistedWeapon then
                            report('WeaponBlacklist', 'Blacklisted weapon equipped: ' .. blacklistedWeapon)
                        end`);
const suffix = extract("                end)\n            if not cycleOk or nextWeaponOwnershipContext == nil then", "\n\n    -- Adaptive poll rate.", blacklistStart);

// Execute the real coroutine fence, detection, dispatcher and five private ledgers. Only the
// FiveM native boundary and unrelated worker lanes are fixtures, not a replacement detector.
const vector = `
local cases = 0
local function runtime()
    local sample, clock, co, seeded = nil, 0, nil, false
    local reports, commits, ownershipReads = {}, {}, 0
    local suite = { states = { strikes = {}, strikeTimes = {} } }
    local Trusted = { type = type, tonumber = tonumber, tostring = tostring, math = math,
        string = string, next = next, rawget = rawget, rawset = rawset, pcall = pcall,
        coroutine = coroutine, WailsCoroutines = {} }
    local detectionConfigRevision = 1
    local defaults = { ped = 11, previousPed = 11, actualPed = 11, exists = true,
        holding = true, current = 453432689, selected = 453432689, ownership = 'false',
        armed = true, ambient = true, best = 453432689, object = 0, enabled = true, revision = 1 }
    local protectedDynamicFunctions = {
        GetGameTimer = function() return clock end,
        PlayerPedId = function() return sample.actualPed end,
        DoesEntityExist = function(ped) assert(ped == sample.ped); return sample.exists end,
        GetSelectedPedWeapon = function()
            if sample.selectedMode == 'nil' then return nil end
            return sample.selected
        end,
        IsPedArmed = function() return sample.armed end,
        GetBestPedWeapon = function() return sample.best end,
        IsPlayerFreeForAmbientTask = function() return sample.ambient end,
        GetWeaponObjectFromPed = function() return sample.object end,
    }
    local function getCurrent()
        if sample.currentMode == 'error' then error('current failed') end
        if sample.currentMode == 'nil' then return sample.holding, nil end
        return sample.holding, sample.current
    end
    local function hasWeapon(ped, weapon, unused)
        ownershipReads = ownershipReads + 1
        assert(ped == sample.ped and weapon == sample.current and unused == false)
        if sample.ownership == 'error' then error('ownership failed') end
        if sample.ownership == 'nil' then return nil end
        if sample.ownership == 'false' then return false end
        if sample.ownership == 'zero' then return 0 end
        return sample.ownership
    end
    local function privatePinnedNative(name) return protectedDynamicFunctions[name] end
    local function LPH_JIT_MAX(fn) return fn end
    local function enabled(name)
        if name == 'AntiWeaponSpawner' then return sample.enabled == true end
        if name == 'WeaponBlacklist' then return sample.blacklist == true end
        return true
    end
    local function hasGrant() return false end
    local function report(name, reason)
        reports[#reports + 1] = { name = name, reason = reason, at = clock }
        return true
    end
    local function reportTamper(_, detail) error('unexpected ledger tamper: ' .. detail) end
    local function policyHashName(name, weapon)
        assert(name == 'BlackListedWeapons')
        return sample.blacklist and 'WEAPON_PISTOL' or nil
    end
    ${native}
    ${ledger}
    ${confirmation}
    ${hash}
    local threadRuntime = { create = function(fn, name)
        assert(name == 'legacyMain')
        co = coroutine.create(fn)
        Trusted.WailsCoroutines[co] = true
    end }
    local function waitForGameplayDetection(name, delay)
        assert(name == 'legacyMain' and delay >= 950 and delay <= 1050)
        coroutine.yield()
    end
    local function commitGameplayDetection(name, ok, err)
        assert(name == 'legacyMain')
        commits[#commits + 1] = { ok = ok, err = err }
    end
    ${prefix}
        local state = suite.states
        local ped, previousPed = sample.ped, sample.previousPed
        local playerId, dead, inVehicle = 5, sample.dead == true, sample.inVehicle == true
        if not seeded then confirm('Other', 'other-key', 99, 10000, 'unrelated'); seeded = true end
        if sample.earlyReturn then return end
        if sample.failBefore then error('before ownership') end
        ${ownership}
        ${blacklist}
        end
        if sample.failAfter then error('after ownership') end
    ${suffix}
    assert(coroutine.resume(co))
    local function tick(options)
        sample = setmetatable(options or {}, { __index = defaults })
        clock = clock + 1000
        detectionConfigRevision = sample.revision
        protectedDynamicFunctions.GetCurrentPedWeapon = sample.currentMode ~= 'missing' and getCurrent or nil
        protectedDynamicFunctions.HasPedGotWeapon = sample.ownership ~= 'missing' and hasWeapon or nil
        local ok, err = coroutine.resume(co)
        assert(ok, err)
        assert(suite.states.strikes['other-key'] == 1 and suite.states.strikeTimes['other-key'] == 1000,
            'ownership cleanup must preserve unrelated private strikes and their time')
        cases = cases + 1
    end
    return { tick = tick, reports = reports, commits = commits, states = suite.states,
        reads = function() return ownershipReads end }
end
local function count(r, expected, label)
    assert(#r.reports == expected, label .. ': expected ' .. expected .. ', got ' .. #r.reports)
end
local function reason(r, suffix)
    assert(r.reports[#r.reports].reason:find(suffix, 1, true), r.reports[#r.reports].reason)
end
local r = runtime()
r.tick(); count(r, 0, 'one inconsistent purchase sample')
r.tick({ ownership = true }); count(r, 0, 'inventory catches up after purchase')
assert(r.states.strikes['weapon-state-ownership'] == nil, 'owned sample clears confirmation')
r.tick(); count(r, 0, 'clean sample broke continuity')
r.tick(); count(r, 1, 'two separate contradictory ticks'); reason(r, '#2:')
assert(r.reports[1].at == 4000 and r.states.strikes['weapon-state-ownership'] == nil)
r.tick(); count(r, 1, 'report reset requires another confirmation pair')

r = runtime(); r.tick({ ownership = 'zero' }); r.tick({ ownership = 'zero' })
count(r, 1, 'numeric zero is explicit non-ownership')
for _, ownership in ipairs({ 'nil', 'missing', 'error', true, 1, 2, '0', 'true', {}, function() end }) do
    r = runtime(); r.tick(); r.tick({ ownership = ownership }); r.tick()
    count(r, 0, 'unknown or owned result must break continuity')
    assert(r.states.strikes['weapon-state-ownership'] == 1)
end
for _, currentMode in ipairs({ 'nil', 'missing', 'error' }) do
    r = runtime(); r.tick({ currentMode = currentMode }); r.tick({ currentMode = currentMode })
    count(r, 0, 'current weapon fallback must not create ownership evidence')
    assert(r.reads() == 0 and r.states.strikes['weapon-state-ownership'] == nil)
end
for _, current in ipairs({ false, 0, 2725352035, 453432689.5, -2147483649.0, 4294967296.0,
    math.huge, 0/0, '453432689', {} }) do
    r = runtime(); r.tick({ current = current }); r.tick({ current = current })
    count(r, 0, 'malformed/empty current weapon is not ownership evidence')
    assert(r.reads() == 0)
end

for _, changed in ipairs({ { current = 1593441988 }, { selected = 1593441988 },
    { ped = 12, previousPed = 12, actualPed = 12 }, { revision = 2 } }) do
    r = runtime(); r.tick(); r.tick(changed); count(r, 0, 'changed identity resets first strike')
    r.tick(changed); count(r, 1, 'stable changed identity can confirm')
end
r = runtime()
r.tick({ selected = -1569615261 })
r.tick({ selected = -1569615261, armed = false }); count(r, 0, 'reason #2 to #8 resets')
r.tick({ selected = -1569615261, armed = false }); count(r, 1, 'persistent hidden ownership'); reason(r, '#8:')
r = runtime()
r.tick({ current = -2084633992, selected = -2084633992 })
r.tick({ current = 2210333304.0, selected = 2210333304.0 })
count(r, 1, 'signed and unsigned hashes identify the same weapon')

for _, interruption in ipairs({ { earlyReturn = true }, { failBefore = true }, { enabled = false },
    { currentMode = 'error' }, { ownership = 'nil' }, { previousPed = 9 }, { actualPed = 9 },
    { exists = false }, { selectedMode = 'nil' }, { selected = 0 }, { selected = false }, { selected = '453432689' },
    { selected = 453432689.5 }, { selected = 4294967296.0 }, { dead = true }, { inVehicle = true } }) do
    r = runtime(); r.tick(); r.tick(interruption)
    assert(r.states.strikes['weapon-state-ownership'] == nil, 'interrupted sample clears only ownership')
    r.tick(); count(r, 0, 'interruption broke the confirmation pair')
    r.tick(); count(r, 1, 'two fresh ticks after interruption confirm')
end
r = runtime(); r.tick({ failAfter = true })
assert(r.commits[1].ok == false and r.commits[1].err:find('after ownership', 1, true))
assert(r.states.strikes['weapon-state-ownership'] == nil, 'error after staging clears current context')
r.tick(); count(r, 0, 'failed cycle cannot seed next tick'); r.tick(); count(r, 1, 'fresh pair after error')

for _, legacy in ipairs({
    { options = { current = -1569615261 }, reason = '#1:' },
    { options = { holding = false, current = -1569615261 }, reason = '#3:' },
    { options = { holding = false, current = 0, selected = -1569615261 }, reason = '#4:' },
    { options = { holding = 'true' }, reason = '#7:' },
}) do
    r = runtime(); r.tick(legacy.options); count(r, 1, 'existing contradiction unchanged'); reason(r, legacy.reason)
end
r = runtime()
r.tick({ holding = false, current = -1569615261, armed = false, object = 42 })
count(r, 0, '#5 retains original two-strike confirmation')
r.tick({ holding = false, current = -1569615261, armed = false, object = 42 })
count(r, 1, '#5 still confirms'); reason(r, '#5:')
r = runtime(); r.tick({ enabled = false, blacklist = true, ownership = true })
count(r, 1, 'WeaponBlacklist remains independent and immediate')
assert(r.reports[1].name == 'WeaponBlacklist')
return cases
`;

function execute(source, expectedFailure) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  try {
    const compiled = lauxlib.luaL_loadstring(state, to_luastring(source));
    assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "ownership vector compiles" : to_jsstring(lua.lua_tostring(state, -1)));
    const ran = lua.lua_pcall(state, 0, 1, 0);
    if (expectedFailure) {
      assert.notEqual(ran, lua.LUA_OK, "regression vector must reject the injected bug");
      assert.match(to_jsstring(lua.lua_tostring(state, -1)), expectedFailure);
    } else {
      assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "ownership vector runs" : to_jsstring(lua.lua_tostring(state, -1)));
      return lua.lua_tointeger(state, -1);
    }
  } finally {
    lua.lua_close(state);
  }
}
const ticks = execute(vector);
for (const [original, broken, expectedFailure] of [
  ["confirm('AntiWeaponSpawner', 'weapon-state-ownership', 2, 10000, ownershipReason)",
    "confirm('AntiWeaponSpawner', 'weapon-state-ownership', 1, 10000, ownershipReason)", /one inconsistent purchase sample/],
  ["native('HasPedGotWeapon', nil, ped, currentWeapon, false)",
    "native('HasPedGotWeapon', false, ped, currentWeapon, false)", /unknown or owned result must break continuity/],
  ["if weaponOwnershipContext ~= nextWeaponOwnershipContext then", "if false then", /changed identity resets first strike/],
  ["if not cycleOk or nextWeaponOwnershipContext == nil then", "if false then", /owned sample clears confirmation/],
]) {
  assert.ok(vector.includes(original), `mutation anchor: ${original}`);
  execute(vector.replace(original, broken), expectedFailure);
}
console.log(`Weapon ownership source regressions: PASS (${ticks} worker ticks, 4 rejected mutations; native errors, private strikes, context continuity and unchanged sibling detections)`);
