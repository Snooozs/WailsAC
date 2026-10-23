#!/usr/bin/env node
// Equivalence of two shared.lua hot-path shortcuts (2026-10-23). Each runs in a real Lua VM (fengari)
// next to the code it replaced, frozen below as REFERENCE_*, over randomized inputs, and must give the
// same answer on every call:
//   1. provenance.check walks the stack with the classification and frame-verdict cache hits read in
//      the loop (no function call per frame), the class tests as table lookups instead of comparison
//      chains, the direct caller kept in locals instead of a table, and the call-site memo keyed in two
//      levels (path, line) instead of a string built per call.
//   2. isCfxLocalExportEvent and the prefix part of isIgnoredEvent answer from a per-name memo, because
//      both depend on the event name alone. The stack part and the Wails export part of isIgnoredEvent
//      stay as they were, so the answers and the export calls must match the old helper call for call.
//   3. web/ui.js reads the game canvas back for its 5-second health check only while DevMode is on: the
//      result reaches the console and nothing else.
// A mutation section proves the comparison would notice a wrong shortcut.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const shared = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

function between(source, start, end) {
  const first = source.indexOf(start);
  assert.ok(first >= 0, `missing start marker: ${start}`);
  const last = source.indexOf(end, first + start.length);
  assert.ok(last > first, `missing end marker: ${end}`);
  return source.slice(first, last);
}

function runLua(source, resultCount) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  source = "LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end " + source;
  // A short chunk name: luaL_loadstring would name the chunk after its whole text, and debug.getinfo
  // then formats that text for every frame of the vector.
  const buffer = to_luastring(source);
  const loadStatus = lauxlib.luaL_loadbuffer(state, buffer, buffer.length, to_luastring("=vector"));
  const loadError = loadStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(loadStatus, lua.LUA_OK, `Lua vector must compile: ${loadError}`);
  const runStatus = lua.lua_pcall(state, 0, resultCount, 0);
  const runError = runStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  if (runStatus !== lua.LUA_OK) return { ok: false, error: runError };
  const results = [];
  for (let offset = resultCount - 1; offset >= 0; offset -= 1) {
    const index = -1 - offset;
    results.push(lua.lua_isnumber(state, index)
      ? lua.lua_tonumber(state, index)
      : to_jsstring(lua.lua_tostring(state, index)));
  }
  lua.lua_close(state);
  return { ok: true, results };
}

function luaString(text) {
  let out = '"';
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code < 32 || code > 126 || char === "\\" || char === '"') {
      assert.ok(code < 256, "test strings stay single-byte");
      out += `\\${String(code).padStart(3, "0")}`;
    } else {
      out += char;
    }
  }
  return `${out}"`;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- 1. provenance.check ----------------------------------------------------------------------------
// The replaced function, verbatim from f879692. Its own memo table keeps the two versions from sharing
// a call-site cache (their shapes differ); classify and frameVerdict stay shared on purpose.
const REFERENCE_CHECK = String.raw`    function provenance.checkReference(nativeName, allowRuntimeCaller)
        local getInfo = provenance.getInfo
        if originalType(getInfo) ~= 'function' then return nil end
        local accounted, direct, wrapperTail = false, nil, false
        for level = 2, 100 do
            local info = getInfo(level, 'Slt')
            if originalType(info) ~= 'table' then break end
            if info.what == 'Lua' or info.what == 'main' then
                local class, resourceName, path = provenance.classify(info.source)
                if class == 'foreign' or class == 'forged-file' then
                    return class == 'foreign' and 'injected' or class
                end
                if resourceName then
                    local verdict = provenance.frameVerdict(info, resourceName, path)
                    if verdict ~= true then return verdict end
                end
                if class == 'shared' then
                    if direct == nil then wrapperTail = info.istailcall == true end
                elseif direct == nil then
                    direct = { class = class, resourceName = resourceName, path = path,
                        line = provenance.toNumber(info.currentline) or -1 }
                end
                if class == 'own' or class == 'external' or class == 'loader' or class == 'wails'
                    or class == 'opaque'
                then
                    accounted = true
                end
            end
        end
        if direct == nil then return 'injected' end
        if direct.class ~= 'own' and direct.class ~= 'external' and direct.class ~= 'loader'
            and direct.class ~= 'wails' and direct.class ~= 'opaque'
            and not (allowRuntimeCaller and direct.class == 'runtime')
        then
            return 'injected'
        end
        if not accounted and not (allowRuntimeCaller and direct.class == 'runtime') then return 'injected' end
        if not wrapperTail and (direct.class == 'own' or direct.class == 'external') then
            local byNative = provenance.callsitesReference[nativeName]
            if not byNative then
                byNative = {}
                provenance.callsitesReference[nativeName] = byNative
            end
            local siteKey = direct.path .. '\0' .. direct.line
            local ok = byNative[siteKey]
            if ok == nil then
                ok = provenance.callsite(direct.resourceName, direct.path, direct.line, nativeName)
                byNative[siteKey] = ok
            end
            if not ok then return 'forged-callsite' end
        end
        return nil
    end
    provenance.callsitesReference = {}
`;

