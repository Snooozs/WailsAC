#!/usr/bin/env node
// Equivalence of two shared.lua hot-path shortcuts (2026-10-23). Each runs in a real Lua VM (fengari)
// next to the code it replaced, frozen below as REFERENCE_*, over randomized inputs, and must give the
// same answer on every call:
//   1. provenance.check walks the stack with the classification and frame-verdict cache hits read in
//      the loop (no function call per frame), the class tests as table lookups instead of comparison
//      chains, the direct caller kept in locals instead of a table, and the call-site memo keyed in two
//      levels (path, line) instead of a string built per call.
//   2. validEventName, isCfxLocalExportEvent, installedRpcName and the static part of isIgnoredEvent
//      answer from one per-name record, because all of them depend on the event name alone. The stack part
//      and the Wails export part of isIgnoredEvent stay as they were, so the answers and the export calls
//      must match the pre-memo helpers call for call.
//   3. managedCallerInfo remembers which chunk names are files of this resource, so the frame that
//      names the caller costs a lookup instead of a string rebuild.
//   4. observationDetailKey leaves non-table details after one type test, and the ped target of the
//      observation hooks is picked once instead of through a wrapper per call.
//   5. generateRoutingSignature asks for the network time without building a closure per call, and the
//      executor scan reads each name with rawget directly (rawget on a table cannot throw).
//   6. web/ui.js reads the game canvas back for its 5-second health check only while DevMode is on: the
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
  ["the tail-called wrapper is ignored", "wrapperTail = info.istailcall == true", "wrapperTail = false"],
  ["a cold frame verdict counts as clean", "verdict = provenance.frameVerdict(info, resourceName, path)", "verdict = true"],
  ["a cold classification counts as foreign", "if not cached then cached = { provenance.classify(source) } end", "if not cached then cached = { 'foreign' } end"],
  ["a cold classification loses its resource", "if not cached then cached = { provenance.classify(source) } end", "if not cached then cached = { (provenance.classify(source)) } end"],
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
  ["foreign and forged frames are no longer rejected", "if badClass[class] then", "if false then"],
  ["a forged file is reported as injected", "return class == 'foreign' and 'injected' or class", "return 'injected'"],
  ["the loader is no longer an accepted direct caller", "and directClass ~= 'loader'\n", "\n"],
  ["runtime callers are always accepted", "and not (allowRuntimeCaller and directClass == 'runtime')", "and not (directClass == 'runtime')"],
  ["the first caller is overwritten by a deeper one", "                if not haveDirect then\n                    if class == 'shared' then", "                do\n                    if class == 'shared' then"],
];
for (const [label, from, to] of WALK_MUTANTS) {
  assert.ok(CURRENT_CHECK.includes(from), `mutant anchor missing: ${label}`);
  const mutant = CURRENT_CHECK.replace(from, to);
  const outcome = runWalk(mutant, WALK_TRIALS, true);
  assert.ok(!outcome.ok || outcome.results === undefined, `mutant survived: ${label}`);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`provenance.check mutants (${WALK_MUTANTS.length}) are all caught: PASS`);

// ---- 2. event-name records ---------------------------------------------------------------------------
// The helpers as they were before any name memo (f879692): every call validated and compared again.
const REFERENCE_VALID = String.raw`local validEventName = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))
    return type(eventName) == 'string'
        and #eventName >= 1
        and #eventName <= 160
        and eventName:find('[%z\r\n]') == nil
end
`;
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
const REFERENCE_RPC = String.raw`local function installedRpcName(eventName, name)
    if not validEventName(eventName) then return nil end
    local normalized = originalStringLower(eventName)
    local isRpcTransport = normalized == 'esx:triggerservercallback'
        or normalized == 'qbcore:server:triggercallback'
        or normalized == 'ox_lib:validatecallback'
    if not isRpcTransport then return nil end
    if originalType(name) ~= 'string' or #name < 1 or #name > 160
        or originalStringFind(name, '[%z\r\n]') ~= nil
    then
        return false
    end
    return name
end
`;

const nameValidator = between(shared, "local eventNameMemo = { records = {}, count = 0 }", "\nlocal ignoredEventExact = {");
const nameTables = between(shared, "local ignoredEventExact = {", "\nlocal trustedOxCallbackProtocol = originalStringLower(currentResourceName or '') == 'ox_lib'");
const nameConstants = nameTables.slice(0, nameTables.indexOf("function eventNameMemo.describe("));
assert.ok(nameConstants.includes("local ignoredEventPrefixes = {") && !nameConstants.includes("describe"));
const frameworkHelper = between(shared, "local function isTrustedFrameworkCallbackEvent(eventName)", "\nlocal isCfxLocalExportEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))");
const CURRENT_EXPORT = between(shared, "local isCfxLocalExportEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))", "\nlocal eventSubstitution, eventInverseSubstitution = nil, nil");
const CURRENT_IGNORED = between(shared, "local isIgnoredEvent = function(eventName) LPH_ATTRIBUTES(PRESET(FAST))", "\nlocal function installedRpcName(eventName, name)");
const CURRENT_RPC = between(shared, "local function installedRpcName(eventName, name)", "\nlocal clientCallerProvenance = nil");

