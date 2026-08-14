#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import luaparse from "luaparse";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sharedJsPath = path.join(repoRoot, "Wails", "stuff", "shared", "shared.js");
const sharedLuaPath = path.join(repoRoot, "Wails", "stuff", "shared", "shared.lua");
const sharedJs = fs.readFileSync(sharedJsPath, "utf8");
const sharedLua = fs.readFileSync(sharedLuaPath, "utf8");
const clientloaderLua = fs.readFileSync(
  path.join(repoRoot, "Wails", "stuff", "clientloader", "clientloader.lua"),
  "utf8",
);
const ingressJs = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "server", "ingress.js"), "utf8");
const clientLua = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "client", "client.lua"), "utf8");
const serverLua = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "server", "server.lua"), "utf8");

luaparse.parse(sharedLua, { luaVersion: "5.3" });
luaparse.parse(clientloaderLua, { luaVersion: "5.3" });
assert.match(clientloaderLua, /if IsDuplicityVersion\(\) then return end/);
assert.match(clientloaderLua, /local requestEvent = '__wails_clientloader:request'/);
assert.match(clientloaderLua, /60000/);
assert.match(clientloaderLua, /TriggerServerEvent\(requestEvent, resourceName\)/);
assert.match(clientloaderLua, /TriggerServerEvent\(successEvent, resourceName, deliveryToken\)/);
assert.match(clientloaderLua, /TriggerServerEvent\(bootstrapEvent, resourceName, deliveryToken\)/);
assert.match(clientloaderLua, /acknowledgedBootstrapToken ~= deliveryToken/);
assert.match(clientloaderLua, /bootstrap_timeout/);
assert.match(clientloaderLua, /if loaded or loading or failed/);
assert.doesNotMatch(clientloaderLua, /GetNumResourceMetadata|DropPlayer|exports\.Wails|\bLPH_[A-Z_]+\b/);
assert.doesNotMatch(clientloaderLua, /Ban|reportDetection|QuitGame/i);
assert.match(sharedLua, /SetVehicleFixed/);
assert.match(sharedLua, /ObserveInstalledAction/);
assert.match(sharedLua, /RenderScriptCams'.*toggle = render, ease = ease, easeTime = easeTime/s);
assert.match(sharedLua, /IsInstalledEventIgnored/);
assert.match(sharedLua, /CheckInstalledConvarAccess/);
assert.match(sharedLua, /CheckInstalledConvarAccess\(varName, 'lua'\)/);
assert.match(sharedLua, /CheckInstalledHttpRequest/);
assert.match(sharedLua, /WailsIsAlive/);
assert.match(sharedLua, /originalType\(originalCreateThread\) == 'function'/);
assert.match(sharedLua, /originalType\(originalWait\) == 'function'/);
assert.match(sharedLua, /originalCreateThread\(function\(\)[\s\S]*originalWait\(1000\)/);
assert.doesNotMatch(sharedLua, /^\s*(?:CreateThread|Wait)\s*\(/m,
  "the installed Lua heartbeat must not return to mutable scheduler globals");
assert.match(sharedLua, /local function observationDetailKey/);
assert.match(sharedLua, /previous\.detail == detailKey/);
assert.match(sharedLua, /RegisterInstalledEventBridge/);
assert.match(sharedLua, /ConsumeInstalledServerEvent/);
assert.match(sharedLua, /networkEvents\[eventName\] == true/);
assert.match(sharedLua, /clientNetworkEvents\[eventName\] == true/);
assert.match(sharedLua, /originalRawget\(_G, 'source'\) ~= 65535/);
assert.match(sharedLua, /localEventDispatchActive\[eventName\] = true/);
assert.doesNotMatch(sharedLua, /^\s*Trigger(?:LatentServer|Server)?EventInternal\s*=/m);
assert.doesNotMatch(sharedLua, /validatedDispatchTick/);
assert.match(sharedLua, /local function dispatchProtectedEvent/);
assert.match(sharedLua, /originalCitizenCreateThreadNow\(function\(\)/);
assert.match(sharedLua, /pendingInstalledServerEventMax = 64/);
assert.match(sharedLua, /local function queueInstalledServerEvent/);
assert.match(sharedLua, /if allowed == true then[\s\S]*originalPcall\(dispatchInstalledServerEvent, record\)/);
assert.match(sharedLua, /wails_clientloader_compat/);
assert.match(sharedLua, /if clientloaderBootstrapCompat then[\s\S]*if state == 'pending' then return dispatchInstalledServerEvent\(record\) end/);
assert.match(sharedLua, /declaredClientloaderSources/);
assert.match(sharedLua, /@@clientloader: /);
assert.match(ingressJs, /GetNumResourceMetadata\(name, 'clientloader'\)/);
assert.match(sharedJs, /Number\(globalThis\.source\) !== 65535/);
assert.match(sharedJs, /clientNetworkEvents\.has\(eventName\)/);
assert.match(sharedJs, /localEventDispatchActive\.add\(eventName\)/);
assert.match(sharedJs, /IsInstalledEventIgnored/);
assert.match(sharedJs, /CheckInstalledConvarAccess/);
assert.match(sharedJs, /CheckInstalledConvarAccess\(varName, "js"\)/);
assert.match(sharedJs, /CheckInstalledHttpRequest/);
assert.match(sharedJs, /WailsIsAlive/);
assert.match(sharedJs, /RenderScriptCams".*toggle: render, ease, easeTime/s);
assert.match(sharedJs, /function observationDetailKey/);
assert.match(sharedJs, /previous\.detail === detailKey/);
assert.doesNotMatch(sharedJs, /globalThis\[internalName\]\s*=/);
assert.doesNotMatch(sharedJs, /validatedDispatchTick/);
assert.match(sharedJs, /function dispatchProtectedEvent/);
assert.match(sharedJs, /pendingInstalledServerEventMax = 64/);
assert.match(sharedJs, /function queueInstalledServerEvent/);
assert.match(sharedJs, /installedEventElapsed\(now, lastInstalledEventAuthorizerProbeAt\)/);
assert.match(sharedJs, /if \(authorization === true\) \{[\s\S]*dispatchInstalledServerEvent\(record\)/);
assert.match(sharedJs, /wails_clientloader_compat/);
assert.match(sharedJs, /if \(clientloaderBootstrapCompat\) \{[\s\S]*authorization === "pending"/);
for (const bootstrapEvent of ["hostingSession", "hostedSession", "sessionHostResult", "getMapDirectives", "playerSpawned", "onClientMapStart"]) {
  assert.ok(sharedLua.includes(`['${bootstrapEvent}'] = true`), `${bootstrapEvent} must bypass Lua trigger protection`);
  assert.ok(sharedJs.includes(`"${bootstrapEvent}"`), `${bootstrapEvent} must bypass JS trigger protection`);
}
for (const bootstrapPrefix of ["__cfx_internal:", "baseevents:", "mapmanager:"]) {
  assert.ok(sharedLua.includes(`'${bootstrapPrefix}'`), `${bootstrapPrefix} must bypass Lua trigger protection`);
  assert.ok(sharedJs.includes(`"${bootstrapPrefix}"`), `${bootstrapPrefix} must bypass JS trigger protection`);
}
assert.ok(sharedLua.includes("'__wails_clientloader:'"), "Wails loader events must bypass Lua trigger protection");
assert.ok(sharedJs.includes('"__wails_clientloader:"'), "Wails loader events must bypass JS trigger protection");
assert.match(sharedJs, /HARD_IGNORED_RESOURCES = new Set\(\["monitor"\]\)/,
  "txAdmin monitor must be excluded independently of remote configuration");
for (const criticalResource of [
  "mapmanager", "spawnmanager", "basic-gamemode", "hardcap", "sessionmanager", "chat", "baseevents",
]) {
  assert.match(
    sharedJs,
    new RegExp(`AUTO_CLIENTLOADER_IGNORED_RESOURCES[\\s\\S]*"${criticalResource}"`),
    `${criticalResource} must retain its native Cfx client-script loader`,
  );
}
assert.match(sharedJs, /`client_script '\$\{CLIENTLOADER_PATH\}'`/);
assert.doesNotMatch(sharedJs, /function knownCoreClientLoader/);
assert.doesNotMatch(sharedJs, /function buildKnownCoreAutoClientLoader/);
assert.doesNotMatch(sharedJs, /paradise_clientloader_bps/);
assert.match(clientLua, /return 'pending'/);
assert.match(serverLua, /autoClientLoaderBootstraps = \{\}/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.matchesInstalledEventPattern/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.consumeTrustedMysqlProviderAccess/);
assert.match(serverLua, /wailsIsTrustedMysqlProvider\(invokingResource\)/);
assert.match(serverLua, /AddEventHandler\('onResourceStarting', WailsSessionSecurityPrivate\.resetTrustedMysqlProviderAccess\)/);
assert.match(ingressJs, /registerPrivateExport\('wailsIsTrustedMysqlProvider'/);
assert.match(serverLua, /exports\('IsInstalledEventIgnored'/);
assert.match(serverLua, /entry\.group == rule\.group/);
assert.match(serverLua, /SetVehicleHandlingFloat = \{ detection = 'AntiHandlingModifier'/);
assert.match(sharedLua, /local detail = vehicleStateDetail\(vehicle, value\)[\s\S]*detail\.field = field/);
assert.match(sharedJs, /\.\.\.vehicleStateDetail\(vehicle, value\), field/);
assert.match(serverLua, /scope = 'vehicle'/);
assert.match(serverLua, /currentPlayerVehicleNetworkId/);
assert.match(serverLua, /currentNetworkId == entry\.entityNetId/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.reviveRecentVictims/);
assert.match(clientLua, /mustSynchronizeState = Trusted\.InstalledPersistentObservationNatives\[nativeName\] == true/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.allowAutoClientLoaderBootstrapEvent/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.allowClientloaderBootstrapEvent/);
assert.match(serverLua, /wails_clientloader_compat/);
assert.match(serverLua, /entry\.phase = 'strict'/);
assert.match(serverLua, /resource\.outgoing/);
assert.match(serverLua, /isCriticalInstalledEventName\(eventName\)/);
assert.match(serverLua, /RegisterNetEvent\(WailsSessionSecurityPrivate\.autoClientLoaderBroker\.requestEvent\)/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.prepareAutoClientLoaderPayload = function/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.isAutoClientLoaderSessionReady = function/);
assert.match(serverLua, /AddEventHandler\('playerJoining',[\s\S]*trackAutoClientLoaderPlayer/);
assert.match(serverLua, /Auto Clientloader timed out for player %d; missing: %s/);
assert.doesNotMatch(sharedLua, /GrantPlayerAction/);
assert.doesNotMatch(sharedJs, /GrantPlayerAction/);

const mysqlWorkerHelperStart = sharedJs.indexOf("function trustedMysqlProviderReference");
const mysqlWorkerHelperEnd = sharedJs.indexOf("function scanResourceSecurityInventory", mysqlWorkerHelperStart);
assert.ok(mysqlWorkerHelperStart >= 0 && mysqlWorkerHelperEnd > mysqlWorkerHelperStart);
const mysqlWorkerHelpers = new Function("nodeCrypto", `
  const SHARED_JS_PATH = "@Wails/stuff/shared/shared.js";
  const SHARED_LUA_PATH = "@Wails/stuff/shared/shared.lua";
  const TRUSTED_EMBEDDED_OXMYSQL_SHA256 = new Set();
  function normalizeScriptReference(value) {
    if (typeof value !== "string" || value.length < 1 || value.length > 1024) return null;
    const normalized = value.replaceAll("\\\\", "/").replace(/^\\.\\//, "");
    if (normalized.startsWith("@") || normalized.startsWith("/") || normalized.includes("\\0")
        || normalized.split("/").includes("..") || /^[A-Za-z]:/.test(normalized)) return null;
    return normalized;
  }
  ${sharedJs.slice(mysqlWorkerHelperStart, mysqlWorkerHelperEnd)}
  return { trustedMysqlProviderReference, isKnownMysqlProviderBytes };
`)(crypto);
const mysqlProviderFixture = Buffer.from("known oxmysql provider fixture", "utf8");
const mysqlProviderFixtureHash = crypto.createHash("sha256").update(mysqlProviderFixture).digest("hex");
assert.equal(mysqlWorkerHelpers.trustedMysqlProviderReference({
  shared: ["@Wails/stuff/shared/shared.lua", "@Wails/stuff/shared/shared.js", "clientloader/clientloader.lua"],
  server: ["server.lua", "scripts/database/server/oxmysql_build.js", "later.js"],
}), "scripts/database/server/oxmysql_build.js");
assert.equal(mysqlWorkerHelpers.trustedMysqlProviderReference({
  shared: ["bootstrap.js"], server: ["oxmysql_build.js"],
}), null, "a local shared JS file must invalidate provider bootstrap trust");
assert.equal(mysqlWorkerHelpers.isKnownMysqlProviderBytes(
  crypto, mysqlProviderFixture, new Set([mysqlProviderFixtureHash]),
), true);
assert.equal(mysqlWorkerHelpers.isKnownMysqlProviderBytes(
  crypto, Buffer.concat([mysqlProviderFixture, Buffer.from("tampered")]), new Set([mysqlProviderFixtureHash]),
), false);

const mysqlIngressHelperStart = ingressJs.indexOf("function normalizeTrustedMysqlScriptReference");
const mysqlIngressHelperEnd = ingressJs.indexOf(
  "registerPrivateExport('wailsIsTrustedMysqlProvider'", mysqlIngressHelperStart,
);
assert.ok(mysqlIngressHelperStart >= 0 && mysqlIngressHelperEnd > mysqlIngressHelperStart);
const mysqlVerifierRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-mysql-provider-"));
try {
  const providerRelative = "scripts/database/server/oxmysql_build.js";
  const providerPath = path.join(mysqlVerifierRoot, ...providerRelative.split("/"));
  fs.mkdirSync(path.dirname(providerPath), { recursive: true });
  fs.writeFileSync(providerPath, mysqlProviderFixture);
  const metadata = {
    shared_script: ["@Wails/stuff/shared/shared.lua", "@Wails/stuff/shared/shared.js", "clientloader/clientloader.lua"],
    server_script: ["server.lua", providerRelative, "later.js"],
  };
  const fakeGlobal = {
    GetResourcePath: (resource) => resource === "core" ? mysqlVerifierRoot : null,
    GetNumResourceMetadata: (_resource, key) => (metadata[key] || []).length,
    GetResourceMetadata: (_resource, key, index) => (metadata[key] || [])[index],
  };
  const verifyMysqlProvider = new Function(
    "nodeFs", "nodePath", "nodeCrypto", "global", "currentResourceName",
    `${ingressJs.slice(mysqlIngressHelperStart, mysqlIngressHelperEnd)}; return isTrustedMysqlProviderResource;`,
  )(fs, path, crypto, fakeGlobal, "Wails");
  assert.equal(verifyMysqlProvider("core", new Set([mysqlProviderFixtureHash])), true);
  metadata.shared_script.push("malicious.js");
  assert.equal(verifyMysqlProvider("core", new Set([mysqlProviderFixtureHash])), false);
  metadata.shared_script.pop();
  fs.appendFileSync(providerPath, "tampered");
  assert.equal(verifyMysqlProvider("core", new Set([mysqlProviderFixtureHash])), false);
} finally {
  fs.rmSync(mysqlVerifierRoot, { recursive: true, force: true });
}

const mysqlAccessStart = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess",
);
const mysqlAccessEnd = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.resetTrustedMysqlProviderAccess", mysqlAccessStart,
);
assert.ok(mysqlAccessStart >= 0 && mysqlAccessEnd > mysqlAccessStart);
const mysqlAccessResults = runLuaVector(`
  local verifierCalls = 0
  local verifierResult = true
  WailsSessionSecurityPrivate = {
    trustedMysqlConvarReads = {},
    sharedInstallerResourceCatalog = {},
  }
  trustedPcall = pcall
  function ingress()
    return {
      wailsIsTrustedMysqlProvider = function(_, resource)
        verifierCalls = verifierCalls + 1
        return verifierResult and resource == 'core'
      end,
    }
  end
  ${serverLua.slice(mysqlAccessStart, mysqlAccessEnd)}
  local first = WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess('core', 'js')
  local second = WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess('core', 'js')
  WailsSessionSecurityPrivate.trustedMysqlConvarReads.core = nil
  local luaRead = WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess('core', 'lua')
  WailsSessionSecurityPrivate.sharedInstallerResourceCatalog.core = { mysqlProvider = false }
  local catalogRejected = WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess('core', 'js')
  WailsSessionSecurityPrivate.sharedInstallerResourceCatalog.core = { mysqlProvider = true }
  verifierResult = false
  local hashRejected = WailsSessionSecurityPrivate.consumeTrustedMysqlProviderAccess('core', 'js')
  return first and 1 or 0, second and 1 or 0, luaRead and 1 or 0,
    catalogRejected and 1 or 0, hashRejected and 1 or 0, verifierCalls
`, 6);
assert.deepEqual(mysqlAccessResults, [1, 0, 0, 0, 0, 2]);

function runLuaVector(source, resultCount) {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  const loadStatus = lauxlib.luaL_loadstring(state, to_luastring(source));
  const loadError = loadStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(loadStatus, lua.LUA_OK, `Lua vector must compile: ${loadError}`);
  const runStatus = lua.lua_pcall(state, 0, resultCount, 0);
  const runError = runStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1));
  assert.equal(runStatus, lua.LUA_OK, `Lua vector must run: ${runError}`);
  const results = [];
  for (let offset = resultCount - 1; offset >= 0; offset -= 1) {
    const index = -1 - offset;
    results.push(lua.lua_isnumber(state, index)
      ? lua.lua_tonumber(state, index)
      : to_jsstring(lua.lua_tostring(state, index)));
  }
  lua.lua_close(state);
  return results;
}

const clientloaderRuntimeResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, requests, bootstraps, successes, failures = 0, 0, 0, 0, 0
  local payloadCode = "clientloaderTestExecuted = (clientloaderTestExecuted or 0) + 1\\n"
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'generic' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  source = 0
  function TriggerServerEvent(name, first, second)
    if name == '__wails_clientloader:request' then
      requests = requests + 1
      source = 65535
      handlers['__wails_clientloader:payload:generic']({{
        fileName = 'client/main.lua',
        fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, '0123456789abcdef0123456789abcdef')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      bootstraps = bootstraps + 1
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](
        first,
        second
      )
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
      source = 65535
      handlers['__wails_clientloader:payload:generic']({{
        fileName = 'client/main.lua',
        fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, second)
      source = 0
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  assert(#threads == 1)
  threads[1]()
  return requests, bootstraps, successes, failures, clientloaderTestExecuted or 0
`, 5);
assert.deepEqual(
  clientloaderRuntimeResults,
  [1, 1, 1, 0, 1],
  "the tiny client bootstrap must request, ACK, execute exactly once, and report success",
);

const autoBootstrapStart = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.isAutoClientLoaderResource",
);
const autoBootstrapEnd = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.allowInstalledEventPolicy",
  autoBootstrapStart,
);
assert.ok(autoBootstrapStart >= 0 && autoBootstrapEnd > autoBootstrapStart);
const autoBootstrapLua = serverLua.slice(autoBootstrapStart, autoBootstrapEnd);
const autoBootstrapResults = runLuaVector(`
  local now, playerConnected = 1000, true
  Wails = { RuntimeSettings = { AutoClientLoader = true } }
  WailsSessionSecurityPrivate = {
    timerModulus = 2147483648,
    connectionEpochs = { [44] = 7 },
    autoClientLoaderBootstraps = {},
    sharedInstallerResourceCatalog = {
      core = {
        status = 'instrumented',
        outgoing = { ['lua\\0randale:player:requestLoad\\0client.lua\\01'] = true },
        handlers = { ['lua\\0randale:player:requestLoad'] = true },
      },
    },
  }
  function GetGameTimer() return now end
  function GetPlayerName(player) return playerConnected and player == 44 and 'Player' or nil end
  function GetResourceMetadata(resource, key)
    return resource == 'core' and key == 'wails_auto_clientloader' and '1' or nil
  end
  trustedPcall = pcall
  function WailsSessionSecurityPrivate.isInstalledIntegrationResource(resource)
    return resource == 'core'
  end
  function WailsSessionSecurityPrivate.timerReached(current, deadline)
    return current >= deadline
  end
  function WailsSessionSecurityPrivate.normalizeInstalledRpcName(value)
    if value == nil or value == '' then return nil end
    return value
  end
  function WailsSessionSecurityPrivate.isCriticalInstalledEventName(eventName)
    return eventName:find('inventory', 1, true) ~= nil
  end
  function WailsSessionSecurityPrivate.installedEventDestinationVerified(resource, runtime, eventName)
    local item = WailsSessionSecurityPrivate.sharedInstallerResourceCatalog[resource]
    return item ~= nil and item.handlers[runtime .. '\\0' .. eventName] == true
  end
  function WailsSessionSecurityPrivate.allowInstalledEventPolicy(_, _, _, _, _, payload)
    return type(payload) == 'table' and payload.valid == true
  end
  ${autoBootstrapLua}
  local payload = { valid = true }
  local opened = WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(44, 'core')
  local known = WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    44, 'core', 'lua', 'randale:player:requestLoad', payload
  )
  local critical = WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    44, 'core', 'lua', 'inventory:give', payload
  )
  local unknown = WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    44, 'core', 'lua', 'randale:unknown', payload
  )
  local draining = WailsSessionSecurityPrivate.completeAutoClientLoaderBootstrap(44, 'core', false)
    and WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
      44, 'core', 'lua', 'randale:player:requestLoad', payload
    )
  WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap(44, 'core')
  local strict = WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    44, 'core', 'lua', 'randale:player:requestLoad', payload
  )
  WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(44, 'core')
  now = 12000
  local expired = WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    44, 'core', 'lua', 'randale:player:requestLoad', payload
  )
  WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap(44, 'core')
  WailsSessionSecurityPrivate.connectionEpochs[44] = 8
  local stale = WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent(
    44, 'core', 'lua', 'randale:player:requestLoad', payload
  )
  return opened and 1 or 0, known and 1 or 0, critical and 1 or 0, unknown and 1 or 0,
    draining and 1 or 0, strict and 1 or 0, expired and 1 or 0, stale and 1 or 0
`, 8);
assert.deepEqual(autoBootstrapResults, [1, 1, 0, 0, 1, 0, 0, 0]);

const clientloaderCompatBootstrapStart = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.isClientloaderBootstrapCompatResource",
);
const clientloaderCompatBootstrapEnd = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.beginAutoClientLoaderBootstrap",
  clientloaderCompatBootstrapStart,
);
assert.ok(clientloaderCompatBootstrapStart >= 0 && clientloaderCompatBootstrapEnd > clientloaderCompatBootstrapStart);
const clientloaderCompatBootstrapLua = serverLua.slice(
  clientloaderCompatBootstrapStart,
  clientloaderCompatBootstrapEnd,
);
const clientloaderCompatBootstrapResults = runLuaVector(`
  local now, destinationVerified = 1000, true
  WailsSessionSecurityPrivate = {
    timerModulus = 2147483648,
    connectionEpochs = { [44] = 7 },
    installedClientloaderBootstraps = {},
    sharedInstallerResourceCatalog = {
      core = {
        status = 'instrumented',
        outgoing = { ['lua\\0__clientloader_core\\0loader.lua\\01'] = true },
      },
    },
  }
  function GetGameTimer() return now end
  function GetResourceMetadata(resource, key)
    return resource == 'core' and key == 'wails_clientloader_compat' and '1' or nil
  end
  function GetNumResourceMetadata(resource, key)
    return resource == 'core' and key == 'clientloader' and 1 or 0
  end
  trustedPcall = pcall
  function WailsSessionSecurityPrivate.isInstalledIntegrationResource(resource) return resource == 'core' end
  function WailsSessionSecurityPrivate.normalizeInstalledRpcName(value)
    if value == nil or value == '' then return nil end
    return value
  end
  function WailsSessionSecurityPrivate.isCriticalInstalledEventName(_) return false end
  function WailsSessionSecurityPrivate.installedEventDestinationVerified(_, runtime, eventName)
    return destinationVerified and runtime == 'lua' and eventName == '__clientloader_core'
  end
  function WailsSessionSecurityPrivate.timerReached(current, deadline) return current >= deadline end
  function WailsSessionSecurityPrivate.allowInstalledEventPolicy(_, _, _, _, _, payload)
    return type(payload) == 'table' and payload.valid == true
  end
  ${clientloaderCompatBootstrapLua}
  local payload = { valid = true }
  local first = WailsSessionSecurityPrivate.allowClientloaderBootstrapEvent(
    44, 'core', 'lua', '__clientloader_core', payload
  )
  local rpc = WailsSessionSecurityPrivate.allowClientloaderBootstrapEvent(
    44, 'core', 'lua', '__clientloader_core', { valid = true, rpcName = 'money:give' }
  )
  now = 11001
  local expired = WailsSessionSecurityPrivate.allowClientloaderBootstrapEvent(
    44, 'core', 'lua', '__clientloader_core', payload
  )
  destinationVerified = false
  local unknown = WailsSessionSecurityPrivate.allowClientloaderBootstrapEvent(
    44, 'core', 'lua', '__clientloader_core', payload
  )
  return first and 1 or 0, rpc and 1 or 0, expired and 1 or 0, unknown and 1 or 0
`, 4);
assert.deepEqual(clientloaderCompatBootstrapResults, [1, 0, 0, 0]);

const luaClientGateResults = runLuaVector(`
  local sent, intents = {}, {}
  local callbacks = {}
  local invokingResource = nil
  local netCallbackCalls, localCallbackCalls = 0, 0
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
  end
  function RegisterNetEvent() return true end
  function TriggerEventInternal(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerEvent(eventName, ...) return TriggerEventInternal(eventName, ...) end
  local rawTriggerEvent = TriggerEvent
  function TriggerServerEventInternal(eventName, value) sent[#sent + 1] = eventName .. ':' .. tostring(value) end
  function TriggerServerEvent(eventName, value) return TriggerServerEventInternal(eventName, value) end
  function TriggerLatentServerEventInternal(eventName, payload, payloadLength, bps)
    sent[#sent + 1] = eventName .. ':' .. tostring(bps)
  end
  function TriggerLatentServerEvent(eventName, bps, value)
    return TriggerLatentServerEventInternal(eventName, value, 1, bps)
  end
  local rawTriggerEventInternal = TriggerEventInternal
  local rawTriggerServerEventInternal = TriggerServerEventInternal
  local rawTriggerLatentServerEventInternal = TriggerLatentServerEventInternal
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge(runtimeKind)
    assert(runtimeKind == 'lua')
    return function(eventName, _, _, rpcName)
      intents[#intents + 1] = eventName .. '|' .. tostring(rpcName)
      return true
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  RegisterNetEvent('server:update', function() netCallbackCalls = netCallbackCalls + 1 end)
  AddEventHandler('local:only', function() localCallbackCalls = localCallbackCalls + 1 end)
  local managedCall = assert(load("return function() TriggerServerEvent('inventory:take', 7) end", '@managed_resource/client.lua'))()
  managedCall()
  local managedRpcCall = assert(load("return function() TriggerServerEvent('esx:triggerServerCallback', 'inventory:get') end", '@managed_resource/client.lua'))()
  managedRpcCall()
  debug.getinfo = function() return { source = '@managed_resource/client.lua', currentline = 1 } end
  TriggerServerEvent('inventory:executor', 9)
  source, invokingResource = 0, 'managed_resource'
  for _, callback in ipairs(callbacks['server:update']) do callback(1) end
  source, invokingResource = 65535, 'executor_resource'
  for _, callback in ipairs(callbacks['server:update']) do callback(2) end
  source, invokingResource = 65535, nil
  for _, callback in ipairs(callbacks['server:update']) do callback(3) end
  source, invokingResource = 0, 'managed_resource'
  local managedLocalCall = assert(load("return function() TriggerEvent('server:update', 4); TriggerEvent('local:only', 4) end", '@managed_resource/client.lua'))()
  managedLocalCall()
  rawTriggerEvent('server:update', 5)
  TriggerEventInternal('server:update', 6)
  TriggerEventInternal('local:only', 6)
  TriggerServerEventInternal('inventory:internal', 10)
  return #sent, #intents, sent[1], sent[2], sent[3], intents[1], intents[2], netCallbackCalls, localCallbackCalls,
    TriggerEventInternal == rawTriggerEventInternal and TriggerServerEventInternal == rawTriggerServerEventInternal
      and TriggerLatentServerEventInternal == rawTriggerLatentServerEventInternal and 'preserved' or 'replaced'
`, 10);
assert.deepEqual(luaClientGateResults, [
  3,
  2,
  "inventory:take:7",
  "esx:triggerServerCallback:inventory:get",
  "inventory:internal:10",
  "inventory:take|",
  "esx:triggerServerCallback|inventory:get",
  2,
  2,
  "preserved",
]);

const luaBootstrapBypassResults = runLuaVector(`
  local callbacks, sent = {}, {}
  local callbackCalls, bridgeCalls = 0, 0
  local mapDirectiveCalls = 0
  local exportCall = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return nil end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
  end
  function RegisterNetEvent(eventName, callback)
    if type(callback) == 'function' then AddEventHandler(eventName, callback) end
    return true
  end
  function TriggerEventInternal(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerEvent(eventName, ...) return TriggerEventInternal(eventName, ...) end
  function TriggerServerEventInternal(eventName, value) sent[#sent + 1] = eventName .. ':' .. tostring(value) end
  function TriggerServerEvent(eventName, value) return TriggerServerEventInternal(eventName, value) end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    bridgeCalls = bridgeCalls + 1
    return function() return false end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  AddEventHandler('onClientMapStart', function() callbackCalls = callbackCalls + 1 end)
  AddEventHandler('getMapDirectives', function(add)
    add('spawnpoint', function() mapDirectiveCalls = mapDirectiveCalls + 1 end)
  end)
  AddEventHandler('__cfx_export_spawnmanager_setAutoSpawn', function(setCB)
    setCB(function(value) exportCall = value end)
  end)
  TriggerEvent('getMapDirectives', function(key, callback)
    if key == 'spawnpoint' then callback() end
  end)
  TriggerEvent('onClientMapStart')
  TriggerServerEvent('mapmanager:changeGameType', 11)
  local schedulerLookup = assert(load(string.rep(string.char(10), 706) .. [[return function(eventName, cb)
  TriggerEvent(eventName, cb)
end]], '@citizen:/scripting/lua/scheduler.lua'))()
  local resolvedExport = nil
  schedulerLookup('__cfx_export_spawnmanager_setAutoSpawn', function(fn) resolvedExport = fn end)
  if resolvedExport then resolvedExport(true) end
  return callbackCalls, mapDirectiveCalls, #sent, sent[1], bridgeCalls,
    exportCall and 'export-resolved' or 'export-missing'
`, 6);
assert.deepEqual(luaBootstrapBypassResults, [
  1,
  1,
  1,
  "mapmanager:changeGameType:11",
  0,
  "export-resolved",
]);

const luaPendingSessionResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return nil end
  function TriggerServerEventInternal(eventName, value) sent[#sent + 1] = eventName .. ':' .. tostring(value) end
  function TriggerServerEvent(eventName, value) return TriggerServerEventInternal(eventName, value) end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge(runtimeKind)
    assert(runtimeKind == 'lua')
    return function()
      bridgeCalls = bridgeCalls + 1
      return ready and true or 'pending'
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local managedCall = assert(load("return function() TriggerServerEvent('inventory:take', 7) end", '@managed_resource/client.lua'))()
  managedCall()
  local before = #sent
  ready = true
  managedCall()
  return before, #sent, bridgeCalls, sent[1], sent[2]
`, 5);
assert.deepEqual(luaPendingSessionResults, [
  0,
  2,
  3,
  "inventory:take:7",
  "inventory:take:7",
]);

const luaExistingClientloaderBootstrapResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'core' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return nil end
  function GetNumResourceMetadata(_, key) return key == 'clientloader' and 1 or 0 end
  function GetResourceMetadata(_, key)
    if key == 'wails_clientloader_compat' then return '1' end
    if key == 'clientloader' then return 'scripts/core/client/main.lua' end
    return nil
  end
  function TriggerServerEvent(eventName, value) sent[#sent + 1] = eventName .. ':' .. tostring(value) end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge(runtimeKind)
    assert(runtimeKind == 'lua')
    return function()
      bridgeCalls = bridgeCalls + 1
      return 'pending'
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local loaderRequest = assert(load(
    "return function() TriggerServerEvent('__clientloader_core', 7) end",
    '@core/clientloader/clientloader.lua'
  ))()
  loaderRequest()
  return #sent, sent[1], bridgeCalls
`, 3);
assert.deepEqual(luaExistingClientloaderBootstrapResults, [
  1,
  "__clientloader_core:7",
  1,
], "an existing manifest loader must not wait for Wails before its first bootstrap request");

const luaLateBridgeResults = runLuaVector(`
  local sent, now = {}, 4294967200
  local bridgeAvailable = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetInvokingResource() return nil end
  function TriggerServerEventInternal(eventName, value) sent[#sent + 1] = eventName .. ':' .. tostring(value) end
  function TriggerServerEvent(eventName, value) return TriggerServerEventInternal(eventName, value) end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge(runtimeKind)
    if not bridgeAvailable then return nil end
    assert(runtimeKind == 'lua')
    return function() return true end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local managedCall = assert(load("return function() TriggerServerEvent('inventory:late-bridge', 7) end", '@managed_resource/client.lua'))()
  managedCall()
  local before = #sent
  bridgeAvailable = true
  now = 154
  managedCall()
  return before, #sent, sent[1], sent[2]
`, 4);
assert.deepEqual(luaLateBridgeResults, [
  0,
  2,
  "inventory:late-bridge:7",
  "inventory:late-bridge:7",
]);

const luaBoundedPendingQueueResults = runLuaVector(`
  local sent = {}
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return nil end
  function TriggerServerEvent(eventName, value) sent[#sent + 1] = value end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() return ready and true or 'pending' end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local managedCall = assert(load(
    "return function(value) TriggerServerEvent('inventory:bounded-startup', value) end",
    '@managed_resource/client.lua'
  ))()
  for value = 1, 65 do managedCall(value) end
  local before = #sent
  ready = true
  managedCall(66)
  local sawDroppedNewest = false
  for index = 1, #sent do
    if sent[index] == 65 then sawDroppedNewest = true end
  end
  return before, #sent, sent[1], sent[64], sent[65], sawDroppedNewest and 1 or 0
`, 6);
assert.deepEqual(luaBoundedPendingQueueResults, [
  0,
  65,
  1,
  64,
  66,
  0,
]);

const luaPendingWorkerResults = runLuaVector(`
  local sent, threads = {}, {}
  local authorizationCalls = 0
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return nil end
  function Wait() coroutine.yield() end
  function CreateThread(callback)
    local thread = coroutine.create(callback)
    threads[#threads + 1] = thread
    local ok, failure = coroutine.resume(thread)
    if not ok then error(failure) end
  end
  function TriggerServerEvent(_, value) sent[#sent + 1] = value end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function()
      authorizationCalls = authorizationCalls + 1
      return ready and true or 'pending'
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local managedCall = assert(load(
    "return function() TriggerServerEvent('inventory:background-flush', 7) end",
    '@managed_resource/client.lua'
  ))()
  managedCall()
  local before = #sent
  ready = true
  local worker = threads[#threads]
  local ok, failure = coroutine.resume(worker)
  if not ok then error(failure) end
  return before, #sent, sent[1], authorizationCalls, coroutine.status(worker)
`, 5);
assert.deepEqual(luaPendingWorkerResults, [0, 1, 7, 3, "dead"]);

const luaPendingTtlResults = runLuaVector(`
  local sent, threads = {}, {}
  local now, ready = 1000, false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetInvokingResource() return nil end
  function Wait() coroutine.yield() end
  function CreateThread(callback)
    local thread = coroutine.create(callback)
    threads[#threads + 1] = thread
    local ok, failure = coroutine.resume(thread)
    if not ok then error(failure) end
  end
  function TriggerServerEvent(_, value) sent[#sent + 1] = value end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() return ready and true or 'pending' end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local managedCall = assert(load(
    "return function(value) TriggerServerEvent('inventory:expiring-startup', value) end",
    '@managed_resource/client.lua'
  ))()
  managedCall(1)
  now = 11001
  local worker = threads[#threads]
  local ok, failure = coroutine.resume(worker)
  if not ok then error(failure) end
  ready = true
  managedCall(2)
  return #sent, sent[1], coroutine.status(worker)
`, 3);
assert.deepEqual(luaPendingTtlResults, [1, 2, "dead"]);

const luaPendingFailureIsolationResults = runLuaVector(`
  local sent, threads = {}, {}
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return nil end
  function Wait() coroutine.yield() end
  function CreateThread(callback)
    local thread = coroutine.create(callback)
    threads[#threads + 1] = thread
    local ok, failure = coroutine.resume(thread)
    if not ok then error(failure) end
  end
  function TriggerServerEvent(_, value)
    if value == 1 then error('unserializable startup payload') end
    sent[#sent + 1] = value
  end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() return ready and true or 'pending' end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local managedCall = assert(load(
    "return function(value) TriggerServerEvent('inventory:failing-startup', value) end",
    '@managed_resource/client.lua'
  ))()
  managedCall(1)
  managedCall(2)
  ready = true
  local worker = threads[#threads]
  local ok, failure = coroutine.resume(worker)
  if not ok then error(failure) end
  return #sent, sent[1], coroutine.status(worker)
`, 3);
assert.deepEqual(luaPendingFailureIsolationResults, [1, 2, "dead"]);

const luaDeclaredClientloaderResults = runLuaVector(`
  local sent, intents = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return nil end
  function GetNumResourceMetadata(_, key) return key == 'clientloader' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    if key == 'clientloader' and index == 0 then return 'scripts/core/client/main.lua' end
  end
  function TriggerServerEventInternal(eventName) sent[#sent + 1] = eventName end
  function TriggerServerEvent(eventName) return TriggerServerEventInternal(eventName) end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge(runtimeKind)
    assert(runtimeKind == 'lua')
    return function(eventName, file, line)
      intents[#intents + 1] = eventName .. '|' .. file .. '|' .. tostring(line)
      return true
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local declared = assert(load(
    "return function() TriggerServerEvent('randale:player:requestLoad') end",
    '@@clientloader: scripts/core/client/main.lua'
  ))()
  declared()
  local undeclared = assert(load(
    "return function() TriggerServerEvent('randale:player:forgedLoad') end",
    '@@clientloader: scripts/core/client/forged.lua'
  ))()
  undeclared()
  return #sent, #intents, sent[1], intents[1]
`, 4);
assert.deepEqual(luaDeclaredClientloaderResults, [
  1,
  1,
  "randale:player:requestLoad",
  "randale:player:requestLoad|scripts/core/client/main.lua|1",
]);

const luaCfxDoubleAtSourceResults = runLuaVector(`
  local sent, intents = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return nil end
  function TriggerServerEventInternal(eventName) sent[#sent + 1] = eventName end
  function TriggerServerEvent(eventName) return TriggerServerEventInternal(eventName) end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function(eventName, file, line)
      intents[#intents + 1] = eventName .. '|' .. file .. '|' .. tostring(line)
      return true
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  local cfxLoaded = assert(load(
    "return function() TriggerServerEvent('__clientloader_managed_resource') end",
    '@@managed_resource/clientloader/clientloader.lua'
  ))()
  cfxLoaded()
  return #sent, #intents, sent[1], intents[1]
`, 4);
assert.deepEqual(luaCfxDoubleAtSourceResults, [
  1,
  1,
  "__clientloader_managed_resource",
  "__clientloader_managed_resource|clientloader/clientloader.lua|1",
]);

const luaServerGateResults = runLuaVector(`
  local callbacks = {}
  local allowConsume = false
  local callbackCalls, consumeCalls, nativeRemoveCalls, now = 0, 0, 0, 1000
  source = 0
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return { name = eventName, key = #callbacks[eventName] }
  end
  function RegisterNetEvent() return true end
  RegisterServerEvent = RegisterNetEvent
  function RemoveEventHandler(handle)
    nativeRemoveCalls = nativeRemoveCalls + 1
    if type(handle) == 'table' and callbacks[handle.name] then callbacks[handle.name][handle.key] = nil end
  end
  exports = { Wails = {} }
  function exports.Wails:ConsumeInstalledServerEvent(eventName, sender)
    consumeCalls = consumeCalls + 1
    return allowConsume and eventName == 'inventory:take' and sender == 44
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  RegisterNetEvent('inventory:take', function() callbackCalls = callbackCalls + 1 end)
  RegisterNetEvent('inventory:take', function() callbackCalls = callbackCalls + 1 end)
  local removedHandle = RegisterNetEvent('inventory:take', function() callbackCalls = callbackCalls + 100 end)
  RemoveEventHandler(removedHandle)
  local temporaryHandle = RegisterNetEvent('inventory:temporary', function() callbackCalls = callbackCalls + 1000 end)
  RemoveEventHandler(temporaryHandle)
  RemoveEventHandler({ name = 'native:unknown', key = 1 })
  source = 44
  for _, callback in ipairs(callbacks['inventory:take']) do callback(7) end
  allowConsume = true
  now = now + 1
  for _, callback in ipairs(callbacks['inventory:take']) do callback(7) end
  allowConsume = false
  for _, callback in ipairs(callbacks['inventory:take']) do callback(99) end
  source = 0
  for _, callback in ipairs(callbacks['inventory:take']) do callback(7) end
  return callbackCalls, consumeCalls, #callbacks['inventory:take'], nativeRemoveCalls
`, 4);
assert.deepEqual(luaServerGateResults, [4, 3, 1, 2]);

const luaYieldingSiblingResults = runLuaVector(`
  local callbacks, suspended = {}, {}
  local order, consumeCalls = '', 0
  source = 0
  Citizen = {}
  function Citizen.CreateThreadNow(callback)
    local thread = coroutine.create(callback)
    local ok, failure = coroutine.resume(thread)
    if not ok then error(failure) end
    if coroutine.status(thread) ~= 'dead' then suspended[#suspended + 1] = thread end
  end
  function Wait() coroutine.yield() end
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'managed_resource' end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return { name = eventName, key = #callbacks[eventName] }
  end
  function RegisterNetEvent() return true end
  RegisterServerEvent = RegisterNetEvent
  exports = { Wails = {} }
  function exports.Wails:ConsumeInstalledServerEvent()
    consumeCalls = consumeCalls + 1
    return true
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  RegisterNetEvent('inventory:yielding', function()
    order = order .. 'a'
    Wait(0)
    order = order .. 'c'
  end)
  RegisterNetEvent('inventory:yielding', function() order = order .. 'b' end)
  source = 44
  for _, callback in ipairs(callbacks['inventory:yielding']) do callback(7) end
  local beforeResume = order
  local ok, failure = coroutine.resume(suspended[1])
  if not ok then error(failure) end
  return beforeResume, order, consumeCalls, #callbacks['inventory:yielding']
`, 4);
assert.deepEqual(luaYieldingSiblingResults, ["ab", "abc", 1, 1]);

const legacyActionMappings = {
  movement: ["SetEntityCoords", "SetEntityCoordsNoOffset", "SetPedCoordsKeepVehicle", "SetPedIntoVehicle", "TaskWarpPedIntoVehicle", "StartPlayerTeleport"],
  appearance: ["SetPlayerModel", "SetEntityVisible", "SetVehicleNumberPlateText", "SetDefaultVehicleNumberPlateTextPattern"],
  protection: ["SetEntityHealth", "ResurrectPed", "NetworkResurrectLocalPlayer", "ReviveInjuredPed", "SetEntityProofs", "SetEntityCanBeDamaged", "SetPlayerInvincible", "SetEntityInvincible"],
  stamina: ["RestorePlayerStamina", "ResetPlayerStamina"],
  vehicle: ["SetVehicleFixed", "SetVehicleDeformationFixed", "SetVehicleEngineHealth", "SetVehicleBodyHealth", "SetVehiclePetrolTankHealth", "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier", "SetVehicleCheatPowerIncrease", "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount", "SetVehicleHandlingFloat"],
  weapon: ["AddAmmoToPed", "AddAmmoToPedByType", "AddPedAmmo", "RefillAmmoInstantly", "PedSkipNextReloading", "SetAmmoInClip", "SetPedAmmo", "SetPedAmmoByType", "GiveWeaponToPed", "RemoveAllPedWeapons", "RemoveWeaponFromPed", "SetWeaponDamageModifier", "SetWeaponDamageModifierThisFrame", "N_0x4757f00bc6323cfe", "CreateWeaponObject"],
  entity: ["CreateObject", "CreateObjectNoOffset", "CreateVehicle", "CreatePed", "CreatePedInsideVehicle", "ClonePed", "ClonePedEx", "NetworkRegisterEntityAsNetworked", "AddExplosion", "AddOwnedExplosion", "StartNetworkedParticleFxLoopedOnEntity", "StartNetworkedParticleFxLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedAtCoord", "StartNetworkedParticleFxNonLoopedOnEntity", "StartNetworkedParticleFxNonLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedOnPedBone"],
  camera: ["CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams", "DestroyCam", "DestroyAllCams", "RenderScriptCams", "NetworkSetInSpectatorMode", "NetworkSetInSpectatorModeExtended"],
  ui: ["DisplayOnscreenKeyboard", "DisplayOnscreenKeyboardWithLongerInitialString", "UpdateOnscreenKeyboard", "SetMouseCursorActiveThisFrame", "ShowCursorThisFrame", "DisableAllControlActions", "DisableControlAction", "RequestStreamedTextureDict", "DrawSprite", "CreateRuntimeTxd", "RequestScaleformMovie", "RequestScaleformMovie_2"],
  voice: ["MumbleSetTalkerProximity", "NetworkSetTalkerProximity", "MumbleSetAudioOutputDistance"],
};
for (const [action, nativeNames] of Object.entries(legacyActionMappings)) {
  for (const nativeName of nativeNames) {
    assert.ok(sharedJs.includes(`"${nativeName}"`), `shared.js missing legacy wrapper ${nativeName}`);
    assert.ok(sharedLua.includes(`'${nativeName}'`), `shared.lua missing legacy wrapper ${nativeName}`);
    assert.ok(
      new RegExp(`${nativeName}\\s*=\\s*'${action}'`).test(clientLua),
      `client installed-action policy missing ${nativeName} -> ${action}`,
    );
    assert.ok(
      new RegExp(`${nativeName}\\s*=\\s*'${action}'`).test(serverLua),
      `server installed-action policy missing ${nativeName} -> ${action}`,
    );
  }
}

const observations = [];
let fixedVehicle = null;
let now = 1000;
const runtime = {
  Date,
  Map,
  console: { log() {}, error() {} },
  exports: {
    Wails: {
      ObserveInstalledAction(nativeName, detail) {
        observations.push({ nativeName, detail });
        return true;
      },
    },
  },
  GetGameTimer: () => now,
  NetworkGetNetworkIdFromEntity: (entity) => entity + 1000,
  GetVehiclePedIsIn: () => 77,
  IsDuplicityVersion: () => false,
  PlayerId: () => 5,
  PlayerPedId: () => 12,
  CreateVehicle(model) { return model; },
  SetEntityCoords(entity) { return entity; },
  SetVehicleFixed(vehicle) { fixedVehicle = vehicle; return "fixed"; },
  SetVehicleEnginePowerMultiplier(_vehicle, value) { return value; },
};
runtime.globalThis = runtime;
vm.runInNewContext(sharedJs, runtime, { filename: sharedJsPath, timeout: 5000 });
assert.equal(runtime.SetVehicleFixed(77), "fixed");
assert.equal(fixedVehicle, 77);
assert.deepEqual(observations.shift(), {
  nativeName: "SetVehicleFixed",
  detail: 77,
});
assert.equal(runtime.SetVehicleEnginePowerMultiplier(77, 2.5), 2.5);
const vehicleModifierObservation = observations.shift();
assert.equal(vehicleModifierObservation.nativeName, "SetVehicleEnginePowerMultiplier");
assert.equal(vehicleModifierObservation.detail.entityNetId, 1077);
assert.equal(vehicleModifierObservation.detail.value, 2.5);
now += 300;
runtime.SetVehicleFixed(88);
assert.equal(observations.length, 0, "non-local vehicles must not create a bypass observation");
runtime.SetEntityCoords(12, 1, 2, 3);
assert.equal(observations.shift().nativeName, "SetEntityCoords");
assert.equal(runtime.CreateVehicle("adder"), "adder");
assert.deepEqual(observations.shift(), { nativeName: "CreateVehicle", detail: "adder" });

const lateObservations = [];
const lateRuntime = {
  Date,
  Map,
  exports: {},
  GetGameTimer: () => 5000,
  GetVehiclePedIsIn: () => 31,
  IsDuplicityVersion: () => false,
  PlayerId: () => 2,
  PlayerPedId: () => 21,
  SetVehicleFixed: () => true,
};
lateRuntime.globalThis = lateRuntime;
vm.runInNewContext(sharedJs, lateRuntime, { filename: sharedJsPath, timeout: 5000 });
lateRuntime.exports.Wails = {
  ObserveInstalledAction(nativeName) { lateObservations.push(nativeName); return true; },
};
lateRuntime.SetVehicleFixed(31);
assert.deepEqual(lateObservations, ["SetVehicleFixed"], "hooks must survive Wails starting after the target resource");

const serverObservations = [];
const serverRuntime = {
  Date,
  Map,
  console: { log() {}, error() {} },
  exports: {
    Wails: {
      ObserveInstalledAction(nativeName, targetOrDetail) {
        serverObservations.push({ nativeName, targetOrDetail });
        return true;
      },
    },
  },
  GetPedInVehicleSeat: () => 91,
  GetPlayerName: (playerId) => playerId === 42 ? "Player" : null,
  IsDuplicityVersion: () => true,
  IsPedAPlayer: (ped) => ped === 91,
  NetworkGetEntityOwner: () => 42,
  CreateVehicle: (model) => model,
  SetVehicleFixed: () => true,
};
serverRuntime.globalThis = serverRuntime;
vm.runInNewContext(sharedJs, serverRuntime, { filename: sharedJsPath, timeout: 5000 });
serverRuntime.SetVehicleFixed(77);
assert.deepEqual(serverObservations.shift(), { nativeName: "SetVehicleFixed", targetOrDetail: 42 });
assert.equal(serverRuntime.CreateVehicle(12345), 12345);
assert.deepEqual(serverObservations.shift(), { nativeName: "CreateVehicle", targetOrDetail: 12345 });

const emittedEvents = [];
const eventIntents = [];
const clientNetHandlers = new Map();
let clientInvokingResource = null;
let clientNetCallbackCalls = 0;
let clientDirectCallbackCalls = 0;
let clientLocalCallbackCalls = 0;
let clientBootstrapCallbackCalls = 0;
let clientExportCall = false;
const clientEventRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetInvokingResource: () => clientInvokingResource,
  IsDuplicityVersion: () => false,
  TriggerServerEventInternal(eventName, ...args) { emittedEvents.push({ eventName, args }); },
  emitNet(eventName, ...args) {
    return clientEventRuntime.TriggerServerEventInternal(eventName, ...args);
  },
  TriggerEventInternal(eventName, ...args) {
    for (const callback of clientNetHandlers.get(eventName) || []) callback(...args);
  },
  emit(eventName, ...args) { return clientEventRuntime.TriggerEventInternal(eventName, ...args); },
  onNet(eventName, callback) {
    const callbacks = clientNetHandlers.get(eventName) || [];
    callbacks.push(callback);
    clientNetHandlers.set(eventName, callbacks);
  },
  AddEventHandler(eventName, callback) {
    const callbacks = clientNetHandlers.get(eventName) || [];
    callbacks.push(callback);
    clientNetHandlers.set(eventName, callbacks);
  },
  RegisterNetEvent: () => true,
  exports: {
    Wails: {
      RegisterInstalledEventBridge(runtimeKind) {
        assert.equal(runtimeKind, "js");
        return (eventName, file, line, rpcName) => {
          eventIntents.push({ eventName, file, line, rpcName });
          return true;
        };
      },
    },
  },
  source: 0,
};
clientEventRuntime.globalThis = clientEventRuntime;
const rawClientEmit = clientEventRuntime.emit;
const rawClientTriggerEventInternal = clientEventRuntime.TriggerEventInternal;
const rawClientTriggerServerEventInternal = clientEventRuntime.TriggerServerEventInternal;
const clientEventContext = vm.createContext(clientEventRuntime);
vm.runInContext(sharedJs, clientEventContext, { filename: sharedJsPath, timeout: 5000 });
assert.equal(clientEventRuntime.TriggerEventInternal, rawClientTriggerEventInternal,
  "Wails must preserve FiveM's JS local-event scheduler primitive");
assert.equal(clientEventRuntime.TriggerServerEventInternal, rawClientTriggerServerEventInternal,
  "Wails must preserve FiveM's JS network scheduler primitive");
clientEventRuntime.AddEventHandler("__cfx_export_spawnmanager_setAutoSpawn", (setCB) => {
  setCB((value) => { clientExportCall = value; });
});
vm.runInContext(`
  let resolvedExport;
  emit("__cfx_export_spawnmanager_setAutoSpawn", (fn) => { resolvedExport = fn; });
  if (resolvedExport) resolvedExport(true);
`, clientEventContext, {
  filename: "citizen:/scripting/v8/main.js",
  lineOffset: 585,
  timeout: 5000,
});
assert.equal(clientExportCall, true, "FiveM's V8 export proxy must retain its native emit route");
vm.runInContext("emitNet('inventory:take', 7)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.length, 1);
assert.equal(eventIntents[0].eventName, "inventory:take");
assert.equal(eventIntents[0].file, "client.js");
assert.ok(Number.isSafeInteger(eventIntents[0].line) && eventIntents[0].line >= 1);
assert.equal(eventIntents[0].rpcName, "");
assert.deepEqual(emittedEvents, [{ eventName: "inventory:take", args: [7] }]);
vm.runInContext("emitNet('QBCore:Server:TriggerCallback', 'garage:get', 8)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents[1].rpcName, "garage:get");
assert.deepEqual(emittedEvents[1], {
  eventName: "QBCore:Server:TriggerCallback",
  args: ["garage:get", 8],
});
clientEventRuntime.Error = class ForgedError {
  stack = "at forged (@managed_resource/client.js:1:1)";
};
clientEventRuntime.emitNet("inventory:executor", 9);
assert.equal(emittedEvents.length, 2, "an unmanaged JS callsite must fail closed before emitNet");
clientEventRuntime.emit("onClientMapStart", 1);
clientEventRuntime.emitNet("mapmanager:changeGameType", 11);
assert.equal(clientBootstrapCallbackCalls, 0, "bootstrap callback has not been registered yet");
assert.deepEqual(emittedEvents[2], { eventName: "mapmanager:changeGameType", args: [11] },
  "FiveM mapmanager traffic must use its native network route");
clientEventRuntime.onNet("server:update", () => { clientNetCallbackCalls += 1; });
clientEventRuntime.RegisterNetEvent("server:direct");
clientEventRuntime.AddEventHandler("server:direct", () => { clientDirectCallbackCalls += 1; });
clientEventRuntime.AddEventHandler("local:only", () => { clientLocalCallbackCalls += 1; });
clientEventRuntime.AddEventHandler("onClientMapStart", () => { clientBootstrapCallbackCalls += 1; });
clientEventRuntime.emit("onClientMapStart", 2);
assert.equal(clientBootstrapCallbackCalls, 1, "FiveM map bootstrap must bypass the client callsite gate");
clientEventRuntime.source = 0;
clientInvokingResource = "managed_resource";
for (const callback of clientNetHandlers.get("server:update")) callback(1);
for (const callback of clientNetHandlers.get("server:direct")) callback(1);
for (const callback of clientNetHandlers.get("local:only")) callback(1);
clientEventRuntime.source = 65535;
clientInvokingResource = "executor_resource";
for (const callback of clientNetHandlers.get("server:update")) callback(2);
clientInvokingResource = null;
for (const callback of clientNetHandlers.get("server:update")) callback(3);
for (const callback of clientNetHandlers.get("server:direct")) callback(3);
clientEventRuntime.source = 0;
clientInvokingResource = "managed_resource";
vm.runInContext("emit('server:update', 4); emit('server:direct', 4)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
rawClientEmit("server:update", 5);
rawClientEmit("server:direct", 5);
clientEventRuntime.TriggerEventInternal("server:update", 6);
clientEventRuntime.TriggerEventInternal("local:only", 6);
clientEventRuntime.TriggerServerEventInternal("inventory:internal", 10);
vm.runInContext("emit('local:only', 5)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(clientNetCallbackCalls, 2, "real server and managed local JS calls must reach onNet");
assert.equal(clientDirectCallbackCalls, 2, "direct JS net registration must use the same compatibility gate");
assert.equal(clientLocalCallbackCalls, 3, "purely local JS scheduler dispatch must remain unaffected");
assert.deepEqual(emittedEvents[3], { eventName: "inventory:internal", args: [10] },
  "FiveM's direct JS scheduler primitive must remain untouched");

const legacyLoaderEmittedEvents = [];
const legacyLoaderClientRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "core",
  GetGameTimer: () => 1000,
  GetInvokingResource: () => null,
  GetResourceMetadata: (_resource, key) => key === "wails_clientloader_compat" ? "1" : null,
  IsDuplicityVersion: () => false,
  TriggerServerEventInternal(eventName, ...args) { legacyLoaderEmittedEvents.push({ eventName, args }); },
  emitNet(eventName, ...args) {
    return legacyLoaderClientRuntime.TriggerServerEventInternal(eventName, ...args);
  },
  exports: {
    Wails: {
      RegisterInstalledEventBridge() { return () => "pending"; },
    },
  },
  source: 0,
};
legacyLoaderClientRuntime.globalThis = legacyLoaderClientRuntime;
const legacyLoaderClientContext = vm.createContext(legacyLoaderClientRuntime);
vm.runInContext(sharedJs, legacyLoaderClientContext, { filename: sharedJsPath, timeout: 5000 });
vm.runInContext("emitNet('__clientloader_core', 9)", legacyLoaderClientContext, {
  filename: "@core/clientloader/clientloader.js",
  timeout: 5000,
});
assert.deepEqual(legacyLoaderEmittedEvents, [{ eventName: "__clientloader_core", args: [9] }],
  "a manifest-marked existing JS loader must not wait for a later Wails session");

const pendingEmittedEvents = [];
const pendingFlushTimers = [];
let pendingBridgeReady = false;
const pendingClientRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetGameTimer: () => 1000,
  GetInvokingResource: () => null,
  IsDuplicityVersion: () => false,
  setTimeout(callback) {
    const timer = { callback, unref() {} };
    pendingFlushTimers.push(timer);
    return timer;
  },
  TriggerServerEventInternal(eventName, ...args) { pendingEmittedEvents.push({ eventName, args }); },
  emitNet(eventName, ...args) {
    return pendingClientRuntime.TriggerServerEventInternal(eventName, ...args);
  },
  exports: {
    Wails: {
      RegisterInstalledEventBridge() {
        return () => (pendingBridgeReady ? true : "pending");
      },
    },
  },
  source: 0,
};
pendingClientRuntime.globalThis = pendingClientRuntime;
const pendingClientContext = vm.createContext(pendingClientRuntime);
vm.runInContext(sharedJs, pendingClientContext, { filename: sharedJsPath, timeout: 5000 });
vm.runInContext("emitNet('inventory:startup', 9)", pendingClientContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(pendingEmittedEvents, [],
  "a managed startup event must remain queued while protection is pending");
pendingBridgeReady = true;
pendingFlushTimers.shift().callback();
assert.deepEqual(pendingEmittedEvents, [{ eventName: "inventory:startup", args: [9] }],
  "the retry timer must flush an authorized call without another event invocation");
vm.runInContext("emitNet('inventory:ready', 10)", pendingClientContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(pendingEmittedEvents, [
  { eventName: "inventory:startup", args: [9] },
  { eventName: "inventory:ready", args: [10] },
], "authorized startup traffic must flush in FIFO order");

const lateBridgeEmittedEvents = [];
let lateBridgeNow = 4_294_967_200;
let lateBridgeAvailable = false;
const lateBridgeRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetGameTimer: () => lateBridgeNow,
  GetInvokingResource: () => null,
  IsDuplicityVersion: () => false,
  TriggerServerEventInternal(eventName, ...args) { lateBridgeEmittedEvents.push({ eventName, args }); },
  emitNet(eventName, ...args) {
    return lateBridgeRuntime.TriggerServerEventInternal(eventName, ...args);
  },
  exports: { Wails: {} },
  source: 0,
};
lateBridgeRuntime.exports.Wails.RegisterInstalledEventBridge = () => (
  lateBridgeAvailable ? () => true : null
);
lateBridgeRuntime.globalThis = lateBridgeRuntime;
const lateBridgeContext = vm.createContext(lateBridgeRuntime);
vm.runInContext(sharedJs, lateBridgeContext, { filename: sharedJsPath, timeout: 5000 });
vm.runInContext("emitNet('inventory:late-bridge', 9)", lateBridgeContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(lateBridgeEmittedEvents, [],
  "a missing Wails bridge must not create a passthrough lane");
lateBridgeAvailable = true;
lateBridgeNow = 154;
vm.runInContext("emitNet('inventory:protected', 10)", lateBridgeContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(lateBridgeEmittedEvents, [
  { eventName: "inventory:late-bridge", args: [9] },
  { eventName: "inventory:protected", args: [10] },
], "a late bridge must authorize and flush captured calls in FIFO order");

const boundedPendingEvents = [];
let boundedPendingReady = false;
const boundedPendingRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetGameTimer: () => 1000,
  GetInvokingResource: () => null,
  IsDuplicityVersion: () => false,
  emitNet(_eventName, value) { boundedPendingEvents.push(value); },
  exports: {
    Wails: {
      RegisterInstalledEventBridge() {
        return () => (boundedPendingReady ? true : "pending");
      },
    },
  },
  source: 0,
};
boundedPendingRuntime.globalThis = boundedPendingRuntime;
const boundedPendingContext = vm.createContext(boundedPendingRuntime);
vm.runInContext(sharedJs, boundedPendingContext, { filename: sharedJsPath, timeout: 5000 });
for (let value = 1; value <= 65; value += 1) {
  vm.runInContext(`emitNet('inventory:bounded-startup', ${value})`, boundedPendingContext, {
    filename: "@managed_resource/startup.js",
    timeout: 5000,
  });
}
assert.deepEqual(boundedPendingEvents, [], "pending traffic must never dispatch before authorization");
boundedPendingReady = true;
vm.runInContext("emitNet('inventory:bounded-startup', 66)", boundedPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.equal(boundedPendingEvents.length, 65, "the startup FIFO must remain bounded at 64 entries");
assert.deepEqual(boundedPendingEvents.slice(0, 3), [1, 2, 3]);
assert.deepEqual(boundedPendingEvents.slice(-2), [64, 66]);
assert.equal(boundedPendingEvents.includes(65), false, "a full FIFO must drop the newest call");

const expiringPendingEvents = [];
const expiringPendingTimers = [];
let expiringPendingNow = 1000;
let expiringPendingReady = false;
const expiringPendingRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetGameTimer: () => expiringPendingNow,
  GetInvokingResource: () => null,
  IsDuplicityVersion: () => false,
  setTimeout(callback) {
    const timer = { callback, unref() {} };
    expiringPendingTimers.push(timer);
    return timer;
  },
  emitNet(_eventName, value) { expiringPendingEvents.push(value); },
  exports: {
    Wails: {
      RegisterInstalledEventBridge() {
        return () => (expiringPendingReady ? true : "pending");
      },
    },
  },
  source: 0,
};
expiringPendingRuntime.globalThis = expiringPendingRuntime;
const expiringPendingContext = vm.createContext(expiringPendingRuntime);
vm.runInContext(sharedJs, expiringPendingContext, { filename: sharedJsPath, timeout: 5000 });
vm.runInContext("emitNet('inventory:expiring-startup', 1)", expiringPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
expiringPendingNow = 11_001;
expiringPendingTimers.shift().callback();
assert.deepEqual(expiringPendingEvents, [], "a pending JS call must expire after ten seconds");
expiringPendingReady = true;
vm.runInContext("emitNet('inventory:expiring-startup', 2)", expiringPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(expiringPendingEvents, [2], "an expired call must never accompany later traffic");

const failingPendingEvents = [];
const failingPendingTimers = [];
let failingPendingReady = false;
const failingPendingRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetGameTimer: () => 1000,
  GetInvokingResource: () => null,
  IsDuplicityVersion: () => false,
  setTimeout(callback) {
    const timer = { callback, unref() {} };
    failingPendingTimers.push(timer);
    return timer;
  },
  emitNet(_eventName, value) {
    if (value === 1) throw new Error("unserializable startup payload");
    failingPendingEvents.push(value);
  },
  exports: {
    Wails: {
      RegisterInstalledEventBridge() {
        return () => (failingPendingReady ? true : "pending");
      },
    },
  },
  source: 0,
};
failingPendingRuntime.globalThis = failingPendingRuntime;
const failingPendingContext = vm.createContext(failingPendingRuntime);
vm.runInContext(sharedJs, failingPendingContext, { filename: sharedJsPath, timeout: 5000 });
for (const value of [1, 2]) {
  vm.runInContext(`emitNet('inventory:failing-startup', ${value})`, failingPendingContext, {
    filename: "@managed_resource/startup.js",
    timeout: 5000,
  });
}
failingPendingReady = true;
failingPendingTimers.shift().callback();
assert.deepEqual(failingPendingEvents, [2],
  "one delayed trigger failure must not strand a later authorized JS call");

const netHandlers = new Map();
let consumeAllowed = false;
let consumeCalls = 0;
let protectedCallbackCalls = 0;
let protectedRpcCallbackCalls = 0;
let serverBootstrapCallbackCalls = 0;
let nativeRemoveCalls = 0;
let serverNow = 9000;
const serverEventRuntime = {
  Buffer,
  Date,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetGameTimer: () => serverNow,
  IsDuplicityVersion: () => true,
  onNet(eventName, callback) {
    const callbacks = netHandlers.get(eventName) || [];
    callbacks.push(callback);
    netHandlers.set(eventName, callbacks);
  },
  RemoveEventHandler(eventName, callback) {
    nativeRemoveCalls += 1;
    const callbacks = netHandlers.get(eventName) || [];
    netHandlers.set(eventName, callbacks.filter((entry) => entry !== callback));
  },
  exports: {
    Wails: {
      ConsumeInstalledServerEvent(eventName, sender, runtimeKind, payload) {
        consumeCalls += 1;
        assert.equal(sender, 44);
        assert.equal(runtimeKind, "js");
        assert.equal(payload.valid, true);
        if (eventName === "inventory:take") {
          assert.equal(payload.bytes, 8);
          assert.equal(payload.count, 1);
          assert.equal(payload.rpcName, null);
        } else {
          assert.equal(eventName, "esx:triggerServerCallback");
          assert.equal(payload.rpcName, "inventory:get");
          assert.equal(payload.count, 2);
        }
        assert.equal(payload.depth, 1);
        return consumeAllowed;
      },
    },
  },
  source: 0,
};
serverEventRuntime.globalThis = serverEventRuntime;
vm.runInNewContext(sharedJs, serverEventRuntime, { filename: sharedJsPath, timeout: 5000 });
serverEventRuntime.onNet("inventory:take", () => { protectedCallbackCalls += 1; });
serverEventRuntime.onNet("inventory:take", () => { protectedCallbackCalls += 1; });
const removedHandler = () => { protectedCallbackCalls += 100; };
serverEventRuntime.onNet("inventory:take", removedHandler);
serverEventRuntime.RemoveEventHandler("inventory:take", removedHandler);
const temporaryHandler = () => { protectedCallbackCalls += 1000; };
serverEventRuntime.onNet("inventory:temporary", temporaryHandler);
serverEventRuntime.RemoveEventHandler("inventory:temporary", temporaryHandler);
serverEventRuntime.RemoveEventHandler("native:unknown", () => undefined);
assert.equal(netHandlers.get("inventory:take").length, 1,
  "sibling JS handlers must share one dispatcher for each real Cfx delivery");
assert.equal(netHandlers.get("inventory:temporary").length, 0,
  "removing the last protected callback must release its central dispatcher");
assert.equal(nativeRemoveCalls, 2, "protected JS removal must preserve native pair delegation");
serverEventRuntime.source = 44;
for (const callback of netHandlers.get("inventory:take")) callback(7);
assert.equal(protectedCallbackCalls, 0, "a raw remote event must never reach managed callbacks");
consumeAllowed = true;
serverNow += 1;
for (const callback of netHandlers.get("inventory:take")) callback(7);
assert.equal(protectedCallbackCalls, 2, "one valid dispatch must reach sibling handlers");
consumeAllowed = false;
for (const callback of netHandlers.get("inventory:take")) callback(99);
assert.equal(protectedCallbackCalls, 2, "a same-tick replay must not reuse another dispatch's intent");
assert.equal(consumeCalls, 3, "every real dispatch must be validated exactly once");
serverEventRuntime.onNet("esx:triggerServerCallback", () => { protectedRpcCallbackCalls += 1; });
consumeAllowed = true;
serverNow += 1;
for (const callback of netHandlers.get("esx:triggerServerCallback")) callback("inventory:get", 7);
assert.equal(protectedRpcCallbackCalls, 1, "a concrete RPC route must retain its callback name");
const consumeCallsBeforeBootstrap = consumeCalls;
serverEventRuntime.onNet("mapmanager:roundComplete", () => { serverBootstrapCallbackCalls += 1; });
for (const callback of netHandlers.get("mapmanager:roundComplete")) callback(7);
assert.equal(serverBootstrapCallbackCalls, 1, "FiveM map bootstrap handlers must stay on their native route");
assert.equal(consumeCalls, consumeCallsBeforeBootstrap, "bootstrap handlers must not require a Wails intent");
serverEventRuntime.source = 0;
for (const callback of netHandlers.get("inventory:take")) callback(7);
assert.equal(protectedCallbackCalls, 4, "local server events must remain ungated");

assert.match(serverLua, /installedActionDurationMs\s*=\s*3000/);
assert.match(serverLua, /exports\('ObserveInstalledAction'/);
assert.match(serverLua, /RegisterNetEvent\('wails:installedServerEventIntent'\)/);
assert.match(serverLua, /exports\('ConsumeInstalledServerEvent'/);
assert.match(serverLua, /matchesCurrentPublicSession[\s\S]*installedEvent/);
assert.match(serverLua, /isInstalledEventProtectionReady[\s\S]*clientReadyConfirmed == true/);
const installedEventConsumerStart = serverLua.indexOf("exports('ConsumeInstalledServerEvent'");
const installedEventConsumerEnd = serverLua.indexOf(
  "-- Server-authoritative short-lived authorization",
  installedEventConsumerStart,
);
const installedEventConsumer = serverLua.slice(installedEventConsumerStart, installedEventConsumerEnd);
assert.match(
  installedEventConsumer,
  /not WailsSessionSecurityPrivate\.isInstalledEventProtectionReady\(targetId\)[\s\S]*allowClientloaderBootstrapEvent\([\s\S]*return true/,
  "the only pre-ready route must be the bounded manifest-declared clientloader compatibility path",
);
assert.doesNotMatch(installedEventConsumer, /if not WailsSessionSecurityPrivate\.isInstalledEventProtectionReady\(targetId\) then return true/);
assert.ok(
  installedEventConsumer.indexOf("consumeInstalledServerEventIntent(")
    < installedEventConsumer.indexOf("allowClientloaderBootstrapEvent(")
    && installedEventConsumer.indexOf("allowClientloaderBootstrapEvent(")
    < installedEventConsumer.indexOf("allowAutoClientLoaderBootstrapEvent("),
  "an authenticated intent must precede both bounded bootstrap compatibility fallbacks",
);
assert.match(installedEventConsumer, /return false\s*\nend\)/);
assert.match(serverLua, /installedRpcDestinationVerified/);
assert.match(serverLua, /intent\.rpcName == rpcName/);
assert.match(serverLua, /installedActionNativeCategories\[nativeName\]/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, entityType, model\)/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)/);

function runInstaller(resources, ignoredResources = [], mode = "install", autoClientLoader = false) {
  const child = spawnSync(process.execPath, [sharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({ mode, resources, ignoredResources, autoClientLoader }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(child.status, 0, `installer child failed:\n${child.stdout}\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-shared-installer-"));
try {
  const mixedPath = path.join(fixtureRoot, "mixed");
  const ignoredPath = path.join(fixtureRoot, "ignored");
  const escrowPath = path.join(fixtureRoot, "escrow");
  const clientloaderPath = path.join(fixtureRoot, "clientloader");
  fs.mkdirSync(mixedPath);
  fs.mkdirSync(ignoredPath);
  fs.mkdirSync(escrowPath);
  fs.mkdirSync(clientloaderPath);
  fs.mkdirSync(path.join(clientloaderPath, "clientloader"));
  fs.mkdirSync(path.join(clientloaderPath, "scripts", "core", "client"), { recursive: true });
  fs.writeFileSync(path.join(mixedPath, "fxmanifest.lua"), "fx_version 'cerulean'\r\nclient_script 'client.lua'\r\nserver_script 'server.js'\r\n");
  fs.writeFileSync(path.join(mixedPath, "client.lua"), [
    "TriggerServerEvent('inventory:take', 7)",
    "ESX.TriggerServerCallback('inventory:get', function() end)",
    "TriggerServerEvent(dynamicEventName, 9)",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(mixedPath, "server.js"), [
    "onNet('inventory:take', () => {});",
    "QBCore.Functions.CreateCallback('inventory:get', () => {});",
    "onNet(dynamicHandlerName, () => {});",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(ignoredPath, "fxmanifest.lua"), "shared_script '@Wails/stuff/include.lua'\nclient_script 'client.lua'\n");
  fs.writeFileSync(path.join(escrowPath, "fxmanifest.lua"), "client_script 'client.lua'\n");
  fs.writeFileSync(path.join(escrowPath, ".fxap"), "protected");
  fs.writeFileSync(path.join(clientloaderPath, "fxmanifest.lua"), [
    "shared_script 'clientloader/clientloader.lua'",
    "clientloader 'scripts/core/client/main.lua'",
    "server_script 'server.lua'",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(clientloaderPath, "clientloader", "clientloader.lua"), "TriggerServerEvent(loaderEventName)\n");
  fs.writeFileSync(path.join(clientloaderPath, "scripts", "core", "client", "main.lua"),
    "TriggerServerEvent('randale:player:requestLoad')\n");
  fs.writeFileSync(path.join(clientloaderPath, "server.lua"),
    "RegisterNetEvent('randale:player:requestLoad')\n");

  const resources = [
    { name: "mixed", path: mixedPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: true, ignore: false,
      scripts: { client: ["client.lua"], server: ["server.js"], shared: [] } },
    { name: "ignored", path: ignoredPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
      scripts: { client: ["client.lua"], server: [], shared: [] } },
    { name: "escrow", path: escrowPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
      scripts: { client: ["client.lua"], server: [], shared: [] } },
    { name: "clientloader", path: clientloaderPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
      scripts: { client: ["scripts/core/client/main.lua"], server: ["server.lua"], shared: ["clientloader/clientloader.lua"] } },
  ];
  const first = runInstaller(resources, ["ignored"]);
  assert.equal(first.installed, 2, JSON.stringify(first));
  assert.equal(first.removed, 1);
  assert.equal(first.skipped, 1);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.coverage.totals, {
    total: 4, instrumented: 2, ignored: 1, escrow: 1, unsupported: 0, failed: 0, dynamic: 2,
  });
  assert.match(first.coverage.fingerprint, /^[0-9a-f]{64}$/);
  const mixedCoverage = first.coverage.resources.find((entry) => entry.name === "mixed");
  assert.equal(mixedCoverage.status, "instrumented");
  assert.equal(mixedCoverage.mysqlProvider, false);
  assert.match(mixedCoverage.sourceHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(mixedCoverage.outgoing, [
    { name: "inventory:take", runtime: "lua", file: "client.lua", line: 1 },
  ]);
  assert.deepEqual(mixedCoverage.handlers, [
    { name: "inventory:take", runtime: "js", file: "server.js", line: 1 },
  ]);
  assert.deepEqual(mixedCoverage.rpcOutgoing, [
    { name: "inventory:get", runtime: "lua", file: "client.lua", line: 2 },
  ]);
  assert.deepEqual(mixedCoverage.rpcHandlers, [
    { name: "inventory:get", runtime: "js", file: "server.js", line: 2 },
  ]);
  assert.equal(mixedCoverage.dynamicOutgoing, 1);
  assert.equal(mixedCoverage.dynamicHandlers, 1);
  assert.equal(first.coverage.resources.find((entry) => entry.name === "ignored").status, "ignored");
  assert.equal(first.coverage.resources.find((entry) => entry.name === "escrow").status, "escrow");
  const clientloaderCoverage = first.coverage.resources.find((entry) => entry.name === "clientloader");
  assert.deepEqual(clientloaderCoverage.outgoing, [
    { name: "randale:player:requestLoad", runtime: "lua", file: "scripts/core/client/main.lua", line: 1 },
  ]);
  assert.deepEqual(clientloaderCoverage.handlers, [
    { name: "randale:player:requestLoad", runtime: "lua", file: "server.lua", line: 1 },
  ]);
  const mixedManifest = fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8");
  assert.match(mixedManifest, /wails_shared_integration '1'/);
  assert.match(mixedManifest, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.match(mixedManifest, /@Wails\/stuff\/shared\/shared\.js/);
  assert.ok(mixedManifest.includes("\r\n"), "installer must preserve CRLF manifests");
  assert.doesNotMatch(fs.readFileSync(path.join(ignoredPath, "fxmanifest.lua"), "utf8"), /@Wails\/stuff\//);

  const second = runInstaller(resources, ["ignored"]);
  assert.equal(second.unchanged, 3);
  assert.equal(second.skipped, 1);
  assert.equal(second.coverage.fingerprint, first.coverage.fingerprint,
    "managed manifest entries must not change the stable coverage fingerprint");
  assert.equal((fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8").match(/wails_shared_integration/g) || []).length, 1);

  const uninstalled = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(uninstalled.removed, 2);
  assert.equal(uninstalled.unchanged, 1);
  assert.equal(uninstalled.skipped, 1);
  assert.deepEqual(uninstalled.errors, []);
  assert.doesNotMatch(fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8"), /@Wails\/stuff\//);

  const secondUninstall = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(secondUninstall.unchanged, 3);
  assert.equal(secondUninstall.skipped, 1);
  assert.deepEqual(secondUninstall.errors, []);
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

const autoLoaderFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-auto-clientloader-"));
try {
  const genericPath = path.join(autoLoaderFixtureRoot, "generic");
  const corePath = path.join(autoLoaderFixtureRoot, "core");
  const foreignPath = path.join(autoLoaderFixtureRoot, "foreign");
  const driftPath = path.join(autoLoaderFixtureRoot, "drift");
  const monitorPath = path.join(autoLoaderFixtureRoot, "monitor");
  const spawnmanagerPath = path.join(autoLoaderFixtureRoot, "spawnmanager");
  for (const resourcePath of [genericPath, corePath, foreignPath, driftPath, monitorPath, spawnmanagerPath]) {
    fs.mkdirSync(resourcePath, { recursive: true });
  }

  fs.mkdirSync(path.join(genericPath, "client"));
  fs.writeFileSync(path.join(genericPath, "client", "a.lua"), "print('a')\n");
  fs.writeFileSync(path.join(genericPath, "client", "b.lua"), "print('b')\n");
  fs.writeFileSync(path.join(genericPath, "client.js"), "console.log('js');\n");
  const genericOriginal = [
    "fx_version 'cerulean'",
    "client_scripts {",
    "    'client/*.lua',",
    "    'client.js',",
    "}",
    "ui_page 'web/index.html'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(genericPath, "fxmanifest.lua"), genericOriginal);

  fs.mkdirSync(path.join(corePath, "clientloader"));
  fs.mkdirSync(path.join(corePath, "scripts", "client"), { recursive: true });
  fs.mkdirSync(path.join(corePath, "frontend"));
  fs.writeFileSync(path.join(corePath, "clientloader", "clientloader.lua"), [
    "local bps = GetConvarInt('paradise_clientloader_bps', 1)",
    "local chunk = '@@clientloader: '",
    "RegisterNetEvent('__clientloader_core')",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(corePath, "scripts", "client", "main.lua"), "print('core')\n");
  fs.writeFileSync(path.join(corePath, "frontend", "index.html"), "<html></html>\n");
  fs.writeFileSync(path.join(corePath, "frontend", "ui.js"), "console.log('ui');\n");
  const coreOriginal = [
    "fx_version 'cerulean'",
    "shared_script 'clientloader/clientloader.lua'",
    "clientloader {",
    "    'scripts/client/main.lua',",
    "    'frontend/index.html',",
    "    'frontend/ui.js',",
    "}",
    "ui_page 'frontend/index.html'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(corePath, "fxmanifest.lua"), coreOriginal);

  fs.writeFileSync(path.join(foreignPath, "foreign_loader.lua"), "print('foreign')\n");
  fs.writeFileSync(path.join(foreignPath, "client.lua"), "print('client')\n");
  fs.writeFileSync(path.join(foreignPath, "fxmanifest.lua"), [
    "fx_version 'cerulean'",
    "shared_script 'foreign_loader.lua'",
    "clientloader 'client.lua'",
    "",
  ].join("\n"));

  fs.writeFileSync(path.join(driftPath, "client.lua"), "print('drift')\n");
  fs.writeFileSync(path.join(driftPath, "fxmanifest.lua"), [
    "fx_version 'cerulean'",
    "client_script 'client.lua'",
    "",
  ].join("\n"));

  fs.writeFileSync(path.join(monitorPath, "client.lua"), "print('monitor')\n");
  const monitorOriginal = [
    "fx_version 'cerulean'",
    "game 'common'",
    "client_script 'client.lua'",
    "",
  ].join("\n");
  const monitorPreviouslyInstalled = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '1'",
    "shared_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "-- Wails auto clientloader (managed)",
    "wails_auto_clientloader '1'",
    "shared_script '@Wails/stuff/clientloader/clientloader.lua'",
    "clientloader { 'client.lua' }",
    "-- /Wails auto clientloader",
    "fx_version 'cerulean'",
    "game 'common'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(monitorPath, "fxmanifest.lua"), monitorPreviouslyInstalled);
  const sha256 = (value) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
  fs.writeFileSync(path.join(monitorPath, ".wails-clientloader-state.json"), JSON.stringify({
    version: 1,
    manifest: "fxmanifest.lua",
    originalBase64: Buffer.from(monitorOriginal, "utf8").toString("base64"),
    originalSha256: sha256(monitorOriginal),
    installedSha256: sha256(monitorPreviouslyInstalled),
    previousSha256: sha256(monitorOriginal),
  }));

  fs.writeFileSync(path.join(spawnmanagerPath, "spawnmanager.lua"), "print('spawnmanager')\n");
  const spawnmanagerOriginal = [
    "fx_version 'cerulean'",
    "game 'gta5'",
    "client_script 'spawnmanager.lua'",
    "",
  ].join("\n");
  const spawnmanagerPreviouslyInstalled = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '1'",
    "shared_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "-- Wails auto clientloader (managed)",
    "wails_auto_clientloader '1'",
    "shared_script '@Wails/stuff/clientloader/clientloader.lua'",
    "clientloader { 'spawnmanager.lua' }",
    "-- /Wails auto clientloader",
    "fx_version 'cerulean'",
    "game 'gta5'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(spawnmanagerPath, "fxmanifest.lua"), spawnmanagerPreviouslyInstalled);
  fs.writeFileSync(path.join(spawnmanagerPath, ".wails-clientloader-state.json"), JSON.stringify({
    version: 1,
    manifest: "fxmanifest.lua",
    originalBase64: Buffer.from(spawnmanagerOriginal, "utf8").toString("base64"),
    originalSha256: sha256(spawnmanagerOriginal),
    installedSha256: sha256(spawnmanagerPreviouslyInstalled),
    previousSha256: sha256(spawnmanagerOriginal),
  }));

  const genericResource = {
    name: "generic", path: genericPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: true, ignore: false,
    scripts: { client: ["client/*.lua", "client.js"], server: [], shared: [] },
    clientloader: { entries: [] },
  };
  const coreResource = {
    name: "core", path: corePath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
    scripts: { client: ["scripts/client/main.lua"], server: [], shared: ["clientloader/clientloader.lua"] },
    clientloader: { entries: ["scripts/client/main.lua", "frontend/index.html", "frontend/ui.js"] },
  };
  const foreignResource = {
    name: "foreign", path: foreignPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
    scripts: { client: ["client.lua"], server: [], shared: ["foreign_loader.lua"] },
    clientloader: { entries: ["client.lua"] },
  };
  const driftResource = {
    name: "drift", path: driftPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
    scripts: { client: ["client.lua"], server: [], shared: [] },
    clientloader: { entries: [] },
  };
  const monitorResource = {
    name: "monitor", path: monitorPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
    scripts: { client: ["client.lua"], server: [], shared: [] },
    clientloader: { entries: [] },
  };
  const spawnmanagerResource = {
    name: "spawnmanager", path: spawnmanagerPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
    scripts: { client: ["spawnmanager.lua"], server: [], shared: [] },
    clientloader: { entries: [] },
  };

  const monitorRestore = runInstaller([monitorResource], [], "install", true);
  assert.deepEqual(monitorRestore.errors, []);
  assert.equal(monitorRestore.clientLoader.restored, 1);
  assert.equal(monitorRestore.removed, 1);
  assert.equal(monitorRestore.coverage.resources[0]?.status, "ignored");
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorOriginal,
    "an older Wails installation in monitor must be restored byte-for-byte");
  assert.ok(!fs.existsSync(path.join(monitorPath, ".wails-clientloader-state.json")),
    "restored monitor state must be removed");

  const monitorSecond = runInstaller([monitorResource], [], "install", true);
  assert.deepEqual(monitorSecond.errors, []);
  assert.equal(monitorSecond.clientLoader.installed, 0);
  assert.equal(monitorSecond.coverage.resources[0]?.status, "ignored");
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorOriginal,
    "monitor must remain untouched even while Auto Clientloader is enabled");

  const spawnmanagerRestore = runInstaller([spawnmanagerResource], [], "install", true);
  assert.deepEqual(spawnmanagerRestore.errors, []);
  assert.equal(spawnmanagerRestore.clientLoader.restored, 1);
  assert.equal(spawnmanagerRestore.clientLoader.installed, 0);
  assert.equal(spawnmanagerRestore.coverage.resources[0]?.status, "instrumented");
  const spawnmanagerRestoredManifest = fs.readFileSync(path.join(spawnmanagerPath, "fxmanifest.lua"), "utf8");
  assert.match(spawnmanagerRestoredManifest, /client_script 'spawnmanager\.lua'/);
  assert.match(spawnmanagerRestoredManifest, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.doesNotMatch(spawnmanagerRestoredManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/);
  assert.ok(!fs.existsSync(path.join(spawnmanagerPath, ".wails-clientloader-state.json")),
    "the obsolete spawnmanager loader state must be removed after restoring its Cfx script");

  const genericInstall = runInstaller([genericResource], [], "install", true);
  assert.deepEqual(genericInstall.errors, []);
  assert.equal(genericInstall.clientLoader.installed, 1);
  const genericInstalledManifest = fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8");
  assert.match(genericInstalledManifest, /wails_auto_clientloader '1'/);
  assert.doesNotMatch(genericInstalledManifest, /wails_clientloader_compat/);
  assert.match(genericInstalledManifest, /client_script '@Wails\/stuff\/clientloader\/clientloader\.lua'/);
  assert.match(genericInstalledManifest, /clientloader \{[\s\S]*'client\/a\.lua'[\s\S]*'client\/b\.lua'/);
  assert.match(genericInstalledManifest, /client_scripts \{[\s\S]*'client\.js'/);
  assert.match(genericInstalledManifest, /ui_page 'web\/index\.html'/);
  assert.ok(fs.existsSync(path.join(genericPath, ".wails-clientloader-state.json")));

  const genericSecond = runInstaller([genericResource], [], "install", true);
  assert.deepEqual(genericSecond.errors, []);
  assert.equal(genericSecond.clientLoader.unchanged, 1);
  assert.equal(fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8"), genericInstalledManifest);

  const genericDisabled = runInstaller([genericResource], [], "install", false);
  assert.deepEqual(genericDisabled.errors, []);
  assert.equal(genericDisabled.clientLoader.restored, 1);
  const genericDisabledManifest = fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8");
  assert.doesNotMatch(genericDisabledManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/);
  assert.match(genericDisabledManifest, /'client\/\*\.lua'/);
  assert.match(genericDisabledManifest, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.ok(!fs.existsSync(path.join(genericPath, ".wails-clientloader-state.json")));

  const genericUninstalled = runInstaller([genericResource], [], "uninstall", false);
  assert.deepEqual(genericUninstalled.errors, []);
  assert.equal(fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8"), genericOriginal);

  const coreInstall = runInstaller([coreResource], [], "install", true);
  assert.deepEqual(coreInstall.errors, []);
  assert.equal(coreInstall.clientLoader.installed, 0);
  assert.equal(coreInstall.clientLoader.skipped, 1);
  assert.deepEqual(coreInstall.clientLoader.warnings, [{
    resource: "core", reason: "existing_clientloader_detected",
  }]);
  const coreManifest = fs.readFileSync(path.join(corePath, "fxmanifest.lua"), "utf8");
  assert.match(coreManifest, /shared_script 'clientloader\/clientloader\.lua'/);
  assert.match(coreManifest, /clientloader \{/);
  assert.doesNotMatch(coreManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/);
  assert.match(coreManifest, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.match(coreManifest, /wails_clientloader_compat '1'/);
  assert.ok(!fs.existsSync(path.join(corePath, ".wails-clientloader-state.json")));
  for (const entry of ["scripts/client/main.lua", "frontend/index.html", "frontend/ui.js"]) {
    assert.ok(coreManifest.includes(`'${entry}'`), `existing Core loader entry ${entry} must be preserved`);
  }

  // Upgrade regression: builds before 0.2.26 replaced this recognized Core loader and persisted
  // the byte-exact original. A normal install must now restore that original loader, retain only
  // the Wails shared block, and remove the obsolete managed state without disabling the feature.
  const legacyManagedCore = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '1'",
    "shared_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "-- Wails auto clientloader (managed)",
    "wails_auto_clientloader '1'",
    "shared_script '@Wails/stuff/clientloader/clientloader.lua'",
    "clientloader {",
    "    'scripts/client/main.lua',",
    "    'frontend/index.html',",
    "    'frontend/ui.js',",
    "}",
    "-- /Wails auto clientloader",
    "fx_version 'cerulean'",
    "ui_page 'frontend/index.html'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(corePath, "fxmanifest.lua"), legacyManagedCore);
  fs.writeFileSync(path.join(corePath, ".wails-clientloader-state.json"), JSON.stringify({
    version: 1,
    manifest: "fxmanifest.lua",
    originalBase64: Buffer.from(coreOriginal, "utf8").toString("base64"),
    originalSha256: sha256(coreOriginal),
    installedSha256: sha256(legacyManagedCore),
    previousSha256: sha256(coreOriginal),
  }));
  const coreUpgrade = runInstaller([coreResource], [], "install", true);
  assert.deepEqual(coreUpgrade.errors, []);
  assert.equal(coreUpgrade.clientLoader.restored, 1);
  assert.equal(coreUpgrade.clientLoader.skipped, 1);
  assert.deepEqual(coreUpgrade.clientLoader.warnings, [{
    resource: "core", reason: "existing_clientloader_detected",
  }]);
  assert.equal(fs.readFileSync(path.join(corePath, "fxmanifest.lua"), "utf8"), coreManifest,
    "an earlier Wails Core migration must restore the resource-owned loader and keep shared integration");
  assert.ok(!fs.existsSync(path.join(corePath, ".wails-clientloader-state.json")),
    "the obsolete Wails loader state must be removed after restoring the Core loader");

  const foreignInstall = runInstaller([foreignResource], [], "install", true);
  assert.deepEqual(foreignInstall.errors, []);
  assert.deepEqual(foreignInstall.clientLoader.warnings, [{
    resource: "foreign", reason: "existing_clientloader_detected",
  }]);
  const foreignManifest = fs.readFileSync(path.join(foreignPath, "fxmanifest.lua"), "utf8");
  assert.match(foreignManifest, /shared_script 'foreign_loader\.lua'/);
  assert.match(foreignManifest, /clientloader 'client\.lua'/);
  assert.doesNotMatch(foreignManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/);
  assert.match(foreignManifest, /@Wails\/stuff\/shared\/shared\.lua/);

  const driftInstall = runInstaller([driftResource], [], "install", true);
  assert.deepEqual(driftInstall.errors, []);
  const driftManifestPath = path.join(driftPath, "fxmanifest.lua");
  fs.appendFileSync(driftManifestPath, "-- customer edit\n");
  const drifted = fs.readFileSync(driftManifestPath, "utf8");
  const driftResult = runInstaller([driftResource], [], "install", true);
  assert.deepEqual(driftResult.errors, [{ resource: "drift", error: "auto_clientloader_manifest_changed" }]);
  assert.equal(fs.readFileSync(driftManifestPath, "utf8"), drifted,
    "manifest drift must never be overwritten automatically");
} finally {
  fs.rmSync(autoLoaderFixtureRoot, { recursive: true, force: true });
}

console.log("shared integration/child installer tests: PASS");
