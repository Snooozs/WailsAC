// Lean self-protection fences (client.lua), run from the shipped source in a real Lua VM.
//
// Owner decision 2026-10-01: self-protection detects and bans, it no longer repairs. The gameplay
// cycle fence keeps one private record per worker instead of three majority-voted copies, and the
// legacy authority fence chain compares every guarded local against a value captured once at
// construction instead of re-electing it from three readers on every crossing. This file pins what
// that model must still guarantee:
//
//   1. A clean client never produces a finding (no false positive is possible on the hot path).
//   2. Every swapped cell is named in a finding, the crossing fails closed, and nothing is repaired.
//   3. Liveness cannot be manufactured: foreign coroutines, direct/replayed commits and double waits
//      are rejected without moving any pulse.
//   4. The aggregate gameplay pulse advances on exactly the same crossings as the ungated reference
//      (every worker advanced since the last step, antiPlayerCrasher in the quorum but never reset).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");

function between(start, end, from = 0) {
  const first = client.indexOf(start, from);
  assert.ok(first >= 0, `missing block start: ${start}`);
  const last = client.indexOf(end, first + start.length);
  assert.ok(last > first, `missing block end after ${start}: ${end}`);
  return client.slice(first, last);
}
const MIRROR_TAIL = "    nativeSnapshot.__wailsLegacyDetectionAuthorityFence =\n        privateInternalApis.LegacyDetectionAuthorityFence\n";
function fenceLayer(start) {
  const body = between(start, MIRROR_TAIL);
  return body + MIRROR_TAIL;
}

const cycleBlock = between(
  "local waitForGameplayDetection, commitGameplayDetection = (function() LPH_ATTRIBUTES(PRESET(FAST))",
  "updatePublicNativeEntry('Wait', Trusted.PublicSurface.deny)",
);
const legacyFence = fenceLayer("    privateInternalApis.LegacyDetectionAuthorityFence = (function(guard)");
const lateFence = fenceLayer(
  "    privateInternalApis.LegacyDetectionAuthorityFence = (function(\n        baseFence, expectedGameEvent, expectedDestroyedVehicle",
);
const noClipFence = fenceLayer(
  "    privateInternalApis.LegacyDetectionAuthorityFence = (function(\n        baseFence, expectedEnabled, expectedNative, expectedStrike, expectedReset, expectedMovement",
);
const eventFence = between(
  "        local authorityFence = Trusted.rawget(privateInternalApis, 'LegacyDetectionAuthorityFence')\n        if authorityFence ~= nil then",
  "        local runningThread = Trusted.coroutine.running and Trusted.coroutine.running() or nil\n        local previousLease = runningThread and Trusted.WailsCoroutines[runningThread] or nil\n        if runningThread then Trusted.WailsCoroutines[runningThread] = true end\n        local results = Trusted.table.pack(Trusted.pcall(trustedCallback, ...))",
);

// Structural guarantees the behaviour below depends on.
assert.doesNotMatch(cycleBlock, /MajorityFive|readTriplet|readProgress|progressA|ownersA|pendingA/,
  "the cycle fence must not reintroduce triplicated state or majority votes");
assert.doesNotMatch(legacyFence + lateFence + noClipFence, /readerA|MajorityFive|baseA,/,
  "the authority fences must not reintroduce reader copies or votes");