const SPECIAL_NAMES = [
  "", "a", "x:y", "ordinary:event", "configured:event", "policy:ignored",
  "onClientResourceStart", "playerSpawned", "entityCreating", "CEvent", "gameEventTriggered",
  "__wails_clientloader:x", "__cfx_internal:x", "__cfx_nui:probe", "txaLogger:x", "txsv:x", "baseevents:x",
  "mapmanager:x", "pmc__callback_retval:x", "_WS:webrtc:x", "__cfx_internal", "txsv", "TXSV:x",
  "__cfx_export_ox_lib_x", "__cfx_export_", "__cfx_export", "__CFX_EXPORT_x", "x__cfx_export_y",
  "ox_lib:validateCallback", "ox_lib:validatecallback", "__ox_cb_inventory:take", "xLib:validateCallback",
  "__xLib_cb_inventory:take", "esx:triggerServerCallback", "ESX:TriggerServerCallback", "esx:triggerservercallbacks",
  "QBCore:Server:TriggerCallback", "qbcore:server:triggercallback", "qbcore:server:triggercallback:x",
  "bad\u0000name", "bad\rname", "bad\nname", "\u0000", "__cfx_export_\nx", "esx:triggerServerCallback\n",
  "a".repeat(159), "a".repeat(160), "a".repeat(161), "__cfx_export_" + "b".repeat(147), "__cfx_export_" + "b".repeat(148),
  "x".repeat(3000),
];
const NON_STRINGS = ["17", "0", "-1", "1.5", "true", "false", "nil", "{}", "function() end", "0/0"];
const RPC_ARGUMENTS = [
  luaString("payload:one"), luaString(""), luaString("a".repeat(160)), luaString("a".repeat(161)),
  luaString("bad\nname"), luaString("bad\u0000name"), "17", "nil", "false", "{}",
];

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
      kind: ["ignore", "export", "valid", "rpc"][Math.floor(random() * 4)],
      argument: RPC_ARGUMENTS[Math.floor(random() * RPC_ARGUMENTS.length)],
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
  return `{${operations.map((op) => `{name=${op.name},kind="${op.kind}",argument=${op.argument},flags=${op.flags},ready=${op.ready},`
    + `clockStep=${op.clockStep},failing=${op.failing},configured=${op.configured}}`).join(",")}}`;
}

function builder(name, parts) {
  return `
  local function ${name}()
    local clock, trace, failing, configured = 0, {}, false, {}
    local function originalGetGameTimer() return clock end
    local originalType, originalStringSub, originalStringLower = type, string.sub, string.lower
    local originalPcall, originalStringGsub, originalStringFind = pcall, string.gsub, string.find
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
    ${parts.validator}
    ${parts.tables}
    ${parts.helper}
    ${parts.exportText}
    ${parts.ignoredText}
    ${parts.rpcText}
    local api = {}
    function api.step(op)
      trustedOxCallbackProtocol, trustedXlibCallbackProtocol = op.flags % 2 == 1, op.flags >= 2
      wailsRuntimeExportsReady, failing = op.ready, op.failing
      clock = clock + op.clockStep
      if op.configured and type(op.name) == 'string' then configured[op.name] = true end
      local fn = op.kind == 'ignore' and isIgnoredEvent or op.kind == 'export' and isCfxLocalExportEvent
        or op.kind == 'valid' and validEventName or installedRpcName
      local before = #trace
      local ok, result = pcall(fn, op.name, op.argument)
      return tostring(ok) .. ':' .. tostring(result) .. ':' .. table.concat(trace, ',', before + 1)
    end
    function api.memoSizes()
      if not eventNameMemo then return 0, 0 end
      local longest = 0
      for key in pairs(eventNameMemo.records) do if #key > longest then longest = #key end end
      return eventNameMemo.count, longest
    end
    return api
  end
`;
}

const OLD_PARTS = {
  validator: REFERENCE_VALID, tables: nameConstants, helper: frameworkHelper,
  exportText: REFERENCE_EXPORT, ignoredText: REFERENCE_IGNORED, rpcText: REFERENCE_RPC,
};
function currentParts(overrides = {}) {
  return {
    validator: nameValidator, tables: nameTables, helper: frameworkHelper,
    exportText: CURRENT_EXPORT, ignoredText: CURRENT_IGNORED, rpcText: CURRENT_RPC, ...overrides,
  };
}

