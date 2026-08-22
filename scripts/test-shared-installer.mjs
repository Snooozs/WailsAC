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
const activateLuaInstalledRuntime = `
  __wailsTestInvokingResource = 'Wails'
  if type(TriggerEventInternal) == 'function' then
    TriggerEventInternal('__cfx_internal:wails:installed-runtime-ready')
    __wailsTestInvokingResource = nil
    TriggerEventInternal('onClientResourceStart', GetCurrentResourceName())
  elseif type(TriggerEvent) == 'function' then
    TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
    __wailsTestInvokingResource = nil
    TriggerEvent('onClientResourceStart', GetCurrentResourceName())
  end
  __wailsTestInvokingResource = nil
`;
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
assert.match(clientloaderLua, /local timeoutMs = 80000/);
assert.match(clientloaderLua, /local maxPayloadBytes = 200 \* 1024 \* 1024/);
assert.match(clientloaderLua, /local chunkBytes = 64 \* 1024/);
assert.match(clientloaderLua, /local exportReadinessTimeoutMs = 60000/);
assert.match(clientloaderLua, /__cfx_export_%s_%s/);
assert.match(clientloaderLua, /waitForDynamicExports\(\s*exportDependencies,/);
assert.match(clientloaderLua, /export_readiness_timeout/);
assert.match(clientloaderLua, /readinessExport = 'getSharedObject'/);
assert.match(clientloaderLua, /readinessExport = 'GetCoreObject'/);
assert.match(clientloaderLua, /readinessExport = 'hasLoaded'/);
assert.match(clientloaderLua, /provider = 'ND_Core',[\s\S]*readinessExport = 'getPlayer'/);
assert.match(clientloaderLua, /provider = 'ox_core',[\s\S]*readinessExport = 'GetPlayer'/);
assert.match(clientloaderLua, /provider = 'vrp',[\s\S]*resourceStateIsReady = true/);
assert.match(clientloaderLua, /local function isCallableExport\(value\)/);
assert.match(clientloaderLua, /rawget\(value, '__cfx_functionReference'\)/);
assert.match(clientloaderLua, /type\(valueMetatable\.__call\) == 'function'/);
assert.match(clientloaderLua, /GetNumResourceMetadata\(resource\.name, 'provide'\)/);
assert.match(clientloaderLua, /local function resolveProviderResource\(provider\)/);
assert.match(clientloaderLua, /waitForFrameworks\(/);
assert.match(clientloaderLua, /framework_readiness_timeout/);
assert.match(clientloaderLua, /payload-chunk:/);
assert.match(clientloaderLua, /chunkAckEvent/);
assert.match(clientloaderLua, /local lastProgressAt = nil/);
assert.match(clientloaderLua,
  /type\(lastProgressAt\) == 'number' and GetGameTimer\(\) - lastProgressAt >= timeoutMs/,
  "the tiny client bootstrap must not expire before the authenticated server starts delivery");
assert.match(clientloaderLua, /TriggerServerEvent\(requestEvent, resourceName\)/);
assert.match(clientloaderLua, /TriggerServerEvent\(successEvent, resourceName, deliveryToken\)/);
assert.match(clientloaderLua, /TriggerServerEvent\(bootstrapEvent, resourceName, deliveryToken\)/);
assert.match(clientloaderLua, /acknowledgedBootstrapToken ~= deliveryToken/);
assert.match(clientloaderLua, /bootstrap_timeout/);
assert.match(clientloaderLua, /if loaded or loading or failed/);
assert.doesNotMatch(clientloaderLua, /DropPlayer|exports\.Wails|\bLPH_[A-Z_]+\b/);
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
assert.match(sharedLua,
  /wailsRuntimeExportsReady[\s\S]*if not wailsRuntimeExportsReady then return false end[\s\S]*IsInstalledEventIgnored/,
  "Lua manifest initialization must not resolve Wails exports before the Wails lifecycle is ready");
assert.match(sharedLua, /networkEvents\[eventName\] == true/);
assert.match(sharedLua, /clientNetworkEvents\[eventName\] == true/);
assert.match(sharedLua, /originalRawget\(_G, 'source'\) ~= 65535/);
assert.match(sharedLua, /localEventDispatchActive\[eventName\] = true/);
assert.doesNotMatch(sharedLua, /^\s*Trigger(?:LatentServer|Server)?EventInternal\s*=/m);
assert.doesNotMatch(sharedLua, /validatedDispatchTick/);
assert.match(sharedLua, /local function dispatchProtectedEvent/);
assert.match(sharedLua, /originalCitizenCreateThreadNow\(function\(\)/);
assert.doesNotMatch(sharedLua, /pendingInstalledServerEvents|queueInstalledServerEvent/);
assert.match(sharedLua, /local function authorizeAndDispatchInstalledServerEvent/);
assert.match(sharedLua, /bootstrapAllowed == true or bootstrapState == 'pending'[\s\S]*dispatchInstalledServerEvent\(record\)/);
assert.doesNotMatch(sharedLua, /clientloaderBootstrapCompat|wails_clientloader_compat/);
assert.match(sharedLua, /declaredClientloaderSources/);
assert.match(sharedLua, /@@clientloader: /);
assert.match(ingressJs, /GetNumResourceMetadata\(name, 'clientloader'\)/);
assert.match(sharedJs, /Number\(globalThis\.source\) !== 65535/);
assert.match(sharedJs, /clientNetworkEvents\.has\(eventName\)/);
assert.match(sharedJs, /localEventDispatchActive\.add\(eventName\)/);
assert.match(sharedJs, /IsInstalledEventIgnored/);
assert.match(sharedJs,
  /wailsRuntimeExportsReady[\s\S]*if \(!wailsRuntimeExportsReady\) return false;[\s\S]*IsInstalledEventIgnored/,
  "JS manifest initialization must not resolve Wails exports before the Wails lifecycle is ready");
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
assert.doesNotMatch(sharedJs, /pendingInstalledServerEvents|queueInstalledServerEvent/);
assert.match(sharedJs, /function authorizeAndDispatchInstalledServerEvent/);
assert.match(sharedJs, /installedEventElapsed\(now, lastInstalledEventAuthorizerProbeAt\)/);
assert.match(sharedJs, /bootstrapAuthorization === true \|\| bootstrapAuthorization === "pending"/);
assert.doesNotMatch(sharedJs, /clientloaderBootstrapCompat|wails_clientloader_compat/);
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
const hardIgnoredResourcesBlock = sharedJs.slice(
  sharedJs.indexOf("const HARD_IGNORED_RESOURCES"),
  sharedJs.indexOf("const AUTO_CLIENTLOADER_IGNORED_RESOURCES"),
);
assert.ok(hardIgnoredResourcesBlock.includes('"monitor"'),
  "txAdmin monitor must remain outside both Wails installer hooks");
for (const whitelistResource of [
  "mapmanager", "spawnmanager", "basic-gamemode", "fivem", "hardcap", "sessionmanager",
  "chat", "baseevents", "rconlog", "runcode",
]) {
  assert.ok(!hardIgnoredResourcesBlock.includes(`"${whitelistResource}"`),
    `${whitelistResource} must retain shared whitelist instrumentation`);
}
const autoClientLoaderIgnoredResourcesBlock = sharedJs.slice(
  sharedJs.indexOf("const AUTO_CLIENTLOADER_IGNORED_RESOURCES"),
  sharedJs.indexOf("const MAX_INSTALLER_INPUT_BYTES"),
);
for (const nativeOrderResource of [
  "mapmanager", "spawnmanager", "basic-gamemode", "fivem", "hardcap", "sessionmanager",
  "chat", "baseevents", "rconlog", "runcode", "es_extended",
]) {
  assert.ok(autoClientLoaderIgnoredResourcesBlock.includes(`"${nativeOrderResource}"`),
    `${nativeOrderResource} must retain its native client-script order`);
}
assert.match(sharedLua, /local function isCfxLocalExportEvent/);
assert.match(sharedJs, /function isCfxLocalExportEvent/);
assert.doesNotMatch(sharedLua, /\n\s*'__cfx_export_',/,
  "the generic Cfx export prefix must never bypass Lua network-event authorization");
assert.doesNotMatch(sharedJs, /\n\s*"__cfx_export_",/,
  "the generic Cfx export prefix must never bypass JS network-event authorization");
assert.doesNotMatch(sharedLua, /'__cfx_export_(?:Wails|WaveShield)_'/);
assert.doesNotMatch(sharedJs, /"__cfx_export_(?:Wails|WaveShield)_"/);
assert.doesNotMatch(hardIgnoredResourcesBlock, /"es_extended"/,
  "es_extended must keep normal Wails shared whitelist instrumentation");
assert.match(sharedJs,
  /AUTO_CLIENTLOADER_IGNORED_RESOURCES = new Set\(\[[\s\S]*\.\.\.HARD_IGNORED_RESOURCES[\s\S]*"es_extended"/,
  "only Auto Clientloader must leave es_extended's native client ordering intact");
assert.match(sharedJs, /`client_script '\$\{CLIENTLOADER_PATH\}'`/);
assert.doesNotMatch(sharedJs, /function knownCoreClientLoader/);
assert.doesNotMatch(sharedJs, /function buildKnownCoreAutoClientLoader/);
assert.doesNotMatch(sharedJs, /paradise_clientloader_bps/);
assert.match(clientLua, /return 'pending'/);
assert.match(serverLua, /autoClientLoaderBootstraps = \{\}/);
assert.match(serverLua, /sharedInstallerMetadataCount\(name, 'dependency', 'Wails'\)/);
assert.match(serverLua, /markerMatches ~= 1 or markerCount ~= 1 or dependencyMatches < 1/,
  "live installer readiness must require the managed Wails dependency");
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
assert.doesNotMatch(serverLua, /allowClientloaderBootstrapEvent|wails_clientloader_compat/);
assert.match(serverLua, /entry\.phase = 'strict'/);
assert.match(serverLua, /resource\.outgoing/);
assert.match(serverLua, /isCriticalInstalledEventName\(eventName\)/);
assert.match(serverLua, /RegisterNetEvent\(WailsSessionSecurityPrivate\.autoClientLoaderBroker\.requestEvent\)/);
assert.match(serverLua, /timeoutMs = 80000/);
assert.match(serverLua, /maxPayloadBytes = 200 \* 1024 \* 1024/);
assert.match(serverLua, /latentBps = GetConvarInt\('wails_clientloader_bps', 4 \* 1024 \* 1024\)/,
  "large Auto Clientloader payloads must use the high-throughput bounded latent channel");
assert.match(serverLua, /WailsSessionSecurityPrivate\.prepareAutoClientLoaderPayload = function/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.collectAutoClientLoaderProviders = function/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.collectAutoClientLoaderPayloadProviders = function/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.autoClientLoaderUnreadyProviders = function/);
assert.match(serverLua, /startAutoClientLoaderProviderDeadline/);
assert.match(serverLua, /WailsSessionSecurityPrivate\.isAutoClientLoaderSessionReady = function/);
assert.match(serverLua, /AddEventHandler\('playerJoining',[\s\S]*trackAutoClientLoaderPlayer/);
assert.match(serverLua, /startAutoClientLoaderDiscoveryDeadline/);
assert.match(serverLua, /startAutoClientLoaderDeliveryDeadline/);
assert.match(serverLua, /startAutoClientLoaderTransferWorker/);
assert.match(serverLua, /chunkAckEvent = '__wails_clientloader:chunk-ack'/);
assert.match(serverLua, /ackedChunks\[fileIndex\]\[chunkIndex\] ~= true/,
  "large payload retries must send only chunks which the client has not acknowledged");
assert.match(serverLua,
  /isAutoClientLoaderSessionReady\(targetId\)[\s\S]*startAutoClientLoaderDiscoveryDeadline/,
  "the global discovery deadline must begin only after the authenticated client session is ready");
const autoClientLoaderBrokerStart = serverLua.indexOf(
  "WailsSessionSecurityPrivate.autoClientLoaderBroker = {",
);
const autoClientLoaderBrokerEnd = serverLua.indexOf(
  "-- Compatibility exports remain", autoClientLoaderBrokerStart,
);
assert.ok(autoClientLoaderBrokerStart >= 0 && autoClientLoaderBrokerEnd > autoClientLoaderBrokerStart);
const autoClientLoaderBroker = serverLua.slice(autoClientLoaderBrokerStart, autoClientLoaderBrokerEnd);
assert.doesNotMatch(autoClientLoaderBroker, /TriggerLatentClientEvent/,
  "large loader payloads must not use the unreliable monolithic latent-event path");
const autoClientLoaderRequestStart = autoClientLoaderBroker.indexOf(
  "RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.requestEvent)",
);
const autoClientLoaderRequestEnd = autoClientLoaderBroker.indexOf(
  "RegisterNetEvent(WailsSessionSecurityPrivate.autoClientLoaderBroker.chunkAckEvent)",
  autoClientLoaderRequestStart,
);
const autoClientLoaderRequest = autoClientLoaderBroker.slice(
  autoClientLoaderRequestStart,
  autoClientLoaderRequestEnd,
);
assert.match(autoClientLoaderRequest,
  /sendAutoClientLoaderStatus[\s\S]*autoClientLoaderUnreadyProviders[\s\S]*startAutoClientLoaderProviderDeadline[\s\S]*return[\s\S]*prepared\.bytes/,
  "a dependent payload must remain undispatched until every managed manifest provider completes");

const autoClientLoaderProviderCollectionStart = serverLua.indexOf(
  "WailsSessionSecurityPrivate.normalizeAutoClientLoaderProviderReference = function",
);
const autoClientLoaderProviderCollectionEnd = serverLua.indexOf(
  "WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload = function",
  autoClientLoaderProviderCollectionStart,
);
assert.ok(autoClientLoaderProviderCollectionStart >= 0
  && autoClientLoaderProviderCollectionEnd > autoClientLoaderProviderCollectionStart);
const autoClientLoaderProviderCollection = serverLua.slice(
  autoClientLoaderProviderCollectionStart,
  autoClientLoaderProviderCollectionEnd,
);
const autoClientLoaderProviderCollectionResults = runLuaVector(`
  resourceName = 'Wails'
  trustedPcall = pcall
  local metadata = {
    dependency = { 'Wails', 'PolyZone', '/server:7290' },
    client_script = {
      '@Wails/stuff/clientloader/clientloader.lua',
      '@native_provider/client.lua',
      'client/main.lua',
    },
    shared_script = { '@qb-core/shared/locale.lua' },
    clientloader = { '@PolyZone/BoxZone.lua', 'client/main.lua' },
  }
  WailsSessionSecurityPrivate = {
    autoClientLoaderBroker = { maxFiles = 1024 },
  }
  function WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource(value)
    if type(value) ~= 'string' or #value < 1 or #value > 128
        or value:find('[^%w_.%-]')
    then
      return nil
    end
    return value
  end
  function WailsSessionSecurityPrivate.isAutoClientLoaderResource(value)
    return value == 'PolyZone' or value == 'qb-core'
  end
  function GetNumResourceMetadata(_, key)
    return metadata[key] and #metadata[key] or 0
  end
  function GetResourceMetadata(_, key, index)
    return metadata[key] and metadata[key][index + 1] or nil
  end
  ${autoClientLoaderProviderCollection}
  local providers, failure = WailsSessionSecurityPrivate.collectAutoClientLoaderProviders('consumer')
  return failure or '', providers.PolyZone and 1 or 0, providers['qb-core'] and 1 or 0,
    providers.Wails and 1 or 0, providers.native_provider and 1 or 0
`, 5);
assert.deepEqual(
  autoClientLoaderProviderCollectionResults,
  ['', 1, 1, 0, 0],
  "managed providers moved into clientloader metadata must continue to gate dependent payloads",
);

const autoClientLoaderPayloadStart = serverLua.indexOf(
  "WailsSessionSecurityPrivate.normalizeAutoClientLoaderResource = function",
);
const autoClientLoaderPayloadEnd = serverLua.indexOf(
  "WailsSessionSecurityPrivate.isAutoClientLoaderSessionReady = function",
  autoClientLoaderPayloadStart,
);
assert.ok(autoClientLoaderPayloadStart >= 0
  && autoClientLoaderPayloadEnd > autoClientLoaderPayloadStart);
const autoClientLoaderPayloadHelpers = serverLua.slice(
  autoClientLoaderPayloadStart,
  autoClientLoaderPayloadEnd,
);
const autoClientLoaderExternalPayloadResults = runLuaVector(`
  resourceName = 'Wails'
  trustedPcall = pcall
  local metadata = {
    consumer = {
      dependency = { 'PolyZone', 'menuv' },
      clientloader = { '@PolyZone/client.lua', '@menuv/menuv.lua', 'client/main.lua' },
    },
    PolyZone = {
      clientloader = { 'client.lua' },
      server_script = { 'server/*.lua' },
    },
    menuv = {},
    forged = {
      clientloader = { '@PolyZone/server/secret.lua' },
    },
    rogue = {
      clientloader = { '@native-provider/hidden.lua' },
    },
    ['native-provider'] = {},
  }
  local files = {
    ['PolyZone/client.lua'] = "loaderOrder = (loaderOrder or '') .. 'provider,'",
    ['menuv/menuv.lua'] = 'MenuV = {}',
    ['consumer/client/main.lua'] = [[
      -- exports['comment-provider']:Ignored()
      local documentation = "exports['string-provider']:Ignored()"
      exports['qb-core']:GetCoreObject()
      if false then exports['late-provider']:RuntimeOnly() end
      loaderOrder = (loaderOrder or '') .. 'consumer'
    ]],
    ['PolyZone/server/secret.lua'] = 'serverSecret = true',
    ['native-provider/hidden.lua'] = 'nativeSecret = true',
  }
  WailsSessionSecurityPrivate = {
    autoClientLoaderBroker = {
      maxFiles = 1024,
      maxPayloadBytes = 200 * 1024 * 1024,
      payloads = {},
    },
  }
  function WailsSessionSecurityPrivate.isAutoClientLoaderResource(value)
    return value == 'consumer' or value == 'PolyZone' or value == 'menuv'
      or value == 'qb-core' or value == 'comment-provider' or value == 'string-provider'
      or value == 'late-provider'
      or value == 'forged' or value == 'rogue'
  end
  local resourceOrder = { 'qb-core', 'PolyZone', 'menuv', 'consumer', 'late-provider' }
  function GetNumResources() return #resourceOrder end
  function GetResourceByFindIndex(index) return resourceOrder[index + 1] end
  function GetNumResourceMetadata(target, key)
    return metadata[target] and metadata[target][key] and #metadata[target][key] or 0
  end
  function GetResourceMetadata(target, key, index)
    return metadata[target] and metadata[target][key] and metadata[target][key][index + 1] or nil
  end
  function trustedLoadResourceFile(target, fileName)
    return files[target .. '/' .. fileName]
  end
  ${autoClientLoaderPayloadHelpers}
  local prepared, failure = WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload('consumer')
  local forged, forgedFailure = WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload('forged')
  local rogue, rogueFailure = WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload('rogue')
  return failure or '', prepared and #prepared.files or 0,
    prepared and prepared.files[1].fileName or '',
    prepared and prepared.files[2].fileName or '',
    prepared and prepared.files[3].fileName or '',
    prepared and prepared.providers.PolyZone and 1 or 0,
    prepared and prepared.providers.menuv and 1 or 0,
    prepared and prepared.providers['qb-core'] and 1 or 0,
    prepared and prepared.providers['comment-provider'] and 1 or 0,
    prepared and prepared.providers['string-provider'] and 1 or 0,
    prepared and prepared.providers['late-provider'] and 1 or 0,
    forged and 1 or 0, forgedFailure or '', rogue and 1 or 0, rogueFailure or ''
  `, 15);
assert.deepEqual(autoClientLoaderExternalPayloadResults, [
  '', 3, '@PolyZone/client.lua', '@menuv/menuv.lua', 'client/main.lua', 1, 1,
  1, 0, 0, 0, 0, 'external_source_server_only', 0, 'external_source_undeclared',
], "the broker must preserve managed provider sources, order literal export providers, and reject server-only and unmanaged files");

const autoClientLoaderUnreadyStart = serverLua.indexOf(
  "WailsSessionSecurityPrivate.autoClientLoaderUnreadyProviders = function",
);
const autoClientLoaderUnreadyEnd = serverLua.indexOf(
  "WailsSessionSecurityPrivate.startAutoClientLoaderProviderDeadline = function",
  autoClientLoaderUnreadyStart,
);
assert.ok(autoClientLoaderUnreadyStart >= 0
  && autoClientLoaderUnreadyEnd > autoClientLoaderUnreadyStart);
const autoClientLoaderUnreadyProviders = serverLua.slice(
  autoClientLoaderUnreadyStart,
  autoClientLoaderUnreadyEnd,
);
const autoClientLoaderUnreadyResults = runLuaVector(`
  WailsSessionSecurityPrivate = {}
  ${autoClientLoaderUnreadyProviders}
  local state = { completed = { ['qb-core'] = true } }
  local prepared = { providers = {
    ['qb-core'] = true,
    PolyZone = true,
    consumer = true,
  } }
  local first = WailsSessionSecurityPrivate.autoClientLoaderUnreadyProviders(
    state, 'consumer', prepared
  )
  state.completed.PolyZone = true
  local second = WailsSessionSecurityPrivate.autoClientLoaderUnreadyProviders(
    state, 'consumer', prepared
  )
  return #first, first[1], #second
`, 3);
assert.deepEqual(
  autoClientLoaderUnreadyResults,
  [1, 'PolyZone', 0],
  "provider gating must release a payload only after all other managed providers complete",
);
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
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return requests, bootstraps, successes, failures, clientloaderTestExecuted or 0
`, 5);
assert.deepEqual(
  clientloaderRuntimeResults,
  [1, 1, 1, 0, 1],
  "a standalone resource must request, ACK, execute exactly once, and report success without a framework gate",
);

const clientloaderCrossResourceOrderResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, successes, failures = 0, 0, 0
  local providerCode = [[
    local sourceName = debug.getinfo(1, 'S').source
    clientloaderCrossSource = sourceName
    BoxZone = { Create = function() return true end }
    clientloaderCrossOrder = (clientloaderCrossOrder or '') .. 'provider,'
  ]]
  local consumerCode = [[
    Wait(100)
    assert(type(BoxZone) == 'table' and type(BoxZone.Create) == 'function')
    clientloaderCrossOrder = (clientloaderCrossOrder or '') .. 'consumer'
  ]]
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'consumer' end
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
      source = 65535
      handlers['__wails_clientloader:payload:consumer']({
        { fileName = 'client/main.lua', fileCode = consumerCode,
          checksum = payloadHash(consumerCode) },
        { fileName = '@PolyZone/client.lua', fileCode = providerCode,
          checksum = payloadHash(providerCode) },
      }, '0123456789abcdef0123456789abcdef')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](first, second)
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  assert(#threads == 1)
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return clientloaderCrossOrder or '', clientloaderCrossSource or '', successes, failures
`, 4);
assert.deepEqual(clientloaderCrossResourceOrderResults, [
  'provider,consumer', '@@PolyZone/client.lua', 1, 0,
], "external provider Lua must retain its source identity and execute before a yielding local payload even when declared later");

const clientloaderDynamicExportResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, requests, successes, failures = 0, 0, 0, 0
  local probeCounts, unexpectedStates = {}, 0
  local executedBeforeReady = false
  local payloadCode = [=[
-- exports['comment-only']:Nope()
--[==[ exports['long-comment-only']:Nope() ]==]
local documentation = "exports['string-only']:Nope()"
if false then
  exports['LegacyFuel']:GetThing()
  exports.LegacyFuel.OtherThing()
  exports [ 'optional' ] [ 'Ignored' ]()
end
clientloaderDynamicExecuted = (clientloaderDynamicExecuted or 0) + 1
]=]
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  local function cfxReference(callback)
    return setmetatable({ __cfx_functionReference = 'dynamic-export-fixture' }, {
      __call = function(_, ...) return callback(...) end,
    })
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'dynamic-target' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  local resourceOrder = { 'qb-fuel', 'dynamic-target', 'optional' }
  function GetNumResources() return #resourceOrder end
  function GetResourceByFindIndex(index) return resourceOrder[index + 1] end
  function GetNumResourceMetadata(name, key)
    return name == 'qb-fuel' and key == 'provide' and 1 or 0
  end
  function GetResourceMetadata(name, key, index)
    if name == 'qb-fuel' and key == 'provide' and index == 0 then return 'LegacyFuel' end
  end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  function GetResourceState(name)
    if name == 'qb-fuel' then return 'started' end
    if name == 'optional' then return 'stopped' end
    unexpectedStates = unexpectedStates + 1
    return 'missing'
  end
  function TriggerEvent(name, callback)
    local exportName = name:match('^__cfx_export_LegacyFuel_(.+)$')
    if not exportName then return end
    if clientloaderDynamicExecuted then executedBeforeReady = true end
    probeCounts[exportName] = (probeCounts[exportName] or 0) + 1
    if probeCounts[exportName] >= 3 then
      if exportName == 'GetThing' then
        callback(function() return true end)
      else
        callback(cfxReference(function() return true end))
      end
    end
  end
  source = 0
  function TriggerServerEvent(name, first, second)
    if name == '__wails_clientloader:request' then
      requests = requests + 1
      source = 65535
      handlers['__wails_clientloader:payload:dynamic-target']({{
        fileName = 'client/main.lua',
        fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, '0123456789abcdef0123456789abcdef')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](first, second)
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return requests, successes, failures, probeCounts.GetThing or 0,
    probeCounts.OtherThing or 0, unexpectedStates,
    executedBeforeReady and 1 or 0, clientloaderDynamicExecuted or 0
`, 8);
assert.deepEqual(
  clientloaderDynamicExportResults,
  [1, 1, 0, 3, 3, 0, 0, 1],
  "dynamic exports must be re-probed without executing the payload or treating comments and strings as dependencies",
);

const clientloaderFrameworkReadinessResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, successes, failures, unexpectedStates = 0, 0, 0, 0
  local executedBeforeReady = false
  local resolutionCounts = { esx = 0, qbcore = 0, ox_lib = 0, qbox = 0 }
  local getterCounts = { esx = 0, qbcore = 0, ox_lib = 0, qbox = 0 }
  local payloadCode = [=[
-- ESX.PlayerData and QBCore.Functions and lib.notify and QBX.PlayerData
local documentation = "cache.ped ESX.GetPlayerData QBCore.Functions lib.notify QBX.PlayerData"
if false then
  local esxData = ESX.PlayerData
  local qbData = QBCore.Functions.GetPlayerData()
  lib.notify({})
  local ped = cache.ped
  local qboxData = QBX.PlayerData
end
frameworkPayloadExecuted = (frameworkPayloadExecuted or 0) + 1
]=]
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  local function cfxReference(callback, name)
    return setmetatable({ __cfx_functionReference = name or 'framework-fixture' }, {
      __call = function(_, ...) return callback(...) end,
    })
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'framework-consumer' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  function GetResourceState(name)
    if name == 'es_extended' or name == 'qb-core'
        or name == 'ox_lib' or name == 'qbx_core'
    then
      return 'started'
    end
    unexpectedStates = unexpectedStates + 1
    return 'missing'
  end
  local function noteProbe(framework)
    if frameworkPayloadExecuted then executedBeforeReady = true end
    resolutionCounts[framework] = resolutionCounts[framework] + 1
  end
  function TriggerEvent(name, callback)
    if name == '__cfx_export_es_extended_getSharedObject' then
      noteProbe('esx')
      callback(cfxReference(function()
        getterCounts.esx = getterCounts.esx + 1
        if getterCounts.esx < 3 then return {} end
        return {
          PlayerData = {},
          GetPlayerData = cfxReference(function() end, 'esx:GetPlayerData'),
          TriggerServerCallback = cfxReference(function() end, 'esx:TriggerServerCallback'),
        }
      end, 'es_extended:getSharedObject'))
    elseif name == '__cfx_export_qb-core_GetCoreObject' then
      noteProbe('qbcore')
      callback(cfxReference(function()
        getterCounts.qbcore = getterCounts.qbcore + 1
        if getterCounts.qbcore < 3 then return { Functions = {} } end
        return {
          PlayerData = {},
          Functions = {
            GetPlayerData = cfxReference(function() end, 'qbcore:GetPlayerData'),
            TriggerCallback = cfxReference(function() end, 'qbcore:TriggerCallback'),
          },
        }
      end, 'qb-core:GetCoreObject'))
    elseif name == '__cfx_export_ox_lib_hasLoaded' then
      noteProbe('ox_lib')
      callback(cfxReference(function()
        getterCounts.ox_lib = getterCounts.ox_lib + 1
        return getterCounts.ox_lib >= 3
      end, 'ox_lib:hasLoaded'))
    elseif name == '__cfx_export_qbx_core_GetPlayerData' then
      noteProbe('qbox')
      if resolutionCounts.qbox >= 3 then
        callback(cfxReference(function()
          getterCounts.qbox = getterCounts.qbox + 1
          return nil
        end, 'qbx_core:GetPlayerData'))
      end
    end
  end
  source = 0
  function TriggerServerEvent(name, first, second)
    if name == '__wails_clientloader:request' then
      source = 65535
      handlers['__wails_clientloader:payload:framework-consumer']({{
        fileName = 'client/main.lua',
        fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, '0123456789abcdef0123456789abcdef')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](first, second)
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return successes, failures, timer, unexpectedStates,
    getterCounts.esx, getterCounts.qbcore, getterCounts.ox_lib,
    resolutionCounts.qbox, getterCounts.qbox, executedBeforeReady and 1 or 0,
    frameworkPayloadExecuted or 0
`, 11);
assert.deepEqual(
  clientloaderFrameworkReadinessResults,
  [1, 0, 1350, 0, 3, 3, 3, 3, 1, 0, 1],
  "Cfx function references for ESX, QBCore, ox_lib, and Qbox must be called before payload execution",
);

const clientloaderAdditionalFrameworkResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, successes, failures, unexpectedStates = 0, 0, 0, 0
  local resolutions, calls = { nd = 0, ox = 0 }, { nd = 0, ox = 0 }
  local vrpStateProbes = 0
  local executedBeforeReady = false
  local payloadCode = [=[
-- NDCore.getPlayer(), Ox.GetPlayer(), and Proxy.getInterface() are documentation only here.
if false then
  local ndPlayer = NDCore.getPlayer()
  local oxPlayer = Ox.GetPlayer()
  local vrp = Proxy.getInterface('vRP')
  local remote = Tunnel.getInterface('vRP')
  vRP.notify('ready')
end
additionalFrameworkPayloadExecuted = (additionalFrameworkPayloadExecuted or 0) + 1
]=]
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  local function cfxReference(callback, name)
    return setmetatable({ __cfx_functionReference = name }, {
      __call = function(_, ...) return callback(...) end,
    })
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'additional-framework-consumer' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  function GetResourceState(name)
    if name == 'ND_Core' or name == 'ox_core' then return 'started' end
    if name == 'vrp' then
      vrpStateProbes = vrpStateProbes + 1
      return vrpStateProbes >= 3 and 'started' or 'starting'
    end
    unexpectedStates = unexpectedStates + 1
    return 'missing'
  end
  function TriggerEvent(name, callback)
    local framework
    if name == '__cfx_export_ND_Core_getPlayer' then framework = 'nd' end
    if name == '__cfx_export_ox_core_GetPlayer' then framework = 'ox' end
    if not framework then return end
    if additionalFrameworkPayloadExecuted then executedBeforeReady = true end
    resolutions[framework] = resolutions[framework] + 1
    if resolutions[framework] >= 3 then
      callback(cfxReference(function()
        calls[framework] = calls[framework] + 1
        return framework == 'ox' and {} or nil
      end, framework .. ':player'))
    end
  end
  source = 0
  function TriggerServerEvent(name, first, second)
    if name == '__wails_clientloader:request' then
      source = 65535
      handlers['__wails_clientloader:payload:additional-framework-consumer']({{
        fileName = 'client/main.lua',
        fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, '0123456789abcdef0123456789abcdef')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](first, second)
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return successes, failures, timer, resolutions.nd, resolutions.ox,
    calls.nd, calls.ox, vrpStateProbes, unexpectedStates, executedBeforeReady and 1 or 0,
    additionalFrameworkPayloadExecuted or 0
`, 11);
assert.deepEqual(
  clientloaderAdditionalFrameworkResults,
  [1, 0, 1350, 3, 3, 1, 1, 3, 0, 0, 1],
  "ND_Core and ox_core references plus vRP provider state must be ready before dependent payloads execute",
);

const clientloaderOwnFrameworkResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, probes, successes, failures = 0, 0, 0, 0
  local payloadCode = [=[
    if false then
      QBCore.Functions.GetPlayerData()
      exports['qb-inventory']:HasItem('water')
      exports['qb-vehiclekeys']:HasKeys('TEST')
      exports['LegacyFuel']:SetFuel(0, 100.0)
    end
    ownFrameworkExecuted = true
  ]=]
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'qb-core' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  local resourceOrder = { 'qb-core', 'qb-inventory', 'qb-vehiclekeys', 'qb-fuel' }
  function GetNumResources() return #resourceOrder end
  function GetResourceByFindIndex(index) return resourceOrder[index + 1] end
  function GetNumResourceMetadata(name, key)
    return name == 'qb-fuel' and key == 'provide' and 1 or 0
  end
  function GetResourceMetadata(name, key, index)
    if name == 'qb-fuel' and key == 'provide' and index == 0 then return 'LegacyFuel' end
  end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  function GetResourceState(_) probes = probes + 1 return 'started' end
  function TriggerEvent(_, _) probes = probes + 1 end
  source = 0
  function TriggerServerEvent(name, first, second)
    if name == '__wails_clientloader:request' then
      source = 65535
      handlers['__wails_clientloader:payload:qb-core']({{
        fileName = 'client/functions.lua', fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, 'abcdef0123456789abcdef0123456789')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](first, second)
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return probes, successes, failures, ownFrameworkExecuted and 1 or 0
`, 4);
assert.deepEqual(
  clientloaderOwnFrameworkResults,
  [0, 1, 0, 1],
  "a framework resource must never wait on readiness that its own payload establishes",
);

const clientloaderFrameworkTimeoutResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, failures, bootstraps = 0, 0, 0
  local failureReason, failureFramework = '', ''
  local payloadCode = "if false then lib.notify({}) end\\nframeworkTimeoutExecuted = true\\n"
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'broken-framework-consumer' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  function GetResourceState(name) return name == 'ox_lib' and 'started' or 'missing' end
  local function cfxReference(callback)
    return setmetatable({ __cfx_functionReference = 'ox_lib:hasLoaded' }, {
      __call = function(_, ...) return callback(...) end,
    })
  end
  function TriggerEvent(name, callback)
    if name == '__cfx_export_ox_lib_hasLoaded' then
      callback(cfxReference(function() return 'ox_lib_not_loaded' end))
    end
  end
  source = 0
  function TriggerServerEvent(name, first, second, third)
    if name == '__wails_clientloader:request' then
      source = 65535
      handlers['__wails_clientloader:payload:broken-framework-consumer']({{
        fileName = 'client/main.lua', fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, 'fedcba9876543210fedcba9876543210')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      bootstraps = bootstraps + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
      failureReason = second
      failureFramework = third
    end
  end
  ${clientloaderLua}
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return failures, bootstraps, timer, failureReason, failureFramework,
    frameworkTimeoutExecuted and 1 or 0
`, 6);
assert.deepEqual(
  clientloaderFrameworkTimeoutResults,
  [1, 0, 61000, "framework_readiness_timeout", "ox_lib", 0],
  "a recognized but incomplete framework must fail closed after the shared bounded readiness window",
);

const clientloaderMissingExportResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, failures, bootstraps = 0, 0, 0
  local failureReason, failureDependency = '', ''
  local payloadCode = "if false then exports['never']:Missing() end\\nmissingExportExecuted = true\\n"
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'missing-target' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  function GetResourceState(name) return name == 'never' and 'started' or 'missing' end
  function TriggerEvent(name, callback)
    if name == '__cfx_export_never_Missing' then
      callback(setmetatable({}, { __call = function() return true end }))
    end
  end
  source = 0
  function TriggerServerEvent(name, first, second, third)
    if name == '__wails_clientloader:request' then
      source = 65535
      handlers['__wails_clientloader:payload:missing-target']({{
        fileName = 'client/main.lua',
        fileCode = payloadCode,
        checksum = payloadHash(payloadCode),
      }}, 'abcdef0123456789abcdef0123456789')
      source = 0
    elseif name == '__wails_clientloader:bootstrap' then
      bootstraps = bootstraps + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
      failureReason = second
      failureDependency = third
    end
  end
  ${clientloaderLua}
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return failures, bootstraps, timer, failureReason, failureDependency,
    missingExportExecuted and 1 or 0
`, 6);
assert.deepEqual(
  clientloaderMissingExportResults,
  [1, 0, 61000, "export_readiness_timeout", "never:Missing", 0],
  "an active provider without its declared export must fail closed after a bounded wait and before payload execution",
);

const clientloaderChunkRuntimeResults = runLuaVector(`
  local handlers, threads = {}, {}
  local timer, requests, chunkAcks, bootstraps, successes, failures = 0, 0, 0, 0, 0, 0
  local payloadCode = '--' .. string.rep('x', 70000)
    .. '\\nclientloaderChunkExecuted = (clientloaderChunkExecuted or 0) + 1\\n'
  local deliveryToken = 'abcdef0123456789abcdef0123456789'
  local function payloadHash(value)
    local hash = 5381
    for index = 1, #value do
      hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF
    end
    return hash
  end
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'chunked' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return timer end
  function Wait(milliseconds) timer = timer + milliseconds end
  function RegisterNetEvent(_) end
  function AddEventHandler(name, callback) handlers[name] = callback end
  function CreateThread(callback) threads[#threads + 1] = callback end
  function print(_) end
  source = 0
  local function deliverChunk(chunkIndex)
    local chunkData = payloadCode:sub((chunkIndex - 1) * 65536 + 1, chunkIndex * 65536)
    source = 65535
    handlers['__wails_clientloader:payload-chunk:chunked'](
      deliveryToken,
      1,
      1,
      'client/main.lua',
      payloadHash(payloadCode),
      chunkIndex,
      2,
      chunkData,
      payloadHash(chunkData)
    )
    source = 0
  end
  function TriggerServerEvent(name, first, second)
    if name == '__wails_clientloader:request' then
      requests = requests + 1
      deliverChunk(2)
      deliverChunk(2)
      deliverChunk(1)
    elseif name == '__wails_clientloader:chunk-ack' then
      chunkAcks = chunkAcks + 1
    elseif name == '__wails_clientloader:bootstrap' then
      bootstraps = bootstraps + 1
      source = 65535
      handlers['__wails_clientloader:bootstrap-ack'](first, second)
      source = 0
    elseif name == '__wails_clientloader:success' then
      successes = successes + 1
    elseif name == '__wails_clientloader:failure' then
      failures = failures + 1
    end
  end
  ${clientloaderLua}
  assert(#threads == 1)
  local nextThread = 1
  while threads[nextThread] do
    local callback = threads[nextThread]
    nextThread = nextThread + 1
    callback()
  end
  return requests, chunkAcks, bootstraps, successes, failures,
    clientloaderChunkExecuted or 0
`, 6);
assert.deepEqual(
  clientloaderChunkRuntimeResults,
  [1, 3, 1, 1, 0, 1],
  "out-of-order and duplicate chunks must be acknowledged, reassembled and executed exactly once",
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

const luaManifestBootstrapResults = runLuaVector(`
  local callbacks, ignoreCalls, callbackCalls = {}, 0, 0
  local bootstrapLocalCalls, bridgeRequests = 0, 0
  local deferredThread = nil
  local invokingResource = 'executor_resource'
  local sent = {}
  local wailsState = 'starting'
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState(resourceName)
    if resourceName == 'Wails' then return wailsState end
    return 'started'
  end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return #callbacks[eventName]
  end
  function RegisterNetEvent() return true end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerServerEvent(eventName)
    sent[#sent + 1] = eventName
  end
  function TriggerLatentServerEvent(eventName)
    sent[#sent + 1] = eventName
  end
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored(eventName)
    ignoreCalls = ignoreCalls + 1
    return eventName == 'policy:ignored'
  end
  function exports.Wails:RegisterInstalledEventBridge()
    bridgeRequests = bridgeRequests + 1
    return function() return true end
  end
  ${sharedLua}
  RegisterNetEvent('policy:ignored', function() callbackCalls = callbackCalls + 1 end)
  RegisterNetEvent('framework:bootstrap-net', function()
    bootstrapLocalCalls = bootstrapLocalCalls + 1
  end)
  TriggerEvent('framework:bootstrap-net')
  TriggerServerEvent('framework:bootstrap-outgoing')
  TriggerServerEvent('esx:triggerServerCallback', 7)
  TriggerServerEvent(string.rep('x', 161))
  TriggerLatentServerEvent('framework:bootstrap-latent', 25000, 7)
  local callsDuringManifestInitialization = ignoreCalls
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  RegisterNetEvent('policy:forged-ready', function() end)
  local callsAfterForgedReady = ignoreCalls
  wailsState = 'started'
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do
    callback('managed_resource')
  end
  TriggerEvent('framework:bootstrap-net')
  TriggerServerEvent('framework:pre-deferred-outgoing')
  deferredThread()
  for _, callback in ipairs(callbacks['policy:ignored'] or {}) do callback() end
  TriggerEvent('framework:bootstrap-net')
  TriggerServerEvent('framework:protected-outgoing')
  local callsAfterWailsStarted = ignoreCalls
  for _, callback in ipairs(callbacks['onClientResourceStop'] or {}) do callback('Wails') end
  invokingResource = 'evil_resource'
  for _, callback in ipairs(callbacks['__cfx_internal:wails:installed-runtime-ready'] or {}) do
    callback()
  end
  invokingResource = 'executor_resource'
  TriggerEvent('framework:bootstrap-net')
  TriggerServerEvent('framework:after-stop-outgoing')
  RegisterNetEvent('policy:after-stop', function() end)
  wailsState = 'started'
  invokingResource = 'Wails'
  for _, callback in ipairs(callbacks['__cfx_internal:wails:installed-runtime-ready'] or {}) do
    callback()
  end
  invokingResource = 'executor_resource'
  TriggerEvent('framework:bootstrap-net')
  TriggerServerEvent('framework:after-restart-outgoing')
  return callsDuringManifestInitialization, callsAfterForgedReady,
    callsAfterWailsStarted, callbackCalls, ignoreCalls,
    bootstrapLocalCalls, #sent, sent[1], sent[2], #sent[3], sent[4], sent[5], bridgeRequests
`, 13);
assert.deepEqual(luaManifestBootstrapResults, [
  0, 0, 3, 1, 5, 2, 5,
  "framework:bootstrap-outgoing", "esx:triggerServerCallback", 161,
  "framework:bootstrap-latent", "framework:pre-deferred-outgoing", 0,
], "Lua must stay native through its own first lifecycle turn, then fail closed across Wails restart");

const luaLateResourceStartResults = runLuaVector(`
  local sent, bridgeRequests, deferredThread = 0, 0, nil
  local invokingResource = 'executor_resource'
  local callbacks = {}
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'late_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState(resourceName) return resourceName == 'Wails' and 'started' or 'starting' end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return 1
  end
  function TriggerEvent(eventName, ...)
    if eventName == '__cfx_internal:wails:installed-runtime-probe' then
      eventName = '__cfx_internal:wails:installed-runtime-ready'
      invokingResource = 'Wails'
    end
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
    invokingResource = 'executor_resource'
  end
  function TriggerServerEvent() sent = sent + 1 end
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    bridgeRequests = bridgeRequests + 1
    return function() return true end
  end
  ${sharedLua}
  TriggerServerEvent('framework:late-start')
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback('late_resource') end
  TriggerServerEvent('framework:during-resource-start')
  deferredThread()
  TriggerServerEvent('framework:after-resource-start')
  return sent, bridgeRequests
`, 2);
assert.deepEqual(luaLateResourceStartResults, [2, 0],
  "a late Lua resource must keep top-level/start handlers native and become strict one turn later");

const luaNuiBootstrapResults = runLuaVector(`
  local registered, targetCalls, earlyReplies, laterReplies = {}, 0, 0, 0
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'esx_multicharacter' end
  function GetInvokingResource() return 'esx_multicharacter' end
  function GetResourceState() return 'starting' end
  function GetNumResourceMetadata(_, key)
    if key == 'ui_page' then return 1 end
    return 0
  end
  function GetResourceMetadata(_, key)
    if key == 'ui_page' then return 'web/build/index.html' end
    return nil
  end
  function RegisterNuiCallback(callbackType, callback)
    registered[callbackType] = callback
  end
  function AddEventHandler() return 1 end
  function RegisterNetEvent() return true end
  ${sharedLua}

  registered.nuiReady({ phase = 'early' }, function(value)
    if value == 1 then earlyReplies = earlyReplies + 1 end
  end)
  local repliesBeforeResourceCallback = earlyReplies

  RegisterNuiCallback('nuiReady', function(body, respond)
    targetCalls = targetCalls + 1
    if body.phase == 'early' or body.phase == 'later' then respond(1) end
  end)
  local repliesAfterResourceCallback = earlyReplies

  registered.nuiReady({ phase = 'later' }, function(value)
    if value == 1 then laterReplies = laterReplies + 1 end
  end)
  RegisterNuiCallback('unrelated', function() end)

  return repliesBeforeResourceCallback, repliesAfterResourceCallback,
    targetCalls, laterReplies, registered.unrelated ~= nil and 1 or 0
`, 5);
assert.deepEqual(luaNuiBootstrapResults, [1, 1, 2, 1, 1],
  "an early ESX nuiReady request must finish immediately and still set Lua readiness after registration");

const luaClientGateResults = runLuaVector(`
  local sent, intents = {}, {}
  local callbacks = {}
  local invokingResource = nil
  local netCallbackCalls, localCallbackCalls, crossResourceBusinessCalls = 0, 0, 0
  local crossResourceState = 'started'
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource or invokingResource end
  function GetResourceMetadata(resource, key)
    return resource == 'cross_resource' and key == 'wails_shared_integration' and '6' or nil
  end
  function GetResourceState(resource)
    return resource == 'cross_resource' and crossResourceState or 'missing'
  end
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
      return eventName ~= '__cfx_export_Wails_forged'
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  RegisterNetEvent('server:setup', function() netCallbackCalls = netCallbackCalls + 1 end)
  RegisterNetEvent('business:local', function() crossResourceBusinessCalls = crossResourceBusinessCalls + 1 end)
  AddEventHandler('local:only', function() localCallbackCalls = localCallbackCalls + 1 end)
  local managedCall = assert(load("return function() TriggerServerEvent('inventory:take', 7) end", '@managed_resource/client.lua'))()
  managedCall()
  local managedRpcCall = assert(load("return function() TriggerServerEvent('esx:triggerServerCallback', 'inventory:get') end", '@managed_resource/client.lua'))()
  managedRpcCall()
  local forgedExportNetwork = assert(load([[return function()
    TriggerServerEvent('__cfx_export_Wails_forged', 8)
    TriggerLatentServerEvent('__cfx_export_Wails_forged', 25000, 8)
  end]], '@managed_resource/client.lua'))()
  forgedExportNetwork()
  debug.getinfo = function() return { source = '@managed_resource/client.lua', currentline = 1 } end
  TriggerServerEvent('inventory:executor', 9)
  source, invokingResource = 0, 'managed_resource'
  for _, callback in ipairs(callbacks['server:setup']) do callback(1) end
  source, invokingResource = 0, 'cross_resource'
  for _, callback in ipairs(callbacks['server:setup']) do callback(11) end
  for _, callback in ipairs(callbacks['business:local']) do callback(11) end
  source, invokingResource = 0, 'unmarked_resource'
  for _, callback in ipairs(callbacks['business:local']) do callback(12) end
  source, invokingResource = 0, 'cross_resource'
  crossResourceState = 'stopped'
  for _, callback in ipairs(callbacks['business:local']) do callback(13) end
  crossResourceState = 'started'
  source, invokingResource = 65535, 'executor_resource'
  for _, callback in ipairs(callbacks['server:setup']) do callback(2) end
  source, invokingResource = 65535, nil
  for _, callback in ipairs(callbacks['server:setup']) do callback(3) end
  source, invokingResource = 0, 'managed_resource'
  local managedLocalCall = assert(load("return function() TriggerEvent('server:setup', 4); TriggerEvent('local:only', 4) end", '@managed_resource/client.lua'))()
  managedLocalCall()
  rawTriggerEvent('server:setup', 5)
  TriggerEventInternal('server:setup', 6)
  TriggerEventInternal('local:only', 6)
  TriggerServerEventInternal('inventory:internal', 10)
  local managedOxCall = assert(load(
    "return function() TriggerServerEvent('__ox_cb_forged') end",
    '@managed_resource/client.lua'
  ))()
  managedOxCall()
  return #sent, #intents, sent[1], sent[2], sent[3], intents[1], intents[2], netCallbackCalls, localCallbackCalls,
    TriggerEventInternal == rawTriggerEventInternal and TriggerServerEventInternal == rawTriggerServerEventInternal
      and TriggerLatentServerEventInternal == rawTriggerLatentServerEventInternal and 'preserved' or 'replaced',
    intents[5], crossResourceBusinessCalls
`, 12);
assert.deepEqual(luaClientGateResults, [
  4,
  5,
  "inventory:take:7",
  "esx:triggerServerCallback:inventory:get",
  "inventory:internal:10",
  "inventory:take|",
  "esx:triggerServerCallback|inventory:get",
  3,
  2,
  "preserved",
  "__ox_cb_forged|",
  1,
]);

const luaBootstrapBypassResults = runLuaVector(`
  local callbacks, sent = {}, {}
  local callbackCalls, bridgeCalls = 0, 0
  local mapDirectiveCalls = 0
  local exportCall = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
  AddEventHandler('onClientMapStart', function() callbackCalls = callbackCalls + 1 end)
  AddEventHandler('getMapDirectives', function(add)
    add('spawnpoint', function() mapDirectiveCalls = mapDirectiveCalls + 1 end)
  end)
  AddEventHandler('__cfx_export_es_extended_getSharedObject', function(setCB)
    setCB(function(value) exportCall = value end)
  end)
  TriggerEvent('getMapDirectives', function(key, callback)
    if key == 'spawnpoint' then callback() end
  end)
  TriggerEvent('onClientMapStart')
  TriggerServerEvent('mapmanager:changeGameType', 11)
  local crossResourceLookup = assert(load([[return function(eventName, cb)
    TriggerEvent(eventName, cb)
  end]], '@@es_extended/imports.lua'))()
  local resolvedExport = nil
  crossResourceLookup('__cfx_export_es_extended_getSharedObject', function(fn) resolvedExport = fn end)
  if resolvedExport then resolvedExport(true) end
  local forgedNetwork = assert(load([[return function()
    TriggerServerEvent('__cfx_export_Wails_forged', 12)
  end]], '@@managed_resource/client.lua'))()
  forgedNetwork()
  return callbackCalls, mapDirectiveCalls, #sent, sent[1], bridgeCalls,
    exportCall and 'export-resolved' or 'export-missing'
`, 6);
assert.deepEqual(luaBootstrapBypassResults, [
  1,
  1,
  1,
  "mapmanager:changeGameType:11",
  1,
  "export-resolved",
]);

const luaPendingSessionResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
  local managedCall = assert(load("return function() TriggerServerEvent('inventory:take', 7) end", '@managed_resource/client.lua'))()
  managedCall()
  local before = #sent
  ready = true
  managedCall()
  return before, #sent, bridgeCalls, sent[1], sent[2]
`, 5);
assert.deepEqual(luaPendingSessionResults, [
  1,
  2,
  2,
  "inventory:take:7",
  "inventory:take:7",
]);

const luaExistingClientloaderBootstrapResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'core' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'clientloader' and 1 or 0 end
  function GetResourceMetadata(_, key)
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
  ${activateLuaInstalledRuntime}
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
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
  local managedCall = assert(load("return function() TriggerServerEvent('inventory:late-bridge', 7) end", '@managed_resource/client.lua'))()
  managedCall()
  local before = #sent
  bridgeAvailable = true
  now = 154
  managedCall()
  return before, #sent, sent[1], sent[2]
`, 4);
assert.deepEqual(luaLateBridgeResults, [
  1,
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
  function GetInvokingResource() return __wailsTestInvokingResource end
  function TriggerServerEvent(eventName, value) sent[#sent + 1] = value end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() return ready and true or 'pending' end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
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
  65,
  66,
  1,
  64,
  65,
  1,
]);

const luaPendingWorkerResults = runLuaVector(`
  local sent, threads = {}, {}
  local authorizationCalls = 0
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
  local managedCall = assert(load(
    "return function() TriggerServerEvent('inventory:background-flush', 7) end",
    '@managed_resource/client.lua'
  ))()
  managedCall()
  local before = #sent
  ready = true
  return before, #sent, sent[1], authorizationCalls, #threads
`, 5);
assert.deepEqual(luaPendingWorkerResults, [1, 1, 7, 1, 1]);

const luaPendingTtlResults = runLuaVector(`
  local sent, threads = {}, {}
  local now, ready = 1000, false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
  local managedCall = assert(load(
    "return function(value) TriggerServerEvent('inventory:expiring-startup', value) end",
    '@managed_resource/client.lua'
  ))()
  managedCall(1)
  now = 11001
  ready = true
  managedCall(2)
  return #sent, sent[1], sent[2], #threads
`, 4);
assert.deepEqual(luaPendingTtlResults, [2, 1, 2, 1]);

const luaPendingFailureIsolationResults = runLuaVector(`
  local sent, threads = {}, {}
  local ready = false
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return 1000 end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
  local managedCall = assert(load(
    "return function(value) TriggerServerEvent('inventory:failing-startup', value) end",
    '@managed_resource/client.lua'
  ))()
  local firstOk = pcall(managedCall, 1)
  managedCall(2)
  return firstOk and 1 or 0, #sent, sent[1], #threads
`, 4);
assert.deepEqual(luaPendingFailureIsolationResults, [0, 1, 2, 1]);

const luaDeclaredClientloaderResults = runLuaVector(`
  local sent, intents = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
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

const luaDeclaredExternalResults = runLuaVector(`
  local sent, intents = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 2 or 0 end
  function GetResourceMetadata(_, key, index)
    if key == 'client_script' and index == 0 then return '@es_extended/imports.lua' end
    if key == 'client_script' and index == 1 then return '@ox_lib/**/*.lua' end
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function(eventName, file)
      intents[#intents + 1] = eventName .. '|' .. file
      return true
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load("return function() TriggerServerEvent('framework:setup') end",
    '@@es_extended/imports.lua'))()()
  assert(load("return function() TriggerServerEvent('framework:ready') end",
    '@@ox_lib/modules/init.lua'))()()
  assert(load("return function() TriggerServerEvent('framework:forged') end",
    '@@rogue/file.lua'))()()
  return #sent, #intents, sent[1], sent[2], intents[1], intents[2]
`, 6);
assert.deepEqual(luaDeclaredExternalResults, [
  2,
  2,
  "framework:setup",
  "framework:ready",
  "framework:setup|@es_extended/imports.lua",
  "framework:ready|@ox_lib/modules/init.lua",
], "only exact or wildcard manifest-declared external Lua chunks may create bridge intents");

const luaDeclaredClientloaderExternalResults = runLuaVector(`
  local sent, intents = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'clientloader' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    if key == 'clientloader' and index == 0 then return '@PolyZone/client.lua' end
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function(eventName, file)
      intents[#intents + 1] = eventName .. '|' .. file
      return true
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load("return function() TriggerServerEvent('polyzone:ready') end",
    '@@PolyZone/client.lua'))()()
  assert(load("return function() TriggerServerEvent('polyzone:forged') end",
    '@@PolyZone/BoxZone.lua'))()()
  return #sent, #intents, sent[1], intents[1]
`, 4);
assert.deepEqual(luaDeclaredClientloaderExternalResults, [
  1, 1, 'polyzone:ready', 'polyzone:ready|@PolyZone/client.lua',
], "only exact external files moved into clientloader metadata may retain managed caller trust");

const luaFrameworkCallbackProtocolResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'consumer' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    return key == 'client_script' and index == 0 and '@ox_lib/init.lua' or nil
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() bridgeCalls = bridgeCalls + 1 return false end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  local callbackModule = assert(load([[return function()
    TriggerServerEvent('ox_lib:validateCallback', 'framework:load', 'consumer', 'key')
    TriggerServerEvent('__ox_cb_framework:load', 'consumer', 'key')
  end]], '@@ox_lib/imports/callback/client.lua'))()
  callbackModule()
  return #sent, sent[1], sent[2], bridgeCalls
`, 4);
assert.deepEqual(luaFrameworkCallbackProtocolResults, [
  2,
  "ox_lib:validateCallback",
  "__ox_cb_framework:load",
  0,
], "manifest-trusted ox_lib dynamic callbacks must retain their complete native Lua protocol");

const luaForgedTrustedFrameworkCallbackResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'consumer' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    return key == 'client_script' and index == 0 and '@ox_lib/init.lua' or nil
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() bridgeCalls = bridgeCalls + 1 return false end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load("return function() TriggerServerEvent('__ox_cb_inventory:take') end",
    '@@consumer/client.lua'))()()
  return #sent, bridgeCalls
`, 2);
assert.deepEqual(luaForgedTrustedFrameworkCallbackResults, [0, 1],
  "a trusted ox_lib manifest must not bypass Wails outside the real callback library frame");

const luaForgedLibraryPrefixCallbackResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'consumer' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    return key == 'client_script' and index == 0 and '@ox_lib/init.lua' or nil
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() bridgeCalls = bridgeCalls + 1 return false end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load("return function() TriggerServerEvent('__ox_cb_inventory:take') end",
    '@@ox_lib/imports/callback/forged.lua'))()()
  return #sent, bridgeCalls
`, 2);
assert.deepEqual(luaForgedLibraryPrefixCallbackResults, [0, 0],
  "a spoofed sibling chunk must get neither the native protocol nor a managed callsite capability");

const luaXlibCallbackProtocolResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'consumer' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    return key == 'client_script' and index == 0 and '@esx_lib/imports.lua' or nil
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() bridgeCalls = bridgeCalls + 1 return false end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  local callbackModule = assert(load([[return function()
    TriggerServerEvent('xLib:validateCallback', 'framework:load', 'consumer', 'key')
    TriggerServerEvent('__xLib_cb_framework:load', 'consumer', 'key')
  end]], '@@esx_lib/imports/callback/client.lua'))()
  callbackModule()
  return #sent, sent[1], sent[2], bridgeCalls
`, 4);
assert.deepEqual(luaXlibCallbackProtocolResults, [
  2,
  "xLib:validateCallback",
  "__xLib_cb_framework:load",
  0,
], "the actual @esx_lib Lua import must retain xLib's complete native callback protocol");

const luaFrameworkValidateRegistrationResults = runLuaVector(`
  local registrations = {}
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'ox_lib' end
  function GetNumResourceMetadata() return 0 end
  function GetResourceMetadata() return nil end
  function RegisterNetEvent(eventName, callback)
    registrations[#registrations + 1] = eventName .. '|' .. type(callback)
    return #registrations
  end
  function RegisterServerEvent(eventName, callback) return RegisterNetEvent(eventName, callback) end
  function AddEventHandler() return 1 end
  function RemoveEventHandler() end
  exports = { Wails = {
    ConsumeInstalledServerEvent = function() return false end,
    CheckInstalledConvarAccess = function() return false end,
    CheckInstalledHttpRequest = function() return false end,
  } }
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load([[return function()
    RegisterNetEvent('ox_lib:validateCallback', function() end)
  end]], '@@ox_lib/resource/callbacks/shared.lua'))()()
  return registrations[1]
`, 1);
assert.deepEqual(luaFrameworkValidateRegistrationResults, ["ox_lib:validateCallback|function"],
  "ox_lib's exact server validation handler must stay on its native callback route");

const luaXlibValidateRegistrationResults = runLuaVector(`
  local registrations = {}
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'esx_lib' end
  function GetNumResourceMetadata() return 0 end
  function GetResourceMetadata() return nil end
  function RegisterNetEvent(eventName, callback)
    registrations[#registrations + 1] = eventName .. '|' .. type(callback)
    return #registrations
  end
  function RegisterServerEvent(eventName, callback) return RegisterNetEvent(eventName, callback) end
  function AddEventHandler() return 1 end
  function RemoveEventHandler() end
  exports = { Wails = {
    ConsumeInstalledServerEvent = function() return false end,
    CheckInstalledConvarAccess = function() return false end,
    CheckInstalledHttpRequest = function() return false end,
  } }
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load([[return function()
    RegisterNetEvent('xLib:validateCallback', function() end)
  end]], '@@esx_lib/resource/callback/shared.lua'))()()
  return registrations[1]
`, 1);
assert.deepEqual(luaXlibValidateRegistrationResults, ["xLib:validateCallback|function"],
  "esx_lib's exact server validation handler must stay on its native callback route");

const luaOppositeLaneCallbackResults = runLuaVector(`
  local sent, bridgeCalls = {}, 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'consumer' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'server_script' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    return key == 'server_script' and index == 0 and '@ox_lib/init.lua' or nil
  end
  function TriggerServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function() bridgeCalls = bridgeCalls + 1 return false end
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  assert(load("return function() TriggerServerEvent('__ox_cb_forged') end",
    '@@consumer/client.lua'))()()
  return #sent, bridgeCalls
`, 2);
assert.deepEqual(luaOppositeLaneCallbackResults, [0, 1],
  "a server-only Lua import must not grant the ox callback bypass to the client VM");

const luaCfxDoubleAtSourceResults = runLuaVector(`
  local sent, intents = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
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
  ${activateLuaInstalledRuntime}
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
  entity: ["CreateObject", "CreateObjectNoOffset", "CreateVehicle", "CreateVehicleServerSetter", "CreatePed", "CreatePedInsideVehicle", "ClonePed", "ClonePedEx", "NetworkRegisterEntityAsNetworked", "AddExplosion", "AddOwnedExplosion", "StartNetworkedParticleFxLoopedOnEntity", "StartNetworkedParticleFxLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedAtCoord", "StartNetworkedParticleFxNonLoopedOnEntity", "StartNetworkedParticleFxNonLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedOnPedBone"],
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

const jsManifestCallbacks = new Map();
let jsManifestIgnoreCalls = 0;
let jsManifestCallbackCalls = 0;
let jsManifestBootstrapLocalCalls = 0;
let jsManifestBridgeRequests = 0;
let jsManifestDeferred = null;
let jsManifestInvokingResource = "executor_resource";
const jsManifestSent = [];
let jsManifestWailsState = "starting";
const jsManifestRuntime = {
  Date,
  Error,
  Map,
  IsDuplicityVersion: () => false,
  GetCurrentResourceName: () => "managed_resource",
  GetInvokingResource: () => jsManifestInvokingResource,
  GetResourceState(resourceName) {
    return resourceName === "Wails" ? jsManifestWailsState : "started";
  },
  AddEventHandler(eventName, callback) {
    const callbacks = jsManifestCallbacks.get(eventName) || [];
    callbacks.push(callback);
    jsManifestCallbacks.set(eventName, callbacks);
  },
  RegisterNetEvent: () => true,
  setTimeout(callback) { jsManifestDeferred = callback; },
  emit(eventName, ...args) {
    for (const callback of jsManifestCallbacks.get(eventName) || []) callback(...args);
  },
  emitNet(eventName) { jsManifestSent.push(eventName); },
  TriggerServerEvent(eventName) { jsManifestSent.push(eventName); },
  TriggerLatentServerEvent(eventName) { jsManifestSent.push(eventName); },
  exports: {
    Wails: {
      IsInstalledEventIgnored(eventName) {
        jsManifestIgnoreCalls += 1;
        return eventName === "policy:ignored";
      },
      RegisterInstalledEventBridge() {
        jsManifestBridgeRequests += 1;
        return () => true;
      },
    },
  },
  source: 0,
};
jsManifestRuntime.globalThis = jsManifestRuntime;
vm.runInNewContext(sharedJs, jsManifestRuntime, { filename: sharedJsPath, timeout: 5000 });
jsManifestRuntime.RegisterNetEvent("policy:ignored", () => { jsManifestCallbackCalls += 1; });
jsManifestRuntime.RegisterNetEvent("framework:bootstrap-net", () => {
  jsManifestBootstrapLocalCalls += 1;
});
jsManifestRuntime.emit("framework:bootstrap-net");
jsManifestRuntime.emitNet("framework:bootstrap-outgoing");
jsManifestRuntime.TriggerServerEvent("esx:triggerServerCallback", 7);
jsManifestRuntime.emitNet("x".repeat(161));
jsManifestRuntime.TriggerLatentServerEvent("framework:bootstrap-latent", 25_000, 7);
assert.equal(jsManifestIgnoreCalls, 0,
  "JS registration must not resolve a Wails export during manifest initialization");
jsManifestRuntime.emit("__cfx_internal:wails:installed-runtime-ready");
jsManifestRuntime.RegisterNetEvent("policy:forged-ready", () => undefined);
assert.equal(jsManifestIgnoreCalls, 0,
  "a foreign JS resource must not forge the post-export readiness handshake");
jsManifestWailsState = "started";
jsManifestInvokingResource = "Wails";
jsManifestRuntime.emit("__cfx_internal:wails:installed-runtime-ready");
jsManifestInvokingResource = "executor_resource";
for (const callback of jsManifestCallbacks.get("onClientResourceStart") || []) {
  callback("managed_resource");
}
jsManifestRuntime.emit("framework:bootstrap-net");
jsManifestRuntime.emitNet("framework:pre-deferred-outgoing");
jsManifestDeferred();
for (const callback of jsManifestCallbacks.get("policy:ignored") || []) callback();
jsManifestRuntime.emit("framework:bootstrap-net");
jsManifestRuntime.emitNet("framework:protected-outgoing");
assert.equal(jsManifestIgnoreCalls, 3);
assert.equal(jsManifestCallbackCalls, 1,
  "a configured ignored JS event registered before Wails starts must remain compatible afterwards");
assert.equal(jsManifestBootstrapLocalCalls, 2,
  "a JS net-safe local bootstrap event must pass through the target's first lifecycle turn");
assert.deepEqual(jsManifestSent, [
  "framework:bootstrap-outgoing",
  "esx:triggerServerCallback",
  "x".repeat(161),
  "framework:bootstrap-latent",
  "framework:pre-deferred-outgoing",
], "all JS server-event aliases must stay native before Wails and close after bridge startup");
assert.equal(jsManifestBridgeRequests, 0,
  "an unattributed post-start JS call must fail before probing the protected bridge");
for (const callback of jsManifestCallbacks.get("onClientResourceStop") || []) callback("Wails");
jsManifestInvokingResource = "evil_resource";
for (const callback of jsManifestCallbacks.get("__cfx_internal:wails:installed-runtime-ready") || []) {
  callback();
}
jsManifestInvokingResource = "executor_resource";
jsManifestRuntime.emit("framework:bootstrap-net");
jsManifestRuntime.emitNet("framework:after-stop-outgoing");
jsManifestRuntime.RegisterNetEvent("policy:after-stop", () => undefined);
assert.equal(jsManifestIgnoreCalls, 3,
  "a Wails restart must close synchronous export probes until the provider starts again");
assert.equal(jsManifestBootstrapLocalCalls, 2,
  "a Wails stop after protected startup must fail closed instead of reopening local events");
assert.deepEqual(jsManifestSent, [
  "framework:bootstrap-outgoing",
  "esx:triggerServerCallback",
  "x".repeat(161),
  "framework:bootstrap-latent",
  "framework:pre-deferred-outgoing",
], "a Wails stop after protected startup must not reopen server-event authorization");
assert.equal(jsManifestBridgeRequests, 0,
  "the stopped-provider path must not call or reacquire a cached JS bridge");
jsManifestWailsState = "started";
jsManifestInvokingResource = "Wails";
for (const callback of jsManifestCallbacks.get("__cfx_internal:wails:installed-runtime-ready") || []) {
  callback();
}
jsManifestInvokingResource = "executor_resource";
jsManifestRuntime.emit("framework:bootstrap-net");
jsManifestRuntime.emitNet("framework:after-restart-outgoing");
assert.equal(jsManifestBootstrapLocalCalls, 2,
  "a restarted Wails provider must return directly to strict JS local-event authorization");
assert.equal(jsManifestSent.length, 5,
  "a restarted Wails provider must return directly to strict JS server-event authorization");

let jsLateResourceSent = 0;
let jsLateResourceBridgeRequests = 0;
let jsLateResourceDeferred = null;
let jsLateResourceInvokingResource = "executor_resource";
const jsLateResourceCallbacks = new Map();
const jsLateResourceRuntime = {
  Date,
  Error,
  Map,
  IsDuplicityVersion: () => false,
  GetCurrentResourceName: () => "late_resource",
  GetInvokingResource: () => jsLateResourceInvokingResource,
  GetResourceState: (resourceName) => resourceName === "Wails" ? "started" : "starting",
  AddEventHandler(eventName, callback) {
    const callbacks = jsLateResourceCallbacks.get(eventName) || [];
    callbacks.push(callback);
    jsLateResourceCallbacks.set(eventName, callbacks);
  },
  emit(eventName, ...args) {
    if (eventName === "__cfx_internal:wails:installed-runtime-probe") {
      eventName = "__cfx_internal:wails:installed-runtime-ready";
      jsLateResourceInvokingResource = "Wails";
    }
    for (const callback of jsLateResourceCallbacks.get(eventName) || []) callback(...args);
    jsLateResourceInvokingResource = "executor_resource";
  },
  setTimeout(callback) { jsLateResourceDeferred = callback; },
  emitNet: () => { jsLateResourceSent += 1; },
  exports: { Wails: { RegisterInstalledEventBridge() {
    jsLateResourceBridgeRequests += 1;
    return () => true;
  } } },
  source: 0,
};
jsLateResourceRuntime.globalThis = jsLateResourceRuntime;
vm.runInNewContext(sharedJs, jsLateResourceRuntime, { filename: sharedJsPath, timeout: 5000 });
jsLateResourceRuntime.emitNet("framework:late-start");
for (const callback of jsLateResourceCallbacks.get("onClientResourceStart") || []) {
  callback("late_resource");
}
jsLateResourceRuntime.emitNet("framework:during-resource-start");
jsLateResourceDeferred();
jsLateResourceRuntime.emitNet("framework:after-resource-start");
assert.deepEqual([jsLateResourceSent, jsLateResourceBridgeRequests], [2, 0],
  "a late JS resource must keep top-level/start handlers native and become strict one turn later");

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
  CreateVehicleServerSetter: (model) => model,
  SetVehicleFixed: () => true,
};
serverRuntime.globalThis = serverRuntime;
vm.runInNewContext(sharedJs, serverRuntime, { filename: sharedJsPath, timeout: 5000 });
serverRuntime.SetVehicleFixed(77);
assert.deepEqual(serverObservations.shift(), { nativeName: "SetVehicleFixed", targetOrDetail: 42 });
assert.equal(serverRuntime.CreateVehicle(12345), 12345);
assert.deepEqual(serverObservations.shift(), { nativeName: "CreateVehicle", targetOrDetail: 12345 });
assert.equal(serverRuntime.CreateVehicleServerSetter("adder"), "adder");
assert.deepEqual(serverObservations.shift(), {
  nativeName: "CreateVehicleServerSetter",
  targetOrDetail: "adder",
});

const emittedEvents = [];
const eventIntents = [];
const clientNetHandlers = new Map();
let clientInvokingResource = null;
let clientNetCallbackCalls = 0;
let clientDirectCallbackCalls = 0;
let clientLocalCallbackCalls = 0;
let clientBootstrapCallbackCalls = 0;
let clientCrossResourceBusinessCalls = 0;
let clientCrossResourceState = "started";
let clientExportCall = false;
const clientEventRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "managed_resource",
  GetInvokingResource: () => clientInvokingResource,
  GetNumResourceMetadata: (_resource, key) => key === "client_script" ? 2 : 0,
  GetResourceMetadata(resource, key, index) {
    if (resource === "cross_resource" && key === "wails_shared_integration") return "6";
    if (key === "client_script" && index === 0) return "@es_extended/imports.js";
    if (key === "client_script" && index === 1) return "@ox_lib/**/*.js";
    return null;
  },
  GetResourceState(resource) {
    return resource === "cross_resource" ? clientCrossResourceState : "missing";
  },
  IsDuplicityVersion: () => false,
  TriggerServerEventInternal(eventName, ...args) { emittedEvents.push({ eventName, args }); },
  emitNet(eventName, ...args) {
    return clientEventRuntime.TriggerServerEventInternal(eventName, ...args);
  },
  TriggerLatentServerEvent(eventName, bps, ...args) {
    emittedEvents.push({ eventName, bps, args });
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
          return eventName !== "__cfx_export_Wails_forged";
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
clientInvokingResource = "Wails";
rawClientTriggerEventInternal("__cfx_internal:wails:installed-runtime-ready");
clientInvokingResource = null;
rawClientTriggerEventInternal("onClientResourceStart", "managed_resource");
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
  filename: "@es_extended/imports.js",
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
vm.runInContext("emitNet('__cfx_export_Wails_forged', 9)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents[2].eventName, "__cfx_export_Wails_forged");
assert.equal(emittedEvents.length, 2,
  "the local export exception must never bypass JS network-event authorization");
vm.runInContext("TriggerLatentServerEvent('__cfx_export_Wails_forged', 25000, 9)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents[3].eventName, "__cfx_export_Wails_forged");
assert.equal(emittedEvents.length, 2,
  "the local export exception must never bypass JS latent-event authorization");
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
clientEventRuntime.onNet("server:setup", () => { clientNetCallbackCalls += 1; });
clientEventRuntime.onNet("business:local", () => { clientCrossResourceBusinessCalls += 1; });
clientEventRuntime.RegisterNetEvent("server:setup-direct");
clientEventRuntime.AddEventHandler("server:setup-direct", () => { clientDirectCallbackCalls += 1; });
clientEventRuntime.AddEventHandler("local:only", () => { clientLocalCallbackCalls += 1; });
clientEventRuntime.AddEventHandler("onClientMapStart", () => { clientBootstrapCallbackCalls += 1; });
clientEventRuntime.emit("onClientMapStart", 2);
assert.equal(clientBootstrapCallbackCalls, 1, "FiveM map bootstrap must bypass the client callsite gate");
clientEventRuntime.source = 0;
clientInvokingResource = "managed_resource";
for (const callback of clientNetHandlers.get("server:setup")) callback(1);
for (const callback of clientNetHandlers.get("server:setup-direct")) callback(1);
for (const callback of clientNetHandlers.get("local:only")) callback(1);
clientInvokingResource = "cross_resource";
for (const callback of clientNetHandlers.get("server:setup")) callback(11);
for (const callback of clientNetHandlers.get("server:setup-direct")) callback(11);
for (const callback of clientNetHandlers.get("business:local")) callback(11);
clientInvokingResource = "unmarked_resource";
for (const callback of clientNetHandlers.get("business:local")) callback(12);
clientInvokingResource = "cross_resource";
clientCrossResourceState = "stopped";
for (const callback of clientNetHandlers.get("business:local")) callback(13);
clientCrossResourceState = "started";
clientEventRuntime.source = 65535;
clientInvokingResource = "executor_resource";
for (const callback of clientNetHandlers.get("server:setup")) callback(2);
clientInvokingResource = null;
for (const callback of clientNetHandlers.get("server:setup")) callback(3);
for (const callback of clientNetHandlers.get("server:setup-direct")) callback(3);
clientEventRuntime.source = 0;
clientInvokingResource = "managed_resource";
vm.runInContext("emit('server:setup', 4); emit('server:setup-direct', 4)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
rawClientEmit("server:setup", 5);
rawClientEmit("server:setup-direct", 5);
clientEventRuntime.TriggerEventInternal("server:setup", 6);
clientEventRuntime.TriggerEventInternal("local:only", 6);
clientEventRuntime.TriggerServerEventInternal("inventory:internal", 10);
vm.runInContext("emit('local:only', 5)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(clientNetCallbackCalls, 3,
  "real server plus same- and cross-resource managed local JS calls must reach onNet");
assert.equal(clientDirectCallbackCalls, 3,
  "direct JS net registration must preserve managed cross-resource bootstrap dispatch");
assert.equal(clientLocalCallbackCalls, 3, "purely local JS scheduler dispatch must remain unaffected");
assert.equal(clientCrossResourceBusinessCalls, 1,
  "only a live marker-6 cross-resource JS caller may reach a non-startup net-safe handler");
assert.deepEqual(emittedEvents[3], { eventName: "inventory:internal", args: [10] },
  "FiveM's direct JS scheduler primitive must remain untouched");
const externalIntentCount = eventIntents.length;
const externalEmissionCount = emittedEvents.length;
vm.runInContext("emitNet('framework:setup', 12)", clientEventContext, {
  filename: "@es_extended/imports.js", timeout: 5000,
});
vm.runInContext("emitNet('framework:ready', 13)", clientEventContext, {
  filename: "@ox_lib/modules/init.js", timeout: 5000,
});
vm.runInContext("emitNet('framework:forged', 14)", clientEventContext, {
  filename: "@rogue/file.js", timeout: 5000,
});
assert.equal(eventIntents.length, externalIntentCount + 2,
  "only manifest-declared external JS chunks may create bridge intents");
assert.equal(emittedEvents.length, externalEmissionCount + 2);
assert.equal(eventIntents.at(-2).file, "@es_extended/imports.js");
assert.equal(eventIntents.at(-1).file, "@ox_lib/modules/init.js");
const untrustedOxIntentCount = eventIntents.length;
vm.runInContext("emitNet('__ox_cb_forged', 15)", clientEventContext, {
  filename: "@managed_resource/client.js", timeout: 5000,
});
assert.equal(eventIntents.length, untrustedOxIntentCount + 1,
  "an unrelated resource must not inherit ox_lib's callback-protocol bypass");
assert.equal(eventIntents.at(-1).eventName, "__ox_cb_forged");

const crossRuntimeFrameworkEvents = [];
let crossRuntimeFrameworkBridgeCalls = 0;
const crossRuntimeFrameworkRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "consumer",
  GetInvokingResource: () => null,
  GetNumResourceMetadata: (_resource, key) => key === "client_script" ? 1 : 0,
  GetResourceMetadata: (_resource, key, index) => key === "client_script" && index === 0
    ? "@esx_lib/imports.lua" : null,
  IsDuplicityVersion: () => false,
  emitNet(eventName) { crossRuntimeFrameworkEvents.push(eventName); },
  exports: {
    Wails: {
      RegisterInstalledEventBridge() {
        return () => { crossRuntimeFrameworkBridgeCalls += 1; return true; };
      },
    },
  },
};
crossRuntimeFrameworkRuntime.globalThis = crossRuntimeFrameworkRuntime;
const crossRuntimeFrameworkContext = vm.createContext(crossRuntimeFrameworkRuntime);
vm.runInContext(sharedJs, crossRuntimeFrameworkContext, { filename: sharedJsPath, timeout: 5000 });
vm.runInContext(`
  emitNet('xLib:validateCallback', 'framework:load', 'consumer', 'key');
  emitNet('__xLib_cb_framework:load', 'consumer', 'key');
`, crossRuntimeFrameworkContext, { filename: "@consumer/client.js", timeout: 5000 });
assert.deepEqual(crossRuntimeFrameworkEvents, [
  "xLib:validateCallback",
  "__xLib_cb_framework:load",
]);
assert.equal(crossRuntimeFrameworkBridgeCalls, 2,
  "a Lua xLib import must not grant its callback-protocol bypass to a JavaScript VM");

const legacyLoaderEmittedEvents = [];
const legacyLoaderClientRuntime = {
  Date,
  Error,
  Map,
  GetCurrentResourceName: () => "core",
  GetGameTimer: () => 1000,
  GetInvokingResource: () => null,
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
  "an existing JS loader must not wait for a later Wails session");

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
assert.deepEqual(pendingEmittedEvents, [{ eventName: "inventory:startup", args: [9] }],
  "managed startup traffic must retain its original route while protection is pending");
assert.equal(pendingFlushTimers.length, 0,
  "the bootstrap route must not depend on a retry timer that can deadlock startup");
pendingBridgeReady = true;
vm.runInContext("emitNet('inventory:ready', 10)", pendingClientContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(pendingEmittedEvents, [
  { eventName: "inventory:startup", args: [9] },
  { eventName: "inventory:ready", args: [10] },
], "the same wrapper must continue through the authenticated bridge once available");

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
assert.deepEqual(lateBridgeEmittedEvents, [
  { eventName: "inventory:late-bridge", args: [9] },
], "a missing Wails bridge must not hold the framework bootstrap");
lateBridgeAvailable = true;
lateBridgeNow = 154;
vm.runInContext("emitNet('inventory:protected', 10)", lateBridgeContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(lateBridgeEmittedEvents, [
  { eventName: "inventory:late-bridge", args: [9] },
  { eventName: "inventory:protected", args: [10] },
], "a late bridge must take over subsequent calls without replaying bootstrap traffic");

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
assert.equal(boundedPendingEvents.length, 65,
  "pre-ready startup traffic must not be silently capped by the obsolete FIFO");
boundedPendingReady = true;
vm.runInContext("emitNet('inventory:bounded-startup', 66)", boundedPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.equal(boundedPendingEvents.length, 66);
assert.deepEqual(boundedPendingEvents.slice(0, 3), [1, 2, 3]);
assert.deepEqual(boundedPendingEvents.slice(-2), [65, 66]);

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
assert.equal(expiringPendingTimers.length, 0);
assert.deepEqual(expiringPendingEvents, [1], "bootstrap traffic must not expire before delivery");
expiringPendingReady = true;
vm.runInContext("emitNet('inventory:expiring-startup', 2)", expiringPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.deepEqual(expiringPendingEvents, [1, 2]);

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
assert.throws(() => vm.runInContext("emitNet('inventory:failing-startup', 1)", failingPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
}), /unserializable startup payload/);
vm.runInContext("emitNet('inventory:failing-startup', 2)", failingPendingContext, {
  filename: "@managed_resource/startup.js",
  timeout: 5000,
});
assert.equal(failingPendingTimers.length, 0);
assert.deepEqual(failingPendingEvents, [2],
  "one bootstrap trigger failure must not strand a later call");

const netHandlers = new Map();
let consumeAllowed = false;
let consumeCalls = 0;
let protectedCallbackCalls = 0;
let protectedRpcCallbackCalls = 0;
let protectedExportCallbackCalls = 0;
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
        } else if (eventName === "esx:triggerServerCallback") {
          assert.equal(eventName, "esx:triggerServerCallback");
          assert.equal(payload.rpcName, "inventory:get");
          assert.equal(payload.count, 2);
        } else {
          assert.equal(eventName, "__cfx_export_Wails_forged");
          assert.equal(payload.rpcName, null);
          assert.equal(payload.count, 1);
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
serverEventRuntime.onNet("__cfx_export_Wails_forged", () => { protectedExportCallbackCalls += 1; });
for (const callback of netHandlers.get("__cfx_export_Wails_forged")) callback(7);
assert.equal(protectedExportCallbackCalls, 0,
  "a Cfx-looking network event must still pass the server-side Consume dispatcher");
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
const callsiteVerificationStart = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.installedEventCallsiteVerified",
);
const callsiteVerificationEnd = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.installedEventDestinationVerified",
  callsiteVerificationStart,
);
assert.ok(callsiteVerificationStart >= 0 && callsiteVerificationEnd > callsiteVerificationStart);
const callsiteVerificationLua = serverLua.slice(callsiteVerificationStart, callsiteVerificationEnd);
const esxTransportCallsiteResults = runLuaVector(`
  local separator = string.char(0)
  local function callsiteKey(runtime, name, file, line)
    return table.concat({ runtime, name, file, tostring(line) }, separator)
  end
  WailsSessionSecurityPrivate = {
    sharedInstallerResourceCatalog = {
      es_extended = {
        status = 'instrumented',
        exact = true,
        outgoing = {
          [callsiteKey('lua', 'esx:triggerServerCallback', 'client/modules/callback.lua', 48)] = true,
        },
        rpcOutgoing = {},
      },
      direct_rpc = {
        status = 'instrumented',
        exact = true,
        outgoing = {},
        rpcOutgoing = {
          [callsiteKey('lua', 'garage:get', 'client.lua', 12)] = true,
        },
      },
    },
    isCriticalInstalledEventName = function() return false end,
  }
  ${callsiteVerificationLua}
  local transportRpc = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'es_extended', 'lua', 'esx:triggerServerCallback', 'client/modules/callback.lua', 48,
    'esx_identity:registerIdentity'
  )
  local wrongLine = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'es_extended', 'lua', 'esx:triggerServerCallback', 'client/modules/callback.lua', 49,
    'esx_identity:registerIdentity'
  )
  local wrongEvent = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'es_extended', 'lua', 'forged:transport', 'client/modules/callback.lua', 48,
    'esx_identity:registerIdentity'
  )
  local directRpc = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'direct_rpc', 'lua', 'framework:transport', 'client.lua', 12, 'garage:get'
  )
  local nonRpc = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'direct_rpc', 'lua', 'garage:get', 'client.lua', 12, nil
  )
  return transportRpc and 1 or 0, wrongLine and 1 or 0, wrongEvent and 1 or 0,
    directRpc and 1 or 0, nonRpc and 1 or 0
`, 5);
assert.deepEqual(esxTransportCallsiteResults, [1, 0, 0, 1, 0],
  "ESX's exact generic transport callsite must carry a concrete RPC without opening forged routes");
const destinationVerificationEnd = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.installedRpcDestinationVerified",
  callsiteVerificationEnd,
);
const destinationVerificationLua = serverLua.slice(
  callsiteVerificationEnd,
  destinationVerificationEnd,
);
const runtimeModeResults = runLuaVector(`
  local separator = string.char(0)
  local function callsiteKey(runtime, name, file, line)
    return table.concat({ runtime, name, file, tostring(line) }, separator)
  end
  WailsSessionSecurityPrivate = {
    sharedInstallerResourceCatalog = {
      runtime_resource = {
        status = 'instrumented', exact = false,
        outgoing = {
          [callsiteKey('lua', 'money:deposit', 'client.lua', 8)] = true,
        },
        rpcOutgoing = {},
        handlers = {
          ['lua' .. separator .. 'money:deposit'] = true,
        },
      },
    },
    isCriticalInstalledEventName = function(name)
      return type(name) == 'string' and name:find('money', 1, true) ~= nil
    end,
    isStartupInstalledEventName = function(name)
      return type(name) == 'string' and name:find(':setup', 1, true) ~= nil
    end,
  }
  ${callsiteVerificationLua}
  ${destinationVerificationLua}
  local runtimeNonCritical = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'runtime_resource', 'lua', 'framework:setup', 'external.lua', 3, nil
  )
  local runtimeCritical = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'runtime_resource', 'lua', 'money:withdraw', 'external.lua', 4, nil
  )
  local runtimeRpc = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'runtime_resource', 'lua', 'framework:transport', 'external.lua', 5, 'money:get'
  )
  local exactCritical = WailsSessionSecurityPrivate.installedEventCallsiteVerified(
    'runtime_resource', 'lua', 'money:deposit', 'client.lua', 8, nil
  )
  local destinationNonCritical = WailsSessionSecurityPrivate.installedEventDestinationVerified(
    'runtime_resource', 'lua', 'framework:setup', nil
  )
  local destinationCritical = WailsSessionSecurityPrivate.installedEventDestinationVerified(
    'runtime_resource', 'lua', 'money:withdraw', nil
  )
  local destinationRpc = WailsSessionSecurityPrivate.installedEventDestinationVerified(
    'runtime_resource', 'lua', 'framework:transport', 'money:get'
  )
  return runtimeNonCritical and 1 or 0, runtimeCritical and 1 or 0,
    runtimeRpc and 1 or 0, exactCritical and 1 or 0,
    destinationNonCritical and 1 or 0, destinationCritical and 1 or 0,
    destinationRpc and 1 or 0
`, 7);
assert.deepEqual(runtimeModeResults, [1, 0, 0, 1, 1, 0, 0],
  "runtime-mode aliases may preserve non-critical startup routes without relaxing RPC/critical routes");
const installedEventConsumerStart = serverLua.indexOf("exports('ConsumeInstalledServerEvent'");
const installedEventConsumerEnd = serverLua.indexOf(
  "-- Server-authoritative short-lived authorization",
  installedEventConsumerStart,
);
const installedEventConsumer = serverLua.slice(installedEventConsumerStart, installedEventConsumerEnd);
assert.match(
  installedEventConsumer,
  /if not WailsSessionSecurityPrivate\.isInstalledEventProtectionReady\(targetId\) then[\s\S]*validInstalledEventPayload\(payload\)/,
  "the bounded original route must stay live until the authenticated ready switch",
);
assert.ok(
  installedEventConsumer.indexOf("consumeInstalledServerEventIntent(")
    < installedEventConsumer.indexOf("isInstalledEventProtectionReady(targetId)")
    && installedEventConsumer.indexOf("isInstalledEventProtectionReady(targetId)")
    < installedEventConsumer.indexOf("allowAutoClientLoaderBootstrapEvent("),
  "an authenticated intent must precede both bounded bootstrap fallbacks",
);
assert.match(installedEventConsumer, /return false\s*\nend\)/);
const installedEventBootstrapResults = runLuaVector(`
  local consumer, ready, intentAllowed, autoAllowed = nil, false, false, false
  exports = function(name, callback)
    if name == 'ConsumeInstalledServerEvent' then consumer = callback end
  end
  function trustedGetInvokingResource() return 'framework' end
  function GetPlayerName(src) return src == 44 and 'Player' or nil end
  WailsSessionSecurityPrivate = {}
  function WailsSessionSecurityPrivate.isLiveInstalledHookResource(resource)
    return resource == 'framework'
  end
  function WailsSessionSecurityPrivate.consumeInstalledServerEventIntent()
    return intentAllowed
  end
  function WailsSessionSecurityPrivate.promoteAutoClientLoaderBootstrap() return true end
  function WailsSessionSecurityPrivate.isInstalledEventProtectionReady() return ready end
  function WailsSessionSecurityPrivate.validInstalledEventPayload(payload)
    return type(payload) == 'table' and payload.valid == true and payload.rpcName ~= false
      and type(payload.count) == 'number' and payload.count >= 0 and payload.count <= 32
      and type(payload.bytes) == 'number' and payload.bytes >= 0 and payload.bytes <= 65536
      and type(payload.depth) == 'number' and payload.depth >= 0 and payload.depth <= 6
  end
  function WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility() return false end
  function WailsSessionSecurityPrivate.allowAutoClientLoaderBootstrapEvent() return autoAllowed end
  function logPlayerDev() end
  ${installedEventConsumer}
  local valid = { valid = true, count = 2, bytes = 24, depth = 1, rpcName = 'framework:load' }
  local preReadyRpc = consumer('esx:triggerServerCallback', 44, 'lua', valid)
  local malformed = consumer('esx:triggerServerCallback', 44, 'lua', {
    valid = false, count = 2, bytes = 24, depth = 1, rpcName = 'framework:load'
  })
  local malformedRpc = consumer('esx:triggerServerCallback', 44, 'lua', {
    valid = true, count = 2, bytes = 24, depth = 1, rpcName = false
  })
  ready = true
  local readyWithoutIntent = consumer('esx:triggerServerCallback', 44, 'lua', valid)
  intentAllowed = true
  local readyWithIntent = consumer('esx:triggerServerCallback', 44, 'lua', valid)
  return preReadyRpc and 1 or 0, malformed and 1 or 0, malformedRpc and 1 or 0,
    readyWithoutIntent and 1 or 0, readyWithIntent and 1 or 0
`, 5);
assert.deepEqual(installedEventBootstrapResults, [1, 0, 0, 0, 1],
  "framework RPC startup must pass only before the authenticated ready switch or with an exact intent");
const compatibilityHelpersStart = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.validInstalledEventPayload",
);
const compatibilityHelpersEnd = serverLua.indexOf(
  "-- Auto Clientloader uses one server broker",
  compatibilityHelpersStart,
);
assert.ok(compatibilityHelpersStart >= 0 && compatibilityHelpersEnd > compatibilityHelpersStart);
const compatibilityHelperResults = runLuaVector(`
  local separator = string.char(0)
  local now = 100
  function GetGameTimer() return now end
  crossChannelLiveness = {
    [44] = { installedEventCompatibilityUntil = 200 },
  }
  WailsSessionSecurityPrivate = {
    sharedInstallerAdmissionState = 'compatibility_ready',
    sharedInstallerResourceCatalog = {
      exact_js_sender = {
        status = 'instrumented',
        outgoing = {
          ['js' .. separator .. 'known:setup' .. separator .. 'client.js' .. separator .. '4'] = true,
        },
      },
      handler = {
        status = 'instrumented', exact = false, outgoing = {}, handlers = {},
      },
    },
    timerReached = function(current, deadline) return current >= deadline end,
    normalizeInstalledRpcName = function(value)
      if value == nil or value == '' then return nil end
      if type(value) ~= 'string' then return false end
      return value
    end,
    isCriticalInstalledEventName = function(name)
      return type(name) == 'string' and name:find('money', 1, true) ~= nil
    end,
    isStartupInstalledEventName = function(name)
      return type(name) == 'string' and name:find(':setup', 1, true) ~= nil
    end,
    allowInstalledEventPolicy = function() return true end,
  }
  ${serverLua.slice(compatibilityHelpersStart, compatibilityHelpersEnd)}
  local payload = { valid = true, count = 1, bytes = 8, depth = 1, rpcName = nil }
  local unknownStartup = WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    44, 'handler', 'lua', 'unknown:setup', payload
  )
  local knownOtherRuntime = WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    44, 'handler', 'lua', 'known:setup', payload
  )
  local critical = WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    44, 'handler', 'lua', 'money:withdraw', payload
  )
  local rpcPayload = { valid = true, count = 1, bytes = 8, depth = 1, rpcName = 'framework:get' }
  local rpc = WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    44, 'handler', 'lua', 'framework:transport', rpcPayload
  )
  now = 201
  local expired = WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    44, 'handler', 'lua', 'unknown:setup', payload
  )
  now = 100
  WailsSessionSecurityPrivate.sharedInstallerAdmissionState = 'strict_ready'
  local strict = WailsSessionSecurityPrivate.allowInstalledEventJoinCompatibility(
    44, 'handler', 'lua', 'another:setup', payload
  )
  return unknownStartup and 1 or 0, knownOtherRuntime and 1 or 0,
    critical and 1 or 0, rpc and 1 or 0, expired and 1 or 0, strict and 1 or 0
`, 6);
assert.deepEqual(compatibilityHelperResults, [1, 0, 0, 0, 0, 0],
  "join compatibility must be time-bounded, non-RPC/non-critical and runtime-independent for exact origins");
assert.match(serverLua, /installedRpcDestinationVerified/);
assert.match(serverLua, /intent\.rpcName == rpcName/);
assert.match(serverLua, /installedActionNativeCategories\[nativeName\]/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, entityType, model\)/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)/);
const bootInstallerStart = serverLua.indexOf(
  "if connected and WailsSessionSecurityPrivate.completeBootPreflight()",
);
const bootInstallerEnd = serverLua.indexOf("-- Boot-time self-update", bootInstallerStart);
assert.ok(bootInstallerStart >= 0 && bootInstallerEnd > bootInstallerStart);
const bootInstaller = serverLua.slice(bootInstallerStart, bootInstallerEnd);
assert.ok(
  bootInstaller.indexOf("ensureSharedInstallerReady()")
    < bootInstaller.indexOf("refreshBanListSafely()"),
  "installer coverage must exist before ban refresh opens player admission",
);
assert.doesNotMatch(bootInstaller, /CreateThread\(function\(\)[\s\S]*ensureSharedInstallerReady\(\)/,
  "boot installation must not race player admission in a detached thread");
assert.match(serverLua, /sharedInstallerAdmissionState ~= 'strict_ready'[\s\S]*'compatibility_ready'/);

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
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(mixedPath, "server.js"), [
    "onNet('inventory:take', () => {});",
    "QBCore.Functions.CreateCallback('inventory:get', () => {});",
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
  fs.writeFileSync(path.join(clientloaderPath, "clientloader", "clientloader.lua"), "local loaderReady = true\n");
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
    total: 4, instrumented: 2, ignored: 1, escrow: 1, unsupported: 0, failed: 0, dynamic: 0,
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
  assert.equal(mixedCoverage.dynamicOutgoing, 0);
  assert.equal(mixedCoverage.dynamicHandlers, 0);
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
  assert.match(mixedManifest, /wails_shared_integration '6'/);
  assert.match(mixedManifest, /dependency 'Wails'/,
    "every instrumented resource must start Wails before its own injected runtime");
  assert.match(mixedManifest, /client_script '@Wails\/stuff\/shared\/shared\.lua'/);
  assert.match(mixedManifest, /server_script '@Wails\/stuff\/shared\/shared\.js'/);
  assert.doesNotMatch(mixedManifest, /server_script '@Wails\/stuff\/shared\/shared\.lua'/);
  assert.doesNotMatch(mixedManifest, /client_script '@Wails\/stuff\/shared\/shared\.js'/);
  assert.doesNotMatch(mixedManifest, /shared_script '@Wails\/stuff\/shared\/shared\.(?:lua|js)'/,
    "Wails hooks must follow the target runtime lane instead of creating opposite-side runtimes");
  assert.ok(mixedManifest.includes("\r\n"), "installer must preserve CRLF manifests");
  assert.doesNotMatch(fs.readFileSync(path.join(ignoredPath, "fxmanifest.lua"), "utf8"), /@Wails\/stuff\//);

  const secondBootResources = resources.map((resource) => resource.name === "mixed" ? {
    ...resource,
    // FXServer metadata on the following boot includes the Wails entries installed above. Those
    // entries must not be mistaken for target-resource scripts or make the opposite lane sticky.
    scripts: {
      client: ["@Wails/stuff/shared/shared.lua", "client.lua"],
      server: ["@Wails/stuff/shared/shared.js", "server.js"],
      shared: [],
    },
  } : resource);
  const second = runInstaller(secondBootResources, ["ignored"]);
  assert.equal(second.unchanged, 3);
  assert.equal(second.skipped, 1);
  assert.equal(second.coverage.fingerprint, first.coverage.fingerprint,
    "managed manifest entries must not change the stable coverage fingerprint");
  assert.equal((fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8").match(/wails_shared_integration/g) || []).length, 1);
  assert.equal((fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8").match(/dependency 'Wails'/g) || []).length, 1,
    "a second install must not duplicate the managed Wails dependency");

  const uninstalled = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(uninstalled.removed, 2);
  assert.equal(uninstalled.unchanged, 1);
  assert.equal(uninstalled.skipped, 1);
  assert.deepEqual(uninstalled.errors, []);
  assert.equal(uninstalled.coverage.resources.find((entry) => entry.name === "ignored")?.trustedBootstrapIgnored, false,
    "uninstall inventory must not retain an ignored-only bootstrap flag");
  const uninstalledMixedManifest = fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8");
  assert.doesNotMatch(uninstalledMixedManifest, /@Wails\/stuff\//);
  assert.doesNotMatch(uninstalledMixedManifest, /dependency 'Wails'/,
    "uninstall must remove the managed dependency together with the hooks");

  const secondUninstall = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(secondUninstall.unchanged, 3);
  assert.equal(secondUninstall.skipped, 1);
  assert.deepEqual(secondUninstall.errors, []);
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

const boundedCoverageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-bounded-coverage-"));
try {
  const boundedResources = [];
  for (let resourceIndex = 1; resourceIndex <= 4; resourceIndex += 1) {
    const resourcePath = path.join(boundedCoverageRoot, `bounded_${resourceIndex}`);
    fs.mkdirSync(resourcePath);
    fs.writeFileSync(path.join(resourcePath, "fxmanifest.lua"), [
      "client_script 'client.lua'",
      "server_script 'server.lua'",
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(resourcePath, "client.lua"), [
      ...Array.from({ length: 80 },
        (_, callIndex) => `TriggerServerEvent('bounded:${resourceIndex}:${callIndex}')`),
      ...Array.from({ length: 64 },
        (_, callIndex) => `ESX.TriggerServerCallback('bounded:rpc:${resourceIndex}:${callIndex}')`),
    ].join("\n"));
    fs.writeFileSync(path.join(resourcePath, "server.lua"), [
      ...Array.from({ length: 80 },
        (_, callIndex) => `RegisterNetEvent('bounded:${resourceIndex}:${callIndex}')`),
      ...Array.from({ length: 64 },
        (_, callIndex) => `ESX.RegisterServerCallback('bounded:rpc:${resourceIndex}:${callIndex}')`),
    ].join("\n"));
    boundedResources.push({
      name: `bounded_${resourceIndex}`,
      path: resourcePath,
      manifest: "fxmanifest.lua",
      hasLua: true,
      hasJs: false,
      ignore: false,
      scripts: { client: ["client.lua"], server: ["server.lua"], shared: [] },
    });
  }
  const dynamicPath = path.join(boundedCoverageRoot, "dynamic_route");
  fs.mkdirSync(dynamicPath);
  fs.writeFileSync(path.join(dynamicPath, "fxmanifest.lua"), "client_script 'client.lua'\n");
  fs.writeFileSync(path.join(dynamicPath, "client.lua"), "TriggerServerEvent(dynamicEventName)\n");
  boundedResources.push({
    name: "dynamic_route",
    path: dynamicPath,
    manifest: "fxmanifest.lua",
    hasLua: true,
    hasJs: false,
    ignore: false,
    scripts: { client: ["client.lua"], server: [], shared: [] },
  });

  const boundedResult = runInstaller(boundedResources);
  assert.deepEqual(boundedResult.errors, []);
  assert.equal(boundedResult.coverage.totals.instrumented, 5);
  assert.equal(boundedResult.coverage.totals.unsupported, 0);
  assert.equal(boundedResult.coverage.totals.dynamic, 1);
  for (let resourceIndex = 1; resourceIndex <= 3; resourceIndex += 1) {
    assert.match(
      fs.readFileSync(path.join(boundedCoverageRoot, `bounded_${resourceIndex}`, "fxmanifest.lua"), "utf8"),
      /wails_shared_integration '6'/,
    );
  }
  const overBudgetCoverage = boundedResult.coverage.resources.find((entry) => entry.name === "bounded_4");
  assert.equal(overBudgetCoverage.status, "instrumented");
  assert.equal(overBudgetCoverage.truncated, true);
  assert.equal(overBudgetCoverage.outgoing.length, 32);
  assert.deepEqual(overBudgetCoverage.handlers, []);
  assert.equal(overBudgetCoverage.rpcOutgoing.length, 64);
  assert.equal(overBudgetCoverage.rpcHandlers.length, 64,
    "the reserved RPC catalog must not be starved by earlier generic event records");
  assert.match(
    fs.readFileSync(path.join(boundedCoverageRoot, "bounded_4", "fxmanifest.lua"), "utf8"),
    /wails_shared_integration '6'/,
    "a resource outside the exact callsite budget must retain its runtime bridge",
  );
  assert.equal(
    boundedResult.coverage.resources.find((entry) => entry.name === "dynamic_route").status,
    "instrumented",
  );
  assert.match(fs.readFileSync(path.join(dynamicPath, "fxmanifest.lua"), "utf8"), /client_script '@Wails\/stuff\/shared\/shared\.lua'/,
    "a dynamic route must keep the runtime bridge without creating a server lane");
  const boundedReordered = runInstaller([...boundedResources].reverse());
  assert.equal(boundedReordered.coverage.fingerprint, boundedResult.coverage.fingerprint,
    "coverage budgeting and fingerprints must not depend on Cfx resource enumeration order");
  assert.deepEqual(
    boundedReordered.coverage.resources.map((entry) => [entry.name, entry.truncated,
      entry.outgoing.length, entry.handlers.length, entry.rpcOutgoing.length, entry.rpcHandlers.length]),
    boundedResult.coverage.resources.map((entry) => [entry.name, entry.truncated,
      entry.outgoing.length, entry.handlers.length, entry.rpcOutgoing.length, entry.rpcHandlers.length]),
  );
} finally {
  fs.rmSync(boundedCoverageRoot, { recursive: true, force: true });
}

const externalPlanRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-external-plan-"));
try {
  fs.writeFileSync(path.join(externalPlanRoot, "fxmanifest.lua"),
    "client_script '@es_extended/**/*.lua'\n");
  const externalPlan = runInstaller([{
    name: "external_plan",
    path: externalPlanRoot,
    manifest: "fxmanifest.lua",
    hasLua: true,
    hasJs: false,
    ignore: false,
    scripts: { client: ["@es_extended/**/*.lua"], server: [], shared: [] },
  }]);
  const entry = externalPlan.coverage.resources[0];
  assert.equal(entry.status, "instrumented");
  assert.ok(entry.dynamicOutgoing > 0);
  const manifest = fs.readFileSync(path.join(externalPlanRoot, "fxmanifest.lua"), "utf8");
  assert.match(manifest, /client_script '@Wails\/stuff\/shared\/shared\.lua'/);
  assert.doesNotMatch(manifest, /server_script '@Wails\/stuff\/shared\/shared\.lua'/);
} finally {
  fs.rmSync(externalPlanRoot, { recursive: true, force: true });
}

const autoLoaderFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-auto-clientloader-"));
try {
  const genericPath = path.join(autoLoaderFixtureRoot, "generic");
  const corePath = path.join(autoLoaderFixtureRoot, "core");
  const foreignPath = path.join(autoLoaderFixtureRoot, "foreign");
  const driftPath = path.join(autoLoaderFixtureRoot, "drift");
  const monitorPath = path.join(autoLoaderFixtureRoot, "monitor");
  const spawnmanagerPath = path.join(autoLoaderFixtureRoot, "spawnmanager");
  const conditionalPath = path.join(autoLoaderFixtureRoot, "conditional");
  const stateJsPath = path.join(autoLoaderFixtureRoot, "state-js");
  for (const resourcePath of [
    genericPath, corePath, foreignPath, driftPath, monitorPath, spawnmanagerPath,
    conditionalPath, stateJsPath,
  ]) {
    fs.mkdirSync(resourcePath, { recursive: true });
  }

  fs.mkdirSync(path.join(genericPath, "client"));
  fs.mkdirSync(path.join(genericPath, "shared"));
  fs.writeFileSync(path.join(genericPath, "client", "a.lua"), "print('a')\n");
  fs.writeFileSync(path.join(genericPath, "client", "b.lua"), "print('b')\n");
  fs.writeFileSync(path.join(genericPath, "shared", "config.lua"), "Config = {}\n");
  fs.writeFileSync(path.join(genericPath, "client.js"), "console.log('js');\n");
  const genericOriginal = [
    "fx_version 'cerulean'",
    "shared_scripts {",
    "    '@qb-core/shared/locale.lua',",
    "    'shared/config.lua',",
    "}",
    "client_scripts {",
    "    '@PolyZone/client.lua',",
    "    'client/*.lua',",
    "    '@PolyZone/BoxZone.lua',",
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

  fs.writeFileSync(path.join(conditionalPath, "client.js"), "console.log('inactive');\n");
  fs.writeFileSync(path.join(conditionalPath, "server.lua"), "print('server')\n");
  fs.writeFileSync(path.join(conditionalPath, "fxmanifest.lua"), [
    "fx_version 'cerulean'",
    "if false then",
    "    client_script 'client.js'",
    "end",
    "server_script 'server.lua'",
    "",
  ].join("\n"));

  fs.writeFileSync(path.join(stateJsPath, "client.lua"), "print('client')\n");
  fs.writeFileSync(path.join(stateJsPath, "loader.lua"), "print('loader')\n");
  fs.writeFileSync(path.join(stateJsPath, "loader.js"), "console.log('loader');\n");
  const stateJsOriginal = [
    "fx_version 'cerulean'",
    "shared_script 'loader.lua'",
    "shared_script 'loader.js'",
    "clientloader 'client.lua'",
    "",
  ].join("\n");
  const stateJsPreviouslyInstalled = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '3'",
    "client_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "-- Wails auto clientloader (managed)",
    "wails_auto_clientloader '1'",
    "shared_script '@Wails/stuff/clientloader/clientloader.lua'",
    "clientloader 'client.lua'",
    "-- /Wails auto clientloader",
    "fx_version 'cerulean'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(stateJsPath, "fxmanifest.lua"), stateJsPreviouslyInstalled);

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
  fs.writeFileSync(path.join(stateJsPath, ".wails-clientloader-state.json"), JSON.stringify({
    version: 1,
    manifest: "fxmanifest.lua",
    originalBase64: Buffer.from(stateJsOriginal, "utf8").toString("base64"),
    originalSha256: sha256(stateJsOriginal),
    installedSha256: sha256(stateJsPreviouslyInstalled),
    previousSha256: sha256(stateJsOriginal),
  }));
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
    scripts: {
      client: ["@PolyZone/client.lua", "client/*.lua", "@PolyZone/BoxZone.lua", "client.js"],
      server: [],
      shared: ["@qb-core/shared/locale.lua", "shared/config.lua"],
    },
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
  const conditionalResource = {
    name: "conditional", path: conditionalPath, manifest: "fxmanifest.lua",
    hasLua: true, hasJs: false, ignore: false,
    scripts: { client: [], server: ["server.lua"], shared: [] },
    clientloader: { entries: [] },
  };
  const stateJsResource = {
    name: "state-js", path: stateJsPath, manifest: "fxmanifest.lua",
    hasLua: true, hasJs: false, ignore: false,
    scripts: {
      client: ["client.lua"],
      server: [],
      shared: [
        "@Wails/stuff/shared/shared.lua",
        "@Wails/stuff/clientloader/clientloader.lua",
      ],
    },
    clientloader: { entries: ["client.lua"] },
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

  const conditionalInstall = runInstaller([conditionalResource], [], "install", false);
  assert.deepEqual(conditionalInstall.errors, []);
  const conditionalCoverage = conditionalInstall.coverage.resources[0];
  assert.equal(conditionalCoverage.clientJs, false,
    "inactive manifest branches must not create a client JS whitelist lane");
  assert.equal(conditionalCoverage.serverLua, true);
  assert.equal(conditionalCoverage.js, false);
  const conditionalManifest = fs.readFileSync(path.join(conditionalPath, "fxmanifest.lua"), "utf8");
  assert.doesNotMatch(conditionalManifest, /client_script '@Wails\/stuff\/shared\/shared\.js'/);
  assert.match(conditionalManifest, /server_script '@Wails\/stuff\/shared\/shared\.lua'/);

  const stateJsRestore = runInstaller([stateJsResource], [], "install", true);
  assert.deepEqual(stateJsRestore.errors, []);
  assert.equal(stateJsRestore.clientLoader.restored, 1);
  const stateJsCoverage = stateJsRestore.coverage.resources[0];
  assert.deepEqual({
    lua: stateJsCoverage.lua,
    js: stateJsCoverage.js,
    clientLua: stateJsCoverage.clientLua,
    clientJs: stateJsCoverage.clientJs,
    serverLua: stateJsCoverage.serverLua,
    serverJs: stateJsCoverage.serverJs,
  }, {
    lua: true, js: true, clientLua: true, clientJs: true, serverLua: true, serverJs: true,
  }, "a verified loader-state restore must publish every base-manifest runtime lane consistently");
  const stateJsRestoredManifest = fs.readFileSync(path.join(stateJsPath, "fxmanifest.lua"), "utf8");
  assert.match(stateJsRestoredManifest, /client_script '@Wails\/stuff\/shared\/shared\.js'/);
  assert.match(stateJsRestoredManifest, /server_script '@Wails\/stuff\/shared\/shared\.js'/);
  assert.ok(!fs.existsSync(path.join(stateJsPath, ".wails-clientloader-state.json")));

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
  assert.equal(spawnmanagerRestore.updated, 1);
  assert.equal(spawnmanagerRestore.coverage.resources[0]?.status, "instrumented");
  const spawnmanagerRestoredManifest = fs.readFileSync(path.join(spawnmanagerPath, "fxmanifest.lua"), "utf8");
  assert.match(spawnmanagerRestoredManifest, /wails_shared_integration '6'/);
  assert.match(spawnmanagerRestoredManifest, /dependency 'Wails'/);
  assert.match(spawnmanagerRestoredManifest, /client_script '@Wails\/stuff\/shared\/shared\.lua'/);
  assert.match(spawnmanagerRestoredManifest, /client_script 'spawnmanager\.lua'/);
  assert.doesNotMatch(spawnmanagerRestoredManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/,
    "spawnmanager must keep native script ownership while retaining shared whitelist coverage");
  assert.ok(!fs.existsSync(path.join(spawnmanagerPath, ".wails-clientloader-state.json")),
    "the obsolete spawnmanager loader state must be removed after restoring its Cfx script");

  for (const bootstrapResourceName of [
    "mapmanager", "spawnmanager", "basic-gamemode", "fivem", "hardcap", "sessionmanager",
    "chat", "baseevents", "rconlog", "runcode",
  ]) {
    fs.writeFileSync(path.join(spawnmanagerPath, "fxmanifest.lua"), spawnmanagerOriginal);
    const bootstrapResult = runInstaller([{
      ...spawnmanagerResource,
      name: bootstrapResourceName,
    }], [], "install", true);
    assert.deepEqual(bootstrapResult.errors, []);
    assert.equal(bootstrapResult.coverage.resources[0]?.status, "instrumented");
    const bootstrapManifest = fs.readFileSync(path.join(spawnmanagerPath, "fxmanifest.lua"), "utf8");
    assert.match(bootstrapManifest, /wails_shared_integration '6'/,
      `${bootstrapResourceName} must retain shared whitelist coverage`);
    assert.match(bootstrapManifest, /client_script '@Wails\/stuff\/shared\/shared\.lua'/);
    assert.doesNotMatch(bootstrapManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/,
      `${bootstrapResourceName} must retain native client-script ownership`);
  }

  const genericInstall = runInstaller([genericResource], [], "install", true);
  assert.deepEqual(genericInstall.errors, []);
  assert.equal(genericInstall.clientLoader.installed, 1);
  const genericInstalledManifest = fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8");
  assert.match(genericInstalledManifest, /wails_auto_clientloader '1'/);
  assert.doesNotMatch(genericInstalledManifest, /wails_clientloader_compat/);
  assert.match(genericInstalledManifest, /client_script '@Wails\/stuff\/clientloader\/clientloader\.lua'/);
  const genericLoaderBlock = genericInstalledManifest.match(
    /clientloader \{([\s\S]*?)\}\s*-- \/Wails auto clientloader/,
  );
  assert.ok(genericLoaderBlock);
  assert.deepEqual(
    [...genericLoaderBlock[1].matchAll(/'([^']+)'/g)].map((match) => match[1]),
    [
      '@qb-core/shared/locale.lua',
      'shared/config.lua',
      '@PolyZone/client.lua',
      'client/a.lua',
      'client/b.lua',
      '@PolyZone/BoxZone.lua',
    ],
    "shared, external and local Lua must keep their original manifest order in one payload",
  );
  assert.match(genericInstalledManifest, /server_script '@qb-core\/shared\/locale\.lua'/);
  assert.match(genericInstalledManifest, /server_script 'shared\/config\.lua'/);
  assert.doesNotMatch(genericInstalledManifest, /(?:client|shared)_scripts?[^\n]*@PolyZone/);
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
  assert.doesNotMatch(coreManifest, /wails_clientloader_compat/);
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
  // The currently running VM still exposes the old Wails-managed metadata here: the original
  // resource-owned shared loader exists only in the persisted base manifest until the full
  // restart. The installer must derive that restored server lane now, not on a second boot.
  const coreUpgrade = runInstaller([{
    ...coreResource,
    scripts: {
      client: ["scripts/client/main.lua"],
      server: [],
      shared: [
        "@Wails/stuff/shared/shared.lua",
        "@Wails/stuff/clientloader/clientloader.lua",
      ],
    },
  }], [], "install", true);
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

  const markerFourDriftManifest = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '4'",
    "client_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "fx_version 'cerulean'",
    "client_script 'client.lua'",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(driftPath, "fxmanifest.lua"), markerFourDriftManifest);
  const driftInstall = runInstaller([driftResource], [], "install", true);
  assert.deepEqual(driftInstall.errors, []);
  assert.equal(driftInstall.updated, 1,
    "marker 4 must add the explicit Wails dependency and force every target VM to reload");
  const driftManifestPath = path.join(driftPath, "fxmanifest.lua");
  const upgradedDriftManifest = fs.readFileSync(driftManifestPath, "utf8");
  assert.match(upgradedDriftManifest, /wails_shared_integration '6'/);
  assert.match(upgradedDriftManifest, /dependency 'Wails'/);
  assert.doesNotMatch(upgradedDriftManifest, /wails_shared_integration '4'/);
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
