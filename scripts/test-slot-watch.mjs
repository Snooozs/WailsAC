// Differential test for shared.lua's global slot watch (AntiCodeInjection). The pass was rewritten on
// 2026-10-09 to read each container (the globals, one library) once per group instead of looking it up
// for every one of ~340 slots in every instrumented resource every 5s. The result must not change: this
// runs the shipped block and the previous implementation (embedded below) over the same fake globals and
// the same sequence of slot replacements, and requires the same reports; it also requires the new pass to
// execute clearly fewer VM instructions, and a mutation that skips a library group must be caught.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const shared = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = shared.indexOf("    local slotWatch = {");
const end = shared.indexOf("    local wailsAliveHeartbeat");
assert.ok(start > 0 && end > start, "slot watch block must stay greppable");
const shippedBlock = shared.slice(start, end);

// The implementation before the grouping. Its slot lists come from the fake environment below.
const referenceBlock = [
  "    local slotWatch = { targets = {}, reported = {} }",
  "    function slotWatch.add(name, libraryName, key)",
  "        local container = libraryName and originalRawget(_G, libraryName) or _G",
  "        if originalType(container) ~= 'table' then return end",
  "        local value = originalRawget(container, key)",
  "        if value ~= nil then",
  "            slotWatch.targets[#slotWatch.targets + 1] = { name = name, library = libraryName, key = key, known = value }",
  "        end",
  "    end",
  "    for _, name in ipairs(SLOT_GLOBALS) do slotWatch.add(name, nil, name) end",
  "    for _, libraryName in ipairs(SLOT_LIBRARIES) do",
  "        local library = originalRawget(_G, libraryName)",
  "        if originalType(library) == 'table' then",
  "            for memberName, value in pairs(library) do",
  "                if originalType(memberName) == 'string' and originalType(value) == 'function' then",
  "                    slotWatch.add(libraryName .. '.' .. memberName, libraryName, memberName)",
  "                end",
  "            end",
  "        end",
  "    end",
  "    for _, nativeName in ipairs(SLOT_NATIVES) do slotWatch.add(nativeName, nil, nativeName) end",
  "    function slotWatch.check()",
  "        if not wailsRuntimeExportsReady or not installedGuardSwitches.codeInjection",
  "            or originalType(clientFunctionProvenance) ~= 'function'",
  "        then",
  "            return",
  "        end",
  "        local globals, readSlot, libraries = _G, originalRawget, {}",
  "        local targets = slotWatch.targets",
  "        for index = 1, #targets do",
  "            local target = targets[index]",
  "            local libraryName, current = target.library, nil",
  "            if libraryName == nil then",
  "                current = readSlot(globals, target.key)",
  "            else",
  "                local library = libraries[libraryName]",
  "                if library == nil then",
  "                    library = readSlot(globals, libraryName)",
  "                    if originalType(library) ~= 'table' then library = false end",
  "                    libraries[libraryName] = library",
  "                end",
  "                if library then current = readSlot(library, target.key) end",
  "            end",
  "            if current ~= target.known then",
  "                target.known = current",
  "                local judged, finding = originalPcall(clientFunctionProvenance, current)",
  "                if judged and finding and not slotWatch.reported[target.name] then",
  "                    slotWatch.reported[target.name] = true",
  "                    originalPcall(function()",
  "                        originalExports.Wails:ReportInstalledGlobalHook(target.name, finding)",
  "                    end)",
  "                end",
  "            end",
  "        end",
  "    end",
  "",
].join("\n");

const GLOBAL_NAMES = [
  "print", "load", "pcall", "xpcall", "error", "assert", "tostring", "tonumber", "type", "rawget", "rawset", "rawequal",
  "rawlen", "setmetatable", "getmetatable", "next", "pairs", "ipairs", "select", "require", "collectgarbage",
  "CreateThread", "CreateThreadNow", "Wait", "SetTimeout", "ClearTimeout", "AddEventHandler", "RemoveEventHandler",
  "RegisterNetEvent", "RegisterServerEvent", "TriggerEvent", "TriggerServerEvent", "TriggerLatentServerEvent",
  "RegisterNUICallback", "RegisterNuiCallback", "SendNUIMessage", "SendNuiMessage", "GetCurrentResourceName",
  "GetInvokingResource", "LoadResourceFile", "GetResourceState", "GetResourceMetadata",
];
const LIBRARIES = ["Citizen", "debug", "string", "table", "math", "coroutine", "os", "io", "utf8", "json", "msgpack"];
const luaList = (items) => "{ " + items.map((item) => JSON.stringify(item)).join(", ") + " }";

