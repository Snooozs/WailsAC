#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import luaparse from "luaparse";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const read = (relativePath) =>
  fs.readFileSync(path.join(ROOT, relativePath), "utf8");

const manifest = read("Wails/fxmanifest.lua");
const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");
const nodeTransport = read("Wails/stuff/server/ingress.js");
const nuiHtml = read("Wails/web/ui.html");
const nui = read("Wails/web/ui.js");
const ingressHandlers = read("Panel/apps/ingress-api/src/handlers.ts");
const ingressWs = read("Panel/apps/ingress-api/src/ws.ts");
const evidenceRoute = read("Panel/apps/server/src/routes/evidence.ts");
const licenseRoutes = read("Panel/apps/server/src/routes/licenses.ts");
const bansPage = read("Panel/apps/web/app/dashboard/server/[serverId]/bans/page.tsx");
const executorPayload = read("scripts/executor-bypass-payload.lua");

for (const [name, source] of [
  ["client.lua", client],
  ["server.lua", server],
  ["executor-bypass-payload.lua", executorPayload],
]) {
  assert.doesNotThrow(
    () => luaparse.parse(source, { luaVersion: "5.3" }),
    `${name} must remain valid Lua syntax`,
  );
}

function blockBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `missing block start: ${start}`);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `missing block end after ${start}: ${end}`);
  return source.slice(startIndex, endIndex);
}

// secure-transport.js was merged into ui.js 2026-07-22 (a separate file only existed so it could
// load, and thus run, before ui.js via its own <script> tag - see the marker comments themselves).
// Extracting this exact slice lets the runtime vectors in test-secure-transport.mjs keep
// sandbox-executing JUST the transport code in isolation, without ui.js's DOM/WebGL/MediaRecorder/
// RTCPeerConnection dependencies the minimal fake-browser harness can't provide.
const browserTransport = blockBetween(
  nui,
  "// === WAILS SECURE TRANSPORT (browser) START ===",
  "// === WAILS SECURE TRANSPORT (browser) END ===",
);

// Browser and Lua initialise independently. A one-shot ready notification can race the Lua
// callback registration and leave an otherwise healthy player without transport; retain a bounded
// retry instead of silently degrading into heartbeat failures.
assert.match(browserTransport, /function announceBrowserReady\(attempt = 0\)/);
assert.match(browserTransport, /if \(attempt >= 20\)/);
assert.match(browserTransport, /setTimeout\(\(\) => announceBrowserReady\(attempt \+ 1\), 250\)/);