function memoVector(parts, operations) {
  return `
  ${builder("buildOld", OLD_PARTS)}
  ${builder("buildNew", parts)}
  local old, current = buildOld(), buildNew()
  local operations = ${operationsAsLua(operations)}
  local mismatches, ignoredTrue, exportTrue, rpcNames, validTrue, exportCalls = {}, 0, 0, 0, 0, 0
  for index, op in ipairs(operations) do
    local a, b = old.step(op), current.step(op)
    if a ~= b then
      mismatches[#mismatches + 1] = index .. ': ' .. a .. ' ~ ' .. b
      if #mismatches >= 5 then break end
    end
    if op.kind == 'ignore' and a:find('^true:true:') then ignoredTrue = ignoredTrue + 1 end
    if op.kind == 'export' and a:find('^true:true:') then exportTrue = exportTrue + 1 end
    if op.kind == 'valid' and a:find('^true:true:') then validTrue = validTrue + 1 end
    if op.kind == 'rpc' and a:find('^true:[^n]') then rpcNames = rpcNames + 1 end
    if a:sub(-1) ~= ':' then exportCalls = exportCalls + 1 end
  end
  assert(#mismatches == 0, 'name helpers differ from the reference: ' .. table.concat(mismatches, ' | '))
  local _, longestBeforeFlood = current.memoSizes()
  assert(longestBeforeFlood <= 160, 'memo must not keep long names: ' .. longestBeforeFlood)
  for index = 1, 6000 do
    local name = (index % 3 == 0 and 'txsv:' or index % 3 == 1 and '__cfx_export_' or 'flood:') .. index
    local op = { name = name, kind = index % 4 == 0 and 'ignore' or index % 4 == 1 and 'export' or index % 4 == 2 and 'valid' or 'rpc',
      argument = 'x', flags = 0, ready = true, clockStep = 1, failing = false, configured = false }
    local a, b = old.step(op), current.step(op)
    assert(a == b, 'flood: ' .. a .. ' ~ ' .. b)
  end
  local size, longest = current.memoSizes()
  assert(size <= 2048, 'memo must stay bounded: ' .. size)
  assert(longest <= 160, 'memo must not keep long names: ' .. longest)
  return ignoredTrue, exportTrue, exportCalls, rpcNames, validTrue
`;
}

const MEMO_OPERATIONS = makeOperations(0xface5, 9000);
const memoOutcome = runLua(memoVector(currentParts(), MEMO_OPERATIONS), 5);
assert.ok(memoOutcome.ok, `event-name record equivalence: ${memoOutcome.error}`);
const [ignoredTrue, exportTrue, exportCalls, rpcNames, validTrue] = memoOutcome.results;
assert.ok(ignoredTrue > 300 && exportTrue > 100 && exportCalls > 300 && rpcNames > 100 && validTrue > 300,
  `the corpus must reach static ignores, exports, rpc names and the Wails export (got ${memoOutcome.results.join("/")})`);
console.log(`event-name records against the frozen helpers (real Lua VM, ${MEMO_OPERATIONS.length} operations + 6000-name flood): PASS [${memoOutcome.results.join("/")}]`);

// Each mutant of the new helpers has to be caught.
const MEMO_MUTANTS = [
  ["long names are described as valid and stored", "tables",
    "if originalType(eventName) ~= 'string' or #eventName > 160 then return false end", "if originalType(eventName) ~= 'string' then return false end"],
  ["the record table is never bounded", "tables",
    "if eventNameMemo.count >= 2048 then eventNameMemo.records, eventNameMemo.count = {}, 0 end", ""],
  ["names with control characters are valid", "tables",
    "and originalStringFind(eventName, '[%z\\r\\n]') == nil", ""],
  ["empty names are valid", "tables", "if #eventName >= 1 and", "if"],
  ["the export prefix is one character short", "tables",
    "originalStringSub(eventName, 1, 13) == '__cfx_export_'", "originalStringSub(eventName, 1, 12) == '__cfx_export_'"],
  ["exact names are no longer ignored", "tables",
    "local exact = ignoredEventExact[eventName] == true", "local exact = false"],
  ["the prefix list matches one character too many", "tables",
    "originalStringSub(eventName, 1, #candidate) == candidate", "originalStringSub(eventName, 1, #candidate + 1) == candidate"],
  ["the rpc list loses the qbcore transport", "tables",
    "or normalized == 'qbcore:server:triggercallback'", ""],
  ["the rpc list accepts any lowercase suffix", "tables",
    "normalized == 'esx:triggerservercallback'", "originalStringSub(normalized, 1, 3) == 'esx'"],
  ["validEventName answers true for everything", "validator",
    "return record ~= false", "return record ~= nil"],
  ["isIgnoredEvent skips the prefix answer", "ignored",
    "if record.prefix then return true end", ""],
  ["isIgnoredEvent skips the exact answer", "ignored",
    "if record.exact then return true end", ""],
  ["isIgnoredEvent forgets that invalid names are not ignored", "ignored",
    "if record == false then return false end", ""],
  ["isCfxLocalExportEvent answers true for plain names", "export",
    "if record == true or record == false then return false end", "if record == false then return false end\n    if record == true then return true end"],
  ["installedRpcName treats plain names as transports", "rpc",
    "if record == true or record == false or not record.rpc then return nil end", "if record == false then return nil end"],
];
const partOf = { tables: "tables", validator: "validator", ignored: "ignoredText", export: "exportText", rpc: "rpcText" };
for (const [label, where, from, to] of MEMO_MUTANTS) {
  const key = partOf[where];
  const parts = currentParts();
  assert.ok(parts[key].includes(from), `mutant anchor missing: ${label}`);
  parts[key] = parts[key].replace(from, to);
  const outcome = runLua(memoVector(parts, MEMO_OPERATIONS), 5);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`event-name record mutants (${MEMO_MUTANTS.length}) are all caught: PASS`);