const prelude = `
local REPORTS = {}
local originalRawget, originalType, originalPcall = rawget, type, pcall
local injectionGuardNatives = {}
for i = 1, 35 do injectionGuardNatives['InjNative' .. i] = true end
local wailsRuntimeExportsReady = true
local installedGuardSwitches = { codeInjection = true }
local FINDING = {}
local function clientFunctionProvenance(fn) return FINDING[fn] end
local originalExports = { Wails = {} }
function originalExports.Wails:ReportInstalledGlobalHook(name, finding)
  REPORTS[#REPORTS + 1] = name .. '/' .. tostring(finding)
end
SLOT_GLOBALS = ${luaList(GLOBAL_NAMES)}
SLOT_LIBRARIES = ${luaList(LIBRARIES)}
SLOT_NATIVES = { 'PlayerPedId', 'GetEntityHealth', 'GetSelectedPedWeapon', 'GetEntityCoords' }
for n in pairs(injectionGuardNatives) do SLOT_NATIVES[#SLOT_NATIVES + 1] = n end
local FAKE = {}
for _, n in ipairs(SLOT_GLOBALS) do FAKE[n] = function() return n end end
for _, n in ipairs(SLOT_NATIVES) do FAKE[n] = function() return n end end
for _, lib in ipairs(SLOT_LIBRARIES) do
  FAKE[lib] = {}
  for i = 1, 18 do FAKE[lib]['fn' .. i] = function() return lib .. i end end
end
local _G = FAKE
local LPH_ATTRIBUTES, PRESET, FAST = function() end, function() end -- dev shim stand-ins for the attribute calls
-- the shipped block lists its slots literally; natives resolve through _G, which is FAKE here
`;

const scenario = (block) => `${prelude}
${block}
local function count(fn)
  local n = 0
  debug.sethook(function() n = n + 1 end, '', 1)
  fn()
  debug.sethook()
  return n
end
local cleanCost = count(slotWatch.check)
assert(#REPORTS == 0, 'a clean pass must report nothing, got ' .. table.concat(REPORTS, ','))
local function swap(container, key, finding)
  local fn = function() return 'replaced' end
  container[key] = fn
  if finding then FINDING[fn] = finding end
end
swap(FAKE, 'GetEntityHealth', 'injected')
swap(FAKE.string, 'fn7', 'forged-file')
swap(FAKE.Citizen, 'fn3', 'injected')
swap(FAKE, 'InjNative12', 'forged-line')
swap(FAKE.debug, 'fn1', nil)
FAKE.msgpack.fn18 = nil
slotWatch.check()
slotWatch.check()
FAKE.os = nil
slotWatch.check()
swap(FAKE, 'print', 'injected')
slotWatch.check()
table.sort(REPORTS)
return cleanCost .. '|' .. table.concat(REPORTS, ';')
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

const [oldCost, oldReports] = run(scenario(referenceBlock), "reference").split("|");
const [newCost, newReports] = run(scenario(shippedBlock), "shipped").split("|");
assert.ok(oldReports.length > 0, "the scenario must produce reports");
assert.equal(newReports, oldReports, "the grouped pass must report exactly what the per-slot pass reported");
const saved = 1 - Number(newCost) / Number(oldCost);
assert.ok(saved > 0.25, `the grouped pass should execute clearly fewer instructions (old ${oldCost}, new ${newCost})`);

// Mutation: a pass that stops after two groups must lose reports.
const mutatedBlock = shippedBlock.replace("for groupIndex = 1, #groups do", "for groupIndex = 1, math.min(#groups, 2) do");
assert.notEqual(mutatedBlock, shippedBlock);
const [, mutatedReports] = run(scenario(mutatedBlock), "mutated").split("|");
assert.notEqual(mutatedReports, oldReports, "dropping groups must be visible in the reports");

console.log(
  `Slot watch: PASS (same reports as the per-slot pass; ${oldCost} -> ${newCost} VM instructions per clean pass, ` +
  `-${(saved * 100).toFixed(0)}%; mutation caught)`,
);