for (const block of [legacyFence, lateFence, noClipFence]) {
  // Detect, never repair: no guarded local is ever assigned inside a fence body.
  assert.doesNotMatch(block, /^\s+(suite|enabled|report|native|handleLegacyGameEvent|legacyNcEnabled|legacyNcNative)\s*=\s*(?!=)/m,
    "a fence must not assign (repair) a guarded local");
  assert.match(block, /return function\(context\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/, "fence bodies stay JIT_MAX inside the VM");
  assert.doesNotMatch(block, /VM\(NONE\)/);
}
assert.doesNotMatch(cycleBlock, /VM\(NONE\)/);

// The literal roster must stay the fixed thirteen, and the commit sweep the same twelve.
const ROSTER = [
  "nativeInvariant", "vanity", "legacyLocalGuard", "executorSampler", "legacyMain", "aimBot",
  "luaMenu", "noClipV1V15", "noClipLegacy", "antiPlayerCrasher", "resourceLiveness", "freeCam",
  "internalCheat",
];
const walked = [...between("    local function rosterAdvanced()", "    local function commitRoster()")
  .matchAll(/advanced\('([A-Za-z0-9]+)'\)/g)].map((m) => m[1]);
assert.deepEqual(walked, ROSTER, "the walked roster must stay these literal names, in order");
const reset = [...between("    local function commitRoster()", "    local function commitFn(")
  .matchAll(/commit\('([A-Za-z0-9]+)'\)/g)].map((m) => m[1]);
assert.deepEqual(reset, ROSTER.filter((n) => n !== "antiPlayerCrasher"),
  "the commit sweep resets every roster worker except antiPlayerCrasher");
assert.match(cycleBlock, /if advancedWorkers >= 13 then/, "the walk is due once all thirteen advanced");

function runVector(name, source) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadstring(L, to_luastring(source));
  assert.equal(status, lua.LUA_OK, `${name} compiles: ${status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1))}`);
  const ran = lua.lua_pcall(L, 0, 1, 0);
  assert.equal(ran, lua.LUA_OK, `${name}: ${ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1))}`);
  const result = to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return result;
}

const prelude = `
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local findings, scriptErrors = {}, {}
local function reportTamper(context, detail) findings[#findings + 1] = context .. ':' .. tostring(detail) end
local function reportScriptError(label) scriptErrors[#scriptErrors + 1] = label end
local function readClientTimer() return 0 end
local securityThreadPulses = { gameplayWorkers = {}, gameplayThread = 0 }
local threadRuntime = {}
local privateInternalApis, trustedDebugReferenceBaseline, nativeSnapshot = {}, {}, {}
local Trusted = {
  type = type, tostring = tostring, rawget = rawget, rawset = rawset, pcall = pcall, error = error,
  next = next, math = math,
  debug = { getinfo = debug.getinfo },
  coroutine = { running = coroutine.running },
  Citizen = { Wait = function() end },
  clientProfiler = { record = function() end },
  profilerScopeBegin = function() end,
  profilerScopeEnd = function() end,
  PROFILER_SCOPES = false, PROFILER_SCOPES_ANY = false, profilingActive = false,
}
local function lastFinding() return findings[#findings] end
`;