// Pins on the shape the hot path relies on.
assert.match(shared, /local eventNameMemo = \{ records = \{\}, count = 0 \}/);
assert.doesNotMatch(shared, /LPH_ATTRIBUTES\(VM\(NONE\)\)/, "shared.lua stays free of VM(NONE)");
assert.match(shared, /function provenance\.check\(nativeName, allowRuntimeCaller\)\n/, "the walk carries no attribute (owner: stays virtualized)");

// ---- 3. managedCallerInfo -----------------------------------------------------------------------------
const CALLER_START = "    local ESCROW_SOURCE = '=?'";
const CALLER_END = "\n    local provenance = {";
const CURRENT_CALLER = between(shared, CALLER_START, CALLER_END);
const CALLER_SHORTCUT = `            local knownFile = ownSourceFiles.files[info.source]
            if knownFile ~= nil then
                local knownLine = tonumber(info.currentline)
                if knownLine and knownLine == originalMathFloor(knownLine)
                    and knownLine >= 1 and knownLine <= 10000000
                then
                    return { file = knownFile, line = knownLine }
                end
            end
`;
const CALLER_STORE = `                    if originalType(info.source) == 'string' then
                        if ownSourceFiles.count >= 512 then ownSourceFiles.files, ownSourceFiles.count = {}, 0 end
                        ownSourceFiles.files[info.source] = relativeSource
                        ownSourceFiles.count = ownSourceFiles.count + 1
                    end
`;
assert.ok(CURRENT_CALLER.includes(CALLER_SHORTCUT) && CURRENT_CALLER.includes(CALLER_STORE));
const REFERENCE_CALLER = CURRENT_CALLER.replace(CALLER_SHORTCUT, "").replace(CALLER_STORE, "")
  .replace(/    -- raw chunk name[^\n]*\n    local ownSourceFiles = \{ files = \{\}, count = 0 \}\n/, "");
assert.ok(!REFERENCE_CALLER.includes("ownSourceFiles"), "the reference is the function without the file memo");

const CALLER_SOURCES = [
  "@@managed_resource/client/main.lua", "@@managed_resource/client/main.lua", "@@managed_resource/client/main.lua",
  "@@managed_resource/client/other.lua", "@@managed_resource/sub\\win.lua", "@@managed_resource/../evil.lua",
  "@@managed_resource/", "@managed_resource/single.lua", "@@managed_resource/" + "d/".repeat(260) + "x.lua",
  "@@managed_resource/new\nline.lua", "@@clientloader: client/loaded.lua", "@@clientloader: client/undeclared.lua",
  "=?", "@@other/x.lua", "@@gg_lib/y.lua", "@@gg_lib/y.txt", "@gg_lib/z.lua", "=injected", "@@someone/else.lua",
];
const CALLER_LINES = ["1", "2", "7", "40", "9999", "0", "-1", "1.5", "'12'", "'x'", "nil", "1e9", "10000000", "10000001"];

function makeCallerTrials(seed, count) {
  const random = mulberry32(seed);
  const trials = [];
  for (let index = 0; index < count; index += 1) {
    const depth = 1 + Math.floor(random() * 6);
    const frames = [];
    for (let level = 0; level < depth; level += 1) {
      const roll = random();
      const source = roll < 0.04 ? "nil" : roll < 0.07 ? "5"
        : luaString(CALLER_SOURCES[Math.floor(random() * CALLER_SOURCES.length)]);
      frames.push(`{source=${source},currentline=${CALLER_LINES[Math.floor(random() * CALLER_LINES.length)]}}`);
    }
    trials.push({ frames: `{${frames.join(",")}}`, escrow: random() < 0.5, repeat: random() < 0.5 });
  }
  return trials;
}

