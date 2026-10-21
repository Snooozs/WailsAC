#!/usr/bin/env node
// shared.lua's injection guard wraps the global natives and Citizen.InvokeNative. A menu that reaches the
// same natives through Citizen.GetNative / Citizen.InvokeNative2 / Citizen.LoadNative never touched a
// wrapped slot. The three alternate entries are guarded too, with the same provenance verdict, but a
// 'forged-callsite' verdict is ignored there (a GetNative line never names the native, so the callsite
// check would flag honest code). Cfx's generated stubs keep their own upvalue copies of these functions,
// so only callers that go through the Citizen table are seen.
//
// Also pinned here: the dormant vehicle tuning guard (merged into the guard only while
// vehicleTuningGuardEnabled is true) and the `ambani` executor API name, which is reported only when the
// table carries InjectResource. Not run against a real client.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";

installDevShim(lauxlib);

const shared = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function runLua(script) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, to_luastring(script));
  const message = status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(L, -1));
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK, message };
}

const guardStart = shared.indexOf("    local vehicleTuningGuardEnabled = false");
const executorStart = shared.indexOf("    local executorGuard = {");
const checkThreadStart = shared.indexOf("    function executorGuard.checkThread(kind)");
assert.ok(guardStart >= 0 && executorStart > guardStart && checkThreadStart > executorStart, "guard blocks not found");
const guardBlock = shared.slice(guardStart, executorStart);
const executorBlock = shared.slice(executorStart, checkThreadStart);
assert.match(guardBlock, /Citizen\.InvokeNative2 = guardedInvokeNative2/);
assert.match(guardBlock, /Citizen\.GetNative = guardedGetNative/);
assert.match(guardBlock, /Citizen\.LoadNative = guardedLoadNative/);

const HASH = "0xAF35D0D2583051B0";

function guardScript(block, armedExpected) {
  return String.raw`
local reported = {}
local originalType, originalPcall, originalRawget = type, pcall, rawget
local wailsRuntimeExportsReady = true
local installedGuardSwitches = { codeInjection = true }
local verdict = 'injected'
local clientCallerProvenance = function() return verdict end
local nowMs = 0
local originalGetGameTimer = function() return nowMs end
local originalExports = { Wails = { ReportInstalledInjection = function(_, name, event, finding)
    reported[#reported + 1] = name .. '/' .. tostring(finding)
end } }
local seenHandles = {}
local originalCitizenInternals = {
    InvokeNative = function() return 'raw' end,
    InvokeNative2 = function(handle, ...) return 'raw2', ... end,
}
local Citizen = {
    InvokeNative = originalCitizenInternals.InvokeNative,
    InvokeNative2 = originalCitizenInternals.InvokeNative2,
    GetNative = function(hash)
        local handle = function() return hash end
        seenHandles[#seenHandles + 1] = handle
        return handle
    end,
    LoadNative = function(name) return 'source:' .. tostring(name) end,
}
CreateVehicle = function() return 'vehicle' end
local plainSetVehicleMod = function() return 'mod' end
SetVehicleMod = plainSetVehicleMod
${block}
local function step() nowMs = nowMs + 6000 return #reported end
local function expectReport(label, before, name, finding)
    assert(#reported == before + 1 and reported[#reported] == name .. '/' .. finding,
        label .. ': expected ' .. name .. '/' .. finding .. ' got ' .. tostring(reported[#reported]) .. ' (' .. #reported - before .. ' new)')
end
local function expectNone(label, before)
    assert(#reported == before, label .. ': expected no report, got ' .. tostring(reported[#reported]))
end

local before = step()
local handle = Citizen.GetNative(${HASH})
assert(handle == seenHandles[1], 'GetNative returns the original handle')
expectReport('GetNative by hash', before, 'CreateVehicle', 'injected')

before = step()
local a, b = Citizen.InvokeNative2(handle, 7)
assert(a == 'raw2' and b == 7, 'InvokeNative2 passes arguments and results through')
expectReport('InvokeNative2 with a guarded handle', before, 'CreateVehicle', 'injected')

before = step()
Citizen.InvokeNative2(${HASH}, 1)
expectReport('InvokeNative2 with the raw hash', before, 'CreateVehicle', 'injected')

before = step()
Citizen.InvokeNative2('${HASH}', 1)
expectReport('InvokeNative2 with the hash as text', before, 'CreateVehicle', 'injected')

before = step()
assert(Citizen.LoadNative('CreateVehicle') == 'source:CreateVehicle', 'LoadNative passes the result through')
expectReport('LoadNative of a guarded native', before, 'CreateVehicle', 'injected')

before = step()
Citizen.LoadNative('GetEntityCoords')
Citizen.LoadNative(5)
Citizen.LoadNative(nil)
local plain = Citizen.GetNative(0x1234)
Citizen.InvokeNative2(plain, 1)
Citizen.InvokeNative2(0x1234, 1)
Citizen.InvokeNative2(nil, 1)
expectNone('natives outside the guard list', before)

before = step()
Citizen.GetNative(${HASH})
Citizen.GetNative(${HASH})
Citizen.GetNative(${HASH})
assert(#reported == before + 1, 'a repeat inside the throttle window reports once')

verdict = 'forged-callsite'
before = step()
Citizen.GetNative(${HASH})
Citizen.InvokeNative2(${HASH}, 1)
Citizen.LoadNative('CreateVehicle')
expectNone('forged-callsite is ignored on the alternate entries', before)

verdict = 'forged-file'
before = step()
Citizen.GetNative(${HASH})
expectReport('other verdicts still report', before, 'CreateVehicle', 'forged-file')

verdict = nil
before = step()
Citizen.GetNative(${HASH})
Citizen.InvokeNative2(${HASH}, 1)
Citizen.LoadNative('CreateVehicle')
expectNone('an explained caller is never reported', before)

verdict = 'injected'
installedGuardSwitches.codeInjection = false
before = step()
Citizen.GetNative(${HASH})
Citizen.InvokeNative2(${HASH}, 1)
Citizen.LoadNative('CreateVehicle')
expectNone('switched off', before)
installedGuardSwitches.codeInjection = true
wailsRuntimeExportsReady = false
before = step()
Citizen.GetNative(${HASH})
Citizen.LoadNative('CreateVehicle')
expectNone('wails not ready', before)
wailsRuntimeExportsReady = true

before = step()
assert(SetVehicleMod() == 'mod')
local tuningWrapped = SetVehicleMod ~= plainSetVehicleMod
assert(tuningWrapped == ${armedExpected}, 'tuning guard state: wrapped=' .. tostring(tuningWrapped))
if tuningWrapped then
    expectReport('tuning native while the guard is on', before, 'SetVehicleMod', 'injected')
else
    expectNone('tuning native while the guard is dormant', before)
end
return 1
`;
}