// ---------------------------------------------------------------------------------------------
// 1-4: the gameplay cycle fence.
const cycleVector = `${prelude}
${cycleBlock}
local registerOwner = threadRuntime.registerGameplayWorkerOwner
local ROSTER = {${ROSTER.map((n) => `'${n}'`).join(",")}}
local workers = {}
local function spawn(name)
  local fn
  fn = function()
    local command = coroutine.yield()
    while true do
      if command == 'cycle' then
        assert(waitForGameplayDetection(name, 0) == true)
        command = coroutine.yield(commitGameplayDetection(name, true))
      elseif command == 'batch' then
        assert(waitForGameplayDetection(name, 0) == true)
        assert(waitForGameplayDetection(name, 0, true) == true)
        assert(waitForGameplayDetection(name, 0, true) == true)
        command = coroutine.yield(commitGameplayDetection(name, true))
      elseif command == 'fail' then
        assert(waitForGameplayDetection(name, 0) == true)
        command = coroutine.yield(commitGameplayDetection(name, false, 'boom'))
      elseif command == 'double-wait' then
        assert(waitForGameplayDetection(name, 0) == true)
        local ok = pcall(waitForGameplayDetection, name, 0)
        command = coroutine.yield(ok)
        -- The ticket the first wait opened is still valid for exactly one direct commit.
        command = coroutine.yield(commitGameplayDetection(name, true))
      elseif command == 'replay' then
        -- Direct call, as production makes it: no open ticket raises and ends the worker.
        commitGameplayDetection(name, true)
      elseif command == 'commit-only' then
        local ok = pcall(commitGameplayDetection, name, true)
        command = coroutine.yield(ok)
      elseif command == 'resume-only' then
        local ok = pcall(waitForGameplayDetection, name, 0, true)
        command = coroutine.yield(ok)
      end
    end
  end
  assert(registerOwner('declare', name, nil, fn) == true)
  local co = coroutine.create(function()
    assert(registerOwner('bind', name, coroutine.running(), fn) == true)
    return fn()
  end)
  assert(coroutine.resume(co))
  workers[name] = co
end
for _, name in ipairs(ROSTER) do spawn(name) end
local function step(name, command)
  local ok, result = coroutine.resume(workers[name], command or 'cycle')
  assert(ok, tostring(result))
  return result
end

-- Registration rules.
assert(registerOwner('declare', 'notAWorker', nil, function() end) == false)
assert(registerOwner('declare', 'aimBot', nil, function() end) == false, 'double declare')
assert(registerOwner('bind', 'aimBot', coroutine.running(), function() end) == false, 'rebind')

-- (4) Aggregate timing against the ungated reference, over a long random schedule that also mixes
-- batches (resumeOnly crossings) and failed cycles (which must never advance a pulse).
local model = {}
for _, name in ipairs(ROSTER) do model[name] = { pulse = 0, committed = 0 } end
local modelAggregate = 0
local function modelCommit(name)
  model[name].pulse = model[name].pulse + 1
  for _, n in ipairs(ROSTER) do
    if not (model[n].pulse > model[n].committed) then return end
  end
  for _, n in ipairs(ROSTER) do
    if n ~= 'antiPlayerCrasher' then model[n].committed = model[n].pulse end
  end
  modelAggregate = modelAggregate + 1
end
local seed = 12345
local function random(n)
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed % n + 1
end
local advances = 0
for i = 1, 6000 do
  local name = ROSTER[random(#ROSTER)]
  -- luaMenu is the slow worker in production; make it rare so the walk is genuinely gated.
  if name ~= 'luaMenu' or random(8) == 1 then
    local kind = random(10)
    if kind == 1 then
      assert(step(name, 'fail') == false)
    else
      assert(step(name, kind == 2 and 'batch' or 'cycle') == true)
      modelCommit(name)
    end
    assert(securityThreadPulses.gameplayThread == modelAggregate,
      'aggregate diverged at step ' .. i .. ': ' .. securityThreadPulses.gameplayThread .. ' vs ' .. modelAggregate)
    assert(securityThreadPulses.gameplayWorkers[name].pulse == model[name].pulse)
  end
end
advances = modelAggregate
assert(advances > 20, 'the schedule must exercise many aggregate steps')
assert(#findings == 0, 'a clean schedule produced a finding: ' .. tostring(lastFinding()))
assert(#scriptErrors > 0 and scriptErrors[1] == 'gameplay-worker:' .. scriptErrors[1]:sub(17))
local reader = privateInternalApis.GameplayThreadPulseReader
assert(reader == trustedDebugReferenceBaseline.gameplayThreadPulseReader)
assert(reader == nativeSnapshot.__wailsGameplayThreadPulseReader)
local value, intact = reader()
assert(value == modelAggregate and intact == true)

-- (3) Liveness cannot be manufactured.
local function pulseOf(name) return securityThreadPulses.gameplayWorkers[name].pulse end
local before = pulseOf('vanity')
assert(pcall(commitGameplayDetection, 'vanity', true) == false, 'direct commit from a foreign thread')
assert(lastFinding() == 'wails-private-state-leak:gameplay-cycle-commit:vanity')
assert(step('vanity', 'commit-only') == false, 'commit without a ticket in the owning thread')
assert(pulseOf('vanity') == before)
assert(step('vanity', 'resume-only') == false, 'resumeOnly without an open ticket')
assert(lastFinding() == 'wails-private-state-leak:gameplay-cycle-witness:vanity')
local foreign = coroutine.create(function() return pcall(waitForGameplayDetection, 'legacyMain', 0) end)
local _, foreignOk = coroutine.resume(foreign)
assert(foreignOk == false, 'a foreign coroutine cannot open a ticket')
assert(lastFinding() == 'wails-private-state-leak:gameplay-cycle-witness:legacyMain')
local findingsBefore = #findings
assert(step('aimBot', 'double-wait') == false, 'a second fresh wait while a ticket is open')
assert(#findings == findingsBefore + 1)
-- The failed double wait left aimBot's ticket open; it can still be committed once, then not again.
local aimPulse = pulseOf('aimBot')
assert(step('aimBot', 'continue') == true)
modelCommit('aimBot')
assert(pulseOf('aimBot') == aimPulse + 1)
assert(securityThreadPulses.gameplayThread == modelAggregate)
do
  local samplerPulse = pulseOf('executorSampler')
  assert(step('executorSampler') == true)
  modelCommit('executorSampler')
  local replayOk, replayError = coroutine.resume(workers.executorSampler, 'replay')
  assert(replayOk == false and tostring(replayError):find('no matching owner ticket', 1, true), 'replayed commit')
  assert(lastFinding() == 'wails-private-state-leak:gameplay-cycle-commit:executorSampler')
  assert(pulseOf('executorSampler') == samplerPulse + 1)
  assert(securityThreadPulses.gameplayThread == modelAggregate)
end

-- The public mirror is disposable: replacing it with a subset changes nothing private.
securityThreadPulses.gameplayWorkers = { legacyMain = { pulse = 999, committed = 0 } }
assert(step('legacyMain') == true)
modelCommit('legacyMain')
assert(securityThreadPulses.gameplayThread == modelAggregate)
local aggregateBefore = securityThreadPulses.gameplayThread
assert(type(securityThreadPulses.gameplayWorkers.legacyMain) == 'table')
assert(securityThreadPulses.gameplayWorkers.legacyMain.pulse ~= 999)
-- Forging the public aggregate is reported by the heartbeat reader, not trusted.
securityThreadPulses.gameplayThread = 424242
local readValue, readIntact = reader()
assert(readIntact == false and readValue == aggregateBefore)
assert(securityThreadPulses.gameplayThread == aggregateBefore)

-- (2) The authority fence gates every crossing and is never re-elected.
local fenceResult = true
local fence = function() return fenceResult end
privateInternalApis.LegacyDetectionAuthorityFence = fence
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = fence
nativeSnapshot.__wailsLegacyDetectionAuthorityFence = fence
assert(step('vanity') == true)
fenceResult = false
local vanityPulse = pulseOf('vanity')
local ok = coroutine.resume(workers.vanity, 'cycle')
assert(coroutine.status(workers.vanity) == 'dead', 'a failed fence must end the worker')
assert(lastFinding() == 'wails-private-state-leak:gameplay-cycle-fence:vanity')
assert(pulseOf('vanity') == vanityPulse)
fenceResult = true
nativeSnapshot.__wailsLegacyDetectionAuthorityFence = function() return true end
coroutine.resume(workers.noClipLegacy, 'cycle')
assert(coroutine.status(workers.noClipLegacy) == 'dead')
assert(findings[#findings - 1] == 'wails-private-state-leak:legacy-authority-fence-mirror')
assert(lastFinding() == 'wails-private-state-leak:gameplay-cycle-fence:noClipLegacy')
assert(nativeSnapshot.__wailsLegacyDetectionAuthorityFence ~= fence, 'mirrors are not repaired')
return tostring(advances)
`;
const advances = Number(runVector("cycle fence", cycleVector));
console.log(`Lean gameplay cycle fence (real Lua VM): PASS (${advances} aggregate steps match the ungated reference; forgery rejected; fail-closed without repair)`);