function callerVector(currentText, trials, flood) {
  return `
  ${["Old", "New"].map((tag) => `
  local function build${tag}()
    local originalType, originalStringSub, originalStringGsub = type, string.sub, string.gsub
    local originalStringFind, originalMathFloor, originalStringLower = string.find, math.floor, string.lower
    local currentResourceName = 'managed_resource'
    local originalDebugGetInfo = nil
    local escrowResource = false
    local declaredExternalClientSources = { ['@@other/x.lua'] = true }
    local declaredExternalClientPrefixes = { '@@gg_lib/' }
    local declaredClientloaderSources = { ['client/loaded.lua'] = true }
    local function normalizeDeclaredClientSource(value) return value end
    ${tag === "Old" ? REFERENCE_CALLER : currentText}
    isEscrowResource = function() return escrowResource end
    externalCallsiteVerified = function(info, source, nativeName)
      if source == '@gg_lib/z.lua' and nativeName == 'CreateVehicle' then return 33 end
      return nil
    end
    local api = {}
    function api.call(frames, escrow, withReader)
      escrowResource = escrow
      originalDebugGetInfo = withReader and function(level, options)
        assert(options == 'Sl' and level >= 3, 'stack window')
        local frame = frames[level - 2]
        if frame == nil then return nil end
        return { source = frame.source, currentline = frame.currentline }
      end or nil
      local result = managedCallerInfo('CreateVehicle')
      if result == false then return 'false' end
      if result == nil then return 'nil' end
      return tostring(result.file) .. '|' .. tostring(result.line) .. '|' .. tostring(result.opaque)
    end
    function api.memoCount() return ownSourceFiles and ownSourceFiles.count or 0 end
    return api
  end`).join("\n")}
  local old, current = buildOld(), buildNew()
  local trials = {${trials.map((trial) => `{frames=${trial.frames},escrow=${trial.escrow},repeatCall=${trial.repeat}}`).join(",")}}
  local mismatches, results = {}, {}
  for index, trial in ipairs(trials) do
    for pass = 1, trial.repeatCall and 3 or 1 do
      local a, b = old.call(trial.frames, trial.escrow, true), current.call(trial.frames, trial.escrow, true)
      if a ~= b then
        mismatches[#mismatches + 1] = index .. '/' .. pass .. ': ' .. a .. ' ~ ' .. b
        if #mismatches >= 5 then break end
      end
      local kind = a:match('^[^|]+') == 'false' and 'false' or a:match('^[^|]*%.lua') and 'file' or 'other'
      results[kind] = (results[kind] or 0) + 1
    end
  end
  assert(#mismatches == 0, 'managedCallerInfo differs from the reference: ' .. table.concat(mismatches, ' | '))
  assert(old.call({}, false, false) == current.call({}, false, false), 'missing stack reader')
  assert(current.memoCount() <= 512, 'file memo must stay bounded: ' .. current.memoCount())
  ${flood ? `
  for index = 1, 1500 do
    local frames = { { source = '@@managed_resource/gen/' .. index .. '.lua', currentline = index % 30 + 1 } }
    local a, b = old.call(frames, false, true), current.call(frames, false, true)
    assert(a == b, 'flood: ' .. a .. ' ~ ' .. b)
    assert(current.call(frames, false, true) == a, 'flood second call')
  end
  assert(current.memoCount() <= 512, 'file memo must stay bounded after the flood: ' .. current.memoCount())` : ""}
  return results.file or 0, results['false'] or 0, current.memoCount()
`;
}

const CALLER_TRIALS = makeCallerTrials(0xca11e5, 2500);
const callerOutcome = runLua(callerVector(CURRENT_CALLER, CALLER_TRIALS, true), 3);
assert.ok(callerOutcome.ok, `managedCallerInfo equivalence: ${callerOutcome.error}`);
assert.ok(callerOutcome.results[0] > 1500 && callerOutcome.results[1] > 200 && callerOutcome.results[2] > 0,
  `the corpus must reach files, misses and the memo (got ${callerOutcome.results.join("/")})`);
console.log(`managedCallerInfo against the frozen function (real Lua VM, ${CALLER_TRIALS.length} stacks, repeated calls + 1500-name flood): PASS [${callerOutcome.results.join("/")}]`);

const CALLER_MUTANTS = [
  ["a remembered file skips the line check", CALLER_SHORTCUT, CALLER_SHORTCUT.replace(/if knownLine and knownLine == originalMathFloor\(knownLine\)\n\s+and knownLine >= 1 and knownLine <= 10000000\n\s+then/, "if true then")],
  ["a remembered file ignores the line bounds above", CALLER_SHORTCUT, CALLER_SHORTCUT.replace("knownLine <= 10000000", "knownLine <= 99999999")],
  ["a remembered file accepts fractional lines", CALLER_SHORTCUT, CALLER_SHORTCUT.replace("knownLine == originalMathFloor(knownLine)", "true")],
  ["the memo stores the chunk name instead of the file", CALLER_STORE, CALLER_STORE.replace("= relativeSource", "= sourceName")],
  ["the memo is never bounded", CALLER_STORE, CALLER_STORE.replace("if ownSourceFiles.count >= 512 then ownSourceFiles.files, ownSourceFiles.count = {}, 0 end\n", "")],
  ["the memo shares one slot for every chunk", null, null],
];
for (const [label, from, to] of CALLER_MUTANTS) {
  let mutant;
  if (from === null) {
    mutant = CURRENT_CALLER.split("ownSourceFiles.files[info.source]").join("ownSourceFiles.files[1]");
  } else {
    assert.notEqual(from, to, `mutant is a no-op: ${label}`);
    mutant = CURRENT_CALLER.replace(from, to);
  }
  assert.notEqual(mutant, CURRENT_CALLER, `mutant anchor missing: ${label}`);
  const outcome = runLua(callerVector(mutant, CALLER_TRIALS, true), 3);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`managedCallerInfo mutants (${CALLER_MUTANTS.length}) are all caught: PASS`);

// ---- 4. observationDetailKey and the player-ped target -----------------------------------------------
const REFERENCE_DETAIL = String.raw`local observationDetailKey = function(nativeName, detail) LPH_ATTRIBUTES(PRESET(FAST))
    if originalType(detail) == 'table' and detail.x ~= nil and detail.y ~= nil then
        return originalTostring(originalMathFloor((tonumber(detail.x) or 0) / 10)) .. ':'
            .. originalTostring(originalMathFloor((tonumber(detail.y) or 0) / 10))
    end
    if originalType(detail) == 'table' and detail.entityNetId ~= nil then
        return originalTostring(detail.entityNetId) .. ':' .. originalTostring(detail.value)
    end
    if nativeName == 'SetEntityProofs' and originalType(detail) == 'table' then
        return originalTostring(detail.bulletProof) .. ':' .. originalTostring(detail.fireProof)
            .. ':' .. originalTostring(detail.explosionProof) .. ':' .. originalTostring(detail.collisionProof)
            .. ':' .. originalTostring(detail.meleeProof) .. ':' .. originalTostring(detail.steamProof)
            .. ':' .. originalTostring(detail.p7) .. ':' .. originalTostring(detail.drownProof)
    end
    if nativeName == 'SetVehicleHandlingFloat' and originalType(detail) == 'table' then
        return originalTostring(detail.field) .. ':' .. originalTostring(detail.value)
    end
    return originalTostring(detail)
end
`;
const CURRENT_DETAIL = between(shared, "local observationDetailKey = function(nativeName, detail) LPH_ATTRIBUTES(PRESET(FAST))", "\nlocal vehicleStateDetail");