const CHECK_START = "    function provenance.check(nativeName, allowRuntimeCaller)";
const CHECK_END = "    clientCallerProvenance = provenance.check";
const CURRENT_CHECK = between(shared, CHECK_START, CHECK_END);

// Chunk names the walk meets, with what each one is for.
const CHUNKS = [
  "@@managed_resource/client/main.lua",   // own, declared; the file mixes function lines and native lines
  "@@managed_resource/client/plain.lua",  // own, declared; no 'function' on any line, never names a native
  "@@managed_resource/client/missing.lua", // own, declared, file unreadable
  "@@managed_resource/evil.lua",          // own prefix, not declared: forged-file
  "=injected",                            // foreign
  "@@someother/file.lua",                 // foreign (resource not declared)
  "@citizen:/scripting/lua/scheduler.lua", // runtime
  "@@ox_lib/imports/points/client.lua",   // external module of a declared library
  "@@clientloader: client/loaded.lua",    // clientloader chunk, declared
  "@@clientloader: client/undeclared.lua", // clientloader chunk, not declared: forged-file
  "@@Wails/stuff/clientloader/clientloader.lua", // the loader stub
  "=?",                                   // escrow placeholder (opaque when the resource is marked)
];

function makeTrials(seed, count) {
  const random = mulberry32(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  // The mixed file has 'function' on its odd lines, so honest function frames start there.
  const FUNCTION_LINES = [1, 3, 5, 7, 9, 11];
  const trials = [];
  for (let index = 0; index < count; index += 1) {
    const depth = 1 + Math.floor(random() * 7);
    const levels = [];
    for (let level = 0; level < depth; level += 1) {
      // Mostly honest frames, so that deep stacks reach the direct caller and the call-site memo.
      const name = random() < 0.62 ? (random() < 0.8 ? CHUNKS[0] : CHUNKS[Math.floor(random() * 3)]) : pick(CHUNKS);
      const callLine = random() < 0.9 ? 1 + Math.floor(random() * 12) : 13 + Math.floor(random() * 2);
      const functionStyle = random() < 0.55;
      let functionLine = 0;
      if (functionStyle) {
        const honest = FUNCTION_LINES.filter((line) => line <= callLine);
        functionLine = random() < 0.85 && honest.length > 0 ? pick(honest) : 1 + Math.floor(random() * callLine);
      }
      levels.push({ name, callLine, functionLine });
    }
    trials.push({
      levels,
      native: pick(["CreateVehicle", "CreateVehicle", "CreateVehicle", "TriggerEvent", "CreateThread", "NoSuchNative"]),
      allowRuntime: random() < 0.5,
      tail: random() < 0.25,
      tailLeaf: random() < 0.22,
      newFirst: random() < 0.5,
      resetFrames: random() < 0.04,
    });
  }
  return trials;
}

function trialsAsLua(trials) {
  return `{${trials.map((trial) => `{levels={${trial.levels.map((level) =>
    `{name=${luaString(level.name)},callLine=${level.callLine},functionLine=${level.functionLine}}`).join(",")}},`
    + `native=${luaString(trial.native)},allowRuntime=${trial.allowRuntime},tail=${trial.tail},tailLeaf=${trial.tailLeaf},`
    + `newFirst=${trial.newFirst},resetFrames=${trial.resetFrames}}`).join(",")}}`;
}

function nativeLines(mixed) {
  // Twelve lines. In the mixed file the odd lines are functions that name CreateVehicle, line 10 is an
  // alias assignment and line 11 a function that calls through the alias; the even lines name nothing.
  const lines = [];
  for (let number = 1; number <= 12; number += 1) {
    if (!mixed) lines.push(`-- plain ${number}`);
    else if (number === 10) lines.push("local spawn = CreateVehicle");
    else if (number === 11) lines.push("function Aliased() return spawn(1), 0 end");
    else if (number % 2 === 1) lines.push(`function F${number}() CreateVehicle(1) end`);
    else lines.push(`local x${number} = ${number}`);
  }
  return lines.join("\n");
}

function walkVector(checkBlock, trials, escrowMarked) {
  const spliced = shared
    .replace(CURRENT_CHECK, `${checkBlock}\n${REFERENCE_CHECK}`)
    .replace(CHECK_END, `${CHECK_END}\n    TEST_PROVENANCE, TEST_CHECK_NEW, TEST_CHECK_REF = provenance, provenance.check, provenance.checkReference`);
  assert.ok(spliced.includes("TEST_CHECK_REF"), "the splice must reach shared.lua");
  return `
  local callbacks, deferredThread = {}, nil
  local invokingResource = 'executor_resource'
  local clock = 1000
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState() return 'started' end
  function GetGameTimer() return clock end
  local metadata = {
    client_script = { 'client/*.lua', '@ox_lib/init.lua', '@Wails/stuff/shared/shared.lua',
      '@Wails/stuff/clientloader/clientloader.lua' },
    file = { 'data/lazy.lua' },
    clientloader = { 'client/loaded.lua' },
  }
  function GetNumResourceMetadata(_, key) return #(metadata[key] or {}) end
  function GetResourceMetadata(resource, key, index)
    if key == 'wails_shared_escrow' then
      return resource == 'managed_resource' and index == 0 and ${escrowMarked} and '1' or nil
    end
    return (metadata[key] or {})[index + 1]
  end
  FILES = {}
  function LoadResourceFile(resource, path) return FILES[resource .. '/' .. path] end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return #callbacks[eventName]
  end
  function RegisterNetEvent() return true end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  TriggerServerEvent = function() end
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  function CreateVehicle() return 77 end
  Citizen = { InvokeNative = function() return 'native' end }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored() return false end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:ReportInstalledInjection() return true end
  function exports.Wails:ReportInstalledThreadInjection() return true end
  function exports.Wails:ReportInstalledExecutorApi() return true end
  FILES['managed_resource/client/main.lua'] = ${luaString(nativeLines(true))}
  FILES['managed_resource/client/plain.lua'] = ${luaString(nativeLines(false))}
  FILES['ox_lib/imports/points/client.lua'] = ${luaString(nativeLines(true))}
  ${spliced}
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback(GetCurrentResourceName()) end
  if deferredThread then deferredThread() end

  local viaPlain
  local function viaTail(f, name, allow) return viaPlain(f, name, allow) end
  viaPlain = function(f, name, allow) local r = f(name, allow) return r end

  local trials = ${trialsAsLua(trials)}
  local outcomes, mismatches = {}, {}
  for index, trial in ipairs(trials) do
    local levels, runs = trial.levels, {}
    local result = {}
    local function leaf()
      local function once(f)
        if trial.tail then return (viaTail(f, trial.native, trial.allowRuntime)) end
        return (viaPlain(f, trial.native, trial.allowRuntime))
      end
      if trial.resetFrames then TEST_PROVENANCE.frameCount = 8191 end
      if trial.newFirst then
        result.new = once(TEST_CHECK_NEW)
        result.ref = once(TEST_CHECK_REF)
      else
        result.ref = once(TEST_CHECK_REF)
        result.new = once(TEST_CHECK_NEW)
      end
    end
    NEXT_RUN = {}
    for position = #levels, 1, -1 do
      local level = levels[position]
      -- the innermost level can tail-call the wrapper chain: then its own frame is gone and the outermost
      -- shared frame before the next own frame is the tail-called one (return TriggerEvent(...) in a script)
      local body = 'local r = NEXT_RUN[' .. position .. ']() return r'
      if trial.tailLeaf and position == #levels then body = 'return NEXT_RUN[' .. position .. ']()' end
      local code
      if level.functionLine == 0 then
        code = string.rep('\\n', level.callLine - 1) .. body
      else
        code = string.rep('\\n', level.functionLine - 1) .. 'local function f()'
          .. string.rep('\\n', level.callLine - level.functionLine) .. body .. ' end local v = f() return v'
      end
      local chunk, err = load(code, level.name)
      assert(chunk, err)
      NEXT_RUN[position] = position == #levels and leaf or nil
      runs[position] = chunk
    end
    for position = 1, #levels - 1 do NEXT_RUN[position] = runs[position + 1] end
    NEXT_RUN[#levels] = leaf
    runs[1]()
    local verdict = tostring(result.new)
    outcomes[verdict] = (outcomes[verdict] or 0) + 1
    if result.new ~= result.ref then
      mismatches[#mismatches + 1] = index .. ':' .. tostring(result.new) .. '~=' .. tostring(result.ref)
      if #mismatches >= 5 then break end
    end
  end
  assert(#mismatches == 0, 'walk differs from the reference: ' .. table.concat(mismatches, ' '))
  local names = {}
  for verdict, count in pairs(outcomes) do names[#names + 1] = verdict .. '=' .. count end
  table.sort(names)
  return table.concat(names, ',')
`;
}

function runWalk(checkBlock, trials, escrowMarked) {
  return runLua(walkVector(checkBlock, trials, escrowMarked), 1);
}

const WALK_TRIALS = makeTrials(0x5eed1, 1800);
const walkResults = [true, false].map((marked) => {
  const outcome = runWalk(CURRENT_CHECK, WALK_TRIALS, marked);
  assert.ok(outcome.ok, `walk equivalence (escrow marker ${marked}): ${outcome.error}`);
  return outcome.results[0];
});
for (const summary of walkResults) {
  const counts = Object.fromEntries(summary.split(",").map((entry) => entry.split("=")));
  for (const verdict of ["nil", "injected", "forged-file", "forged-line", "forged-function", "forged-callsite"]) {
    assert.ok(Number(counts[verdict]) >= 20, `the random stacks must reach ${verdict} (got ${summary})`);
  }
}
console.log(`provenance.check against the frozen reference (real Lua VM, ${WALK_TRIALS.length} random stacks x 2): PASS [${walkResults[0]}]`);

// Each mutant of the new walk has to be caught by the comparison above.
const WALK_MUTANTS = [
  ["main chunks no longer count as frames", "if what == 'Lua' or what == 'main' then", "if what == 'Lua' then"],
  ["the tail-called wrapper is ignored", "if not haveDirect then wrapperTail = info.istailcall == true end", "if not haveDirect then wrapperTail = false end"],
  ["a cold frame verdict counts as clean", "if verdict == nil then verdict = provenance.frameVerdict(info, resourceName, path) end", "if verdict == nil then verdict = true end"],
  ["a cold classification counts as foreign", "class, resourceName, path = provenance.classify(source)", "class, resourceName, path = 'foreign', nil, nil"],
  ["the call-site memo shares one slot per path", `            local ok = byPath[directLine]
            if ok == nil then
                ok = provenance.callsite(directResource, directPath, directLine, nativeName)
                byPath[directLine] = ok
            end`, `            local ok = byPath[0]
            if ok == nil then
                ok = provenance.callsite(directResource, directPath, directLine, nativeName)
                byPath[0] = ok
            end`],
  ["the call-site memo shares one table per native", `            local byPath = byNative[directPath]
            if not byPath then
                byPath = {}
                byNative[directPath] = byPath
            end`, `            local byPath = byNative[0]
            if not byPath then
                byPath = {}
                byNative[0] = byPath
            end`],
  ["the verdict cache key drops the function line", "byLine[currentLine * 16777216 + (toNumber(info.linedefined) or -1)]", "byLine[currentLine * 16777216]"],
  ["accounted frames stop counting", "if accountedClass[class] then accounted = true end", "if false then accounted = true end"],
  ["foreign and forged frames are no longer rejected", "if badClass[class] then", "if false then"],
  ["a forged file is reported as injected", "return class == 'foreign' and 'injected' or class", "return 'injected'"],
  ["the accounted set loses the loader", "provenance.accountedClass = { own = true, external = true, loader = true,", "provenance.accountedClass = { own = true, external = true,"],
  ["the first caller is overwritten by a deeper one", "elseif not haveDirect then", "else"],
];
for (const [label, from, to] of WALK_MUTANTS) {
  assert.ok(CURRENT_CHECK.includes(from), `mutant anchor missing: ${label}`);
  const mutant = CURRENT_CHECK.replace(from, to);
  const outcome = runWalk(mutant, WALK_TRIALS, true);
  assert.ok(!outcome.ok || outcome.results === undefined, `mutant survived: ${label}`);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`provenance.check mutants (${WALK_MUTANTS.length}) are all caught: PASS`);

// ---- 2. event-name memo -----------------------------------------------------------------------------
const REFERENCE_EXPORT = String.raw`local isCfxLocalExportEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))
    return validEventName(eventName)
        and originalStringSub(eventName, 1, 13) == '__cfx_export_'
end
`;
const REFERENCE_IGNORED = String.raw`local isIgnoredEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))
    if not validEventName(eventName) then return false end
    if ignoredEventExact[eventName] == true
        or ((trustedOxCallbackProtocol or trustedXlibCallbackProtocol)
            and isTrustedFrameworkCallbackEvent(eventName))
    then
        return true
    end
    for index = 1, #ignoredEventPrefixes do
        local prefix = ignoredEventPrefixes[index]
        if originalStringSub(eventName, 1, #prefix) == prefix then return true end
    end
    if not wailsRuntimeExportsReady then return false end
    local cache, now = ignoredEventCache, nil
    if originalType(originalGetGameTimer) == 'function' then now = originalGetGameTimer() end
    if originalType(now) ~= 'number' or cache.resetAt == nil or now < cache.resetAt
        or now - cache.resetAt >= 5000 or cache.count >= 1024
    then
        cache.entries, cache.count, cache.resetAt = {}, 0, now
    end
    local cached = cache.entries[eventName]
    if cached ~= nil then return cached end
    local configuredIgnored = false
    local answered = originalPcall(function()
        configuredIgnored = originalExports.Wails:IsInstalledEventIgnored(eventName) == true
    end)
    if answered and originalType(now) == 'number' then
        cache.entries[eventName] = configuredIgnored
        cache.count = cache.count + 1
    end
    return configuredIgnored
end
`;

const nameValidator = between(shared, "local validEventName = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))", "\nlocal ignoredEventExact = {");
const nameTables = between(shared, "local ignoredEventExact = {", "\nlocal trustedOxCallbackProtocol = originalStringLower(currentResourceName or '') == 'ox_lib'");
const frameworkHelper = between(shared, "local function isTrustedFrameworkCallbackEvent(eventName)", "\nlocal isCfxLocalExportEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))");
const CURRENT_EXPORT = between(shared, "local isCfxLocalExportEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))", "\nlocal eventSubstitution, eventInverseSubstitution = nil, nil");
const CURRENT_IGNORED = between(shared, "local isIgnoredEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))", "\nlocal function installedRpcName(eventName, name)");

const SPECIAL_NAMES = [
  "", "a", "x:y", "ordinary:event", "configured:event", "policy:ignored",
  "onClientResourceStart", "playerSpawned", "entityCreating", "CEvent", "gameEventTriggered",
  "__wails_clientloader:x", "__cfx_internal:x", "__cfx_nui:probe", "txaLogger:x", "txsv:x", "baseevents:x",
  "mapmanager:x", "pmc__callback_retval:x", "_WS:webrtc:x", "__cfx_internal", "txsv", "TXSV:x",
  "__cfx_export_ox_lib_x", "__cfx_export_", "__cfx_export", "__CFX_EXPORT_x", "x__cfx_export_y",
  "ox_lib:validateCallback", "__ox_cb_inventory:take", "xLib:validateCallback", "__xLib_cb_inventory:take",
  "bad\u0000name", "bad\rname", "bad\nname", "\u0000", "__cfx_export_\nx",
  "a".repeat(159), "a".repeat(160), "a".repeat(161), "__cfx_export_" + "b".repeat(147), "__cfx_export_" + "b".repeat(148),
  "x".repeat(3000),
];
const NON_STRINGS = ["17", "0", "-1", "1.5", "true", "false", "nil", "{}", "function() end"];

function makeOperations(seed, count) {
  const random = mulberry32(seed);
  const operations = [];
  for (let index = 0; index < count; index += 1) {
    let name;
    const roll = random();
    if (roll < 0.55) name = luaString(SPECIAL_NAMES[Math.floor(random() * SPECIAL_NAMES.length)]);
    else if (roll < 0.65) name = NON_STRINGS[Math.floor(random() * NON_STRINGS.length)];
    else if (roll < 0.85) name = luaString(`dyn:${Math.floor(random() * 90)}`);
    else name = luaString(`${["txsv:", "__cfx_export_", "mapmanager:", ""][Math.floor(random() * 4)]}n${Math.floor(random() * 5000)}`);
    operations.push({
      name,
      kind: random() < 0.5 ? "ignore" : "export",
      flags: Math.floor(random() * 4),
      ready: random() < 0.8,
      clockStep: random() < 0.1 ? -Math.floor(random() * 9000) : Math.floor(random() * 2500),
      failing: random() < 0.04,
      configured: random() < 0.2,
    });
  }
  return operations;
}

function operationsAsLua(operations) {
  return `{${operations.map((op) => `{name=${op.name},kind="${op.kind}",flags=${op.flags},ready=${op.ready},`
    + `clockStep=${op.clockStep},failing=${op.failing},configured=${op.configured}}`).join(",")}}`;
}

function builder(name, exportText, ignoredText) {
  return `
  local function ${name}()
    local clock, trace, failing, configured = 0, {}, false, {}
    local function originalGetGameTimer() return clock end
    local originalType, originalStringSub, originalStringLower = type, string.sub, string.lower
    local originalPcall, originalStringGsub = pcall, string.gsub
    local trustedOxCallbackProtocol, trustedXlibCallbackProtocol, wailsRuntimeExportsReady = false, false, true
    local originalDebugGetInfo = nil
    local ignoredEventCache = { entries = {}, count = 0, resetAt = nil }
    local exports = { Wails = {} }
    function exports.Wails:IsInstalledEventIgnored(name)
      trace[#trace + 1] = tostring(name)
      if failing then error('export failure', 0) end
      return configured[name] == true
    end
    local originalExports = exports
    ${nameValidator}
    ${nameTables}
    ${frameworkHelper}
    ${exportText}
    ${ignoredText}
    local api = {}
    function api.step(op)
      trustedOxCallbackProtocol, trustedXlibCallbackProtocol = op.flags % 2 == 1, op.flags >= 2
      wailsRuntimeExportsReady, failing = op.ready, op.failing
      clock = clock + op.clockStep
      if op.configured and type(op.name) == 'string' then configured[op.name] = true end
      local fn = op.kind == 'ignore' and isIgnoredEvent or isCfxLocalExportEvent
      local before = #trace
      local ok, result = pcall(fn, op.name)
      return tostring(ok) .. ':' .. tostring(result) .. ':' .. table.concat(trace, ',', before + 1)
    end
    function api.memoSizes()
      if not eventNameMemo then return 0, 0, 0 end
      local longest = 0
      for key in pairs(eventNameMemo.exports) do if #key > longest then longest = #key end end
      for key in pairs(eventNameMemo.prefixes) do if #key > longest then longest = #key end end
      return eventNameMemo.exportCount, eventNameMemo.prefixCount, longest
    end
    return api
  end
`;
}

function memoVector(currentExport, currentIgnored, operations) {
  return `
  ${builder("buildOld", REFERENCE_EXPORT, REFERENCE_IGNORED)}
  ${builder("buildNew", currentExport, currentIgnored)}
  local old, current = buildOld(), buildNew()
  local operations = ${operationsAsLua(operations)}
  local mismatches, ignoredTrue, exportTrue, exportCalls = {}, 0, 0, 0
  for index, op in ipairs(operations) do
    local a, b = old.step(op), current.step(op)
    if a ~= b then
      mismatches[#mismatches + 1] = index .. ': ' .. a .. ' ~ ' .. b
      if #mismatches >= 5 then break end
    end
    if op.kind == 'ignore' and a:find('^true:true:') then ignoredTrue = ignoredTrue + 1 end
    if op.kind == 'export' and a:find('^true:true:') then exportTrue = exportTrue + 1 end
    if a:sub(-1) ~= ':' then exportCalls = exportCalls + 1 end
  end
  assert(#mismatches == 0, 'name helpers differ from the reference: ' .. table.concat(mismatches, ' | '))
  local _, _, longestBeforeFlood = current.memoSizes()
  assert(longestBeforeFlood <= 160, 'memo must not keep long names: ' .. longestBeforeFlood)
  for index = 1, 6000 do
    local name = (index % 3 == 0 and 'txsv:' or index % 3 == 1 and '__cfx_export_' or 'flood:') .. index
    local op = { name = name, kind = index % 2 == 0 and 'ignore' or 'export', flags = 0, ready = true,
      clockStep = 1, failing = false, configured = false }
    local a, b = old.step(op), current.step(op)
    assert(a == b, 'flood: ' .. a .. ' ~ ' .. b)
  end
  local exportSize, prefixSize, longest = current.memoSizes()
  assert(exportSize <= 2048 and prefixSize <= 2048, 'memo must stay bounded: ' .. exportSize .. '/' .. prefixSize)
  assert(longest <= 160, 'memo must not keep long names: ' .. longest)
  return ignoredTrue, exportTrue, exportCalls
`;
}

const MEMO_OPERATIONS = makeOperations(0xface5, 7000);
const memoOutcome = runLua(memoVector(CURRENT_EXPORT, CURRENT_IGNORED, MEMO_OPERATIONS), 3);
assert.ok(memoOutcome.ok, `event-name memo equivalence: ${memoOutcome.error}`);
const [ignoredTrue, exportTrue, exportCalls] = memoOutcome.results;
assert.ok(ignoredTrue > 300 && exportTrue > 150 && exportCalls > 300,
  `the corpus must reach static ignores, exports and the Wails export (got ${memoOutcome.results.join("/")})`);
console.log(`event-name memo against the frozen helpers (real Lua VM, ${MEMO_OPERATIONS.length} operations + 6000-name flood): PASS [${memoOutcome.results.join("/")}]`);

// Each mutant of the new helpers has to be caught.
const MEMO_MUTANTS = [
  ["the export memo answers true for every export-looking string", CURRENT_EXPORT,
    "local isExport = validEventName(eventName)\n        and originalStringSub(eventName, 1, 13) == '__cfx_export_'",
    "local isExport = originalType(eventName) == 'string'\n        and originalStringSub(eventName, 1, 13) == '__cfx_export_'", "export"],
  ["the export memo caches a wrong answer for invalid strings", CURRENT_EXPORT,
    "eventNameMemo.exports[eventName] = isExport", "eventNameMemo.exports[eventName] = true", "export"],
  ["the export memo keeps long names", CURRENT_EXPORT,
    "and #eventName <= 160 then", "then", "export"],
  ["the prefix memo ignores the prefix list", null,
    "if originalStringSub(eventName, 1, #prefix) == prefix then\n            matched = true", "if originalStringSub(eventName, 1, #prefix + 1) == prefix then\n            matched = true", "tables"],
  ["the prefix memo is never bounded", null,
    "if eventNameMemo.prefixCount >= 2048 then eventNameMemo.prefixes, eventNameMemo.prefixCount = {}, 0 end", "", "tables"],
  ["isIgnoredEvent skips the prefix answer", CURRENT_IGNORED,
    "if eventNameMemo.ignoredByPrefix(eventName) then return true end", "", "ignored"],
];
for (const [label, host, from, to, where] of MEMO_MUTANTS) {
  let mutantExport = CURRENT_EXPORT;
  let mutantIgnored = CURRENT_IGNORED;
  let mutantTables = nameTables;
  if (where === "export") {
    assert.ok(mutantExport.includes(from), `mutant anchor missing: ${label}`);
    mutantExport = mutantExport.replace(from, to);
  } else if (where === "ignored") {
    assert.ok(mutantIgnored.includes(from), `mutant anchor missing: ${label}`);
    mutantIgnored = mutantIgnored.replace(from, to);
  } else {
    assert.ok(mutantTables.includes(from), `mutant anchor missing: ${label}`);
    mutantTables = mutantTables.replace(from, to);
  }
  void host;
  const source = memoVector(mutantExport, mutantIgnored, MEMO_OPERATIONS).split(nameTables).join(mutantTables);
  const outcome = runLua(source, 3);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`event-name memo mutants (${MEMO_MUTANTS.length}) are all caught: PASS`);

// Pins on the shape the hot path relies on.
assert.match(shared, /local eventNameMemo = \{ prefixes = \{\}, prefixCount = 0, exports = \{\}, exportCount = 0 \}/);
assert.doesNotMatch(shared, /LPH_ATTRIBUTES\(VM\(NONE\)\)/, "shared.lua stays free of VM(NONE)");
assert.match(shared, /function provenance\.check\(nativeName, allowRuntimeCaller\)\n/, "the walk carries no attribute (owner: stays virtualized)");

// ---- 3. NUI health check ------------------------------------------------------------------------------
const nui = readFileSync(new URL("../Wails/web/ui.js", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const healthCheckStarter = between(nui, "  function startHealthCheck(canvas) {", "\n  /** Sets up the canvas + hook");

function runHealthTicks(source, devMode, alive) {
  const seen = { pixelReads: 0, warnings: [], errors: [], intervalMs: null };
  let tick = null;
  const context = {
    healthCheckInterval: null,
    healthCheckConsecutiveFailures: 0,
    lastHealthCheckOk: false,
    HEALTH_CHECK_FAIL_THRESHOLD: 3,
    gameView: { isAlive: () => alive },
    checkGameViewHealth: () => { seen.pixelReads += 1; return false; },
    window: { __wailsDevMode: devMode },
    setInterval: (callback, ms) => { tick = callback; seen.intervalMs = ms; return 1; },
    clearInterval: () => {},
    console: { warn: (text) => seen.warnings.push(text), error: (text) => seen.errors.push(text), log: () => {} },
  };
  vm.runInNewContext(`${source}\nstartHealthCheck({});`, context);
  assert.equal(typeof tick, "function", "the health check must schedule a tick");
  for (let index = 0; index < 4; index += 1) tick();
  return seen;
}

for (const devMode of [undefined, false, "yes", 1]) {
  const quiet = runHealthTicks(healthCheckStarter, devMode, true);
  assert.equal(quiet.pixelReads, 0, `no canvas readback without DevMode (${String(devMode)})`);
  assert.deepEqual(quiet.errors, [], "nothing to report without DevMode");
  assert.equal(quiet.intervalMs, 5000);
}
const watched = runHealthTicks(healthCheckStarter, true, true);
assert.equal(watched.pixelReads, 4, "DevMode keeps the readback on every tick");
assert.equal(watched.errors.length, 2, "DevMode keeps the escalation after three failed checks in a row");
for (const devMode of [false, true]) {
  const lost = runHealthTicks(healthCheckStarter, devMode, false);
  assert.equal(lost.pixelReads, 0, "a lost context never reads the canvas");
  assert.equal(lost.warnings.length, 4, "the lost-context warning stays on every tick");
}
const ungated = healthCheckStarter.replace("      if (window.__wailsDevMode !== true) return;\n", "");
assert.notEqual(ungated, healthCheckStarter, "mutant anchor missing: the DevMode gate");
assert.ok(runHealthTicks(ungated, false, true).pixelReads > 0, "without the gate the readback runs for everyone");
const gateAt = healthCheckStarter.indexOf("window.__wailsDevMode !== true");
assert.ok(gateAt > 0 && gateAt < healthCheckStarter.indexOf("checkGameViewHealth(canvas)"),
  "the gate must come before the first readback");
// The capture setup still checks the canvas before it hands out a stream.
assert.match(nui, /if \(view && view\.isAlive\(\) && checkGameViewHealth\(canvas, false\)\) return true;/);
assert.match(nui, /if \(!checkGameViewHealth\(source, false\)\) return null;/);
console.log("NUI health check reads the canvas only in DevMode (real function, stubbed page): PASS");