// ---------------------------------------------------------------------------------------------
// The legacy authority fence chain: base layer, late-helper layer and NoClip layer.
const guardedLocals = [
  "enabled", "waitForGameplayDetection", "commitGameplayDetection", "native", "report", "hasGrant",
  "confirm", "resetRuntimeState", "syncLegacyPolicyRevision", "pedGenerationState",
  "teleportContinuityState", "spoofedBulletChallengeState", "spoofedBulletChallengeMutation",
  "weaponInventoryBaselineLatch", "strikeLedger", "strikeLedgerMutation", "allowedWeaponsAuthority",
  "allowedWeaponsMutation", "allowedWeaponsBatch", "textureBaselineAuthority",
  "textureBaselineMutation", "normalizedWeaponHash", "buildWeaponCatalog",
  "stateBagPayloadExceedsBounds", "hasAuthorizedLegacyDevtoolsBrowser", "togglePickupForPlayer",
  "deleteVehicle", "markEntityAsMission", "removeWeaponFromPed", "clearLastWeaponDamage",
  "setWeaponDamageModifier", "detachAndDeleteEntity",
];
const suiteFields = [
  "states", "menuTextures", "vmenuTextures", "afkTasks", "standardWeaponNames",
  "standardWeaponDamages", "weaponComponentNames", "extraPickupNames",
];
for (const name of guardedLocals) {
  assert.match(legacyFence, new RegExp(`\\n\\s+and ${name} == expected${name[0].toUpperCase()}${name.slice(1)}\\n`),
    `the base fence must compare ${name} on every crossing`);
}
for (const field of suiteFields) {
  assert.match(legacyFence, new RegExp(`Trusted\\.rawget\\(expectedSuite, '${field}'\\) == expectedSuite`),
    `the base fence must compare suite.${field}`);
}
const lateHelpers = ["handleLegacyGameEvent", "deleteOwnedDestroyedVehicle"];
const noClipHelpers = ["legacyNcEnabled", "legacyNcNative", "legacyNcStrike", "resetLegacyNc", "legitimateLegacyMovement"];