function detailVector(detailText) {
  return `
  local originalType, originalTostring, originalMathFloor = type, tostring, math.floor
  local function build(text)
    return text
  end
  local accessLog
  local function logged(fields, label)
    return setmetatable({}, { __index = function(_, key)
      accessLog[#accessLog + 1] = label .. '.' .. tostring(key)
      return fields[key]
    end })
  end
  local textual = setmetatable({}, { __tostring = function() return 'textual' end })
  local function newReference()
    ${REFERENCE_DETAIL}
    return observationDetailKey
  end
  local function newCurrent()
    ${detailText}
    return observationDetailKey
  end
  local old, current = newReference(), newCurrent()
  local details = {
    function() return nil end, function() return true end, function() return false end, function() return 0 end,
    function() return 1.5 end, function() return -7 end, function() return 'text' end, function() return '' end,
    function() return textual end, function() return io.stdout end, function() return print end,
    function() return {} end,
    function() return { x = 1, y = 2 } end, function() return { x = 1 } end, function() return { y = 2 } end,
    function() return { x = '55', y = 'abc' } end, function() return { x = 0/0, y = 1 } end,
    function() return { x = 19.9, y = -19.9, entityNetId = 4, value = true } end,
    function() return { entityNetId = 5, value = false } end, function() return { entityNetId = false } end,
    function() return { bulletProof = true, fireProof = false, explosionProof = true, collisionProof = 1,
      meleeProof = 2, steamProof = 3, p7 = 4, drownProof = 5 } end,
    function() return { bulletProof = true } end,
    function() return { field = 'f', value = 3 } end, function() return { field = 'f' } end,
    function() return { x = 1, y = 2, field = 'f', value = 3, bulletProof = true } end,
    function() return logged({ x = 3, y = 4 }, 'a') end, function() return logged({ entityNetId = 9, value = 2 }, 'b') end,
    function() return logged({ bulletProof = 1 }, 'c') end, function() return logged({ field = 'q', value = 8 }, 'd') end,
    function() return logged({}, 'e') end, function() return { x = textual, y = 1 } end,
  }
  local natives = { 'SetEntityProofs', 'SetVehicleHandlingFloat', 'SetEntityHealth', 'SetEntityCoords', 'x' }
  local mismatches, compared, tables = {}, 0, 0
  for _, native in ipairs(natives) do
    for index, make in ipairs(details) do
      local detail = make()
      accessLog = {}
      local oldOk, oldValue = pcall(old, native, detail)
      local oldAccess = table.concat(accessLog, ',')
      accessLog = {}
      local newOk, newValue = pcall(current, native, detail)
      local newAccess = table.concat(accessLog, ',')
      -- Both functions see the very same object, so even an address in the text must match.
      if oldOk ~= newOk or tostring(oldValue) ~= tostring(newValue) or oldAccess ~= newAccess then
        mismatches[#mismatches + 1] = native .. '#' .. index .. ': ' .. tostring(oldValue) .. '|' .. oldAccess
          .. ' ~ ' .. tostring(newValue) .. '|' .. newAccess
        if #mismatches >= 5 then break end
      end
      compared = compared + 1
      if type(detail) == 'table' then tables = tables + 1 end
    end
  end
  assert(#mismatches == 0, 'observationDetailKey differs: ' .. table.concat(mismatches, ' || '))
  return compared, tables
`;
}

const detailOutcome = runLua(detailVector(CURRENT_DETAIL), 2);
assert.ok(detailOutcome.ok, `observationDetailKey equivalence: ${detailOutcome.error}`);
assert.ok(detailOutcome.results[0] >= 150 && detailOutcome.results[1] >= 100, `corpus too small (${detailOutcome.results.join("/")})`);
console.log(`observationDetailKey against the frozen function (real Lua VM, ${detailOutcome.results[0]} value x native pairs, access order included): PASS`);
const DETAIL_MUTANTS = [
  ["non-table details are looked up as tables", "if originalType(detail) ~= 'table' then return originalTostring(detail) end", "if detail == nil then return originalTostring(detail) end"],
  ["non-table details lose their text", "if originalType(detail) ~= 'table' then return originalTostring(detail) end", "if originalType(detail) ~= 'table' then return '' end"],
  ["entity ids are checked before coordinates", "if detail.x ~= nil and detail.y ~= nil then", "if detail.entityNetId == nil and detail.x ~= nil and detail.y ~= nil then"],
  ["the proof key ignores the native name", "if nativeName == 'SetEntityProofs' then", "if nativeName ~= 'SetEntityProofs' then"],
  ["the handling key ignores the native name", "if nativeName == 'SetVehicleHandlingFloat' then", "if true then"],
  ["coordinates are keyed per metre", "/ 10)) .. ':'", "/ 1)) .. ':'"],
];
for (const [label, from, to] of DETAIL_MUTANTS) {
  assert.ok(CURRENT_DETAIL.includes(from), `mutant anchor missing: ${label}`);
  const outcome = runLua(detailVector(CURRENT_DETAIL.replace(from, to)), 2);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`observationDetailKey mutants (${DETAIL_MUTANTS.length}) are all caught: PASS`);
