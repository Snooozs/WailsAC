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
// Normalised for the same reason test-legacy-detection-coverage.mjs documents: several assertions
// below look up multi-line literals containing a \n escape, and on a CRLF working copy (git
// autocrlf on Windows) every one of those becomes a silent -1 that fails as if the resource had
// regressed. Neither string is ever hashed or measured, so this only affects the lookups.
const sharedJs = fs.readFileSync(sharedJsPath, "utf8").replace(/\r\n?/g, "\n");
const sharedLua = fs.readFileSync(sharedLuaPath, "utf8").replace(/\r\n?/g, "\n");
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
const clientLua = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "client", "client.lua"), "utf8").replace(/\r\n?/g, "\n");
const serverLua = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "server", "server.lua"), "utf8");

luaparse.parse(sharedLua, { luaVersion: "5.3" });
luaparse.parse(clientloaderLua, { luaVersion: "5.3" });
assert.match(clientloaderLua, /if IsDuplicityVersion\(\) then return end/);
// The stub is shipped readable in every managed resource, so it carries no protocol at all: it only
// pulls its own finished payload from Wails' exports and runs it.
assert.match(clientloaderLua, /exports\.Wails:ClientLoaderPoll\(\)/);
assert.match(clientloaderLua, /exports\.Wails:ClientLoaderDone\(\)/);
assert.match(clientloaderLua, /GetInvokingResource\(\) == 'Wails'/);
assert.doesNotMatch(clientloaderLua, /TriggerServerEvent|RegisterNetEvent|__wails_clientloader|deliveryToken|checksum|hash/i);
assert.doesNotMatch(clientloaderLua, /GetNumResourceMetadata|DropPlayer|\bLPH_[A-Z_]+\b/);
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
assert.match(sharedLua, /local observationDetailKey = function\(nativeName, detail\)/);
assert.match(sharedLua, /previous\.detail == detailKey/);
assert.match(sharedLua, /RegisterInstalledEventBridge/);
// The Lua route no longer asks a policy whether a client event was legitimate: it is tokenized, so
// the plaintext name is a honeypot and the real traffic arrives on convertEvent(name) with a
// single-use routing signature. The JS instrumentation is NOT tokenized and still uses the old
// route policy, so that export stays live.
assert.doesNotMatch(sharedLua, /ConsumeInstalledServerEvent/);
assert.match(sharedJs, /ConsumeInstalledServerEvent/);
assert.match(sharedLua, /local function convertEvent/);
assert.match(sharedLua, /local function generateSubstitution/);
assert.match(
  sharedLua,
  /if eventTokenizationReady\(\) and tokenizedDispatchers\[eventName\] ~= nil then[\s\S]{0,80}?reportEventViolation\(sender, 'plaintext_route', eventName\)/,
  "an arrival on the plaintext name is only an attack once both sides hold the seed",
);
assert.match(sharedLua, /reportEventViolation\(sender, 'signature_missing', eventName\)/);
assert.match(sharedLua, /reportEventViolation\(sender, 'signature_malformed', eventName\)/);
assert.match(sharedLua, /reportEventViolation\(sender, 'signature_replayed', eventName\)/);
assert.match(
  sharedLua,
  /math\.abs\(originalGetGameTimer\(\) - stampNumber\) > 10000 then(?:(?!reportEventViolation|\bend\b)[\s\S]){0,400}?return nil/,
  "a late packet is ordinary network behaviour: dropped without a violation report (a devlog diagnostic is not evidence)",
);
assert.match(
  sharedLua,
  /math\.abs\(originalGetGameTimer\(\) - stampNumber\) > 10000 then\s*dropDiagnostics\.report\('signature-stale'/,
  "a stale-signature drop must be visible in the devlog, not silent",
);
assert.match(
  sharedLua,
  /local key = sender \.\. ':' \.\. #eventName \.\. ':' \.\. eventName \.\. signature\s*\n\s*if routingSignatures\[key\] ~= nil then return false end/,
  "routing signatures must be single-use (one flat ledger, injective key; see test-shared-hot-paths.mjs)",
);
assert.match(sharedLua,
  /wailsRuntimeExportsReady[\s\S]*if not wailsRuntimeExportsReady then return false end[\s\S]*IsInstalledEventIgnored/,
  "Lua manifest initialization must not resolve Wails exports before the Wails lifecycle is ready");
assert.match(sharedLua, /networkEvents\[eventName\] == true/);
assert.match(sharedLua, /clientNetworkEvents\[eventName\] == true/);
assert.match(sharedLua, /originalRawget\(_G, 'source'\) ~= 65535/);
assert.match(sharedLua, /localEventDispatchActive\[eventName\] = true/);
assert.doesNotMatch(sharedLua, /^\s*Trigger(?:LatentServer|Server)?EventInternal\s*=/m);
assert.doesNotMatch(sharedLua, /validatedDispatchTick/);
assert.match(sharedLua, /local dispatchProtectedEvent = function\(eventName, \.\.\.\)/);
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
  "txAdmin monitor must stay out of the Auto Clientloader and the event/observation integration");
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
  "chat", "baseevents", "rconlog", "runcode",
]) {
  assert.ok(autoClientLoaderIgnoredResourcesBlock.includes(`"${nativeOrderResource}"`),
    `${nativeOrderResource} must retain its native client-script order`);
}
// Framework cores are no longer excluded by name. They are excluded by the derived rule below, so
// the same protection covers ox_lib, oxmysql and any future shim provider without a list to keep.
assert.ok(!autoClientLoaderIgnoredResourcesBlock.includes('"es_extended"'),
  "es_extended must not be excluded by name any more");
assert.match(sharedJs, /const crossReferencedResources = new Set\(\);/,
  "the installer must derive shim providers from @-references across all manifests");
assert.match(sharedJs, /&& !clientLoaderBlacklist\.has\(normalizedName\)/,
  "the owner's blacklist must gate Auto Clientloader conversion");