const dormant = guardScript(guardBlock, false);
const dormantRun = runLua(dormant);
assert.ok(dormantRun.ok, dormantRun.message);

const armed = guardScript(guardBlock.replace("local vehicleTuningGuardEnabled = false", "local vehicleTuningGuardEnabled = true"), true);
const armedRun = runLua(armed);
assert.ok(armedRun.ok, armedRun.message);

const mutations = [
  ["GetNative left unwrapped", (text) => text.replace("Citizen.GetNative = guardedGetNative", "")],
  ["InvokeNative2 left unwrapped", (text) => text.replace("Citizen.InvokeNative2 = guardedInvokeNative2", "")],
  ["LoadNative left unwrapped", (text) => text.replace("Citizen.LoadNative = guardedLoadNative", "")],
  ["handles are not remembered", (text) => text.replace("nativeHandleNames[handle] = nativeName", "")],
  ["callsite verdict counted on InvokeNative2", (text) => text.replace(
    "if nativeName ~= nil then reportInjectedCall(nativeName, true) end\n                end\n                return originalInvokeNative2",
    "if nativeName ~= nil then reportInjectedCall(nativeName) end\n                end\n                return originalInvokeNative2")],
  ["callsite verdict counted on LoadNative", (text) => text.replace("reportInjectedCall(name, true)", "reportInjectedCall(name)")],
  ["unlisted LoadNative names reported", (text) => text.replace("and injectionGuardNatives[name] ~= nil", "")],
  ["tuning guard always on", (text) => text.replace("if vehicleTuningGuardEnabled == true then", "if vehicleTuningGuardEnabled ~= 12345 then")],
];
for (const [label, mutate] of mutations) {
  const mutated = mutate(guardBlock);
  assert.notEqual(mutated, guardBlock, `mutation did not apply: ${label}`);
  const run = runLua(guardScript(mutated, false));
  assert.ok(!run.ok, `mutation survived: ${label}`);
}

function executorScript(block) {
  return String.raw`
local reported = {}
local originalType, originalPcall, originalRawget = type, pcall, rawget
local wailsRuntimeExportsReady = true
local originalExports = { Wails = { ReportInstalledExecutorApi = function(_, api, where)
    reported[#reported + 1] = api .. '@' .. where
end } }
local originalCreateThread, originalCitizenCreateThread, originalCitizenWrappedApi = nil, nil, {}
${block}
local function reset() reported = {} executorGuard.reported = {} end
reset()
executorGuard.scan({ ambani = {} }, 'env')
executorGuard.scan({ ambani = 5 }, 'env')
executorGuard.scan({ ambani = { InjectResource = 'not a function' } }, 'env')
assert(#reported == 0, 'an ambani namespace without InjectResource is never reported: ' .. tostring(reported[1]))
executorGuard.scan({ ambani = { InjectResource = function() end } }, 'env')
assert(#reported == 1 and reported[1] == 'ambani@env', 'the executor table is reported: ' .. tostring(reported[1]))
reset()
executorGuard.scan({ MachoHookNative = function() end }, 'global')
assert(#reported == 1 and reported[1] == 'MachoHookNative@global', 'Macho names are reported by name alone')
reset()
executorGuard.scan({ ambani = { InjectResource = function() end } }, 'env')
executorGuard.scan({ ambani = { InjectResource = function() end } }, 'env')
assert(#reported == 1, 'one report per name')
reset()
executorGuard.scan({}, 'global')
executorGuard.scan(nil, 'global')
assert(#reported == 0, 'a clean environment reports nothing')
return 1
`;
}
const executorRun = runLua(executorScript(executorBlock));
assert.ok(executorRun.ok, executorRun.message);
for (const [label, mutate] of [
  ["ambani reported by name alone", (text) => text.replace("if apiName ~= 'ambani'", "if true or apiName ~= 'ambani'")],
  ["ambani never reported", (text) => text.replace("'ambani',", "")],
]) {
  const mutated = mutate(executorBlock);
  assert.notEqual(mutated, executorBlock, `mutation did not apply: ${label}`);
  assert.ok(!runLua(executorScript(mutated)).ok, `mutation survived: ${label}`);
}

console.log(`alternate native guard: PASS (InvokeNative2/GetNative/LoadNative, dormant tuning table, ambani scope, ${mutations.length + 2} rejected mutations)`);