assert.match(shared, /local playerPedTarget = isServer and serverPlayerForPed or clientPed\n/,
  "the ped target is chosen once, not through a wrapper per call");

// ---- 5. routing signature and executor scan --------------------------------------------------------
const REFERENCE_SIGNATURE = String.raw`generateRoutingSignature = function()
        local stamp = 0
        originalPcall(function() stamp = GetNetworkTime() end)
        if originalType(stamp) ~= 'number' or stamp <= lastRoutingStamp then
            stamp = lastRoutingStamp + 1
        end
        lastRoutingStamp = stamp
        routingSequence = routingSequence + 1
        if routingSequence > 65535 then routingSequence = 1000 end
        local plain = string.format('%d:%d', stamp, routingSequence)
        local secret = routingSecretState.client()
        if secret ~= nil then plain = plain .. ':' .. secret end
        return substituteString(plain, eventSubstitution)
    end
`;
const CURRENT_SIGNATURE = between(shared, "    generateRoutingSignature = function()", "\n    local function bootstrapServerSend(");
const MARKED_SIGNATURE = (text) => text.trimEnd();

function signatureVector(signatureText) {
  const factory = (label, text) => `
  local function make${label}(sequenceStart)
    local originalPcall, originalType = pcall, type
    local lastRoutingStamp, routingSequence = 0, sequenceStart
    local eventSubstitution = {}
    for code = 32, 126 do eventSubstitution[string.char(code)] = string.char(158 - code) end
    local secretIndex = 1
    local secrets = { false, string.rep('ab', 16) }
    local routingSecretState = { client = function() return secrets[secretIndex] or nil end }
    local function substituteString(value, mapping) return (string.gsub(tostring(value), '.', mapping)) end
    local generateRoutingSignature
    ${text}
    return generateRoutingSignature, function(index) secretIndex = index end
  end`;
  return `
  ${factory("Old", REFERENCE_SIGNATURE)}
  ${factory("New", signatureText)}
  local timeModes = {
    function(n) return 5000 + n * 7 end, function() return 5000 end, function(n) return 9000 - n end,
    function() error('no network time') end, function() return nil end, function() return 5000.5 end,
    function() return '5000' end, function(n) return 6000 + n, 'second' end, function() return {} end,
    function(n) return n % 3 == 0 and 100 or 8000 + n end, function() return -5 end, function() return 2^40 end,
    function(n) error(7000 + n, 0) end, function(n, ...) return select('#', ...) == 0 and 9500 + n or 1 end,
  }
  local mismatches, calls = {}, 0
  for modeIndex, mode in ipairs(timeModes) do
    for _, start in ipairs({ 1000, 65530, 40000 }) do
      local oldSign, oldSecret = makeOld(start)
      local newSign, newSecret = makeNew(start)
      for n = 1, 40 do
        GetNetworkTime = function(...) return mode(n, ...) end
        if n == 20 then oldSecret(2); newSecret(2) end
        local okA, a = pcall(oldSign)
        local okB, b = pcall(newSign)
        calls = calls + 1
        if okA ~= okB or tostring(a):gsub('^vector:%d+: ', '') ~= tostring(b):gsub('^vector:%d+: ', '') then
          mismatches[#mismatches + 1] = modeIndex .. '/' .. start .. '/' .. n .. ': ' .. tostring(a) .. ' ~ ' .. tostring(b)
          if #mismatches >= 5 then break end
        end
      end
    end
  end
  -- A missing function behaves like a failing one.
  GetNetworkTime = nil
  do
    local oldSign = makeOld(1000)
    local newSign = makeNew(1000)
    for n = 1, 5 do
      local okA, a = pcall(oldSign)
      local okB, b = pcall(newSign)
      calls = calls + 1
      if okA ~= okB or tostring(a):gsub('^vector:%d+: ', '') ~= tostring(b):gsub('^vector:%d+: ', '') then mismatches[#mismatches + 1] = 'nil global: ' .. tostring(a) .. ' ~ ' .. tostring(b) end
    end
  end
  assert(#mismatches == 0, 'routing signature differs: ' .. table.concat(mismatches, ' || '))
  return calls
`;
}