assert.match(sharedLua, /local isCfxLocalExportEvent = function\(eventName\)/);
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
  /AUTO_CLIENTLOADER_IGNORED_RESOURCES = new Set\(\[[\s\S]*\.\.\.HARD_IGNORED_RESOURCES/,
  "the Auto Clientloader exclusions must still build on the hard-ignored set");
assert.match(sharedJs, /`client_script '\$\{CLIENTLOADER_PATH\}'`/);
assert.doesNotMatch(sharedJs, /function knownCoreClientLoader/);
assert.doesNotMatch(sharedJs, /function buildKnownCoreAutoClientLoader/);
assert.doesNotMatch(sharedJs, /paradise_clientloader_bps/);
assert.match(clientLua, /return 'pending'/);
assert.match(serverLua, /autoClientLoaderBootstraps = \{\}/);
assert.match(serverLua, /sharedInstallerMetadataCount\(name, 'dependency', 'Wails'\)/);
// The managed block no longer declares `dependency 'Wails'` (shared.lua/shared.js wait for Wails at
// runtime); live readiness must not require it, or every upgraded server fails its own check.
assert.match(serverLua, /if markerMatches ~= 1 or markerCount ~= 1\s*\n\s*or clientLua ~= \(entry\.clientLua and 1 or 0\)/);
assert.doesNotMatch(serverLua, /dependencyMatches < 1/);
assert.doesNotMatch(sharedJs, /"dependency 'Wails'"/, "the managed block must not declare a Wails dependency");
// monitor is either untouched or carries exactly the client-only guard block under its own marker.
assert.match(serverLua, /local guarded = markerCount == 1 and guardMatches == 1 and clientLua == 1/);
assert.match(serverLua, /if not \(unguarded or guarded\) or markerMatches ~= 0\s*\n\s*or clientJs ~= 0 or serverLua ~= 0 or serverJs ~= 0\s*\n\s*or sharedLua ~= 0 or sharedJs ~= 0 or clientLoader ~= 0/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.matchesInstalledEventPattern/);
assert.match(serverLua, /function WailsSessionSecurityPrivate\.consumeTrustedMysqlProviderAccess/);
assert.match(serverLua, /wailsIsTrustedMysqlProvider\(invokingResource\)/);
assert.match(serverLua, /AddEventHandler\('onResourceStarting', WailsSessionSecurityPrivate\.resetTrustedMysqlProviderAccess\)/);
assert.match(ingressJs, /registerPrivateExport\('wailsIsTrustedMysqlProvider'/);
assert.match(serverLua, /exports\('IsInstalledEventIgnored'/);
assert.match(serverLua, /entry\.group == rule\.group/);
assert.match(serverLua, /SetVehicleHandlingFloat = \{ detection = 'AntiVehicleModifications'/);
assert.match(sharedLua, /local detail = vehicleStateDetail\(vehicle, value\)[\s\S]*detail\.field = field/);
assert.match(sharedJs, /\.\.\.vehicleStateDetail\(vehicle, value\), field/);
assert.match(
  sharedLua,
  /if target then\s*local detail = nil[\s\S]*observe\(action, nativeName, target, detail\)\s*end/,
  "Lua hooks must resolve optional details only for matched local targets",
);
assert.match(
  sharedJs,
  /if \(matches\) \{\s*let detail;[\s\S]*observe\(action, name, matches, detail\);\s*\}/,
  "JS hooks must resolve optional details only for matched local targets",
);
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
  "exports('IsAutoClientLoaderReady', function(serverId)", autoClientLoaderBrokerStart,
);
assert.ok(autoClientLoaderBrokerStart >= 0 && autoClientLoaderBrokerEnd > autoClientLoaderBrokerStart);
const autoClientLoaderBroker = serverLua.slice(autoClientLoaderBrokerStart, autoClientLoaderBrokerEnd);
assert.doesNotMatch(autoClientLoaderBroker, /TriggerLatentClientEvent/,
  "large loader payloads must not use the unreliable monolithic latent-event path");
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
  // Spliced shared.lua blocks call the Luraph macro; shared.lua's own unobfuscated shim sits at the
  // top of the file, outside any splice. Same line, so error line numbers stay those of the vector.
  source = "LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end " + source;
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

// The bridge consumes only pcall's status and first result. Extra results must not change
// authorization, pending/restart handling or return arity, and must not allocate a packed table.
const luaEventAuthorizerStart = sharedLua.indexOf("local function authorizeInstalledServerEvent(");
const luaEventAuthorizerEnd = sharedLua.indexOf("local generateRoutingSignature", luaEventAuthorizerStart);
assert.ok(luaEventAuthorizerStart >= 0 && luaEventAuthorizerEnd > luaEventAuthorizerStart);
const luaEventAuthorizerResults = runLuaVector(`
  local packCalls, calls, checked = 0, 0, 0
  local originalTablePack = function(...) packCalls = packCalls + 1; return table.pack(...) end
  local originalTableUnpack, originalPcall = table.unpack, pcall
  local installedEventAuthorizer, lastInstalledEventAuthorizerProbeAt
  local rpcName = 'framework:reply'
  local function validEventName(name) return name == 'framework:request' end
  local function installedRpcName(name, ...)
    assert(name == 'framework:request')
    local args = table.pack(...)
    assert(args.n == 1 and args[1] == 'payload')
    return rpcName
  end
  local function acquireInstalledEventAuthorizer() return installedEventAuthorizer end
  ${sharedLua.slice(luaEventAuthorizerStart, luaEventAuthorizerEnd)}
  local caller, args = { file = 'client/main.lua', line = 17 }, table.pack('payload', nil, 7)
  local function verify(expected)
    local actual = table.pack(authorizeInstalledServerEvent('framework:request', caller, args))
    assert(actual.n == expected.n, 'bridge return arity changed')
    for index = 1, actual.n do assert(actual[index] == expected[index], 'bridge result changed') end
    checked = checked + 1
  end
  for _, reply in ipairs({
    table.pack(), table.pack(nil), table.pack(false), table.pack(true), table.pack('pending'),
    table.pack(1), table.pack('true'), table.pack(true, nil, 'tail', nil),
    table.pack(nil, true), table.pack(false, 'pending'), table.pack('pending', false, 'tail'),
  }) do
    installedEventAuthorizer = function(...)
      calls = calls + 1
      assert(select('#', ...) == 4)
      local event, file, line, rpc = ...
      assert(event == 'framework:request' and file == caller.file and line == caller.line)
      assert(rpc == (rpcName or ''))
      return table.unpack(reply, 1, reply.n)
    end
    local retained = installedEventAuthorizer
    lastInstalledEventAuthorizerProbeAt = 99
    rpcName = checked % 2 == 0 and 'framework:reply' or nil
    -- A refusal carries its reason for the drop diagnostic; the caller branches only on 'pending'.
    verify(reply[1] == 'pending' and table.pack(nil, 'pending')
      or reply[1] == true and table.pack(true)
      or table.pack(false, 'bridge-refused'))
    assert(installedEventAuthorizer == retained and lastInstalledEventAuthorizerProbeAt == 99)
  end
  for _, thrown in ipairs({ table.pack('bridge failure'), table.pack(nil), table.pack({}) }) do
    installedEventAuthorizer = function() calls = calls + 1; error(thrown[1], 0) end
    lastInstalledEventAuthorizerProbeAt = 99
    verify(table.pack(nil, 'pending'))
    assert(installedEventAuthorizer == nil and lastInstalledEventAuthorizerProbeAt == nil,
      'failed bridge must invalidate both cached authorizer and retry timestamp')
  end
  verify(table.pack(nil, 'pending')) -- Unavailable bridge stays on the pending bootstrap route.
  installedEventAuthorizer = function() calls = calls + 1; return true, nil, 'ignored' end
  verify(table.pack(true)) -- A replacement bridge must be usable after failure.
  local beforeInvalid = calls
  rpcName = false
  verify(table.pack(false, 'invalid-callback-name'))
  assert(authorizeInstalledServerEvent('invalid', caller, args) == false)
  rpcName = nil
  assert(authorizeInstalledServerEvent('framework:request', nil, args) == false)
  assert(calls == beforeInvalid, 'invalid requests must never call the bridge')
  return checked, calls, packCalls
`, 3);
assert.deepEqual(luaEventAuthorizerResults, [17, 15, 0]);

// RPC classification needs only arg 1; the real send wrappers must still preserve every argument.
const rpcSource = sharedLua.replace(/\r\n/g, "\n");
function rpcBlock(start, end) {
  const first = rpcSource.indexOf(start);
  const last = rpcSource.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return rpcSource.slice(first, last);
}
const rpcValidator = rpcBlock("local eventNameMemo = { records = {}, count = 0 }", "\nlocal ignoredEventExact = {");
const ignoredEventTables = rpcBlock('local ignoredEventExact = {', '\nlocal trustedOxCallbackProtocol = originalStringLower(currentResourceName or \'\') == \'ox_lib\'');
const rpcHelper = rpcBlock("local function installedRpcName(", "\nif isServer then");
const rpcDispatch = rpcBlock("    local function authorizeInstalledServerEvent(", "\n    local routingSequence = math.random(1000, 9999)");
// Starts at the virtualized send halves the pass-through wrappers tail-call (2026-10-02).
const rpcWrappers = rpcBlock("    local function sendManagedServerEvent(eventName, ...)", "\nend\n\nlocal persistentObservationNatives");
assert.doesNotMatch(rpcSource, /\boriginalSelect\b/);
assert.match(rpcHelper, /installedRpcName\(eventName, name\)/);
assert.match(rpcDispatch, /installedRpcName\(eventName, packedArgs\[1\]\)/);
const oldRpcHelper = rpcHelper.replace("installedRpcName(eventName, name)", "installedRpcName(eventName, ...)")
  .replace("    if originalType(name)", "    local name = originalSelect(1, ...)\n    if originalType(name)");
const oldRpcDispatch = rpcDispatch.replace("installedRpcName(eventName, packedArgs[1])",
  "installedRpcName(eventName, originalTableUnpack(packedArgs, 1, packedArgs.n))");
const rpcProjectionResults = runLuaVector(`
  local originalType, originalStringLower, originalStringFind = type, string.lower, string.find
  local originalStringSub = string.sub
  local originalPcall, originalError = pcall, error
  ${rpcValidator}
  ${ignoredEventTables}
  local function build(helperVersion)
    return function(event, payload, latent, tokenized, mode)
      local originalTableUnpack, originalSelect, originalTablePack
      local unpackCalls, selectCalls, bridgeCalls, sends, probes, packs = 0, 0, 0, 0, 0, {}
      originalTableUnpack = function(...) unpackCalls = unpackCalls + 1; return table.unpack(...) end
      originalSelect = function(...) selectCalls = selectCalls + 1; return select(...) end
      originalTablePack = function(...) local t = table.pack(...); packs[#packs + 1] = t; return t end
      local caller = { file = 'client/main.lua', line = 17 }
      local expectedRpc = event.rpc and payload.valid and payload.args[1] or ''
      local bridge = function(...)
        bridgeCalls = bridgeCalls + 1
        local args = table.pack(...)
        assert(args.n == 4 and args[1] == event.name and args[2] == caller.file
          and args[3] == caller.line and args[4] == expectedRpc, 'exact bridge arguments')
        if mode == 'error' then error('stale bridge', 0) end
        if mode == 'deny' then return false, true end
        if mode == 'pending' then return 'pending', false end
        return true, nil, false
      end
      local installedEventAuthorizer = mode ~= 'missing' and bridge or nil
      local lastInstalledEventAuthorizerProbeAt = 99
      local function acquireInstalledEventAuthorizer() probes = probes + 1; return installedEventAuthorizer end
      local function rawSend(...)
        sends = sends + 1
        local args, prefix = table.pack(...), 1
        assert(args[1] == (tokenized and 'token:' .. event.name or event.name), 'routing name')
        if latent then prefix = prefix + 1; assert(args[prefix] == 12345, 'latent bps') end
        if tokenized then prefix = prefix + 1; assert(args[prefix] == 'signature', 'routing signature') end
        assert(args.n == prefix + payload.args.n, 'all event arguments, including trailing nils')
        for i = 1, payload.args.n do assert(args[prefix + i] == payload.args[i], 'event argument identity') end
        if mode == 'send-error' then error('native send failed', 0) end
        return nil, false, 'tail', nil
      end
      local originalTriggerServerEvent, originalTriggerLatentServerEvent = rawSend, rawSend
      local wailsRuntimeExportsReady = true
      local function wailsRuntimeBootstrapPending() return false end
      local function isIgnoredEvent() return false end
      local function managedCallerInfo() return caller end
      local function refreshEventSubstitution() end
      local function eventTokenizationReady() return tokenized end
      local function convertEvent(name) return 'token:' .. name end
      -- Diagnostics only: recorded so the vector can assert they never decide anything.
      local dropReports = {}
      local dropDiagnostics = {
        report = function(kind, eventName, detail) dropReports[#dropReports + 1] = { kind, eventName, detail } end,
        notReady = function() end,
      }
      local TriggerServerEvent, TriggerLatentServerEvent
      if helperVersion == 'old' then
        ${oldRpcHelper}
        ${oldRpcDispatch}
        generateRoutingSignature = function() return 'signature' end
        ${rpcWrappers}
      else
        ${rpcHelper}
        ${rpcDispatch}
        generateRoutingSignature = function() return 'signature' end
        ${rpcWrappers}
      end
      local result
      if latent then
        result = table.pack(pcall(TriggerLatentServerEvent, event.name, 12345,
          table.unpack(payload.args, 1, payload.args.n)))
      else
        result = table.pack(pcall(TriggerServerEvent, event.name, table.unpack(payload.args, 1, payload.args.n)))
      end
      assert(packs[1] ~= payload.args and getmetatable(packs[1]) == nil and packs[1].n == payload.args.n)
      for i = 1, payload.args.n do assert(packs[1][i] == payload.args[i], 'fresh private packed arguments') end
      local valid = event.valid and (not event.rpc or payload.valid)
      local sent = valid and mode ~= 'deny'
      assert(probes == (valid and 1 or 0) and bridgeCalls == (valid and mode ~= 'missing' and 1 or 0))
      assert(sends == (sent and 1 or 0))
      -- Every refusal of a valid event is visible in the devlog; a sent event never is.
      if helperVersion == 'new' then
        assert(#dropReports == (sent and 0 or 1), 'drop diagnostic count')
        if #dropReports == 1 then
          local expectedReason = not event.valid and 'invalid-name'
            or not valid and 'invalid-callback-name' or 'bridge-refused'
          assert(dropReports[1][1] == 'server-event-dropped' and dropReports[1][3] == expectedReason,
            'drop diagnostic reason')
        end
      end
      assert(unpackCalls == (sent and (mode == 'send-error' and 1 or 2) or 0)
        + (helperVersion == 'old' and event.valid and 1 or 0), 'unpack only the actual event and its returns')
      assert(selectCalls == (helperVersion == 'old' and event.valid and event.rpc and 1 or 0))
      if valid and mode == 'error' then
        assert(installedEventAuthorizer == nil and lastInstalledEventAuthorizerProbeAt == nil)
      else
        assert(installedEventAuthorizer == (mode ~= 'missing' and bridge or nil)
          and lastInstalledEventAuthorizerProbeAt == 99)
      end
      if sent and mode == 'send-error' then
        assert(result.n == 2 and result[1] == false and result[2] == 'native send failed')
      elseif sent then
        assert(result.n == 5 and result[1] == true and result[2] == nil
          and result[3] == false and result[4] == 'tail' and result[5] == nil)
      else
        assert(result.n == 2 and result[1] == true and result[2] == nil)
      end
      return table.concat({ bridgeCalls, sends, probes, result.n, tostring(result[1]), tostring(result[2]) }, '|')
    end
  end
  local old, new = build('old'), build('new')
  local payloads = {
    { args = table.pack(), valid = false }, { args = table.pack(nil, 'later', nil), valid = false },
    { args = table.pack(false, 'later'), valid = false }, { args = table.pack(42), valid = false },
    { args = table.pack({}), valid = false }, { args = table.pack(''), valid = false },
    { args = table.pack('x'), valid = true }, { args = table.pack('rpc', nil, false, {}, nil), valid = true },
    { args = table.pack(string.rep('x', 160)), valid = true },
    { args = table.pack(string.rep('x', 161)), valid = false },
    { args = table.pack('a' .. string.char(0) .. 'b'), valid = false },
    { args = table.pack('a' .. string.char(10) .. 'b'), valid = false },
    { args = table.pack('a' .. string.char(13) .. 'b'), valid = false },
  }
  local many = { 'rpc' }; for i = 2, 512 do if i % 3 ~= 0 then many[i] = i end end
  payloads[#payloads + 1] = { args = table.pack(table.unpack(many, 1, 513)), valid = true }
  local events = {
    { name = 'esx:triggerServerCallback', rpc = true, valid = true },
    { name = 'QBCORE:SERVER:TRIGGERCALLBACK', rpc = true, valid = true },
    { name = 'ox_lib:validateCallback', rpc = true, valid = true },
    { name = 'ordinary:event', valid = true }, { name = string.rep('x', 160), valid = true },
    { name = string.rep('x', 161), valid = false }, { name = '', valid = false },
    { name = 'bad' .. string.char(0), valid = false }, { name = false, valid = false }, { valid = false },
  }
  local cases = 0
  for _, event in ipairs(events) do for _, payload in ipairs(payloads) do
    for _, latent in ipairs({ false, true }) do for _, tokenized in ipairs({ false, true }) do
      for _, mode in ipairs({ 'allow', 'deny', 'pending', 'error', 'missing', 'send-error' }) do
        assert(new(event, payload, latent, tokenized, mode) == old(event, payload, latent, tokenized, mode))
        cases = cases + 1
      end
    end end
  end end
  return cases
`, 1);
assert.deepEqual(rpcProjectionResults, [3360]);

// The Auto Clientloader protocol runs in Wails' client chunk; the stub in each target resource only
// pulls and runs its payload. Run BOTH shipped halves together in one real Lua VM against a
// simulated broker: out-of-order and duplicate chunks, bootstrap handshake, exactly-once execution,
// success report, and that a resource only ever gets its own payload.
function eolOf(text) { return text.includes("\r\n") ? "\r\n" : "\n"; }
const clientloaderTransferBlock = clientLua.slice(
  clientLua.indexOf("do\n    local CL = {"),
  clientLua.indexOf("local NATIVE_WATCH_LIST = {"),
);
assert.ok(clientloaderTransferBlock.length > 1000, "the client-side clientloader block must be locatable");
// Every Wails client export goes through one helper that registers the export event on the
// private bridge. Cfx's exports() uses the sealed public AddEventHandler and silently never exists.
const exportHelperStart = clientLua.indexOf("Trusted.registerInstalledActionExport = function(name, fn)");
assert.ok(exportHelperStart > 0, "the private export helper must exist");
// The terminator is "\r\nend" in a CRLF checkout (core.autocrlf), not a fixed four characters.
const exportHelperEnd = eolOf(clientLua) + "end";
const exportHelper = clientLua.slice(
  exportHelperStart,
  clientLua.indexOf(exportHelperEnd, exportHelperStart) + exportHelperEnd.length,
);
assert.match(exportHelper, /internalAddEventHandler\('__cfx_export_Wails_' \.\. name/);
assert.doesNotMatch(clientLua, /nativeSnapshot\.exports\s*\n/, "nativeSnapshot.exports must not register anything");
assert.doesNotMatch(clientLua, /registerInstalledActionExport = nativeSnapshot\.exports/);
assert.match(clientloaderTransferBlock, /Trusted\.registerInstalledActionExport\('ClientLoaderPoll'/);

const serverBase64Block = serverLua.slice(
  serverLua.indexOf("WailsSessionSecurityPrivate.base64Alphabet ="),
  serverLua.indexOf("WailsSessionSecurityPrivate.prepareAutoClientLoaderPayload = function"),
);
assert.ok(serverBase64Block.includes("base64Encode"), "the server base64 encoder must be locatable");

// Every byte value, every tail length and malformed input: the shipped encoder and decoder agree
// exactly and a malformed chunk is rejected whole, never partially decoded.
{
  const [roundTrips] = runLuaVector(`
    local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
    local WailsSessionSecurityPrivate = {}
    ${serverBase64Block}
    local Trusted = { string = string, table = table, math = math }
    local CL = {}
    ${clientloaderTransferBlock.slice(clientloaderTransferBlock.indexOf('    CL.base64Values = {}'), clientloaderTransferBlock.indexOf('    function CL.validResourceName(value)'))}
    local encode, decode = WailsSessionSecurityPrivate.base64Encode, CL.base64Decode
    local all = {}
    for byte = 0, 255 do all[#all + 1] = string.char(byte) end
    all = table.concat(all)
    local cases = 0
    for length = 0, 70 do
      local sample = (all .. all):sub(1 + length, length * 2)
      assert(decode(encode(sample)) == sample, 'round trip failed at length ' .. length)
      cases = cases + 1
    end
    assert(decode(encode(all .. string.rep('\\255\\0', 40000))) == all .. string.rep('\\255\\0', 40000))
    for _, bad in ipairs({ 'A', 'AB=', 'A===', 'AB=C', '====', 'AB\\0D', 'AB*D', 'QQ==QQ==' }) do
      assert(decode(bad) == nil, 'malformed input must be rejected: ' .. bad)
      cases = cases + 1
    end
    return cases
  `, 1);
  assert.equal(roundTrips, 79);
}

const clientloaderRuntime = (scenario) => runLuaVector(`
  local scenario = '${scenario}'
  local timer, invoking, stubInvoking = 0, nil, nil
  local wailsHandlers, wailsExports, coroutines, stubEvents = {}, {}, {}, {}
  local counts = { requests = 0, chunkAcks = 0, bootstraps = 0, successes = 0, failures = 0 }
  local progressLines = {}
  local failureReason, lastSuccessAt, successOrder, succeeded = '', -1, {}, {}
  executionOrder = {}
  local managed = { generic = true }
  if scenario == 'ordered' or scenario == 'blocked' then managed.zeta = true; managed.alpha = true end
  local requestOrder, requested = {}, {}
  local function payloadFor(resource)
    return '--' .. string.rep('x', 70000)
      .. '\\nclientloaderExecuted = (clientloaderExecuted or 0) + 1\\n'
      .. 'executionOrder[#executionOrder + 1] = "' .. resource .. '"\\n'
  end
  local token = 'abcdef0123456789abcdef0123456789'
  local function djb2(value)
    local hash = 5381
    for index = 1, #value do hash = ((hash * 33) + string.byte(value, index)) % 0xFFFFFFFF end
    return hash
  end
  -- Honours Wait durations, so a stub that is not woken really waits for its fallback poll.
  local function spawn(fn) coroutines[#coroutines + 1] = { co = coroutine.create(fn), wakeAt = 0 } end
  local function emitStubEvent(name, ...)
    for _, callback in ipairs(stubEvents[name] or {}) do
      stubInvoking = 'Wails'
      callback(...)
      stubInvoking = nil
    end
  end

  -- Wails client chunk environment (only what the transfer block touches).
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local Trusted = {
    type = type, pairs = pairs, pcall = pcall, tostring = tostring,
    string = string, table = table, math = math,
    Citizen = { Wait = function(ms) coroutine.yield(ms) end },
    SignalClientLoaderReady = function(resource)
      emitStubEvent('__cfx_internal:wails:clientloader-ready', resource)
    end,
  }
  local secureControlHandlers = {}
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local WailsSessionSecurityPrivate = {}
  ${serverBase64Block}
  local internalSendNUIMessage = function(message)
    assert(message.resource == nil, 'the toast shows no resource names')
    progressLines[#progressLines + 1] = message.kind
  end
  -- Resolve an export exactly like Cfx's scheduler.lua: trigger __cfx_export_<res>_<name> with a
  -- setter and use whatever the handler hands back. No handler = "No such export".
  local function resolveExport(exportName)
    local handler = wailsHandlers['__cfx_export_Wails_' .. exportName]
    assert(handler, 'No such export ' .. exportName .. ' in resource Wails')
    local resolved
    handler(function(fn) resolved = fn end)
    assert(type(resolved) == 'function', 'export handler did not hand back a function')
    return resolved
  end
  local protectedDynamicFunctions = {
    GetInvokingResource = function() return invoking end,
    GetResourceMetadata = function(resource, key)
      return key == 'wails_auto_clientloader' and managed[resource] and '1' or nil
    end,
  }
  local function readClientTimer() return timer end
  local function internalRegisterNetEvent() end
  local function internalAddEventHandler(name, callback) wailsHandlers[name] = callback end
  local threadRuntime = { create = spawn }
  ${exportHelper}
  local function chunkEntry(resource, chunkIndex)
    local payloadCode = payloadFor(resource)
    local chunkData = payloadCode:sub((chunkIndex - 1) * 65536 + 1, chunkIndex * 65536)
    return {
      resource = resource, token = token, fileCount = 1, fileIndex = 1, fileName = 'client/main.lua',
      fileChecksum = djb2(payloadCode), chunkIndex = chunkIndex, chunkCount = 2,
      data = WailsSessionSecurityPrivate.base64Encode(chunkData), chunkChecksum = djb2(chunkData),
    }
  end
  -- Chunks arrive only through the encrypted control channel, base64 on the wire, several per frame.
  local function deliverFrame(entries)
    assert(wailsHandlers['__wails_clientloader:payload-chunk'] == nil, 'no plaintext chunk event')
    assert(secureControlHandlers.clientloader_chunks({ chunks = entries }) == true)
  end
  local function deliverChunk(resource, chunkIndex) deliverFrame({ chunkEntry(resource, chunkIndex) }) end
  local function trustedTriggerServerEvent(name, resource, second)
    if name == '__wails_clientloader:request' then
      if not requested[resource] then
        requested[resource] = true
        requestOrder[#requestOrder + 1] = resource
      end
      wailsHandlers['__wails_clientloader:status'](resource, token)
      if resource == 'generic' then
        counts.requests = counts.requests + 1
        if counts.requests == 1 then
          -- Pipelined server: payloads arrive in any order, ahead of execution.
          deliverChunk(resource, 2); deliverChunk(resource, 2); deliverChunk(resource, 1)
          if scenario == 'ordered' or scenario == 'blocked' then
            deliverFrame({ chunkEntry('alpha', 1), chunkEntry('alpha', 2) })
          end
          if scenario == 'ordered' then deliverFrame({ chunkEntry('zeta', 2), chunkEntry('zeta', 1) }) end
        end
      end
    elseif name == '__wails_clientloader:chunk-ack' then
      -- One event per frame, carrying every chunk that frame acknowledged.
      assert(type(resource) == 'table' and #resource >= 1 and second == nil, 'acks travel as one list per frame')
      counts.chunkAcks = counts.chunkAcks + 1
    elseif name == '__wails_clientloader:bootstrap' then
      counts.bootstraps = counts.bootstraps + 1
      assert(second == token)
      assert(#executionOrder == #successOrder, 'a bootstrap must follow the previous success')
      if scenario ~= 'no-bootstrap-ack' then
        wailsHandlers['__wails_clientloader:bootstrap-ack'](resource, second)
      end
    elseif name == '__wails_clientloader:success' then
      counts.successes = counts.successes + 1
      assert(second == token)
      if not succeeded[resource] then
        succeeded[resource] = true
        successOrder[#successOrder + 1] = resource
        assert(executionOrder[#successOrder] == resource)
      end
      -- FXServer silently drops net events over its rate limit; the client must repeat success.
      if scenario == 'lost-success' and counts.successes == 1 then return end
      wailsHandlers['__wails_clientloader:success-ack'](resource, second)
      lastSuccessAt = timer
    elseif name == '__wails_clientloader:failure' then
      counts.failures = counts.failures + 1
      failureReason = second
    end
  end

  ${clientloaderTransferBlock}

  -- Target resource environment: the shipped stub, with exports resolving through the invoker.
  local function loadStub(resourceName)
    local stubEnv = setmetatable({
      IsDuplicityVersion = function() return false end,
      GetCurrentResourceName = function() return resourceName end,
      GetInvokingResource = function() return stubInvoking end,
      GetGameTimer = function() return timer end,
      AddEventHandler = function(name, callback)
        stubEvents[name] = stubEvents[name] or {}
        table.insert(stubEvents[name], callback)
      end,
      CreateThread = spawn,
      Wait = function(ms) coroutine.yield(ms) end,
      print = function() end,
      TriggerEvent = function(name)
        if name == '__cfx_internal:wails:installed-runtime-probe' then
          emitStubEvent('__cfx_internal:wails:installed-runtime-ready')
        end
      end,
      exports = { Wails = setmetatable({}, { __index = function(_, exportName)
        return function(_, ...)
          invoking = resourceName
          local result = resolveExport(exportName)(...)
          invoking = nil
          return result
        end
      end }) },
    }, { __index = _G })
    assert(load(${JSON.stringify(clientloaderLua)}, '@clientloader.lua', 't', stubEnv))()
  end

  if scenario == 'ordered' or scenario == 'blocked' then
    for _, started in ipairs({ 'zeta', 'alpha', 'generic', 'unmanaged' }) do
      if managed[started] then loadStub(started) end
      wailsHandlers['onClientResourceStart'](started)
    end
  else
    loadStub('generic')
  end

  -- An unmanaged resource must never be served, and must not create transfer state.
  invoking = 'intruder'
  assert(resolveExport('ClientLoaderPoll')() == 'failed')
  invoking = nil

  for _ = 1, 400 do
    for index = 1, #coroutines do
      local thread = coroutines[index]
      if coroutine.status(thread.co) ~= 'dead' and timer >= thread.wakeAt then
        local ok, waitMs = coroutine.resume(thread.co)
        assert(ok, waitMs)
        thread.wakeAt = timer + (tonumber(waitMs) or 0)
      end
    end
    timer = timer + 100
  end
  return counts.requests, counts.chunkAcks, counts.bootstraps, counts.successes, counts.failures,
    clientloaderExecuted or 0, failureReason,
    table.concat(requestOrder, ','), table.concat(progressLines, '|'),
    table.concat(executionOrder, ','), lastSuccessAt
`, 11);

assert.deepEqual(
  clientloaderRuntime("happy").slice(0, 10),
  [1, 3, 1, 1, 0, 1, "", "generic",
    "active|loading", "generic"],
  "out-of-order and duplicate chunks must be acknowledged, reassembled, bootstrapped and executed exactly once",
);
{
  // Requests go out in resource START order (FiveM's dependency order), not hash order, and an
  // unmanaged resource never gets one. Payloads arrive pipelined and in reverse; execution still
  // follows start order, one bootstrap at a time.
  const ordered = clientloaderRuntime("ordered");
  assert.equal(ordered[7], "zeta,alpha,generic");
  assert.equal(ordered[9], "zeta,alpha,generic", "execution must follow start order, not arrival order");
  assert.equal(ordered[5], 3);
  assert.equal(ordered[3], 3);
  assert.equal(
    ordered[8],
    "active|loading",
  );
  // The stubs' fallback poll is 1s; all three finishing well before it proves the ready signal
  // woke each stub the moment its bootstrap was acknowledged.
  assert.ok(ordered[10] >= 0 && ordered[10] < 1000, `three resources took ${ordered[10]}ms`);
}
{
  const [, , , successes, failures, executed] = clientloaderRuntime("lost-success");
  assert.deepEqual([successes, failures, executed], [2, 0, 1],
    "a success lost in the network must be repeated until confirmed, without running the payload again");
}
{
  // A fully received resource never overtakes an earlier one that is still missing.
  const blocked = clientloaderRuntime("blocked");
  assert.deepEqual([blocked[2], blocked[3], blocked[5], blocked[9]], [0, 0, 0, ""]);
  assert.doesNotMatch(blocked[8], /loading/);
}
{
  const [, , bootstraps, successes, failures, executed, reason] = clientloaderRuntime("no-bootstrap-ack");
  assert.ok(bootstraps > 1, "the bootstrap must be retried while no ACK arrives");
  assert.deepEqual(
    [successes, failures, executed, reason],
    [0, 1, 0, "bootstrap_timeout"],
    "a missing bootstrap ACK must fail the delivery without ever running the payload",
  );
}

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

// Full-stack provenance (AntiCodeInjection). Every Lua frame must be accounted for, and a frame that
// names one of the resource's files has to agree with that file: declared in the manifest, the line
// exists, a function starts on its header line, and the direct caller's line names the native (or
// an alias the file assigns it to). Real Lua VM, shipped shared.lua, stubbed manifest and files.
const provenanceSetup = (resourceName) => `
  local callbacks, deferredThread = {}, nil
  local invokingResource = 'executor_resource'
  local clock = 1000
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return '${resourceName}' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState() return 'started' end
  function GetGameTimer() return clock end
  local metadata = {
    client_script = { 'client/*.lua', '@ox_lib/init.lua', '@Wails/stuff/shared/shared.lua' },
    file = { 'data/lazy.lua' },
  }
  function GetNumResourceMetadata(_, key) return #(metadata[key] or {}) end
  function GetResourceMetadata(_, key, index) return (metadata[key] or {})[index + 1] end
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
  ORIGINAL_TSE = function() end
  TriggerServerEvent = ORIGINAL_TSE
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  function CreateVehicle() return 77 end
  Citizen = { InvokeNative = function() return 'native' end }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored() return false end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  function exports.Wails:ObserveInstalledAction() return true end
  REPORTS = {}
  function exports.Wails:ReportInstalledInjection(nativeName, _, finding)
    REPORTS[#REPORTS + 1] = nativeName .. '/' .. tostring(finding)
    return true
  end
  function exports.Wails:ReportInstalledThreadInjection(kind, finding)
    REPORTS[#REPORTS + 1] = kind .. '/' .. tostring(finding)
    return true
  end
  function exports.Wails:ReportInstalledExecutorApi() return true end
`;
const provenanceReady = `
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback(GetCurrentResourceName()) end
  if deferredThread then deferredThread() end
  local function run(label, code, chunk)
    local before = #REPORTS
    local ok, err = pcall(function() load(code, chunk)() end)
    if not ok then return label .. '=error:' .. tostring(err) end
    local found = {}
    for index = before + 1, #REPORTS do found[#found + 1] = REPORTS[index] end
    clock = clock + 6000
    return label .. '=' .. (#found == 0 and 'clean' or table.concat(found, ','))
  end
`;
const mainFile = [
  "-- spawns the car",
  "local spawn = CreateVehicle",
  "function Aliased() return spawn(1, 2, 3), 0 end",
  "function Direct() return CreateVehicle(1, 2, 3), 0 end",
  "local function helper() return CreateVehicle(1, 2, 3) end",
  "function TailCaller() local v = helper() return v end",
  "function Quiet() return 0, 0 end",
  "function OtherLine() local x = 0 return x, 0 end",
].join("\n");
const provenanceResults = runLuaVector(`${provenanceSetup("managed_resource")}
  FILES['managed_resource/client/main.lua'] = ${JSON.stringify(mainFile)}
  FILES['managed_resource/client/packed.lua'] = 'local a = _G[string.char(67) .. "reateVehicle"] function Packed() return a(1), 0 end'
  FILES['ox_lib/imports/points/client.lua'] = 'function OxPoint(cb) cb() return 0 end'
  FILES['managed_resource/client/callback.lua'] = 'function OnEnter() Direct() return 0 end'
  ${sharedLua}
  ${provenanceReady}
  load(${JSON.stringify(mainFile)}, '@@managed_resource/client/main.lua')()
  load(FILES['managed_resource/client/packed.lua'], '@@managed_resource/client/packed.lua')()
  load(FILES['ox_lib/imports/points/client.lua'], '@@ox_lib/imports/points/client.lua')()
  load(FILES['managed_resource/client/callback.lua'], '@@managed_resource/client/callback.lua')()
  local results = {
    run('direct', 'Direct()', '@@managed_resource/client/main.lua'),
    run('alias', 'Aliased()', '@@managed_resource/client/main.lua'),
    run('tail', 'TailCaller()', '@@managed_resource/client/main.lua'),
    run('packed', 'Packed()', '@@managed_resource/client/packed.lua'),
    run('oxlib', 'OxPoint(OnEnter)', '@@managed_resource/client/callback.lua'),
    run('dotted', 'Direct()', '@@managed_resource/./client/main.lua'),
    run('injected', 'CreateVehicle(1)', '?['),
    run('laundered', 'Direct()', '?['),
    run('undeclared', 'CreateVehicle(1)', '@@managed_resource/evil.lua'),
    run('pastEnd', string.rep('\\n', 40) .. 'CreateVehicle(1)', '@@managed_resource/client/main.lua'),
    run('noFunction', 'local x = 0\\nlocal f = function() return CreateVehicle(1), 0 end\\nf()', '@@managed_resource/client/main.lua'),
    run('callsite', '\\n\\n\\n\\n\\n\\nfunction Forged() return CreateVehicle(1), 0 end\\nForged()', '@@managed_resource/client/main.lua'),
    run('threadOwn', 'CreateThread(function() end)', '@@managed_resource/client/main.lua'),
    run('threadInjected', 'CreateThread(function() end)', '=injected'),
  }
  return table.concat(results, ';')
`, 1);
assert.deepEqual(provenanceResults[0].split(";"), [
  "direct=clean",
  "alias=clean",
  "tail=clean",
  "packed=clean",
  "oxlib=clean",
  "dotted=clean",
  "injected=CreateVehicle/injected",
  "laundered=CreateVehicle/injected",
  "undeclared=CreateVehicle/forged-file",
  "pastEnd=CreateVehicle/forged-line",
  "noFunction=CreateVehicle/forged-function",
  "callsite=CreateVehicle/forged-callsite",
  "threadOwn=clean",
  "threadInjected=CreateThread/injected",
], "provenance: own, aliased, tail-called, obfuscated and ox_lib calls pass; injected, laundered and forged frames are reported by kind");

// Escrow, measured on a live client and server (2026-10-05, test/escrow_probe): every frame of an
// escrowed file reports source "=?", short_src "?", currentline -1 and real linedefined; a file the
// resource marks escrow_ignore keeps its normal chunk name; LoadResourceFile on an escrowed file returns
// ciphertext starting with FXAP. (A chunk Lua loads itself reports its real currentline, so the vector
// cannot reproduce -1; nothing for an opaque frame reads the line.) In a resource the installer marked
// (`wails_shared_escrow '1'`) a "=?" frame is attributed to the resource and judged by nothing else; in
// an unmarked one it stays an unexplained chunk and counts as injected. Every other frame is judged as
// before, readable files of an escrowed resource included.
const escrowPlainFile = [
  "function PlainHelper() return CreateVehicle(1, 2, 3), 0 end",
  "function PlainIdle() return 0, 0 end",
].join("\n");
const escrowResults = (marked) => `${provenanceSetup("escrow_resource")}
  local plainMetadata = GetResourceMetadata
  function GetResourceMetadata(resource, key, index)
    if key == 'wails_shared_escrow' then
      return resource == 'escrow_resource' and index == 0 and ${marked} and '1' or nil
    end
    return plainMetadata(resource, key, index)
  end
  BRIDGE = {}
  function exports.Wails:RegisterInstalledEventBridge()
    return function(eventName, file, line)
      BRIDGE[#BRIDGE + 1] = eventName .. '|' .. tostring(file) .. '|' .. tostring(line)
      return true
    end
  end
  FILES['escrow_resource/client/plain.lua'] = ${JSON.stringify(escrowPlainFile)}
  FILES['escrow_resource/client/cipher.lua'] = 'FXAP' .. string.rep('\\255', 64)
  ${sharedLua}
  ${provenanceReady}
  load(FILES['escrow_resource/client/plain.lua'], '@@escrow_resource/client/plain.lua')()
  local results = {
    run('escrowedNative', 'CreateVehicle(1)', '=?'),
    run('escrowedFunction', 'local function f() return CreateVehicle(1), 0 end f()', '=?'),
    run('escrowedThread', 'CreateThread(function() end)', '=?'),
    run('viaPlainHelper', 'PlainHelper()', '=?'),
    run('plainJudged', string.rep('\\n', 40) .. 'CreateVehicle(1)', '@@escrow_resource/client/plain.lua'),
    run('cipherFile', 'CreateVehicle(1)', '@@escrow_resource/client/cipher.lua'),
    run('injected', 'CreateVehicle(1)', '?['),
    run('injectedViaHelper', 'PlainHelper()', '?['),
    run('undeclared', 'CreateVehicle(1)', '@@escrow_resource/evil.lua'),
    run('serverEvent', "TriggerServerEvent('esx:ping')", '=?'),
  }
  results[#results + 1] = 'bridge=' .. (BRIDGE[1] or 'none')
  return table.concat(results, ';')
`;
assert.deepEqual(runLuaVector(escrowResults("true"), 1)[0].split(";"), [
  "escrowedNative=clean",
  "escrowedFunction=clean",
  "escrowedThread=clean",
  "viaPlainHelper=clean",
  "plainJudged=CreateVehicle/forged-line",
  "cipherFile=clean",
  "injected=CreateVehicle/injected",
  "injectedViaHelper=CreateVehicle/injected",
  "undeclared=CreateVehicle/forged-file",
  "serverEvent=clean",
  "bridge=esx:ping|?escrow|1",
], "escrow (marked): opaque frames pass and name the resource with a placeholder callsite; readable files are judged, injected and undeclared frames are reported");
// Control: the identical frames in an UNMARKED resource are unexplained, so the marker is what
// admits "=?" and nothing else does.
assert.deepEqual(runLuaVector(escrowResults("false"), 1)[0].split(";"), [
  "escrowedNative=CreateVehicle/injected",
  "escrowedFunction=CreateVehicle/injected",
  "escrowedThread=CreateThread/injected",
  "viaPlainHelper=CreateVehicle/injected",
  "plainJudged=CreateVehicle/forged-line",
  "cipherFile=clean",
  "injected=CreateVehicle/injected",
  "injectedViaHelper=CreateVehicle/injected",
  "undeclared=CreateVehicle/forged-file",
  "serverEvent=TriggerServerEvent/nil",
  "bridge=none",
], "escrow (unmarked): a \"=?\" frame is an injected one and carries no caller");

// The classification cache: every class answers the same on the first (uncached) and the second
// (cached) call, and past the 512-name bound, after hundreds of injected chunk names, classification
// still runs and answers correctly.
const classifyCacheResults = runLuaVector(`${provenanceSetup("managed_resource")}
  FILES['managed_resource/client/main.lua'] = ${JSON.stringify(mainFile)}
  ${sharedLua}
  ${provenanceReady}
  load(${JSON.stringify(mainFile)}, '@@managed_resource/client/main.lua')()
  local cases = {
    { 'own', 'Direct()', '@@managed_resource/client/main.lua' },
    { 'injected', 'CreateVehicle(1)', '?[' },
    { 'undeclared', 'CreateVehicle(1)', '@@managed_resource/evil.lua' },
    { 'runtime', 'CreateVehicle(1)', '@citizen:/scripting/lua/scheduler.lua' },
  }
  local results = {}
  for _, c in ipairs(cases) do
    results[#results + 1] = run(c[1] .. '1', c[2], c[3])
    results[#results + 1] = run(c[1] .. '2', c[2], c[3])
  end
  for i = 1, 600 do run('flood' .. i, 'CreateVehicle(1)', '=flood' .. i) end
  results[#results + 1] = run('ownAfterFlood', 'Direct()', '@@managed_resource/client/main.lua')
  results[#results + 1] = run('newForgedAfterFlood', 'CreateVehicle(1)', '@@managed_resource/late_evil.lua')
  results[#results + 1] = run('newInjectedAfterFlood', 'CreateVehicle(1)', '=late')
  return table.concat(results, ';')
`, 1);
assert.deepEqual(classifyCacheResults[0].split(";"), [
  "own1=clean", "own2=clean",
  "injected1=CreateVehicle/injected", "injected2=CreateVehicle/injected",
  "undeclared1=CreateVehicle/forged-file", "undeclared2=CreateVehicle/forged-file",
  "runtime1=CreateVehicle/injected", "runtime2=CreateVehicle/injected",
  "ownAfterFlood=clean",
  "newForgedAfterFlood=CreateVehicle/forged-file",
  "newInjectedAfterFlood=CreateVehicle/injected",
], "classification cache: identical answers cached and uncached, and past its bound");
assert.match(sharedLua, /provenance\.classified\[source\] = \{ class, resourceName, path \}/);
assert.match(sharedLua, /if provenance\.classifiedCount < 512 then/);

// txAdmin's monitor: guard only. No event bridge (its menu events keep their own route), no
// observation, and injected calls are still reported.
const monitorGuardResults = runLuaVector(`${provenanceSetup("monitor")}
  ${sharedLua}
  ${provenanceReady}
  return tostring(TriggerServerEvent == ORIGINAL_TSE),
    run('monitorInjected', 'CreateVehicle(1)', '?['),
    run('monitorOwn', 'return CreateVehicle(1), 0', '@@monitor/client/main.lua')
`, 3);
assert.deepEqual(monitorGuardResults, ["true", "monitorInjected=CreateVehicle/injected", "monitorOwn=clean"],
  "monitor keeps its own TriggerServerEvent and only runs the guards");

// Framework revive: menus inject TriggerEvent('esx_ambulancejob:revive') into the framework or the
// ambulance script, and the handler then revives from the script's own file. Only the sender's
// stack gives it away. The resource's own trigger passes; an injected one is reported and dropped
// while Wails answers true (AntiCodeInjection on), reported but delivered while it answers false.
// Cfx export events are never walked. Same in txAdmin's monitor, which only carries the guards.
const localTriggerSetup = (resourceName) => `${provenanceSetup(resourceName)}
  ACCEPT = true
  function exports.Wails:ReportInstalledInjection(nativeName, eventName, finding)
    REPORTS[#REPORTS + 1] = nativeName .. '/' .. tostring(eventName) .. '/' .. tostring(finding)
    return ACCEPT
  end
  FILES['${resourceName}/client/events.lua'] = "function Fire() TriggerEvent('esx_ambulancejob:revive') return 0 end"
  ${sharedLua}
  ${provenanceReady}
  REVIVED = 0
  AddEventHandler('esx_ambulancejob:revive', function() REVIVED = REVIVED + 1 end)
  AddEventHandler('__cfx_export_ox_lib_x', function() REVIVED = REVIVED + 100 end)
  load(FILES['${resourceName}/client/events.lua'], '@@${resourceName}/client/events.lua')()
  local function case(label, code, chunk)
    local before = REVIVED
    local result = run(label, code, chunk)
    return result .. ':' .. tostring(REVIVED - before)
  end
`;
const localTriggerResults = runLuaVector(`${localTriggerSetup("es_extended")}
  local results = {
    case('own', 'Fire()', '@@es_extended/client/events.lua'),
    case('injected', "TriggerEvent('esx_ambulancejob:revive')", '?['),
    case('forgedFile', "TriggerEvent('esx_ambulancejob:revive')", '@@es_extended/evil.lua'),
    case('exportEvent', "TriggerEvent('__cfx_export_ox_lib_x')", '?['),
  }
  ACCEPT = false
  results[#results + 1] = case('switchOff', "TriggerEvent('esx_ambulancejob:revive')", '?[')
  return table.concat(results, ';')
`, 1);
assert.deepEqual(localTriggerResults[0].split(";"), [
  "own=clean:1",
  "injected=TriggerEvent/esx_ambulancejob:revive/injected:0",
  "forgedFile=TriggerEvent/esx_ambulancejob:revive/forged-file:0",
  "exportEvent=clean:100",
  "switchOff=TriggerEvent/esx_ambulancejob:revive/injected:1",
], "local TriggerEvent: own passes, injected and forged are reported and dropped while the detection is on, exports are never walked");
const monitorTriggerResults = runLuaVector(`${localTriggerSetup("monitor")}
  return case('monitorOwn', 'Fire()', '@@monitor/client/events.lua'),
    case('monitorInjected', "TriggerEvent('esx_ambulancejob:revive')", '?[')
`, 2);
assert.deepEqual(monitorTriggerResults, [
  "monitorOwn=clean:1",
  "monitorInjected=TriggerEvent/esx_ambulancejob:revive/injected:0",
], "monitor: txAdmin's own trigger passes, an injected one is reported and dropped");

// Global slot watch: a watched slot replaced after load is judged by the replacing function's own
// chunk. The resource's own wrapper passes, injected and forged replacements are reported, and a
// native (C) replacement carries no chunk and is not judged. Runs the shipped one-second loop from its
// start through tick 2, the one tick of five the slot watch runs on (every 5s since 2026-10-02).
const slotWatchResults = runLuaVector(`${provenanceSetup("managed_resource")}
  local threads = {}
  function CreateThread(callback) threads[#threads + 1] = callback deferredThread = callback end
  WAIT_BUDGET = math.huge
  function Wait() WAIT_BUDGET = WAIT_BUDGET - 1 if WAIT_BUDGET < 0 then error('stop-thread') end end
  function GetEntityHealth() return 150 end
  function GetSelectedPedWeapon() return 0 end
  function exports.Wails:ReportInstalledGlobalHook(slotName, finding)
    REPORTS[#REPORTS + 1] = slotName .. '/' .. tostring(finding)
    return true
  end
  FILES['managed_resource/client/logger.lua'] = 'function print(...) return ... end'
  ${sharedLua}
  local alive = threads[#threads]
  ${provenanceReady}
  local function tick(label, code, chunk)
    local before = #REPORTS
    if code then load(code, chunk)() end
    WAIT_BUDGET = 2
    pcall(alive)
    WAIT_BUDGET = math.huge
    local found = {}
    for index = before + 1, #REPORTS do found[#found + 1] = REPORTS[index] end
    return label .. '=' .. (#found == 0 and 'clean' or table.concat(found, ','))
  end
  local results = {
    tick('baseline'),
    tick('ownLogger', FILES['managed_resource/client/logger.lua'], '@@managed_resource/client/logger.lua'),
    tick('injectedGetter', 'GetEntityHealth = function() return 200 end', '?['),
    tick('injectedCitizen', 'Citizen.InvokeNative = function() return 0 end', '=injected'),
    tick('injectedDebug', 'debug.getinfo = function() return nil end', '?['),
    tick('forgedChunk', 'GetSelectedPedWeapon = function() return 0 end', '@@managed_resource/evil.lua'),
    tick('nativeReplacement', 'print = tostring', '?['),
    tick('reportedOnce', 'GetEntityHealth = function() return 201 end', '?['),
  }
  return table.concat(results, ';')
`, 1);
assert.deepEqual(slotWatchResults[0].split(";"), [
  "baseline=clean",
  "ownLogger=clean",
  "injectedGetter=GetEntityHealth/injected",
  "injectedCitizen=Citizen.InvokeNative/injected",
  "injectedDebug=debug.getinfo/injected",
  "forgedChunk=GetSelectedPedWeapon/forged-file",
  "nativeReplacement=clean",
  "reportedOnce=clean",
], "slot watch: own wrappers pass, injected and forged replacements are reported once per slot");

// ox_lib's lazy modules. Its own loader (resource/init.lua) names imports/<module>/ after no real file,
// '@ox_lib/<module>/client.lua', and imports/table/shared.lua replaces rawset: reported as forged-file
// on a customer server (2026-10-03). The init.lua other resources include names it
// '@ox_lib/imports/<module>/client.lua' over shared.lua .. '\n' .. client.lua. Both are judged
// against that composed text; a line or function header the module does not have stays forged.
const oxLibTable = [
  "local _rawset = rawset",
  "-- frozen tables",
  "function rawset(tbl, index, value)",
  "  return _rawset(tbl, index, value)",
  "end",
].join("\n");
const oxLibSlotResults = runLuaVector(`${provenanceSetup("ox_lib")}
  metadata.client_script = { 'resource/**/client.lua', '@Wails/stuff/shared/shared.lua' }
  metadata.shared_script = { 'resource/init.lua' }
  metadata.file = { 'init.lua', 'imports/**/client.lua', 'imports/**/shared.lua' }
  local threads = {}
  function CreateThread(callback) threads[#threads + 1] = callback deferredThread = callback end
  WAIT_BUDGET = math.huge
  function Wait() WAIT_BUDGET = WAIT_BUDGET - 1 if WAIT_BUDGET < 0 then error('stop-thread') end end
  function exports.Wails:ReportInstalledGlobalHook(slotName, finding)
    REPORTS[#REPORTS + 1] = slotName .. '/' .. tostring(finding)
    return true
  end
  FILES['ox_lib/imports/table/shared.lua'] = ${JSON.stringify(oxLibTable)}
  ${sharedLua}
  local alive = threads[#threads]
  ${provenanceReady}
  local function tick(label, code, chunk)
    local before = #REPORTS
    if code then load(code, chunk)() end
    WAIT_BUDGET = 2
    pcall(alive)
    WAIT_BUDGET = math.huge
    local found = {}
    for index = before + 1, #REPORTS do found[#found + 1] = REPORTS[index] end
    return label .. '=' .. (#found == 0 and 'clean' or table.concat(found, ','))
  end
  local results = {
    tick('baseline'),
    tick('ownModule', FILES['ox_lib/imports/table/shared.lua'], '@@ox_lib/table/client.lua'),
    tick('forgedFunction', 'rawequal = function() end', '@@ox_lib/table/client.lua'),
    tick('forgedLine', string.rep('\\n', 40) .. 'rawget = function() end', '@@ox_lib/table/client.lua'),
    tick('unknownModule', 'rawlen = function() end', '@@ox_lib/nosuch/client.lua'),
  }
  return table.concat(results, ';')
`, 1);
assert.deepEqual(oxLibSlotResults[0].split(";"), [
  "baseline=clean",
  "ownModule=clean",
  "forgedFunction=rawequal/forged-function",
  "forgedLine=rawget/forged-line",
  "unknownModule=rawlen/forged-file",
], "ox_lib: its own lazy module passes the slot watch; forged lines, headers and undeclared modules are still reported");

const oxLibShared = "local shared = 1\nlocal more = 2";
const oxLibClient = "function OxPoint(cb) cb() return 0 end";
const oxLibComposedResults = runLuaVector(`${provenanceSetup("managed_resource")}
  FILES['managed_resource/client/main.lua'] = ${JSON.stringify(mainFile)}
  FILES['managed_resource/client/callback.lua'] = 'function OnEnter() Direct() return 0 end'
  FILES['ox_lib/imports/points/shared.lua'] = ${JSON.stringify(oxLibShared)}
  FILES['ox_lib/imports/points/client.lua'] = ${JSON.stringify(oxLibClient)}
  ${sharedLua}
  ${provenanceReady}
  load(${JSON.stringify(mainFile)}, '@@managed_resource/client/main.lua')()
  load(FILES['managed_resource/client/callback.lua'], '@@managed_resource/client/callback.lua')()
  load(FILES['ox_lib/imports/points/shared.lua'] .. '\\n' .. FILES['ox_lib/imports/points/client.lua'],
    '@@ox_lib/imports/points/client.lua')()
  return run('composed', 'OxPoint(OnEnter)', '@@managed_resource/client/callback.lua'),
    run('pastComposedEnd', string.rep('\\n', 40) .. 'CreateVehicle(1)', '@@ox_lib/imports/points/client.lua')
`, 2);
assert.deepEqual(oxLibComposedResults, [
  "composed=clean",
  "pastComposedEnd=CreateVehicle/forged-line",
], "ox_lib consumers: a module with shared.lua and client.lua is judged against the text ox_lib actually loads");

// esx_lib (ESX's ox_lib fork, "xLib"). Its resource/init.lua names a lazy module '@@esx_lib/<module>/<side>.lua'
// over shared.lua .. '\n' .. <side>.lua, and its imports.lua (the include other resources use) names it
// '@@esx_lib/imports/<module>/<side>.lua'. esx_lib's own cache thread is such a module (imports/cache/client.lua),
// so before 2026-10-23 every xLib:cache:* event it triggered was reported as forged-file and banned the player
// (AntiCodeInjection, "xLib:cache:weapon inside resource esx_lib"). Judged exactly like ox_lib's modules now.
const esxLibCacheModule = [
  "local cache = {}",
  "local last = false",
  "local function set(key, value)",
  "    TriggerEvent(('xLib:cache:%s'):format(key), value, cache[key])",
  "end",
  "function FireCache() set('weapon', 1) return 0 end",
  "return cache",
].join("\n");
const esxLibTriggerResults = runLuaVector(`${provenanceSetup("esx_lib")}
  metadata.client_script = { 'resource/**/client.lua', '@Wails/stuff/shared/shared.lua' }
  metadata.shared_script = { 'config.lua', 'resource/init.lua', 'resource/**/shared.lua' }
  metadata.file = { 'imports.lua', 'imports/**/client.lua', 'imports/**/shared.lua' }
  ACCEPT = true
  function exports.Wails:ReportInstalledInjection(nativeName, eventName, finding)
    REPORTS[#REPORTS + 1] = nativeName .. '/' .. tostring(eventName) .. '/' .. tostring(finding)
    return ACCEPT
  end
  FILES['esx_lib/imports/cache/client.lua'] = ${JSON.stringify(esxLibCacheModule)}
  FILES['esx_lib/resource/cache/client.lua'] = 'local _ = xLib.cache'
  ${sharedLua}
  ${provenanceReady}
  DELIVERED = 0
  AddEventHandler('xLib:cache:weapon', function() DELIVERED = DELIVERED + 1 end)
  load(FILES['esx_lib/imports/cache/client.lua'], '@@esx_lib/cache/client.lua')()
  local function case(label, code, chunk)
    local before = DELIVERED
    local result = run(label, code, chunk)
    return result .. ':' .. tostring(DELIVERED - before)
  end
  local results = {
    case('lazyModule', 'FireCache()', '@@esx_lib/resource/cache/client.lua'),
    case('pastModuleEnd', string.rep('\\n', 40) .. "TriggerEvent('xLib:cache:weapon')", '@@esx_lib/cache/client.lua'),
    case('forgedHeader', "local x = 0\\nlocal f = function() TriggerEvent('xLib:cache:weapon') end\\nf()", '@@esx_lib/cache/client.lua'),
    case('unknownModule', "TriggerEvent('xLib:cache:weapon')", '@@esx_lib/nosuch/client.lua'),
    case('undeclaredFile', "TriggerEvent('xLib:cache:weapon')", '@@esx_lib/evil.lua'),
    case('injected', "TriggerEvent('xLib:cache:weapon')", '?['),
  }
  return table.concat(results, ';')
`, 1);
assert.deepEqual(esxLibTriggerResults[0].split(";"), [
  "lazyModule=clean:1",
  "pastModuleEnd=TriggerEvent/xLib:cache:weapon/forged-line:0",
  "forgedHeader=TriggerEvent/xLib:cache:weapon/forged-function:0",
  "unknownModule=TriggerEvent/xLib:cache:weapon/forged-file:0",
  "undeclaredFile=TriggerEvent/xLib:cache:weapon/forged-file:0",
  "injected=TriggerEvent/xLib:cache:weapon/injected:0",
], "esx_lib: its own lazy cache module triggers xLib:cache:* unreported; forged lines, headers, undeclared modules and injected code are still reported and dropped");

const esxLibShared = "local shared = 1\nlocal more = 2";
const esxLibClient = "function EsxColor(cb) cb() return 0 end";
const esxLibComposedResults = runLuaVector(`${provenanceSetup("managed_resource")}
  metadata.client_script = { 'client/*.lua', '@esx_lib/imports.lua', '@Wails/stuff/shared/shared.lua' }
  FILES['managed_resource/client/main.lua'] = ${JSON.stringify(mainFile)}
  FILES['managed_resource/client/callback.lua'] = 'function OnEnter() Direct() return 0 end'
  FILES['esx_lib/imports/colors/shared.lua'] = ${JSON.stringify(esxLibShared)}
  FILES['esx_lib/imports/colors/client.lua'] = ${JSON.stringify(esxLibClient)}
  ${sharedLua}
  ${provenanceReady}
  load(${JSON.stringify(mainFile)}, '@@managed_resource/client/main.lua')()
  load(FILES['managed_resource/client/callback.lua'], '@@managed_resource/client/callback.lua')()
  load(FILES['esx_lib/imports/colors/shared.lua'] .. '\\n' .. FILES['esx_lib/imports/colors/client.lua'],
    '@@esx_lib/imports/colors/client.lua')()
  return run('composed', 'EsxColor(OnEnter)', '@@managed_resource/client/callback.lua'),
    run('pastComposedEnd', string.rep('\\n', 40) .. 'CreateVehicle(1)', '@@esx_lib/imports/colors/client.lua')
`, 2);
assert.deepEqual(esxLibComposedResults, [
  "composed=clean",
  "pastComposedEnd=CreateVehicle/forged-line",
], "esx_lib consumers: a module with shared.lua and client.lua is judged against the text esx_lib actually loads");
assert.match(sharedLua, /moduleLibraries = \{ \['@ox_lib\/'\] = true, \['@esx_lib\/'\] = true \}/);

// Guard switches: shared.lua polls InstalledGuardState from Wails on tick 1 of every five and runs
// the slot check on tick 2 (both every 5s since 2026-10-02), and skips the stack walks, the slot reads
// and the executor scan for a switch that is off. Before the first answer, and when an answer is
// malformed, everything runs. A hook installed while the switch was off is judged on the first slot
// check after it comes on. Each step below runs the loop from its start through tick 2.
const guardSwitchResults = runLuaVector(`${provenanceSetup("managed_resource")}
  local threads = {}
  function CreateThread(callback) threads[#threads + 1] = callback deferredThread = callback end
  WAIT_BUDGET = math.huge
  function Wait() WAIT_BUDGET = WAIT_BUDGET - 1 if WAIT_BUDGET < 0 then error('stop-thread') end end
  function GetEntityHealth() return 150 end
  GUARD = { false, false, false }
  function exports.Wails:InstalledGuardState() return GUARD[1], GUARD[2], GUARD[3] end
  function exports.Wails:ReportInstalledGlobalHook(slotName, finding)
    REPORTS[#REPORTS + 1] = slotName .. '/' .. tostring(finding)
    return true
  end
  ${sharedLua}
  local alive = threads[#threads]
  ${provenanceReady}
  local function tick(label)
    local before = #REPORTS
    WAIT_BUDGET = 2
    pcall(alive)
    WAIT_BUDGET = math.huge
    local found = {}
    for index = before + 1, #REPORTS do found[#found + 1] = REPORTS[index] end
    return label .. '=' .. (#found == 0 and 'clean' or table.concat(found, ','))
  end
  local results = {
    run('beforePoll', 'CreateVehicle()', '?['),
    tick('pollOff'),
    run('offSpawn', 'CreateVehicle()', '?['),
    run('offInvokeNative', 'Citizen.InvokeNative(0xAF35D0D2583051B0)', '?['),
    run('offThread', 'CreateThread(function() end)', '?['),
    run('offHook', 'GetEntityHealth = function() return 200 end', '?['),
    tick('offTick'),
  }
  GUARD = { true, true, true }
  results[#results + 1] = tick('pollOn')
  results[#results + 1] = run('onSpawn', 'CreateVehicle()', '?[')
  results[#results + 1] = run('onThread', 'CreateThread(function() end)', '?[')
  GUARD = { 'yes', nil, false }
  tick('quiet')
  results[#results + 1] = tick('malformedPoll')
  results[#results + 1] = run('malformedKeepsOn', 'CreateVehicle()', '?[')
  return table.concat(results, ';')
`, 1);
assert.deepEqual(guardSwitchResults[0].split(";"), [
  "beforePoll=CreateVehicle/injected",
  "pollOff=clean",
  "offSpawn=clean",
  "offInvokeNative=clean",
  "offThread=clean",
  "offHook=clean",
  "offTick=clean",
  "pollOn=GetEntityHealth/injected",
  "onSpawn=CreateVehicle/injected",
  "onThread=CreateThread/injected",
  "malformedPoll=clean",
  "malformedKeepsOn=CreateVehicle/injected",
], "guard switches: off skips the walks and the slot check, on catches a hook installed while off, a malformed answer changes nothing");

// AntiCodeInjection tripwire: a spawn/kill native (or its hash through Citizen.InvokeNative) called
// from a chunk that is none of the resource's own files - what MachoInjectResource produces - is
// reported to Wails; the resource's own files never are, and return values pass through untouched.
const injectionGuardResults = runLuaVector(`
  local callbacks, reports, deferredThread = {}, {}, nil
  local invokingResource = 'executor_resource'
  local clock = 1000
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState() return 'started' end
  function GetGameTimer() return clock end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return #callbacks[eventName]
  end
  function RegisterNetEvent() return true end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerServerEvent() end
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  function CreateVehicle() return 77 end
  function ShootSingleBulletBetweenCoords() return true end
  Citizen = { InvokeNative = function(hash) return 'native' end }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored() return false end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  local observedWeapons = {}
  function exports.Wails:ObserveInstalledAction(nativeName, detail, unmanaged)
    if nativeName == 'GiveWeaponToPed' then observedWeapons[#observedWeapons + 1] = tostring(unmanaged) end
    return true
  end
  function PlayerPedId() return 5 end
  function GiveWeaponToPed() return true end
  local events = {}
  function exports.Wails:ReportInstalledInjection(nativeName, eventName)
    reports[#reports + 1] = nativeName
    if eventName then events[#events + 1] = eventName end
    return true
  end
  ${sharedLua}
  local injectedBeforeReady = load("return CreateVehicle(1, 2, 3)", "?[")()
  local reportsBeforeReady = #reports
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback('managed_resource') end
  if deferredThread then deferredThread() end
  local own = load("return function() return CreateVehicle(1, 2, 3), Citizen.InvokeNative(0xE3AD2BDBAEE269AC, 1) end",
    "@@managed_resource/client/main.lua")()
  local ownVehicle, ownNative = own()
  local reportsAfterOwn = #reports
  local injectedVehicle = load("return CreateVehicle(1, 2, 3)", "?[")()
  local injectedNative = load("return Citizen.InvokeNative(0xE3AD2BDBAEE269AC, 1)", "=injected")()
  load("return CreateVehicle(1, 2, 3)", "?[")()
  local reportsWithinThrottle = #reports
  clock = clock + 6000
  load("return ShootSingleBulletBetweenCoords(0, 0, 0, 0, 0, 0, 999999)", "?[")()
  local unrelated = Citizen.InvokeNative(0x1234, 1)
  load("return function() TriggerServerEvent('esx_society:withdrawMoney', 'police', 50000) end",
    "@@managed_resource/client/main.lua")()()
  local eventsAfterOwn = #events
  load("TriggerServerEvent('esx_society:withdrawMoney', 'police', 50000)", "?[")()
  load("TriggerServerEvent('esx_society:withdrawMoney', 'police', 50000)", "?[")()
  local lastReport = reports[#reports]
  load("return function() GiveWeaponToPed(5, 453432689, 250, false, true) end", "@@managed_resource/client/loadout.lua")()()
  clock = clock + 6000
  load("GiveWeaponToPed(5, 2210333304, 250, false, true)", "?[")()
  return injectedBeforeReady, reportsBeforeReady, ownVehicle, ownNative, reportsAfterOwn,
    injectedVehicle, injectedNative, reportsWithinThrottle, #reports, reports[1], reports[2], reports[3], unrelated,
    eventsAfterOwn, #events, events[1], lastReport,
    #observedWeapons .. ':' .. tostring(observedWeapons[1]) .. ':' .. tostring(observedWeapons[2])
`, 18);
assert.deepEqual(injectionGuardResults, [
  77, 0, 77, "native", 0,
  77, "native", 2, 5, "CreateVehicle", "AddExplosion", "ShootSingleBulletBetweenCoords", "native",
  0, 1, "esx_society:withdrawMoney", "TriggerServerEvent", "2:nil:true",
], "injected callers are reported once per native/event per 5s and flag their weapon gives, the resource's own files never");

// Witness natives (teleport, model swap, heal) from injected code: the observation is flagged
// unmanaged and the call itself reported, after the observation throttle. Blocked local triggers of
// a network event are reported only when the sender is the txAdmin monitor (bar its own chat and
// freecam events) or a resource that is not running; a running or instrumented sender never is.
const witnessProvenanceResults = runLuaVector(`
  local callbacks, deferredThread = {}, nil
  local invokingResource = 'executor_resource'
  local clock = 1000
  local states = { Wails = 'started', managed_resource = 'started', monitor = 'started',
    other_running = 'started', restarting = 'stopping' }
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState(name) return states[name] or 'missing' end
  function GetResourceMetadata(name, key) if name == 'instrumented_peer' and key == 'wails_shared_integration' then return '6' end return nil end
  states.instrumented_peer = 'started'
  function GetGameTimer() return clock end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return #callbacks[eventName]
  end
  function RegisterNetEvent() return true end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerServerEvent() end
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  function PlayerPedId() return 5 end
  function PlayerId() return 0 end
  function SetEntityCoords() return 'moved' end
  function SetPlayerModel() return true end
  function SetEntityHealth() return true end
  Citizen = { InvokeNative = function() return 'native' end }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored() return false end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  local observed, reports, foreign = {}, {}, {}
  function exports.Wails:ObserveInstalledAction(nativeName, detail, unmanaged)
    observed[#observed + 1] = nativeName .. '=' .. tostring(unmanaged)
    return true
  end
  function exports.Wails:ReportInstalledInjection(nativeName) reports[#reports + 1] = nativeName return true end
  function exports.Wails:ReportInstalledForeignTrigger(eventName, sender)
    foreign[#foreign + 1] = eventName .. '@' .. sender
    return true
  end
  ${sharedLua}
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback('managed_resource') end
  if deferredThread then deferredThread() end
  -- Not a tail call on purpose: \`return Native(...)\` drops the resource's own frame (see AGENTS.md).
  local ownResult = load("return function() local moved = SetEntityCoords(5, 1.0, 2.0, 3.0) return moved end", "@@managed_resource/client/main.lua")()()
  local reportsAfterOwn = #reports
  clock = clock + 1000
  local injectedResult = load("return SetEntityCoords(5, 9.0, 9.0, 9.0)", "?[")()
  clock = clock + 1000
  load("SetPlayerModel(0, 1885233650)", "?[")()
  clock = clock + 1000
  load("SetEntityHealth(5, 200)", "?[")()
  clock = clock + 1000
  load("return function() SetEntityHealth(5, 150) end", "@@managed_resource/client/status.lua")()()
  local revived = 0
  RegisterNetEvent('esx_ambulancejob:revive', function() revived = revived + 1 end)
  local suggested, chatted = 0, 0
  RegisterNetEvent('chat:addSuggestion', function() suggested = suggested + 1 end)
  RegisterNetEvent('chat:addMessage', function() chatted = chatted + 1 end)
  local function localTrigger(eventName, sender)
    invokingResource = sender
    for _, callback in ipairs(callbacks[eventName] or {}) do callback() end
    invokingResource = 'executor_resource'
  end
  localTrigger('esx_ambulancejob:revive', 'monitor')
  localTrigger('esx_ambulancejob:revive', 'monitor')
  local foreignWithinThrottle = #foreign
  clock = clock + 6000
  localTrigger('chat:addSuggestion', 'monitor')
  localTrigger('chat:addMessage', 'monitor')
  localTrigger('chat:addSuggestion', 'other_running')
  localTrigger('esx_ambulancejob:revive', 'other_running')
  localTrigger('esx_ambulancejob:revive', 'restarting')
  localTrigger('esx_ambulancejob:revive', 'instrumented_peer')
  local foreignFromLegit = #foreign
  localTrigger('esx_ambulancejob:revive', 'ghost_runtime')
  return ownResult, reportsAfterOwn, injectedResult, table.concat(observed, ','), table.concat(reports, ','),
    foreignWithinThrottle, foreignFromLegit, table.concat(foreign, ','), revived, suggested, chatted
`, 11);
assert.deepEqual(witnessProvenanceResults, [
  "moved", 0, "moved",
  "SetEntityCoords=nil,SetEntityCoords=true,SetPlayerModel=true,SetEntityHealth=true,SetEntityHealth=nil",
  "SetEntityCoords,SetPlayerModel,SetEntityHealth",
  1, 1, "esx_ambulancejob:revive@monitor,esx_ambulancejob:revive@ghost_runtime", 1, 1, 0,
], "injected witness natives are flagged and reported; only monitor and non-running senders of a blocked net event are; txAdmin's own chat suggestions reach the chat resource, nothing else from monitor does");

// Sprint, swim and move-rate multipliers: observed only above the default and at most once per 5s
// per native (SetPedMoveRateOverride runs every frame); injected ones are flagged and reported.
const sprintHookResults = runLuaVector(`
  local callbacks, deferredThread = {}, nil
  local invokingResource = 'executor_resource'
  local clock = 1000
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState() return 'started' end
  function GetGameTimer() return clock end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return #callbacks[eventName]
  end
  function RegisterNetEvent() return true end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerServerEvent() end
  function CreateThread(callback) deferredThread = callback end
  function Wait() end
  function PlayerPedId() return 5 end
  function PlayerId() return 0 end
  function SetRunSprintMultiplierForPlayer() return 'sprint' end
  function SetPedMoveRateOverride() return 'rate' end
  Citizen = { InvokeNative = function() return 'native' end }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored() return false end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  local observed, reports = {}, {}
  function exports.Wails:ObserveInstalledAction(nativeName, detail, unmanaged)
    observed[#observed + 1] = nativeName .. '=' .. tostring(unmanaged)
    return true
  end
  function exports.Wails:ReportInstalledInjection(nativeName) reports[#reports + 1] = nativeName return true end
  ${sharedLua}
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback('managed_resource') end
  if deferredThread then deferredThread() end
  local sprint = load("return function(value) local result = SetRunSprintMultiplierForPlayer(0, value) return result end",
    "@@managed_resource/client/drugs.lua")()
  local passthrough = sprint(1.0)
  sprint(1.49)
  clock = clock + 1000
  sprint(1.49)
  clock = clock + 5000
  sprint(1.3)
  local rate = load("return function(ped, value) local result = SetPedMoveRateOverride(ped, value) return result end",
    "@@managed_resource/client/drugs.lua")()
  rate(5, 1.0)
  rate(99, 2.0)
  clock = clock + 6000
  load("SetPedMoveRateOverride(5, 2.0)", "?[")()
  return passthrough, table.concat(observed, ','), table.concat(reports, ',')
`, 3);
assert.deepEqual(sprintHookResults, [
  "sprint",
  "SetRunSprintMultiplierForPlayer=nil,SetRunSprintMultiplierForPlayer=nil,SetPedMoveRateOverride=true",
  "SetPedMoveRateOverride",
], "multipliers are observed above the default, once per 5s per native, and flagged when injected");

// AntiThreadInjection and AntiExecutorApi: a thread started by code with no frame of the resource's
// own files is reported (throttled per kind) and still started; the Cfx runtime's own scripts and
// the resource's files never are. The executor API is found in the resource's globals by the
// heartbeat scan, and in the environment injected code runs under when it starts a thread.
const threadGuardResults = runLuaVector(`
  local callbacks, threads = {}, {}
  local invokingResource = 'executor_resource'
  local clock = 1000
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return invokingResource end
  function GetResourceState() return 'started' end
  function GetGameTimer() return clock end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return #callbacks[eventName]
  end
  function RegisterNetEvent() return true end
  function TriggerEvent(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerServerEvent() end
  local started = 0
  local function startThread(callback)
    started = started + 1
    threads[#threads + 1] = coroutine.create(callback)
  end
  function Wait(ms) coroutine.yield(ms) end
  CreateThread = startThread
  SetTimeout = function(ms, callback) startThread(callback) end
  Citizen = {
    InvokeNative = function() return 'native' end,
    CreateThread = startThread,
    SetTimeout = function(ms, callback) startThread(callback) end,
    Wait = Wait,
  }
  exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored() return false end
  function exports.Wails:RegisterInstalledEventBridge() return function() return true end end
  function exports.Wails:ObserveInstalledAction() return true end
  function exports.Wails:ReportInstalledInjection() return true end
  local threadReports, apiReports = {}, {}
  function exports.Wails:ReportInstalledThreadInjection(kind) threadReports[#threadReports + 1] = kind return true end
  function exports.Wails:ReportInstalledExecutorApi(apiName, where)
    apiReports[#apiReports + 1] = apiName .. '@' .. where
    return true
  end
  local function runThreads(times)
    for _ = 1, times do
      for index = 1, #threads do
        if coroutine.status(threads[index]) == 'suspended' then pcall(coroutine.resume, threads[index]) end
      end
    end
  end
  ${sharedLua}
  invokingResource = 'Wails'
  TriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  invokingResource = 'executor_resource'
  for _, callback in ipairs(callbacks['onClientResourceStart'] or {}) do callback('managed_resource') end
  runThreads(2)
  local baseline = started
  load("return function() local id = CreateThread(function() end) Citizen.CreateThread(function() end) SetTimeout(10, function() end) return id end",
    "@@managed_resource/client/main.lua")()()
  local ownReports = #threadReports
  load("CreateThread(function() end)", "@citizen:/scripting/lua/scheduler.lua")()
  local citizenReports = #threadReports
  load("CreateThread(function() end)", "?[")()
  load("Citizen.CreateThread(function() end)", "?[")()
  local withinThrottle = #threadReports
  clock = clock + 6000
  load("SetTimeout(0, function() end)", "?[")()
  local injectedEnv = setmetatable({ MachoHookNative = function() end }, { __index = _G })
  clock = clock + 6000
  load("CreateThread(function() end)", "?[", "t", injectedEnv)()
  local startedByAll = started - baseline
  MachoInjectResource = function() end
  runThreads(5)
  runThreads(10)
  return ownReports, citizenReports, withinThrottle, table.concat(threadReports, ','), startedByAll,
    table.concat(apiReports, ',')
`, 6);
assert.deepEqual(threadGuardResults, [
  0, 0, 1, "CreateThread,SetTimeout,CreateThread", 8,
  "MachoHookNative@env,MachoInjectResource@global",
], "injected thread starts are reported once per kind per 5s and still run; the executor API is found in globals and in an injected environment");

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

// A converted resource's NUI page loads before its scripts arrive. An early request for a recorded
// callback name is held with its original responder and delivered once the script registers it.
const luaClientLoaderNuiResults = runLuaVector(`
  local registered, replies, bodies = {}, {}, {}
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'esx_identity' end
  function GetInvokingResource() return 'esx_identity' end
  function GetResourceState() return 'started' end
  function GetNumResourceMetadata(_, key)
    if key == 'ui_page' or key == 'clientloader_nui' then return 1 end
    return 0
  end
  function GetResourceMetadata(_, key)
    if key == 'ui_page' then return 'web/dist/index.html' end
    if key == 'wails_auto_clientloader' then return '1' end
    if key == 'clientloader_nui' then return 'ready' end
    return nil
  end
  function RegisterNUICallback(callbackType, callback)
    registered[callbackType] = (registered[callbackType] or 0) + 1
    registered['fn:' .. callbackType] = callback
  end
  function AddEventHandler() return 1 end
  function RegisterNetEvent() return true end
  ${sharedLua}

  local function request(callbackType, phase)
    registered['fn:' .. callbackType]({ phase = phase }, function(value) replies[#replies + 1] = phase .. '=' .. tostring(value) end)
  end
  request('ready', 'early')
  local repliesBeforeScript = #replies
  RegisterNUICallback('ready', function(body, respond)
    bodies[#bodies + 1] = body.phase
    respond(1)
  end)
  request('ready', 'later')
  RegisterNUICallback('unlisted', function() end)
  return repliesBeforeScript, table.concat(replies, ','), table.concat(bodies, ','),
    registered.ready, registered.unlisted or 0
`, 5);
assert.deepEqual(luaClientLoaderNuiResults, [0, "early=1,later=1", "early,later", 1, 1],
  "an early clientloader NUI request must wait for, then reach, the delivered callback exactly once");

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
], "undeclared resources never create bridge intents; exact and wildcard declared chunks create them without a content check");

const luaDeclaredLibraryFileResults = runLuaVector(`
  local sent, intents = {}, {}
  local FILES = {
    ['es_extended/callable.lua'] = "local x = 1\\nTriggerServerEvent('es:ping')\\nreturn\\n",
    ['es_extended/swapped.lua'] = "local x = 1\\nprint('es:ping')\\nreturn\\n",
  }
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetNumResourceMetadata(_, key) return key == 'client_script' and 1 or 0 end
  function GetResourceMetadata(_, key, index)
    if key == 'client_script' and index == 0 then return '@es_extended/imports.lua' end
  end
  function LoadResourceFile(resource, path) return FILES[resource .. '/' .. path] end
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
  local call = "local x = 1\\nTriggerServerEvent('es:ping')\\nreturn\\n"
  assert(load(call, '@@es_extended/callable.lua'))()
  assert(load(call, '@@es_extended/swapped.lua'))()
  assert(load(call, '@@es_extended/missing.lua'))()
  assert(load(call, '@@rogue/file.lua'))()
  return #sent, #intents, sent[1], intents[1]
`, 4);
assert.deepEqual(luaDeclaredLibraryFileResults, [
  1,
  1,
  "es:ping",
  "es:ping|@es_extended/callable.lua",
], "a file of a declared external resource creates an intent only when it is readable and its call line names the native");

const frameworkIgnoreHelper = rpcBlock('local function isTrustedFrameworkCallbackEvent(eventName)',
  '\nlocal isCfxLocalExportEvent = function(eventName)');
const ignoredEventHelper = rpcBlock('local isIgnoredEvent = function(eventName)', '\nlocal function installedRpcName(eventName, name)');
assert.equal([...rpcSource.matchAll(/isTrustedFrameworkCallbackEvent\(/g)].length, 2,
  'the framework helper must have only the guarded caller');
// Frozen copy of the helpers as they were before the per-name record memo (2985d1f). The new code must
// answer, export and inspect the stack exactly like this; it may only do less work for the same event.
const referenceValidEventName = `local validEventName = function(eventName)
    return type(eventName) == 'string'
        and #eventName >= 1
        and #eventName <= 160
        and eventName:find('[%z\\r\\n]') == nil
end`;
const referenceEventNameMemo = `local eventNameMemo = { prefixes = {}, prefixCount = 0, exports = {}, exportCount = 0 }
function eventNameMemo.ignoredByPrefix(eventName)
    local matched = eventNameMemo.prefixes[eventName]
    if matched ~= nil then return matched end
    matched = false
    for index = 1, #ignoredEventPrefixes do
        local prefix = ignoredEventPrefixes[index]
        if originalStringSub(eventName, 1, #prefix) == prefix then
            matched = true
            break
        end
    end
    if eventNameMemo.prefixCount >= 2048 then eventNameMemo.prefixes, eventNameMemo.prefixCount = {}, 0 end
    eventNameMemo.prefixes[eventName] = matched
    eventNameMemo.prefixCount = eventNameMemo.prefixCount + 1
    return matched
end`;
const referenceIgnoredHead = `local isIgnoredEvent = function(eventName)
    if not validEventName(eventName) then return false end
    if ignoredEventExact[eventName] == true
        or ((trustedOxCallbackProtocol or trustedXlibCallbackProtocol)
            and isTrustedFrameworkCallbackEvent(eventName))
    then
        return true
    end
    if eventNameMemo.ignoredByPrefix(eventName) then return true end
`;
const ignoredTailMarker = '    if not wailsRuntimeExportsReady then return false end';
assert.ok(ignoredEventHelper.includes(ignoredTailMarker));
const referenceIgnoredEventHelper = referenceIgnoredHead + ignoredEventHelper.slice(ignoredEventHelper.indexOf(ignoredTailMarker));
const ignoredEventConstants = ignoredEventTables.slice(0, ignoredEventTables.indexOf('function eventNameMemo.describe('));
assert.ok(ignoredEventConstants.includes('local ignoredEventPrefixes = {') && !ignoredEventConstants.includes('describe'));
const frameworkIgnoreGateResults = runLuaVector(`
  local nativeTypeOf = type
  ${ignoredEventConstants}
  local function build(previous)
    local nativeType = type
    local trace, counters, stackMode, exportMode = {}, {}, nil, nil
    local trustedOxCallbackProtocol, trustedXlibCallbackProtocol, wailsRuntimeExportsReady = false, false, false
    local function type(value) counters.types = counters.types + 1; return nativeType(value) end
    local originalType, originalStringSub, originalStringGsub = nativeType, string.sub, string.gsub
    local function originalStringLower(value)
      counters.lower = counters.lower + 1
      return string.lower(value)
    end
    local function validationFind(value, pattern)
      counters.find = counters.find + 1
      return string.find(value, pattern)
    end
    local originalStringFind = validationFind
    local function originalPcall(fn, ...)
      trace[#trace + 1] = 'pcall'
      return pcall(fn, ...)
    end
    local function stackReader(level, options)
      assert(level >= 3 and level <= 16 and options == 'S', 'unchanged stack window')
      trace[#trace + 1] = 'info:' .. level .. ':' .. options
      if stackMode == 'missing' then return nil end
      if stackMode == 'throw' then error('stack failure', 0) end
      if (stackMode == 'ox' and level == 3) or (stackMode == 'ox16' and level == 16) then
        return { short_src = '@@OX_LIB/imports/callback/client.lua', source = '@forged.lua' }
      end
      if (stackMode == 'xlib' and level == 3) or (stackMode == 'xlib16' and level == 16) then
        return { source = '@esx_lib/imports/callback/server.lua' }
      end
      if stackMode == 'validation' and level == 3 then
        return { short_src = '@ox_lib/resource/callbacks/shared.lua' }
      end
      if stackMode == 'at17' and level == 17 then error('must never inspect level 17') end
      return { short_src = '@ox_lib/imports/callback/forged.lua' }
    end
    local originalDebugGetInfo = stackReader
    -- No clock: the per-name answer cache (vector below) never fills, so every call still reaches
    -- the export and the trace stays comparable with the pre-cache helper.
    local ignoredEventCache, originalGetGameTimer = { entries = {}, count = 0 }, nil
    local exports = { Wails = {} }
    function exports.Wails:IsInstalledEventIgnored(name)
      assert(self == exports.Wails, 'export receiver identity')
      trace[#trace + 1] = 'export:' .. name
      if exportMode == 'throw' then error('export failure', 0) end
      return exportMode == 'true' or (exportMode == 'configured' and name == 'configured:event')
    end
    local originalExports = exports
    local ignore
    if previous then
      ${referenceValidEventName.replace('local validEventName = function(eventName)',
        'local validEventName = function(eventName)\n    counters.valid = counters.valid + 1')
        .replace('eventName:find(', 'validationFind(eventName, ')}
      ${ignoredEventConstants}
      ${referenceEventNameMemo}
      ${frameworkIgnoreHelper.replace('local function isTrustedFrameworkCallbackEvent(eventName)',
        'local function isTrustedFrameworkCallbackEvent(eventName)\n    counters.helper = counters.helper + 1')}
      ${referenceIgnoredEventHelper}
      ignore = isIgnoredEvent
    else
      ${rpcValidator.replace('local validEventName = function(eventName)',
        'local validEventName = function(eventName)\n    counters.valid = counters.valid + 1')}
      ${ignoredEventTables}
      ${frameworkIgnoreHelper.replace('local function isTrustedFrameworkCallbackEvent(eventName)',
        'local function isTrustedFrameworkCallbackEvent(eventName)\n    counters.helper = counters.helper + 1')}
      ${ignoredEventHelper}
      ignore = isIgnoredEvent
    end
    return function(flags, event, ready, mode, stack)
      trustedOxCallbackProtocol, trustedXlibCallbackProtocol = flags % 2 == 1, flags >= 2
      wailsRuntimeExportsReady, exportMode, stackMode = ready, mode, stack
      if stack == 'unavailable' then originalDebugGetInfo = nil else originalDebugGetInfo = stackReader end
      trace, counters = {}, { valid = 0, helper = 0, types = 0, find = 0, lower = 0 }
      local result = table.pack(pcall(ignore, event))
      local verdict = tostring(result[1]) .. ':' .. result.n .. ':' .. tostring(result[2])
      return verdict, table.concat(trace, '|'), counters
    end
  end
  local old, current, cases, helperCalls = build(true), build(false), 0, 0
  local oldTotals = { valid = 0, helper = 0, types = 0, find = 0, lower = 0 }
  local newTotals = { valid = 0, helper = 0, types = 0, find = 0, lower = 0 }
  local events = {
    {}, { false }, { 17 }, { {} }, { '' }, { string.rep('a', 161) },
    { 'bad' .. string.char(0) .. 'name' }, { 'bad\\rname' }, { 'bad\\nname' },
    { 'ordinary:event' }, { 'configured:event' }, { 'onClientResourceStart' }, { '__cfx_nui:probe' },
    { 'ox_lib:validateCallback' }, { '__ox_cb_inventory:take' }, { '__OX_CB_Mixed:case' },
    { 'xLib:validateCallback' }, { '__xLib_cb_inventory:take' }, { 'txsv:something' }, { string.rep('a', 160) },
    { 'ox_lib:validatecallback' }, { 'xlib:validatecallback' }, { '__cfx_export_probe' },
  }
  local function pattern(name)
    local lower = nativeTypeOf(name) == 'string' and name:lower() or ''
    return lower == 'ox_lib:validatecallback' or lower:sub(1, 8) == '__ox_cb_',
      lower == 'xlib:validatecallback' or lower:sub(1, 10) == '__xlib_cb_'
  end
  for _, ready in ipairs({ false, true }) do
    for _, mode in ipairs({ 'true', 'false', 'throw', 'configured' }) do
      for _, stack in ipairs({ 'ox', 'ox16', 'xlib', 'xlib16', 'validation', 'forged', 'missing', 'unavailable', 'throw', 'at17' }) do
        -- Mutate both captured flags between calls: the gate must never cache their first value.
        for _, flags in ipairs({ 0, 1, 2, 3, 0, 3, 1, 0 }) do
          for _, event in ipairs(events) do
            local oldResult, oldTrace, oldCounts = old(flags, event[1], ready, mode, stack)
            local newResult, newTrace, newCounts = current(flags, event[1], ready, mode, stack)
            assert(oldResult == newResult and oldTrace == newTrace, 'ignore result/export/stack trace changed')
            for _, counter in ipairs({ 'valid', 'helper', 'types', 'find', 'lower' }) do
              oldTotals[counter] = oldTotals[counter] + oldCounts[counter]
              newTotals[counter] = newTotals[counter] + newCounts[counter]
            end
            assert(newCounts.helper <= oldCounts.helper and newCounts.valid <= oldCounts.valid,
              'the record memo never adds helper or validation calls')
            -- The stack is inspected exactly for names that match an enabled callback protocol.
            local name = event[1]
            local oxPattern, xlibPattern = pattern(name)
            local validName = nativeTypeOf(name) == 'string' and #name >= 1 and #name <= 160
              and not name:find('[%z\\r\\n]')
            local wantsHelper = validName and ignoredEventExact[name] ~= true
              and ((flags % 2 == 1 and oxPattern) or (flags >= 2 and xlibPattern))
            assert(newCounts.helper == (wantsHelper and 1 or 0), 'helper only for enabled callback protocols')
            assert(not (flags == 0 and newTrace:find('info:', 1, true)), 'disabled protocols never inspect the stack')
            helperCalls = helperCalls + newCounts.helper
            cases = cases + 1
          end
        end
      end
    end
  end
  -- A first sighting of a name costs one description (find + lower); every later call is a lookup.
  -- Over the whole matrix the memo must come out far cheaper than validating and lowering every call.
  for _, counter in ipairs({ 'valid', 'find' }) do
    assert(newTotals[counter] * 4 < oldTotals[counter], counter .. ' work must drop to a fraction: '
      .. newTotals[counter] .. ' vs ' .. oldTotals[counter])
  end
  assert(newTotals.lower < oldTotals.lower, 'lowering must only remain for enabled callback protocols')
  return cases, helperCalls, oldTotals.valid - newTotals.valid
`, 3);
assert.equal(frameworkIgnoreGateResults[0], 2 * 4 * 10 * 8 * 23, 'case count');
assert.ok(frameworkIgnoreGateResults[1] > 0 && frameworkIgnoreGateResults[2] > 0, 'the vector must reach the helper and save work');

// isIgnoredEvent caches Wails' per-name answer (2026-10-02): every event a resource receives,
// triggers or sends used to cost an export call. The cached helper must answer exactly what the
// uncached one answers for the same configuration, ask at most once per name per 5s window, ask
// again after the window, a clock wrap or a Wails stop, never cache a failed call, and stay bounded.
assert.match(ignoredEventHelper, /now - cache\.resetAt >= 5000 or cache\.count >= 1024/);
assert.match(rpcSource, /stoppedResource == 'Wails' then[\s\S]{0,200}?ignoredEventCache\.entries, ignoredEventCache\.count, ignoredEventCache\.resetAt = \{\}, 0, nil/);
const ignoredEventCacheResults = runLuaVector(`
  local clock, exportCalls, configured, failing = 0, 0, {}, false
  local function originalGetGameTimer() return clock end
  local originalType, originalStringSub, originalStringLower = type, string.sub, string.lower
  local originalPcall, originalStringGsub, originalStringFind = pcall, string.gsub, string.find
  local trustedOxCallbackProtocol, trustedXlibCallbackProtocol, wailsRuntimeExportsReady = false, false, true
  local originalDebugGetInfo = nil
  local ignoredEventCache = { entries = {}, count = 0, resetAt = nil }
  local exports = { Wails = {} }
  function exports.Wails:IsInstalledEventIgnored(name)
    exportCalls = exportCalls + 1
    if failing then error('export failure', 0) end
    return configured[name] == true
  end
  local originalExports = exports
  ${rpcValidator}
  ${ignoredEventTables}
  ${frameworkIgnoreHelper}
  ${ignoredEventHelper}
  local function expected(name) return configured[name] == true end

  -- One export per name inside a window, the same answers as asking every time.
  configured['policy:ignored'] = true
  for _ = 1, 50 do
    assert(isIgnoredEvent('policy:ignored') == true)
    assert(isIgnoredEvent('policy:protected') == false)
  end
  assert(exportCalls == 2, 'one export per name per window, got ' .. exportCalls)

  -- A policy change lands once the window is over, never later.
  configured['policy:ignored'], configured['policy:protected'] = nil, true
  clock = 4999
  assert(isIgnoredEvent('policy:ignored') == true, 'inside the window the cached answer stands')
  clock = 5000
  assert(isIgnoredEvent('policy:ignored') == expected('policy:ignored'))
  assert(isIgnoredEvent('policy:protected') == expected('policy:protected'))
  assert(exportCalls == 4)

  -- A clock that goes backwards (GetGameTimer wrap) restarts the window instead of freezing it.
  clock = 10
  assert(isIgnoredEvent('policy:protected') == true)
  assert(exportCalls == 5)

  -- A failed call answers false like before and is asked again next time.
  failing = true
  assert(isIgnoredEvent('policy:new') == false)
  assert(isIgnoredEvent('policy:new') == false)
  assert(exportCalls == 7, 'a failed call must not be cached')
  failing = false
  configured['policy:new'] = true
  assert(isIgnoredEvent('policy:new') == true)

  -- Bounded: injected code picks its own names.
  for index = 1, 3000 do isIgnoredEvent('flood:' .. index) end
  assert(ignoredEventCache.count <= 1024, 'cache grew to ' .. ignoredEventCache.count)

  -- Static answers never reach the export or the cache.
  local before = exportCalls
  assert(isIgnoredEvent('onClientResourceStart') == true)
  assert(isIgnoredEvent('__cfx_nui:probe') == true)
  assert(exportCalls == before)

  -- Not ready: no export, nothing cached.
  wailsRuntimeExportsReady = false
  assert(isIgnoredEvent('policy:ready-later') == false)
  assert(exportCalls == before and ignoredEventCache.entries['policy:ready-later'] == nil)
  return exportCalls
`, 1);
assert.ok(ignoredEventCacheResults[0] > 0);
console.log("isIgnoredEvent answer cache (real Lua VM): PASS");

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

// Regression (2026-08-29, live false ban): a client still inside the Wails bootstrap window sent
// hardcap:playerActivated on its plaintext name while the server had long since armed the honeypot,
// and the joining player was banned on sight. WaveShield has no such window - their client
// tokenizes on the shared gate alone, so both sides flip together. Tokenizing during bootstrap
// costs nothing: it renames the event, it does not hold the traffic that this branch exists for.
// Regression (2026-08-29, live false ban): a client still inside the Wails bootstrap window sent
// hardcap:playerActivated on its plaintext name while the server had already armed the honeypot,
// and the joining player was banned on sight. WaveShield has no such window - their client
// tokenizes on the shared gate alone, so both sides flip together. Tokenizing during bootstrap
// costs nothing: it renames the event, it does not hold the traffic this branch exists for.
const bootstrapVectorHarness = `
  local sent, sentArgs = {}, {}
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return nil end
  function GetGameTimer() return 5000 end
  function GetNetworkTime() return 5000 end
  function AddEventHandler() return { name = 'x', key = 1 } end
  function RegisterNetEvent() return true end
  function TriggerEvent() return true end
  function TriggerServerEvent(eventName, ...)
    sent[#sent + 1] = eventName
    sentArgs[#sentArgs + 1] = select('#', ...)
  end
  function TriggerLatentServerEvent(eventName) sent[#sent + 1] = eventName end
  exports = { Wails = {} }
  function exports.Wails:ObserveInstalledAction() return true end
`;

const luaBootstrapNoSeed = runLuaVector(`
  GlobalState = {}
  ${bootstrapVectorHarness}
  ${sharedLua}
  TriggerServerEvent('hardcap:playerActivated')
  return #sent, tostring(sent[1]), tostring(sentArgs[1])
`, 3);
assert.deepEqual(
  luaBootstrapNoSeed,
  [1, "hardcap:playerActivated", 0],
  "with no seed the plaintext name is still the real route and must carry no signature",
);

const luaBootstrapSeeded = runLuaVector(`
  GlobalState = { wailsEventSubstitutionSeed = string.rep('ab', 32) }
  ${bootstrapVectorHarness}
  ${sharedLua}
  TriggerServerEvent('hardcap:playerActivated')
  return #sent, tostring(sent[1]), tostring(sentArgs[1])
`, 3);
assert.equal(luaBootstrapSeeded[0], 1, "the bootstrap send must still go out");
assert.notEqual(
  luaBootstrapSeeded[1],
  "hardcap:playerActivated",
  "a bootstrap send must not reach the server on the plaintext name the honeypot watches",
);
assert.equal(
  luaBootstrapSeeded[2],
  1,
  "the bootstrap send must carry its routing signature like every other tokenized trigger",
);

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

// A resource that packs its own payload and calls the raw network bridges (sky_phone's
// bridge/network.lua, for its only callback channel) never reaches the wrapped TriggerServerEvent, so
// its event used to arrive under the plaintext name the honeypot watches. The bridges now get the same
// decision as the public API, applied to the packed payload. The harness is Cfx's own shape: the
// public functions pack with msgpack.pack_args and call the bridge through a global lookup, and a
// packed call is one MessagePack array of its arguments.
const bridgeVectorHarness = (seedLine) => `
  ${seedLine}
  local sent, intents, callbacks = {}, {}, {}
  source = 0
  function IsDuplicityVersion() return false end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetInvokingResource() return __wailsTestInvokingResource end
  function GetGameTimer() return 5000 end
  function GetNetworkTime() return 5000 end
  function GetResourceMetadata(resource, key)
    return resource == 'cross_resource' and key == 'wails_shared_integration' and '6' or nil
  end
  function GetResourceState(resource) return resource == 'cross_resource' and 'started' or 'missing' end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return { name = eventName, key = #callbacks[eventName] }
  end
  function RegisterNetEvent() return true end
  function TriggerEventInternal(eventName, ...)
    for _, callback in ipairs(callbacks[eventName] or {}) do callback(...) end
  end
  function TriggerEvent(eventName, ...) return TriggerEventInternal(eventName, ...) end

  local function encodeValue(value)
    local kind = type(value)
    if value == nil then return '\\192' end
    if kind == 'boolean' then return value and '\\195' or '\\194' end
    if kind == 'number' then
      if value >= 0 and value < 128 then return string.char(value) end
      return '\\205' .. string.char(value // 256, value % 256)
    end
    local length = #value
    if length < 32 then return string.char(160 + length) .. value end
    return '\\217' .. string.char(length) .. value
  end
  msgpack = {
    pack_args = function(...)
      local count = select('#', ...)
      local out = {}
      if count < 16 then out[1] = string.char(144 + count)
      else out[1] = '\\220' .. string.char(count // 256, count % 256) end
      for index = 1, count do out[#out + 1] = encodeValue((select(index, ...))) end
      return table.concat(out)
    end,
  }
  local function decodeArgs(payload)
    local head, position, count = payload:byte(1), 2, 0
    if head >= 144 and head <= 159 then count = head - 144
    elseif head == 220 then count, position = payload:byte(2) * 256 + payload:byte(3), 4
    else error('payload is not an array: ' .. tostring(head)) end
    local out = { n = count }
    for index = 1, count do
      local marker = payload:byte(position)
      if marker == 192 then position = position + 1
      elseif marker == 194 or marker == 195 then out[index], position = marker == 195, position + 1
      elseif marker < 128 then out[index], position = marker, position + 1
      elseif marker == 205 then
        out[index], position = payload:byte(position + 1) * 256 + payload:byte(position + 2), position + 3
      elseif marker >= 160 and marker <= 191 then
        local length = marker - 160
        out[index], position = payload:sub(position + 1, position + length), position + 1 + length
      elseif marker == 217 then
        local length = payload:byte(position + 1)
        out[index], position = payload:sub(position + 2, position + 1 + length), position + 2 + length
      else error('unsupported marker ' .. tostring(marker)) end
    end
    assert(position == #payload + 1, 'bytes left behind the last argument')
    return out
  end

  function TriggerServerEventInternal(eventName, payload, length)
    sent[#sent + 1] = { name = eventName, payload = payload, length = length }
  end
  function TriggerLatentServerEventInternal(eventName, payload, length, bps)
    sent[#sent + 1] = { name = eventName, payload = payload, length = length, bps = bps, latent = true }
  end
  function TriggerServerEvent(eventName, ...)
    local payload = msgpack.pack_args(...)
    return TriggerServerEventInternal(eventName, payload, payload:len())
  end
  function TriggerLatentServerEvent(eventName, bps, ...)
    local payload = msgpack.pack_args(...)
    return TriggerLatentServerEventInternal(eventName, payload, payload:len(), bps)
  end
  local rawServerBridge, rawLatentBridge = TriggerServerEventInternal, TriggerLatentServerEventInternal

  exports = { Wails = {} }
  function exports.Wails:RegisterInstalledEventBridge()
    return function(eventName, _, _, rpcName)
      intents[#intents + 1] = eventName .. '|' .. tostring(rpcName)
      return eventName ~= '__cfx_export_Wails_forged'
    end
  end
  function exports.Wails:ObserveInstalledAction() return true end
`;

const luaRawBridgeResults = runLuaVector(`
  ${bridgeVectorHarness("GlobalState = { wailsEventSubstitutionSeed = string.rep('ab', 32) }")}
  ${sharedLua}
  assert(TriggerServerEventInternal ~= rawServerBridge, 'the raw network bridge must be routed')
  assert(TriggerLatentServerEventInternal ~= rawLatentBridge, 'the raw latent bridge must be routed')
  local managed = function(source)
    return assert(load('return function(...) ' .. source .. ' end', '@managed_resource/network.lua'))()
  end

  -- Before Wails is ready the bridge tokenizes like the public bootstrap send does.
  local bootPayload = msgpack.pack_args('x', 7)
  TriggerServerEventInternal('boot:event', bootPayload, #bootPayload)
  assert(#sent == 1 and sent[1].name ~= 'boot:event', 'a bootstrap bridge send must leave the plaintext name')
  local boot = decodeArgs(sent[1].payload)
  assert(boot.n == 3 and type(boot[1]) == 'string' and #boot[1] > 0, 'signature must lead the arguments')
  assert(boot[2] == 'x' and boot[3] == 7, 'arguments must follow the signature unchanged')
  assert(sent[1].length == #sent[1].payload, 'the length argument must describe the rewritten payload')

  ${activateLuaInstalledRuntime}
  sent = {}

  -- A call from the resource's own file: routed, signed, intent registered.
  managed('local p = msgpack.pack_args(...) TriggerServerEventInternal("inventory:bridge", p, #p)')('a', 1, nil, true, 'd')
  assert(#sent == 1 and sent[1].name ~= 'inventory:bridge')
  local routed = decodeArgs(sent[1].payload)
  assert(routed.n == 6 and type(routed[1]) == 'string')
  assert(routed[2] == 'a' and routed[3] == 1 and routed[4] == nil and routed[5] == true and routed[6] == 'd',
    'nil holes and value types must survive the splice')
  assert(sent[1].length == #sent[1].payload)
  assert(intents[1] == 'inventory:bridge|', 'the bridge intent names the event: ' .. tostring(intents[1]))

  -- Latent: bps and length are carried over.
  managed('local p = msgpack.pack_args(...) TriggerLatentServerEventInternal("inventory:bridge", p, #p, 4096)')('big')
  assert(sent[2].latent == true and sent[2].bps == 4096 and sent[2].name ~= 'inventory:bridge')
  assert(decodeArgs(sent[2].payload).n == 2 and sent[2].length == #sent[2].payload)

  -- The public API goes through the same bridge afterwards and must be signed exactly once.
  managed('TriggerServerEvent("inventory:take", 7)')()
  assert(#sent == 3 and sent[3].name ~= 'inventory:take')
  local publicCall = decodeArgs(sent[3].payload)
  assert(publicCall.n == 2 and type(publicCall[1]) == 'string' and publicCall[2] == 7,
    'a call through the public wrapper must not be signed twice')
  managed('TriggerLatentServerEvent("inventory:take", 2048, 8)')()
  assert(sent[4].latent == true and sent[4].bps == 2048 and decodeArgs(sent[4].payload).n == 2)
  assert(#intents == 4, 'a routed public call must not register a second intent at the bridge')

  -- Array header boundaries: no arguments, fixarray 15 -> array16, and past it.
  managed('local p = msgpack.pack_args() TriggerServerEventInternal("inventory:bridge", p, #p)')()
  assert(decodeArgs(sent[5].payload).n == 1)
  local fifteen, twenty = {}, {}
  for index = 1, 15 do fifteen[index] = index end
  for index = 1, 20 do twenty[index] = index end
  managed('local p = msgpack.pack_args(...) TriggerServerEventInternal("inventory:bridge", p, #p)')(table.unpack(fifteen))
  local fifteenOut = decodeArgs(sent[6].payload)
  assert(fifteenOut.n == 16 and fifteenOut[2] == 1 and fifteenOut[16] == 15)
  assert(sent[6].payload:byte(1) == 220, 'fifteen arguments plus the signature need an array16 header')
  managed('local p = msgpack.pack_args(...) TriggerServerEventInternal("inventory:bridge", p, #p)')(table.unpack(twenty))
  local twentyOut = decodeArgs(sent[7].payload)
  assert(twentyOut.n == 21 and twentyOut[2] == 1 and twentyOut[21] == 20)

  -- A framework callback transport binds its callback name.
  managed('local p = msgpack.pack_args(...) TriggerServerEventInternal("esx:triggerServerCallback", p, #p)')('inventory:get', 3)
  assert(intents[#intents] == 'esx:triggerServerCallback|inventory:get', tostring(intents[#intents]))
  assert(#sent == 8 and decodeArgs(sent[8].payload).n == 3)

  -- Ignored events, and a name Wails refuses, behave as on the public path.
  local ignoredPayload = msgpack.pack_args('keep', 1)
  managed('local p = msgpack.pack_args(...) TriggerServerEventInternal("mapmanager:changeGameType", p, #p)')('keep', 1)
  assert(sent[9].name == 'mapmanager:changeGameType' and sent[9].payload == ignoredPayload,
    'an ignored event must reach the primitive untouched')
  local before = #sent
  managed('local p = msgpack.pack_args(...) TriggerServerEventInternal("__cfx_export_Wails_forged", p, #p)')(1)
  assert(#sent == before, 'a refused bridge intent must not send')

  -- Code with no frame of this resource's files: reported by the public path, dropped here too.
  local unmanagedPayload = msgpack.pack_args('x')
  TriggerServerEventInternal('inventory:executor', unmanagedPayload, #unmanagedPayload)
  assert(#sent == before, 'a bridge call without a managed caller must not send')

  return #sent, #intents, boot.n, routed.n, fifteenOut.n
`, 5);
assert.deepEqual(luaRawBridgeResults, [9, 9, 3, 6, 16]);

const luaRawBridgeNoSeedResults = runLuaVector(`
  ${bridgeVectorHarness('GlobalState = {}')}
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  sent = {}
  local payload = msgpack.pack_args('x', 1)
  TriggerServerEventInternal('hardcap:playerActivated', payload, #payload)
  assert(#sent == 1 and sent[1].name == 'hardcap:playerActivated' and sent[1].payload == payload,
    'before the seed lands the plaintext route is the real one and must carry no signature')
  return #sent
`, 1);
assert.deepEqual(luaRawBridgeNoSeedResults, [1]);

// The splice relies on a packed call being one array. A runtime whose msgpack.pack_args does not
// produce that layout (or has none) must keep the primitive exactly as Cfx made it.
const luaRawBridgeLayoutResults = runLuaVector(`
  ${bridgeVectorHarness("GlobalState = { wailsEventSubstitutionSeed = string.rep('ab', 32) }")}
  msgpack = { pack_args = function(...) return table.concat({ ... }, '') end }
  ${sharedLua}
  ${activateLuaInstalledRuntime}
  return TriggerServerEventInternal == rawServerBridge and TriggerLatentServerEventInternal == rawLatentBridge
    and 'untouched' or 'routed'
`, 1);
assert.deepEqual(luaRawBridgeLayoutResults, ["untouched"]);

// Run the shipped substitution against its former byte loop. Every byte, unmapped controls,
// percent replacements and tostring inputs must survive exactly, with only one return value.
const luaEventSubstitutionSource = sharedLua.slice(
  sharedLua.indexOf("local function generateSubstitution(key)"),
  sharedLua.indexOf("local function eventTokenizationReady()"),
);
assert.ok(luaEventSubstitutionSource.includes("local function substituteString(value, table_)"));
const luaEventSubstitutionResults = runLuaVector(`
  local originalTostring = tostring
  local subCalls, gsubCalls, checked = 0, 0, 0
  local originalStringSub = function(...)
    subCalls = subCalls + 1
    return string.sub(...)
  end
  local originalStringGsub = function(...)
    gsubCalls = gsubCalls + 1
    return string.gsub(...)
  end
  ${luaEventSubstitutionSource}
  local function reference(value, mapping)
    value = tostring(value)
    local parts = {}
    for index = 1, #value do
      local char = string.sub(value, index, index)
      parts[index] = mapping[char] or char
    end
    return table.concat(parts)
  end
  local function check(value, mapping)
    local expected = reference(value, mapping)
    local result = table.pack(substituteString(value, mapping))
    assert(result.n == 1, 'substitution leaked the gsub match count')
    assert(result[1] == expected, 'substitution changed the exact bytes')
    checked = checked + 1
  end
  local bytes = {}
  for byte = 0, 255 do bytes[#bytes + 1] = string.char(byte) end
  local allBytes = table.concat(bytes)
  local maps = { { ['a'] = '%1', ['%'] = '%%', ['b'] = false, ['c'] = '' }, {} }
  for _, seed in ipairs({ string.rep('ab', 32), '0123456789abcdef', string.rep('%', 32) }) do
    local forward, inverse = generateSubstitution(seed)
    maps[#maps + 1] = forward
    maps[#maps + 1] = inverse
    assert(substituteString(substituteString(allBytes, forward), inverse) == allBytes)
  end
  subCalls, gsubCalls = 0, 0
  for _, mapping in ipairs(maps) do
    for byte = 0, 255 do check(string.char(byte), mapping) end
    check(allBytes, mapping)
    check('', mapping)
    check('_WS:inventory:take%0%1%%', mapping)
    check(string.rep('a:b%', 64), mapping)
    check(string.char(0, 10, 13, 92, 94, 195, 164, 240, 159, 142, 174), mapping)
    check(nil, mapping)
    check(false, mapping)
    check(true, mapping)
    check(12345, mapping)
    check(setmetatable({}, { __tostring = function() return 'a%b:c' end }), mapping)
  end
  assert(subCalls == 0, 'event substitution returned to a virtualized per-byte substring loop')
  assert(gsubCalls == checked, 'each substitution must use exactly one captured C call')
  return checked
`, 1);
assert.deepEqual(luaEventSubstitutionResults, [2128]);

const convertEventSource = rpcBlock('local function convertEvent(eventName)', '\nlocal function unconvertEvent');
const previousConvertEventSource = `local function convertEvent(eventName)
    if not eventTokenizationReady() then return nil end
    return substituteString('_WS:' .. originalTostring(eventName), eventSubstitution)
end
`;
assert.match(convertEventSource, /local tokenName, substitution = '_WS:' \.\. originalTostring\(eventName\), eventSubstitution/);
assert.match(convertEventSource, /return \(originalStringGsub\(originalTostring\(tokenName\), '\.', substitution\)\)/);
assert.doesNotMatch(convertEventSource, /eventTokenizationReady\(|substituteString\(/);
const convertHelpers = rpcBlock('local function substituteString(value, table_)', '\nlocal function unconvertEvent');
const convertFactory = (source) => `function()
    local eventSubstitution, eventInverseSubstitution
    local counts, trace, mode, token
    local function replacementGsub(value, pattern, mapping)
        counts.gsub = counts.gsub + 1
        trace[#trace + 1] = 'replacement-gsub'
        return string.gsub(value, pattern, mapping)
    end
    local originalStringGsub
    local function originalTostring(value)
        counts.tostring = counts.tostring + 1
        return tostring(value)
    end
    ${source.replace('local function substituteString(value, table_)',
      'local function substituteString(value, table_)\n    counts.substitute = counts.substitute + 1')
      .replace('local function eventTokenizationReady()',
        'local function eventTokenizationReady()\n    counts.ready = counts.ready + 1')}
    return function(value, forward, inverse, selectedMode)
        eventSubstitution, eventInverseSubstitution = forward, inverse
        counts, trace, mode, token = { ready = 0, substitute = 0, tostring = 0, gsub = 0, meta = 0 }, {}, selectedMode, {}
        originalStringGsub = function(text, pattern, mapping)
            counts.gsub = counts.gsub + 1
            trace[#trace + 1] = 'original-gsub'
            return string.gsub(text, pattern, mapping)
        end
        local stringMeta = debug.getmetatable('')
        local previousStringTostring = stringMeta.__tostring
        if mode ~= 'plain' then
            stringMeta.__tostring = function(text)
                counts.meta = counts.meta + 1
                trace[#trace + 1] = 'tostring:' .. counts.meta
                local first = counts.meta == 1
                if (mode == 'error-first' and first) or (mode == 'error-second' and not first) then error(token, 0) end
                if (mode == 'map-first' and first) or (mode == 'map-second' and not first) then
                    eventSubstitution = { ['e'] = 'CHANGED', ['%'] = '%%' }
                end
                if (mode == 'gsub-first' and first) or (mode == 'gsub-second' and not first) then
                    originalStringGsub = replacementGsub
                end
                if mode == 'inverse-first' then eventInverseSubstitution = nil end
                return text .. '%'
            end
        end
        local result = table.pack(pcall(convertEvent, value))
        stringMeta.__tostring = previousStringTostring
        if result[2] == token then result[2] = 'error-token'
        elseif not result[1] and type(result[2]) == 'string' then result[2] = result[2]:gsub('^.-:%d+: ', '') end
        return result, counts, table.concat(trace, '|')
    end
end`;
const convertEventResults = runLuaVector(`
  local factories = { ${convertFactory(convertHelpers.replace(convertEventSource, previousConvertEventSource))},
      ${convertFactory(convertHelpers)} }
  local previous, current, cases = factories[1](), factories[2](), 0
  local bytes = {}
  for index = 0, 255 do bytes[#bytes + 1] = string.char(index) end
  local inputs = { {}, { false }, { true }, { 17 }, { '' }, { 'inventory:take' },
      { 'esx:triggerServerCallback' }, { '_WS:percent%0%1%%' }, { table.concat(bytes) },
      { string.rep('e', 160) }, { string.rep('e', 161) }, { 'bad' .. string.char(0, 10, 13) },
      { setmetatable({}, { __tostring = function() return 'object:event' end }) },
      { setmetatable({}, { __tostring = function() error('object tostring failed', 0) end }) } }
  for _, mapping in ipairs({ {}, { ['e'] = '%1', ['%'] = '%%', ['a'] = false }, false }) do
    for readiness = 0, 3 do
      local forward, inverse
      if readiness % 2 == 1 then forward = mapping end
      if readiness >= 2 then inverse = {} end
      for _, mode in ipairs({ 'plain', 'suffix', 'error-first', 'error-second', 'map-first', 'map-second',
          'gsub-first', 'gsub-second', 'inverse-first' }) do
        for _, input in ipairs(inputs) do
          local oldResult, oldCounts, oldTrace = previous(input[1], forward, inverse, mode)
          local newResult, newCounts, newTrace = current(input[1], forward, inverse, mode)
          assert(oldResult.n == newResult.n and oldResult.n == 2, 'exactly one return or error value')
          assert(oldResult[1] == newResult[1] and oldResult[2] == newResult[2], 'token bytes or error changed')
          assert(oldTrace == newTrace, 'tostring/mapping/gsub order changed')
          for _, key in ipairs({ 'tostring', 'gsub', 'meta' }) do assert(oldCounts[key] == newCounts[key], key) end
          assert(oldCounts.ready == 1 and newCounts.ready == 0 and newCounts.substitute == 0)
          if readiness == 3 and mode == 'plain' and oldCounts.tostring == 2 then
            assert(oldCounts.substitute == 1 and newCounts.tostring == 2 and newCounts.gsub == 1)
          end
          cases = cases + 1
        end
      end
    end
  end
  return cases
`, 1);
assert.deepEqual(convertEventResults, [1512]);
console.log('Shared event conversion: PASS (1512 byte/readiness/metamethod/error-order cases; two helper calls removed, both tostring calls retained)');

// The server route is tokenized now, so this vector covers the switchover rather than the old
// consume policy: while no seed exists the plaintext name is still the real route and must stay
// open, and once the seed lands the plaintext name becomes a honeypot while legitimate traffic
// arrives on convertEvent(name) behind a single-use signature.
const luaServerGateResults = runLuaVector(`
  local callbacks = {}
  local callbackCalls, nativeRemoveCalls, now = 0, 0, 1000
  local violations = {}
  GlobalState = {}
  source = 0
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetNetworkTime() return now end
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
  function exports.Wails:ReportInstalledEventViolation(_, violation)
    violations[#violations + 1] = violation
    return true
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}

  -- No seed yet: the plaintext route is the only route and must keep working.
  RegisterNetEvent('inventory:take', function() callbackCalls = callbackCalls + 1 end)
  source = 44
  for _, callback in pairs(callbacks['inventory:take']) do callback(7) end
  local preSeedCalls, preSeedViolations = callbackCalls, #violations

  -- Seed lands. Registering a further handler is what re-derives the substitution and installs
  -- the tokenized dispatcher, mirroring a resource that starts after Wails.
  GlobalState.wailsEventSubstitutionSeed = string.rep('ab', 32)
  RegisterNetEvent('inventory:take', function() callbackCalls = callbackCalls + 1 end)

  -- Plaintext arrival from a client is now a reported violation and must not reach any callback.
  callbackCalls = 0
  for _, callback in pairs(callbacks['inventory:take']) do callback(7) end
  local honeypotCalls, honeypotViolation = callbackCalls, violations[#violations]

  -- Locate the tokenized handler the wrapper registered and drive it with a fresh signature.
  local tokenName
  for name in pairs(callbacks) do
    if name ~= 'inventory:take' and name ~= 'inventory:temporary' then tokenName = name end
  end
  local alphabet = ''
  for index = 32, 126 do
    local char = string.char(index)
    if char ~= '^' and char ~= ' ' and char ~= string.char(92) then alphabet = alphabet .. char end
  end
  local shuffled, hash = {}, 0
  for index = 1, #alphabet do shuffled[index] = alphabet:sub(index, index) end
  local seed = string.rep('ab', 32)
  for index = 1, #seed do hash = (hash * 31 + seed:byte(index)) % 2 ^ 32 end
  for index = 1, #shuffled do
    local swapWith = (hash % (#shuffled - index + 1)) + index
    shuffled[index], shuffled[swapWith] = shuffled[swapWith], shuffled[index]
    hash = hash + index
  end
  local substitution = {}
  for index = 1, #alphabet do substitution[alphabet:sub(index, index)] = shuffled[index] end
  local function encrypt(value)
    local parts = {}
    for index = 1, #value do
      local char = value:sub(index, index)
      parts[index] = substitution[char] or char
    end
    return table.concat(parts)
  end

  callbackCalls = 0
  local signature = encrypt(string.format('%d:%d', now, 4242))
  for _, callback in pairs(callbacks[tokenName] or {}) do callback(signature, 7) end
  local tokenizedCalls = callbackCalls

  -- The same signature a second time is a replay, not a delivery.
  callbackCalls = 0
  for _, callback in pairs(callbacks[tokenName] or {}) do callback(signature, 7) end
  local replayCalls, replayViolation = callbackCalls, violations[#violations]

  return preSeedCalls, preSeedViolations, honeypotCalls, honeypotViolation,
    tokenizedCalls, replayCalls, replayViolation
`, 7);
assert.deepEqual(luaServerGateResults, [
  1, 0,
  0, "plaintext_route",
  2,
  0, "signature_replayed",
]);

// The customer regression (2026-10-03): the managed block no longer depends on Wails, so a
// resource above `ensure Wails` registers every handler before the seed exists, and nothing
// registers afterwards. The seed then arrives only through the GlobalState change handler. Before
// the fix no tokenized route was ever created and every client->server event of that resource
// vanished for the whole boot. Second half: `restart Wails` publishes a new seed while the resource
// keeps running - the routes must move to the new names and the old ones must stop answering.
const luaSeedFollowResults = runLuaVector(`
  local callbacks, seedHandlers = {}, {}
  local callbackCalls, now = 0, 1000
  local violations = {}
  GlobalState = {}
  source = 0
  function IsDuplicityVersion() return true end
  function GetCurrentResourceName() return 'managed_resource' end
  function GetGameTimer() return now end
  function GetNetworkTime() return now end
  function AddEventHandler(eventName, callback)
    callbacks[eventName] = callbacks[eventName] or {}
    callbacks[eventName][#callbacks[eventName] + 1] = callback
    return { name = eventName, key = #callbacks[eventName] }
  end
  function RegisterNetEvent() return true end
  RegisterServerEvent = RegisterNetEvent
  function RemoveEventHandler(handle)
    if type(handle) == 'table' and callbacks[handle.name] then callbacks[handle.name][handle.key] = nil end
  end
  function AddStateBagChangeHandler(key, bagName, handler)
    assert(key == 'wailsEventSubstitutionSeed' and bagName == 'global')
    seedHandlers[#seedHandlers + 1] = handler
    return #seedHandlers
  end
  exports = { Wails = {} }
  function exports.Wails:ReportInstalledEventViolation(_, violation)
    violations[#violations + 1] = violation
    return true
  end
  function exports.Wails:ObserveInstalledAction() return true end
  ${sharedLua}

  local function publishSeed(seed)
    -- FiveM runs the change handler before the new value is readable from the bag.
    for _, handler in ipairs(seedHandlers) do handler('global', 'wailsEventSubstitutionSeed', seed, 0, false) end
    GlobalState.wailsEventSubstitutionSeed = seed
  end
  local function live(name)
    local count = 0
    for _ in pairs(callbacks[name] or {}) do count = count + 1 end
    return count
  end
  local function encryptFor(seed, value)
    local alphabet = ''
    for index = 32, 126 do
      local char = string.char(index)
      if char ~= '^' and char ~= ' ' and char ~= string.char(92) then alphabet = alphabet .. char end
    end
    local shuffled, hash = {}, 0
    for index = 1, #alphabet do shuffled[index] = alphabet:sub(index, index) end
    for index = 1, #seed do hash = (hash * 31 + seed:byte(index)) % 2 ^ 32 end
    for index = 1, #shuffled do
      local swapWith = (hash % (#shuffled - index + 1)) + index
      shuffled[index], shuffled[swapWith] = shuffled[swapWith], shuffled[index]
      hash = hash + index
    end
    local substitution, parts = {}, {}
    for index = 1, #alphabet do substitution[alphabet:sub(index, index)] = shuffled[index] end
    for index = 1, #value do
      local char = value:sub(index, index)
      parts[index] = substitution[char] or char
    end
    return table.concat(parts)
  end
  local function tokenFor(seed, eventName) return encryptFor(seed, '_WS:' .. eventName) end
  local function deliver(name, ...)
    callbackCalls = 0
    for _, callback in pairs(callbacks[name] or {}) do callback(...) end
    return callbackCalls
  end

  -- Everything registers before Wails exists; nothing registers afterwards.
  RegisterNetEvent('inventory:take', function() callbackCalls = callbackCalls + 1 end)
  RegisterNetEvent('garage:open', function() callbackCalls = callbackCalls + 1 end)
  source = 44
  local seedA, seedB = string.rep('ab', 32), string.rep('cd', 32)
  local function routesFor(seed) return live(tokenFor(seed, 'inventory:take')) + live(tokenFor(seed, 'garage:open')) end
  local routesBeforeSeed = routesFor(seedA)

  publishSeed(seedA)
  local routesAfterSeed = routesFor(seedA)
  local tokenA = tokenFor(seedA, 'inventory:take')
  local deliveredA = deliver(tokenA, encryptFor(seedA, string.format('%d:%d', now, 5001)), 7)
  local deliveredGarageA = deliver(tokenFor(seedA, 'garage:open'), encryptFor(seedA, string.format('%d:%d', now, 5002)))
  local violationsAfterA = #violations

  -- restart Wails: new seed, same resource VM.
  now = now + 500
  publishSeed(seedB)
  local routesAfterReseed = routesFor(seedB) * 10 + routesFor(seedA)
  local staleDelivered = deliver(tokenA, encryptFor(seedA, string.format('%d:%d', now, 5003)), 7)
  local deliveredB = deliver(tokenFor(seedB, 'inventory:take'), encryptFor(seedB, string.format('%d:%d', now, 5004)), 7)
  local violationsAfterB = #violations

  -- Once both sides hold the seed the plaintext name is still the honeypot.
  local plaintextDelivered = deliver('inventory:take', 7)

  return routesBeforeSeed, routesAfterSeed, deliveredA, deliveredGarageA, violationsAfterA,
    routesAfterReseed, staleDelivered, deliveredB, violationsAfterB,
    plaintextDelivered, violations[#violations]
`, 11);
assert.deepEqual(luaSeedFollowResults, [
  0, 2, 1, 1, 0,
  20, 0, 1, 0, // 20: both routes on the new names, none left on the old ones
  0, "plaintext_route",
], "a seed published after registration must create the tokenized routes, and a new seed must move them");
console.log('Shared seed follow: PASS (late seed creates routes, reseed moves them, old names go dark)');

const luaYieldingSiblingResults = runLuaVector(`
  local callbacks, suspended = {}, {}
  local order, violationCalls = '', 0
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
  function exports.Wails:ReportInstalledEventViolation()
    violationCalls = violationCalls + 1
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
  return beforeResume, order, violationCalls, #callbacks['inventory:yielding']
`, 4);
// Sibling yield isolation is unchanged; the third value now asserts that with no seed present
// the plaintext route stays open and reports nothing.
assert.deepEqual(luaYieldingSiblingResults, ["ab", "abc", 0, 1]);

const legacyActionMappings = {
  tutorial: ["NetworkStartSoloTutorialSession", "NetworkEndTutorialSession"],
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

// Pass-through layer vs decisions. shared.lua carries no Luraph attribute, macro or dev shim at all (owner call
// 2026-11-05: the file is obfuscated by the Wails Obfuscator, which reads none of them). A pass-through never
// tail-calls into code that runs provenance.check: that walk skips its callsite check when the outermost
// shared.lua frame was tail-called.
{
  assert.doesNotMatch(sharedLua, /LPH_|\bPRESET\(|\bVM\(|ERROR_HANDLING|LPH DEV SHIM/, "shared.lua carries no Luraph attribute, macro or dev shim");
  for (const name of [
    "managedCallerInfo", "sendObservation", "injectedLocalTriggerBlocked", "reportInjectedCall",
    "foreignLocalDispatchBlocked", "triggerNetEventLocally", "sendManagedServerEvent",
    "sendManagedLatentServerEvent", "plaintextRouteRejected", "consumeRoutingSignature",
    "dispatchTokenizedEvent", "isTrustedFrameworkCallbackEvent", "reportForeignLocalTrigger",
    "installedResourceCrossResourceLocalCallback", "authorizeInstalledServerEvent",
    "dispatchInstalledServerEvent", "bootstrapServerSend",
  ]) {
    assert.match(sharedLua, new RegExp(`local function ${name}\\(`), `${name} must stay a local function`);
  }
  for (const name of [
    "provenance.check", "provenance.classify", "provenance.frameVerdict", "provenance.callsite",
    "provenance.judgeFunction", "executorGuard.checkThread", "executorGuard.scan", "executorGuard.report",
    "slotWatch.check",
  ]) {
    assert.match(sharedLua, new RegExp(`function ${name.replace(".", "\\.")}\\(`), `${name} must stay a function of its own`);
  }
  assert.match(sharedLua, /generateRoutingSignature = function\(\)/, "the routing signature stays a function of its own");
  assert.match(sharedLua, /function slotWatch\.check\(\)/);
  assert.match(sharedLua, /function executorGuard\.scan\(environment, where\)/);
  assert.match(sharedLua, /function slotWatch\.judge\(group, index, current\)\n/, "the slot judgement stays a function of its own");
  assert.doesNotMatch(
    sharedLua,
    /return (?:reportInjectedCall|executorGuard\.checkThread|sendObservation|observe|injectedLocalTriggerBlocked)\(/,
    "a pass-through must call the guards as statements, never as tail calls",
  );
  assert.ok(sharedLua.startsWith("local isServer = IsDuplicityVersion()\n"), "shared.lua starts with real code, no header ahead of it");
  // The once-a-second driver and the WailsIsAlive answer are pass-through; the scan and the slot
  // watch they schedule are called as statements.
  assert.match(sharedLua, /originalCreateThread\(function\(\)\s*local tick = 0/,
    "the shared driver loop is pass-through layer");
  assert.match(sharedLua, /originalExports\('WailsIsAlive', function\(\)/);
  assert.match(sharedLua, /\n\s*executorGuard\.scan\(executorGuard\.resourceGlobals, 'global'\)\n/);
  assert.match(sharedLua, /if tick % 5 == 2 then slotWatch\.check\(\) end/);
}

// On the client Wails acts only on the provenance-checked observations; an unconsumed native stays
// unwrapped there and the server side is unchanged. The tutorial start/end are consumed (AntiSoloSession
// holder) and have a dedicated client hook that is run in test-tutorial-holder.mjs.
assert.doesNotMatch(sharedLua, /installHook\('Network(?:StartSolo|End)TutorialSession'/,
  "the tutorial natives use their own hook, not the throttled generic one");
for (const isServer of [false, true]) {
  runLuaVector(`
    local isServer = ${isServer}
    local events = {}
    local function observe(action, name, target, detail)
      assert(target == true)
      events[#events + 1] = action .. ':' .. name .. ':' .. tostring(detail)
    end
    local function visible() events[#events + 1] = 'visible'; return 10 end
    SetVehicleFixed = visible
    function SetPlayerModel() events[#events + 1] = 'model'; return 9 end
    ${rpcBlock('local hookArgument = {', '\nlocal provenanceCheckedNatives')}
    ${rpcBlock('local provenanceCheckedNatives = {', '\nlocal function sendObservation(action, nativeName, target, detail)')}
    ${rpcBlock('local function installHook(', '\nlocal function installEntityIntentHook(')}
    installHook('SetPlayerModel', 'appearance', nil)
    installHook('SetVehicleFixed', 'appearance', nil, hookArgument.second)
    assert((SetVehicleFixed == visible) == not isServer, 'an unconsumed native is wrapped on the server only')
    assert(SetPlayerModel() == 9 and SetVehicleFixed(1, false) == 10)
    local expected = isServer and 'appearance:SetPlayerModel:nil|model|appearance:SetVehicleFixed:false|visible'
      or 'appearance:SetPlayerModel:nil|model|visible'
    assert(table.concat(events, '|') == expected, table.concat(events, '|'))
  `, 0);
}
const tutorialJsEvents = [];
const tutorialJsStart = function () { tutorialJsEvents.push("start"); return 7; };
const tutorialJsRuntime = {
  isServer: false,
  observe(action, name, target, detail) {
    assert.equal(target, true);
    tutorialJsEvents.push(`${action}:${name}:${detail}`);
  },
  NetworkStartSoloTutorialSession: tutorialJsStart,
  NetworkEndTutorialSession() { tutorialJsEvents.push("end"); return 8; },
  SetPlayerModel() { tutorialJsEvents.push("model"); return 9; },
  playerTarget: () => true,
};
const jsWrapStart = sharedJs.indexOf("  const clientObservedNatives = new Set([");
const jsTutorialStart = sharedJs.indexOf('  if (!isServer) {\n    wrap("NetworkStartSoloTutorialSession"');
assert.ok(jsWrapStart >= 0 && jsTutorialStart >= 0);
vm.runInNewContext(sharedJs.slice(jsWrapStart, sharedJs.indexOf("  function wrapEntityIntent(", jsWrapStart))
  + sharedJs.slice(jsTutorialStart, sharedJs.indexOf('  wrap("SetVehicleNumberPlateText"', jsTutorialStart)), tutorialJsRuntime);
assert.notEqual(tutorialJsRuntime.NetworkStartSoloTutorialSession, tutorialJsStart, "client tutorial natives are observed");
assert.equal(tutorialJsRuntime.NetworkStartSoloTutorialSession(), 7);
assert.equal(tutorialJsRuntime.NetworkEndTutorialSession(), 8);
assert.equal(tutorialJsRuntime.SetPlayerModel(), 9);
assert.deepEqual(tutorialJsEvents, [
  "tutorial:NetworkStartSoloTutorialSession:true", "start",
  "tutorial:NetworkEndTutorialSession:false", "end",
  "appearance:SetPlayerModel:undefined", "model",
]);
// The client hook sets of shared.lua and shared.js are client.lua's provenance-checked natives.
{
  const luaSet = rpcBlock('local provenanceCheckedNatives = {', '\n}');
  const jsSet = sharedJs.slice(jsWrapStart, sharedJs.indexOf("]);", jsWrapStart));
  const clientSetStart = clientLua.indexOf("Trusted.ProvenanceCheckedObservationNatives = {");
  const clientSet = clientLua.slice(clientSetStart, clientLua.indexOf("\n    }", clientSetStart));
  const names = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]).sort();
  const expected = names(clientSet, /(\w+) = true/g);
  assert.ok(expected.length >= 23);
  assert.deepEqual(names(luaSet, /(\w+) = true/g), expected);
  assert.deepEqual(names(jsSet, /"(\w+)"/g), expected);
  assert.match(sharedLua, /if guardOnly then return end\s*if not isServer and provenanceCheckedNatives\[nativeName\] ~= true then return end/);
  assert.match(sharedLua, /local function installEntityIntentHook\(nativeName, modelResolver\)\s*if guardOnly then return end\s*if not isServer then return end/);
  assert.match(sharedJs, /function wrap\(name, action, predicate, detailResolver\) \{\s*if \(!isServer && !clientObservedNatives\.has\(name\)\) return;/);
  assert.match(sharedJs, /function wrapEntityIntent\(name, modelResolver\) \{[^\n]*\n[^\n]*\n\s*if \(!isServer\) return;/);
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
let networkIdReads = 0;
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
  NetworkGetNetworkIdFromEntity(entity) {
    networkIdReads += 1;
    return entity + 1000;
  },
  GetVehiclePedIsIn: () => 77,
  IsDuplicityVersion: () => false,
  PlayerId: () => 5,
  PlayerPedId: () => 12,
  CreateVehicle(model) { return model; },
  SetEntityCoords(entity) { return entity; },
  SetVehicleFixed(vehicle) { fixedVehicle = vehicle; return "fixed"; },
  SetVehicleGravityAmount(_vehicle, value) { return value; },
};
const clientVehicleFixed = runtime.SetVehicleFixed;
const clientCreateVehicle = runtime.CreateVehicle;
runtime.globalThis = runtime;
vm.runInNewContext(sharedJs, runtime, { filename: sharedJsPath, timeout: 5000 });
// Nothing acted on a client vehicle or entity observation, so those natives stay unwrapped there
// and pay for no detail resolution; the server side below still observes them.
assert.equal(runtime.SetVehicleFixed, clientVehicleFixed);
assert.equal(runtime.CreateVehicle, clientCreateVehicle);
assert.equal(runtime.SetVehicleFixed(77), "fixed");
assert.equal(fixedVehicle, 77);
assert.equal(runtime.SetVehicleGravityAmount(77, 2.5), 2.5);
assert.equal(networkIdReads, 0);
assert.equal(observations.length, 0);
runtime.SetEntityCoords(12, 1, 2, 3);
assert.equal(observations.shift().nativeName, "SetEntityCoords");
assert.equal(runtime.CreateVehicle("adder"), "adder");
assert.equal(observations.length, 0);

// Execute the complete installed JS runtime: throttled hooks must avoid Cfx export getters,
// without moving missing-export failures into the original framework native's execution path.
{
  function observationRuntime({ isServer = false, withGameTimer = true } = {}) {
    const state = {
      now: 1000, nativeCalls: 0, wailsReads: 0, methodReads: 0, recordWrites: 0,
      exportMode: "ready", timerThrows: false, timerError: new Error("timer failed"),
      observations: [], records: new Map(),
    };
    class ObservationMap extends Map {
      set(key, value) {
        if (typeof key === "string" && key.includes("\0")) {
          state.recordWrites += 1;
          state.records.set(key, value);
        }
        return super.set(key, value);
      }
    }
    const api = {
      get ObserveInstalledAction() {
        state.methodReads += 1;
        if (state.exportMode === "getterThrows") throw new Error("export getter failed");
        if (state.exportMode === "methodMissing") return undefined;
        return function (...args) {
          assert.equal(this, api, "ObserveInstalledAction must retain its Cfx export receiver");
          if (state.exportMode === "callThrows") throw new Error("export call failed");
          state.observations.push(args);
        };
      },
    };
    const readTimer = () => { if (state.timerThrows) throw state.timerError; return state.now; };
    const runtime = {
      Date: { now: readTimer }, Map: ObservationMap,
      exports: { get Wails() {
        state.wailsReads += 1;
        if (state.exportMode === "wailsThrows") throw new Error("Wails getter failed");
        return state.exportMode === "missing" ? undefined : api;
      } },
      ...(withGameTimer ? { GetGameTimer: readTimer } : {}),
      IsDuplicityVersion: () => isServer,
      PlayerId: () => 5, PlayerPedId: () => 12,
      IsPedAPlayer: (ped) => ped === 12, NetworkGetEntityOwner: () => 42,
      GetPlayerName: (playerId) => playerId === 42 ? "Player" : null,
      GiveWeaponToPed(_ped, weapon) { state.nativeCalls += 1; return weapon; },
      SetEntityCoords(...args) { state.nativeCalls += 1; return args[0]; },
      CreateVehicle(model) { state.nativeCalls += 1; return model; },
    };
    runtime.globalThis = runtime;
    vm.runInNewContext(sharedJs, runtime, { filename: sharedJsPath, timeout: 5000 });
    return { state, runtime };
  }

  for (const isServer of [false, true]) {
    const { state, runtime } = observationRuntime({ isServer });
    for (let index = 0; index < 1000; index += 1) assert.equal(runtime.GiveWeaponToPed(12, true), true);
    assert.deepEqual([state.wailsReads, state.methodReads, state.nativeCalls, state.observations.length], [1, 2, 1000, 1]);
    assert.deepEqual(state.observations[0], isServer ? ["GiveWeaponToPed", 42, true] : ["GiveWeaponToPed", true]);
    const record = state.records.get("weapon\0GiveWeaponToPed");
    state.now = 1999; runtime.GiveWeaponToPed(12, true);
    assert.equal(state.observations.length, 1, "persistent duplicates stay suppressed before 1000ms");
    state.now = 2000; runtime.GiveWeaponToPed(12, true);
    state.now = 2001; runtime.GiveWeaponToPed(12, false);
    state.exportMode = "missing";
    state.now = 2002; runtime.GiveWeaponToPed(12, true);
    assert.deepEqual([record.at, record.detail], [2001, "boolean:false"], "a missing export must not consume the throttle slot");
    state.exportMode = "ready"; runtime.GiveWeaponToPed(12, true);
    state.now = 2; runtime.GiveWeaponToPed(12, true);
    assert.equal(state.observations.length, 5, "boundary, changed detail, late export and clock rollback still report");
    assert.equal(state.nativeCalls, 1006);
    assert.equal(state.recordWrites, 1, "accepted updates reuse their one private observation record");
    assert.equal(state.records.get("weapon\0GiveWeaponToPed"), record);

    state.now = 3000; runtime.SetEntityCoords(12, 1, 2, 3);
    state.now = 3249; runtime.SetEntityCoords(12, 1, 2, 3);
    assert.equal(state.observations.length, 6);
    state.now = 3250; runtime.SetEntityCoords(12, 1, 2, 3);
    assert.equal(state.observations.length, 7, "ordinary observations keep their exact 250ms boundary");
    runtime.CreateVehicle("adder"); runtime.CreateVehicle("adder");
    if (isServer) {
      assert.equal(state.observations.length, 9, "entity creation remains unthrottled");
      assert.deepEqual(state.observations.slice(-2), [["CreateVehicle", "adder"], ["CreateVehicle", "adder"]]);
    } else {
      assert.equal(state.observations.length, 7, "client entity intents are not observed");
    }
    assert.deepEqual([...state.records.keys()], ["weapon\0GiveWeaponToPed",
      isServer ? "movement\0SetEntityCoords\0" + 42 : "movement\0SetEntityCoords"],
      "server movement throttles separately for each player");
    const beforeNonPlayer = state.wailsReads;
    runtime.GiveWeaponToPed(88, true);
    assert.equal(state.wailsReads, beforeNonPlayer, "non-player targets must still bypass observation");
    assert.equal(state.nativeCalls, 1012);
  }

  const fallback = observationRuntime({ withGameTimer: false });
  fallback.runtime.GiveWeaponToPed(12, true);
  fallback.state.now += 1000;
  fallback.runtime.GiveWeaponToPed(12, true);
  assert.equal(fallback.state.observations.length, 2, "Date.now remains the timer fallback");

  const { state, runtime } = observationRuntime();
  const unserializable = { toJSON() { throw new Error("toJSON failed"); } };
  assert.equal(runtime.GiveWeaponToPed(12, unserializable), unserializable);
  assert.equal(runtime.GiveWeaponToPed(12, unserializable), unserializable);
  assert.equal(state.observations.length, 1, "failed JSON serialization retains its duplicate key and original native calls");
  const writesBeforeFailure = state.recordWrites;
  state.timerThrows = true;
  for (const exportMode of ["missing", "methodMissing"]) {
    state.exportMode = exportMode;
    assert.equal(runtime.GiveWeaponToPed(12, true), true, "missing exports still suppress unusable timer errors");
  }
  assert.equal(state.nativeCalls, 4);
  assert.equal(state.recordWrites, writesBeforeFailure);
  state.exportMode = "ready";
  assert.throws(() => runtime.GiveWeaponToPed(12, true), /timer failed/);
  state.exportMode = "getterThrows";
  assert.throws(() => runtime.GiveWeaponToPed(12, true), /export getter failed/);
  state.exportMode = "wailsThrows";
  assert.throws(() => runtime.GiveWeaponToPed(12, true), /Wails getter failed/);
  assert.equal(state.nativeCalls, 4, "available-export timer failures and export getter failures remain visible");
  state.exportMode = "ready";
  state.timerError = undefined;
  let undefinedTimerThrown = false;
  try { runtime.GiveWeaponToPed(12, true); } catch (error) { undefinedTimerThrown = true; assert.equal(error, undefined); }
  assert.equal(undefinedTimerThrown, true, "throw undefined must not be mistaken for a successful calculation");
  state.timerThrows = false;
  const unprintable = function () {};
  unprintable[Symbol.toPrimitive] = () => { throw new Error("detail key failed"); };
  state.exportMode = "missing";
  assert.equal(runtime.GiveWeaponToPed(12, unprintable), unprintable);
  state.exportMode = "ready";
  assert.throws(() => runtime.GiveWeaponToPed(12, unprintable), /detail key failed/);
  state.exportMode = "callThrows";
  assert.equal(runtime.GiveWeaponToPed(12, true), true, "export invocation errors remain best-effort after the throttle commit");
  assert.equal(state.nativeCalls, 6);
}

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
  SetEntityHealth: () => true,
};
lateRuntime.globalThis = lateRuntime;
vm.runInNewContext(sharedJs, lateRuntime, { filename: sharedJsPath, timeout: 5000 });
lateRuntime.exports.Wails = {
  ObserveInstalledAction(nativeName) { lateObservations.push(nativeName); return true; },
};
lateRuntime.SetEntityHealth(21, 200);
assert.deepEqual(lateObservations, ["SetEntityHealth"], "hooks must survive Wails starting after the target resource");

const serverObservations = [];
const serverRuntime = {
  Date,
  Map,
  console: { log() {}, error() {} },
  exports: {
    Wails: {
      ObserveInstalledAction(nativeName, targetOrDetail, detail) {
        serverObservations.push(detail === undefined ? { nativeName, targetOrDetail } : { nativeName, targetOrDetail, detail });
        return true;
      },
    },
  },
  GetPedInVehicleSeat: () => 91,
  GetPlayerName: (playerId) => playerId === 42 ? "Player" : null,
  IsDuplicityVersion: () => true,
  IsPedAPlayer: (ped) => ped === 91,
  NetworkGetEntityOwner: () => 42,
  NetworkGetNetworkIdFromEntity: (entity) => entity + 1000,
  CreateVehicle: (model) => model,
  CreateVehicleServerSetter: (model) => model,
  SetVehicleFixed: () => true,
  SetVehicleEnginePowerMultiplier: (_vehicle, value) => value,
};
serverRuntime.globalThis = serverRuntime;
vm.runInNewContext(sharedJs, serverRuntime, { filename: sharedJsPath, timeout: 5000 });
serverRuntime.SetVehicleFixed(77);
assert.deepEqual(serverObservations.shift(), { nativeName: "SetVehicleFixed", targetOrDetail: 42 });
assert.equal(serverRuntime.SetVehicleEnginePowerMultiplier(77, 2.5), 2.5);
assert.deepEqual(JSON.parse(JSON.stringify(serverObservations.shift())), {
  nativeName: "SetVehicleEnginePowerMultiplier", targetOrDetail: 42, detail: { entityNetId: 1077, value: 2.5 },
});
assert.equal(serverRuntime.CreateVehicle(12345), 12345);
assert.deepEqual(serverObservations.shift(), { nativeName: "CreateVehicle", targetOrDetail: 12345 });
assert.equal(serverRuntime.CreateVehicleServerSetter("adder"), "adder");
assert.deepEqual(serverObservations.shift(), {
  nativeName: "CreateVehicleServerSetter",
  targetOrDetail: "adder",
});

// JS movement witnesses carry the destination, like shared.lua's: client.lua refuses a movement
// observation without {x,y,z}, so a teleport from a JS resource used to get no witness at all.
{
  const moves = [];
  const clientMoves = {
    Date, Map,
    exports: { Wails: { ObserveInstalledAction(...args) { moves.push(args); return true; } } },
    GetGameTimer: () => 1000,
    IsDuplicityVersion: () => false,
    PlayerId: () => 5, PlayerPedId: () => 12,
    GetVehiclePedIsIn: (ped) => ped === 12 ? 31 : 0,
    NetworkGetNetworkIdFromEntity: (entity) => entity + 100,
    GetEntityCoords: (entity) => entity === 31 ? [10, 20, 30] : entity === 32 ? { x: 1, y: 2, z: 3 } : null,
    SetEntityCoords: () => true, SetEntityCoordsNoOffset: () => true, SetPedCoordsKeepVehicle: () => true,
    SetPedIntoVehicle: () => true, TaskWarpPedIntoVehicle: () => true, StartPlayerTeleport: () => true,
  };
  clientMoves.globalThis = clientMoves;
  vm.runInNewContext(sharedJs, clientMoves, { filename: sharedJsPath, timeout: 5000 });
  const plain = (value) => JSON.parse(JSON.stringify(value));
  clientMoves.SetEntityCoords(12, 100.5, -200, 30);
  clientMoves.SetEntityCoordsNoOffset(31, 4, 5, 6); // the player's own vehicle moves the player
  clientMoves.SetPedCoordsKeepVehicle(12, "7", "8", "9");
  clientMoves.SetPedIntoVehicle(12, 31, -1);
  clientMoves.TaskWarpPedIntoVehicle(12, 32, -1);
  clientMoves.StartPlayerTeleport(5, 11, 12, 13, 0, true, true, true);
  assert.deepEqual(plain(moves), [
    ["SetEntityCoords", { x: 100.5, y: -200, z: 30, vehicleNetId: 131 }],
    ["SetEntityCoordsNoOffset", { x: 4, y: 5, z: 6, vehicleNetId: 131 }],
    ["SetPedCoordsKeepVehicle", { x: 7, y: 8, z: 9, vehicleNetId: 131 }],
    ["SetPedIntoVehicle", { x: 10, y: 20, z: 30, vehicleNetId: 131 }],
    ["TaskWarpPedIntoVehicle", { x: 1, y: 2, z: 3, vehicleNetId: 132 }],
    ["StartPlayerTeleport", { x: 11, y: 12, z: 13 }],
  ]);
  moves.length = 0;
  clientMoves.SetEntityCoords(99, 1, 2, 3); // someone else's entity
  clientMoves.SetEntityCoords(12, NaN, 2, 3); // no usable destination: the old ped-handle fallback
  clientMoves.StartPlayerTeleport(6, 1, 2, 3);
  assert.deepEqual(plain(moves), [["SetEntityCoords", 12]],
    "a missing destination falls back to the target, which client.lua refuses as before");

  // Server position hints carry the destination for the affected player or driver.
  const serverMoves = [];
  let serverClock = 0;
  const serverMoveRuntime = {
    Date, Map, console: { log() {}, error() {} },
    exports: { Wails: { ObserveInstalledAction(...args) { serverMoves.push(args); return true; } } },
    GetGameTimer: () => (serverClock += 1000),
    IsDuplicityVersion: () => true,
    IsPedAPlayer: (ped) => ped === 91,
    NetworkGetEntityOwner: () => 42,
    GetPlayerName: (playerId) => playerId === 42 ? "Player" : null,
    GetPedInVehicleSeat: (vehicle) => vehicle === 77 ? 91 : 0,
    SetEntityCoords: () => true,
  };
  serverMoveRuntime.globalThis = serverMoveRuntime;
  vm.runInNewContext(sharedJs, serverMoveRuntime, { filename: sharedJsPath, timeout: 5000 });
  serverMoveRuntime.SetEntityCoords(91, 1, 2, 3);
  serverMoveRuntime.SetEntityCoords(77, 4, 5, 6);
  serverMoveRuntime.SetEntityCoords(78, 7, 8, 9);
  assert.deepEqual(plain(serverMoves), [
    ["SetEntityCoords", 42, { x: 1, y: 2, z: 3 }],
    ["SetEntityCoords", 42, { x: 4, y: 5, z: 6 }],
  ]);

  // Same natives, same destination resolver as shared.lua.
  const luaResolvers = new Map();
  for (const match of sharedLua.matchAll(/installHook\('(\w+)', 'movement', \w+, (\w+)\)/g)) luaResolvers.set(match[1], match[2]);
  for (const match of sharedLua.matchAll(/for _, nativeName in ipairs\(\{ ([^}]+) \}\) do\s*installHook\(nativeName, 'movement', \w+, (\w+)\)/g)) {
    for (const name of match[1].match(/'(\w+)'/g)) luaResolvers.set(name.slice(1, -1), match[2]);
  }
  const jsResolvers = new Map();
  for (const match of sharedJs.matchAll(/wrap\("(\w+)", "movement", \w+, (\w+)\)/g)) jsResolvers.set(match[1], match[2]);
  for (const match of sharedJs.matchAll(/for \(const name of \[([^\]]+)\]\) \{\s*wrap\(name, "movement", \w+, (\w+)\);/g)) {
    for (const name of match[1].match(/"(\w+)"/g)) jsResolvers.set(name.slice(1, -1), match[2]);
  }
  assert.equal(luaResolvers.size, 6);
  assert.deepEqual([...jsResolvers].sort(), [...luaResolvers].sort(), "JS and Lua movement hooks must send the same destination");
}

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
  TriggerLatentServerEventInternal(eventName, ...args) { emittedEvents.push({ eventName, latent: true, args }); },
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
assert.notEqual(clientEventRuntime.TriggerServerEventInternal, rawClientTriggerServerEventInternal,
  "the raw JS network bridge must be routed through the same authorization as emitNet");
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
assert.equal(emittedEvents.length, 3,
  "a raw bridge call with no frame of the resource's files must not be sent");
const bridgeIntentBase = eventIntents.length;
vm.runInContext("TriggerServerEventInternal('inventory:raw', 11)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.length, bridgeIntentBase + 1, "a raw bridge call registers its bridge intent");
assert.equal(eventIntents.at(-1).eventName, "inventory:raw");
assert.equal(eventIntents.at(-1).file, "client.js");
assert.equal(eventIntents.at(-1).rpcName, "");
assert.deepEqual(emittedEvents[3], { eventName: "inventory:raw", args: [11] },
  "an authorized raw bridge call must reach the primitive with its payload as it came");
vm.runInContext("emitNet('inventory:public', 12)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.length, bridgeIntentBase + 2,
  "a call the public wrapper forwarded must not register a second intent at the bridge");
assert.deepEqual(emittedEvents[4], { eventName: "inventory:public", args: [12] });
vm.runInContext("TriggerServerEventInternal('mapmanager:raw', 13)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.length, bridgeIntentBase + 2, "an ignored event needs no intent");
assert.deepEqual(emittedEvents[5], { eventName: "mapmanager:raw", args: [13] });
vm.runInContext("TriggerServerEventInternal('__cfx_export_Wails_forged', 14)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.at(-1).eventName, "__cfx_export_Wails_forged");
assert.equal(emittedEvents.length, 6, "a refused bridge intent must not send");
clientEventRuntime.msgpack_unpack = (payload) => payload;
vm.runInContext("TriggerServerEventInternal('QBCore:Server:TriggerCallback', ['garage:set', 5], 2)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.at(-1).rpcName, "garage:set", "an RPC transport binds its callback name at the bridge");
assert.equal(emittedEvents.length, 7);
delete clientEventRuntime.msgpack_unpack;
vm.runInContext("TriggerLatentServerEventInternal('inventory:rawlatent', [1], 1, 4096)", clientEventContext, {
  filename: "@managed_resource/client.js",
  timeout: 5000,
});
assert.equal(eventIntents.at(-1).eventName, "inventory:rawlatent");
assert.equal(JSON.stringify(emittedEvents[7]),
  JSON.stringify({ eventName: "inventory:rawlatent", latent: true, args: [[1], 1, 4096] }));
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
let protectedArrayCallbackCalls = 0;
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
          assert.equal(payload.depth, 1);
        } else if (eventName === "inventory:array") {
          assert.equal(payload.bytes, 19);
          assert.equal(payload.count, 1);
          assert.equal(payload.rpcName, null);
          assert.equal(payload.depth, 2);
        } else {
          assert.equal(eventName, "__cfx_export_Wails_forged");
          assert.equal(payload.rpcName, null);
          assert.equal(payload.count, 1);
          assert.equal(payload.depth, 1);
        }
        if (eventName === "inventory:take") assert.equal(payload.depth, 1);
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
serverEventRuntime.onNet("inventory:array", () => { protectedArrayCallbackCalls += 1; });
serverNow += 1;
for (const callback of netHandlers.get("inventory:array")) callback([true, "ä"]);
assert.equal(protectedArrayCallbackCalls, 1,
  "dense array payloads must retain their byte and depth accounting without temporary tuples");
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
    isEscrowInstalledResource = function() return false end,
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
// Escrow on the server: the placeholder callsite shared.lua names for a frame with no file or line is
// honoured for an origin resource whose live manifest carries the escrow marker, and for nothing else;
// an escrowed handler is a verified destination (its handlers are ciphertext to the scanner).
const escrowServerStart = serverLua.indexOf("WailsSessionSecurityPrivate.ESCROW_CALLSITE_FILE = ");
const escrowServerEnd = serverLua.indexOf(
  "function WailsSessionSecurityPrivate.normalizeInstalledSourcePath",
  escrowServerStart,
);
assert.ok(escrowServerStart >= 0 && escrowServerEnd > escrowServerStart);
const escrowServerLua = serverLua.slice(escrowServerStart, escrowServerEnd);
const escrowServerResults = runLuaVector(`
  local entry = function()
    return { status = 'instrumented', exact = false, outgoing = {}, rpcOutgoing = {}, handlers = {} }
  end
  local markers = { escrow_one = '1' }
  function trustedPcall(fn, ...) return pcall(fn, ...) end
  function GetResourceMetadata(resource, key)
    if key == 'wails_shared_escrow' then return markers[resource] end
  end
  WailsSessionSecurityPrivate = {
    sharedInstallerResourceCatalog = { escrow_one = entry(), plain_one = entry() },
    isInstalledIntegrationResource = function(name) return name == 'escrow_one' or name == 'plain_one' end,
    isCriticalInstalledEventName = function(name) return name:find('money', 1, true) ~= nil end,
    isStartupInstalledEventName = function() return false end,
  }
  ${escrowServerLua}
  ${callsiteVerificationLua}
  ${destinationVerificationLua}
  local P = WailsSessionSecurityPrivate
  local file = P.ESCROW_CALLSITE_FILE
  local function flag(value) return value and 1 or 0 end
  return flag(P.installedEventCallsiteVerified('escrow_one', 'lua', 'shop:buy', file, 1, nil)),
    flag(P.installedEventCallsiteVerified('escrow_one', 'lua', 'money:withdraw', file, 1, nil)),
    flag(P.installedEventCallsiteVerified('escrow_one', 'lua', 'framework:transport', file, 1, 'shop:get')),
    flag(P.installedEventCallsiteVerified('plain_one', 'lua', 'shop:buy', file, 1, nil)),
    flag(P.installedEventCallsiteVerified('unknown_one', 'lua', 'shop:buy', file, 1, nil)),
    flag(P.installedEventCallsiteVerified('escrow_one', 'lua', 'shop:buy', 'client/main.lua', 3, nil)),
    flag(P.installedEventDestinationVerified('escrow_one', 'lua', 'shop:buy', nil)),
    flag(P.installedEventDestinationVerified('escrow_one', 'js', 'money:withdraw', 'shop:get')),
    flag(P.installedEventDestinationVerified('plain_one', 'lua', 'shop:buy', nil)),
    flag(P.isEscrowInstalledResource('escrow_one')), flag(P.isEscrowInstalledResource('plain_one')),
    flag(P.isEscrowInstalledResource('unknown_one'))
`, 12);
assert.deepEqual(escrowServerResults, [1, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 0],
  "the escrow placeholder callsite and destination hold for an escrow-marked installed resource only");
const installedEventConsumerStart = serverLua.indexOf("exports('ConsumeInstalledServerEvent'");
const installedEventConsumerEnd = serverLua.indexOf(
  "exports('GrantPlayerAction', function(serverId, action, durationMs)",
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
  "WailsSessionSecurityPrivate.autoClientLoaderBroker = {",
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
assert.match(serverLua, /consumeInstalledEntityIntent\(\s*sender, entityType, model\s*\)/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)/);
const bootInstallerStart = serverLua.indexOf(
  "if connected and WailsSessionSecurityPrivate.completeBootPreflight()",
);
const bootInstallerEnd = serverLua.indexOf("    local recoveryBackoffMs = WailsSessionSecurityPrivate.reconnectInitialBackoffMs", bootInstallerStart);
assert.ok(bootInstallerStart >= 0 && bootInstallerEnd > bootInstallerStart);
const bootInstaller = serverLua.slice(bootInstallerStart, bootInstallerEnd);
assert.ok(
  bootInstaller.indexOf("ensureSharedInstallerReady()")
    < bootInstaller.indexOf("refreshBanListSafely(true)"),
  "installer coverage must exist before ban refresh opens player admission",
);
assert.doesNotMatch(bootInstaller, /CreateThread\(function\(\)[\s\S]*ensureSharedInstallerReady\(\)/,
  "boot installation must not race player admission in a detached thread");
assert.match(serverLua, /sharedInstallerAdmissionState ~= 'strict_ready'[\s\S]*'compatibility_ready'/);

function runInstaller(
  resources, ignoredResources = [], mode = "install", autoClientLoader = false, startedBeforeWails = [],
) {
  const child = spawnSync(process.execPath, [sharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({ mode, resources, ignoredResources, autoClientLoader, startedBeforeWails }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(child.status, 0, `installer child failed:\n${child.stdout}\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

// monitor has three independent refusals of the Auto Clientloader: the installer decision, a last
// check right before any manifest write (which allows only the original or the client-only guard
// block), and the runtime broker on both sides. Losing one must fail here.
assert.match(sharedJs, /if \(\/wails_auto_clientloader\|@Wails\\\/stuff\\\/clientloader\\\/\|dependency\\s\*\\\(\?\\s\*\['"\]Wails\['"\]\/i\.test\(next\)\s*\n\s*\|\| \(next !== baseManifest && next !== guardManifest\)\)/);
// A refused monitor write (read-only artifacts) is a warning, never an installer error that would
// hold the restart; and the validator on the way to server.lua accepts every warning reason.
assert.match(sharedJs, /summary\.clientLoader\.warnings\.push\(\{ resource: name, reason: "monitor_guard_unwritable" \}\);\s*\n\s*\}\s*\n\s*summary\.unchanged \+= 1;\s*\n\s*continue;/);
for (const reason of [
  "existing_clientloader_detected", "started_before_wails", "monitor_guard_unwritable", "stale_clientloader_state",
  "custom_loader_detected",
]) {
  assert.ok(sharedJs.includes(`reason: "${reason}"`), `shared.js must still push ${reason}`);
  assert.match(ingressJs, new RegExp(`'${reason}',`), `ingress.js must accept the ${reason} warning`);
}
assert.match(sharedJs, /throw new Error\("hard_ignored_resource_write_refused"\)/);
assert.match(serverLua, /if value:lower\(\) == 'monitor' then return nil end/);
assert.match(clientLua, /Trusted\.string\.lower\(resource\) == 'monitor'/);
// The boot-order snapshot is taken at ingress.js load (Wails' first script), survives a Wails hot
// restart through GlobalState, and reaches the installer; null (unknown) refuses every conversion.
assert.match(ingressJs, /const STARTED_BEFORE_WAILS_KEY = 'wails:startedBeforeWails';/);
assert.match(ingressJs, /state === 'started' \|\| state === 'starting'/);
assert.match(ingressJs, /clientLoaderBlacklist,\s*\n\s*startedBeforeWails,\s*\n\s*\};/);
assert.match(sharedJs, /autoClientLoaderEnabled && !Array\.isArray\(input\.startedBeforeWails\)/);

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
  assert.equal(first.installed, 3, JSON.stringify(first));
  assert.equal(first.removed, 1);
  assert.equal(first.skipped, 0);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.coverage.totals, {
    total: 4, instrumented: 3, ignored: 1, escrow: 0, unsupported: 0, failed: 0, dynamic: 1,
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
  // Escrow is instrumented too, with an empty and dynamic inventory (its files are ciphertext) and
  // the marker that tells shared.lua not to judge frames against file contents.
  const escrowCoverage = first.coverage.resources.find((entry) => entry.name === "escrow");
  assert.equal(escrowCoverage.status, "instrumented");
  assert.equal(escrowCoverage.clientLua, true);
  assert.deepEqual(escrowCoverage.outgoing, []);
  assert.ok(escrowCoverage.dynamicOutgoing > 0, "an escrowed inventory must never count as exact");
  const escrowManifest = fs.readFileSync(path.join(escrowPath, "fxmanifest.lua"), "utf8");
  assert.match(escrowManifest, /wails_shared_integration '6'\nwails_shared_escrow '1'\nclient_script '@Wails\/stuff\/shared\/shared\.lua'/);
  assert.doesNotMatch(fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8"), /wails_shared_escrow/,
    "only escrowed resources carry the escrow marker");
  const clientloaderCoverage = first.coverage.resources.find((entry) => entry.name === "clientloader");
  assert.deepEqual(clientloaderCoverage.outgoing, [
    { name: "randale:player:requestLoad", runtime: "lua", file: "scripts/core/client/main.lua", line: 1 },
  ]);
  assert.deepEqual(clientloaderCoverage.handlers, [
    { name: "randale:player:requestLoad", runtime: "lua", file: "server.lua", line: 1 },
  ]);
  const mixedManifest = fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8");
  assert.match(mixedManifest, /wails_shared_integration '6'/);
  assert.doesNotMatch(mixedManifest, /dependency 'Wails'/,
    "the managed block no longer forces Wails to start ahead of the resource");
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
  assert.equal(second.unchanged, 4);
  assert.equal(second.skipped, 0);
  assert.equal(second.coverage.fingerprint, first.coverage.fingerprint,
    "managed manifest entries must not change the stable coverage fingerprint");
  assert.equal((fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8").match(/wails_shared_integration/g) || []).length, 1);
  assert.equal((fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8").match(/dependency 'Wails'/g) || []).length, 0,
    "a second install must not bring the Wails dependency back");

  const uninstalled = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(uninstalled.removed, 3);
  assert.equal(uninstalled.unchanged, 1);
  assert.equal(uninstalled.skipped, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(escrowPath, "fxmanifest.lua"), "utf8"), /wails_shared|@Wails\/stuff\//,
    "uninstall restores an escrowed manifest completely, marker included");
  assert.deepEqual(uninstalled.errors, []);
  assert.equal(uninstalled.coverage.resources.find((entry) => entry.name === "ignored")?.trustedBootstrapIgnored, false,
    "uninstall inventory must not retain an ignored-only bootstrap flag");
  const uninstalledMixedManifest = fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8");
  assert.doesNotMatch(uninstalledMixedManifest, /@Wails\/stuff\//);
  assert.doesNotMatch(uninstalledMixedManifest, /dependency 'Wails'/,
    "uninstall must remove the managed dependency together with the hooks");

  const secondUninstall = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(secondUninstall.unchanged, 4);
  assert.equal(secondUninstall.skipped, 0);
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
  fs.writeFileSync(path.join(genericPath, "client", "a.lua"), [
    "print('a')",
    "RegisterNUICallback('ready', function(_, cb) cb(1) end)",
    "RegisterNuiCallback(\"close\", function(_, cb) cb(1) end)",
    "RegisterNUICallback(dynamicName, function() end)",
    "",
  ].join("\n"));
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

  const monitorGuarded = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration 'guard'",
    "client_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "",
  ].join("\n") + monitorOriginal;
  const monitorRestore = runInstaller([monitorResource], [], "install", true);
  assert.deepEqual(monitorRestore.errors, []);
  assert.equal(monitorRestore.clientLoader.restored, 1);
  assert.equal(monitorRestore.updated, 1);
  assert.equal(monitorRestore.coverage.resources[0]?.status, "ignored");
  assert.equal(monitorRestore.coverage.resources[0]?.trustedBootstrapIgnored, true,
    "monitor keeps its trusted-bootstrap coverage entry: no event catalog, no strict intents");
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorGuarded,
    "an older Wails installation in monitor is restored byte-for-byte under the client-only guard block");
  assert.ok(!fs.existsSync(path.join(monitorPath, ".wails-clientloader-state.json")),
    "restored monitor state must be removed");

  const monitorSecond = runInstaller([monitorResource], [], "install", true, []);
  assert.deepEqual(monitorSecond.errors, []);
  assert.equal(monitorSecond.clientLoader.installed, 0);
  assert.equal(monitorSecond.coverage.resources[0]?.status, "ignored");
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorGuarded,
    "monitor keeps only the guard block even while Auto Clientloader is enabled");
  const monitorIgnored = runInstaller([monitorResource], ["monitor"], "install", true, []);
  assert.deepEqual(monitorIgnored.errors, []);
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorOriginal,
    "IgnoredScripts still takes monitor out entirely");
  const monitorServerOnly = runInstaller([{
    ...monitorResource, scripts: { client: [], server: ["server.lua"], shared: [] },
  }], [], "install", true, []);
  assert.deepEqual(monitorServerOnly.errors, []);
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorOriginal,
    "monitor without client Lua gets nothing: its server side is txAdmin's core");
  const monitorReguard = runInstaller([monitorResource], [], "install", false, []);
  assert.deepEqual(monitorReguard.errors, []);
  const monitorUninstall = runInstaller([monitorResource], [], "uninstall", false, []);
  assert.deepEqual(monitorUninstall.errors, []);
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), monitorOriginal,
    "wails uninstall removes the monitor guard block");

  const spawnmanagerRestore = runInstaller([spawnmanagerResource], [], "install", true);
  assert.deepEqual(spawnmanagerRestore.errors, []);
  assert.equal(spawnmanagerRestore.clientLoader.restored, 1);
  assert.equal(spawnmanagerRestore.clientLoader.installed, 0);
  assert.equal(spawnmanagerRestore.updated, 1);
  assert.equal(spawnmanagerRestore.coverage.resources[0]?.status, "instrumented");
  const spawnmanagerRestoredManifest = fs.readFileSync(path.join(spawnmanagerPath, "fxmanifest.lua"), "utf8");
  assert.match(spawnmanagerRestoredManifest, /wails_shared_integration '6'/);
  assert.doesNotMatch(spawnmanagerRestoredManifest, /dependency 'Wails'/);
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
  assert.match(genericInstalledManifest, /clientloader \{[\s\S]*'client\/a\.lua'[\s\S]*'client\/b\.lua'/);
  // Literal NUI callback names of the converted scripts, for shared.lua's early-request hold.
  assert.match(genericInstalledManifest, /clientloader_nui \{\s*'close',\s*'ready',\s*\}/);
  assert.doesNotMatch(genericInstalledManifest, /dynamicName/);
  assert.match(genericInstalledManifest, /client_scripts \{[\s\S]*'client\.js'/);
  assert.match(genericInstalledManifest, /ui_page 'web\/index\.html'/);
  assert.ok(fs.existsSync(path.join(genericPath, ".wails-clientloader-state.json")));

  const genericSecond = runInstaller([genericResource], [], "install", true);
  assert.deepEqual(genericSecond.errors, []);
  assert.equal(genericSecond.clientLoader.unchanged, 1);
  assert.equal(fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8"), genericInstalledManifest);

  // A resource that was already running when Wails loaded is never converted, and an existing
  // conversion is restored; it keeps its shared instrumentation.
  const genericStartedBefore = runInstaller([genericResource], [], "install", true, ["generic"]);
  assert.deepEqual(genericStartedBefore.errors, []);
  assert.equal(genericStartedBefore.clientLoader.installed, 0);
  assert.equal(genericStartedBefore.clientLoader.restored, 1);
  assert.deepEqual(genericStartedBefore.clientLoader.warnings, [{
    resource: "generic", reason: "started_before_wails",
  }]);
  const genericStartedBeforeManifest = fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8");
  assert.doesNotMatch(genericStartedBeforeManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/);
  assert.match(genericStartedBeforeManifest, /@Wails\/stuff\/shared\/shared\.lua/);
  const genericReinstall = runInstaller([genericResource], [], "install", true, []);
  assert.deepEqual(genericReinstall.errors, []);
  assert.equal(genericReinstall.clientLoader.installed, 1);
  assert.equal(fs.readFileSync(path.join(genericPath, "fxmanifest.lua"), "utf8"), genericInstalledManifest);

  // Without the boot-order snapshot nothing may be converted.
  const noSnapshot = spawnSync(process.execPath, [sharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({ mode: "install", resources: [genericResource], ignoredResources: [], autoClientLoader: true }),
    maxBuffer: 1024 * 1024,
  });
  assert.match(noSnapshot.stdout + noSnapshot.stderr, /started_before_wails_unavailable/);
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
    "marker 4 must be rewritten to marker 6 and force every target VM to reload");
  const driftManifestPath = path.join(driftPath, "fxmanifest.lua");
  const upgradedDriftManifest = fs.readFileSync(driftManifestPath, "utf8");
  assert.match(upgradedDriftManifest, /wails_shared_integration '6'/);
  assert.doesNotMatch(upgradedDriftManifest, /dependency 'Wails'/);
  assert.doesNotMatch(upgradedDriftManifest, /wails_shared_integration '4'/);
  fs.appendFileSync(driftManifestPath, "-- customer edit\n");
  const drifted = fs.readFileSync(driftManifestPath, "utf8");
  const driftResult = runInstaller([driftResource], [], "install", true);
  assert.deepEqual(driftResult.errors, [{ resource: "drift", error: "auto_clientloader_manifest_changed" }]);
  assert.equal(fs.readFileSync(driftManifestPath, "utf8"), drifted,
    "manifest drift must never be overwritten automatically");

  // The owner replaced the converted manifest (re-upload after removing Wails). The leftover state
  // file must not hold the gate: it is discarded and the manifest on disk becomes the new original.
  const driftStatePath = path.join(driftPath, ".wails-clientloader-state.json");
  const staleStateBefore = fs.readFileSync(driftStatePath, "utf8");
  const reuploaded = "fx_version 'cerulean'\nclient_script 'client.lua'\n-- re-uploaded by the owner\n";
  fs.writeFileSync(driftManifestPath, reuploaded);
  const reuploadResult = runInstaller([driftResource], [], "install", true);
  assert.deepEqual(reuploadResult.errors, []);
  assert.deepEqual(reuploadResult.clientLoader.warnings, [{ resource: "drift", reason: "stale_clientloader_state" }]);
  assert.equal(reuploadResult.clientLoader.installed, 1);
  assert.equal(reuploadResult.clientLoader.restored, 0, "a stale state is never restored over the owner's manifest");
  const reconverted = fs.readFileSync(driftManifestPath, "utf8");
  assert.match(reconverted, /wails_auto_clientloader '1'/);
  assert.match(reconverted, /-- re-uploaded by the owner/);
  const reconvertedState = JSON.parse(fs.readFileSync(driftStatePath, "utf8"));
  assert.notEqual(JSON.stringify(reconvertedState), staleStateBefore);
  assert.equal(Buffer.from(reconvertedState.originalBase64, "base64").toString("utf8"), reuploaded);
  const reuploadSecond = runInstaller([driftResource], [], "install", true);
  assert.deepEqual(reuploadSecond.errors, []);
  assert.deepEqual(reuploadSecond.clientLoader.warnings, []);
  assert.equal(reuploadSecond.clientLoader.unchanged, 1);
  assert.equal(fs.readFileSync(driftManifestPath, "utf8"), reconverted);

  // Same with Auto Clientloader off and only the shared block left (CRLF from an FTP client): the
  // shared block is rebuilt, the owner's lines stay, the state file goes.
  const sharedOnly = [
    "-- Wails shared integration (managed)",
    "wails_shared_integration '6'",
    "client_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "fx_version 'cerulean'",
    "client_script 'client.lua'",
    "-- owner edit",
    "",
  ].join("\r\n");
  fs.writeFileSync(driftManifestPath, sharedOnly);
  const sharedOnlyResult = runInstaller([driftResource], [], "install", false);
  assert.deepEqual(sharedOnlyResult.errors, []);
  assert.deepEqual(sharedOnlyResult.clientLoader.warnings, [{ resource: "drift", reason: "stale_clientloader_state" }]);
  assert.ok(!fs.existsSync(driftStatePath), "a discarded state file must be removed when no loader is installed");
  const sharedOnlyManifest = fs.readFileSync(driftManifestPath, "utf8");
  assert.match(sharedOnlyManifest, /wails_shared_integration '6'/);
  assert.match(sharedOnlyManifest, /-- owner edit/);
  assert.doesNotMatch(sharedOnlyManifest, /wails_auto_clientloader|@Wails\/stuff\/clientloader/);
  assert.equal(sharedOnlyManifest.match(/-- Wails shared integration \(managed\)/g)?.length, 1);

  // monitor with a stale state after an artifact update: still only the guard block, never a loader.
  const monitorArtifactUpdate = `${monitorOriginal}-- artifact update\n`;
  const unrelatedOriginal = "fx_version 'bodacious'\n";
  fs.writeFileSync(path.join(monitorPath, "fxmanifest.lua"), monitorArtifactUpdate);
  fs.writeFileSync(path.join(monitorPath, ".wails-clientloader-state.json"), JSON.stringify({
    version: 1,
    manifest: "fxmanifest.lua",
    originalBase64: Buffer.from(unrelatedOriginal, "utf8").toString("base64"),
    originalSha256: sha256(unrelatedOriginal),
    installedSha256: sha256(monitorPreviouslyInstalled),
    previousSha256: sha256(unrelatedOriginal),
  }));
  const monitorStale = runInstaller([monitorResource], [], "install", true, []);
  assert.deepEqual(monitorStale.errors, []);
  assert.deepEqual(monitorStale.clientLoader.warnings, [{ resource: "monitor", reason: "stale_clientloader_state" }]);
  assert.equal(fs.readFileSync(path.join(monitorPath, "fxmanifest.lua"), "utf8"), [
    "-- Wails shared integration (managed)",
    "wails_shared_integration 'guard'",
    "client_script '@Wails/stuff/shared/shared.lua'",
    "-- /Wails shared integration",
    "",
  ].join("\n") + monitorArtifactUpdate);
  assert.ok(!fs.existsSync(path.join(monitorPath, ".wails-clientloader-state.json")));
} finally {
  fs.rmSync(autoLoaderFixtureRoot, { recursive: true, force: true });
}

// A JS file of a manifest-declared external resource is a bridge caller only when its readable cited
// line names the sender, as the Lua provenance already decides. Undeclared, unreadable and mismatching
// files fail closed; the consumer's own files keep their route.
{
  const libraryFiles = new Map();
  const libraryIntents = [];
  const libraryEmitted = [];
  const libraryHandlers = new Map();
  let libraryInvoking = null;
  const addLibraryHandler = (eventName, callback) => {
    libraryHandlers.set(eventName, [...(libraryHandlers.get(eventName) || []), callback]);
  };
  const libraryRuntime = {
    Date, Error, Map, Set, JSON, Promise,
    GetCurrentResourceName: () => "managed_library_consumer",
    GetInvokingResource: () => libraryInvoking,
    GetNumResourceMetadata: (resource, key) =>
      resource === "managed_library_consumer" && key === "shared_script" ? 2 : 0,
    GetResourceMetadata(resource, key, index) {
      if (resource !== "managed_library_consumer" || key !== "shared_script") return null;
      if (index === 0) return "@Wails/stuff/shared/shared.js";
      if (index === 1) return "@gg_lib/init.lua";
      return null;
    },
    GetResourceState: () => "started",
    IsDuplicityVersion: () => false,
    LoadResourceFile: (resource, path) => libraryFiles.get(`${resource}/${path}`) ?? null,
    TriggerServerEventInternal(eventName, ...args) { libraryEmitted.push({ eventName, args }); },
    TriggerLatentServerEventInternal(eventName, ...args) { libraryEmitted.push({ eventName, latent: true, args }); },
    emitNet(eventName, ...args) { return libraryRuntime.TriggerServerEventInternal(eventName, ...args); },
    TriggerLatentServerEvent(eventName, bps, ...args) { libraryEmitted.push({ eventName, bps, args }); },
    TriggerEventInternal(eventName, ...args) {
      for (const callback of libraryHandlers.get(eventName) || []) callback(...args);
    },
    emit(eventName, ...args) { return libraryRuntime.TriggerEventInternal(eventName, ...args); },
    on: addLibraryHandler,
    onNet: addLibraryHandler,
    AddEventHandler: addLibraryHandler,
    RegisterNetEvent: () => true,
    exports: {
      Wails: {
        RegisterInstalledEventBridge(runtimeKind) {
          assert.equal(runtimeKind, "js");
          return (eventName, file, line, rpcName) => {
            libraryIntents.push({ eventName, file, line, rpcName });
            return true;
          };
        },
      },
    },
    source: 0,
  };
  libraryRuntime.globalThis = libraryRuntime;
  const libraryContext = vm.createContext(libraryRuntime);
  vm.runInContext(sharedJs, libraryContext, { filename: "@Wails/stuff/shared/shared.js", timeout: 5000 });
  libraryInvoking = "Wails";
  libraryRuntime.TriggerEventInternal("__cfx_internal:wails:installed-runtime-ready");
  libraryInvoking = null;
  libraryRuntime.TriggerEventInternal("onClientResourceStart", "managed_library_consumer");
  const runLibraryCode = (code, filename) => vm.runInContext(code, libraryContext, { filename, timeout: 5000 });

  libraryFiles.set("gg_lib/lib/callback.js", "emitNet('gg_coilcab:vehicles:catalogue', 1);\n");
  runLibraryCode("emitNet('gg_coilcab:vehicles:catalogue', 1);\n", "@gg_lib/lib/callback.js");
  assert.deepEqual(libraryIntents, [{
    eventName: "gg_coilcab:vehicles:catalogue", file: "@gg_lib/lib/callback.js", line: 1, rpcName: "",
  }], "a declared library file whose cited line names the sender is the bridge caller");
  assert.deepEqual(libraryEmitted, [{ eventName: "gg_coilcab:vehicles:catalogue", args: [1] }]);

  // The declared resource's file on disk does not name the sender on the cited line.
  libraryFiles.set("gg_lib/lib/shifted.js", "// header\nemitNet('gg_coilcab:vehicles:catalogue', 2);\n");
  runLibraryCode("emitNet('gg_coilcab:vehicles:catalogue', 2);\n", "@gg_lib/lib/shifted.js");
  // An undeclared resource, and a declared resource whose file cannot be read.
  libraryFiles.set("gg_other/lib/callback.js", "emitNet('gg_coilcab:vehicles:catalogue', 3);\n");
  runLibraryCode("emitNet('gg_coilcab:vehicles:catalogue', 3);\n", "@gg_other/lib/callback.js");
  runLibraryCode("emitNet('gg_coilcab:vehicles:catalogue', 4);\n", "@gg_lib/lib/unreadable.js");
  assert.equal(libraryIntents.length, 1,
    "a mismatching, undeclared or unreadable library caller must fail closed");
  assert.equal(libraryEmitted.length, 1, "refused library events must never reach the raw bridge");

  libraryFiles.set("gg_lib/lib/latent.js", "TriggerLatentServerEvent('gg_coilcab:bulk', 1024, 'payload');\n");
  runLibraryCode("TriggerLatentServerEvent('gg_coilcab:bulk', 1024, 'payload');\n", "@gg_lib/lib/latent.js");
  assert.equal(libraryIntents.length, 2, "the latent sender is verified the same way");
  assert.equal(libraryIntents[1].file, "@gg_lib/lib/latent.js");
  assert.equal(libraryIntents[1].eventName, "gg_coilcab:bulk");

  runLibraryCode("emitNet('own:event', 5);\n", "@managed_library_consumer/client.js");
  assert.equal(libraryIntents[2].file, "client.js", "the consumer's own files keep their route");
  assert.equal(libraryIntents[2].line, 1);

  // The local dispatch of a network-registered event names its own natives: a library line calling emit
  // may dispatch it, a library line naming only the server sender may not.
  let libraryLocalCalls = 0;
  libraryRuntime.onNet("gg:local:net", () => { libraryLocalCalls += 1; });
  libraryFiles.set("gg_lib/lib/localok.js", "emit('gg:local:net', 6);\n");
  runLibraryCode("emit('gg:local:net', 6);\n", "@gg_lib/lib/localok.js");
  assert.equal(libraryLocalCalls, 1, "a library line calling emit may dispatch the local network event");
  libraryFiles.set("gg_lib/lib/localbad.js", "emitNet('gg:sender', 7);\n");
  runLibraryCode("emit('gg:local:net', 7);\n", "@gg_lib/lib/localbad.js");
  assert.equal(libraryLocalCalls, 1, "a library line naming only the server sender may not dispatch it locally");
}

// A runtime that exposes setTick read-only (seen in 0r-hud-v3 and screencapture on the v8-v12.4 client
// runtime) must still load shared.js: the strict assignment threw and aborted the script. A writable timer
// keeps its guard.
{
  const timerHandlers = new Map();
  const addTimerHandler = (eventName, callback) => {
    timerHandlers.set(eventName, [...(timerHandlers.get(eventName) || []), callback]);
  };
  const intervals = [];
  const timerRuntime = {
    Date, Error, Map, Set, JSON, Promise,
    GetCurrentResourceName: () => "readonly_timer_resource",
    GetInvokingResource: () => null,
    GetNumResourceMetadata: () => 0,
    GetResourceMetadata: () => null,
    GetResourceState: () => "started",
    IsDuplicityVersion: () => false,
    LoadResourceFile: () => null,
    TriggerServerEventInternal() {},
    TriggerLatentServerEventInternal() {},
    emitNet() {},
    TriggerEventInternal(eventName, ...args) {
      for (const callback of timerHandlers.get(eventName) || []) callback(...args);
    },
    emit(eventName, ...args) { return timerRuntime.TriggerEventInternal(eventName, ...args); },
    on: addTimerHandler,
    onNet: addTimerHandler,
    AddEventHandler: addTimerHandler,
    RegisterNetEvent: () => true,
    setInterval(callback, ms) { intervals.push({ callback, ms }); return intervals.length; },
    exports: {},
    source: 0,
  };
  timerRuntime.globalThis = timerRuntime;
  const originalSetTick = () => "original-setTick";
  Object.defineProperty(timerRuntime, "setTick", {
    value: originalSetTick, writable: false, enumerable: true, configurable: false,
  });
  const originalSetInterval = timerRuntime.setInterval;
  const timerContext = vm.createContext(timerRuntime);
  vm.runInContext(sharedJs, timerContext, { filename: "@Wails/stuff/shared/shared.js", timeout: 5000 });
  assert.equal(vm.runInContext("setTick", timerContext), originalSetTick,
    "a read-only setTick stays the runtime's own function");
  assert.equal(vm.runInContext("setTick()", timerContext), "original-setTick");
  assert.notEqual(vm.runInContext("setInterval", timerContext), originalSetInterval,
    "a writable setInterval still gets its guard");
  assert.equal(intervals.length, 1, "shared.js' own heartbeat interval was registered before the guards");
  vm.runInContext("setInterval(() => {}, 250)", timerContext, { filename: "@readonly_timer_resource/client.js" });
  assert.equal(intervals.length, 2, "the guarded setInterval still schedules through the original");
  assert.equal(intervals[1].ms, 250);
}

// The read-only fix must stay an exception guard around the assignment, not a removal of the guard.
assert.match(sharedJs, /try \{\n\s+globalThis\[timerName\] = function/,
  "the timer guard assignment must be wrapped so a read-only timer cannot abort shared.js");

// A resource that load()s its own client code under a single-@ chunk name of its own gets a warning;
// the @@clientloader convention, a @@library chunk and a plain load() without a chunk name do not.
{
  const loaderRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-custom-loader-"));
  const make = (name, clientSource) => {
    const dir = path.join(loaderRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "fxmanifest.lua"), "fx_version 'cerulean'\ngame 'gta5'\nclient_script 'client.lua'\n");
    fs.writeFileSync(path.join(dir, "client.lua"), clientSource);
    return {
      name, path: dir, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false,
      scripts: { client: ["client.lua"], server: [], shared: [] }, clientloader: { entries: [] },
    };
  };
  const resources = [
    make("selfloader", 'local chunk = load(file.code, ("@%s/%s"):format(resourceName, file.path), "t")\n'),
    make("selfloader2", "local fn = load(code, '@selfloader2/client/x.lua')\n"),
    make("conforming", 'local chunk = load(file.code, "@@clientloader: " .. file.path, "t")\n'),
    make("library", "local chunk = load(text, ('@@ox_lib/%s/%s.lua'):format(m, ctx))\n"),
    make("plain", "local fn = load(code)\nlocal other = load('return 1')\n"),
  ];
  const result = runInstaller(resources, [], "install", false);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.clientLoader.warnings.filter((w) => w.reason === "custom_loader_detected").map((w) => w.resource).sort(),
    ["selfloader", "selfloader2"],
    "only a load() under the resource's own single-@ chunk name is a nonconforming custom loader",
  );
  const ignored = runInstaller([make("ignoredloader", 'load(c, ("@%s/x"):format(n))\n')], ["ignoredloader"], "install", false);
  assert.deepEqual(ignored.clientLoader.warnings, [], "an ignored resource is never warned about");
  fs.rmSync(loaderRoot, { recursive: true, force: true });
}
assert.match(serverLua, /warning\.reason == 'custom_loader_detected'/, "server.lua must print the custom loader warning");

console.log("shared integration/child installer tests: PASS");
