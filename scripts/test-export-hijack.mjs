// AntiResourceHijack and the export half of AntiResourceStop: runs the shipped probe and judgement
// helpers of client.lua in a real Lua VM against a fake local-event dispatcher, mutates them, and pins
// the worker wiring and the rollout rules. Static only: nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const types = read("../Panel/packages/types/src/index.ts");
const configurationPage = read("../Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx");

// ---- Extract the shipped code ----
const moduleStart = client.indexOf("Trusted.ExportRegistrations = {}");
const moduleEnd = client.indexOf("if Trusted.registerInstalledActionExport then", moduleStart);
assert.ok(moduleStart > 0 && moduleEnd > moduleStart, "ExportOwnership block not found");
const moduleBlock = client.slice(moduleStart, moduleEnd);
const probeStart = client.indexOf("Trusted.ProbeExportHandlers = function(eventName)");
const probeEnd = client.indexOf("        Trusted.eventBridgeReady = true", probeStart);
assert.ok(probeStart > 0 && probeEnd > probeStart, "probe not found");
const probeBlock = client.slice(probeStart, probeEnd);

// ---- Timing relations (Falle Nr. 5): a strike pair has to fit the window ----
const num = (name) => Number(moduleBlock.match(new RegExp(`${name} = (\\d+)`))[1]);
const SCAN_MAX_MS = 11500; // the resourceLiveness scan sleeps 8500-11500ms
assert.ok(num("ownWindowMs") >= 3 * SCAN_MAX_MS, "two scans of Wails' own exports must fit one strike window");
assert.ok(
  num("resourceWindowMs") > 2 * num("resourceRotation") * SCAN_MAX_MS * 0.5 + SCAN_MAX_MS,
  "a resource is probed every resourceRotation scans: two probes must fit its window",
);
assert.ok(num("resourceWindowMs") >= num("resourceRotation") * SCAN_MAX_MS, "one rotation fits the resource window");