const signatureOutcome = runLua(signatureVector(CURRENT_SIGNATURE), 1);
assert.ok(signatureOutcome.ok, `routing signature equivalence: ${signatureOutcome.error}`);
console.log(`routing signature against the frozen function (real Lua VM, ${signatureOutcome.results[0]} signatures over 15 clock behaviours): PASS`);
const SIGNATURE_MUTANTS = [
  ["a clock that throws a number is used as the time", "if not stampOk or originalType(stamp)", "if originalType(stamp)"],
  ["the clock is ignored", "originalPcall(GetNetworkTime)", "true, 1"],
  ["a monotonic stamp is not enforced", "stamp <= lastRoutingStamp", "stamp < lastRoutingStamp"],
  ["the clock is called with an argument", "originalPcall(GetNetworkTime)", "originalPcall(GetNetworkTime, 1)"],
];
for (const [label, from, to] of SIGNATURE_MUTANTS) {
  assert.ok(CURRENT_SIGNATURE.includes(from), `mutant anchor missing: ${label}`);
  const outcome = runLua(signatureVector(CURRENT_SIGNATURE.replace(from, to)), 1);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`routing signature mutants (${SIGNATURE_MUTANTS.length}) are all caught: PASS`);

const REFERENCE_SCAN = String.raw`function executorGuard.scan(environment, where) LPH_ATTRIBUTES(PRESET(FAST))
        if originalType(environment) ~= 'table' then return end
        for index = 1, #executorGuard.apiNames do
            local apiName = executorGuard.apiNames[index]
            local readOk, value = originalPcall(originalRawget, environment, apiName)
            if readOk and value ~= nil then
                if apiName ~= 'ambani'
                    or originalType(value) == 'table' and originalType(originalRawget(value, 'InjectResource')) == 'function'
                then
                    executorGuard.report(apiName, where)
                end
            end
        end
    end
`;
const CURRENT_SCAN = between(shared, "    function executorGuard.scan(environment, where) LPH_ATTRIBUTES(PRESET(FAST))", "\n    function executorGuard.checkThread(kind)").replace(/^ {4}/, "");

function scanVector(scanText) {
  const factory = (label, text) => `
  local function make${label}()
    local originalType, originalPcall, originalRawget = type, pcall, rawget
    local executorGuard = { apiNames = { 'MachoInjectResource', 'ambani', 'Macho9HookNative', 'Other' }, log = {} }
    function executorGuard.report(apiName, where) executorGuard.log[#executorGuard.log + 1] = apiName .. '@' .. tostring(where) end
    ${text}
    return executorGuard
  end`;
  return `
  ${factory("Old", REFERENCE_SCAN)}
  ${factory("New", scanText)}
  local function proxy(fields) return setmetatable({}, { __index = function(_, key) return fields[key] or 'viaIndex' end,
    __newindex = function() error('read only') end, __metatable = false, __len = function() return 99 end }) end
  local environments = {
    {}, { MachoInjectResource = function() end }, { ambani = true }, { ambani = { InjectResource = function() end } },
    { ambani = { InjectResource = 5 } }, { ambani = {} }, { Other = false }, { Macho9HookNative = 0, Other = 1 },
    proxy({}), proxy({ MachoInjectResource = true }), setmetatable({}, { __index = { ambani = { InjectResource = print } } }),
    'text', 7, nil, true, function() end, { MachoInjectResource = nil, ambani = nil },
  }
  local mismatches, hits = {}, 0
  local old, current = makeOld(), makeNew()
  for round = 1, 3 do
    for index = 1, 17 do
      local environment = environments[index]
      local before = #old.log
      local okA, errA = pcall(old.scan, environment, 'global' .. round)
      local middle = #current.log
      local okB, errB = pcall(current.scan, environment, 'global' .. round)
      local a = table.concat(old.log, ',', before + 1)
      local b = table.concat(current.log, ',', middle + 1)
      if okA ~= okB or a ~= b then
        mismatches[#mismatches + 1] = round .. '/' .. index .. ': ' .. tostring(okA) .. a .. ' ~ ' .. tostring(okB) .. b
      end
      hits = hits + (#old.log - before)
    end
  end
  assert(#mismatches == 0, 'executor scan differs: ' .. table.concat(mismatches, ' || '))
  return hits
`;
}

const scanOutcome = runLua(scanVector(CURRENT_SCAN), 1);
assert.ok(scanOutcome.ok, `executor scan equivalence: ${scanOutcome.error}`);
assert.ok(scanOutcome.results[0] >= 3, `the scan corpus must reach reports (got ${scanOutcome.results[0]})`);
console.log("executor scan against the frozen function (real Lua VM, plain, proxy, metatable and non-table environments): PASS");
const SCAN_MUTANTS = [
  ["the ambani name is reported without the injector", "if apiName ~= 'ambani'", "if false"],
  ["the scan follows metatables", "local value = originalRawget(environment, apiName)", "local value = environment[apiName]"],
  ["non-table environments are scanned", "if originalType(environment) ~= 'table' then return end", ""],
  ["the last name is skipped", "for index = 1, #apiNames do", "for index = 1, #apiNames - 1 do"],
];
for (const [label, from, to] of SCAN_MUTANTS) {
  assert.ok(CURRENT_SCAN.includes(from), `mutant anchor missing: ${label}`);
  const outcome = runLua(scanVector(CURRENT_SCAN.replace(from, to)), 1);
  assert.ok(!outcome.ok, `mutant survived: ${label}`);
}
console.log(`executor scan mutants (${SCAN_MUTANTS.length}) are all caught: PASS`);

// ---- 6. NUI health check ------------------------------------------------------------------------------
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
