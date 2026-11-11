#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import nodeVm from "node:vm";
import { spawnSync } from "node:child_process";
import { builtinModules, createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_jsstring, to_luastring } from "fengari";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => fs.readFileSync(path.join(repoRoot, relativePath), "utf8");

function blockBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

const server = read("Wails/stuff/server/server.lua");
const ingress = read("Wails/stuff/server/ingress.js");
const manifest = read("Wails/fxmanifest.lua");
const buildScript = read("scripts/build-resource.mjs");
const updateBlock = blockBetween(
  server,
  "local UPDATE_REQUIRED_FILES = {",
  "local function checkMetatables()",
);
const integrityBlock = blockBetween(
  server,
  "local INTEGRITY_CHECK_FILES = {",
  "local function verifyIntegrity()",
);

const requiredPaths = [
  "stuff/client/client.lua",
  "stuff/clientloader/clientloader.lua",
  "web/ui.html",
  "web/ui.js",
  "stuff/shared/shared.lua",
  "stuff/shared/shared.js",
  "stuff/server/ingress.js",
  "stuff/server/server.lua",
  "fxmanifest.lua",
];
for (const requiredPath of requiredPaths) {
  assert.match(updateBlock, new RegExp(`'${requiredPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
  assert.match(integrityBlock, new RegExp(`'${requiredPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
}
assert.ok(
  updateBlock.indexOf("'fxmanifest.lua'") > updateBlock.indexOf("'stuff/server/server.lua'"),
  "fxmanifest/version commit must be the last activated signed file",
);
assert.match(updateBlock, /local stagePath = f\.path \.\. '\.wails-update-stage'/);
assert.match(updateBlock, /writeUpdateFileExactly\(\s*stagePath,\s*f\.content/s);
assert.match(updateBlock, /rollbackActivatedUpdate\(\s*originalFiles,\s*attemptedPaths/s);
assert.match(updateBlock, /finalReadback ~= stagedFiles\[f\.path\]/);
assert.match(updateBlock, /manifestVersion ~= result\.version/);

assert.match(ingress, /const WebSocket = require\('ws'\)/);
assert.match(ingress, /const nodeCrypto = require\('node:crypto'\)/);
assert.doesNotMatch(ingress, /\bconst crypto\s*=/);
assert.doesNotMatch(
  ingress,
  /^(?!\s*\/\/).*require\('(?:crypto|http|https|child_process)'\)/m,
);
assert.doesNotMatch(ingress, /global\.WebSocket/);
assert.doesNotMatch(ingress, /WebSocket not available/);
assert.match(manifest, /node_version '22'/);
assert.match(
  server,
  /AddEventHandler\('playerConnecting',[\s\S]*?end\)\s+do\s+local players = GetPlayers\(\)/,
);
assert.doesNotMatch(server, /end\)\s*\(function\(players\)/);
assert.match(buildScript, /import \{ build as esbuild \} from "esbuild"/);
assert.match(buildScript, /target: "node22"/);
assert.match(buildScript, /"process\.env\.WS_NO_BUFFER_UTIL": "true"/);
assert.match(buildScript, /"process\.env\.WS_NO_UTF_8_VALIDATE": "true"/);
assert.match(buildScript, /Unsigned external server runtime dependency remained/);
assert.doesNotMatch(buildScript, /fs\.cpSync\(WS_PACKAGE_DIR/);
assert.match(buildScript, /path\.join\("stuff", "server", "\.evidence-spool"\)/);
assert.match(
  buildScript,
  /relativePath === runtimeDirectory[\s\S]*relativePath\.startsWith\(`\$\{runtimeDirectory\}\$\{path\.sep\}`\)/,
);

// Exercise the exact Lua updater implementation with an in-memory SaveResourceFile/
// LoadResourceFile pair. This proves staging failure leaves active bytes untouched and an
// activation failure rolls every already-written file back byte-for-byte.
const luaVector = `
local resourceName = 'Wails'
local WAILS_VERSION = '0.2.1'
local storage = {}
local updateResult = nil
local WailsSessionSecurityPrivate = {}
local failStagePath = nil
local failActivationPath = nil
local activationFailureConsumed = false
local saveCalls = 0
local ensureCalls = 0
local hardLocks = {}
local warnings = {}
local loadCounts = {}
local corruptPath = nil
local corruptFromLoad = nil
local failStageOnlyForUpdate = false
local probeSaves = 0
local ingressCalls = 0
local notices = {}
local clock = 1000
local function GetGameTimer() return clock end
WailsSessionSecurityPrivate.timerElapsed = function(later, earlier) return math.max(0, later - earlier) end
WailsSessionSecurityPrivate.emitSupportNotice = function(category, message)
    notices[#notices + 1] = { category = category, message = message }
    return true
end

local function resetStorage()
    storage = {}
    for _, path in ipairs({
        'stuff/client/client.lua',
        'stuff/clientloader/clientloader.lua',
        'web/ui.html',
        'web/ui.js',
        'stuff/shared/shared.lua',
        'stuff/shared/shared.js',
        'stuff/server/ingress.js',
        'stuff/server/server.lua',
        'fxmanifest.lua',
    }) do
        storage[path] = 'old:' .. path
    end
    failStagePath = nil
    failActivationPath = nil
    activationFailureConsumed = false
    saveCalls = 0
    ensureCalls = 0
    hardLocks = {}
    warnings = {}
    loadCounts = {}
    corruptPath = nil
    corruptFromLoad = nil
    failStageOnlyForUpdate = false
    probeSaves = 0
    ingressCalls = 0
    notices = {}
    WailsSessionSecurityPrivate.controlPlaneSessionMode = nil
    local writeState = WailsSessionSecurityPrivate.updateWriteState
    if writeState then
        writeState.probeAt, writeState.failedAt, writeState.failedVersion = nil, nil, nil
        writeState.warnedAt = {}
    end
end

local function warned(phase, filePath)
    for _, message in ipairs(warnings) do
        if message:find(phase, 1, true) and message:find(filePath, 1, true) then return true end
    end
    return false
end

local function warnedAboutFailure()
    for _, message in ipairs(warnings) do
        if message:find('failed', 1, true) or message:find('changed', 1, true) then return true end
    end
    return false
end

local function newFiles(version)
    return {
        { path = 'stuff/client/client.lua', content = 'new:stuff/client/client.lua' },
        { path = 'stuff/clientloader/clientloader.lua', content = 'new:stuff/clientloader/clientloader.lua' },
        { path = 'web/ui.html', content = 'new:web/ui.html' },
        { path = 'web/ui.js', content = 'new:web/ui.js' },
        { path = 'stuff/shared/shared.lua', content = 'new:stuff/shared/shared.lua' },
        { path = 'stuff/shared/shared.js', content = 'new:stuff/shared/shared.js' },
        { path = 'stuff/server/ingress.js', content = 'new:stuff/server/ingress.js' },
        { path = 'stuff/server/server.lua', content = 'new:stuff/server/server.lua' },
        { path = 'fxmanifest.lua', content = "version '" .. version .. "'\\n" },
    }
end

local function trustedSaveResourceFile(_, filePath, content)
    local probe = content:sub(1, 17) == 'wails write probe'
    if probe then probeSaves = probeSaves + 1 else saveCalls = saveCalls + 1 end
    if filePath == failStagePath and (not failStageOnlyForUpdate or not probe) then return false end
    if filePath == failActivationPath
        and content == 'new:' .. filePath
        and not activationFailureConsumed
    then
        activationFailureConsumed = true
        return false
    end
    storage[filePath] = content
    return true
end

local function trustedLoadResourceFile(_, filePath)
    loadCounts[filePath] = (loadCounts[filePath] or 0) + 1
    if filePath == corruptPath and loadCounts[filePath] >= corruptFromLoad then return 'corrupt' end
    return storage[filePath]
end

local function callIngress()
    ingressCalls = ingressCalls + 1
    return updateResult
end

local function ingress()
    return { wailsGetUpdate = function() end }
end

local function logDev() end
local function logWarn(message) warnings[#warnings + 1] = tostring(message) end
local function logOk() end
local function lockProtectionGate(reason)
    hardLocks[#hardLocks + 1] = reason
end
local trustedExecuteCommand = function()
    ensureCalls = ensureCalls + 1
end
local Citizen = {
    SetTimeout = function(_, callback) callback() end,
}

${updateBlock}

resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
local scheduled, complete = checkForUpdate()
assert(scheduled == true and complete == true)
assert(ensureCalls == 1)
for _, file in ipairs(updateResult.files) do
    assert(storage[file.path] == file.content)
    assert(storage[file.path .. '.wails-update-stage'] == file.content)
end
assert(not warnedAboutFailure(), 'a successful update must not warn about a failure')

-- Every local failure after the download must reach the console without DevMode, naming the file.
resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
storage['web/ui.html'] = nil
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(saveCalls <= 2)
assert(warned('snapshot failed', 'web/ui.html'), 'snapshot failure must be a console warning')

resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
failStagePath = 'web/ui.html.wails-update-stage'
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(ensureCalls == 0)
for _, file in ipairs(updateResult.files) do
    assert(storage[file.path] == 'old:' .. file.path)
end
assert(warned('staging failed', 'web/ui.html'), 'staging failure must be a console warning')
assert(warned('write_failed', 'web/ui.html'), 'the warning must carry the write error')

resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
corruptPath = 'web/ui.js.wails-update-stage'
-- The write probe reads this stage path back first, staging reads it twice after that.
corruptFromLoad = 3
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
for _, file in ipairs(updateResult.files) do
    assert(storage[file.path] == 'old:' .. file.path)
end
assert(warned('staging readback changed', 'web/ui.js'), 'a changed stage readback must be a console warning')

resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
failActivationPath = 'web/ui.js'
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(activationFailureConsumed == true)
assert(ensureCalls == 0)
assert(#hardLocks == 0)
for _, file in ipairs(updateResult.files) do
    assert(storage[file.path] == 'old:' .. file.path)
end
assert(warned('activation failed', 'web/ui.js'), 'activation failure must be a console warning')

resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
corruptPath = 'stuff/shared/shared.js'
corruptFromLoad = 3
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(ensureCalls == 0)
assert(warned('final verification failed', 'stuff/shared/shared.js'),
    'final verification failure must be a console warning')

resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.3', files = newFiles('0.2.2') }
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(saveCalls == 0)

-- An update-only session whose folder is not writable never downloads the bundle it cannot install.
resetStorage()
WailsSessionSecurityPrivate.controlPlaneSessionMode = 'update_only'
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
failStagePath = 'stuff/client/client.lua.wails-update-stage'
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(ingressCalls == 0, 'an update-only session must not download an update it cannot write')
assert(warned('cannot write its own files', 'stuff/client/client.lua.wails-update-stage'))
assert(warned('write_failed', 'not downloaded until this is fixed'))
assert(#notices == 1 and notices[1].category == 'Resource update', 'the panel gets one notice')
for _, file in ipairs(updateResult.files) do assert(storage[file.path] == 'old:' .. file.path) end
-- Inside the probe cache window: no new probe writes, no repeated warning.
local probesBefore, warningsBefore = probeSaves, #warnings
clock = clock + 1000
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false and ingressCalls == 0)
assert(probeSaves == probesBefore, 'the probe result is cached briefly')
assert(#warnings == warningsBefore, 'the warning is throttled')
-- Once the folder is writable again and the cache expired, the update proceeds normally.
failStagePath = nil
clock = clock + 20000
scheduled, complete = checkForUpdate()
assert(scheduled == true and complete == true and ingressCalls == 1)

-- A full session keeps its normal check when the folder is not writable: an up-to-date server boots.
resetStorage()
updateResult = { ok = true, upToDate = true }
failStagePath = 'fxmanifest.lua.wails-update-stage'
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == true, 'an up-to-date server is not held back by the probe')
assert(ingressCalls == 1)
assert(warned('Updates and saved bans fail', 'fxmanifest.lua.wails-update-stage'))

-- A failure after the download pauses further downloads instead of fetching the bundle again at once.
resetStorage()
updateResult = { ok = true, upToDate = false, version = '0.2.2', files = newFiles('0.2.2') }
failStagePath = 'web/ui.js.wails-update-stage'
failStageOnlyForUpdate = true
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false and ingressCalls == 1)
assert(warned('staging failed', 'web/ui.js'))
assert(#notices == 1 and notices[1].category == 'Resource update')
clock = clock + 60000
scheduled, complete = checkForUpdate()
assert(scheduled == false and complete == false)
assert(ingressCalls == 1, 'the same update must not be downloaded again right away')
assert(warned('downloaded again in 4 minute', '0.2.2'))
local backoffWarnings = #warnings
clock = clock + 60000
scheduled, complete = checkForUpdate()
assert(ingressCalls == 1 and #warnings == backoffWarnings, 'the pause warning is throttled')
failStagePath = nil
clock = clock + 180000
scheduled, complete = checkForUpdate()
assert(scheduled == true and complete == true and ingressCalls == 2, 'the pause ends after five minutes')

local sparse = newFiles('0.2.2')
sparse[2] = nil
local validated = validateUpdateFiles(sparse)
assert(validated == nil)
return true
`;

const vm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(vm);
const loadStatus = lauxlib.luaL_loadstring(vm, to_luastring(luaVector));
const loadError = loadStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(vm, -1));
assert.equal(loadStatus, lua.LUA_OK, `updater vector must compile: ${loadError}`);
const runStatus = lua.lua_pcall(vm, 0, 1, 0);
const runError = runStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(vm, -1));
assert.equal(runStatus, lua.LUA_OK, `updater vector must run: ${runError}`);
assert.equal(lua.lua_toboolean(vm, -1), true);
lua.lua_close(vm);

// An update-only session may send exactly one log category; server.lua and the panel must agree on it.
const wsProtocol = read("Panel/apps/ingress-api/src/ws-protocol.ts");
const panelUpdateCategory = /UPDATE_ONLY_NOTICE_CATEGORY = "([^"]+)"/.exec(wsProtocol)?.[1];
const resourceUpdateCategory = /UPDATE_NOTICE_CATEGORY = '([^']+)'/.exec(server)?.[1];
assert.ok(panelUpdateCategory, "ws-protocol.ts must define UPDATE_ONLY_NOTICE_CATEGORY");
assert.equal(resourceUpdateCategory, panelUpdateCategory,
  "server.lua's update notice category must match what the panel accepts on an update-only session");