// ---- Wiring ----
assert.match(client, /Trusted\.ProbeExportHandlers = Trusted\.PublicSurface\.deny/, "denied until the bridge is proven");
assert.match(probeBlock, /Trusted\.string\.sub\(eventName, 1, 13\) ~= '__cfx_export_'/, "the probe is confined to the export namespace");
assert.match(probeBlock, /#eventName > 200/, "and bounded in length");
assert.doesNotMatch(probeBlock, /gameEventTriggered|TriggerServerEvent/, "the probe dispatches nothing else");
const helperStart = client.indexOf("Trusted.registerInstalledActionExport = function(name, fn)");
const helper = client.slice(helperStart, client.indexOf("\nend", helperStart));
assert.match(helper, /internalAddEventHandler\('__cfx_export_Wails_' \.\. name/);
assert.match(helper, /Trusted\.ExportRegistrations\[name\] = \(Trusted\.ExportRegistrations\[name\] or 0\) \+ 1/, "every registration is counted");
const workerStart = client.indexOf("do\n            local hijackOn, stopOn = enabled('AntiResourceHijack'), enabled('AntiResourceStop')");
const workerEnd = client.indexOf("::continueResourceScan::", workerStart);
assert.ok(workerStart > 0 && workerEnd > workerStart, "worker block not found");
const worker = client.slice(workerStart, workerEnd);
assert.match(worker, /^do\n/, "the block sits in its own do-block: the continue label may not be in the scope of a local");
assert.match(worker, /confirm\(\s*'AntiResourceHijack', 'export-owner:' \.\. exportName, 2, ownership\.ownWindowMs/);
assert.match(worker, /confirm\(\s*'AntiResourceHijack', 'export-owner:' \.\. resourceName, 2,\s*ownership\.resourceWindowMs/);
assert.match(worker, /verdict == 'vanished' and stopOn[\s\S]{0,260}stateValue == 'started'[\s\S]{0,400}'AntiResourceStop', 'resource-export:' \.\. resourceName, 2,[\s\S]{0,400}'resource'\s*\)/, "a vanished export only counts while the resource still claims to run, and a server-side resource grant excuses it");
assert.match(worker, /marker == '6' or marker == 'guard'/, "only integrated resources are probed");
assert.match(worker, /resourceName ~= ownName/, "Wails does not probe itself");
assert.doesNotMatch(worker, /trustedBanPlayer|secureSend|reportTamper/, "reports go through confirm() only");
// A switch that is off costs nothing.
assert.match(worker, /if hijackOn or stopOn then/);
// Restarts and catalog changes forget what was seen.
assert.match(client, /resetStrike\('resource-heartbeat:' \.\. resourceName\)\n\s*trustedSessionState\.resourceHeartbeats\[resourceName\] = nil\n\s*Trusted\.ExportOwnership\.seen\[resourceName\] = nil/, "start handler");
assert.match(client, /onClientResourceStop[\s\S]{0,200}Trusted\.ExportOwnership\.seen\[resourceName\] = nil/, "stop handler");
assert.match(client, /trustedSessionState\.resourceHeartbeats = \{\}\n\s*Trusted\.ExportOwnership\.seen = \{\}/, "catalog change");

// ---- Rollout: a new detection starts disabled and is version-gated ----
assert.match(types, /AntiResourceHijack: false,/, "a new detection starts disabled");
assert.match(types, /CONFIGURATION_KEYS_SINCE_WIDE_POLICY[^\n]*"AntiResourceHijack"/, "new keys are version-gated (detection-key limit)");
const unverified = types.slice(types.indexOf("export const UNVERIFIED_DETECTIONS"), types.indexOf("];", types.indexOf("export const UNVERIFIED_DETECTIONS")));
assert.ok(unverified.includes('"AntiResourceHijack"'), "new licenses start without it (Beta list)");
assert.match(configurationPage, /"AntiResourceHijack"/);
assert.match(configurationPage, /key === "AntiResourceHijack"/);
const description = configurationPage.match(/key === "AntiResourceHijack"\) \{\s*return "([^"]+)"/)[1];
assert.doesNotMatch(description, /export|handler|event|probe|WailsIsAlive|Cfx/i, "customer text never explains how it detects");

// ---- Behaviour ----
const program = (moduleText, probeText) => `
local cases = 0
local function check(label, actual, expected)
    cases = cases + 1
    if actual ~= expected then error(label .. ': got ' .. tostring(actual) .. ', expected ' .. tostring(expected), 0) end
end

local Trusted = { ipairs = ipairs, pairs = pairs, type = type, pcall = pcall, string = string }
local internalAddEventHandler = nil

-- A fake local-event dispatcher: every handler of an event gets the callback of the payload.
local handlers = {}
local function addHandler(eventName, fn)
    handlers[eventName] = handlers[eventName] or {}
    table.insert(handlers[eventName], fn)
end
local triggerShouldFail = false
local payloadMeta = { __index = { len = function() return 0 end } }
local trustedMsgpackPackArgs = function(fn) return setmetatable({ fn = fn }, payloadMeta) end
local trustedTriggerEventInternal = function(eventName, payload)
    if triggerShouldFail then error('boom') end
    for _, handler in ipairs(handlers[eventName] or {}) do handler(payload.fn) end
end

${moduleText}
${probeText}

-- Wails' own export, registered the way the helper does it.
local function wailsExport(name)
    addHandler('__cfx_export_Wails_' .. name, function(setCallback) setCallback(function() end) end)
    Trusted.ExportRegistrations[name] = (Trusted.ExportRegistrations[name] or 0) + 1
end
local function resourceExport(resourceName)
    addHandler('__cfx_export_' .. resourceName .. '_WailsIsAlive', function(setCallback) setCallback(function() end) end)
end
local function dropHandlers(eventName, keep)
    local list = handlers[eventName] or {}
    while #list > (keep or 0) do table.remove(list) end
end

-- probe
wailsExport('A')
check('one handler answers once', Trusted.ProbeExportHandlers('__cfx_export_Wails_A'), 1)
check('an event nobody handles answers zero times', Trusted.ProbeExportHandlers('__cfx_export_Wails_Nope'), 0)
check('a non-export event is refused', Trusted.ProbeExportHandlers('gameEventTriggered'), nil)
check('a lookalike prefix is refused', Trusted.ProbeExportHandlers('x__cfx_export_Wails_A'), nil)
check('a non-string is refused', Trusted.ProbeExportHandlers(42), nil)
check('an over-long name is refused', Trusted.ProbeExportHandlers('__cfx_export_' .. string.rep('a', 250)), nil)
triggerShouldFail = true
check('a failing dispatch is unknown, not zero', Trusted.ProbeExportHandlers('__cfx_export_Wails_A'), nil)
triggerShouldFail = false
addHandler('__cfx_export_Wails_A', function(setCallback) setCallback(function() end); setCallback(function() end) end)
check('every call to the callback counts', Trusted.ProbeExportHandlers('__cfx_export_Wails_A'), 3)
dropHandlers('__cfx_export_Wails_A', 1)
check('and the count falls back', Trusted.ProbeExportHandlers('__cfx_export_Wails_A'), 1)

-- judgeOwn
local probe = Trusted.ProbeExportHandlers
wailsExport('B')
check('every export answered once is quiet', Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe), nil)
addHandler('__cfx_export_Wails_B', function(setCallback) setCallback(function() end) end)
local name, found, expected = Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe)
check('a second handler on an export is named', name, 'B')
check('with the count found', found, 2)
check('and the count expected', expected, 1)
local seenCounts = {}
Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe, seenCounts)
check('the observed table reports each probed export', seenCounts.B, 2)
dropHandlers('__cfx_export_Wails_B', 1)
check('removing the intruder clears it', (Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe)), nil)
dropHandlers('__cfx_export_Wails_B', 0)
name, found, expected = Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe)
check('a removed handler is named', name, 'B')
check('with zero found', found, 0)
wailsExport('B')
-- An export registered twice by design is expected twice.
wailsExport('C'); wailsExport('C')
check('a name registered twice is expected twice', (Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe)), nil)
triggerShouldFail = true
check('an unreadable probe judges nothing', (Trusted.ExportOwnership.judgeOwn(Trusted.ExportRegistrations, probe)), nil)
triggerShouldFail = false

-- declaredCopies
local manifest = {}
local function metadataCount(_, key)
    if manifest.failCount then error('no metadata') end
    return #(manifest[key] or {})
end
local function metadataValue(_, key, index) return (manifest[key] or {})[index + 1] end
manifest = { client_script = { '@Wails/stuff/shared/shared.lua', 'client/main.lua' }, shared_script = { '@ox_lib/init.lua' } }
check('one shared.lua is one copy', Trusted.ExportOwnership.declaredCopies('r', metadataCount, metadataValue), 1)
manifest = { client_script = { '@Wails/stuff/shared/shared.lua', '@Wails/stuff/shared/shared.js' } }
check('shared.lua and shared.js are two copies', Trusted.ExportOwnership.declaredCopies('r', metadataCount, metadataValue), 2)
manifest = { client_script = { '@Wails/stuff/shared/shared.lua' }, shared_script = { '@Wails/stuff/shared/shared.lua' } }
check('a copy in shared_script counts too', Trusted.ExportOwnership.declaredCopies('r', metadataCount, metadataValue), 2)
manifest = { client_script = { 'client/main.lua' } }
check('no shared script is zero copies', Trusted.ExportOwnership.declaredCopies('r', metadataCount, metadataValue), 0)
manifest = { failCount = true }
check('an unreadable manifest is unknown', Trusted.ExportOwnership.declaredCopies('r', metadataCount, metadataValue), nil)

-- judgeResource
local function verdict(resourceName)
    return Trusted.ExportOwnership.judgeResource(resourceName, probe, metadataCount, metadataValue)
end
manifest = { client_script = { '@Wails/stuff/shared/shared.lua' } }
Trusted.ExportOwnership.seen = {}
check('a resource nobody answered for is not judged before it was seen', (verdict('alpha')), nil)
resourceExport('alpha')
check('one answer is quiet', (verdict('alpha')), nil)
check('and arms the resource', Trusted.ExportOwnership.seen.alpha, true)
dropHandlers('__cfx_export_alpha_WailsIsAlive', 0)
local result, count = verdict('alpha')
check('an armed resource whose answer is gone has vanished', result, 'vanished')
check('with zero found', count, 0)
Trusted.ExportOwnership.seen.alpha = nil
check('a restart forgets it', (verdict('alpha')), nil)

resourceExport('beta')
resourceExport('beta')
result, count = verdict('beta')
local declared
result, count, declared = verdict('beta')
check('two answers for one declared copy are a hijack', result, 'hijack')
check('with the count found', count, 2)
check('and the declared copies', declared, 1)
manifest = { client_script = { '@Wails/stuff/shared/shared.lua', '@Wails/stuff/shared/shared.js' } }
check('a Lua and a JS copy may both answer', (verdict('beta')), nil)
resourceExport('beta')
result, count, declared = verdict('beta')
check('a third answer is a hijack', result, 'hijack')
check('against two declared', declared, 2)
manifest = { failCount = true }
check('an unreadable manifest never convicts', (verdict('beta')), nil)
manifest = { client_script = { 'client/main.lua' } }
check('answers with no declared copy at all are a hijack', (verdict('beta')), 'hijack')

return cases
`;

function run(moduleText, probeText) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_dostring(L, to_luastring(program(moduleText, probeText)));
  if (status !== lua.LUA_OK) return { ok: false, message: to_jsstring(lua.lua_tostring(L, -1)) };
  return { ok: true, cases: lua.lua_tointeger(L, -1) };
}

const clean = run(moduleBlock, probeBlock);
assert.ok(clean.ok, `export ownership vector failed: ${clean.message}`);

// ---- Mutations: every guard has to be load-bearing ----
const mutations = [
  ["own: more handlers than expected is ignored", moduleBlock, "found > expected or found == 0", "found == 0"],
  ["own: a removed handler is ignored", moduleBlock, "found > expected or found == 0", "found > expected"],
  ["own: expected count ignored", moduleBlock, "found > expected or", "found > 1 or"],
  ["resource: hijack threshold off by one", moduleBlock, "found > declared then", "found > declared + 1 then"],
  ["resource: hijack without the declared count", moduleBlock, "if declared ~= nil and found > declared then", "if found > 1 then"],
  ["resource: unreadable manifest convicts", moduleBlock, "if declared ~= nil and found > declared then", "if found > (declared or 0) then"],
  ["resource: vanished without having been seen", moduleBlock, "if Trusted.ExportOwnership.seen[resourceName] == true then", "if true then"],
  ["resource: seen never set", moduleBlock, "Trusted.ExportOwnership.seen[resourceName] = true\n    if found > 1", "if found > 1"],
  ["declared: shared_script ignored", moduleBlock, "{ 'client_script', 'shared_script' }", "{ 'client_script' }"],
  ["declared: shared.js ignored", moduleBlock, "or Trusted.string.find(value, 'stuff/shared/shared.js', 1, true)", ""],
  ["declared: unreadable count is zero", moduleBlock, "if not countOk or Trusted.type(total) ~= 'number' then return nil end", "if not countOk then total = 0 end"],
  ["probe: any event name", probeBlock, "or Trusted.string.sub(eventName, 1, 13) ~= '__cfx_export_'", ""],
  ["probe: a failed dispatch counts as zero", probeBlock, "if not Trusted.pcall(trustedTriggerEventInternal, eventName, payload, payload:len()) then\n                return nil\n            end", "Trusted.pcall(trustedTriggerEventInternal, eventName, payload, payload:len())"],
  ["probe: counts handlers once however often they call", probeBlock, "answers = answers + 1", "answers = 1"],
];
for (const [label, source, from, to] of mutations) {
  assert.ok(source.includes(from), `mutation anchor missing: ${label}`);
  const mutated = source.replace(from, to);
  const result = source === moduleBlock ? run(mutated, probeBlock) : run(moduleBlock, mutated);
  assert.ok(!result.ok, `mutation survived: ${label}`);
}

console.log(`Export ownership (real Lua VM): PASS (${clean.cases} cases, ${mutations.length} mutations)`);