const chainVector = `${prelude}
local isDetectionEnabled = function() return false end
local trustedBanPlayer = function() return false end
local suite = {}
${suiteFields.map((f) => `suite.${f} = {}`).join("\n")}
${guardedLocals.map((n) => `local ${n} = function() end`).join("\n")}
local trustedLegacyLocalGuard = { suite = suite }
${suiteFields.map((f) => `trustedLegacyLocalGuard.${f} = suite.${f}`).join("\n")}
${guardedLocals.map((n) => `trustedLegacyLocalGuard.${n} = ${n}`).join("\n")}
do
${legacyFence}
end
local baseFence = privateInternalApis.LegacyDetectionAuthorityFence
assert(type(baseFence) == 'function')
assert(trustedDebugReferenceBaseline.legacyDetectionAuthorityFence == baseFence)
assert(nativeSnapshot.__wailsLegacyDetectionAuthorityFence == baseFence)
${lateHelpers.map((n) => `local ${n} = function() end`).join("\n")}
do
${lateFence}
end
local lateFence = privateInternalApis.LegacyDetectionAuthorityFence
${noClipHelpers.map((n) => `local ${n} = function() end`).join("\n")}
do
${noClipFence}
end
local fence = privateInternalApis.LegacyDetectionAuthorityFence
assert(fence ~= lateFence and lateFence ~= baseFence)
assert(trustedDebugReferenceBaseline.legacyDetectionAuthorityFence == fence)
assert(nativeSnapshot.__wailsLegacyDetectionAuthorityFence == fence)

for i = 1, 3 do assert(fence('worker:clean') == true) end
assert(#findings == 0, 'clean chain produced ' .. tostring(lastFinding()))

local cases = 0
local function expectFinding(label, mutate, restore, expected)
  local before = #findings
  mutate()
  assert(fence('worker:' .. label) == false, label .. ': a swapped cell must fail the crossing')
  assert(findings[#findings] == 'wails-private-state-leak:' .. expected,
    label .. ': expected ' .. expected .. ', got ' .. tostring(findings[#findings]))
  assert(#findings == before + 1, label .. ': exactly one finding for one swapped cell')
  -- Still swapped: the fence detects, it does not repair.
  assert(fence('worker:' .. label) == false, label .. ': the swap must still be there')
  restore()
  assert(fence('worker:' .. label) == true, label .. ': restoring the cell clears the gate')
  cases = cases + 1
end
local forged = function() end
${guardedLocals.map((n) => `do local saved = ${n}
expectFinding('${n}', function() ${n} = forged end, function() ${n} = saved end, 'legacy-caller-local:${n}') end`).join("\n")}
do local saved = suite
expectFinding('suite', function() suite = {} end, function() suite = saved end, 'legacy-caller-local:suite') end
${suiteFields.map((f) => `do local saved = suite.${f}
expectFinding('suite.${f}', function() suite.${f} = {} end, function() suite.${f} = saved end, 'legacy-caller-suite.${f}') end`).join("\n")}
do local saved = isDetectionEnabled
expectFinding('isDetectionEnabled', function() isDetectionEnabled = forged end, function() isDetectionEnabled = saved end, 'enabled-inline-local') end
do local saved = trustedBanPlayer
expectFinding('trustedBanPlayer', function() trustedBanPlayer = forged end, function() trustedBanPlayer = saved end, 'report-inline-local') end
${lateHelpers.map((n) => `do local saved = ${n}
expectFinding('${n}', function() ${n} = forged end, function() ${n} = saved end, 'late-legacy-local:${n}') end`).join("\n")}
${noClipHelpers.map((n) => `do local saved = ${n}
expectFinding('${n}', function() ${n} = forged end, function() ${n} = saved end, 'legacy-noclip-local:${n}') end`).join("\n")}

-- A swap in a lower layer is still seen through the outer layers (tail calls, no swallowing).
do
  local saved = native
  native = forged
  assert(fence('worker:nested') == false)
  assert(lastFinding() == 'wails-private-state-leak:legacy-caller-local:native')
  native = saved
end
-- Several cells at once: every one is named, the crossing still fails once.
do
  local savedEnabled, savedReport = enabled, report
  local before = #findings
  enabled, report = forged, forged
  assert(fence('worker:multi') == false)
  assert(#findings == before + 2)
  enabled, report = savedEnabled, savedReport
end
assert(fence('worker:clean') == true)
return tostring(cases)
`;
const chainCases = Number(runVector("authority fence chain", chainVector));
assert.equal(chainCases, guardedLocals.length + 1 + suiteFields.length + 2 + lateHelpers.length + noClipHelpers.length);
console.log(`Lean legacy authority fence chain (real Lua VM): PASS (${chainCases} guarded cells, each detected and named, none repaired)`);

// ---------------------------------------------------------------------------------------------
// Event-side gate: the same three mirrors, compared, never re-elected.
const eventVector = `${prelude}
local function gate(eventName)
${eventFence}
  return 'dispatched'
end
assert(gate('noFence') == 'dispatched', 'no fence installed yet: bootstrap passes through')
local fenceResult = true
local fence = function() return fenceResult end
privateInternalApis.LegacyDetectionAuthorityFence = fence
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = fence
nativeSnapshot.__wailsLegacyDetectionAuthorityFence = fence
assert(gate('ok') == 'dispatched')
fenceResult = false
assert(gate('failing') == nil)
assert(scriptErrors[#scriptErrors] == 'event-authority-fence:failing')
fenceResult = true
trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = function() return true end
assert(gate('mirror') == nil)
assert(lastFinding() == 'wails-private-state-leak:event-authority-fence-mirror:mirror')
assert(trustedDebugReferenceBaseline.legacyDetectionAuthorityFence ~= fence, 'mirrors are not repaired')
return 'PASS'
`;
runVector("event fence", eventVector);
console.log("Event authority gate (real Lua VM): PASS (mirror disagreement reported, failing fence blocks dispatch)");