assert.match(server, /local function checkForUpdate\(\)\s*\n\s*if not WailsSessionSecurityPrivate\.updateDownloadAllowed\(GetGameTimer\(\)\) then return false, false end/,
  "the write probe and the pause run before the bundle is requested");

const luraphPaths = [
  "stuff/client/client.lua",
  "stuff/server/server.lua",
  "stuff/shared/shared.lua",
  "stuff/clientloader/clientloader.lua",
];
// The development test bridge executes Lua sent by a local agent inside a game client. It lives
// outside Wails/ and must never be pulled into a build.
assert.doesNotMatch(buildScript, /test[\\/]MCP/, "the build must not reference the test bridge");
const artifactRoot = path.join(repoRoot, "dist");
if (fs.existsSync(artifactRoot)) {
  const artifactEntries = fs.readdirSync(artifactRoot, { recursive: true }).map((entry) => String(entry));
  assert.ok(
    !artifactEntries.some((entry) => entry.includes("testbridge") || entry.includes("MCP")),
    "the test bridge must never appear in the build artifact",
  );
}

const bootstrapPath = "stuff/clientloader/clientloader.lua";
// clientloader.lua was exempted from Luraph 2026-07 (a per-target VM stalled the auto
// clientloader's first broker request, "Awaiting scripts"), put on Luraph like every other Lua
// file 2026-09-26, then moved to the Wails Obfuscator 2026-11-05 for the same per-resource-load
// cost reason as shared.lua (scripts/shared-obfuscation.mjs). It only joins the manual Luraph
// checklist under --legacy-luraph, same as shared.lua.
assert.match(buildScript, /const CLIENTLOADER_LUA_REL = path\.join\("stuff", "clientloader", "clientloader\.lua"\)/);
const luraphListBlock = blockBetween(buildScript, "const LURAPH_FILES_REL = [", "const RUNTIME_STATE_RELS");
assert.match(luraphListBlock, /\.\.\.\(LEGACY_LURAPH \? \[SHARED_LUA_REL, CLIENTLOADER_LUA_REL\] : \[\]\)/);
assert.doesNotMatch(buildScript, /clientloader\/clientloader\.lua must remain verbatim/);