assert.match(manifest, /version\s+['"]0\.2\.1['"]/, "resource version must be 0.2.1");
assert.match(manifest, /stuff\/server\/ingress\.js/);
assert.doesNotMatch(manifest, /stuff\/server\/transport\.js/);
assert.doesNotMatch(manifest, /web\/secure-transport\.js/, "secure-transport.js was merged into ui.js and no longer ships as its own file");
assert.match(manifest, /web\/ui\.js/);

// Regression contract for reverted commit 36fe0d5: an empty validator registry must never sit in
// front of the shared ban choke point again.
assert.doesNotMatch(server, /DetectionValidators|isDetectionCorroborated/);
const reportHandler = blockBetween(
  server,
  "local function handleSecureDetectionReport",
  "local secureMessageHandlers",
);
assert.match(
  reportHandler,
  /reportAndBanPlayer\(src, detectionType, reason, detectionType == 'AntiCheatTamper'\)/,
);
assert.doesNotMatch(server, /RegisterServerEvent\('wails:reportDetection'\)/);

// Saving Panel detection toggles must push the complete normalized configuration over the existing
// authenticated downstream socket, update the server source of truth, then replace the client's
// private config plus integrity baselines without restarting or rotating its session.
const configurationRouteStart = licenseRoutes.indexOf('licensesRouter.patch("/licenses/:id/configuration"');
assert.notEqual(configurationRouteStart, -1, "missing license configuration update route");
const configurationRoute = licenseRoutes.slice(configurationRouteStart);
assert.match(
  configurationRoute,
  /publishDownstreamEvent\(license\.id,\s*\{\s*type: "configuration:update",\s*configuration/,
);
const configurationPushHandler = blockBetween(
  server,
  "AddEventHandler('wails:push:configuration:update'",
  "-- NUI -> client -> server evidence relay",
);
assert.match(configurationPushHandler, /detectionConfig = cleanConfig/);
assert.match(configurationPushHandler, /sendSecureControl\(target, 'detection_config_update'/);
assert.match(
  server,
  /sendSecureControl\(src, 'detection_config_update', \{ configuration = detectionConfig \}, 1\)/,
);
assert.match(client, /secureControlHandlers\.detection_config_update = function\(data\)/);
assert.match(client, /local cleanConfig = sanitizeDetectionConfig\(data\.configuration\)/);
assert.match(client, /updateDetectionConfigBaseline\(detectionConfig\)/);
assert.match(client, /trustedDetectionConfigView = trustedWailsTable\.DetectionConfig/);

// The always-on named-vs-raw native cross-check is an armed AntiCheatTamper signal. Keep it on the
// canonical protected BanPlayer path so it inherits client dedupe, critical transport delivery and
// the heartbeat detection-report witness; the retired log-only message type must not return.
const nativeCrossCheck = blockBetween(
  client,
  "local nativeCrossCheckConfig",
  "-- Devlog drain thread for the native-provenance-by-debug.getinfo check REMOVED",
);
assert.match(nativeCrossCheck, /enabled = true/);
assert.match(nativeCrossCheck, /Trusted\.pcall\(trustedBanPlayer, 'AntiCheatTamper', mismatchReason\)/);
assert.doesNotMatch(nativeCrossCheck, /secureSend,\s*['"]native_cross_check['"]/);
assert.doesNotMatch(server, /native_cross_check|nativecrosscheck|handleNativeCrossCheck/);

// Tamper signals intentionally work before wails:init and are not optional detections.
for (const [eventName, nextEvent] of [
  ["wails:bootstrapCompromised", "wails:nativeTampered"],
  ["wails:nativeTampered", "wailsban"],
]) {
  const handler = blockBetween(server, `RegisterServerEvent('${eventName}')`, nextEvent);
  assert.doesNotMatch(handler, /sessionTokens|detectionConfig|allowRequest/);
  assert.match(handler, /reportAndBanPlayer\(/);
}

// Post-bootstrap wrappers and raw proxy shadows are restored and reported through the captured
// TriggerServerEvent reference, not through the public slot being inspected.
assert.match(client, /global-native-slot/);
assert.match(client, /Trusted\.rawset\(globalEnvironment, name, trusted\)/);
assert.match(client, /native-shadow/);
assert.match(client, /Trusted\.pcall\(trustedTriggerServerEvent, 'wails:nativeTampered'/);
assert.match(client, /local trustedWailsTable = Wails/);
assert.match(client, /Trusted\.rawset\(globalEnvironment, '_G', globalEnvironment\)/);
assert.match(client, /Trusted\.rawset\(globalEnvironment, 'Wails', trustedWailsTable\)/);
assert.match(client, /reportTamper\('global-environment-slot', '_G'\)/);
assert.match(client, /reportTamper\('global-environment-slot', 'Wails'\)/);

// Bootstrap must reject both deleted primitives and common no-op replacements before treating them
// as trusted references. A surviving table with a poisoned debug/json/Citizen member is equally a
// compromise, not a harmless partial environment.
assert.match(client, /local primitiveProbeOk, primitiveProbePassed = bootstrapPcall\(function\(\)/);
assert.match(client, /signalBootstrapCompromise\('primitive-semantics'\)/);
assert.match(client, /bootstrapRawset\(probeTable, probeKey, probeValue\)/);
assert.match(client, /local libraryProbeOk, libraryProbeFailure = bootstrapPcall\(function\(\)/);
// Per-condition failure tags (2026-07-25 diagnostic pass, after a real Luraph build false-banned
// under the old single opaque 'library-semantics' reason with no way to tell which check actually
// failed) - both the thrown-pcall-error path and the named-condition path must still report under
// the same 'library-semantics' prefix, not a silently different/renamed category.
assert.match(client, /signalBootstrapCompromise\('library-semantics:pcall-error:' \.\. tostring\(libraryProbeFailure\)\)/);
assert.match(client, /signalBootstrapCompromise\('library-semantics:' \.\. tostring\(libraryProbeFailure\)\)/);
// string.dump's own functional failure (expected under real Luraph, which disables it) must still
// fall back to verifying string.dump's identity is genuinely native via debug.getinfo, never just
// trust LPH_OBFUSCATED being set - that would remove this whole layer for 100% of production.
assert.match(client, /local dumpInfoOk, dumpInfo = bootstrapPcall\(debug\.getinfo, string\.dump, 'S'\)/);
assert.match(client, /dumpInfo\.what == 'C'/);
assert.match(client, /debug\.getupvalue\(debugProbe, 1\)/);
// debugProbe must stay literal/unvirtualized under Luraph (2026-07-25, confirmed root cause of the
// real-build false-ban: a virtualized debugProbe's real upvalues are Luraph's own interpreter
// state, not this file's `captured`, so debug.getupvalue was truthfully describing a different
// closure than the one the check meant to test) - without LPH_NO_VIRTUALIZE this regresses silently.
assert.match(client, /local debugProbe = LPH_NO_VIRTUALIZE\(function\(\) return captured end\)/);
assert.match(client, /Citizen\.SetEventRoutine/);
assert.match(client, /Citizen\.SetBoundaryRoutine/);
// A forwarding Lua wrapper installed before Wails starts must not pass merely because it preserves
// ordinary primitive behavior. The bootstrap admits only the expected non-dumpable C/runtime
// standard-library closures, using string.dump and debug.getinfo as independent provenance probes.
assert.match(client, /local bootstrapStringDump = string and string\.dump/);
assert.match(client, /local bootstrapDebugGetInfo = debug and debug\.getinfo/);
assert.match(client, /string\.dump, LPH_NO_VIRTUALIZE\(function\(\) return true end\), true/);
assert.match(client, /local function isTrustedRuntimePrimitive\(fn\)/);
assert.match(client, /local dumpOk = bootstrapPcall\(bootstrapStringDump, fn, true\)/);
assert.match(client, /info\.what == 'C'/);
assert.match(client, /signalBootstrapCompromise\('primitive-provenance'\)/);

// `_ENV` is a lexical chunk upvalue rather than an `_G` slot. Capture it before even the Luraph
// development fallback runs, then monitor it from a non-virtualized closure that can restore a nil
// upvalue and report through already-localized primitives without performing a global lookup.
assert.match(client, /local trustedChunkEnvironment = _ENV/);
assert.ok(
  client.indexOf("local trustedChunkEnvironment = _ENV") < client.indexOf("if not LPH_OBFUSCATED then"),
  "the chunk environment must be captured before any other executable Wails client code",
);
const chunkEnvironmentGuard = blockBetween(
  client,
  "local chunkEnvironmentGuard = LPH_NO_VIRTUALIZE(function()",
  "Trusted.pcall(Trusted.Citizen.CreateThread, chunkEnvironmentGuard)",
);
assert.match(chunkEnvironmentGuard, /Trusted\.Citizen\.Wait\(250\)/);
assert.match(chunkEnvironmentGuard, /if _ENV ~= trustedChunkEnvironment then/);
assert.match(chunkEnvironmentGuard, /_ENV = trustedChunkEnvironment/);
assert.match(chunkEnvironmentGuard, /Trusted\.pcall\(reportTamper, 'chunk-environment-upvalue', '_ENV'\)/);
assert.match(chunkEnvironmentGuard, /'wails:nativeTampered'/);
assert.match(chunkEnvironmentGuard, /'chunk-environment-upvalue:_ENV'/);
assert.doesNotMatch(chunkEnvironmentGuard, /\bTriggerServerEvent\(/);
// Negative lookbehind for a preceding '.' (2026-07-25, after the Trusted-table rename): the
// trusted call is now Trusted.Citizen.Wait(...), not a bare local - \bWait\( alone would still
// match that (the '.' before "Wait" is itself a word boundary), so this must specifically reject
// an UNQUALIFIED Wait( call, not "Wait(" as a member-access suffix of any kind.
assert.doesNotMatch(chunkEnvironmentGuard, /(?<!\.)\bWait\(/);

// FiveM resolves GTA natives through _G's metatable, so pairs(_G) does not enumerate them. Resolve
// the reviewed surface once, pin that trusted reference as a raw slot and restore later shadows.
assert.match(client, /local PROTECTED_DYNAMIC_FUNCTION_NAMES = \{/);
assert.match(client, /protectedDynamicFunctions\[name\] = value/);
assert.match(client, /rawset\(globalEnvironment, name, value\)/);
assert.match(client, /reportTamper\('dynamic-native-slot', name\)/);
assert.match(client, /local function readClientTimer\(\)/);
const dynamicNamesBlock = blockBetween(
  client,
  "local PROTECTED_DYNAMIC_FUNCTION_NAMES = {",
  "local protectedDynamicFunctions",
);
const protectedDynamicNames = new Set(
  [...dynamicNamesBlock.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
);
for (const requiredName of [
  "GetGameTimer", "PlayerPedId", "PlayerId", "GetEntityCoords", "GetEntityModel",
  "GetSelectedPedWeapon", "GetGameplayCamCoord", "GetGameplayCamRot", "GetPlayerInvincible",
  "GetEntityProofs", "NetworkGetEntityOwner", "LoadResourceFile", "CancelEvent",
  "GetPlayerPed", "IsControlPressed", "SetStateBagValue",
]) {
  assert.ok(protectedDynamicNames.has(requiredName), `missing protected dynamic function: ${requiredName}`);
}
for (const match of client.matchAll(/\{ name = '([A-Za-z0-9_]+)'/g)) {
  assert.ok(protectedDynamicNames.has(match[1]), `native-watch dependency is not pinned: ${match[1]}`);
}
const clientCodeWithoutLineComments = client.replace(/--[^\r\n]*/g, "");
for (const match of clientCodeWithoutLineComments.matchAll(/(?<![\.:A-Za-z0-9_])([A-Z][A-Za-z0-9_]*)\s*\(/g)) {
  // LPH_* wrappers are consumed by Luraph at build time; their development fallbacks are
  // intentionally inert. They are not FiveM natives that belong in the dynamic-native baseline.
  if (["TriggerServerEvent", "LPH_JIT_MAX", "LPH_NO_VIRTUALIZE", "LPH_NO_UPVALUES"].includes(match[1])) continue;
  assert.ok(protectedDynamicNames.has(match[1]), `bare client native call is not pinned: ${match[1]}`);
}
const protectedGlobalsBlock = blockBetween(
  client,
  "local protectedGlobalFunctions = {",
  "Trusted.Citizen.CreateThread(function()",
);
const protectedGlobalNames = new Set(
  [...protectedGlobalsBlock.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
);
for (const requiredName of [
  "rawget", "rawset", "type", "tostring", "pairs", "next", "ipairs", "pcall", "xpcall",
  "assert", "collectgarbage", "error", "setmetatable", "tonumber", "CreateThreadOld",
  "DuplicateFunctionReference", "encode", "decode", "rawencode", "rawdecode",
]) {
  assert.ok(protectedGlobalNames.has(requiredName), `missing protected global function: ${requiredName}`);
}
// The user-owned Noclip block is reviewed separately from the executable native-call baseline.
// This works whether the block is temporarily disabled with --[[ ... ]] or active in a local test.
const noclipStartText = "Wails.Native.CreateThread(function()\n    local uzuinccounter";
const noclipStartIndex = client.indexOf(noclipStartText);
assert.notEqual(noclipStartIndex, -1, `missing Noclip block start: ${noclipStartText}`);
const noclipEndText = "\nend)\n";
const noclipEndIndex = client.indexOf(noclipEndText, noclipStartIndex + noclipStartText.length);
assert.notEqual(noclipEndIndex, -1, "missing Noclip block end");
const noclipDraft = client.slice(noclipStartIndex, noclipEndIndex);
const clientWithoutNoclip = client.slice(0, noclipStartIndex)
  + client.slice(noclipEndIndex + noclipEndText.length);
const clientWithoutLineComments = clientWithoutNoclip.replace(/--[^\r\n]*/g, "");
const allowedNativeMembers = new Set([
  "AddEventHandler", "CreateThread", "debug", "getmetatable", "ipairs", "json", "pcall", "print",
  "RegisterNetEvent", "RegisterNUICallback", "SendNUIMessage", "setmetatable", "string",
  "table", "tonumber", "tostring", "TriggerServerEvent", "type", "Wait",
]);
for (const match of clientWithoutLineComments.matchAll(/\bNative\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
  assert.ok(allowedNativeMembers.has(match[1]), `unsafe or unreviewed Native snapshot member: ${match[1]}`);
}

// A frozen library entry is a proxy, not the original global table. Comparing _G.json directly
// against nativeSnapshot.json caused a deterministic false ban on the first watchdog tick.
assert.match(client, /local originalTableIdentities = \{\}/);
assert.match(client, /originalTableIdentities\[name\] = value/);
assert.match(client, /Trusted\.rawget\(globalEnvironment, tableName\) ~= original/);
assert.match(client, /Trusted\.rawget\(original, member\) ~= trustedValue/);
assert.match(client, /for member in Trusted\.next, proxy do/);
assert.match(client, /local trustedVersionGlobal = rawget\(globalEnvironment, 'VERSION'\)/);
assert.match(client, /Trusted\.rawget\(globalEnvironment, 'VERSION'\) ~= trustedVersionGlobal/);
assert.match(client, /reportTamper\('global-environment-slot', 'VERSION'\)/);
assert.doesNotMatch(client, /Trusted\.rawget\(globalEnvironment, 'json'\) ~= nativeSnapshot\.json/);
assert.match(client, /DEEP_FREEZE_TABLE_NAMES = \{[^\n]*'io'[^\n]*'package'/);

// Read-only proxies must never return their private source/backing as pairs() state. Every exposed
// iterator enumerates a disposable copy, and the Native/DetectionConfig proxies are purged
// generically rather than through an incomplete name list.
assert.match(client, /local function readonlyPairs\(source\)/);
assert.match(client, /return bootstrapNext, copy, nil/);
assert.match(client, /local function readonlyPublicNativePairs\(source\)/);
assert.match(client, /local PRIVATE_NATIVE_KEYS = \{/);
for (const privateNative of [
  "TriggerEventInternal", "TriggerServerEventInternal", "TriggerLatentServerEventInternal",
  "RegisterResourceAsEventHandler",
]) {
  assert.match(client, new RegExp(`${privateNative} = true`));
}
assert.match(client, /reportTamper\('private-native-access', Trusted\.tostring\(key\)\)/);
assert.doesNotMatch(client, /__pairs\s*=\s*function\(\)\s*return\s+next,\s*(?:backing|source|nativeSnapshot)/);
assert.match(client, /for name in Trusted\.next, Native do/);
assert.match(client, /reportTamper\('native-shadow', Trusted\.tostring\(name\)\)/);
assert.match(client, /for key in Trusted\.next, trustedDetectionConfigView do/);
assert.match(client, /detection-config-shadow/);

// Metatable poisoning may not kill the watchdog. Public getmetatable is locked, repair uses the
// privately captured debug primitives, and the whole pass is protected by pcall.
assert.match(client, /WAILS_METATABLE_LOCK = 'Wails:locked'/);
assert.match(client, /Trusted\.debug\.getmetatable/);
assert.match(client, /Trusted\.debug\.setmetatable/);
assert.match(client, /local integrityOk, integrityError = Trusted\.pcall\(function\(\)/);
assert.match(client, /global-environment-metatable/);

// Sensitive client bridges require an unforgeable per-chunk capability. secureSend remains private
// and is not published as an encryption oracle on Wails.Transport.
assert.match(client, /local internalApiCapability = \{\}/);
for (const name of [
  "TriggerServerEvent",
  "RegisterNetEvent",
  "AddEventHandler",
  "RegisterNUICallback",
  "SendNUIMessage",
]) {
  assert.match(client, new RegExp(`'${name}'`));
}
assert.match(client, /internal-api-capability/);
assert.match(client, /local internalApiCallDepth = 0/);
assert.match(client, /local nestedSchedulerCall = name == 'AddEventHandler' and internalApiCallDepth > 0/);
assert.match(client, /Trusted\.table\.pack\(Trusted\.pcall\(original, \.\.\.\)\)/);
assert.match(client, /Trusted\.table\.pack\(Trusted\.pcall\(original, capability, \.\.\.\)\)/);
assert.match(client, /secure_transport_capability_challenge/);
assert.match(client, /secure_transport_browser_confirm/);
assert.match(client, /webrtc_capability_challenge/);
assert.match(client, /webrtc_browser_confirm/);
assert.match(nui, /secure_transport_browser_confirm/);
assert.match(nui, /webrtc_browser_confirm/);
assert.match(client, /local transportBacking = \{\}/);
assert.doesNotMatch(client, /local transportBacking = \{\s*Send\s*=/);
assert.match(client, /browserCapability ~= transportBrowserCapability/);
assert.match(client, /webrtcBrowserCapability/);
assert.match(browserTransport, /crypto\.getRandomValues\(browserCapabilityBytes\)/);
assert.match(browserTransport, /message\.browserCapability !== browserCapability/);
assert.doesNotMatch(nui, /window\.__wailsHealthCheck/);
assert.match(nuiHtml, /Content-Security-Policy/);
assert.match(nuiHtml, /script-src 'self'/);

// Multiple mutations are aggregated once per watchdog tick and remain latched for the rest of the
// session, so restoring the public slots cannot erase the historical signal. That latch also feeds
// a second, independent channel: the client heartbeat's own tamper flag (see below), so the signal
// isn't solely dependent on the static wails:nativeTampered event ever reaching the server.
assert.match(client, /local MAX_LATCHED_TAMPER_FINDINGS = 16/);
assert.match(client, /local function heartbeatTamperReason\(\)/);
assert.match(client, /latchedTamperFindings\[1\]/);
assert.match(client, /MAX_HEARTBEAT_TAMPER_REASON_LENGTH = 160/);
assert.match(client, /local function flushTamperReport\(\)/);
assert.match(client, /'wails:nativeTampered', 'aggregate', summary/);
assert.match(client, /local tamperCount = #latchedTamperFindings/);

// Native-call stack validation ("IsValidExecution", ported 2026-07-23). Must be a real function,
// not a bare do...end block: a `return` inside a plain do...end at chunk top level exits the
// WHOLE FILE, not just that block - a bug caught and fixed during this port (see the block's own
// header comment). Locking in the fixed shape so it can't silently regress back to `do`.
assert.match(client, /local function initNativeExecValidation\(\)/);
assert.doesNotMatch(
  client,
  /do\s*\n\s*local trustedLoadResourceFile/,
  "the native-exec validation block must not be a bare do...end (return would exit the whole chunk)",
);
const nativeExecBlock = blockBetween(
  client,
  "local function initNativeExecValidation()",
  "initNativeExecValidation()",
);
assert.match(nativeExecBlock, /trustedGetCurrentResourceName = protectedDynamicFunctions\.GetCurrentResourceName/);
assert.match(nativeExecBlock, /trustedGetResourceState and trustedGetCurrentResourceName\) then/);
assert.match(nativeExecBlock, /local directCaller = stacks\[2 \+ additionalStacks\]/);
assert.match(nativeExecBlock, /exec-direct-callsite/);
assert.match(nativeExecBlock, /if not ok or Trusted\.type\(resourceName\) ~= 'string' then return end/);
// blockBetween above already proves a standalone "initNativeExecValidation()" call exists AFTER
// the full "local function initNativeExecValidation()" definition text (its end-marker search
// starts past the start-marker's own extent) - i.e. the function is actually invoked, not just
// defined. No separate assertion needed; this comment documents why.

// Detection #6 self-calibration (rework 2026-07-23): a mismatch against the hardcoded FXServer
// scheduler.lua/deferred.lua line-number whitelist must NOT reject on its own until this build has
// empirically reconfirmed the whitelist is still accurate - otherwise a Cfx.re artifact update that
// shifts those line numbers turns this into a standing false-positive machine (see the detection's
// own comment). Confirmed-count must be capped at the threshold, not grown unbounded.
assert.match(nativeExecBlock, /local SCHEDULER_PATTERN_CONFIRM_THRESHOLD = 3/);
assert.match(nativeExecBlock, /sawConfirmedSchedulerPattern and schedulerPatternConfirmations < SCHEDULER_PATTERN_CONFIRM_THRESHOLD/);
assert.match(
  nativeExecBlock,
  /if sawSchedulerMismatch and schedulerPatternConfirmations >= SCHEDULER_PATTERN_CONFIRM_THRESHOLD then\s*\n\s*return false, 'exec#6:' \.\. funcName/,
  "detection #6 must only reject once the whitelist has been empirically reconfirmed, never on a bare mismatch",
);

// Rejected calls are blocked (never fall through to the real native) and reported through the
// existing aggregate tamper pipeline, not a new/separate reporting path.
const protectNativeBlock = blockBetween(nativeExecBlock, "local function protectNative(name)", "PROTECTED_EXEC_NATIVES");
assert.match(protectNativeBlock, /reportTamper\('native-exec', callOk and \(reason or name\) or \('exec-error:' \.\. name\)\)/);
assert.ok(
  // lastIndexOf for "return original(...)" - the wrapper's own explanatory comment mentions that
  // exact phrase in prose earlier in this block, which a plain indexOf would match instead of the
  // real statement.
  protectNativeBlock.indexOf("reportTamper('native-exec'") < protectNativeBlock.lastIndexOf("return original(...)"),
  "a rejected call must report and return before ever reaching the real native",
);
// A short/anomalous stack can make the validator index a nil debug field and error (see the
// wrapper's own comment) - that must fail CLOSED (pcall'd, error treated as invalid), never let an
// uncaught error skip straight to the real native. Found during adversarial self-review 2026-07-23.
assert.match(protectNativeBlock, /local callOk, isValid, reason = Trusted\.pcall\(validateNativeCallStack, name, stacks, 0\)/);
assert.match(protectNativeBlock, /if not callOk or not isValid then/);
assert.match(protectNativeBlock, /if name == 'SetStateBagValue' then/);
assert.match(protectNativeBlock, /protectedStateBagKeys\[key\]/);
assert.match(protectNativeBlock, /reportTamper\('state-bag-token-write', key\)/);
assert.match(protectNativeBlock, /nativeSnapshot\[name\] = wrapper/);
assert.match(protectNativeBlock, /protectedDynamicFunctions\[name\] = wrapper/);
// Deliberately NOT wrapped - see the block header for why (hot-path + self-recursion risk). Scoped
// to just the PROTECTED_EXEC_NATIVES table contents, not the whole block - 'CreateThread' also
// legitimately appears in FUNCTION_START_TERMS above (an unrelated source-pattern string, not a
// wrapped native), which a whole-block substring search would false-positive against.
const protectedExecNativesTable = blockBetween(
  nativeExecBlock,
  "local PROTECTED_EXEC_NATIVES = {",
  "for i = 1, #PROTECTED_EXEC_NATIVES do",
);
for (const hotPathPrimitive of ["'pcall'", "'xpcall'", "'CreateThread'", "'load'"]) {
  assert.ok(
    !protectedExecNativesTable.includes(hotPathPrimitive),
    `hot-path primitive should not be in the wrapped native list: ${hotPathPrimitive}`,
  );
}
assert.match(protectedExecNativesTable, /'SetEntityHealth'/);
assert.match(protectedExecNativesTable, /'SetPlayerInvincible'/);
assert.match(protectedExecNativesTable, /'SetStateBagValue'/);

// Regression guard for a real production false-ban (2026-07-24): TriggerServerEvent was wrapped by
// protectNative (which only ever sets the raw global, never nativeSnapshot) while ALSO being
// restored by the pre-existing protectedGlobalFunctions watchdog (which restores back to
// nativeSnapshot[name] - the ORIGINAL unwrapped native - every tick). Two watchdogs fought over the
// same global slot forever, each firing reportTamper on every flip, flushing into a continuous
// stream of wails:nativeTampered bans on every single join. protectNative must never be used on a
// name that's also in protectedGlobalFunctions/PROTECTED_DYNAMIC_FUNCTION_NAMES unless every
// baseline is updated to the wrapper. protectNative now does that explicitly, allowing reviewed
// overlap such as SetStateBagValue without recreating the old watchdog fight.
const protectedExecNames = [...protectedExecNativesTable.matchAll(/'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
assert.ok(protectedExecNames.length > 0, "PROTECTED_EXEC_NATIVES extraction must not be empty");
for (const name of protectedExecNames) {
  if (protectedGlobalNames.has(name) || protectedDynamicNames.has(name)) {
    assert.match(protectNativeBlock, /nativeSnapshot\[name\] = wrapper/);
    assert.match(protectNativeBlock, /protectedDynamicFunctions\[name\] = wrapper/);
  }
}

// Detection #1 gap closed (second adversarial review pass, 2026-07-24): short_src == '?' used to
// only reject when ALSO paired with source == '=?' AND a present info2.name; anything short_src=='?'
// that didn't match those two extra conditions fell through to the later early-exit and was
// auto-trusted. Detection #1 must now be the sole, unconditional authority on short_src=='?', and
// the later early-exit must no longer carve that case out for itself.
const detection1CodeBlock = blockBetween(
  nativeExecBlock,
  "if info.short_src == '?' then",
  "-- DETECTION #1.3-#1.6",
);
assert.match(detection1CodeBlock, /return false, 'exec#1:' \.\. funcName\s*\n\s*end/);
assert.doesNotMatch(detection1CodeBlock, /source == '=\?'/, "detection #1 must reject on short_src=='?' alone, not require source=='=?' too");
assert.doesNotMatch(detection1CodeBlock, /info2\.name/, "detection #1 must reject on short_src=='?' alone, not require info2.name too");
const laterEarlyExitBlock = blockBetween(nativeExecBlock, "-- DETECTION #1.3-#1.6", "-- Function-boundary validation");
assert.doesNotMatch(
  laterEarlyExitBlock,
  /info\.short_src == '\?'/,
  "the later early-exit must not auto-trust short_src=='?' - detection #1 above already owns that case exclusively",
);
assert.match(laterEarlyExitBlock, /if Trusted\.string\.sub\(info\.short_src, 1, CITIZEN_PREFIX_LEN\) == CITIZEN_PREFIX then/);

// Cache safety valve (rework 2026-07-23): bounded iteration, never walks past the cap.
assert.match(nativeExecBlock, /local UNBOUNDED_CACHE_SAFETY_CAP = 5000/);
assert.match(nativeExecBlock, /local function clearCacheIfOversized\(cache\)/);
assert.match(nativeExecBlock, /clearCacheIfOversized\(siteValidityCache\)/);
assert.match(nativeExecBlock, /clearCacheIfOversized\(activeLinesCache\)/);

// load()/loadstring() chunkname-spoofing fix (adversarial self-review 2026-07-23, generalized
// 2026-07-24): a chunk loaded with a chunkname resolving to ANY real "@resource/file" shape must be
// rejected outright, not just one claiming to be Wails' own file - nothing legitimate in this
// resource ever calls load()/loadstring() at all, so there's no reason to allow spoofing ANY
// resource's path, not only this one's.
assert.match(nativeExecBlock, /local function isSpoofedResourceChunkname\(chunkname\)/);
assert.match(nativeExecBlock, /return not loadCall and resource ~= nil/);
const protectLoadBlock = blockBetween(
  nativeExecBlock,
  "local function protectLoadFunction(name)",
  "protectLoadFunction('load')",
);
assert.match(protectLoadBlock, /if chunkname ~= nil or isSpoofedResourceChunkname\(chunkname\) or binaryChunk or unsafeMode then/);
assert.match(protectLoadBlock, /return nil, 'blocked'/);
assert.ok(
  protectLoadBlock.indexOf("if chunkname ~= nil or isSpoofedResourceChunkname(chunkname) or binaryChunk or unsafeMode then") <
    protectLoadBlock.lastIndexOf("return original(chunk, nil, 't', env)"),
  "the spoofed-chunkname check must run before a load()/loadstring() call is ever allowed through",
);
// Registers into nativeSnapshot (not just the raw global) so the existing invoker watchdog defends
// this wrapper too, instead of restoring the original unwrapped load/loadstring on its next tick.
assert.match(protectLoadBlock, /nativeSnapshot\[name\] = wrapper/);
assert.match(nativeExecBlock, /protectLoadFunction\('load'\)/);
assert.match(nativeExecBlock, /protectLoadFunction\('loadstring'\)/);

// Citizen.InvokeNative fix (fourth adversarial review pass, 2026-07-24): a bare 'InvokeNative'
// global doesn't exist to wrap (server.lua already treats Citizen.InvokeNative, a table member, as
// the real low-level native-dispatch mechanism for its own debug-tool detection) - the removed
// PROTECTED_EXEC_NATIVES entry was a silent no-op. Every named native the other wrappers protect is
// underneath a thin wrapper around this exact member, so leaving it unwrapped would let
// Citizen.InvokeNative(rawHash, ...) skip all of them at once.
assert.doesNotMatch(protectedExecNativesTable, /'InvokeNative'/, "the no-op bare-global entry must stay removed - see protectCitizenNative instead");
const protectCitizenBlock = blockBetween(
  nativeExecBlock,
  "local function protectCitizenNative(name)",
  "protectCitizenNative('InvokeNative')",
);
assert.match(protectCitizenBlock, /local citizenTable = nativeSnapshot\.Citizen/);
assert.match(protectCitizenBlock, /local callOk, isValid, reason = Trusted\.pcall\(validateNativeCallStack, name, stacks, 0\)/);
assert.match(protectCitizenBlock, /wrappedCitizenMembers\[name\] = wrapper/);
assert.match(protectCitizenBlock, /Trusted\.rawset\(citizenTable, name, wrapper\)/);
assert.ok(
  !nativeExecBlock.includes("nativeSnapshot.Citizen = ") && !nativeExecBlock.includes("nativeSnapshot['Citizen'] ="),
  "must only wrap the InvokeNative member, never replace the whole Citizen table reference",
);
// Every public dispatcher entry that can reveal/recreate a raw game-native closure is covered;
// scheduler hot paths such as Await/CreateThread remain untouched.
for (const name of ["InvokeNative", "InvokeNative2", "GetNative", "LoadNative"]) {
  assert.match(nativeExecBlock, new RegExp(`protectCitizenNative\\('${name}'\\)`));
}
for (const name of [
  "SetBoundaryRoutine", "SetEventRoutine", "SetStackTraceRoutine", "SetCallRefRoutine",
  "SetDuplicateRefRoutine", "SetDeleteRefRoutine",
]) {
  assert.match(nativeExecBlock, new RegExp(`'${name}'`));
}

// Upvalue/native extraction hardening (POCs 1-6): public debug mutation/introspection entry
// points are fail-closed for resource code, while Wails keeps private originals for repair. The
// wrappers are written into both the real debug table and Wails.Native.debug's frozen backing, so
// the readonly proxy cannot become an escape hatch. Citizen.InvokeNative also gets a member-level
// reassert, not merely a whole-table identity check.
assert.match(client, /getupvalue = nativeSnapshot\.debug and nativeSnapshot\.debug\.getupvalue/);
assert.match(client, /setupvalue = nativeSnapshot\.debug and nativeSnapshot\.debug\.setupvalue/);
const protectDebugBlock = blockBetween(
  nativeExecBlock,
  "local function protectDebugFunction(name)",
  "local PROTECTED_DEBUG_FUNCTIONS = {",
);
assert.doesNotMatch(protectDebugBlock, /callerSource/);
assert.doesNotMatch(protectDebugBlock, /CITIZEN_PREFIX/);
assert.match(protectDebugBlock, /reportTamper\('debug-api', name\)/);
assert.match(protectDebugBlock, /wrappedDebugMembers\[name\] = wrapper/);
assert.match(protectDebugBlock, /debugBacking\[name\] = wrapper/);
assert.match(protectDebugBlock, /Trusted\.rawset\(debugTable, name, wrapper\)/);
const protectedDebugTable = blockBetween(
  nativeExecBlock,
  "local PROTECTED_DEBUG_FUNCTIONS = {",
  "for i = 1, #PROTECTED_DEBUG_FUNCTIONS do",
);
for (const name of [
  "getinfo", "getupvalue", "setupvalue", "upvalueid", "upvaluejoin",
  "getlocal", "setlocal", "sethook", "gethook", "getregistry",
  "getmetatable", "setmetatable", "getuservalue", "setuservalue", "debug",
]) {
  assert.match(protectedDebugTable, new RegExp(`'${name}'`), `dangerous debug.${name} must remain wrapped`);
}
assert.match(nativeExecBlock, /local wrappedCitizenMembers = \{\}/);
assert.match(nativeExecBlock, /Trusted\.rawget\(globalEnvironment, 'Citizen'\) ~= citizenTable/);
assert.match(nativeExecBlock, /reportTamper\('citizen-member-shadow', name\)/);
assert.match(nativeExecBlock, /reportTamper\('debug-member-shadow', name\)/);

// POCs 1-3 and 9-10: the public helpers' actual function bodies and their private state are
// baselined and repaired. This explicitly covers in-place edits of the extracted detectionConfig
// table, setupvalue(secureSend = noop), setupvalue(sessionToken = nil), and the "same function
// identity, changed behaviour" case without relying on Luraph's Lua-5.1-only LPH_NO_UPVALUES macro.
assert.match(client, /local trustedSessionToken = nil/);
assert.match(client, /local trustedSecureSend = secureSend/);
assert.match(client, /local trustedDetectionConfigSnapshot = \{\}/);
assert.match(client, /updateDetectionConfigBaseline\(detectionConfig\)/);
assert.match(client, /trustedWailsTable\.BanPlayer = trustedBanPlayerBody/);
assert.match(client, /trustedWailsTable\.IsEnabled = trustedIsEnabledBody/);
assert.match(client, /local isDetectionEnabled = trustedIsEnabledBody/);
assert.match(client, /local clientFullyInitialized = false/);
assert.match(client, /if detectionType == 'AntiCheatTamper' then return true end/);
assert.match(client, /if not clientFullyInitialized then return false end/);
assert.match(client, /local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'/);
assert.match(client, /local REQUIRED_HEARTBEAT_SUCCESSES = 3/);
assert.match(client, /isAuthoritativeServerEvent\('heartbeat-ready'\)/);
assert.match(client, /clientFullyInitialized = true/);
assert.match(client, /isDetectionEnabled\('NoClip'\)/);
assert.match(client, /local protectedWailsSlots = \{ Native = true, BanPlayer = true/);
assert.match(client, /Wails\.BanPlayer\('NoClip',/);
assert.doesNotMatch(client, /Wails\.Report/);
assert.doesNotMatch(client, /reportDetection/);
assert.match(client, /local detectionReportAlreadySent = false/);
assert.match(client, /if not sessionToken or detectionReportAlreadySent then return end/);
assert.match(client, /detectionReportAlreadySent = true/);
assert.match(client, /trustedDetectionReportAlreadySent = true/);
assert.match(client, /BanPlayer\.detectionReportAlreadySent/);
assert.match(noclipDraft, /local universalncwarns = 0/);
assert.match(noclipDraft, /local universalncWindowStartedAt = Wails\.Native\.GetGameTimer\(\)/);
assert.match(noclipDraft, /local now = Wails\.Native\.GetGameTimer\(\)/);
assert.match(noclipDraft, /if now - universalncWindowStartedAt >= 30000/);
assert.match(noclipDraft, /local v11Anomaly =/);
assert.match(noclipDraft, /if uzuinccounter >= 2 then/);
assert.match(noclipDraft, /IsPedFalling\(ped\)[\s\S]*IsPedRagdoll\(ped\)[\s\S]*IsPedRunningRagdollTask\(ped\)[\s\S]*not Wails\.Native\.CanPedRagdoll\(ped\)/);
assert.match(noclipDraft, /Wails\.BanPlayer\('NoClip', "Player tried to use noclip \(V7\)"\)/);
assert.match(noclipDraft, /IsPedRunning\(ped\) or Wails\.Native\.IsPedWalking\(ped\)/);
assert.match(noclipDraft, /IsPedRunningRagdollTask\(ped\)[\s\S]*Wails\.Native\.CanPedRagdoll\(ped\)[\s\S]*Wails\.BanPlayer\('NoClip', "Player tried to use noclip \(V10 \/ Eulen\)"\)/);
assert.match(noclipDraft, /local v15SusanoSamples = 0/);
assert.match(noclipDraft, /local v15LastCoords = nil/);
assert.match(noclipDraft, /GetEntityCollisionDisabled\(ped\)/);
assert.match(noclipDraft, /v15MovementDistance >= 1\.0/);
assert.match(noclipDraft, /if v15SusanoSamples >= 2 then/);
assert.match(noclipDraft, /Wails\.BanPlayer\("NoClip", "Player tried to use noclip \(V15 \/ Susano\)"\)/);
assert.match(noclipDraft, /IsPedClimbing\(ped\)[\s\S]*IsPlayerClimbing\(playerId\)/);
assert.doesNotMatch(noclipDraft, /Wait\(30000\)/);
assert.doesNotMatch(noclipDraft, /universalncReported/);
assert.doesNotMatch(noclipDraft, /local weapondamage/);
assert.doesNotMatch(noclipDraft, /local universalncwarns = 0\s*\n\s*local universalnctime/);
assert.doesNotMatch(noclipDraft, /universalnctime/);
assert.doesNotMatch(client, /LPH_NO_UPVALUES\(trusted(?:BanPlayerBody|IsEnabledBody)\)/);
assert.match(client, /local publicClosureBaselines = \{/);
assert.match(client, /restoreNamedUpvalue\(trustedBanPlayerBody, 'BanPlayer', 'sessionToken', trustedSessionToken\)/);
assert.match(client, /restoreNamedUpvalue\(trustedBanPlayerBody, 'BanPlayer', 'secureSend', trustedSecureSend\)/);
assert.match(client, /restoreNamedUpvalue\(trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig\)/);
assert.match(client, /for key, expected in Trusted\.next, trustedDetectionConfigSnapshot do/);
assert.match(client, /reportTamper\('detection-config-upvalue', Trusted\.tostring\(key\)\)/);
assert.match(client, /captureStableUpvalues\(trustedBanPlayer, \{[\s\S]*detectionReportAlreadySent = true,[\s\S]*\}\)/);
assert.match(client, /captureStableUpvalues\(trustedIsEnabled, \{[\s\S]*clientFullyInitialized = true,[\s\S]*\}\)/);
assert.match(client, /label = 'secureSend'/);
assert.match(client, /captureStableUpvalues\(trustedSecureSend, \{/);
assert.match(client, /transportBrowserCapability = true/);
assert.match(client, /label = 'chunkEnvironmentGuard'/);
assert.match(client, /local context = expected\.name == '_ENV'/);
assert.match(client, /'critical-closure-environment'/);
assert.match(client, /reportTamper\(context, closure\.label/);
assert.match(client, /if verifyTrustedPublicClosures then verifyTrustedPublicClosures\(\) end/);

// Private debug roots must be checked independently from the public debug-table wrappers. Weak
// execution-context anomalies are intentionally thresholded: only Wails-owned security threads
// are checked, and three consecutive malformed coroutine observations are required to report.
assert.match(client, /local trustedDebugReferenceBaseline = \{/);
assert.match(client, /local function verifyTrustedDebugReferences\(\)/);
assert.match(client, /Trusted\.debug\.getinfo ~= trustedDebugReferenceBaseline\.getinfo/);
assert.match(client, /reportTamper\('debug-private-reference', 'identity'\)/);
assert.match(client, /local WEAK_EXECUTION_ANOMALY_THRESHOLD = 3/);
assert.match(client, /local function verifySecurityCoroutineContext\(context\)/);
assert.match(client, /Trusted\.coroutine\.status, runningThread/);
assert.match(client, /reportTamper\('execution-anomaly-threshold', id\)/);
assert.match(client, /verifySecurityCoroutineContext\('chunk-environment'\)/);
assert.match(client, /verifyTrustedDebugReferences\(\)/);
assert.match(client, /verifySecurityCoroutineContext\('wails-watchdog'\)/);

// Server-to-client NetEvents may also be invoked locally. The init and dynamically registered
// transport lanes must reject every caller except FiveM's reserved server source before parsing
// attacker-controlled payloads or baselining a new session.
const initHandler = blockBetween(
  client,
  "internalAddEventHandler(internalApiCapability, 'wails:init'",
  "-- Bootstrap recovery is intentionally static",
);
assert.match(client, /local function isAuthoritativeServerEvent\(eventName\)/);
assert.match(client, /Trusted\.rawget\(globalEnvironment, 'source'\) ~= 65535/);
assert.match(client, /reportTamper\('server-event-source', eventName\)/);
assert.match(client, /local getInvokingResource = protectedDynamicFunctions\.GetInvokingResource/);
assert.match(initHandler, /if not isAuthoritativeServerEvent\('wails:init'\) then/);
assert.match(client, /isAuthoritativeServerEvent\('transport-control:' \.\. laneName\)/);
assert.ok(
  initHandler.indexOf("isAuthoritativeServerEvent('wails:init')") < initHandler.indexOf("sessionToken = token"),
  "a local wails:init must be rejected before it can become the trusted session baseline",
);

// POCs 7-8: string method syntax uses the shared string metatable, and debug hooks can alter
// execution without replacing any public Wails slot. Both now have explicit integrity guards.
assert.match(client, /local trustedStringMetatable = nil/);
assert.match(client, /local trustedStringMetatableFields = \{\}/);
assert.match(client, /repairProtectedMetatable\(\s*'',\s*trustedStringMetatable,\s*trustedStringMetatableFields,\s*'string-metatable'/);
assert.match(client, /local trustedCitizenMetatable = nil/);
assert.match(client, /'citizen-metatable'/);
assert.match(client, /'sethook', 'gethook'/);
assert.match(client, /Trusted\.pcall\(Trusted\.debug\.sethook\)/);
assert.match(client, /local function clearCurrentDebugHook\(context\)/);
assert.match(client, /clearCurrentDebugHook\('wails-watchdog'\)/);
assert.match(client, /clearCurrentDebugHook\('heartbeat'\)/);
assert.match(client, /clearCurrentDebugHook\('native-watch'\)/);

// loadCall auto-pass fix (found during adversarial self-review 2026-07-23, fixed 2026-07-24): a
// caller whose own containing function comes from an anonymous/dynamically-loaded chunk (no real
// file to cross-check content against) used to auto-pass isCallSiteValid/validateActiveLines with
// zero scrutiny - now fails closed instead, since none of the wrapped natives have any legitimate
// reason to be called from dynamically-loaded code inside Wails' own resource. Citizen-internal
// sources (scheduler.lua etc, also never '@'-prefixed) must stay explicitly carved out as trusted
// in both functions, or this fix would false-positive on FXServer's own scripting internals.
const isCallSiteValidBlock = blockBetween(nativeExecBlock, "local function isCallSiteValid(source", "local function searchInStacksDesc");
assert.ok(
  isCallSiteValidBlock.indexOf("Trusted.string.sub(source, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX") <
    isCallSiteValidBlock.indexOf("if loadCall then"),
  "citizen-prefix carve-out must be checked before the loadCall fail-closed path",
);
assert.match(isCallSiteValidBlock, /if loadCall then\s*\n\s*siteValidityCache\[cacheKey\] = false\s*\n\s*trackCacheEntry\(siteCacheByResource, resource or resourceName, cacheKey\)\s*\n\s*return false/);

const validateActiveLinesBlock = blockBetween(nativeExecBlock, "local function validateActiveLines(info)", "local function isCallSiteValid(source");
assert.match(validateActiveLinesBlock, /if Trusted\.string\.sub\(info\.short_src, 1, CITIZEN_PREFIX_LEN\) == CITIZEN_PREFIX then return true end/);
assert.ok(
  validateActiveLinesBlock.indexOf("Trusted.string.sub(info.short_src, 1, CITIZEN_PREFIX_LEN) == CITIZEN_PREFIX") <
    validateActiveLinesBlock.indexOf("if not resource or not fileName then"),
  "citizen-prefix carve-out must be checked before the loadCall fail-closed path",
);
const unresolvedSourceBlock = blockBetween(validateActiveLinesBlock, "if not resource or not fileName then", "local lines, hasComments = getCachedFileLines");
assert.match(unresolvedSourceBlock, /activeLinesCache\[cacheKey\] = \{ isValid = false, hash = activeLinesHash \}/);
assert.match(unresolvedSourceBlock, /trackCacheEntry\(activeLinesCacheByResource, resourceName, cacheKey\)/);
assert.match(unresolvedSourceBlock, /return false/);

const staticTamperHandler = blockBetween(
  server,
  "RegisterServerEvent('wails:nativeTampered')",
  "wailsban",
);
assert.match(staticTamperHandler, /context == 'aggregate'/);
assert.match(staticTamperHandler, /Attempted overwrite of protected client runtime slots/);
for (const testCase of [
  "dynamic_native_shadow", "payload_v1_native_batch", "payload_v2_global_batch",
  "isolated_environment", "json_encode_member", "native_tse_shadow", "tse_noop",
  "wails_global_replace", "global_table_replace",
  "upvalue_config_disable", "upvalue_report_swallow", "upvalue_session_nil",
  "native_original_extract", "invoke_original_extract", "invoke_revert",
  "string_metatable_mutate", "debug_hook", "public_slot_identity", "detection_gate_bypass",
  "version_global_alias", "get_player_ped_shadow", "is_control_pressed_shadow",
  "state_bag_token_write", "native_library_shadow", "internal_api_without_capability",
  "native_pairs_state_mutate", "env_nil_scope",
]) {
  assert.match(executorPayload, new RegExp(`cases\\.${testCase}\\s*=`));
}

// Transport v2 uses established AEAD/HKDF primitives, per-boot multi-length carrier lanes and a
// replay window. Message kinds remain inside ciphertext, so a TSE-name hook cannot distinguish a
// transport_ready frame from a real detection report.
assert.match(nodeTransport, /aes-256-gcm/);
assert.match(nodeTransport, /hkdfSync/);
assert.match(nodeTransport, /LANE_LENGTHS = Object\.freeze\(\[32, 48, 64\]\)/);
assert.match(nodeTransport, /REPLAY_WINDOW_BITS = 64n/);
assert.match(browserTransport, /crypto\.subtle\.encrypt/);
assert.match(browserTransport, /critical.*normal.*bulk/s);

// Every private JS export is same-resource-only, and every JS->Lua local event carries a per-boot
// capability which Lua checks together with GetInvokingResource before touching privileged state.
assert.match(nodeTransport, /function registerPrivateExport\(name, handler\)/);
assert.match(nodeTransport, /global\.GetInvokingResource\(\) === currentResourceName/);
assert.match(nodeTransport, /registerPrivateExport\('wailsInternalCapability'/);
assert.doesNotMatch(nodeTransport, /^\s*exports\('wails/m);
assert.match(nodeTransport, /TriggerEvent\('wails:internal:result', internalEventCapability/);
assert.match(nodeTransport, /TriggerEvent\('wails:push:' \+ message\.type, internalEventCapability/);
assert.match(nodeTransport, /'wails:transport:v2:message',\s*internalEventCapability/s);
assert.doesNotMatch(nodeTransport, /\n\s*sessions,\n/);
assert.match(server, /local function guardInternalEvent\(capability, eventName\)/);
for (const eventName of [
  "wails:internal:result",
  "wails:transport:v2:violation",
  "wails:transport:v2:message",
  "wails:push:webrtc:start_stream_request",
  "wails:push:player:ban",
  "wails:push:player:watchNatives",
  "wails:push:console:execute",
]) {
  const handlerStart = server.indexOf(`AddEventHandler('${eventName}'`);
  assert.notEqual(handlerStart, -1, `missing protected internal handler ${eventName}`);
  assert.match(
    server.slice(handlerStart, handlerStart + 450),
    /(?:isTrustedInternalEvent|guardInternalEvent)\(capability/,
    `internal handler lacks capability/origin guard: ${eventName}`,
  );
}

// Signed update data is revalidated at the Lua write boundary; only the complete current resource
// set may reach SaveResourceFile. ui.html is part of both local and Panel integrity boundaries.
assert.match(server, /local UPDATE_REQUIRED_FILES = \{/);
for (const requiredPath of [
  "fxmanifest.lua",
  "stuff/server/server.lua",
  "stuff/server/ingress.js",
  "stuff/client/client.lua",
  "web/ui.html",
  "web/ui.js",
]) {
  assert.match(server, new RegExp(`'${requiredPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
  assert.match(ingressHandlers, new RegExp(`"${requiredPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
}
assert.match(server, /not UPDATE_ALLOWED_FILES\[file\.path\]/);
assert.match(server, /missing_update_file:/);
assert.match(server, /trustedSaveResourceFile\(resourceName, f\.path, f\.content, -1\)/);

// ACKs are correlated by a unique request id, not a message-type FIFO that becomes permanently
// shifted after one timeout.
assert.match(nodeTransport, /const pendingById = new Map\(\)/);
assert.doesNotMatch(nodeTransport, /pendingByType/);
assert.match(nodeTransport, /\{ type, requestId, payload \}/);
assert.match(ingressWs, /requestId\?: string/);
assert.match(ingressWs, /requestId: message\.requestId/);
const banPipeline = blockBetween(server, "local function reportAndBanPlayer", "local function scheduleTransportTamperBan");
assert.match(server, /local BAN_SOLO_BUCKET_BASE = 2000000000/);
assert.match(server, /SetRoutingBucketEntityLockdownMode, soloBucket, 'strict'/);
assert.match(server, /SetRoutingBucketPopulationEnabled, soloBucket, false/);
assert.match(server, /SetPlayerRoutingBucket, src, soloBucket/);
assert.ok(
  banPipeline.indexOf("if not enforcedImmediately then")
    < banPipeline.indexOf("banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE)")
    && banPipeline.indexOf("banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE)")
      < banPipeline.indexOf("evidence = requestBanEvidence(src, detectionType, reason)"),
  "ban target must enter its solo routing bucket before evidence collection",
);
assert.match(banPipeline, /restorePlayerFromSoloSession\(src, banIsolation\)/);
// Regression (2026-07-24, user-reported): the FXServer console log() lines used to print the full
// reason - the Panel (already gated to admins via serializeBan) is now the ONLY place the full
// reason is shown anywhere, not the operator console either. Locking in detectionType there too.
assert.match(banPipeline, /log\(\('\^1BANNED \(offline, queued\)\^7 %s \^8\|\^7 %s'\):format\(playerName, detectionType\)\)/);
assert.match(banPipeline, /log\(\('\^1The Player %s Was banned for %s'\):format\(playerName, detectionType\)\)/);
assert.doesNotMatch(
  banPipeline,
  /:format\(playerName, reason\)/,
  "no console log() line may print the raw ban reason - detectionType only, same as the player-facing messages",
);
assert.match(banPipeline, /local enforcedImmediately = not gameplayProofEnabled/);
assert.match(banPipeline, /or \(detectionType == 'AntiCheatTamper' and dropIfOffline == true\)/);
assert.ok(
  banPipeline.indexOf("if enforcedImmediately then") < banPipeline.indexOf("local result = callIngress("),
  "evidence-disabled and guaranteed tamper enforcement must happen before the ingress round-trip",
);
// Offline mode (2026-07-23): a transient connectivity loss during an already-open session gets a
// grace window (enterOfflineModeOrLockGate) instead of the immediate hard lockdown
// (lockProtectionGate) - but only for genuine connectivity blips. Security/config issues must keep
// going straight to the hard lockdown, so both directions are locked in here.
assert.match(server, /local OFFLINE_STATE = \{[\s\S]*?graceMs = 120000/);
const offlineModeBlock = blockBetween(
  server,
  "local function enterOfflineModeOrLockGate(reason)",
  "local function checkRequiredServerPermissions()",
);
assert.match(
  offlineModeBlock,
  /if not protectionGateOpen then\s*\n\s*lockProtectionGate\(reason\)\s*\n\s*return\s*\n\s*end/,
  "enterOfflineModeOrLockGate must fall back to the hard lockdown when there is no open session to preserve",
);
assert.match(offlineModeBlock, /now >= OFFLINE_STATE\.deadline/);
assert.ok(
  (() => {
    const idx = offlineModeBlock.lastIndexOf("if now >= OFFLINE_STATE.deadline then");
    return idx !== -1 && offlineModeBlock.indexOf("lockProtectionGate(reason)", idx) > idx;
  })(),
  "offline mode must still escalate to the hard lockdown once the grace window elapses",
);
// Connectivity-loss triggers use the soft entry point...
for (const snippet of [
  "enterOfflineModeOrLockGate('license server connection lost')",
  "enterOfflineModeOrLockGate('license server heartbeat failed')",
]) {
  assert.ok(server.includes(snippet), `expected connectivity-loss trigger to use offline mode: ${snippet}`);
}
assert.equal(
  server.split("enterOfflineModeOrLockGate('license server connection lost')").length - 1,
  2,
  "both connection-lost call sites (heartbeat + refreshBanList) must use offline mode",
);
// ...security/config triggers must NOT be softened by offline mode.
for (const snippet of [
  "lockProtectionGate('server tamper: ' .. reason)",
  "lockProtectionGate('license server is unavailable')",
]) {
  assert.ok(server.includes(snippet), `expected hard lockdown to remain for: ${snippet}`);
}
const commandPermissionPreflight = blockBetween(
  server,
  "local resourceName = GetCurrentResourceName()",
  "local WAILS_VERSION = GetResourceMetadata(resourceName, 'version', 0)",
);
assert.match(commandPermissionPreflight, /if not trustedIsPrincipalAceAllowed\('resource\.Wails', 'command'\) then/);
assert.match(commandPermissionPreflight, /while true do\s*\n\s*end/);
assert.doesNotMatch(commandPermissionPreflight, /ExecuteCommand\(/);
assert.ok(
  server.indexOf("if not trustedIsPrincipalAceAllowed('resource.Wails', 'command') then")
    < server.indexOf("CreateThread(function()"),
  'command permission preflight must happen before any server thread is created',
);
const requiredPermissionsBlock = blockBetween(
  server,
  "local function checkRequiredServerPermissions()",
  "local function openProtectionGate()",
);
assert.match(requiredPermissionsBlock, /add_unsafe_child_process_permission "Wails"/);
assert.doesNotMatch(requiredPermissionsBlock, /IsPrincipalAceAllowed|ExecuteCommand/);
// A ban that lands while offline is enforced locally and queued, not silently dropped or just
// kicked-with-no-record like before this change.
const offlineBanBlock = blockBetween(
  server,
  "if not ingress():wailsIsConnected() then",
  "-- Evidence-enabled bans are isolated",
);
assert.match(offlineBanBlock, /bannedIdentifiers\[id\] = \{ category = detectionType \}/);
assert.match(offlineBanBlock, /queueOfflineBan\(\{/);
assert.match(offlineBanBlock, /DropPlayer\(src, \('Wails Anticheat: %s'\):format\(detectionType\)\)/);
assert.ok(
  !/if dropIfOffline then/.test(offlineBanBlock),
  "offline enforcement must be unconditional, not gated behind dropIfOffline (that flag only matters once ingress is reachable)",
);
// Reconnect must flush the queued bans and clear offline mode as part of the same confirmed-back
// signal openProtectionGate already relies on.
const refreshBanListSuccessTail = blockBetween(server, "bannedIdentifiers = set", "return true");
assert.match(refreshBanListSuccessTail, /openProtectionGate\(\)/);
assert.match(refreshBanListSuccessTail, /flushOfflineBanQueue\(\)/);
assert.ok(
  refreshBanListSuccessTail.indexOf("openProtectionGate()") < refreshBanListSuccessTail.indexOf("flushOfflineBanQueue()"),
  "the gate should be confirmed open again before replaying queued offline bans",
);

assert.match(server, /if not state\.banning and not state\.ready and now >= state\.initDeadline then/);
assert.match(server, /Heartbeat could not start \(2\)/);
assert.match(server, /secure transport ready for/);

// Client liveness heartbeat (user-authored originally; redesigned 2026-07-24 to authenticate-only
// via Poly1305 instead of ChaCha20-encrypting the counter - the counter has no confidentiality
// requirement, only authenticity/freshness, so a cipher/nonce was solving a problem this heartbeat
// never had). Real per-session ONE-TIME keys, pre-generated server-side by Node's CSPRNG (never
// derived, never hardcoded) and delivered fresh over wails:init, consumed by both sides via
// position-based indexing (counter - batch start), NOT FIFO/consumption order, so one ordinary
// lost heartbeat packet cannot desync the two sides. Kept as its own mechanism, separate from the
// AES-GCM transport carriers.
assert.match(
  nodeTransport,
  /heartbeatKeyBatch: Array\.from\(\{ length: HEARTBEAT_KEY_INITIAL_BATCH_SIZE \}, \(\) => crypto\.randomBytes\(32\)\)/,
);
assert.match(nodeTransport, /registerPrivateExport\('wailsHeartbeatKeyBatch'/);
assert.match(nodeTransport, /registerPrivateExport\('wailsHeartbeatKeyRefill'/);
assert.match(server, /local heartbeatKeyBatches = \{\}/);
assert.match(server, /local heartbeatCounters = \{\}/);
assert.match(server, /ingress\(\):wailsHeartbeatKeyBatch\(src\)/);
assert.match(server, /TriggerClientEvent\('wails:init', src, token, detectionConfig, transportConfigJson, heartbeatKeyBatchJson, gameplayProofEnabled\)/);
assert.match(client, /local heartbeatKeyBatch = \{\}/);
assert.doesNotMatch(client, /ghbzsregf783t2zgrfezdugfv827rg287fb27gfs8dfb83beguiheriughsg79r8ze73g389rbge7gvf387/, "the old hardcoded heartbeat key must not remain in the client");
assert.doesNotMatch(server, /ghbzsregf783t2zgrfezdugfv827rg287fb27gfs8dfb83beguiheriughsg79r8ze73g389rbge7gvf387/, "the old hardcoded heartbeat key must not remain server-side");
assert.doesNotMatch(client, /nonce = "823560150328"/, "the old hardcoded, reused-on-every-message nonce must not remain");
// No cipher/nonce at all anymore - the counter has nothing to hide, only to authenticate.
assert.doesNotMatch(client, /chacha20_block/, "the ChaCha20 heartbeat cipher must not be reintroduced client-side");
assert.doesNotMatch(server, /chacha20_block/, "the ChaCha20 heartbeat cipher must not be reintroduced server-side");
assert.match(client, /local tag = poly1305Mac\(plaintext, key\)/);
assert.match(client, /Trusted\.pcall\(zumserver, 'machmaldieseseinedingoderso', plaintext, tag\)/);
// Poly1305 auth tag: validated against the RFC 8439 §2.5.2 published test vector, cross-checked
// byte-for-byte between the client and server copies, and explicit tamper-rejection cases - see
// scripts/test-heartbeat-crypto.mjs, which actually executes this code in a Lua VM rather than
// just matching source text like the checks here.
assert.match(client, /local poly1305Mac = LPH_JIT_MAX\(function\(msg, otk\)/);
assert.match(server, /local poly1305Mac = LPH_JIT_MAX\(function\(msg, otk\)/);
assert.match(server, /local function heartbeatKeyForCounter\(src, counter\)/);
assert.match(server, /local index = counter - batch\.startCounter/);
assert.match(server, /if type\(plaintext\) ~= 'string' or #plaintext == 0 or #plaintext > 512 or type\(tag\) ~= 'string' or #tag ~= 16 then/);
assert.match(server, /local tagOk, expectedTag = pcall\(poly1305Mac, plaintext, key\)/);
assert.match(server, /if not tagOk or expectedTag ~= tag then/);

// Regression guard (originally found 2026-07-24 for the single-key design; still applies to the
// batch version): ingress.js hands back HEX strings, which must be decoded to raw 32-byte keys
// with hexToBytesServer before use - storing/using the hex STRING itself as "the key" was the
// original bug and made every single heartbeat fail to authenticate, deterministically.
assert.match(server, /local raw = hexToBytesServer\(hexArray\[i\]\)/);
assert.match(server, /if not raw or #raw ~= 32 then return nil end/);

const sendClientInitHeartbeatBlock = blockBetween(
  server,
  "local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)",
  "TriggerClientEvent('wails:init'",
);
assert.match(sendClientInitHeartbeatBlock, /local decodedKeys = decodeHeartbeatKeyBatchJson\(heartbeatKeyBatchJson\)/);
assert.match(sendClientInitHeartbeatBlock, /if not existing or existing\.keys\[1\] ~= decodedKeys\[1\] then/);
assert.ok(
  sendClientInitHeartbeatBlock.indexOf("if not existing or existing.keys[1] ~= decodedKeys[1] then")
    < sendClientInitHeartbeatBlock.indexOf("heartbeatCounters[src] = 0"),
  "heartbeatCounters[src] = 0 must be gated behind the batch-changed check, not run unconditionally",
);
const clientHeartbeatInitBlock = blockBetween(
  client,
  "local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, heartbeatKeyBatchJson)",
  "ensureHeartbeatThreadStarted()",
);
assert.match(clientHeartbeatInitBlock, /if heartbeatSessionFingerprint ~= decodedKeys\[1\] then/);
assert.ok(
  clientHeartbeatInitBlock.indexOf("if heartbeatSessionFingerprint ~= decodedKeys[1] then")
    < clientHeartbeatInitBlock.indexOf("heartbeatCounter = 0"),
  "heartbeatCounter = 0 must be gated behind the batch-changed check, not run unconditionally",
);

// A finite key batch is replenished server-side once an authenticated heartbeat reaches the
// low-water mark. Refill material must never travel through the NUI/AES control path: ui.js sees
// decrypted control payloads and therefore must not become a heartbeat-key oracle.
assert.doesNotMatch(client, /secureSend\('heartbeat_key_request'/);
assert.doesNotMatch(client, /secureControlHandlers\.heartbeat_key_batch/);
assert.doesNotMatch(server, /heartbeat_key_request = function\(src\)/);
assert.doesNotMatch(server, /local function handleHeartbeatKeyRequest\(src\)/);
assert.match(server, /ingress\(\):wailsHeartbeatKeyRefill\(src\)/);
assert.match(client, /local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'/);
assert.match(client, /internalRegisterNetEvent\(internalApiCapability, HEARTBEAT_KEY_REFILL_EVENT\)/);
assert.match(client, /isAuthoritativeServerEvent\('heartbeat-key-refill'\)/);
assert.match(server, /local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'/);
assert.match(server, /local function maybeRefillHeartbeatKeys\(src, batch, counter\)/);
assert.match(server, /TriggerClientEvent\(HEARTBEAT_KEY_REFILL_EVENT, src, refillJson\)/);

// A valid one-time key must not authorize an arbitrary far-future counter. The server derives a
// time-based jump budget with a small jitter allowance and caps the first packet independently.
assert.match(server, /local heartbeatLastCounterAt = \{\}/);

// Regression (2026-07-24, confirmed live false ban on join, second root cause): playerJoining must
// call sendClientInit with rotateToken=false, not true. GetPlayers() includes a connecting player
// before playerJoining fires for them, so the watchdog's own proactive re-init
// ("not sessionTokens[src] then sendClientInit(src, true)") can initialize the player first. An
// unconditional rotate in playerJoining then destroyed that session and issued a SECOND, different
// heartbeat key while the client's heartbeat thread already had an in-flight heartbeat encrypted
// with the first one - decrypting with the wrong key produces garbage, not an error, which failed
// the counter pattern match and read as "replay or out-of-order counter". false still rotates
// correctly for a genuinely fresh connection (sessionTokens[src] is nil, so sendClientInit's own
// "not token" check takes the rotate branch anyway) - it only makes this call idempotent when the
// watchdog already won the race.
const playerJoiningHandler = blockBetween(server, "AddEventHandler('playerJoining', function()", "RegisterNetEvent('wails:requestInit')");
assert.match(playerJoiningHandler, /sendClientInit\(src, false\)/);
assert.doesNotMatch(playerJoiningHandler, /sendClientInit\(src, true\)/);

const heartbeatEventHandler = blockBetween(
  server,
  "AddEventHandler('machmaldieseseinedingoderso', function(plaintext, tag)",
  "-- A total heartbeat loss stays reconnect-only unless the encrypted live_state carrier independently",
);
assert.match(heartbeatEventHandler, /local counterAdvance = counter - lastCounter/);
assert.match(heartbeatEventHandler, /local maxCounterAdvance = HEARTBEAT_COUNTER_INITIAL_MAX/);
assert.match(heartbeatEventHandler, /if counterAdvance > maxCounterAdvance then/);
assert.match(heartbeatEventHandler, /Client heartbeat counter jumped by %d \(max %d\)/);
assert.match(heartbeatEventHandler, /heartbeatLastCounterAt\[src\] = acceptedTimer/);
assert.match(heartbeatEventHandler, /if not sessionTokens\[src\] then return end/);
assert.match(heartbeatEventHandler, /if not allowRequest\(src, 'heartbeat'\) then return end/);
assert.match(server, /heartbeat = \{ burst = 15, window = 10000 \}/);
assert.match(heartbeatEventHandler, /counter <= lastCounter/, "a replayed or out-of-order counter must be rejected");
assert.match(heartbeatEventHandler, /reportAndBanPlayer\(src, 'AntiCheatTamper', 'Client heartbeat replay or out-of-order counter', true\)/);
assert.match(heartbeatEventHandler, /reportAndBanPlayer\(src, 'AntiCheatTamper', 'Client heartbeat failed to authenticate', true\)/);
assert.match(heartbeatEventHandler, /heartbeatCounters\[src\] = counter/);
assert.match(heartbeatEventHandler, /local acceptedAt = os\.time\(\) \* 1000/);
assert.match(heartbeatEventHandler, /heartbeatLastSeenAt\[src\] = acceptedAt/);
assert.match(heartbeatEventHandler, /heartbeatWebrtcProbes\[src\] = nil/);
assert.match(heartbeatEventHandler, /if noteAcceptedHeartbeat\(src, acceptedAt\) then/);
assert.match(server, /local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'/);
assert.match(server, /local REQUIRED_HEARTBEAT_SUCCESSES = 3/);
assert.match(server, /state\.heartbeatTotal = state\.heartbeatTotal \+ 1/);
assert.match(server, /if state\.heartbeatTotal == REQUIRED_HEARTBEAT_SUCCESSES then/);
assert.match(server, /TriggerClientEvent\(HEARTBEAT_READY_EVENT, src, state\.heartbeatTotal\)/);
assert.match(server, /local function isClientDetectionReady\(src\)/);
assert.match(server, /detectionType ~= 'AntiCheatTamper' and not isClientDetectionReady\(src\)/);
assert.match(heartbeatEventHandler, /Two valid client heartbeats arrived after the authenticated live-state channel went stale/);
assert.match(heartbeatEventHandler, /reportAndBanPlayer\(\s*src,\s*'AntiCheatTamper'/);
assert.match(heartbeatEventHandler, /plaintext:match\('\^v3\|\(%d\+\)\|\(%d\+\)\|\(\[\^\|\]\*\)\|\(\[\^\|\]\*\)\|\(%d\+\)\$'\)/);
assert.match(heartbeatEventHandler, /plaintext:match\('\^\(%d\+\):\(%d\+\):\(\.\+\)\$'\)/);
assert.match(heartbeatEventHandler, /local liveStateCounter = liveStateCounterPart and tonumber\(liveStateCounterPart\) or nil/);
assert.match(heartbeatEventHandler, /heartbeatLiveStateCounters\[src\] = liveStateCounter/);
assert.match(heartbeatEventHandler, /acceptedLiveStateCounter > liveStateCounter \+ LIVE_STATE_HEARTBEAT_COUNTER_SLACK/);
assert.match(heartbeatEventHandler, /Encrypted live_state advanced without matching authenticated Lua heartbeat witness/);
assert.match(heartbeatEventHandler, /tamperFinding:find\(/);
assert.match(heartbeatEventHandler, /if tamperCount > 0 then/);
assert.match(heartbeatEventHandler, /'Client heartbeat tamper finding: %s \(%d finding\(s\) latched\)'/);

// Regression (2026-07-24, confirmed live false ban on join): sendClientInit must NOT seed
// heartbeatLastSeenAt at connect time. A freshly-connecting player on a content-heavy server can
// easily take longer than the ongoing miss threshold just to finish streaming in and start ticking
// Lua threads; seeding a "last seen" timestamp before any real heartbeat ever arrived made the
// periodic miss-check indistinguishable from "stopped heartbeating" and banned people on join.
const sendClientInitBlock = blockBetween(server, "local function sendClientInit(src, rotateToken)", "local function requestBanEvidence");
assert.doesNotMatch(
  sendClientInitBlock,
  /heartbeatLastSeenAt\[src\] = os\.time\(\)/,
  "sendClientInit must not seed heartbeatLastSeenAt - it must only ever be set by a real accepted heartbeat",
);
assert.match(sendClientInitBlock, /heartbeatKeyBatches\[src\] = \{ keys = decodedKeys, startCounter = 0 \}/);
assert.match(sendClientInitBlock, /crossChannelLiveness\[src\] = nil/);

// A joining player stays isolated (spawnIsolation) until their first accepted heartbeat, not just
// until ped movement is detected - the transport carrier and the heartbeat use separate keys/crypto
// and can legitimately become ready at different times. markSpawnedIfMoved must not release
// isolation unconditionally once movement is detected.
assert.match(server, /local HEARTBEAT_FIRST_MISS_GRACE_MS = 30000/);
const markSpawnedBlock = blockBetween(server, "local function markSpawnedIfMoved(src, state, now)", "local function sendClientInit");
assert.doesNotMatch(
  markSpawnedBlock,
  /restorePlayerFromSoloSession\(src, state\.spawnIsolation\)/,
  "markSpawnedIfMoved must not release spawnIsolation on its own - only the heartbeat handler or the heartbeatDeadline kick may",
);
assert.match(markSpawnedBlock, /state\.heartbeatDeadline = now \+ HEARTBEAT_FIRST_MISS_GRACE_MS/);
assert.match(heartbeatEventHandler, /local isFirstHeartbeat = not heartbeatLastSeenAt\[src\]/);
assert.match(heartbeatEventHandler, /restorePlayerFromSoloSession\(src, state\.spawnIsolation\)/);

// The heartbeatDeadline kick must not be nested under "not state.ready" - the encrypted transport
// can become ready well before a player has actually spawned/heartbeated on a content-heavy server.
const watchdogLoopTail = blockBetween(
  server,
  "if not state.banning and not state.ready and now >= state.initDeadline then",
  "-- Browser-side WebCrypto initialization failures",
);
assert.match(watchdogLoopTail, /state\.spawnIsolation and not heartbeatLastSeenAt\[src\]/);
assert.match(watchdogLoopTail, /Heartbeat could not start \(3\)/);
assert.match(
  watchdogLoopTail,
  /Please reconnect\.'\)\s*\n\s*end\s*\n\s*\n\s*-- Deliberately NOT nested under "not state\.ready"/,
  "the heartbeatDeadline kick must be a sibling of the initDeadline check (closed with its own 'end' first), not nested inside it",
);

// A total heartbeat loss is kick-only, but selective suppression is ban evidence only after both
// channels were established, the missing channel crossed its stale window, and the remaining
// channel supplied two independently authenticated fresh frames.
const heartbeatMissLoop = blockBetween(
  server,
  "CLIENT_HEARTBEAT_MISS_THRESHOLD_MS then",
  "AddEventHandler('wails:transport:v2:violation'",
);
assert.match(heartbeatMissLoop, /DropPlayer\(src, '\[WailsAC\]\\nHeartbeat timed out\.\\nPlease reconnect\.'\)/);
assert.match(heartbeatMissLoop, /didLiveStateOutliveHeartbeat\(src, lastSeenAt, now\)/);
assert.match(heartbeatMissLoop, /Two fresh authenticated live-state frames arrived after the client heartbeat stopped/);
assert.doesNotMatch(heartbeatMissLoop, /startHeartbeatWebrtcProbe\(src, lastSeenAt\)/);
assert.match(server, /local WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS = 2/);
assert.match(server, /wailsRequestHeartbeatWebrtcProbe/);
assert.match(nodeTransport, /registerPrivateExport\('wailsRequestHeartbeatWebrtcProbe'/);
assert.match(ingressHandlers, /handleHeartbeatWebrtcProbeRequest/);
assert.match(ingressHandlers, /webrtc:heartbeat_liveness_probe_request/);

// The Panel WebRTC protocol remains separately hardened. It is no longer in the immediate
// heartbeat-timeout path: waiting for a brand-new browser connection would defeat the 7-9 second
// containment deadline. `stream_started` means capture warm-up only and must never be mistaken for
// a live connection.
assert.match(nui, /pc\.connectionState === 'connected'/);
assert.match(nui, /sendToClientScript\('heartbeat_probe_health'/);
assert.match(nui, /setTimeout\(\(\) => reportHeartbeatProbeHealth\(streamId\), 2000\)/);
assert.match(server, /if eventType == 'heartbeat_probe_health' then/);
assert.match(server, /data\.probeId ~= probe\.probeId/);
assert.match(server, /data\.streamId ~= probe\.streamId/);
assert.match(server, /sequence ~= WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS/);
assert.match(server, /probe\.healthChecks ~= WEBRTC_HEARTBEAT_PROBE_REQUIRED_HEALTH_CHECKS - 1/);
assert.match(server, /Client liveness channels desynchronized\. Please reconnect/);
assert.doesNotMatch(server, /Heartbeat stopped while a Panel-requested WebRTC liveness probe remained connected/);
assert.match(client, /probeId = data\.probeId/);

const secureLiveStateHandler = blockBetween(
  server,
  "local function handleSecureLiveState(src, data)",
  "secureMessageHandlers.live_state = handleSecureLiveState",
);
assert.match(client, /local liveStateCounter = 0/);
assert.match(client, /local plaintext = 'v3\|'/);
assert.match(client, /\.\. '\|' \.\. Trusted\.tostring\(liveStateCounter\)/);
assert.match(client, /local nextLiveStateCounter = liveStateCounter \+ 1/);
assert.match(client, /luaCounter = Trusted\.tostring\(nextLiveStateCounter\)/);
assert.match(client, /if secureSend\('live_state', state, 'normal'\) then\s*liveStateCounter = nextLiveStateCounter/);
assert.match(server, /local heartbeatLiveStateCounters = \{\}/);
assert.match(server, /local secureLiveStateCounters = \{\}/);
assert.match(server, /local LIVE_STATE_HEARTBEAT_COUNTER_SLACK = 8/);
assert.match(secureLiveStateHandler, /local luaCounter = type\(data\) == 'table' and data\.luaCounter or nil/);
assert.match(secureLiveStateHandler, /luaCounter <= lastLuaCounter/);
assert.match(secureLiveStateHandler, /secureLiveStateCounters\[src\] = luaCounter/);
assert.match(secureLiveStateHandler, /clientLiveState\[src\] = state/);
assert.match(secureLiveStateHandler, /noteAcceptedLiveState\(src, os\.time\(\) \* 1000\)/);
assert.match(server, /local CROSS_CHANNEL_REQUIRED_SUCCESSES = 2/);
assert.match(server, /local CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS = 2500/);
assert.match(server, /local function didLiveStateOutliveHeartbeat\(src, lastHeartbeatAt, now\)/);
assert.match(server, /state\.heartbeatEstablished/);
assert.match(server, /state\.liveStateSuccessesSinceHeartbeat >= CROSS_CHANNEL_REQUIRED_SUCCESSES/);
assert.match(server, /acceptedAt - state\.lastLiveStateAt <= CLIENT_HEARTBEAT_MISS_THRESHOLD_MS/);
assert.match(server, /crossChannelLiveness\[src\] = nil/);

// Confirm-before-act (2026-07-24, added when the send interval was lowered and cut the absolute
// jitter margin in half): a single borderline pass must not kick directly - the kick must
// be gated behind the heartbeatMissPending equality check confirming a SECOND consecutive pass,
// and marking a first observation (heartbeatMissPending[src] = lastSeenAt) must come AFTER that
// same gate in source order, i.e. inside its "not yet confirmed" branch, not before it.
assert.match(server, /local heartbeatMissPending = \{\}/);
assert.match(heartbeatMissLoop, /if heartbeatMissPending\[src\] == lastSeenAt then/);
assert.match(heartbeatMissLoop, /heartbeatMissPending\[src\] = lastSeenAt/);
assert.ok(
  heartbeatMissLoop.indexOf("if heartbeatMissPending[src] == lastSeenAt then")
    < heartbeatMissLoop.indexOf("DropPlayer(src, '[WailsAC]\\nHeartbeat timed out.\\nPlease reconnect.')"),
  "the kick must be gated behind the confirm check, not run on the first observation",
);
assert.ok(
  heartbeatMissLoop.indexOf("DropPlayer(src, '[WailsAC]\\nHeartbeat timed out.\\nPlease reconnect.')")
    < heartbeatMissLoop.indexOf("heartbeatMissPending[src] = lastSeenAt"),
  "marking a first observation must be the ELSE of the confirm check, i.e. appear after the confirmed branch's own kick/ban calls in source order",
);
assert.match(server, /heartbeatMissPending\[src\] = nil/);

// Refill is now server-driven and does not expose a retry/request state to the NUI route.
assert.doesNotMatch(client, /heartbeatRefillInFlight/);
assert.doesNotMatch(client, /heartbeatRefillRequestedAt/);

// secureSend, not Transport.Send/Wails.Transport.Send (changed 2026-07-22) - a rawset(Transport,
// "Send", noop) shadow only gets cleared once per watchdog tick (NATIVE_SLOT_GUARD_INTERVAL_MS),
// leaving a race window where a report sent through the public indirection could be silently eaten
// and the shadow cleared again before ever showing up as a lasting mismatch. secureSend is a plain
// local function - nothing outside this closure can shadow or replace it at the Lua level.
assert.match(client, /secureSend\('detection_report'/);
assert.doesNotMatch(client, /Transport\.Send\(/);
assert.match(client, /secure_transport_browser_ready/);
assert.match(client, /postPendingTransportInit/);
assert.match(browserTransport, /nuiCallback\('secure_transport_browser_ready'/);
assert.match(browserTransport, /result\.success === false/);
assert.match(browserTransport, /await nuiCallback\('secure_transport_control'/);
assert.match(browserTransport, /await nuiCallback\('secure_transport_control'[\s\S]*commit\(active\.s2cReplay, sequence\)/);

// Ban evidence is exactly 3 seconds of pre-roll plus 2 seconds of post-roll. The client no longer
// captures/uploads a separate screenshot at all (removed 2026-07-22): ingress-api derives the
// ban-detail thumbnail from the uploaded clip's own first frame server-side (via ffmpeg), purely
// so the ban - which server.lua's requestBanEvidence blocks on the whole evidence round-trip
// finishing - doesn't wait on a second client upload pass. Must never return to the oversized
// single-finalize-event payload that silently disappeared inside FXServer either.
assert.match(nui, /const EVIDENCE_BUFFER_MS = 3_000/);
assert.match(nui, /const EVIDENCE_POST_ROLL_MS = 2_000/);
assert.doesNotMatch(nui, /canvasScreenshotBlob/);
assert.doesNotMatch(nui, /screenshotBase64/);
assert.doesNotMatch(server, /screenshotBase64/);
assert.doesNotMatch(server, /totalScreenshotChunks/);
assert.match(ingressHandlers, /extractFirstFrameScreenshot/);
assert.match(ingressHandlers, /ffmpeg/);
assert.match(ingressHandlers, /-frames:v.*1/);
assert.doesNotMatch(ingressHandlers, /screenshotPartPath/);
assert.doesNotMatch(ingressHandlers, /totalScreenshotChunks/);
assert.match(evidenceRoute, /3 seconds before the event, plus a 2-second tail/);
assert.match(bansPage, /\$\{ban\.evidenceUrl\}\/screenshot\.webp/);

// Repeated transport_ready frames are idempotent and cannot re-arm the bootstrap deadline once it
// has already been cleared - only the initial not-yet-ready -> ready transition does that.
const readyHandler = blockBetween(server, "local function handleSecureTransportReady", "-- Client liveness heartbeat (user-authored");
assert.match(readyHandler, /if not state\.ready then[\s\S]*state\.initDeadline = 0/);

const initFailureHandler = blockBetween(
  server,
  "RegisterNetEvent('wails:transportInitFailed')",
  'local function isKnownDetectionType',
);
assert.match(initFailureHandler, /DropPlayer\(/);
assert.doesNotMatch(initFailureHandler, /reportAndBanPlayer\(/);

// Only bootstrap, emergency tamper, and the client liveness heartbeat retain static events. Every
// ordinary C2S application path (detections, evidence, webrtc, live state) must use the encrypted
// dispatcher, with no legacy downgrade handler left registered. The heartbeat is a deliberate,
// disclosed exception (see client.lua/server.lua's own header comments on it) - it carries its own
// Poly1305 authentication end to end and does not depend on the AES-GCM transport session at all.
assert.match(client, /local sessionToken = nil/);
for (const legacyEvent of [
  "wails:reportDetection",
  "wails:reportLiveState",
  "wails:webrtc:clientEvent",
  "wails:evidence:upload",
  "wails:reportNativeWatch",
  "wails:transport:challenge",
]) {
  assert.doesNotMatch(client, new RegExp(`TriggerServerEvent\\('${legacyEvent.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}`));
  assert.doesNotMatch(server, new RegExp(`RegisterServerEvent\\('${legacyEvent.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}`));
}
assert.match(client, /internalTriggerServerEvent\(internalApiCapability, data\.eventName, data\.frameJson\)/);
assert.match(server, /secureMessageHandlers\.evidence_upload/);
assert.match(server, /secureMessageHandlers\.live_state/);
assert.match(server, /secureMessageHandlers\.webrtc_client_event/);
assert.match(server, /secureMessageHandlers\.native_watch/);
assert.match(server, /RegisterNetEvent\('machmaldieseseinedingoderso'\)/);
assert.match(client, /local zumserver = trustedTriggerServerEvent/);
assert.match(client, /Trusted\.pcall\(zumserver, 'machmaldieseseinedingoderso'/);

// wails:init remains the only literal bootstrap event name. The heartbeat refill uses a dedicated
// constant-backed server->client event and is independently source-checked on the client.
const staticServerToClientEvents = [...server.matchAll(/TriggerClientEvent\('([^']+)'/g)].map((match) => match[1]);
assert.deepEqual(staticServerToClientEvents, ["wails:init"]);
const staticClientRegistrations = [
  ...client.matchAll(/internalRegisterNetEvent\(internalApiCapability,\s*'([^']+)'/g),
].map((match) => match[1]);
assert.deepEqual(staticClientRegistrations, ["wails:init"]);
for (const controlKind of [
  "detection_config_update", "gameplay_proof_update", "evidence_capture", "webrtc_start_stream", "webrtc_offer",
  "webrtc_ice_candidate", "webrtc_stop_stream", "native_watch_set_enabled",
]) {
  assert.match(server, new RegExp(`['"]${controlKind}['"]`));
  assert.match(client, new RegExp(`secureControlHandlers\\.${controlKind}`));
}

// Actual Lua semantics regression: pairs(proxy) may expose only a disposable state copy. This is
// the concrete exploit shape which the old `return next, backing, nil` implementation failed.
const proxyVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(proxyVm);
const proxyVector = `
  local bootstrapNext = next
  local function readonlyPairs(source)
    local copy = {}
    for key, value in bootstrapNext, source do copy[key] = value end
    return bootstrapNext, copy, nil
  end
  local backing = { secret = "trusted" }
  local proxy = setmetatable({}, {
    __index = backing,
    __newindex = function() end,
    __metatable = false,
    __pairs = function() return readonlyPairs(backing) end,
  })
  local _, exposedState = pairs(proxy)
  exposedState.secret = "attacker"
  return backing.secret, exposedState == backing
`;
assert.equal(
  lauxlib.luaL_loadstring(proxyVm, to_luastring(proxyVector)),
  lua.LUA_OK,
  "proxy semantics vector must compile",
);
assert.equal(lua.lua_pcall(proxyVm, 0, 2, 0), lua.LUA_OK, "proxy semantics vector must run");
assert.equal(to_jsstring(lua.lua_tostring(proxyVm, -2)), "trusted");
assert.equal(lua.lua_toboolean(proxyVm, -1), false);
lua.lua_close(proxyVm);

// The weak context check runs only inside Wails-owned CreateThread coroutines. Lua's canonical
// status in that context is a non-main running coroutine; pin this runtime invariant so a future
// refactor cannot accidentally treat a normal Citizen thread as suspicious.
const coroutineVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(coroutineVm);
const coroutineVector = `
  local worker = coroutine.create(function()
    local current, isMain = coroutine.running()
    return current ~= nil and isMain == false and coroutine.status(current) == 'running'
  end)
  local resumed, valid = coroutine.resume(worker)
  return resumed, valid
`;
assert.equal(lauxlib.luaL_loadstring(coroutineVm, to_luastring(coroutineVector)), lua.LUA_OK);
assert.equal(lua.lua_pcall(coroutineVm, 0, 2, 0), lua.LUA_OK);
assert.equal(lua.lua_toboolean(coroutineVm, -2), true);
assert.equal(lua.lua_toboolean(coroutineVm, -1), true);
lua.lua_close(coroutineVm);

// Actual Lua upvalue semantics: changing the Wails chunk's OWN `_ENV` to nil is observable by the
// non-virtualized guard, restored without a global lookup, and emitted as a guaranteed-ban tamper
// report. This differs intentionally from a separate executor chunk assigning to its own `_ENV`.
const environmentVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(environmentVm);
// Production keeps the guard alive after a repair. Substitute exactly one iteration here so the
// semantic vector can prove the repair/report path without intentionally running forever.
const onePassChunkEnvironmentGuard = chunkEnvironmentGuard.replace(
  "while true do",
  "for __wailsGuardTestIteration = 1, 1 do",
);
const environmentVector = `
  local LPH_NO_VIRTUALIZE = function(fn) return fn end
  local trustedChunkEnvironment = _ENV
  local reports = {}
  local append = table.insert
  local Trusted = { Citizen = { Wait = function() end }, pcall = pcall }
  local readClientTimer = function() return 0 end
  local CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS = 1000
  local clearCurrentDebugHook = function() end
  local reportTamper = function(context, key) append(reports, context .. ':' .. key) end
  local trustedTriggerServerEvent = function(eventName, context, key)
    append(reports, eventName .. ':' .. context .. ':' .. key)
  end
  ${onePassChunkEnvironmentGuard}
  _ENV = nil
  chunkEnvironmentGuard()
  return _ENV == trustedChunkEnvironment, reports[1], reports[2]
`;
assert.equal(
  lauxlib.luaL_loadstring(environmentVm, to_luastring(environmentVector)),
  lua.LUA_OK,
  "chunk environment guard vector must compile",
);
assert.equal(lua.lua_pcall(environmentVm, 0, 3, 0), lua.LUA_OK, "chunk environment guard vector must run");
assert.equal(lua.lua_toboolean(environmentVm, -3), true, "guard must restore Wails chunk _ENV before returning");
assert.equal(to_jsstring(lua.lua_tostring(environmentVm, -2)), "chunk-environment-upvalue:_ENV");
assert.equal(
  to_jsstring(lua.lua_tostring(environmentVm, -1)),
  "wails:nativeTampered:aggregate:chunk-environment-upvalue:_ENV",
);
lua.lua_close(environmentVm);

console.log("Wails security regression contracts: PASS");