// The bootstrap's request loop must arm its deadline before the first request, not on the first
// server answer. server.lua's broker stays silent while the Wails session is not ready, so a
// deadline that only starts once a reply arrives can never fire: the loop then retries once per
// second forever, the target resource's scripts never run, and nothing reports the stall.
// Every payload goes through the single ordered per-player queue. The old size threshold sent small
// payloads immediately, which let a small dependent resource execute before the large framework core
// it takes exports from at file scope.
assert.doesNotMatch(server, /latentThreshold/, "the size-based delivery bypass must be gone");
assert.doesNotMatch(server, /wails_clientloader_threshold/, "the bypass convar must be gone");
// Transfers are pipelined: the worker never parks on execution (the client orders that), so a late
// resource waits behind every earlier one and its deadline may only fire on a stall.
assert.doesNotMatch(server, /deadlineExpired|Hold the queue/, "the transfer worker must not wait for execution");
assert.match(
  server,
  /until state\.completions == completions\s*\n\s*WailsSessionSecurityPrivate\.failAutoClientLoaderPlayer/,
  "the delivery deadline must restart whenever any resource of the player completes",
);

// AGENTS.md requires a rate class per message kind. The broker's five client-driven events are the
// only unauthenticated inbound surface the loader has, and `request` is amplifying.
for (const [eventField, rateClass] of [
  ["requestEvent", "clientloader"],
  ["failureEvent", "clientloader"],
  ["successEvent", "clientloader"],
  ["chunkAckEvent", "clientloaderack"],
  ["bootstrapEvent", "clientloaderack"],
]) {
  const handler = server.slice(
    server.indexOf(`autoClientLoaderBroker.${eventField}, function`),
    server.indexOf(`autoClientLoaderBroker.${eventField}, function`) + 600,
  );
  assert.match(
    handler,
    new RegExp(`allowRequest\\(targetId, '${rateClass}'\\)`),
    `${eventField} must be rate limited through the ${rateClass} bucket`,
  );
}
assert.match(server, /clientloader = \{ burst = \d+, window = \d+ \}/);
assert.match(server, /clientloaderack = \{ burst = \d+, window = \d+ \}/);
// FXServer silently drops a player's net events past its rate limit. Chunk ACKs travel as one list
// per control frame (never one event per chunk), and success is repeated until the server confirms.
assert.match(server, /autoClientLoaderBroker\.chunkAckEvent, function\(acks\)/);
assert.match(server, /#acks > 512/);
assert.match(
  server,
  /state\.completed\[targetResource\] == true then\s*\n\s*TriggerClientEvent\(\s*\n\s*WailsSessionSecurityPrivate\.autoClientLoaderBroker\.successAckEvent/,
);

// A restarted resource has to be servable again, or its fresh bootstrap waits for a payload the
// broker will never send and the player is dropped when the client-side deadline fires.
assert.match(
  server,
  /AddEventHandler\('onResourceStart', function\(startedResource\)[\s\S]*forgetAutoClientLoaderResource\(startedResource\)/,
);

const bootstrapSource = read(`Wails/${bootstrapPath}`);

// One broken file must not cost every joining player their session.
assert.doesNotMatch(bootstrapSource, /reportFailure\('syntax_error'/);
assert.doesNotMatch(bootstrapSource, /reportFailure\('runtime_error'/);
// Resource start events already fired before the payload arrived; re-emit them or every
// AddEventHandler('onResourceStart', ...) initialiser in the payload is dead code.
assert.match(bootstrapSource, /'onClientResourceStart', 'onResourceStart'/);

// The request loop now lives in Wails' client chunk; the stub only pulls its finished payload.
const clientChunk = read("Wails/stuff/client/client.lua");
assert.match(
  clientChunk,
  /state = \{ phase = 'requesting', lastProgressAt = readClientTimer\(\), nextSendAt = 0 \}/,
  "clientloader request loop must set lastProgressAt before its first request",
);
assert.match(
  clientChunk,
  /now - state\.lastProgressAt >= CL\.timeoutMs then\s*\n\s*CL\.fail\(resource, state, 'initialization_timeout'/,
);
// The stub must carry no protocol: no server events, no token handling, no checksums.
assert.doesNotMatch(bootstrapSource, /TriggerServerEvent|RegisterNetEvent|deliveryToken|checksum/);
assert.match(bootstrapSource, /exports\.Wails:ClientLoaderPoll\(\)/);
const sourceLuaHashes = () => Object.fromEntries(
  luraphPaths.map((relativePath) => [
    relativePath,
    crypto.createHash("sha256")
      .update(fs.readFileSync(path.join(repoRoot, "Wails", relativePath)))
      .digest("hex"),
  ]),
);
let stableSourceHashes = null;
for (let attempt = 1; attempt <= 3; attempt += 1) {
  const hashesBeforeBuild = sourceLuaHashes();
  // --legacy-luraph: CI has no Wails Obfuscator binary; the obfuscated shared.lua/clientloader.lua are pinned by
  // test-shared-obfuscated.mjs.
  const build = spawnSync(process.execPath, ["scripts/build-resource.mjs", "--legacy-luraph"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(
    build.status,
    0,
    `production resource build must pass:\n${build.stdout}\n${build.stderr}`,
  );
  const hashesAfterBuild = sourceLuaHashes();
  if (JSON.stringify(hashesBeforeBuild) === JSON.stringify(hashesAfterBuild)) {
    stableSourceHashes = hashesAfterBuild;
    break;
  }
}
assert.ok(stableSourceHashes, "Lua sources kept changing during three consecutive artifact builds");

const distRoot = path.join(repoRoot, "dist", "Wails");
const distIngressPath = path.join(distRoot, "stuff", "server", "ingress.js");
const distSharedJsPath = path.join(distRoot, "stuff", "shared", "shared.js");
const sourceBootstrap = fs.readFileSync(path.join(repoRoot, "Wails", bootstrapPath), "utf8");
const distBootstrap = fs.readFileSync(path.join(distRoot, bootstrapPath), "utf8");
const distIngress = fs.readFileSync(distIngressPath, "utf8");
const distSharedJs = fs.readFileSync(distSharedJsPath, "utf8");
assert.equal(distBootstrap, sourceBootstrap, "the tiny Auto Clientloader bootstrap must stay verbatim");
assert.doesNotMatch(distBootstrap, /\bLPH_[A-Z_]+\b/, "the per-resource bootstrap must not contain a Luraph VM");
assert.ok(distIngress.length > 100_000, "obfuscated ingress.js must contain the bundled ws runtime");
assert.doesNotMatch(distIngress, /^[ \t]+\S/m, "the multi-line script literals must be folded into encoded strings, not left as readable lines");
assert.ok(!distIngress.includes("ErrorActionPreference"), "the Windows repair script must not stay readable in the built ingress.js");
assert.ok(distIngress.split("\n").length <= 3, "the built ingress.js is a single obfuscated line apart from at most a trailing newline");
assert.equal(fs.existsSync(path.join(distRoot, "node_modules")), false);
assert.equal(fs.existsSync(path.join(distRoot, "web", "ui.html")), true);
assert.match(
  fs.readFileSync(path.join(distRoot, "THIRD-PARTY-NOTICES.txt"), "utf8"),
  /ws 8\.21\.0[\s\S]*Copyright \(c\) 2011 Einar Otto Stangvik[\s\S]*Permission is hereby granted/,
);
assert.doesNotMatch(
  distIngress,
  /\brequire\s*\(\s*["'](?:ws|bufferutil|utf-8-validate)["']\s*\)/,
);
assert.match(
  fs.readFileSync(path.join(distRoot, "fxmanifest.lua"), "utf8"),
  /node_version '22'/,
);

const syntax = spawnSync(process.execPath, ["--check", distIngressPath], {
  cwd: repoRoot,
  encoding: "utf8",
});
assert.equal(syntax.status, 0, `built ingress.js syntax failed:\n${syntax.stderr}`);
const sharedSyntax = spawnSync(process.execPath, ["--check", distSharedJsPath], {
  cwd: repoRoot,
  encoding: "utf8",
});
assert.equal(sharedSyntax.status, 0, `built shared.js syntax failed:\n${sharedSyntax.stderr}`);

const builtSharedObservations = [];
const builtSharedClientSandbox = {
  Date,
  Map,
  exports: {
    Wails: {
      ObserveInstalledAction(nativeName, detail) {
        builtSharedObservations.push({ nativeName, detail });
        return true;
      },
    },
  },
  GetGameTimer: () => 1000,
  GetVehiclePedIsIn: () => 55,
  IsDuplicityVersion: () => false,
  PlayerId: () => 4,
  PlayerPedId: () => 44,
  SetVehicleFixed: () => true,
  GiveWeaponToPed: () => true,
};
builtSharedClientSandbox.globalThis = builtSharedClientSandbox;
nodeVm.runInNewContext(distSharedJs, builtSharedClientSandbox, {
  filename: distSharedJsPath,
  timeout: 5_000,
});
// The client only observes natives Wails consumes there (clientObservedNatives); a repair is not
// one of them, a weapon grant is.
builtSharedClientSandbox.SetVehicleFixed(55);
builtSharedClientSandbox.GiveWeaponToPed(44, 453432689);
assert.deepEqual(builtSharedObservations, [{
  nativeName: "GiveWeaponToPed",
  detail: 453432689,
}]);

const builtInstallerFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-built-installer-"));
try {
  const resourcePath = path.join(builtInstallerFixtureRoot, "fixture");
  fs.mkdirSync(resourcePath);
  const manifestPath = path.join(resourcePath, "fxmanifest.lua");
  fs.writeFileSync(manifestPath, "fx_version 'cerulean'\nclient_script 'client.lua'\n", "utf8");
  const installer = spawnSync(process.execPath, [distSharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({
      mode: "install",
      autoClientLoader: false,
      ignoredResources: [],
      resources: [{
        name: "fixture",
        path: resourcePath,
        manifest: "fxmanifest.lua",
        hasLua: true,
        hasJs: false,
        ignore: false,
        scripts: { client: ["client.lua"], server: [], shared: [] },
      }],
    }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(installer.status, 0, `obfuscated shared installer failed:\n${installer.stdout}\n${installer.stderr}`);
  assert.equal(JSON.parse(installer.stdout).installed, 1);
  assert.match(fs.readFileSync(manifestPath, "utf8"), /@Wails\/stuff\/shared\/shared\.lua/);

  const uninstaller = spawnSync(process.execPath, [distSharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({
      mode: "uninstall",
      autoClientLoader: false,
      ignoredResources: [],
      resources: [{
        name: "fixture",
        path: resourcePath,
        manifest: "fxmanifest.lua",
        hasLua: true,
        hasJs: false,
        ignore: false,
        scripts: { client: ["client.lua"], server: [], shared: [] },
      }],
    }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(uninstaller.status, 0, `obfuscated shared uninstaller failed:\n${uninstaller.stdout}\n${uninstaller.stderr}`);
  assert.equal(JSON.parse(uninstaller.stdout).removed, 1);
  assert.doesNotMatch(fs.readFileSync(manifestPath, "utf8"), /@Wails\/stuff\//);
} finally {
  fs.rmSync(builtInstallerFixtureRoot, { recursive: true, force: true });
}

const nativeRequire = createRequire(import.meta.url);
const allowedBuiltins = new Set(
  builtinModules.flatMap((name) => [name, name.replace(/^node:/, ""), `node:${name.replace(/^node:/, "")}`]),
);
const registeredExports = new Map();
const runtimeSandbox = {
  Buffer,
  URL,
  TextDecoder,
  TextEncoder,
  clearInterval,
  clearTimeout,
  console: { error() {}, log() {} },
  exports(name, handler) {
    registeredExports.set(name, handler);
  },
  GetCurrentResourceName: () => "Wails",
  GetInvokingResource: () => "Wails",
  onNet() {},
  process: {
    env: {},
    execArgv: [],
    on() {},
    platform: process.platform,
    versions: process.versions,
  },
  require(specifier) {
    assert.ok(allowedBuiltins.has(specifier), `built artifact required loose module: ${specifier}`);
    return nativeRequire(specifier);
  },
  setInterval,
  setTimeout,
  source: 0,
  TriggerEvent() {},
};
// Cfx executes the resource artifact as a global script. Node 22 exposes a getter-only Web Crypto
// global under this exact name, so a bundled top-level `var crypto = require(...)` silently keeps
// the wrong object and crashes on randomBytes. Reproduce that host shape in the artifact test.
Object.defineProperty(runtimeSandbox, "crypto", {
  configurable: true,
  enumerable: true,
  get: () => crypto.webcrypto,
});
runtimeSandbox.global = runtimeSandbox;
nodeVm.runInNewContext(distIngress, runtimeSandbox, {
  filename: distIngressPath,
  timeout: 5_000,
});
assert.equal(typeof registeredExports.get("wailsConnect"), "function");
assert.equal(typeof registeredExports.get("wailsTransportCreateSession"), "function");

for (const relativePath of luraphPaths) {
  const distBytes = fs.readFileSync(path.join(distRoot, relativePath));
  assert.equal(
    crypto.createHash("sha256").update(distBytes).digest("hex"),
    stableSourceHashes[relativePath],
    `${relativePath} must remain byte-exact pending manual Luraph`,
  );
}

for (const relativePath of [
  "stuff/server/.offline-ban-spool.json",
  "stuff/server/.offline-ban-spool.a.json",
  "stuff/server/.offline-ban-spool.b.json",
  "stuff/server/.offline-ban-spool.fault",
  "stuff/server/.evidence-spool",
]) {
  assert.equal(fs.existsSync(path.join(distRoot, relativePath)), false);
}

console.log("resource artifact/update trust tests: PASS");
