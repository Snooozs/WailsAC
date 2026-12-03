#!/usr/bin/env node

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import luaparse from "luaparse";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
import { slotPoll } from "./gameplay-slots-helper.mjs";
installDevShim(lauxlib);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const read = (relativePath) =>
  fs.readFileSync(path.join(ROOT, relativePath), "utf8").replace(/\r\n?/g, "\n");

const manifest = read("Wails/fxmanifest.lua");
const client = read("Wails/stuff/client/client.lua");
// Tick counts of the two slot watchdogs as shipped: window steps times 2s-or-longer windows per
// period. Read from the source so the Lua vectors below always model the shipped schedule.
const shippedWatchdogTicks = (() => {
  const number = (pattern) => {
    const match = client.match(pattern);
    if (!match) throw new Error(`watchdog tick source not found: ${pattern}`);
    return Number(match[1]);
  };
  const period = number(/^Trusted\.WATCHDOG_SWEEP_PERIOD_MS = (\d+)/m);
  const window = number(/^local NATIVE_SLOT_GUARD_INTERVAL_MS = (\d+)/m);
  const windows = Math.floor(period / window);
  return {
    integrity: number(/local INTEGRITY_WINDOW_STEPS = (\d+)/) * windows,
    sweep: number(/local SWEEP_WINDOW_STEPS = (\d+)/) * windows,
  };
})();
const server = read("Wails/stuff/server/server.lua");
const sharedLua = read("Wails/stuff/shared/shared.lua");
const sharedJs = read("Wails/stuff/shared/shared.js");
const nodeTransport = read("Wails/stuff/server/ingress.js");
const nuiHtml = read("Wails/web/ui.html");
const nui = read("Wails/web/ui.js");
const ingressHandlers = read("Panel/apps/ingress-api/src/handlers.ts");
const ingressWs = read("Panel/apps/ingress-api/src/ws.ts");
const adminRoutes = read("Panel/apps/server/src/routes/admin.ts");
const ingressSocketOwnership = read("Panel/apps/ingress-api/src/socket-ownership.ts");
const ingressBoundedWsSend = read("Panel/apps/ingress-api/src/bounded-ws-send.ts");
const ingressWsInboundFence = read("Panel/apps/ingress-api/src/ws-inbound-fence.ts");
const ingressWsProtocol = read("Panel/apps/ingress-api/src/ws-protocol.ts");
const ingressAuth = read("Panel/apps/ingress-api/src/routes/auth.ts");
const ingressAuthProtocol = read("Panel/apps/ingress-api/src/auth-protocol.ts");
const ingressPolicy = read("Panel/apps/ingress-api/src/policy.ts");
const ingressSessionToken = read("Panel/apps/ingress-api/src/session-token.ts");
const ingressReadiness = read("Panel/apps/ingress-api/src/readiness.ts");
const ingressRateLimit = read("Panel/apps/ingress-api/src/rate-limit.ts");
const evidenceRoute = read("Panel/apps/server/src/routes/evidence.ts");
const licenseRoutes = read("Panel/apps/server/src/routes/licenses.ts");
const licensePolicy = read("Panel/apps/server/src/lib/license-policy.ts");
const consoleRoute = read("Panel/apps/server/src/routes/console.ts");
const membersRoute = read("Panel/apps/server/src/routes/members.ts");
const licenseAccess = read("Panel/apps/server/src/lib/license-access.ts");
const databaseSchema = read("Panel/packages/database/prisma/schema.prisma");
const disableNoClipMigration = read(
  "Panel/packages/database/prisma/migrations/20260814120000_disable_noclip_pending_live_validation/migration.sql",
);
const antiSoloSessionMigration = read(
  "Panel/packages/database/prisma/migrations/20260831100500_add_anti_solo_session_configuration/migration.sql",
);
const sharedTypes = read("Panel/packages/types/src/index.ts");
const legacyPolicyTypes = read("Panel/packages/types/src/legacy-detection-policy.ts");
const configurationPage = read("Panel/apps/web/app/dashboard/server/[serverId]/configuration/page.tsx");
const serverDetailsPage = read("Panel/apps/web/app/dashboard/server/[serverId]/page.tsx");
const adminsPage = read("Panel/apps/web/app/dashboard/server/[serverId]/admins/page.tsx");
const docsPage = read("Panel/apps/web/app/docs/page.tsx");
const publicNav = read("Panel/apps/web/components/landing/landing-nav.tsx");
const appSidebar = read("Panel/apps/web/components/app-sidebar.tsx");
const commandPalette = read("Panel/apps/web/components/command-palette.tsx");
const bansPage = read("Panel/apps/web/app/dashboard/server/[serverId]/bans/page.tsx");
const evidenceVideoPlayer = read("Panel/apps/web/components/evidence-video-player.tsx");
const executorPayload = read("scripts/executor-bypass-payload.lua");
const todos = read("ACCEPTANCE.md");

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

// Workers must never reach a missing protected utility primitive. These calls frequently sit
// inside pcall-protected FiveM callbacks, where a nil call would otherwise be swallowed and
// silently disable the affected protection. Keep every Trusted namespace reference backed by a
// boot-time capture; this catches omissions such as using Trusted.string.lower without defining it.
const trustedUtilityStart = client.indexOf("local Trusted = {");
const trustedUtilityEnd = client.indexOf("if Trusted.type(protectedDynamicFunctions.DuplicateFunctionReference) ~= 'function'", trustedUtilityStart);
assert.notEqual(trustedUtilityStart, -1, "client Trusted table must exist");
assert.notEqual(trustedUtilityEnd, -1, "client Trusted table must have a bounded end marker");
const trustedUtilityBlock = client.slice(trustedUtilityStart, trustedUtilityEnd);
for (const namespace of ["json", "table", "string", "math", "debug", "coroutine", "Citizen"]) {
  const namespacePattern = new RegExp(`^    ${namespace} = \\{([\\s\\S]*?)^    \\},`, "m");
  const namespaceMatch = trustedUtilityBlock.match(namespacePattern);
  assert.ok(namespaceMatch, `client Trusted.${namespace} table must exist`);
  const captures = new Set(
    [...namespaceMatch[1].matchAll(new RegExp(
      `^\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*=.*nativeSnapshot\\.${namespace}\\.[A-Za-z_][A-Za-z0-9_]*`,
      "gm",
    ))].map((match) => match[1]),
  );
  const references = new Set(
    [...client.matchAll(new RegExp(`Trusted\\.${namespace}\\.([A-Za-z_][A-Za-z0-9_]*)`, "g"))]
      .map((match) => match[1]),
  );
  for (const name of references) {
    assert.ok(captures.has(name), `Trusted.${namespace}.${name} must be captured before workers start`);
  }
}

// luaparse validates grammar but does not enforce the real VM's 200-active-local ceiling. Compile
// the complete chunks in a Lua VM too; this caught a server heartbeat refactor that was syntactically
// valid yet could not load in FiveM at all.
for (const [name, source] of [
  ["client.lua", client],
  ["server.lua", server],
]) {
  const compileVm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(compileVm);
  const compileStatus = lauxlib.luaL_loadstring(compileVm, to_luastring(source));
  const compileError = compileStatus === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(compileVm, -1));
  lua.lua_close(compileVm);
  assert.equal(compileStatus, lua.LUA_OK, `${name} must compile in a real Lua VM: ${compileError}`);
}

function blockBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `missing block start: ${start}`);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `missing block end after ${start}: ${end}`);
  return source.slice(startIndex, endIndex);
}

const resourceCatalogDeliveryBlock = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.buildStartedResourceCatalog()",
  "function WailsSessionSecurityPrivate.hasActionGrant",
);
assert.match(resourceCatalogDeliveryBlock, /function WailsSessionSecurityPrivate\.pushResourceCatalog\(target, catalog\)/);
assert.match(
  resourceCatalogDeliveryBlock,
  /catalog or WailsSessionSecurityPrivate\.buildStartedResourceCatalog\(\)/,
  "single-player init may build a catalog while broadcasts reuse one immutable snapshot",
);
const resourceCatalogBroadcastBlock = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.scheduleResourceCatalogBroadcast()",
  "function WailsSessionSecurityPrivate.noteResourceLifecycleChange()",
);
assert.match(
  resourceCatalogBroadcastBlock,
  /local catalog = nil[\s\S]*local target = tonumber\(player\)[\s\S]*if target and sessionTokens\[target\] then\s*\n\s*catalog = catalog or WailsSessionSecurityPrivate\.buildStartedResourceCatalog\(\)[\s\S]*pushResourceCatalog\(target, catalog\)/,
  "a resource lifecycle broadcast must scan once, lazily, for authenticated recipients only",
);

assert.equal(
  (nodeTransport.match(/new Set\(\['v', 'sid', 'e', 'q', 'l', 'i', 'c'\]\)/g) || []).length,
  1,
  "the secure frame envelope allowlist must be allocated once per resource boot",
);
assert.equal(
  (nodeTransport.match(/new Set\(\['t', 'b', 'p'\]\)/g) || []).length,
  1,
  "the secure message allowlist must be allocated once per resource boot",
);
assert.match(nodeTransport, /hasOnlyKeys\(frame, CLIENT_FRAME_KEYS\)/);
assert.match(nodeTransport, /hasOnlyKeys\(message, CLIENT_MESSAGE_KEYS\)/);

const liveStateTelemetryBlock = blockBetween(
  client,
  "threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))\n    while true do\n        Trusted.Citizen.Wait(1000)",
  "local trustedBanPlayerBody = function(detectionType, reason)",
);
assert.match(
  liveStateTelemetryBlock,
  /local removeCount = Trusted\.math\.min\(queuedDevLogCount, pendingCount\)[\s\S]*pendingLiveStateDevLogs\[index\] = pendingLiveStateDevLogs\[index \+ removeCount\][\s\S]*pendingLiveStateDevLogs\[index\] = nil/,
  "accepted live-state diagnostics must be discarded with one linear prefix compaction",
);
assert.doesNotMatch(liveStateTelemetryBlock, /Trusted\.table\.remove\(pendingLiveStateDevLogs, 1\)/);

const playerDevLogFlushBlock = blockBetween(
  server,
  "local function flushPlayerDevLogBuffer(playerLicense)",
  "local function flushPlayerDevLogForSource(src)",
);
assert.match(
  playerDevLogFlushBlock,
  /local removeCount = math\.min\(batchCount, entryCount\)[\s\S]*buffer\.entries\[index\] = buffer\.entries\[index \+ removeCount\][\s\S]*buffer\.entries\[index\] = nil/,
);
assert.doesNotMatch(playerDevLogFlushBlock, /table\.remove\(buffer\.entries, 1\)/);
const serverDevLogFlushBlock = blockBetween(
  server,
  "local DEVLOG_FLUSH_INTERVAL_MS = 30000",
  "local function lockProtectionGate(reason, hard)",
);
assert.match(
  serverDevLogFlushBlock,
  /DEVLOG_STATE\.serverBuffer\[index\] = DEVLOG_STATE\.serverBuffer\[index \+ removeCount\][\s\S]*DEVLOG_STATE\.serverBuffer\[index\] = nil/,
);
assert.doesNotMatch(serverDevLogFlushBlock, /table\.remove\(DEVLOG_STATE\.serverBuffer, 1\)/);

const playerDevLogLookupBlock = blockBetween(
  server,
  "local function flushPlayerDevLogForSource(src)",
  "local DEVLOG_FLUSH_INTERVAL_MS = 30000",
);
const playerDevLogLookupVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(playerDevLogLookupVm);
const playerDevLogLookupVector = `
  local DEVLOG_STATE = {
    playerBufferCount = 0, playerBuffers = {}, playerLicenseBySource = {}, playerFlushInFlight = {},
  }
  local connected, delivered, identifierCalls, uploadedLicense = true, false, 0, nil
  local currentLicense = 'license:old'
  local scheduled = {}
  local json = { encode = function() return '[]' end }
  local function ingress() return { wailsIsConnected = function() return connected end } end
  function GetPlayerIdentifierByType()
    identifierCalls = identifierCalls + 1
    return currentLicense
  end
  function CreateThread(callback) scheduled[#scheduled + 1] = callback end
  local function callIngress(_, _, _, _, playerLicense)
    uploadedLicense = playerLicense
    return { ok = delivered }
  end
  ${playerDevLogFlushBlock}
  ${playerDevLogLookupBlock}
  for source = 1, 64 do flushPlayerDevLogForSource(source) end
  assert(identifierCalls == 0 and #scheduled == 0, 'empty diagnostics must not probe every player')
  local buffer = { playerLicense = 'license:old', playerName = 'Old', entries = { { message = 'pending' } } }
  DEVLOG_STATE.playerBuffers['license:old'] = buffer
  DEVLOG_STATE.playerLicenseBySource[12] = 'license:old'
  DEVLOG_STATE.playerBufferCount = 1
  flushPlayerDevLogForSource(12)
  flushPlayerDevLogForSource(12)
  assert(#scheduled == 1 and identifierCalls == 0, 'mapped live buffers still flush exactly once')
  scheduled[1]()
  assert(uploadedLicense == 'license:old' and #buffer.entries == 1 and DEVLOG_STATE.playerBufferCount == 1)
  connected = false
  flushPlayerDevLogForSource(12)
  assert(#scheduled == 1, 'offline buffers must remain pending')
  connected = true
  DEVLOG_STATE.playerLicenseBySource[12] = nil -- playerDropped clears this binding
  currentLicense = 'license:new'
  flushPlayerDevLogForSource(12)
  assert(#scheduled == 1 and identifierCalls == 1, 'a reused source must not flush another license')
  currentLicense = 'license:old' -- the original player reconnects
  delivered = true
  flushPlayerDevLogForSource(12)
  assert(#scheduled == 2 and identifierCalls == 2, 'a reconnect must resolve and flush its pending buffer')
  scheduled[2]()
  assert(DEVLOG_STATE.playerBufferCount == 0 and DEVLOG_STATE.playerBuffers['license:old'] == nil)
  flushPlayerDevLogForSource(12)
  assert(identifierCalls == 2 and #scheduled == 2, 'a drained buffer must return to the empty fast path')
`;
assert.equal(lauxlib.luaL_loadstring(playerDevLogLookupVm, to_luastring(playerDevLogLookupVector)), lua.LUA_OK);
assert.equal(lua.lua_pcall(playerDevLogLookupVm, 0, 0, 0), lua.LUA_OK,
  `player devlog lookup vector failed: ${lua.lua_tojsstring(playerDevLogLookupVm, -1)}`);
lua.lua_close(playerDevLogLookupVm);

for (const [label, overlay] of [
  ["admin message", blockBetween(nui, "// === WAILS PRIVATE ADMIN MESSAGE (browser) START ===", "// === WAILS PRIVATE ADMIN MESSAGE (browser) END ===")],
  ["ban notification", blockBetween(nui, "// === WAILS BAN/KICK NOTIFY (browser) START ===", "// === WAILS BAN/KICK NOTIFY (browser) END ===")],
]) {
  const waitBlock = blockBetween(overlay, "  function wait(ms) {", "  function applyScale() {");
  assert.match(
    waitBlock,
    /setTimeout\(\(\) => requestAnimationFrame\(resolve\), ms\)/,
    `${label} phases must use one timer and resume on one renderable frame`,
  );
  assert.doesNotMatch(waitBlock, /performance\.now|function frame/, `${label} waits must not poll elapsed time every frame`);
}

// GetEntityProofs exposes a native success result before its eight proof outputs; pcall adds its
// own success result in front again. A one-slot shift here previously treated the native result as
// bulletProof, fireProof as explosionProof and collisionProof as meleeProof, making ordinary
// successful reads eligible for an AntiNoCombatDamages ban.
const noCombatDamagesDetection = blockBetween(
  client,
  "if enabled('AntiNoCombatDamages')",
  "if enabled('AntiNoRagdoll')",
);
assert.match(
  noCombatDamagesDetection,
  /local callOk, nativeOk, bulletProof, _, _, _, meleeProof\s*=\s*Trusted\.pcall\(privatePinnedNative\('GetEntityProofs'\), ped\)/,
);
assert.match(noCombatDamagesDetection, /local proofReadOk = callOk and \(nativeOk == true or nativeOk == 1\)/);
assert.match(
  noCombatDamagesDetection,
  /local proofed = proofReadOk and \(bulletProof == true or bulletProof == 1\s*or meleeProof == true or meleeProof == 1\)/,
);
assert.doesNotMatch(noCombatDamagesDetection, /\b(?:explosionProof|fireProof|collisionProof)\s*==/);

// Gameplay detections must not trust the exposed Wails.Native compatibility proxy or the public
// Wails.BanPlayer alias. Those surfaces remain observable by a same-VM executor, while the suite
// resolves its native functions and ban callback through local captured references only.
const privateDetectionBridge = blockBetween(
  client,
  "local privatePinnedNative = function(name) LPH_ATTRIBUTES(PRESET(FAST))",
  "local MAX_LATCHED_TAMPER_FINDINGS",
);
assert.match(privateDetectionBridge, /local fn = protectedDynamicFunctions\[name\]/);
assert.match(privateDetectionBridge, /if Trusted\.type\(fn\) ~= 'function' then return nil end/);
assert.match(privateDetectionBridge, /return fn/);
assert.doesNotMatch(privateDetectionBridge, /privateDetectionNative|setmetatable/);
assert.match(client, /updatePublicNativeEntry\('Wait', Trusted\.PublicSurface\.deny\)/);

const legacyClientDetectionSuite = blockBetween(
  client,
  ";(function()\n    local suite = {",
  ";(function()\n    local legacyNc = {",
);
const legacyEnabledAuthorityBlock = blockBetween(
  legacyClientDetectionSuite,
  "local enabled = (function(authorityA, authorityB, authorityC, authorityD, authorityE)",
  "local native = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))",
);
const legacyReportAuthorityBlock = blockBetween(
  legacyClientDetectionSuite,
  "local report = (function(authorityA, authorityB, authorityC, authorityD, authorityE)",
  "local clientTriggerHoneypots = {",
);
const legacyLocalGuardTableBlock = blockBetween(
  legacyClientDetectionSuite,
  "local trustedLegacyLocalGuard = {",
  "privateInternalApis.LegacyDetectionAuthorityFence = (function(guard)",
);
const legacyExtendedCallerFenceBlock = blockBetween(
  legacyClientDetectionSuite,
  "privateInternalApis.LegacyDetectionAuthorityFence = (function(guard)",
  "threadRuntime.create(function()\n        while true do\n            waitForGameplayDetection(\n                'legacyLocalGuard', trustedSessionState.sessionAdmittedAt == 0 and 1250 or 5000",
);
assert.doesNotMatch(legacyClientDetectionSuite, /\bWails\.Native\b|\bWails\.BanPlayer\b/);
const legacyNativeDispatch = blockBetween(
  legacyClientDetectionSuite,
  "local native = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))",
  "local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer)",
);
const noClipNativeDispatch = blockBetween(
  client,
  "local legacyNcNative = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))",
  "local function legacyNcStrike",
);
for (const dispatcher of [legacyNativeDispatch, noClipNativeDispatch]) {
  assert.match(dispatcher, /local fn = protectedDynamicFunctions\[name\]/);
  assert.match(dispatcher, /if Trusted\.type\(fn\) ~= 'function' then return fallback end/);
  assert.doesNotMatch(dispatcher, /privatePinnedNative\(name\)/);
}
const nativeDispatchVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(nativeDispatchVm);
const nativeDispatchVector = `
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local Trusted = { type = type, pcall = pcall }
  local protectedDynamicFunctions = {}
  ${legacyNativeDispatch}
  ${noClipNativeDispatch}
  local function oldNative(legacy, name, fallback, ...)
    local fn = protectedDynamicFunctions[name]
    if type(fn) ~= 'function' then return fallback end
    local ok, value = pcall(fn, ...)
    if legacy then return ok and value or fallback end
    if not ok then return fallback end
    return value
  end
  local variants = {
    false, 12, {}, setmetatable({}, { __call = function() return 'must not call' end }),
    function() error('native failed') end,
    function() return nil end, function() return false end, function() return 0 end,
    function(...) assert(select('#', ...) == 4); return select(4, ...) end,
  }
  local function compare()
    assert(native('test', 'fallback', 1, nil, false, 'last')
      == oldNative(false, 'test', 'fallback', 1, nil, false, 'last'))
    assert(legacyNcNative('test', 'fallback', 1, nil, false, 'last')
      == oldNative(true, 'test', 'fallback', 1, nil, false, 'last'))
  end
  compare()
  for _, fn in ipairs(variants) do protectedDynamicFunctions.test = fn; compare() end
  protectedDynamicFunctions.test = nil
  compare() -- Each dispatch must resolve the live private slot again.
  return 'PASS'
`;
assert.equal(lauxlib.luaL_loadstring(nativeDispatchVm, to_luastring(nativeDispatchVector)), lua.LUA_OK);
const nativeDispatchStatus = lua.lua_pcall(nativeDispatchVm, 0, 1, 0);
assert.equal(nativeDispatchStatus, lua.LUA_OK, to_jsstring(lua.lua_tostring(nativeDispatchVm, -1)));
console.log("Pinned native dispatch (real Lua VM): PASS");
lua.lua_close(nativeDispatchVm);
assert.match(legacyReportAuthorityBlock, /return candidate\(name, reason\) == true/);
assert.match(legacyEnabledAuthorityBlock, /enabled-inline-local/);
assert.match(legacyReportAuthorityBlock, /report-inline-local/);
assert.match(legacyExtendedCallerFenceBlock, /legacy-caller-local:/);
for (const authorityName of [
  "waitForGameplayDetection", "commitGameplayDetection", "native", "hasGrant", "confirm",
  "pedGenerationState", "teleportContinuityState", "spoofedBulletChallengeState",
  "spoofedBulletChallengeMutation", "weaponInventoryBaselineLatch", "strikeLedger", "strikeLedgerMutation",
  "allowedWeaponsAuthority", "allowedWeaponsMutation", "textureBaselineAuthority",
  "textureBaselineMutation", "stateBagPayloadExceedsBounds",
]) {
  const expectedName = `expected${authorityName[0].toUpperCase()}${authorityName.slice(1)}`;
  assert.match(
    legacyExtendedCallerFenceBlock,
    new RegExp(`local ${expectedName} = guard\\.${authorityName}\\n[\\s\\S]*\\n\\s+and ${authorityName} == ${expectedName}\\n`),
    `post-yield/completion fence must capture ${authorityName} once and compare it on every crossing`,
  );
}
assert.match(legacyClientDetectionSuite, /waitForGameplayDetection\(/);
assert.match(legacyClientDetectionSuite, /privatePinnedNative\('GetEntityProofs'\)/);
const predecessorNoClip = client.slice(client.indexOf(";(function()\n    local legacyNc = {"));
assert.doesNotMatch(predecessorNoClip, /local fn = Wails\.Native\[name\]/);
assert.match(predecessorNoClip, /local fn = protectedDynamicFunctions\[name\]/);

// The WaveShield port keeps its own client honeypots inside the private Wails event bridge. These
// must remain mandatory trust-boundary controls; a Panel configuration update must never turn a
// known cheat event into a no-op.
const clientHoneypots = blockBetween(
  client,
  "local clientTriggerHoneypots = {",
  "local function hasGrant(action)",
);
for (const eventName of [
  "HCheat:TempDisableDetection",
  "adminmenu:allowall",
  "antilynx8:crashuser",
  "shilling=yet5",
  "antilynxr4:crashuser",
  "shilling=yet7",
  "antilynxr4:crashuser1",
]) {
  assert.ok(clientHoneypots.includes(eventName), `missing WaveShield client honeypot ${eventName}`);
}
assert.match(clientHoneypots, /internalRegisterNetEvent\(eventName\)/);
assert.match(clientHoneypots, /local function handleClientTriggerHoneypot\(\)/);
assert.match(clientHoneypots, /internalRegisterNetEvent\(eventName\)[\s\S]*for replica = 1, 3 do[\s\S]*internalAddEventHandler\(eventName, handleClientTriggerHoneypot, false, true\)/);
assert.match(clientHoneypots, /trustedBanPlayer\('AntiTriggerClientEvent'/);
assert.match(client, /if trustedNetworked and not trustedLocalNetwork then/);
assert.match(client, /event-local-network-majority/);

// WaveShield's FreeCam, movement and god-mode paths need the exact private-native surface. A
// future refactor must not fall back to a public global for any of these extra anti-bypass checks.
for (const nativeName of [
  "GetPedMovementClipset", "GetVehicleClass", "IsFollowPedCamActive", "IsCamInterpolating",
  "IsCinematicCamInputActive", "IsPlayerFreeForAmbientTask", "IsPedJumpingOutOfVehicle",
  "IsPlayerUnderground", "IsPedRunningMeleeTask",
]) {
  assert.match(client, new RegExp(`'${nativeName}'`), `${nativeName} must be bootstrap-pinned`);
}
assert.match(client, /freecamNextCheckAt = \(freecamNow \+ 2250\) % 4294967296/);
assert.match(client, /'freecam-occluded-foot', 2, 9000/);
assert.match(client, /'freecam-occluded', 2, 9000/);
assert.match(client, /'freecam-distance-fov', 2, 9000/);
assert.match(client, /local maximumTrustedSpeed = inVehicle and 120\.0 or 30\.0[\s\S]*observedSpeed = Trusted\.math\.min\(observedSpeed, maximumTrustedSpeed\)[\s\S]*local envelopeElapsedMs = Trusted\.math\.min\(elapsedMs, 4500\)[\s\S]*observedSpeed \* \(envelopeElapsedMs \/ 1000\.0\) \+ 20\.0/);
assert.match(client, /'speed-hack:' \.\. action, 3, 12000/);
// The five 10s checks keep their period but are phase-staggered after the first (immediate) run, so they do not
// share one cycle. The first interval of each is 10000 + its offset; invisible's must stay under its confirm window.
{
  const firstInterval = (key) => {
    const match = new RegExp(`state\\.${key} = \\(detectionNow \\+ \\(state\\.${key} == 0 and (\\d+) or 10000\\)\\) % 4294967296`).exec(client);
    assert.ok(match, `${key} must keep its 10s period with a first-arm stagger`);
    return Number(match[1]);
  };
  const first = ["invisibleNextCheckAt", "nightVisionNextCheckAt", "afkNextCheckAt", "weaponDamageNextCheckAt"].map(firstInterval);
  assert.equal(new Set(first).size, first.length, "the staggered checks need distinct phases");
  assert.ok(first.every((value) => value > 10000 && value < 20000), "a stagger moves the phase by less than one period");
  assert.ok(firstInterval("invisibleNextCheckAt") < 15000, "invisible's first interval must stay inside its 15s confirm window");
  assert.match(client, /state\.weaponDamageNextCheckAt = \(detectionNow \+ \(state\.weaponDamageNextCheckAt == 0 and \d+ or 10000\)\) % 4294967296/);
}
// The pickup suppression is sliced over the cycles (about every hash once per 10s) instead of ~300 guarded calls in one
// cycle: the first pass after arming (and after a reset) is spread over PICKUP_WARMUP_CYCLES cycles instead of one frame,
// a stall is paid back at the same capped rate, the cursor walks round, and the period stays 10s.
assert.match(client, /Trusted\.PICKUP_WARMUP_CYCLES = 3/);
assert.match(client, /state\.pickupWarmupLeft = Trusted\.PICKUP_WARMUP_CYCLES/);
assert.match(client, /if pickupCount > pickupCap then pickupCount = pickupCap end/);
assert.match(client, /Trusted\.pickupSliceCount\(\s*pickupTotal, \(detectionNow - state\.pickupNextCheckAt\) % 4294967296, 10000\s*\)/);
assert.match(client, /for step = 0, pickupCount - 1 do\s*\n\s*local index = \(pickupCursor \+ step\) % pickupTotal \+ 1/);
assert.match(client, /\+ Trusted\.math\.floor\(pickupCount \* 10000 \/ pickupTotal\)\) % 4294967296/);
assert.match(client, /if state\.pickupNextCheckAt == 0 then\s*\n\s*state\.pickupCursor = 0/);
assert.match(client, /'invisible', 2, 15000/);
assert.match(client, /state\.ragdollNextCheckAt = \(detectionNow \+ 5000\) % 4294967296/);
assert.match(client, /'no-ragdoll', 2, 15000/);
assert.match(client, /state\.pedModelNextCheckAt = \(detectionNow \+ 2250\) % 4294967296/);
assert.match(client, /state\.weaponAmmoNextCheckAt = \(detectionNow \+ 5000\) % 4294967296/);
assert.match(client, /state\.combatProofNextCheckAt = \(detectionNow \+ 2250\) % 4294967296/);
// A single proofed read is no longer a ban: three consecutive proofed reads confirm it, and an
// integrated resource that set the proof holds the detection off like invincibility does.
const combatProofConfirm = noCombatDamagesDetection.match(/confirm\('AntiNoCombatDamages', 'combat-proofs', (\d+), (\d+),/);
assert.ok(combatProofConfirm, "AntiNoCombatDamages must confirm through a strike counter");
assert.ok(
  Number(combatProofConfirm[2]) > (Number(combatProofConfirm[1]) - 1) * 2 * slotPoll(client).maxMs,
  "AntiNoCombatDamages window must outlast its confirmations at the slowest gated poll (every second cycle)",
);
assert.match(noCombatDamagesDetection, /resetStrike\('combat-proofs'\)/);
assert.match(noCombatDamagesDetection, /Trusted\.installedCombatProofsHeld\(ped\)/);
assert.doesNotMatch(noCombatDamagesDetection, /report\('AntiNoCombatDamages'/);
assert.match(client, /function Trusted\.installedCombatProofsHeld\(ped\)/);
assert.match(client, /if nativeName == 'SetEntityProofs' then\s*\n\s*return Trusted\.recordInstalledCombatProofs\(invokingResource, detail\)/);
// The client installs a hook only for provenance-checked natives, so the proof setter must be in that list.
assert.match(client, /SetWeaponRecoilShakeAmplitude = true, SetEntityProofs = true,/);
assert.match(client, /SetWeaponRecoilShakeAmplitude = 'weapon',/);
assert.match(client, /if nativeName == 'SetWeaponRecoilShakeAmplitude' then\s*\n\s*return Trusted\.recordInstalledRecoilState\(invokingResource, detail\)/);
assert.match(client, /function Trusted\.installedRecoilHeld\(ped, weapon\)/);
assert.match(client, /and not Trusted\.installedRecoilHeld\(ped, weapon\)/);

// Every behavior changed in this port must begin disabled for newly-created licenses. Existing
// customer policy is deliberately untouched and must be enabled only after a controlled FXServer
// test proves its report/ban path.
for (const toggle of ["Teleport", "SpeedHack", "Invisible", "InfiniteAmmo", "ExplosiveBullets"]) {
  assert.match(sharedTypes, new RegExp(`${toggle}: false`), `${toggle} must default to disabled`);
}

// WaveShield's AIv2 switches are independent from DisableNPCPopulation, but population type 5 is
// ordinary ambient state and cannot be a ban verdict by itself. Keep normal script population in a
// separate family, then let the dedicated Type-5 branch cancel only stronger released-entity
// evidence. Type 5 and AI-only Type 6/7 must return before model reads or one-shot provenance.
const playerScriptEntityActivation = blockBetween(
  server,
  "local function playerScriptEntityFamilyActiveFor(sender, entityType)",
  "local function vehicleHasAnyOccupant(vehicle)",
);
assert.doesNotMatch(
  playerScriptEntityActivation,
  /SpawnVehicleAI|SpawnPedAI|DisableNPCPopulation/,
  "AI-only and ambient-population policy must not activate the Type-6/7 script family",
);
const aiEvidenceHelpers = blockBetween(
  server,
  "local function entityRemainsAttributedToPlayer(entity, sender)",
  "local function readAntiThrowVehicleSpeed(vehicle, sender, expectedConnectionEpoch)",
);
assert.match(aiEvidenceHelpers, /pcall\(HasEntityBeenMarkedAsNoLongerNeeded, vehicle\)/);
assert.match(aiEvidenceHelpers, /pcall\(HasVehicleBeenOwnedByPlayer, vehicle\)/);
assert.match(aiEvidenceHelpers, /pcall\(HasEntityBeenMarkedAsNoLongerNeeded, ped\)/);
assert.doesNotMatch(
  aiEvidenceHelpers,
  /GetVehicleType|GetPedSpecificTaskType|GetCurrentPedWeapon/,
  "known-noisy WaveShield train/task fallbacks must not become Wails enforcement evidence",
);
// WaveShield's second AIv2 vehicle branch: released, never player-owned, standing still with the
// engine off and unlocked doors, inside arm's reach of the spawner. Each condition is load-bearing
// -- dropping any one of them turns a menu-spawn signature into "an ambient car appeared nearby".
assert.match(
  aiEvidenceHelpers,
  /local function hasStagedVehicleSpawnEvidence\(vehicle, sender\)[\s\S]*pcall\(HasVehicleBeenOwnedByPlayer, vehicle\)[\s\S]*pcall\(GetEntitySpeed, vehicle\)[\s\S]*pcall\(GetIsVehicleEngineRunning, vehicle\)[\s\S]*pcall\(GetVehicleDoorLockStatus, vehicle\)[\s\S]*releasedVehicleLimits\.stagedSpawnRadius[\s\S]*'released-staged-at-spawner'/,
);
// The two AntiThrowVehicles lanes measure the same thing with different amounts of evidence, so
// the single-sample creation bar has to stay above the four-sample sustained one. Pin the
// relation, never the numbers: either may be retuned, but not past each other.
const releasedVehicleLimitsBlock = blockBetween(
  server,
  "local releasedVehicleLimits = {",
  "local function hasReleasedPlayerOwnedVehicle(vehicle, sender)",
);
const sustainedThrowMps = Number(releasedVehicleLimitsBlock.match(/sustainedThrowMps = ([\d.]+)/)?.[1]);
const creationThrowMps = Number(releasedVehicleLimitsBlock.match(/creationThrowMps = ([\d.]+)/)?.[1]);
const stagedSpawnRadius = Number(releasedVehicleLimitsBlock.match(/stagedSpawnRadius = ([\d.]+)/)?.[1]);
assert.ok(
  Number.isFinite(sustainedThrowMps) && Number.isFinite(creationThrowMps)
    && creationThrowMps > sustainedThrowMps,
  "the single-sample creation throw bar must stay above the four-sample sustained bar",
);
assert.ok(
  Number.isFinite(stagedSpawnRadius) && stagedSpawnRadius > 0 && stagedSpawnRadius <= 5,
  "the staged-spawn radius must stay within arm's reach of the spawner",
);
// If the delayed lane kept its own literal, the relation above would be pinning a number nothing
// reads. Both lanes must resolve through the shared table.
assert.doesNotMatch(
  blockBetween(server, "local speeds = {}", "ban(sender, 'AntiThrowVehicles', 'Player tried to throw vehicles"),
  /speeds\[4\] >= \d/,
  "the delayed throw lane must read its bar from releasedVehicleLimits, not a second literal",
);
const aiPopulationDetection = blockBetween(
  server,
  "local spawnVehicleAiActive = isVehicle and activeFor(sender, 'SpawnVehicleAI')",
  "local vehicleLimiterApplies",
);
assert.match(
  aiPopulationDetection,
  /local spawnPedAiActive = isPed and activeFor\(sender, 'SpawnPedAI'\)/,
);
assert.match(
  aiPopulationDetection,
  /local playerScriptFamilyActive = playerScriptEntityFamilyActiveFor\(sender, entityType\)[\s\S]*not playerScriptFamilyActive and not spawnVehicleAiActive and not spawnPedAiActive/,
);
const type5AiBranch = blockBetween(
  aiPopulationDetection,
  "if populationType == 5 then",
  "if not playerScriptFamilyActive then return end",
);
assert.match(
  type5AiBranch,
  /if disableNpcPopulation then[\s\S]*CancelEvent\(\)[\s\S]*if isVehicle then[\s\S]*return handleReleasedVehicleCreation\(entity, sender, spawnVehicleAiActive\)[\s\S]*if not spawnPedAiActive then return end[\s\S]*hasPedAiV2Evidence\(entity, sender\)[\s\S]*exceedsRate\(sender, 'entity:ai-ped-marked', 6, 1000\)[\s\S]*entityRemainsAttributedToPlayer\(entity, sender\)[\s\S]*CancelEvent\(\)/,
);
assert.doesNotMatch(
  type5AiBranch,
  /hasActionGrant|consumeInstalledEntityIntent|GetEntityModel|\bban\(|reportAndBanPlayer/,
  "the Type-5 branch itself must neither consume script provenance nor issue a ban",
);
const type5OwnerRebinds = [...type5AiBranch.matchAll(/entityRemainsAttributedToPlayer\(entity, sender\)/g)]
  .map((match) => match.index);
const pedMarkedRate = type5AiBranch.indexOf("exceedsRate(sender, 'entity:ai-ped-marked', 6, 1000)");
const type5Cancellation = type5AiBranch.lastIndexOf("CancelEvent()");
assert.ok(
  type5OwnerRebinds.length >= 2
    && type5OwnerRebinds[0] < pedMarkedRate
    && pedMarkedRate < type5OwnerRebinds[1]
    && type5OwnerRebinds[1] < type5Cancellation,
  "only a pre-rate stable Ped sample may count, and ownership must be rebound again before cancellation",
);

// A released (population type 5) vehicle is the standard way to walk a blacklisted model past a
// check that only looks at types 6/7, so this lane exists and is allowed to ban -- but only for
// the two owner-curated, non-heuristic verdicts. The AIv2 shapes stay prevention-only.
const releasedVehicleHandler = blockBetween(
  server,
  "local function handleReleasedVehicleCreation(vehicle, sender, aiV2Active)",
  "AddEventHandler('entityCreating', function(entity)",
);
const releasedVehicleBans = [...releasedVehicleHandler.matchAll(/\bban\(sender, '([^']+)'/g)]
  .map((match) => match[1])
  .sort();
assert.deepEqual(
  releasedVehicleBans,
  ["AntiThrowVehicles", "VehicleBlacklist"],
  "only the curated blacklist and the impossible-creation-speed reading may ban on the released lane",
);
assert.doesNotMatch(
  releasedVehicleHandler,
  /hasActionGrant|consumeInstalledEntityIntent/,
  "the released lane must not spend one-shot provenance belonging to a later script spawn",
);
// SpawnVehicle bans on the released lane only through banUnattributedReleasedVehicle, which is
// only reached once a released signature holds; provenance is spent there and nowhere earlier.
assert.match(
  releasedVehicleHandler,
  /if spawnActive and banUnattributedReleasedVehicle\(vehicle, sender, releasedOwnedKind\) then return end/,
);
assert.match(
  releasedVehicleHandler,
  /hasStagedVehicleSpawnEvidence\(vehicle, sender\)\s*if staged and spawnActive and banUnattributedReleasedVehicle\(vehicle, sender, stagedKind\)/,
);
assert.match(
  blockBetween(server, "local function banUnattributedReleasedVehicle", "local function handleReleasedVehicleCreation"),
  /hasActionGrant\(sender, 'entity'\)[\s\S]*consumeInstalledEntityIntent\(sender, 2, model\)[\s\S]*entityRemainsAttributedToPlayer\(vehicle, sender\)[\s\S]*CancelEvent\(\)[\s\S]*ban\(sender, 'SpawnVehicle'/,
);
// The AIv2 verdicts themselves are replicated engine state, so they may cancel and log but never ban.
for (const evidence of ["releasedOwnedKind", "stagedKind"]) {
  const aiV2Verdict = releasedVehicleHandler.slice(
    releasedVehicleHandler.indexOf(`tostring(sender), tostring(${evidence})`) - 400,
    releasedVehicleHandler.indexOf(`tostring(sender), tostring(${evidence})`),
  );
  assert.match(aiV2Verdict, /CancelEvent\(\)[\s\S]*logPlayerDev/);
  assert.doesNotMatch(aiV2Verdict, /\bban\(/, `${evidence} must stay prevention-only`);
}
// The creation-speed ban is a single sample, so it carries the delayed lane's own guards: the
// vehicle must still be empty and still bound to this sender at the moment of the verdict.
const creationThrowVerdict = blockBetween(
  releasedVehicleHandler,
  "if throwActive then",
  "if aiV2Active and DoesEntityExist(vehicle)",
);
assert.match(
  creationThrowVerdict,
  /releasedVehicleLimits\.creationThrowMps[\s\S]*not vehicleHasAnyOccupant\(vehicle\)[\s\S]*vehicleRemainsAttributedToPlayer\(vehicle, sender\)[\s\S]*ban\(sender, 'AntiThrowVehicles'/,
  "the creation-speed ban must re-check occupancy and stable attribution before it fires",
);
assert.match(
  aiPopulationDetection,
  /if not playerScriptFamilyActive then return end[\s\S]*local firstOwner = NetworkGetFirstEntityOwner\(entity\)[\s\S]*local model = GetEntityModel\(entity\)[\s\S]*hasActionGrant\(sender, 'entity'\)[\s\S]*consumeInstalledEntityIntent\(\s*sender, entityType, model\s*\)/,
  "AI-only Type 6/7 must return before the normal model/provenance path",
);

const npcPopulationPolicy = blockBetween(
  client,
  "Trusted.applyNpcPopulationPolicy = function(disabled)",
  "local function detectionConfigsEqual",
);
for (const requiredNative of [
  "SetRandomEventFlag", "DisableVehicleDistantlights", "SetPedPopulationBudget",
  "SetVehiclePopulationBudget", "EnableDispatchService", "SetRandomBoats",
  "SetGarbageTrucks", "SetRandomTrains", "SetCreateRandomCops",
  "SetCreateRandomCopsOnScenarios", "SetCreateRandomCopsNotOnScenarios",
  "SetDispatchCopsForPlayer", "DistantCopCarSirens",
]) {
  assert.match(npcPopulationPolicy, new RegExp(`callPopulationNative\\('${requiredNative}'`));
}
assert.match(npcPopulationPolicy, /SetPedPopulationBudget', 0/);
assert.match(npcPopulationPolicy, /SetVehiclePopulationBudget', 0/);
assert.match(npcPopulationPolicy, /SetPedPopulationBudget', 3/);
assert.match(npcPopulationPolicy, /SetVehiclePopulationBudget', 3/);
assert.match(
  client,
  /local npcPopulationSuppressedByWails = false[\s\S]*Trusted\.applyNpcPopulationPolicy = function\(disabled\)/,
  "Wails must remember whether this client actually ran population suppression",
);
assert.match(
  npcPopulationPolicy,
  /if not npcPopulationSuppressedByWails then return end[\s\S]*npcPopulationSuppressedByWails = false/,
  "an initially false DisableNPCPopulation policy must not mutate population state",
);
for (const restoration of [
  "SetRandomEventFlag', true", "DisableVehicleDistantlights', false",
  "SetPedPopulationBudget', 3", "SetVehiclePopulationBudget', 3",
  "EnableDispatchService', service, true", "SetRandomBoats', true",
  "SetGarbageTrucks', true", "SetRandomTrains', true", "SetCreateRandomCops', true",
  "SetCreateRandomCopsOnScenarios', true", "SetCreateRandomCopsNotOnScenarios', true",
  "SetDispatchCopsForPlayer', player, true", "DistantCopCarSirens', true",
]) {
  assert.ok(npcPopulationPolicy.includes(restoration), `missing NPC population restoration: ${restoration}`);
}
assert.match(client, /internalAddEventHandler\('populationPedCreating',[\s\S]*DisableNPCPopulation == true[\s\S]*protectedDynamicFunctions\.CancelEvent/);
assert.equal(
  (client.match(/Trusted\.applyNpcPopulationPolicy\(cleanLegacyPolicy\.DisableNPCPopulation == true\)/g) ?? []).length,
  2,
  "init and live configuration updates must both apply the NPC-population policy",
);

// Managed startup calls may submit a session-bound intent before the later heartbeat readiness
// milestone. Until that synchronized switch, their bounded original Cfx route stays live so the
// framework bootstrap itself cannot deadlock on "Awaiting scripts".
const installedEventBridge = blockBetween(
  client,
  "Trusted.pcall(Trusted.registerInstalledActionExport, 'RegisterInstalledEventBridge'",
  "Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction'",
);
assert.match(installedEventBridge, /Trusted\.type\(sessionToken\) ~= 'string'/);
assert.match(installedEventBridge, /Trusted\.type\(transportSessionId\) ~= 'string'/);
assert.match(installedEventBridge, /Trusted\.type\(transportEpoch\) ~= 'number'/);
assert.doesNotMatch(installedEventBridge, /clientFullyInitialized ~= true/);
const installedIntentHandler = blockBetween(
  server,
  "RegisterNetEvent('wails:installedServerEventIntent')",
  "local function isClientDetectionReady(src)",
);
assert.match(installedIntentHandler, /WailsSessionSecurityPrivate\.matchesCurrentPublicSession\(/);
assert.doesNotMatch(installedIntentHandler, /WailsSessionSecurityPrivate\.isInstalledEventProtectionReady\(src\)/);
assert.match(server, /isInstalledEventProtectionReady[\s\S]*clientReadyConfirmed == true/);
const installedEventConsumer = blockBetween(
  server,
  "exports('ConsumeInstalledServerEvent'",
  "exports('GrantPlayerAction', function(serverId, action, durationMs)",
);
assert.match(
  installedEventConsumer,
  /if not WailsSessionSecurityPrivate\.isInstalledEventProtectionReady\(targetId\) then[\s\S]*validInstalledEventPayload\(payload\)/,
  "the bounded original event route must remain live until the authenticated ready switch",
);
assert.match(installedEventConsumer, /consumeInstalledServerEventIntent\(/);
assert.match(installedEventConsumer, /promoteAutoClientLoaderBootstrap\(targetId, invokingResource\)/);
assert.match(installedEventConsumer, /allowAutoClientLoaderBootstrapEvent\(/);
assert.ok(
  installedEventConsumer.indexOf("consumeInstalledServerEventIntent(")
    < installedEventConsumer.indexOf("isInstalledEventProtectionReady(targetId)")
    && installedEventConsumer.indexOf("isInstalledEventProtectionReady(targetId)")
    < installedEventConsumer.indexOf("allowAutoClientLoaderBootstrapEvent("),
  "an exact intent must win before the bounded pre-ready and AutoClientLoader fallbacks",
);
const installedIntentRecorder = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.recordInstalledServerEventIntent",
  "function WailsSessionSecurityPrivate.consumeInstalledServerEventIntent",
);
const installedCallsiteVerifier = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.installedEventCallsiteVerified",
  "function WailsSessionSecurityPrivate.installedEventDestinationVerified",
);
assert.match(installedCallsiteVerifier, /local eventKey = runtimeKind/);
assert.match(
  installedCallsiteVerifier,
  /resource\.rpcOutgoing\[rpcKey\] == true or resource\.outgoing\[eventKey\] == true/,
  "a concrete framework RPC must accept its exact generic transport callsite",
);
const installedCallsiteGate = installedIntentRecorder.indexOf("if not callsiteVerified then");
const installedSequenceCommit = installedIntentRecorder.indexOf("state.sequences[bridgeKey] = sequence");
assert.ok(
  installedCallsiteGate !== -1
    && installedSequenceCommit > installedCallsiteGate,
  "an unverified high intent sequence must not poison a later valid callsite",
);
assert.doesNotMatch(installedIntentRecorder, /sensitiveRoute|unverified-critical-callsite/);
const installedIntentConsumption = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.consumeInstalledServerEventIntent",
  "function WailsSessionSecurityPrivate.broadcastClientPolicy",
);
assert.match(
  installedIntentConsumption,
  /if not intent\.callsiteVerified or not destinationVerified or not rpcDestinationVerified then/,
);
assert.doesNotMatch(installedIntentConsumption, /sensitiveRoute|unverified-critical-route/);
const autoClientLoaderBootstrap = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.isAutoClientLoaderResource",
  "function WailsSessionSecurityPrivate.allowInstalledEventPolicy",
);
assert.match(autoClientLoaderBootstrap, /wails_auto_clientloader/);
assert.match(autoClientLoaderBootstrap, /phase = 'bootstrap'/);
assert.match(autoClientLoaderBootstrap, /GetGameTimer\(\) \+ 10000/);
assert.match(autoClientLoaderBootstrap, /phase = 'draining'/);
assert.match(autoClientLoaderBootstrap, /GetGameTimer\(\) \+ 3000/);
assert.match(autoClientLoaderBootstrap, /rpcName ~= nil or WailsSessionSecurityPrivate\.isCriticalInstalledEventName\(eventName\)/);
assert.match(autoClientLoaderBootstrap, /installedEventDestinationVerified\(/);
assert.match(autoClientLoaderBootstrap, /resource\.outgoing/);
assert.match(autoClientLoaderBootstrap, /allowInstalledEventPolicy\(/);
for (const transitionExport of [
  "BeginAutoClientLoaderBootstrap",
  "CompleteAutoClientLoaderBootstrap",
  "CancelAutoClientLoaderBootstrap",
]) {
  assert.match(server, new RegExp(`exports\\('${transitionExport}'`));
}
assert.doesNotMatch(sharedLua, /pendingInstalledServerEvents|queueInstalledServerEvent/);
assert.match(sharedLua, /bootstrapAllowed == true or bootstrapState == 'pending'[\s\S]*dispatchInstalledServerEvent\(record\)/);
assert.doesNotMatch(sharedLua, /clientloaderBootstrapCompat|wails_clientloader_compat/);
assert.doesNotMatch(sharedJs, /pendingInstalledServerEvents|queueInstalledServerEvent/);
assert.match(sharedJs, /bootstrapAuthorization === true \|\| bootstrapAuthorization === "pending"/);
assert.doesNotMatch(sharedJs, /clientloaderBootstrapCompat|wails_clientloader_compat/);
assert.doesNotMatch(sharedLua, /^\s*Trigger(?:LatentServer|Server)?EventInternal\s*=/m);
assert.doesNotMatch(sharedJs, /globalThis\[internalName\]\s*=/);
assert.match(sharedLua, /\['onClientMapStart'\] = true/);
assert.match(sharedLua, /\['getMapDirectives'\] = true/);
assert.match(sharedLua, /'mapmanager:'/);
assert.match(sharedLua, /for level = 3, 100 do/);
assert.match(sharedLua, /local isCfxLocalExportEvent = function\(eventName\)/);
assert.doesNotMatch(sharedLua, /trustedCfxExportLookup|scheduler\.lua'[\s\S]*708/);
assert.match(sharedJs, /"onClientMapStart"/);
assert.match(sharedJs, /"getMapDirectives"/);
assert.match(sharedJs, /"mapmanager:"/);
assert.match(sharedJs, /function isCfxLocalExportEvent/);
assert.doesNotMatch(sharedJs, /trustedCfxExportLookup|main\\\.js:588/);
const luaIgnoredPrefixes = blockBetween(sharedLua, "local ignoredEventPrefixes = {", "local isCfxLocalExportEvent = ");
const jsIgnoredPrefixes = blockBetween(sharedJs, "const ignoredEventPrefixes = [", "function isCfxLocalExportEvent");
assert.doesNotMatch(luaIgnoredPrefixes, /'__cfx_export_',/,
  "local Cfx exports must not bypass Lua network-event authorization");
assert.doesNotMatch(jsIgnoredPrefixes, /"__cfx_export_",/,
  "local Cfx exports must not bypass JS network-event authorization");
assert.match(sharedLua, /\(record ~= true and record\.export\) or isIgnoredEvent\(eventName\)/);
assert.match(sharedJs, /isCfxLocalExportEvent\(eventName\) \|\| isIgnoredEvent\(eventName\)/);
assert.match(sharedJs, /client_script '\$\{SHARED_LUA_PATH\}'/);
assert.match(sharedJs, /server_script '\$\{SHARED_JS_PATH\}'/);
assert.doesNotMatch(sharedJs, /lines\.push\(`shared_script '\$\{SHARED_(?:LUA|JS)_PATH\}'`\)/);
assert.match(sharedJs, /const instrumentable = wantsInstrumentation;/);
assert.match(sharedJs, /opaqueInventory = !runtimePlanResult\.complete \|\| escrowed;/);
assert.match(sharedJs, /incompleteOutgoing = opaqueInventory/);
assert.match(sharedJs, /dynamicOutgoing \+= Math\.max/);
assert.match(sharedJs, /bounded\[field\] = values\.slice\(0, remaining\)/);
assert.match(server, /exact = instrumented and entry\.truncated ~= true/);
const bootInstaller = blockBetween(
  server,
  "if connected and WailsSessionSecurityPrivate.completeBootPreflight()",
  "    local recoveryBackoffMs = WailsSessionSecurityPrivate.reconnectInitialBackoffMs",
);
assert.ok(
  bootInstaller.indexOf("ensureSharedInstallerReady()")
    < bootInstaller.indexOf("refreshBanListSafely(true)"),
  "player admission must open only after installer coverage is ready",
);
assert.doesNotMatch(bootInstaller, /CreateThread\(function\(\)[\s\S]*ensureSharedInstallerReady\(\)/);
assert.doesNotMatch(sharedLua, /validatedDispatchTick/);
assert.doesNotMatch(sharedJs, /validatedDispatchTick/);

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
assert.match(browserTransport, /if \(attempt >= 240\)/);
assert.match(browserTransport, /setTimeout\(\(\) => announceBrowserReady\(attempt \+ 1\), 250\)/);

assert.match(manifest, /version\s+['"]0\.2\.49['"]/, "resource version must be 0.2.49");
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
  /reportAndBanPlayer\(\s*src,\s*detectionType,\s*reason,\s*false,\s*function\(\)\s*acknowledgeDurableDetectionReport\(src, reportId\)/,
);
const antiTamperReportStart = reportHandler.indexOf("if detectionType == 'AntiCheatTamper' then");
const normalReportReadyGateStart = reportHandler.indexOf("if detectionType ~= 'AntiCheatTamper'");
const detectionRateGateStart = reportHandler.indexOf("if not allowRequest(src, 'detection') then");
assert.notEqual(antiTamperReportStart, -1, "missing legacy AntiCheatTamper containment branch");
assert.notEqual(normalReportReadyGateStart, -1, "missing normal report readiness gate");
assert.notEqual(detectionRateGateStart, -1, "missing normal detection rate gate");
assert.ok(
  antiTamperReportStart < normalReportReadyGateStart
    && normalReportReadyGateStart < detectionRateGateStart,
  "legacy infrastructure reports must be contained before the configurable/rate-limited gameplay path",
);
const antiTamperReportBlock = reportHandler.slice(antiTamperReportStart, normalReportReadyGateStart);
assert.match(antiTamperReportBlock, /WailsSessionSecurityPrivate\.disconnectClientSession\(/);
assert.doesNotMatch(antiTamperReportBlock, /reportAndBanPlayer|acknowledgeDurableDetectionReport/);
assert.doesNotMatch(antiTamperReportBlock, /TriggerClientEvent\(\s*'wails:detection-report:ack'/);
assert.doesNotMatch(antiTamperReportBlock, /allowRequest|isKnownDetectionType|isClientDetectionReady/);
const normalReportPersistStart = reportHandler.lastIndexOf("reportAndBanPlayer(");
const normalReportDurableAckStart = reportHandler.lastIndexOf("acknowledgeDurableDetectionReport(src, reportId)");
const normalReportRevisionGateStart = reportHandler.indexOf(
  "if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then",
);
const normalReportTypeGateStart = reportHandler.indexOf(
  "if not alwaysOnReport and reportConfig[detectionType] ~= true then",
);
const normalReportBypassStart = reportHandler.indexOf(
  "if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then",
);
assert.ok(
  normalReportReadyGateStart < detectionRateGateStart
    && detectionRateGateStart < normalReportRevisionGateStart
    && normalReportRevisionGateStart < normalReportTypeGateStart
    && normalReportTypeGateStart < normalReportBypassStart
    && normalReportBypassStart < normalReportPersistStart
    && normalReportPersistStart < normalReportDurableAckStart,
  "normal reports must pass readiness, rate and policy validation before any exemption or persistence",
);
assert.match(
  reportHandler.slice(normalReportBypassStart, normalReportPersistStart),
  /acknowledgeDurableDetectionReport\(src, reportId, detectionType, reason, reportRevision\)[\s\S]*return/,
  "a bypassed admitted report must be acknowledged without entering the ban pipeline",
);
assert.doesNotMatch(reportHandler, /TriggerClientEvent\(\s*'wails:detection-report:ack'/);
assert.match(
  server,
  /local function acknowledgeDurableDetectionReport\(src, reportId, detectionType, reason, reportRevision\)[\s\S]*markReceivedDetectionReportId\(src, reportId\)[\s\S]*TriggerClientEvent\(\s*'wails:detection-report:ack'/,
);
assert.match(reportHandler, /local reportRevision = tonumber\(body\.configRevision\)/);
assert.doesNotMatch(server, /RegisterServerEvent\('wails:reportDetection'\)/);
assert.match(server, /detectionConfigHistoryTtlMs = 120000/);
assert.match(server, /detectionConfigHistoryMax = 32/);
assert.match(server, /function WailsSessionSecurityPrivate\.recordDetectionConfigSnapshot\(config, revision\)/);
assert.match(server, /function WailsSessionSecurityPrivate\.resolveDetectionConfig\(revision, currentConfig\)/);

// The gameplay exemption is a decision made from the authenticated policy snapshot, never from a
// Panel role, a client-supplied state bag, or - since the ACE mechanism proved unreliable on a
// real server - an FXServer grant this resource picked the name of. It exempts only
// policy-admitted gameplay detections; internal protection branches stay ahead of it.
const gameplayBypassHelper = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)",
  "function WailsSessionSecurityPrivate.resolveBoundPlayerTarget",
);
// Membership comes from the snapshot, and from nothing else by default.
assert.match(
  gameplayBypassHelper,
  /local groups = Wails\.RuntimeSettings and Wails\.RuntimeSettings\.BypassGroups/,
  "bypass membership must come from the authenticated policy snapshot",
);
// A disabled group keeps its membership and exempts nobody - that is what makes it safe to
// leave a configured group in place while testing whether it is the cause of something.
assert.match(gameplayBypassHelper, /group\.enabled == true/);
// Scope is checked BEFORE membership. A group that does not cover this detection cannot exempt
// it, so a NoClip-only group must never silence an aimbot report.
{
  const scopeAt = gameplayBypassHelper.indexOf("local covers = group.allDetections == true");
  const memberAt = gameplayBypassHelper.indexOf("bypassListSet(group.identifiers, true)");
  assert.ok(scopeAt > 0 && memberAt > scopeAt, "detection scope must gate membership resolution");
}
// An absent detection type asks the weaker "exempt from anything" question, which the connection
// policy and the moderation notifier want. It must never be able to answer yes for a group that
// exempts nothing at all.
assert.match(
  gameplayBypassHelper,
  /if not covers and detectionType == nil then\s*\n\s*covers = type\(group\.detections\) == 'table' and #group\.detections > 0/,
  "a scopeless group must not answer the exempt-from-anything question",
);
// The optional ACE objects are a per-group opt-in from the panel, tried last. Nothing is
// hardcoded any more: no object name in the source, and still no broad principal.
assert.match(gameplayBypassHelper, /group\.aceObjects\[index\]/);
assert.doesNotMatch(
  server,
  /gameplayBypassAce/,
  "the hardcoded Wails.Bypass ace object must be gone, not merely unused",
);
assert.doesNotMatch(
  gameplayBypassHelper,
  /group\.admin|builtin\.everyone/,
  "the exemption must never resolve through a broad principal of its own accord",
);
assert.doesNotMatch(gameplayBypassHelper, /ownerId|Member|isAdmin|state\[/);
assert.doesNotMatch(antiTamperReportBlock, /hasGameplayBypass/);
assert.equal(
  (server.match(/hasGameplayBypass\(/g) ?? []).length,
  13,
  "exemption checks must stay confined to the helper, moderation notifier, admission policy, two "
    + "report lanes, the legacy gameplay suite, the read-only console diagnostic, the weapon "
    + "inventory arbitration (at report time and again when its deferred decision falls due), "
    + "the held-weapon verdict, the empty-hands (weapon spoof) verdict and the Anti ESP push "
    + "(which decides a player's own view, never an enforcement)",
);
// Anti ESP is a view setting, not a detection: the push asks the exemption question for its own
// scope, ahead of anything else, and a bypassed player must be told `enabled = false` explicitly
// so a live bypass change switches the feature off on a client that already had it on.
{
  const pushAntiEsp = server.slice(server.indexOf("function WailsSessionSecurityPrivate.pushAntiEsp"));
  const body = pushAntiEsp.slice(0, pushAntiEsp.indexOf("\nend\n"));
  assert.match(
    body,
    /Wails\.RuntimeSettings\.AntiESP == true\s*\n\s*and not WailsSessionSecurityPrivate\.hasGameplayBypass\(target, 'AntiESP'\)/,
    "Anti ESP must be off for a player a bypass group covers",
  );
  assert.match(
    body,
    /if not enabled and not sent then return false end/,
    "an unconfigured fleet must never receive an anti_esp frame",
  );
}
// The weapon spoof verdict names its own detection, so a group scoped to AntiWeaponSpawner does not
// exempt a spoofed empty-hands claim and vice versa.
assert.match(
  server,
  /P\.hasGameplayBypass\(src, 'AntiWeaponSpoof'\) or P\.hasClientReportActionWindow\(src, 'AntiWeaponSpoof'\)/,
);
// Every enforcement site must carry the detection type in, or a group scoped to one detection
// silences all of them. The two report lanes are pinned by the ordering assertions above; this
// is the server-authoritative gameplay lane, which resolves it through its own helper.
assert.match(
  server,
  /local function bypassed\(src, detectionType[,)]/,
  "the gameplay lane's bypass helper must take the detection type as its second argument - a"
    + " trailing timer hint is allowed, anything that displaces detectionType is not",
);
assert.match(
  server,
  /if not src or bypassed\(src, detectionType\) or not enabled\(detectionType\) then return false end/,
  "the gameplay lane's ban helper must forward the detection type",
);

const bypassDiagnostic = blockBetween(
  server,
  "WailsSessionSecurityPrivate.printBypassDiagnostic = function()",
  "WailsSessionSecurityPrivate.printCommandHelp = function()",
);
// The verdict an operator reads has to be what enforcement decides, not a second opinion.
assert.match(bypassDiagnostic, /WailsSessionSecurityPrivate\.hasGameplayBypass\(src\)/);
assert.match(
  bypassDiagnostic,
  /WailsSessionSecurityPrivate\.hasGameplayBypass\(src, detectionType\)/,
  "the diagnostic must show the per-detection answer, not only the summary",
);
// It must name a detection that is never exemptible, so the difference is visible rather than
// something an operator has to take on trust.
assert.match(bypassDiagnostic, /'AntiCheatTamper'/);
// Read-only: it may not ban, kick, isolate or grant.
assert.doesNotMatch(
  bypassDiagnostic,
  /reportAndBanPlayer|DropPlayer|grantPlayerAction|SetPlayerRoutingBucket/,
  "the bypass diagnostic must stay read-only",
);
// Identifiers go to the FXServer console only. writeCommandOutput publishes to the Panel live
// console, and these are the values an operator copies into a group.
{
  const publish = bypassDiagnostic.indexOf("writeCommandOutput");
  const identifiers = bypassDiagnostic.indexOf("GetPlayerIdentifiers");
  assert.ok(identifiers >= 0, "the diagnostic must print the identifiers a group would list");
  assert.ok(publish < 0 || identifiers < publish, "identifiers must not reach writeCommandOutput");
  assert.match(
    bypassDiagnostic,
    /not value:match\('\^ip:'\)/,
    "the diagnostic must not print IP identifiers",
  );
}
// Console-only, like every other wails subcommand.
assert.match(server, /RegisterCommand\('wails', function\(source, args\)\s*\n\s*if source ~= 0 then return end/);
const sharedBanPipeline = blockBetween(
  server,
  "local function reportAndBanPlayer",
  "function WailsSessionSecurityPrivate.stageDisconnectedBan(snapshot, detectionType, reason)",
);
assert.doesNotMatch(
  sharedBanPipeline,
  /hasGameplayBypass/,
  "manual, external-resource and internal-protection bans must not be bypassed centrally",
);

const heartbeatReportWitness = blockBetween(
  server,
  "local function handleHeartbeatDetectionReportWitness",
  "local function describeHeartbeatPacketValue(value)",
);
const heartbeatTamperGate = heartbeatReportWitness.indexOf("if detectionType == 'AntiCheatTamper' then");
const heartbeatTypeGate = heartbeatReportWitness.indexOf("or (not alwaysOnReport and reportConfig[detectionType] ~= true)");
const heartbeatBypassGate = heartbeatReportWitness.indexOf("if not alwaysOnReport and WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType) then");
const heartbeatGameplayBan = heartbeatReportWitness.lastIndexOf("reportAndBanPlayer(");
assert.ok(
  heartbeatTamperGate !== -1
    && heartbeatTamperGate < heartbeatTypeGate
    && heartbeatTypeGate < heartbeatBypassGate
    && heartbeatBypassGate < heartbeatGameplayBan,
  "heartbeat witnesses must contain tamper and validate policy before applying gameplay ACE bypass",
);
assert.match(
  heartbeatReportWitness.slice(heartbeatBypassGate, heartbeatGameplayBan),
  /acknowledgeDurableDetectionReport\(src, reportId, detectionType, reasonText, reportRevision\)[\s\S]*return true/,
);

const legacyDetectionSuite = server.slice(server.indexOf(";(function()"));
const fxServerDetectionProtections = blockBetween(
  server,
  "fxServerDetectionProtections = {",
  "fxServerDetectionProtectionRetryScheduled = false,",
);
const expectedFxServerProtectionRules = [
  ["AntiRequestControl", "sv_filterRequestControl", "4"],
  ["AntiRequestControl", "sv_enableNetworkedScriptEntityStates", "false"],
  ["AntiSoundExploits", "sv_enableNetworkedSounds", "false"],
  ["AntiBombVehicles", "sv_enableNetworkedPhoneExplosions", "false"],
  ["AntiRagdollExploit", "game_sanitizeRagdollEvents", "true"],
];
for (const [detection, convar, enabledValue] of expectedFxServerProtectionRules) {
  assert.match(
    fxServerDetectionProtections,
    new RegExp(
      `\\{[^{}]*detection = '${detection}'[^{}]*convar = '${convar}'[^{}]*enabledValue = '${enabledValue}'[^{}]*\\}`,
    ),
    `${convar} must be bound to the authenticated ${detection} switch`,
  );
}
assert.deepEqual(
  [...fxServerDetectionProtections.matchAll(
    /\{\s*detection = '([^']+)',\s*convar = '([^']+)',\s*enabledValue = '([^']+)'/g,
  )].map((match) => match.slice(1)),
  expectedFxServerProtectionRules,
  "the runtime rule table must contain exactly the reviewed detection/convar mappings",
);
assert.match(
  fxServerDetectionProtections,
  /\{[^{}]*convar = 'game_sanitizeRagdollEvents'[^{}]*enabledValue = 'true'[^{}]*defaultValue = 'true'[^{}]*forceWriteWhenEnabled = true[^{}]*\}/,
  "the ragdoll sanitizer must preserve Cfx's secure default and still force server replication",
);
// block_net_game_event is the one FXServer protection that cannot be reconciled: FXServer has
// unblock_net_game_event, but no way to read the current block set back, so an unblock could
// silently remove an admin's own server.cfg block. It therefore lives outside
// fxServerDetectionProtections, which exists precisely to capture, verify and restore.
assert.doesNotMatch(
  fxServerDetectionProtections,
  /block_net_game_event/,
  "a one-way block must not enter the table whose whole contract is restore-on-disable",
);
const blockedNetGameEvents = blockBetween(
  server,
  "blockedNetGameEvents = {",
  "blockedNetGameEventsApplied = {},",
);
assert.deepEqual(
  [...blockedNetGameEvents.matchAll(
    /\{\s*detection = '([^']+)',\s*hash = (\d+),\s*name = '([^']+)'\s*\}/g,
  )].map((match) => match.slice(1)),
  [
    ["AntiRagdollExploit", "935852904", "RAGDOLL_REQUEST_EVENT"],
    ["AntiPickupSpawn", "3002107268", "NETWORK_GIVE_PICKUP_REWARDS_EVENT"],
    ["AntiPickupSpawn", "1167173304", "GIVE_PICKUP_REWARDS_EVENT"],
    ["AntiNetEventAbuse", "1537535389", "PLAYER_TAUNT_EVENT"],
    ["AntiNetEventAbuse", "2639765290", "NETWORK_PLAY_AIRDEFENSE_FIRE_EVENT"],
    ["AntiNetEventAbuse", "1992295566", "BLOCK_WEAPON_SELECTION"],
    ["AntiNetEventAbuse", "2654380799", "NETWORK_SPECIAL_FIRE_EQUIPPED_WEAPON"],
    ["AntiPedTaskHijack", "3746913983", "GIVE_PED_SEQUENCE_TASK_EVENT"],
  ],
  "every blocked net game event must stay bound to exactly the reviewed detection switch",
);
// Builds 16276-16562 take the hash, not the name. A wrong hash blocks nothing and says nothing,
// so derive it from the name instead of trusting the literal.
{
  const joaat = (text) => {
    let hash = 0;
    for (const byte of Buffer.from(text)) {
      hash = (hash + byte) >>> 0;
      hash = (hash + (hash << 10)) >>> 0;
      hash = (hash ^ (hash >>> 6)) >>> 0;
    }
    hash = (hash + (hash << 3)) >>> 0;
    hash = (hash ^ (hash >>> 11)) >>> 0;
    return (hash + (hash << 15)) >>> 0;
  };
  for (const [, hash, name] of blockedNetGameEvents.matchAll(
    /hash = (\d+),\s*name = '([^']+)'/g,
  )) {
    assert.equal(String(joaat(name)), hash, `${name} must carry its own joaat hash for pre-16563 builds`);
  }
}
// Wails never issues the unblock: it cannot see whether server.cfg blocks the same event.
assert.doesNotMatch(server, /['"]unblock_net_game_event/, "an unblock would silently drop an admin's own block");
const blockedNetGameEventApply = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.applyBlockedNetGameEvents(configuration)",
  "function WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines()",
);
assert.match(
  blockedNetGameEventApply,
  /local wanted = configuration\[rule\.detection\] == true/,
  "nothing may be blocked without an authenticated policy asking for it",
);
assert.match(
  blockedNetGameEventApply,
  /if wanted and not applied then[\s\S]*blockedNetGameEventsApplied\[rule\.name\] = true/,
  "each event may be issued at most once per boot",
);
// The command does not exist before 16276 and changed its argument form at 16563. Getting either
// wrong means the block silently never happens, which is the failure mode with no symptom.
assert.match(blockedNetGameEventApply, /build < 16276 then return end/);
assert.match(blockedNetGameEventApply, /local useNames = build >= 16563/);
assert.match(
  blockedNetGameEventApply,
  /local token = useNames and rule\.name or tostring\(rule\.hash\)/,
);
assert.doesNotMatch(
  blockedNetGameEventApply,
  /lockProtectionGate|protectionHardLockReason|fxServerDetectionProtectionsReady/,
  "an unverifiable one-way layer cannot fail closed meaningfully, so it must not gate admission",
);
const fxServerProtectionReconcile = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections(configuration, allowRetry)",
  "function WailsSessionSecurityPrivate.scheduleFxServerDetectionProtectionRetry()",
);
const fxServerProtectionFunctions = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.readFxServerDetectionProtection(rule)",
  "function WailsSessionSecurityPrivate.enableFxServerNetworkEventObservation()",
);
assert.match(fxServerProtectionReconcile, /configuration\[rule\.detection\] == true/);
assert.match(fxServerProtectionFunctions, /missingMarker = '__wails_unset__:' \.\. rule\.convar/);
assert.match(fxServerProtectionFunctions, /rule\.baselineKnown = ok == true/);
assert.match(
  fxServerProtectionReconcile,
  /shouldProtect and rule\.managed ~= true and readOk[\s\S]*?rule\.baselineValue = currentValue/,
  "every unmanaged re-acquisition must adopt the current administrator value as its restore baseline",
);
assert.match(fxServerProtectionReconcile, /elseif rule\.managed == true/);
assert.match(fxServerProtectionFunctions, /actualValue == value/);
assert.match(fxServerProtectionFunctions, /for attempt = 1, 3 do/);
assert.match(fxServerProtectionFunctions, /lock\('FXServer detection protection could not be applied consistently', true\)/);
assert.match(fxServerProtectionReconcile, /fxServerDetectionProtectionsReady = allApplied/);
assert.match(
  fxServerProtectionFunctions,
  /if workerOk and applied == true then[\s\S]*?fxServerDetectionProtectionRetryScheduled = false[\s\S]*?openProtectionGate/,
  "a verified retry must clear pending state and retry opening the admission gate",
);
assert.match(
  fxServerProtectionFunctions,
  /function WailsSessionSecurityPrivate\.restoreFxServerDetectionProtectionBaselines\(\)[\s\S]*for _ = 1, 3 do[\s\S]*reconcileFxServerDetectionProtections\(\{\}, false\)/,
);
assert.match(
  server,
  /detectionConfig = snapshot\.configuration[\s\S]*Wails\.RuntimeSettings = snapshot\.runtimeSettings[\s\S]*WailsSessionSecurityPrivate\.reconcileFxServerDetectionProtections\(detectionConfig\)/,
  "engine protections must change only when an authenticated policy snapshot commits",
);
assert.match(
  server,
  /AddEventHandler\('onResourceStop'[\s\S]*restoreFxServerDetectionProtectionBaselines\(\)/,
  "Wails-owned engine protections must restore the pre-resource baseline on stop",
);
const protectionVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(protectionVm);
const protectionVector = `
  local values = {}
  local writes = {}
  local failNext = {}
  local failReadNext = {}
  local failReadAfterWrite = {}
  local noOpNext = {}
  local noOpAlways = {}
  local pendingRetry = nil
  local locks = 0
  local gateOpenAttempts = 0
  local function GetConvar(name, fallback)
    if failReadNext[name] == true then
      failReadNext[name] = nil
      error("simulated read failure")
    end
    return values[name] == nil and fallback or values[name]
  end
  local function write(name, value, replicated)
    if failNext[name] == true then
      failNext[name] = nil
      error("simulated setter failure")
    end
    writes[#writes + 1] = { name = name, value = value, replicated = replicated == true }
    if noOpAlways[name] == true then return end
    if noOpNext[name] == true then
      noOpNext[name] = nil
      return
    end
    values[name] = value
    if failReadAfterWrite[name] == true then
      failReadAfterWrite[name] = nil
      failReadNext[name] = true
    end
  end
  local function SetConvar(name, value) write(name, value, false) end
  local function SetConvarReplicated(name, value) write(name, value, true) end
  local function CreateThread(callback) pendingRetry = callback end
  local function Wait() end
  local normalCreateThread = CreateThread
  local normalWait = Wait
  local function print() end
  local WailsSessionSecurityPrivate = {
    ${fxServerDetectionProtections}
  }
  WailsSessionSecurityPrivate.lockProtectionGate = function(reason, hard)
    assert(type(reason) == "string" and hard == true)
    locks = locks + 1
  end
  WailsSessionSecurityPrivate.openProtectionGate = function()
    gateOpenAttempts = gateOpenAttempts + 1
  end
  ${fxServerProtectionFunctions}

  local function reset()
    values = {
      sv_filterRequestControl = "1",
      sv_enableNetworkedScriptEntityStates = "true",
      sv_enableNetworkedSounds = "true",
      -- Deliberately non-default so the AntiBombVehicles mapping has an observable write.
      sv_enableNetworkedPhoneExplosions = "true",
      -- game_sanitizeRagdollEvents is deliberately absent: the effective client default is true,
      -- but enabling the detection must still create a replicated server-side value.
    }
    writes = {}
    failNext = {}
    failReadNext = {}
    failReadAfterWrite = {}
    noOpNext = {}
    noOpAlways = {}
    pendingRetry = nil
    locks = 0
    gateOpenAttempts = 0
    CreateThread = normalCreateThread
    Wait = normalWait
    WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled = false
    WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryConfiguration = {}
    WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady = true
    WailsSessionSecurityPrivate.captureFxServerDetectionProtectionBaselines()
  end

  -- Each switch is exercised alone so a swapped/misbound rule cannot hide behind the final state
  -- produced by enabling every detection at once.
  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiRequestControl = true }))
  assert(#writes == 2)
  assert(writes[1].name == "sv_filterRequestControl")
  assert(writes[2].name == "sv_enableNetworkedScriptEntityStates")

  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  assert(#writes == 1 and writes[1].name == "sv_enableNetworkedSounds")

  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiBombVehicles = true }))
  assert(#writes == 1 and writes[1].name == "sv_enableNetworkedPhoneExplosions")

  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiRagdollExploit = true }))
  assert(#writes == 1 and writes[1].name == "game_sanitizeRagdollEvents")
  assert(writes[1].replicated == true and values.game_sanitizeRagdollEvents == "true")

  reset()
  WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({})
  assert(#writes == 0)
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({
    AntiRequestControl = true,
    AntiSoundExploits = true,
    AntiBombVehicles = true,
    AntiRagdollExploit = true,
  }))
  assert(values.sv_filterRequestControl == "4")
  assert(values.sv_enableNetworkedScriptEntityStates == "false")
  assert(values.sv_enableNetworkedSounds == "false")
  assert(values.sv_enableNetworkedPhoneExplosions == "false")
  assert(values.game_sanitizeRagdollEvents == "true")
  assert(#writes == 5)
  assert(writes[5].replicated == true)

  -- An administrator changing a Wails-owned value wins; disabling the toggle must not overwrite it.
  values.sv_filterRequestControl = "2"
  failNext.sv_enableNetworkedSounds = true
  assert(not WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}))
  assert(values.sv_filterRequestControl == "2")
  assert(values.sv_enableNetworkedScriptEntityStates == "true")
  assert(values.sv_enableNetworkedSounds == "false")
  assert(values.sv_enableNetworkedPhoneExplosions == "true")
  assert(values.game_sanitizeRagdollEvents == "true")
  assert(#writes == 7)
  assert(type(pendingRetry) == "function")
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == false)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled == true)
  pendingRetry()
  assert(values.sv_enableNetworkedSounds == "true")
  assert(#writes == 8)
  assert(locks == 0)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == true)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled == false)
  assert(gateOpenAttempts == 1)

  -- A later enable takes ownership again from the administrator's current value. That value is
  -- the new restore baseline; the stale resource-start value must never overwrite it.
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiRequestControl = true }))
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[1].baselineValue == "2")
  assert(values.sv_filterRequestControl == "4")
  assert(values.sv_enableNetworkedScriptEntityStates == "false")
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}))
  assert(values.sv_filterRequestControl == "2")
  assert(values.sv_enableNetworkedScriptEntityStates == "true")

  -- If an unmanaged administrator value already equals the protection target, Wails neither
  -- writes nor claims it, and disabling the policy leaves it exactly as-is.
  reset()
  values.sv_filterRequestControl = "4"
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiRequestControl = true }))
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[1].baselineValue == "4")
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[1].managed == false)
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}))
  assert(values.sv_filterRequestControl == "4")

  -- A non-throwing setter no-op is still a failure because production reads the value back. The
  -- bounded worker retries it and repairs the effective engine state.
  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  noOpNext.sv_enableNetworkedSounds = true
  assert(not WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}))
  assert(values.sv_enableNetworkedSounds == "false")
  assert(type(pendingRetry) == "function")
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == false)
  pendingRetry()
  assert(values.sv_enableNetworkedSounds == "true")
  assert(locks == 0)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == true)
  assert(gateOpenAttempts == 1)

  -- The setter may succeed while only its immediate verification read fails. Ownership must
  -- survive that split outcome so a later disable still restores the original baseline.
  reset()
  failReadAfterWrite.sv_enableNetworkedSounds = true
  assert(not WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  assert(values.sv_enableNetworkedSounds == "false")
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[3].managed == true)
  assert(type(pendingRetry) == "function")
  pendingRetry()
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[3].managed == true)
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}))
  assert(values.sv_enableNetworkedSounds == "true")

  -- Resource stop cannot yield, so it performs bounded synchronous restore attempts. Both an
  -- ignored setter call and a transient read failure must be repaired before a resource restart.
  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  noOpNext.sv_enableNetworkedSounds = true
  assert(WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines())
  assert(values.sv_enableNetworkedSounds == "true")

  reset()
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  failReadNext.sv_enableNetworkedSounds = true
  assert(WailsSessionSecurityPrivate.restoreFxServerDetectionProtectionBaselines())
  assert(values.sv_enableNetworkedSounds == "true")

  -- A failed startup read stays unknown. The first successful read becomes the real baseline and
  -- is what Wails restores, rather than an invented default.
  reset()
  failReadNext.sv_filterRequestControl = true
  WailsSessionSecurityPrivate.captureFxServerDetectionProtectionBaselines()
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[1].baselineKnown == false)
  values.sv_filterRequestControl = "2"
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiRequestControl = true }))
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtections[1].baselineValue == "2")
  assert(WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({}))
  assert(values.sv_filterRequestControl == "2")

  -- Permanent write failure must not leave the authenticated policy appearing healthy forever.
  reset()
  noOpAlways.sv_enableNetworkedSounds = true
  assert(not WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  assert(type(pendingRetry) == "function")
  pendingRetry()
  assert(locks == 1)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled == false)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == false)
  assert(gateOpenAttempts == 0)

  -- Failure to start the worker, or a crash inside it, follows the same fail-closed outcome.
  reset()
  CreateThread = function() error("simulated worker start failure") end
  noOpAlways.sv_enableNetworkedSounds = true
  assert(not WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  assert(locks == 1)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled == false)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == false)
  assert(gateOpenAttempts == 0)

  reset()
  noOpAlways.sv_enableNetworkedSounds = true
  assert(not WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections({ AntiSoundExploits = true }))
  assert(type(pendingRetry) == "function")
  Wait = function() error("simulated worker crash") end
  pendingRetry()
  assert(locks == 1)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionRetryScheduled == false)
  assert(WailsSessionSecurityPrivate.fxServerDetectionProtectionsReady == false)
  assert(gateOpenAttempts == 0)
  return true
`;
assert.equal(lauxlib.luaL_loadstring(protectionVm, to_luastring(protectionVector)), lua.LUA_OK);
assert.equal(lua.lua_pcall(protectionVm, 0, 1, 0), lua.LUA_OK);
assert.equal(lua.lua_toboolean(protectionVm, -1), true);
lua.lua_close(protectionVm);
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.enableFxServerNetworkEventObservation\(\)[\s\S]*SetConvar\('sv_experimentalNetGameEventHandler', 'true'\)/,
  "FXServer event observation must remain available for the Lua-side evidence handlers",
);
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.antiBackdoorEnabled\(\)[\s\S]*authConfigurationReady == true[\s\S]*EnableAntiBackdoors == true/,
  "anti-backdoor interception must require an authenticated exact-true setting",
);
assert.doesNotMatch(server, /RuntimeSettings\.BanIpAddress ~= false/);
assert.doesNotMatch(server, /RuntimeSettings\.EnableBans == false/);
assert.match(server, /RuntimeSettings\.BanIpAddress == true/);
assert.match(server, /RuntimeSettings\.EnableBans ~= true/);
assert.match(
  server,
  /CheckInstalledConvarAccess[\s\S]*not WailsSessionSecurityPrivate\.antiBackdoorEnabled\(\)/,
);
assert.match(
  server,
  /CheckInstalledHttpRequest[\s\S]*not WailsSessionSecurityPrivate\.antiBackdoorEnabled\(\)/,
);
assert.match(
  legacyDetectionSuite,
  /local function ban\(src, detectionType, reason\)[\s\S]*if not src or bypassed\(src, detectionType\) or not enabled\(detectionType\) then return false end/,
);
assert.match(
  legacyDetectionSuite,
  /local function bypassed\(src, detectionType[,)][\s\S]*type\(detectionType\) ~= 'string'[\s\S]*hasGameplayBypass\(src, detectionType\)/,
);
assert.match(
  legacyDetectionSuite,
  /local bypassScopeCache = \{\}[\s\S]*local revision = WailsSessionSecurityPrivate\.gameplayBypassPolicyGeneration[\s\S]*local fresh = cached ~= nil\s+and cached\.revision == revision\s+and cached\.connectionEpoch == connectionEpoch\s+and \(cached\.freshAt == now\s+or WailsSessionSecurityPrivate\.timerElapsed\(now, cached\.checkedAt\) <= BYPASS_SCOPE_CACHE_TTL_MS\)[\s\S]*if not fresh then[\s\S]*cached = \{/,
  "hot detection paths must not resolve identifiers and bypass groups again on every event",
);
assert.match(
  server,
  /Wails\.RuntimeSettings = snapshot\.runtimeSettings[\s\S]*gameplayBypassPolicyGeneration =\s*WailsSessionSecurityPrivate\.gameplayBypassPolicyGeneration \+ 1/,
  "every accepted policy replacement must immediately invalidate cached bypass scopes",
);
const bypassedFunction = blockBetween(
  legacyDetectionSuite,
  "local function bypassed(src, detectionType, nowHint)",
  "local function activeFor(src, detectionType, nowHint)",
);
const bypassCacheVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(bypassCacheVm);
// Owner decision 2026-10-05: 5s. Policy revision and connection epoch still invalidate at once;
// the TTL only bounds how late a runtime ACE-object change is noticed.
assert.match(legacyDetectionSuite, /local BYPASS_SCOPE_CACHE_TTL_MS = 5000\n/);
const bypassCacheVector = `
  local BYPASS_SCOPE_CACHE_TTL_MS = 5000
  local now = 100
  local currentBypass = false
  local bypassResolutions = 0
  local bypassScopeCache = {}
  local WailsSessionSecurityPrivate = {
    gameplayBypassPolicyGeneration = 0,
    connectionEpochs = { [7] = 1 },
    timerElapsed = function(current, previous) return current - previous end,
    bypassGroupsUseAce = function() return true end,
    hasGameplayBypass = function(src, detectionType)
      assert(src == 7 and detectionType == "NoClip")
      bypassResolutions = bypassResolutions + 1
      return currentBypass
    end,
  }
  local function GetGameTimer() return now end
  function GetPlayerName(src) return src == 7 and "tester" or nil end
  local function validPlayer(src)
    src = tonumber(src)
    return src and src > 0 and GetPlayerName(src) ~= nil and src or nil
  end
  ${bypassedFunction}

  assert(not bypassed(7, "NoClip"))
  currentBypass = true
  assert(not bypassed(7, "NoClip"))
  assert(bypassResolutions == 1)
  WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration = 1
  assert(bypassed(7, "NoClip"))
  assert(bypassResolutions == 2)
  -- Age: still cached at exactly the TTL, re-resolved one millisecond later.
  currentBypass = false
  now = 100 + 5000
  assert(bypassed(7, "NoClip"))
  assert(bypassResolutions == 2)
  now = 100 + 5001
  assert(not bypassed(7, "NoClip"))
  assert(bypassResolutions == 3)
  -- A reconnect (new epoch) never inherits the old answer, whatever its age.
  currentBypass = true
  WailsSessionSecurityPrivate.connectionEpochs[7] = 2
  assert(bypassed(7, "NoClip"))
  assert(bypassResolutions == 4)
  return true
`;
assert.equal(lauxlib.luaL_loadstring(bypassCacheVm, to_luastring(bypassCacheVector)), lua.LUA_OK);
assert.equal(lua.lua_pcall(bypassCacheVm, 0, 1, 0), lua.LUA_OK);
assert.equal(lua.lua_toboolean(bypassCacheVm, -1), true);
lua.lua_close(bypassCacheVm);
assert.doesNotMatch(
  legacyDetectionSuite,
  /bypassed\(\s*(?:src|sender|target)\s*\)/,
  "a detection path must never treat an exemption for any unrelated scope as a global bypass",
);
assert.match(legacyDetectionSuite, /local ped = src and GetPlayerPed\(src\) or 0/);
for (const detection of ["AntiSpoofedBullets", "Teleport", "SpeedHack", "NoClip"]) {
  assert.match(
    legacyDetectionSuite,
    // The trailing `[,)]` allows the optional timer hint these call sites pass through; what is
    // pinned is that each detection names its OWN scope, not the argument count.
    new RegExp(`activeFor\\(src, '${detection}'[,)]`),
    `${detection} server sampling must use its own exemption scope`,
  );
}
assert.match(
  legacyDetectionSuite,
  /AddEventHandler\('fireEvent'[\s\S]*not bypassed\(sender, 'CancelAllFires'\)[\s\S]*CancelEvent\(\)/,
);
for (const [blockStart, detection] of [
  ["AddEventHandler('clearPedTasksEvent'", "AntiClearTasks"],
  ["local function handleRemoveWeapon", "AntiRemoveWeapons"],
  ["AddEventHandler('startNetworkSyncedSceneEvent'", "AntiRequestControl"],
  ["local function handleSoundExploit", "AntiSoundExploits"],
  ["local function handleBombVehicle", "AntiBombVehicles"],
  ["local function handleRagdollExploit", "AntiRagdollExploit"],
  ["local function handleEntityStateChange", "AntiRequestControl"],
  ["local function checkChatCrashPayload", "ChatCrashPayload"],
  ["AddEventHandler('fireEvent'", "AntiBurnPlayer"],
  ["AddEventHandler('givePedScriptedTaskEvent'", "AntiPedTaskHijack"],
  ["AddEventHandler('vehicleComponentControlEvent'", "AntiForeignNetEvents"],
  ["local function handleForeignSyncedSceneControl", "AntiForeignNetEvents"],
]) {
  assert.match(
    legacyDetectionSuite.slice(legacyDetectionSuite.indexOf(blockStart)),
    new RegExp(`activeFor\\(sender, '${detection}'\\)[\\s\\S]*?CancelEvent\\(\\)`),
    `${blockStart} must check the exact ${detection} scope before cancellation`,
  );
}
// AntiBurnPlayer deliberately differs from its clearPedTasksEvent/giveWeaponEvent siblings: those
// ban on the first foreign-ped hit because their attribution is certain, but FIRE_EVENT's payload
// field name is reconstructed from community reverse-engineering (AGENTS.md Regel Nr. 3), so a
// strike series - not an instant ban - absorbs that uncertainty. Pin the series, not the instant
// pattern, so a future edit cannot silently tighten this back to a first-hit ban.
assert.match(
  legacyDetectionSuite.slice(legacyDetectionSuite.indexOf("AddEventHandler('fireEvent'")),
  /foreignPlayerPed\(sender, fire\.entityGlobalId\)[\s\S]*?strikeState\(burnPlayerStrikes, sender, 'burn', 3, 15000\)/,
  "AntiBurnPlayer must require a 3-strike series via foreignPlayerPed + strikeState, not an instant ban",
);
// Per-source strike state must not outlive the session: a reused server id would inherit it.
{
  const clearPlayerStateBody = legacyDetectionSuite.slice(
    legacyDetectionSuite.indexOf("local function clearPlayerState(src)"),
    legacyDetectionSuite.indexOf("local function strikeState("),
  );
  for (const table of ["burnPlayerStrikes", "foreignEntityEventStrikes"]) {
    assert.match(clearPlayerStateBody, new RegExp(`${table}\\[src\\] = nil`), `${table} must be cleared on drop`);
  }
}
// givePedScriptedTaskEvent: a foreign PLAYER ped is judged on attribution alone (player peds never
// migrate), NPCs only on aggression tasks across distinct peds. Pin the shape and the relation,
// not the numbers: a ban must never need fewer NPC samples than player samples.
{
  const taskHandler = legacyDetectionSuite.slice(
    legacyDetectionSuite.indexOf("AddEventHandler('givePedScriptedTaskEvent'"),
    legacyDetectionSuite.indexOf("AddEventHandler('vehicleComponentControlEvent'"),
  );
  assert.match(
    taskHandler,
    /foreignPlayerPed\(sender, data\.entityNetId\)[\s\S]*?CancelEvent\(\)[\s\S]*?strikeState\([\s\S]*?'player-task', limits\.playerStrikes/,
    "a task on a foreign player ped must cancel and ban only through a strike series",
  );
  assert.match(
    taskHandler,
    /aggressionTasks\[tonumber\(data\.taskId\)\] ~= true then return end[\s\S]*npcOwner <= 0 or npcOwner == sender then return end[\s\S]*CancelEvent\(\)/,
    "the NPC lane must fail open on non-aggression tasks, unknown and own NPCs",
  );
  assert.match(taskHandler, /if not window\.peds\[netId\] then/, "NPC sweeps must count distinct peds, not re-tasks");
  const limitsBlock = legacyDetectionSuite.slice(
    legacyDetectionSuite.indexOf("local pedTaskHijackLimits = {"),
    legacyDetectionSuite.indexOf("aggressionTasks = {"),
  );
  const player = Number(limitsBlock.match(/playerStrikes = (\d+)/)[1]);
  const npc = Number(limitsBlock.match(/npcDistinctPedsForBan = (\d+)/)[1]);
  assert.ok(npc > player, "an NPC sweep ban must require more evidence than the unambiguous player-ped lane");
}
// The vehicle lane judges the requester, never pedInSeat (the ped being jacked is legitimately foreign).
assert.match(
  legacyDetectionSuite.slice(legacyDetectionSuite.indexOf("AddEventHandler('vehicleComponentControlEvent'")),
  /foreignPlayerPed\(sender, data\.pedGlobalId\)[\s\S]*?strikeState\(foreignEntityEventStrikes, sender, 'vehicle-component', 3, 10000\)/,
);
assert.doesNotMatch(
  legacyDetectionSuite.slice(
    legacyDetectionSuite.indexOf("AddEventHandler('vehicleComponentControlEvent'"),
    legacyDetectionSuite.indexOf("AddEventHandler('giveWeaponEvent'"),
  ),
  /pedInSeat/,
);
// Synced-scene ownership is derived from client code, not a live capture: prevention only.
{
  const sceneHandler = legacyDetectionSuite.slice(
    legacyDetectionSuite.indexOf("local function handleForeignSyncedSceneControl"),
    legacyDetectionSuite.indexOf("local function handleSoundExploit"),
  );
  assert.match(sceneHandler, /validPlayer\(math\.floor\(sceneId \/ 64\) \+ 1\)/);
  assert.doesNotMatch(sceneHandler, /\bban\(/, "the synced-scene lane must never ban");
}
assert.match(legacyDetectionSuite, /target and target ~= sender[\s\S]*activeFor\(target, 'Anti-Invincible V2'\)/);
assert.match(
  legacyDetectionSuite,
  /local senderDamageAggregateCounted = antiKillActive or antiSuperPunchActive[\s\S]*if senderDamageAggregateCounted[\s\S]*aggregateRateExceeded\(sender, 'damage', 300\)/,
  "sender-side damage lanes must record whether this event already entered the global aggregate",
);
assert.match(
  legacyDetectionSuite,
  /activeFor\(target, 'Anti-Invincible V2'\)[\s\S]*aggregateRateExceeded\(\s*sender,\s*'damage:invincible',\s*300,\s*not senderDamageAggregateCounted\s*\)[\s\S]*local before = GetEntityHealth/,
  "Anti-Invincible V2 must keep its async thread budget behind the target-specific scope",
);
const aggregateRateFunction = blockBetween(
  legacyDetectionSuite,
  "local function aggregateRateExceeded(src, family, familyLimit, includeGlobalTotal)",
  "local function clearPlayerState(src)",
);
const aggregateRateVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(aggregateRateVm);
const aggregateRateVector = `
  local now = 100
  local aggregateRateWindows = {}
  local function GetGameTimer() return now end
  local function validPlayer(src) return tonumber(src) == 7 and 7 or nil end
  local function logPlayerWarn() end
  ${aggregateRateFunction}

  -- A sender-side damage lane counted the event first; the target-scoped family must not count
  -- that same event in the global total a second time.
  assert(not aggregateRateExceeded(7, "damage", 300))
  assert(not aggregateRateExceeded(7, "damage:invincible", 300, false))
  assert(aggregateRateWindows[7].total == 1)
  assert(aggregateRateWindows[7].families.damage == 1)
  assert(aggregateRateWindows[7].families["damage:invincible"] == 1)

  -- With only Anti-Invincible active, its family owns the one global count itself.
  aggregateRateWindows = {}
  assert(not aggregateRateExceeded(7, "damage:invincible", 300, true))
  assert(aggregateRateWindows[7].total == 1)
  assert(aggregateRateWindows[7].families["damage:invincible"] == 1)
  return true
`;
assert.equal(lauxlib.luaL_loadstring(aggregateRateVm, to_luastring(aggregateRateVector)), lua.LUA_OK);
assert.equal(lua.lua_pcall(aggregateRateVm, 0, 1, 0), lua.LUA_OK);
assert.equal(lua.lua_toboolean(aggregateRateVm, -1), true);
lua.lua_close(aggregateRateVm);
assert.match(legacyDetectionSuite, /snapshot and snapshot\.suspiciousDropBypass ~= true/);
const requestControlBlock = blockBetween(
  legacyDetectionSuite,
  "AddEventHandler('startNetworkSyncedSceneEvent'",
  "local function handleSoundExploit",
);
assert.match(
  requestControlBlock,
  /type\(pedEntities\) ~= 'table' or #pedEntities ~= 1 then return end/,
  "only the single-ped scene shape used by the reference signature is attributable",
);
assert.ok(
  requestControlBlock.indexOf("#pedEntities ~= 1 then return end")
    < requestControlBlock.indexOf("aggregateRateExceeded(sender, 'control-request'"),
  "multi-ped scenes must be ignored before they can consume the AntiRequestControl aggregate budget",
);
assert.match(
  requestControlBlock,
  /local entityType = GetEntityType\(entity\)[\s\S]*entityType ~= 1 and entityType ~= 2 then return end/,
  "foreign request-control prevention must remain limited to peds and vehicles",
);
const foreignRequestControlBlock = requestControlBlock.slice(
  requestControlBlock.indexOf("local objectId = tonumber(firstPed.objectId)"),
);
assert.ok(
  foreignRequestControlBlock.indexOf("exceedsRate(sender, 'request-control', 3, 5000)")
    < foreignRequestControlBlock.indexOf("CancelEvent()"),
  "foreign-entity scene cancellation must retain the repeated-evidence threshold",
);
assert.doesNotMatch(
  foreignRequestControlBlock,
  /ban\(sender, 'AntiRequestControl'/,
  "migrating current network ownership alone must never produce a permanent AntiRequestControl ban",
);
assert.match(
  foreignRequestControlBlock,
  /exceedsRate\(sender, 'request-control', 3, 5000\)[\s\S]*?CancelEvent\(\)[\s\S]*?logPlayerDev\([\s\S]*?return/,
  "repeated foreign-owner scenes remain cancel-and-diagnose prevention only",
);

function requestControlOwnershipDecision({
  sameOwner = false,
  entityType = 1,
  occurrence = 1,
}) {
  if (sameOwner || (entityType !== 1 && entityType !== 2)) return { cancelled: false, bans: 0 };
  if (occurrence < 3) return { cancelled: false, bans: 0 };
  return { cancelled: true, bans: 0 };
}
assert.deepEqual(
  requestControlOwnershipDecision({ entityType: 1, occurrence: 3 }),
  { cancelled: true, bans: 0 },
  "the third foreign ped scene is prevented without banning",
);
assert.deepEqual(
  requestControlOwnershipDecision({ entityType: 2, occurrence: 4 }),
  { cancelled: true, bans: 0 },
  "later foreign vehicle scenes remain prevention-only",
);
assert.deepEqual(
  requestControlOwnershipDecision({ sameOwner: true, occurrence: 9 }),
  { cancelled: false, bans: 0 },
  "the sender's own entity never enters foreign-owner prevention",
);
assert.deepEqual(
  requestControlOwnershipDecision({ entityType: 3, occurrence: 9 }),
  { cancelled: false, bans: 0 },
  "objects do not enter the foreign ped/vehicle ownership lane",
);

// An invited dashboard member must never turn a normal permission into control of the FXServer or
// mint a stronger member role. Both operations are owner/platform-admin-only trust boundaries.
assert.match(licenseAccess, /export async function getLicenseForOwnerOrPlatformAdmin\(/);
assert.match(licenseAccess, /export async function getLicenseForExplicitPlatformAdminMembership\(/);
assert.match(consoleRoute, /getLicenseForOwnerOrPlatformAdmin\(req\.params\.id, req\.user!\)/);
assert.doesNotMatch(consoleRoute, /getLicenseForPermission\(req\.params\.id, req\.user!, "RUN_COMMANDS"\)/);
assert.match(membersRoute, /const PERMISSION_VALUES = \["ALL", "MANAGE_BANS", "PLAYERS_LOOKUP", "VIEW_LOGS", "CONFIGURATION", "INGAME_PANEL"\] as const/);
assert.doesNotMatch(membersRoute, /getLicenseForPermission\(/);
assert.match(membersRoute, /getLicenseForOwnerOrPlatformAdmin\(/);
assert.match(membersRoute, /getLicenseForExplicitPlatformAdminMembership\(/);
const sharedPermissionType = sharedTypes.match(/export type Permission = ([^;]+);/)?.[1] ?? "";
const databasePermissionEnum = blockBetween(databaseSchema, "enum Permission {", "model Member {");
const adminPermissionOptions = blockBetween(adminsPage, "const PERMISSION_OPTIONS", "const DELEGATABLE_PERMISSIONS");
assert.doesNotMatch(sharedPermissionType, /BYPASS/);
assert.doesNotMatch(databasePermissionEnum, /^\s*BYPASS\s*$/m);
assert.doesNotMatch(adminPermissionOptions, /value:\s*["']BYPASS["']/);
// The in-game admin menu takes its rights from the Panel (INGAME_PANEL), not from the ACE that was
// once reserved for it: a runtime ACE check proved unreliable for the bypass, and ALL must not open it.
assert.match(todos, /`INGAME_PANEL`/);
assert.match(sharedTypes, /if \(permission === "INGAME_PANEL"\) return permissions\.includes\("INGAME_PANEL"\);/);
assert.doesNotMatch(server, /Wails\.MenuPerms/);
assert.doesNotMatch(client, /Wails\.MenuPerms/);

// Public operational documentation must track the actual install and authorization contracts.
// These are deliberately source-level assertions: a stale command or over-broad bypass statement
// is an operational/security defect even when the application still compiles.
assert.match(publicNav, /href: "\/docs", label: text\.docs/);
assert.match(appSidebar, /title: "Docs", url: "\/docs"/);
assert.match(commandPalette, /go\("\/docs"\)/);
assert.match(
  docsPage,
  /add_ace resource\.Wails command allow\nadd_unsafe_child_process_permission \"Wails\"\nadd_unsafe_worker_permission \"Wails\"\n\nensure Wails/,
);
// Derived from the resource's own help output rather than restated here. A restated list goes
// stale silently, which is how `wails bypass` shipped undocumented: it was added to the resource
// and to the help text, and the page simply never learned about it.
{
  const helpBlock = server.slice(
    server.indexOf("WailsSessionSecurityPrivate.printCommandHelp = function()"),
    server.indexOf("WailsSessionSecurityPrivate.manualBanReasonPreview"),
  );
  const commands = [...helpBlock.matchAll(/'(wails [^']+)'/g)].map((match) => match[1]);
  assert.ok(commands.length >= 6, "could not read the resource's own command help");
  for (const command of commands) {
    assert.ok(docsPage.includes(command), `documentation is missing command: ${command}`);
  }
}
// The gameplay exemption moved out of FXServer ACE and into the Panel, so the page must not send
// anybody back to an add_ace line that no longer does anything. It did exactly that until
// 2026-09-01, which is a documentation defect with an operational cost: a customer follows it,
// configures something inert, and concludes the anticheat is broken.
assert.doesNotMatch(
  docsPage,
  /Wails\.Bypass/,
  "the docs must not document the removed bypass ACE",
);
assert.doesNotMatch(
  docsPage,
  /Wails\.MenuPerms/,
  "the docs must not document an ACE the resource never mentions",
);
// What replaced it, and the two claims that carry security weight: an exemption is scoped to the
// detections you pick, and self-protection still applies to an exempt player.
assert.match(docsPage, /Detection bypass/);
assert.match(docsPage, /Self-protection always runs/);
assert.match(
  docsPage,
  /giving somebody dashboard access never changes what the anticheat does to them/,
  "the docs must keep dashboard roles and in-game exemptions separate",
);
// Owner rule (2026-10-07): customer-visible text never explains HOW Wails protects itself or detects.
// This used to demand that the docs NAME the always-on protections (anti-tamper, heartbeat, transport);
// that list is exactly what a bypass author wants, so the page now says only that self-protection
// always runs, and this pin keeps the internals out. The same goes for the sentences about the
// policy snapshot, the callsite fingerprint and the forgeability of client-side weapon attribution.
for (const internal of [
  /Anti-tamper/i, /heartbeat/i, /transport/i, /policy revision/i, /callsite/i, /source hashes/i,
  /forgery/i, /capability probe/i, /protection gate/i, /dispatch lease/i, /for three seconds/i,
]) {
  assert.doesNotMatch(
    docsPage,
    internal,
    `the docs must not explain protection internals: ${internal}`,
  );
}
// Every add_ace the docs show has to be one Wails actually honours. This is the pin that would
// have caught the page telling customers to grant a bypass ACE that had been removed - and the
// failure mode it guards against is worse than a typo, because the reader configures something
// inert and concludes the anticheat is broken.
{
  const documentedAces = docsPage
    .split("\n")
    .filter((line) => line.includes("add_ace "))
    .map((line) => line.slice(line.indexOf("add_ace ")))
    .map((line) => line.split("`")[0].trim());
  assert.ok(documentedAces.length > 0, "the docs must still show how to grant the required ACEs");
  // Derived from the source rather than kept as a second list. A hardcoded roster has to be
  // edited every time an ACE is added, and the edit that gets forgotten is the one that makes
  // this assertion look like a failure when the documentation was in fact correct.
  for (const ace of documentedAces) {
    const parts = ace.split(/\s+/);
    assert.equal(parts.length, 4, `unparseable add_ace line in the docs: ${ace}`);
    const [, principal, object, verb] = parts;
    assert.equal(verb, "allow", `the docs must only show granting ACEs: ${ace}`);
    assert.match(principal, /^resource\./, `an ACE in the docs must target a resource: ${ace}`);
    assert.ok(
      server.includes(`'${object}'`),
      `the docs show an ACE Wails does not honour: ${ace}`,
    );
  }
}
// wails uninstall skips installation for exactly one boot and then resumes, which is the part an
// operator has to know before running it.
assert.match(
  docsPage,
  /Removes managed manifest entries for one server boot/,
  "the docs must state that uninstall applies to a single boot",
);
// Release publishing is platform-staff-only. Customer documentation must not expose its workflow;
// the security boundary lives in the authenticated admin backend and rejects before signing.
for (const staffOnlyReleaseTerm of [
  "Releases & updates",
  "Releases and updates",
  "Platform administration",
  "genuinely Luraph-obfuscated before publication",
]) {
  assert.ok(
    !docsPage.includes(staffOnlyReleaseTerm),
    `public documentation exposes staff-only release detail: ${staffOnlyReleaseTerm}`,
  );
}
assert.match(adminRoutes, /findUnobfuscatedLuaFiles\(files\)/);
assert.match(adminRoutes, /error: "unobfuscated_lua_files"/);
assert.ok(
  adminRoutes.indexOf('error: "unobfuscated_lua_files"')
    < adminRoutes.indexOf("const signature = signUpdateBundle("),
  "the Lua protection gate must reject before the release is signed",
);
for (const action of [
  "movement", "appearance", "protection", "vehicle", "entity", "resource",
  "weapon", "camera", "stamina", "ui", "voice",
]) {
  assert.ok(docsPage.includes(`"${action}"`), `documentation is missing action grant: ${action}`);
}

// Every runtime-policy mutation increments one database-owned revision in the same SQL UPDATE.
// Redis is only a wake-up signal: ingress reloads one full authoritative snapshot from Postgres,
// while auth, WebSocket connect, heartbeat and getPolicy all carry the same five-field contract.
assert.match(databaseSchema, /policyRevision\s+Int\s+@default\(1\)/);
assert.match(
  sharedTypes,
  /export type LicensePolicySnapshot = \{\s*policyRevision: number;\s*configuration: LicenseConfiguration;\s*runtimeSettings: RuntimeLicenseSettings;\s*gameplayProofEnabled: boolean;\s*legacyDetectionPolicy: LegacyDetectionPolicy;\s*\}/,
);
assert.match(sharedTypes, /Number\.isSafeInteger\(license\.policyRevision\)/);
assert.match(sharedTypes, /license\.policyRevision < 1/);
assert.match(
  licensePolicy,
  /policyRevision: \{ increment: 1 \}/,
  "policy data and its monotone revision must commit atomically in one License update",
);
assert.match(
  licensePolicy,
  /publishDownstreamWakeupRequired\(license\.id, \{\s*type: "configuration:update",\s*\.\.\.snapshot,\s*\}\)/,
  "configuration changes are DB-authoritative wake-ups, not socket-delivery commands",
);
const committedPolicyPublisher = blockBetween(
  licenseRoutes,
  "async function publishCommittedPolicySnapshot(",
  'licensesRouter.patch("/licenses/:id",',
);
assert.match(committedPolicyPublisher, /await publishLicensePolicySnapshot\(license\)/);
assert.match(committedPolicyPublisher, /was committed; immediate delivery is deferred/);
const configurationRouteStart = licenseRoutes.indexOf('licensesRouter.patch("/licenses/:id/configuration"');
assert.notEqual(configurationRouteStart, -1, "missing license configuration update route");
const configurationRoute = licenseRoutes.slice(configurationRouteStart);
assert.match(configurationRoute, /updateLicenseWithPolicyRevision\(\s*license\.id,\s*\{ configuration \},\s*true\s*\)/);
assert.match(
  configurationRoute,
  /publishCommittedPolicySnapshot\(updated\)/,
);
assert.match(configurationRoute, /x-wails-policy-delivery", "deferred/);
const runtimeSettingsRoute = blockBetween(
  licenseRoutes,
  'licensesRouter.patch("/licenses/:id/settings"',
  "const configurationSchema",
);
assert.match(
  runtimeSettingsRoute,
  /updateLicenseWithPolicyRevision\(\s*license\.id,\s*\{ settings \},\s*true\s*\)/,
);
assert.match(runtimeSettingsRoute, /publishCommittedPolicySnapshot\(updated\)/);
const licenseSettingsRoute = blockBetween(
  licenseRoutes,
  'licensesRouter.patch("/licenses/:id",',
  'licensesRouter.get("/licenses/:id/configuration"',
);
assert.match(licenseSettingsRoute, /const policyChanged = parsed\.data\.gameplayProofEnabled !== undefined/);
assert.match(licenseSettingsRoute, /updateLicenseWithPolicyRevision\(/);
assert.match(licenseSettingsRoute, /publishCommittedPolicySnapshot\(updated\)/);
assert.match(ingressPolicy, /db\.license\.findUnique\(\{[\s\S]*policyRevision: true/);
assert.match(ingressPolicy, /configuration: true/);
assert.match(ingressPolicy, /settings: true/);
assert.match(ingressPolicy, /gameplayProofEnabled: true/);
assert.match(ingressPolicy, /toLicensePolicySnapshot\(license, clientVersion\)/);
// /auth/challenge now performs a real X25519 key exchange (control-plane-crypto.ts) instead of the
// old stateless no-op compatibility shim, and the encrypted /auth body is opened by the dedicated
// handleEncryptedAuth() function, defined ahead of the route registrations below.
const challengeRouteStart = ingressAuth.indexOf('authRouter.post("/auth/challenge"');
assert.notEqual(challengeRouteStart, -1, "missing /auth/challenge route");
const handleEncryptedAuthStart = ingressAuth.indexOf("async function handleEncryptedAuth(", challengeRouteStart);
assert.notEqual(handleEncryptedAuthStart, -1, "missing encrypted /auth handler");
assert.match(
  ingressAuth.slice(challengeRouteStart, handleEncryptedAuthStart),
  /isControlPlaneCryptoConfigured\(\)[\s\S]*parseControlPlaneKeyExchangeRequest\(req\.body, AUTH_PROTOCOL_VERSION\)[\s\S]*createControlPlaneKeyExchange\(authRedis, callerIp, request\)/,
  "the key-exchange step must refuse to run without a configured signing key and must bind the exchange to the caller IP",
);
const plainAuthRouteStart = ingressAuth.indexOf('authRouter.post("/auth"', handleEncryptedAuthStart);
assert.notEqual(plainAuthRouteStart, -1, "missing plaintext /auth route after handleEncryptedAuth");
assert.doesNotMatch(
  ingressAuth.slice(handleEncryptedAuthStart, plainAuthRouteStart),
  /toLicensePolicySnapshot|configuration:\s*license\.configuration|settings:\s*license\.settings/,
  "the encrypted /auth response must return only bootstrap data; policy crosses the authenticated socket",
);
assert.match(
  ingressAuth.slice(plainAuthRouteStart),
  /looksLikeControlPlaneEnvelope\(req\.body\)/,
  "control-plane envelopes must be detected before any plaintext body parsing",
);
assert.match(ingressAuth, /compareWailsVersions\(latest\.version, legacy\.data\.version\) <= 0/);
assert.match(
  ingressAuth,
  /protocolVersion: LEGACY_UPDATE_PROTOCOL_VERSION,[\s\S]*policySchemaVersion: 0,[\s\S]*sessionMode: "update_only"/,
  "legacy auth may exist only as a signed-update bridge",
);
// A body that decodes as a full (non-legacy) auth request is hard-rejected unless it arrived
// through the encrypted envelope above — the current protocol version may never be answered in
// plaintext, matching or not, which is why protocolError() alone (a straight number comparison)
// cannot express this guard.
const downgradeGuardStart = ingressAuth.indexOf(
  "if (parsed.data.protocolVersion === AUTH_PROTOCOL_VERSION) {",
  plainAuthRouteStart,
);
assert.notEqual(downgradeGuardStart, -1, "missing plaintext downgrade guard on /auth");
assert.match(
  ingressAuth.slice(downgradeGuardStart, downgradeGuardStart + 200),
  /control_plane_required/,
  "a plaintext request claiming the current protocol version must be rejected, not answered",
);
assert.doesNotMatch(
  ingressAuth.slice(downgradeGuardStart),
  /toLicensePolicySnapshot|configuration:\s*license\.configuration|settings:\s*license\.settings/,
  "the plaintext /auth fallback (old-but-non-legacy protocol versions) must never return policy data",
);
assert.match(ingressAuth, /const resolved = await resolveLicense\(req, res, respond, callerIp\)/);
assert.match(
  ingressAuth,
  /const callerIp = normalizeIp\(resolveCallerIp\(req\)\)/,
  "caller IP must be normalized once before any license lookup",
);
assert.doesNotMatch(ingressAuth, /verifyAuthProof|parseInstallationIdentity|installationKeyId|installationPublicKey|installationRotationPending/);
assert.match(ingressAuth, /issuePendingSessionToken\(authRedis, sessionToken, \{/);
assert.match(
  ingressAuth,
  /async function resolveAuthenticatedSessionMode\([\s\S]*db\.user\.findUnique\([\s\S]*select: \{ isAdmin: true \}[\s\S]*owner\?\.isAdmin \? "full" : "update_only"/,
  "only the server-side owner admin role may exempt an outdated development resource from update-only mode",
);
assert.match(
  ingressAuth,
  /resolveAuthenticatedSessionMode\(license\.ownerId, updateRequired\)/,
);
assert.match(ingressAuthProtocol, /AUTH_PROTOCOL_VERSION = 5/);
assert.doesNotMatch(ingressAuthProtocol, /createPublicKey|canonicalAuthProofBytes|verifyAuthProof|installation-ed25519/);
assert.match(ingressReadiness, /SELECT "id" FROM "licenses" LIMIT 0/);
assert.match(ingressReadiness, /ingressRedis\.ping\(\)/);
assert.match(ingressReadiness, /authRedis\.ping\(\)/);
assert.match(
  nodeTransport,
  /async function authRequest\(version\)[\s\S]*const exchange = await performControlPlaneKeyExchange\(AUTH_PROTOCOL_VERSION\)[\s\S]*bootId: resourceBootId[\s\S]*postAuthJson\('\/auth', requestEnvelope\)/,
);
assert.match(
  nodeTransport,
  /async function performControlPlaneKeyExchange\(protocolVersion\)[\s\S]*postAuthJson\('\/auth\/challenge', \{[\s\S]*verifyControlPlaneKeyExchangeResponse\(/,
  "the key exchange must go out over /auth/challenge and its response must be signature-verified before any master key is trusted",
);
assert.match(
  nodeTransport,
  /signatureValid = nodeCrypto\.verify\(null, canonical, CONTROL_PLANE_SIGNING_PUBLIC_KEY, signatureBytes\)/,
);
assert.doesNotMatch(nodeTransport, /installation[-_ ]identity|installationIdentity|installationKeyId|canonicalAuthProofBytes|nodeCrypto\.sign\(/);
assert.match(nodeTransport, /process\.on\('unhandledRejection'[\s\S]*latchNodeRuntimeFault/);
assert.match(nodeTransport, /process\.on\('uncaughtException'[\s\S]*latchNodeRuntimeFault/);
assert.match(nodeTransport, /TriggerEvent\(internalEventName\('wails:internal:fatal'\), internalEventCapability/);
assert.match(
  server,
  /AddEventHandler\(Wails\.internalEvent\('wails:internal:fatal'\)[\s\S]*isTrustedInternalEvent\(capability\)[\s\S]*lock\(tostring\(reason or 'ingress runtime fault'\), true\)/,
);
assert.match(ingressWs, /sessionMode === "update_only" && message\.type !== "getUpdate"/);
assert.match(ingressWs, /revalidateLicenseSession\(activeLicense\.id, callerIp\)/);
assert.doesNotMatch(ingressWs, /installationKeyId|hasActiveInstallationRotation|installationEnrollment/);
assert.doesNotMatch(ingressPolicy, /installationKeyId|hasActiveInstallationRotation|installationEnrollment/);
assert.doesNotMatch(licenseRoutes, /installation-enrollment|installationEnrollment|installationKeyId|installationPublicKey/);
assert.match(licenseRoutes, /getLicenseForOwnerOrPlatformAdmin\(\s*req\.params\.id,\s*req\.user!\s*\)/);
assert.match(licenseRoutes, /type: "session:invalidate",[\s\S]*reason/);
assert.doesNotMatch(serverDetailsPage, /InstallationIdentityCard|Cryptographic identity enrolled|Open 5-minute enrollment/);
assert.doesNotMatch(serverDetailsPage, /cryptographic identity|installation identity/i);
assert.doesNotMatch(docsPage, /Authorize enrollment|installation enrollment|Ed25519 identity/);
assert.doesNotMatch(server, /installation_enrollment_required|installation_identity_mismatch|installation_identity_storage_invalid/);
assert.match(server, /result\.protocolVersion ~= 5/);
assert.match(server, /result\.policySchemaVersion ~= 1/);
assert.match(server, /result\.sessionMode ~= 'full' and result\.sessionMode ~= 'update_only'/);
assert.match(
  ingressAuth,
  /res\.setHeader\("X-Wails-Evidence-Upload", "one-shot-v1"\)[\s\S]*res\.json\(/,
  "one-shot evidence support must be advertised outside the strict legacy auth JSON schema",
);
assert.match(ingressSessionToken, /Pick<Redis, "eval">/);
assert.match(ingressSessionToken, /const SESSION_TOKEN_PATTERN = \/\^\[a-f0-9\]\{64\}\$\//);
assert.match(
  ingressSessionToken,
  /if \(!isValidSessionToken\(token\) \|\| !expectedLicenseId\) return \{ status: "unknown" \}/,
);
assert.match(
  ingressSessionToken,
  /await redis\.eval\([\s\S]*REDEEM_FOR_LICENSE_SCRIPT[\s\S]*pendingSessionKey\(token\)[\s\S]*redeemedSessionKey\(token\)[\s\S]*expectedLicenseId/,
  "pending session tokens must be consumed and license-bound by one atomic Redis operation",
);
assert.ok(
  ingressSessionToken.indexOf("!isValidSessionToken(token)")
    < ingressSessionToken.indexOf("redis.eval("),
  "malformed/attacker-sized session tokens must never reach Redis key construction",
);
assert.match(ingressSessionToken, /decoded\.licenseId ~= ARGV\[1\]/);
assert.match(ingressSessionToken, /redis\.call\("DEL", KEYS\[1\]\)/);
assert.match(ingressSessionToken, /redis\.call\("SET", KEYS\[2\], ARGV\[1\], "EX", ARGV\[2\]\)/);
assert.match(ingressSessionToken, /sessionTokenDigest\(token\)/);
assert.doesNotMatch(
  ingressSessionToken,
  /`ingress:(?:pending|redeemed)-session:\$\{token\}`/,
  "raw bearer tokens must never become Redis key names",
);
assert.match(ingressWs, /redeemSessionToken\(redis, credential\.token, license\.id\)/);
assert.match(
  ingressWs,
  /const credential = sessionCredentialFromUpgradeHeaders\([\s\S]*if \(!credential\) \{[\s\S]*rejectIngressUpgrade\(socket, "missing_session_credential"\)[\s\S]*return/,
);
// A refused upgrade must answer with a status. Destroying the socket mute makes Caddy and
// Cloudflare synthesize a bare 502, which the resource cannot tell apart from an outage - it
// logged "license server is unavailable" for refusals that were routine and self-healing.
for (const refusal of [
  "upgrade_rate_limited",
  "missing_session_credential",
  "session_token_rejected",
  "session_binding_rejected",
  "concurrent_boot_active",
]) {
  const quoted = JSON.stringify(refusal);
  let refused = false;
  for (let at = ingressWs.indexOf(quoted); at > 0; at = ingressWs.indexOf(quoted, at + 1)) {
    if (ingressWs.lastIndexOf("rejectIngressUpgrade(", at) > at - 400) {
      refused = true;
      break;
    }
  }
  assert.ok(
    refused,
    "the upgrade handler must refuse with an explicit reason: " + refusal,
  );
}
assert.match(
  ingressWs,
  /catch \(error\) \{[\s\S]*error\.message === "concurrent_boot_active"[\s\S]*rejectIngressUpgrade\([\s\S]*"concurrent_boot_active"/,
  "a lease still held by the previous resource boot is a routine restart collision and must not "
    + "fall through to the generic upgrade-failure catch",
);
assert.match(
  ingressWsProtocol,
  /export function attachWebSocketLiveness\(/,
  "ingress needs dead-peer detection, otherwise a vanished FXServer keeps renewing its ownership "
    + "lease and locks its own next boot out",
);
assert.match(
  ingressWs,
  /attachWebSocketLiveness\(ws,/,
  "every accepted ingress socket must be liveness-checked",
);
assert.ok(
  ingressWs.indexOf("sessionCredentialFromUpgradeHeaders(")
    < ingressWs.indexOf("findLicenseByCallerIp(callerIp)")
    && ingressWs.indexOf("findLicenseByCallerIp(callerIp)")
      < ingressWs.indexOf("redeemSessionToken(redis, credential.token, license.id)"),
  "the raw upgrade path must validate credentials and caller license before Redis redemption",
);
assert.doesNotMatch(ingressWs, /redis\.(?:get|del)\(pendingSessionKey\(/);
assert.match(
  ingressWsProtocol,
  /const MESSAGE_TYPES_WITHOUT_PAYLOAD = new Set\(\["getBans", "getPolicy"\] as const\)/,
);
assert.match(ingressWs, /case "getPolicy":\s*return handlePolicyReconciliation\(license\.id, clientVersion\)/);
assert.match(
  ingressWs,
  /case "heartbeat": \{[\s\S]*handleHeartbeat\(license, message\.payload\)[\s\S]*toLicensePolicySnapshot\(license, clientVersion\)[\s\S]*return \{ ok: true, data: snapshot \}/,
);

// The authenticated WebSocket routing envelope is bounded before parsing and validated strictly
// before ws.ts reads any attacker-controlled routing field. Keep these source-level contracts in
// the umbrella security suite in addition to ws-protocol.test.ts's value vectors.
assert.match(
  ingressWsProtocol,
  /export const INGRESS_WS_MAX_PAYLOAD_BYTES = 6 \* 1024 \* 1024/,
);
assert.match(
  ingressWsProtocol,
  /new WebSocketServer\(\{\s*noServer: true,\s*maxPayload: INGRESS_WS_MAX_PAYLOAD_BYTES,\s*\}\)/,
);
const ingressEnvelopeParserBlock = blockBetween(
  ingressWsProtocol,
  "function isPlainObject(value: unknown)",
  "export function createIngressWebSocketServer()",
);
assert.match(
  ingressEnvelopeParserBlock,
  /value === null \|\| typeof value !== "object" \|\| Array\.isArray\(value\)/,
);
assert.match(
  ingressEnvelopeParserBlock,
  /prototype === Object\.prototype \|\| prototype === null/,
);
assert.match(
  ingressEnvelopeParserBlock,
  /Object\.keys\(value\)\.some\(\(key\) => !ALLOWED_ENVELOPE_KEYS\.has\(key\)\)/,
);
assert.match(ingressEnvelopeParserBlock, /typeof value\.type !== "string"/);
assert.match(
  ingressEnvelopeParserBlock,
  /\(hasPayloadType && !hasPayload\) \|\| \(hasNoPayloadType && hasPayload\)/,
);
assert.match(
  ingressEnvelopeParserBlock,
  /typeof value\.requestId !== "string"[\s\S]*value\.requestId\.length < 26[\s\S]*value\.requestId\.length > 80[\s\S]*!REQUEST_ID_PATTERN\.test\(value\.requestId\)/,
);
assert.match(
  ingressWsProtocol,
  /export async function runUpgradeSafely\([\s\S]*await operation\(\)[\s\S]*if \(!socket\.destroyed\) rejectIngressUpgrade\(socket, "upgrade_failed"\)/,
  "an unexpected upgrade failure must still answer, so it is distinguishable from an outage",
);
assert.match(
  ingressWsProtocol,
  /export function attachWebSocketErrorCleanup\([\s\S]*ws\.on\("error"[\s\S]*ws\.close\(1011, "transport_error"\)[\s\S]*ws\.terminate\(\)/,
);
assert.match(
  ingressWsProtocol,
  /export function attachRawUpgradeErrorGuard\([\s\S]*socket\.once\("error", handleError[\s\S]*socket\.once\("close", handleClose\)[\s\S]*return release/,
);
assert.match(
  ingressWsProtocol,
  /export function claimIngressUpgrade\([\s\S]*url\.pathname !== "\/ws"[\s\S]*socket\.destroy\(\)/,
);
assert.match(ingressWs, /const wss = createIngressWebSocketServer\(\)/);
assert.match(
  ingressWs,
  /const releaseRawSocketGuard = attachRawUpgradeErrorGuard\(socket\)[\s\S]*const url = claimIngressUpgrade\(socket, req\.url\)/,
);
assert.match(ingressWs, /void runUpgradeSafely\(socket, async \(\) => \{/);
assert.match(
  ingressWs,
  /releaseRawSocketGuard\(\);\s*\n\s*wss\.handleUpgrade\(/,
  "raw upgrade error ownership must transfer immediately before ws.handleUpgrade",
);
assert.match(ingressWs, /attachWebSocketErrorCleanup\(ws\)/);
assert.match(
  ingressWs,
  /const plaintext: string \| null = policyState\.controlPlane[\s\S]*\? \(isBinary \? openControlPlaneWebSocketFrame\(policyState\.controlPlane, rawDataToBuffer\(raw\)\) : null\)[\s\S]*: \(isBinary \? null : raw\.toString\(\)\)/,
  "a control-plane session must speak only encrypted binary frames; a legacy session only plaintext text frames",
);
assert.match(
  ingressWs,
  /if \(plaintext === null\) \{[\s\S]*ws\.close\(1008, "control_plane_frame_rejected"\)/,
  "a decrypt/frame-kind failure must close the socket, not fall through to JSON.parse on garbage",
);
assert.match(ingressWs, /const parsedMessage = parseIncomingMessage\(plaintext\)/);
const invalidEnvelopeBlock = blockBetween(
  ingressWs,
  "if (!parsedMessage.ok) {",
  "const message: IncomingMessage = parsedMessage.message;",
);
assert.match(
  invalidEnvelopeBlock,
  /parsedMessage\.error === "invalid_json"[\s\S]*await blacklistLicense\(/,
);
assert.doesNotMatch(
  invalidEnvelopeBlock,
  /ws\.send\(/,
  "a malformed/requestId-less client frame must be closed, not answered with an uncorrelatable Panel response",
);
assert.match(invalidEnvelopeBlock, /ws\.close\(1008, "invalid_message_envelope"\)/);

// The two per-socket traffic classes have independent fixed-window buckets. Wall-clock rollback
// must rebase an exhausted bucket instead of pinning it empty until the prior timestamp catches up.
assert.match(
  ingressRateLimit,
  /return \{ tokens: capacity, lastRefillAt: now \}/,
);
assert.match(ingressRateLimit, /const elapsed = now - bucket\.lastRefillAt/);
assert.match(
  ingressRateLimit,
  /if \(elapsed < 0 \|\| elapsed >= windowMs\) \{\s*bucket\.tokens = capacity;\s*bucket\.lastRefillAt = now/,
);
assert.match(
  ingressRateLimit,
  /if \(bucket\.tokens <= 0\) return false;\s*bucket\.tokens -= 1;\s*return true/,
);
assert.match(
  ingressWs,
  /const msgRateBucket = createFixedWindowTokenBucket\([\s\S]*const evidenceRateBucket = createFixedWindowTokenBucket\(/,
);
assert.match(
  ingressWs,
  /const isEvidenceMessage = EVIDENCE_MESSAGE_TYPES\.has\(message\.type\)[\s\S]*isEvidenceMessage\s*\?\s*consumeFixedWindowToken\(\s*evidenceRateBucket[\s\S]*:\s*consumeFixedWindowToken\(\s*msgRateBucket/,
);
const ingressDownstreamPolicyBlock = blockBetween(
  ingressWs,
  'if (decoded.event.type === "configuration:update") {',
  "const policyState = socketPolicyStates.get(licenseId);",
);
assert.match(ingressDownstreamPolicyBlock, /requestPolicyRefresh\(licenseId\)/);
assert.doesNotMatch(
  ingressDownstreamPolicyBlock,
  /ws\.send\(message\)/,
  "an untrusted/delayed Redis payload must never be forwarded as policy",
);
assert.match(ingressWs, /const MAX_PENDING_DOWNSTREAM_EVENTS = 64/);
assert.match(ingressWs, /const MAX_PENDING_DOWNSTREAM_BYTES = 2 \* 1024 \* 1024/);
assert.match(
  ingressWs,
  /if \(!policyState\.downstreamReady\)[\s\S]*reservePendingWork\(policyState\.pendingDownstreamBudget, messageBytes\)[\s\S]*pendingDownstream\.push\(\{\s*message: decoded\.forwardMessage,\s*bytes: messageBytes,\s*delivery: decoded\.delivery,\s*target: decoded\.target/,
);
const ingressEnableDownstreamBlock = blockBetween(
  ingressWs,
  "const enableDownstreamPushes = async (): Promise<boolean> => {",
  "// Messages on this connection must be handled strictly in arrival order",
);
assert.match(ingressEnableDownstreamBlock, /policyState\.pushReady = true/);
const fullSessionDownstreamBlock = ingressEnableDownstreamBlock.slice(
  ingressEnableDownstreamBlock.indexOf("// Policy is always reconciled"),
);
assert.ok(
  fullSessionDownstreamBlock.indexOf("await drainPolicyRefreshes(policyState)")
    < fullSessionDownstreamBlock.indexOf("policyState.pendingDownstream.shift()"),
  "Panel ingress must reconcile authoritative policy before flushing queued non-policy pushes",
);
assert.match(
  ingressEnableDownstreamBlock,
  /while \(policyState\.pendingDownstream\.length > 0\) \{\s*const pending = policyState\.pendingDownstream\.shift\(\)![\s\S]*await forwardToCurrentSocket\([\s\S]*releasePendingWork\(policyState\.pendingDownstreamBudget, pending\.bytes\)/,
);
assert.match(ingressEnableDownstreamBlock, /policyState\.downstreamReady = true/);
assert.match(ingressWs, /if \(!\(await enableDownstreamPushes\(\)\)\) return/);
assert.match(ingressSocketOwnership, /redis\.eval\(\s*ACQUIRE_SCRIPT/);
assert.match(ingressSocketOwnership, /redis\.eval\(\s*RENEW_SCRIPT/);
assert.match(ingressSocketOwnership, /redis\.eval\(\s*RELEASE_SCRIPT/);
assert.match(ingressSocketOwnership, /redis\.eval\(\s*PUBLISH_IF_CURRENT_SCRIPT/);
assert.match(
  ingressWs,
  /publishIfSocketOwnerCurrent\(\s*redis,\s*state\.ownership,\s*delivery\.ackChannel/,
);
// No upgrade without a held lease. The acquisition may reclaim one from a previous boot that
// stopped answering, but only after that probe came back true - an incumbent that answers keeps its
// lease and the upgrade stays refused, which is the concurrent-boot case the lease exists for.
assert.match(
  ingressWs,
  /const ownership = await acquireSocketOwnershipReclaiming\(\s*license\.id,\s*authenticatedSession\.bootId\s*\)[\s\S]*wss\.handleUpgrade/,
);
assert.match(
  ingressWs,
  /if \(!ownership\) \{[\s\S]*rejectIngressUpgrade\(\s*socket,\s*"concurrent_boot_active",\s*await remainingLeaseSeconds\(license\.id\)/,
);
// The resource treats Retry-After as a floor on its own reconnect backoff, so a flat lease-TTL
// answer is a promise, not a hint. It must reflect what the lease actually has left.
assert.match(
  ingressWs,
  /const pttl = await redis\.pttl\(ingressSocketOwnerKey\(licenseId\)\);[\s\S]*if \(!Number\.isFinite\(pttl\) \|\| pttl <= 0\) return 1;[\s\S]*Math\.min\(fallback, Math\.max\(1, Math\.ceil\(pttl \/ 1000\)\)\)/,
);
assert.match(
  ingressWs,
  /if \(!\(await probeIncumbentSocket\(licenseId\)\)\) return null;/,
);
assert.match(
  ingressWs,
  /if \(socket\.destroyed\) \{\s*await releaseSocketOwnership\(redis, ownership\)/,
  "a lease taken during the reclaim wait must not be stranded when the caller gave up",
);
assert.match(ingressWs, /socketOwnershipMatchesTarget\(state\.ownership, target\)[\s\S]*await verifySocketOwnership\(state\)/);
assert.match(ingressBoundedWsSend, /DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS = 2_000/);
assert.match(
  ingressBoundedWsSend,
  /setTimeout\(\(\) => \{[\s\S]*ws\.terminate\(\)[\s\S]*settle\(timeoutError\)/,
);
assert.match(ingressWsInboundFence, /let open = true[\s\S]*isOpen: \(\) => open[\s\S]*open = false/);
const sessionInvalidationBlock = blockBetween(
  ingressWs,
  'if (decoded.event.type === "session:invalidate") {',
  "if (!decoded.delivery || !decoded.target) return;",
);
assert.ok(
  sessionInvalidationBlock.indexOf("policyState.inboundFence.seal()")
    < sessionInvalidationBlock.indexOf("acknowledgeDownstreamDelivery("),
  "session invalidation must seal inbound work before its asynchronous ACK",
);
assert.match(
  sessionInvalidationBlock,
  /acknowledgeDownstreamDelivery\(\s*policyState,\s*decoded\.delivery,\s*decoded\.target,\s*true\s*\)/,
  "only the exact targeted invalidation ACK may run after the inbound fence was sealed",
);
assert.match(sessionInvalidationBlock, /ws\.terminate\(\)/);
assert.match(ingressWs, /if \(!acceptingMessages \|\| !policyState\.inboundFence\.isOpen\(\)\) return/);
assert.match(
  ingressWs,
  /socketOwnershipMatchesTarget\(state\.ownership, target\)[\s\S]*canAcknowledgeThroughInboundFence\(state\.inboundFence, allowSealedInbound\)[\s\S]*await verifySocketOwnership\(state\)/,
);
const policySyncFailureBlock = blockBetween(
  ingressWs,
  "function closeForPolicySyncFailure(",
  "async function drainPolicyRefreshes(",
);
assert.match(policySyncFailureBlock, /state\.inboundFence\.seal\(\)/);
assert.match(policySyncFailureBlock, /state\.ws\.terminate\(\)/);
assert.match(
  ingressWs,
  /const snapshot = await loadLicensePolicySnapshot\(state\.licenseId, state\.clientVersion\)[\s\S]*type: "configuration:update",\s*\.\.\.snapshot/,
);
assert.match(
  ingressWs,
  /const snapshot = await loadLicensePolicySnapshot\(license\.id, authenticatedSession\.clientVersion\)[\s\S]*type: "connected",[\s\S]*\.\.\.snapshot/,
);

const configurationPushHandler = blockBetween(
  server,
  "AddEventHandler(Wails.internalEvent('wails:push:configuration:update')",
  "function WailsSessionSecurityPrivate.failEvidenceCapture(src, capture, reason, retryable)",
);
assert.match(server, /local WailsSessionSecurityPrivate = \{/);
assert.doesNotMatch(server, /\nWailsSessionSecurityPrivate = \{/);
assert.match(
  configurationPushHandler,
  /if not WailsSessionSecurityPrivate\.authConfigurationReady then[\s\S]*resyncAfterControlPlaneFault/,
);
assert.match(configurationPushHandler, /local function rejectUpdate\(reason\)/);
assert.match(configurationPushHandler, /validatePolicySnapshot\(data\)/);
assert.match(configurationPushHandler, /policy\.policyRevision <= currentRevision/);
assert.match(configurationPushHandler, /ignored stale\/duplicate policy push/);
assert.match(configurationPushHandler, /policy\.policyRevision ~= currentRevision \+ 1/);
assert.ok(
  configurationPushHandler.indexOf("validatePolicySnapshot(data)")
    < configurationPushHandler.indexOf("commitPolicySnapshot(policy, true)"),
  "a hot update must validate the complete snapshot before atomically committing any policy",
);
assert.match(
  configurationPushHandler,
  /policySynchronized = false\s*\n\s*lockProtectionGate\('authenticated policy revision gap'\)/,
);
assert.match(
  configurationPushHandler,
  /CreateThread\(function\(\)\s*\n\s*WailsSessionSecurityPrivate\.synchronizePolicy\(\)/,
);
assert.match(configurationPushHandler, /WailsSessionSecurityPrivate\.commitPolicySnapshot\(policy, true\)/);

const policyValidationBlock = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.validatePolicySnapshot(snapshot)",
  "local function getCrossChannelLiveness(src)",
);
assert.match(policyValidationBlock, /snapshot\.policyRevision < 1/);
assert.match(policyValidationBlock, /validateDetectionConfiguration\(snapshot\.configuration\)/);
assert.match(policyValidationBlock, /validateRuntimeSettings\(snapshot\.runtimeSettings\)/);

// The blacklist is the owner's only lever for excluding a resource from Auto Clientloader, so it
// has to survive policy validation with exactly the shape IgnoredScripts uses.
assert.match(
  server,
  /elseif key == 'ClientLoaderBlacklist' then/,
  "validateRuntimeSettings must accept ClientLoaderBlacklist",
);
assert.match(
  server,
  /if seen < 16 or seen > 29 then return nil end/,
  "the runtime settings key count must tolerate a Panel with or without the additive keys",
);
// An additive runtime setting has to be optional in ingress.js's allowlist too. It validates the
// auth response before Lua ever sees it, so a key the Panel sends and this list does not know
// rejects the whole response as malformed and every server fails to authenticate.
assert.match(nodeTransport, /'ClientLoaderBlacklist',/);
assert.match(nodeTransport, /value\.ClientLoaderBlacklist === undefined/);
// Every key the Panel can emit in runtimeSettings must be in ingress.js's rolling allowlist and in
// server.lua's validator. This list rejects the whole auth response before Lua sees it, so one
// missing name is not a tolerated extra - it is "control-plane protocol was malformed" for the
// entire fleet, which is what shipping DevMode/AutoUpdate Panel-first caused on 2026-08-30.
for (const additiveRuntimeSetting of ["DevMode", "AutoUpdate", "BanHologram", "AntiESP"]) {
  assert.match(
    nodeTransport,
    new RegExp(`ROLLING_RUNTIME_SETTING_KEYS = new Set\\(\\[[\\s\\S]*?'${additiveRuntimeSetting}',[\\s\\S]*?\\]\\)`),
    `${additiveRuntimeSetting} must be optional in ingress.js's rolling runtime-settings allowlist`,
  );
  assert.match(
    server,
    new RegExp(`if clean\\.${additiveRuntimeSetting} == nil then clean\\.${additiveRuntimeSetting} = `),
    `${additiveRuntimeSetting} must default instead of failing a snapshot from an older Panel`,
  );
}

// The ban hologram switch is cosmetic and defaults to shown: only an explicit false hides it, and
// it sits on the existing broadcast call, never on the ban itself.
assert.match(
  server,
  /banPositionState\.position\s*\n\s*and Wails\.RuntimeSettings\.BanHologram ~= false\s*\n\s*then\s*\n\s*pcall\(WailsSessionSecurityPrivate\.broadcastBanHologram/,
  "BanHologram == false must suppress only the hologram broadcast",
);

// A resource that cannot authenticate because it is older than the control plane must still be
// able to fetch the signed bundle that fixes it, or an outdated fleet stays down until someone
// opens an SSH session on every box.
assert.match(nodeTransport, /function validLegacyAuthResponse\(/);
assert.match(nodeTransport, /function validLegacyConnectedMessage\(/);
assert.match(nodeTransport, /registerPrivateExport\(\s*'wailsConnectLegacyUpdate'/);
// The response comes from a Panel newer than this build, so unknown fields are expected. A strict
// key check here would reintroduce exactly the failure this path exists to recover from.
const legacyAuthValidator = blockBetween(
  nodeTransport,
  "function validLegacyAuthResponse(",
  "async function legacyUpdateAuthRequest(",
);
assert.doesNotMatch(legacyAuthValidator, /hasOnlyKeys/);
// The fallback must send the strict legacy body; the modern fields are what triggers the protocol
// error being recovered from.
const legacyRequest = blockBetween(
  nodeTransport,
  "async function legacyUpdateAuthRequest(",
  "// mode 'legacy-update' is the self-heal path",
);
assert.doesNotMatch(legacyRequest, /protocolVersion|policySchemaVersion|bootId/);
// Whatever the frame claims, this side pins the session to update-only.
assert.match(nodeTransport, /sessionMode: legacyUpdate \? 'update_only' : message\.sessionMode/);

assert.match(server, /WailsSessionSecurityPrivate\.attemptSelfHealUpdate = function/);
assert.match(server, /WailsSessionSecurityPrivate\.requestSelfHealRestart = function/);
// A hard auth error must try to heal before it gives up, or an outdated fleet can never recover.
assert.match(
  server,
  /if hardReason and not WailsSessionSecurityPrivate\.attemptSelfHealUpdate\(hardReason\) then\s*\n\s*lockProtectionGate\(hardReason, true\)/,
);
// One attempt per boot, one restart per target version: a bundle that installs but still fails to
// authenticate must not loop a whole fleet.
assert.match(server, /if WailsSessionSecurityPrivate\.selfHealAttempted then return false end/);
const selfHealBrake = blockBetween(
  server,
  "WailsSessionSecurityPrivate.requestSelfHealRestart = function",
  "WailsSessionSecurityPrivate.attemptSelfHealUpdate = function(reason)",
);
assert.match(selfHealBrake, /GetResourceKvpString/);
assert.match(selfHealBrake, /if previousOk and previous == target then/);
assert.match(selfHealBrake, /SetResourceKvp/);
// The marker is only cleared once a full session proves the problem is gone.
assert.match(server, /if result\.sessionMode == 'full' then\s*\n\s*pcall\(DeleteResourceKvp/);
// Self-heal must never widen normal operation: it is auto-update only.
assert.match(server, /WailsSessionSecurityPrivate\.attemptSelfHealUpdate = function\(reason\)\s*\n\s*if not AUTO_UPDATE then return false end/);

// Luraph virtualizes closures, so anything this chunk inspects has to stay real compiled bytecode.
// AGENTS.md trap 3. VM(NONE) keeps the closure as real bytecode under Luraph v15.
assert.match(client, /local wrappedCallback = function\(\.\.\.\) LPH_ATTRIBUTES\(VM\(NONE\)\)/);
// The sources use v15 function attributes only: a v14 macro call is a compile error under v15, and
// a leftover one would silently stop protecting the block it wraps.
assert.doesNotMatch(client, /\bLPH_(?:NO_VIRTUALIZE|JIT_MAX|JIT|JIT_ULTRA|NO_UPVALUES)\s*\(/);
assert.doesNotMatch(server, /\bLPH_(?:NO_VIRTUALIZE|JIT_MAX|JIT|JIT_ULTRA|NO_UPVALUES)\s*\(/);
assert.doesNotMatch(sharedLua, /\bLPH_(?:NO_VIRTUALIZE|JIT_MAX|JIT|JIT_ULTRA|NO_UPVALUES)\s*\(/);
// Keeping a closure unvirtualized preserves it but NOT its upvalue names - a real obfuscated build
// returns "?" for every one of them. Nothing in this chunk may identify the three callback cells
// by name again: that counted zero of three and reported an authenticated hard tamper finding for
// every protected event on every join. The cells are bound by position at registration time and
// verified by value identity afterwards.
assert.doesNotMatch(client, /upvalueName == 'callback[ABC]'/);
const callbackCellBinding = blockBetween(
  client,
  "local callbackCells = {}",
  "local record = {",
);
assert.match(callbackCellBinding, /if upvalueValue == callback then/);
assert.match(callbackCellBinding, /callbackCells\[#callbackCells \+ 1\] = upvalueIndex/);
// Fewer than three cells is build drift, never evidence: it must not reach reportTamper.
assert.match(callbackCellBinding, /if #callbackCells ~= 3 then\s*\n\s*Trusted\.devLog\(/);
assert.doesNotMatch(callbackCellBinding, /reportTamper/);
// The audit verifies exactly the bound positions, by value against innerCallback. The cells are
// read on a cadence derived from the watchdog period (see test-watchdog-cadence.mjs, which pins the
// window that cadence has to keep); what is pinned here is that the audit still reads the bound
// positions off the record and nowhere else.
assert.match(client, /local callbackCells = cellAuditDue and record\.callbackCells or nil/);
assert.match(client, /(?:Trusted\.type|tickType)\(record\.callbackCells\) ~= 'table'/);
assert.match(policyValidationBlock, /type\(snapshot\.gameplayProofEnabled\) ~= 'boolean'/);
assert.doesNotMatch(policyValidationBlock, /LegacyDetectionSuite/);
assert.match(
  policyValidationBlock,
  /snapshot\.legacyDetectionPolicy[\s\S]*or WailsSessionSecurityPrivate\.disabledLegacyDetectionPolicyFallback\(\)/,
);
assert.match(policyValidationBlock, /detectionConfig = snapshot\.configuration/);
assert.match(policyValidationBlock, /Wails\.RuntimeSettings = snapshot\.runtimeSettings/);
assert.match(
  policyValidationBlock,
  /local effectiveGameplayProofEnabled = snapshot\.gameplayProofEnabled == true[\s\S]*gameplayProofEnabled = effectiveGameplayProofEnabled/,
  "only the authenticated Panel policy may enable or disable gameplay evidence",
);
assert.match(
  policyValidationBlock,
  /controlPlanePolicyRevision = snapshot\.policyRevision/,
);
assert.match(policyValidationBlock, /WailsSessionSecurityPrivate\.broadcastClientPolicy\(\)/);

const connectBlock = blockBetween(
  server,
  "local function connect()",
  "WailsSessionSecurityPrivate.synchronizePolicy = function()",
);
assert.match(connectBlock, /local resyncGeneration = WailsSessionSecurityPrivate\.controlPlaneResyncGeneration/);
assert.match(
  connectBlock,
  /controlPlaneResyncGeneration ~= resyncGeneration[\s\S]*wailsDisconnect\('superseded_auth'\)[\s\S]*connection_superseded_during_auth/,
);
assert.match(connectBlock, /validatePolicySnapshot\(result\)/);
assert.match(connectBlock, /authenticatedPolicy\.policyRevision[\s\S]*< WailsSessionSecurityPrivate\.controlPlanePolicyRevision/);
assert.match(connectBlock, /commitPolicySnapshot\(authenticatedPolicy, reconnecting\)/);
assert.match(connectBlock, /authConfigurationReady = true/);
assert.match(connectBlock, /policySynchronized = true/);
assert.match(connectBlock, /type\(result\.connectionAttemptId\) ~= 'string'/);
assert.match(connectBlock, /#result\.connectionAttemptId ~= 24/);
assert.match(connectBlock, /not result\.connectionAttemptId:match\('\^\[0-9a-f\]\+\$'\)/);
const luaPolicyCommitPosition = connectBlock.indexOf(
  "WailsSessionSecurityPrivate.commitPolicySnapshot(authenticatedPolicy, reconnecting)",
);
const luaAuthReadyPosition = connectBlock.indexOf(
  "WailsSessionSecurityPrivate.authConfigurationReady = true",
);
const luaMarkAuthReadyPosition = connectBlock.indexOf(
  "ingress():wailsMarkAuthReady(result.connectionAttemptId)",
);
const luaPostCommitGenerationFencePosition = connectBlock.lastIndexOf(
  "WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration",
);
assert.ok(
  luaPolicyCommitPosition !== -1
    && luaAuthReadyPosition > luaPolicyCommitPosition
    && luaMarkAuthReadyPosition > luaAuthReadyPosition
    && luaPostCommitGenerationFencePosition > luaMarkAuthReadyPosition,
  "Lua must commit the authenticated snapshot/readiness before releasing buffered pushes, then detect a re-entrant resync",
);
assert.match(connectBlock, /markedReady ~= true[\s\S]*resyncAfterControlPlaneFault/);
assert.match(connectBlock, /connection_superseded_after_auth_commit/);

const nodeAbortConnectBlock = blockBetween(
  nodeTransport,
  "function abortConnectAttempt(attempt, reason)",
  "function connect(version, mode)",
);
const nodeSendBlock = blockBetween(
  nodeTransport,
  "function send(type, payload)",
  "function validEvidenceCaptureId(value)",
);
const nodeSettlePendingBlock = blockBetween(
  nodeTransport,
  "function settlePending(originSocket, requestId, type, ok, value)",
  "function abortConnectAttempt(attempt, reason)",
);
const nodeUpdateAckValidationBlock = blockBetween(
  nodeTransport,
  "function canonicalBase64Bytes(value, maxBytes, allowEmpty = false)",
  "function websocketMessageText(data)",
);
const nodeConnectBlock = blockBetween(
  nodeTransport,
  "function connect(version, mode)",
  "function deliverResult(requestId, result)",
);
const nodeMarkAuthReadyBlock = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsMarkAuthReady'",
  "registerPrivateExport('wailsDisconnect'",
);
const nodeGetUpdateBlock = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsGetUpdate'",
  "const WailsTransportV2 = (() => {",
);
const nodeIntegrityReportBlock = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsReportIntegrity'",
  "registerPrivateExport('wailsGetUpdate'",
);
const nodeIntegrityHashBlock = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsHashIntegrityContent'",
  "registerPrivateExport('wailsReportIntegrity'",
);
assert.match(nodeTransport, /const MAX_BUFFERED_PRECOMMIT_PUSHES = 64/);
assert.match(nodeTransport, /const MAX_BUFFERED_PRECOMMIT_PUSH_BYTES = 2 \* 1024 \* 1024/);
assert.match(nodeTransport, /const MAX_PENDING_ACKS = 128/);
assert.match(nodeTransport, /const MAX_OUTBOUND_REQUEST_BYTES = 512 \* 1024/);
assert.match(nodeTransport, /const MAX_REPORT_INTEGRITY_REQUEST_BYTES = 16 \* 1024/);
assert.match(nodeTransport, /const MAX_INTEGRITY_FILE_BYTES = 25 \* 1024 \* 1024/);
assert.match(nodeTransport, /const MAX_EVIDENCE_UPLOAD_REQUEST_BYTES = 6 \* 1024 \* 1024/);
assert.match(nodeSendBlock, /const targetSocket = socket/);
assert.match(nodeSendBlock, /MAX_PENDING_ACKS - RESERVED_CRITICAL_ACKS/);
assert.match(
  nodeSendBlock,
  /type === 'reportIntegrity'[\s\S]*MAX_REPORT_INTEGRITY_REQUEST_BYTES[\s\S]*type === 'evidenceUpload'[\s\S]*MAX_EVIDENCE_UPLOAD_REQUEST_BYTES[\s\S]*MAX_OUTBOUND_REQUEST_BYTES[\s\S]*const serializedBytes = Buffer\.byteLength\(serialized, 'utf8'\)[\s\S]*serializedBytes > outboundLimit[\s\S]*outbound_message_too_large/,
);
assert.match(
  nodeSendBlock,
  /type === 'evidenceUpload'[\s\S]*buffered \+ serializedBytes > MAX_SOCKET_BUFFERED_BYTES[\s\S]*evidence_upload_backpressured/,
);
assert.match(ingressWsProtocol, /INGRESS_ROUTINE_FRAME_MAX_BYTES = 512 \* 1024/);
assert.match(ingressWsProtocol, /INGRESS_INTEGRITY_FRAME_MAX_BYTES = 2 \* 1024 \* 1024/);
assert.match(
  ingressWsProtocol,
  /message\.type === "reportIntegrity"[\s\S]*return INGRESS_INTEGRITY_FRAME_MAX_BYTES/,
);
assert.match(ingressWs, /isIncomingMessageFrameSizeAllowed\(message, rawBytes\)/);
assert.match(
  nodeIntegrityReportBlock,
  /Buffer\.byteLength\(payloadJson, 'utf8'\) > MAX_REPORT_INTEGRITY_REQUEST_BYTES/,
);
assert.match(nodeIntegrityReportBlock, /invalid_integrity_payload/);
assert.match(
  nodeIntegrityHashBlock,
  /typeof content !== 'string'[\s\S]*Buffer\.byteLength\(content, 'utf8'\) > MAX_INTEGRITY_FILE_BYTES/,
);
assert.match(
  nodeIntegrityHashBlock,
  /nodeCrypto\.createHash\('sha256'\)\.update\(content, 'utf8'\)\.digest\('hex'\)/,
);

const currentIntegrityPayload = {
  protocol: "sha256-v1",
  version: "0.2.28",
  files: [
    ["fxmanifest.lua", manifest],
    ["stuff/server/server.lua", server],
    ["stuff/server/ingress.js", nodeTransport],
    ["stuff/client/client.lua", client],
    ["stuff/clientloader/clientloader.lua", read("Wails/stuff/clientloader/clientloader.lua")],
    ["stuff/shared/shared.lua", sharedLua],
    ["stuff/shared/shared.js", sharedJs],
    ["web/ui.html", nuiHtml],
    ["web/ui.js", nui],
  ].map(([path, content]) => ({
    path,
    sha256: crypto.createHash("sha256").update(content, "utf8").digest("hex"),
  })),
};
const currentIntegrityWireBytes = Buffer.byteLength(JSON.stringify({
  type: "reportIntegrity",
  requestId: `${"a".repeat(24)}-1`,
  payload: currentIntegrityPayload,
}), "utf8");
assert.ok(
  currentIntegrityWireBytes <= 16 * 1024,
  "the complete nine-file digest manifest must remain within its 16 KiB transport ceiling",
);
assert.equal(currentIntegrityPayload.files.length, 9);
assert.match(
  nodeSendBlock,
  /pendingById\.set\(requestId, \{ type, socket: targetSocket, resolve, reject, expiresAt \}\)/,
);
assert.match(
  nodeSendBlock,
  /try \{[\s\S]*targetSocket\.send\([\s\S]*\} catch \(error\) \{[\s\S]*pendingById\.delete\(requestId\)[\s\S]*clearTimeout\(expiresAt\)[\s\S]*reject\(error\)/,
);
assert.match(nodeSettlePendingBlock, /pending\.socket !== originSocket/);
assert.match(nodeSettlePendingBlock, /socket !== originSocket/);
assert.match(
  nodeUpdateAckValidationBlock,
  /if \(value\.upToDate\) \{\s*return hasOnlyKeys\(value, new Set\(\['upToDate'\]\)\)/,
);
assert.match(
  nodeUpdateAckValidationBlock,
  /hasOnlyKeys\(value, new Set\(\['upToDate', 'bundle'\]\)\)[\s\S]*validUpdateBundle\(value\.bundle\)/,
);
assert.match(
  nodeSettlePendingBlock,
  /type === 'getUpdate'[\s\S]*!validGetUpdateAck\(value\)[\s\S]*invalid_get_update_ack[\s\S]*abortSocketIfCurrent\(originSocket, 'invalid_get_update_ack'\)/,
);
assert.match(
  nodeSettlePendingBlock,
  /value\.upToDate === false && !verifyBundle\(value\.bundle\)[\s\S]*invalid_update_bundle_signature[\s\S]*abortSocketIfCurrent\(originSocket, 'invalid_update_bundle_signature'\)/,
);
assert.match(nodeGetUpdateBlock, /if \(!validGetUpdateAck\(data\)\)/);
assert.match(nodeGetUpdateBlock, /if \(data\.upToDate === true\)/);
assert.doesNotMatch(nodeGetUpdateBlock, /!data\s*\|\|\s*data\.upToDate/);
assert.match(nodeConnectBlock, /id: nodeCrypto\.randomBytes\(12\)\.toString\('hex'\)/);
assert.match(nodeConnectBlock, /if \(activeConnectAttempt !== attempt\) throw new Error\('connect_attempt_superseded'\)/);
assert.match(nodeConnectBlock, /connectionAttemptId: attempt\.id/);
assert.match(
  nodeConnectBlock,
  /activeConnectAttempt === attempt && !attempt\.luaReady[\s\S]*pendingPushes\.length >= MAX_BUFFERED_PRECOMMIT_PUSHES[\s\S]*pendingPushBytes \+ serializedBytes > MAX_BUFFERED_PRECOMMIT_PUSH_BYTES[\s\S]*pendingPushes\.push\(serialized\)[\s\S]*pendingPushBytes \+= serializedBytes/,
);
assert.match(
  nodeConnectBlock,
  /activeConnectAttempt !== attempt[\s\S]*attempt\.ws !== ws[\s\S]*socket !== ws[\s\S]*ws\.readyState !== 1[\s\S]*stale_connect_attempt/,
);
assert.match(nodeConnectBlock, /settlePending\(ws, message\.requestId/);
assert.match(
  nodeConnectBlock,
  /if \(controlPlaneWsState\) \{[\s\S]*controlPlaneOpenFrame\(controlPlaneWsState, buffer\)[\s\S]*\} else \{[\s\S]*rawMessage = websocketMessageText\(event\.data\)[\s\S]*\}[\s\S]*JSON\.parse\(rawMessage\)[\s\S]*catch \(_\) \{[\s\S]*abortConnectAttempt\(attempt, 'invalid_json'\)[\s\S]*return/,
  "a control-plane session must decrypt before JSON.parse; a legacy-update session must still fall back to plaintext",
);
assert.match(
  nodeConnectBlock,
  /!message[\s\S]*typeof message !== 'object'[\s\S]*Array\.isArray\(message\)[\s\S]*typeof message\.type !== 'string'[\s\S]*abortConnectAttempt\(attempt, 'invalid_message_envelope'\)[\s\S]*return/,
);
assert.match(
  nodeConnectBlock,
  /withTimeout\(operation, 10000, 'connect'\)\.catch\(\(error\) => \{\s*abortConnectAttempt\(attempt, 'connect_failed'\)/,
);
assert.match(nodeAbortConnectBlock, /if \(activeConnectAttempt === attempt\) activeConnectAttempt = null/);
assert.match(nodeAbortConnectBlock, /attempt\.pendingPushes\.length = 0/);
assert.match(nodeAbortConnectBlock, /attempt\.pendingPushBytes = 0/);
assert.match(nodeAbortConnectBlock, /if \(socket === attempt\.ws\)[\s\S]*socket = null[\s\S]*sessionInfo = null/);
assert.match(nodeMarkAuthReadyBlock, /attempt\.id !== attemptId/);
assert.match(nodeMarkAuthReadyBlock, /attempt\.luaReady = true/);
assert.match(nodeMarkAuthReadyBlock, /attempt\.pendingPushes\.splice\(0\)/);
assert.match(nodeMarkAuthReadyBlock, /attempt\.pendingPushBytes = 0/);
assert.match(nodeMarkAuthReadyBlock, /TriggerEvent\(internalEventName\('wails:push:' \+ message\.type\)/);

const policySyncBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.synchronizePolicy = function()",
  "local function logInitialConnectFailure(failure)",
);
assert.match(policySyncBlock, /ingress\(\):wailsGetPolicy\(requestId\)/);
assert.match(
  policySyncBlock,
  /local minimumRevision = WailsSessionSecurityPrivate\.controlPlanePolicyRevision[\s\S]*acceptAuthoritativePolicySnapshot\(\s*result\.data,\s*minimumRevision\s*\)/,
);
const authoritativePolicyAcceptBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot = function(",
  "WailsSessionSecurityPrivate.synchronizePolicy = function()",
);
assert.match(
  authoritativePolicyAcceptBlock,
  /function\(\s*snapshot,\s*minimumRevision\s*\)/,
);
assert.match(authoritativePolicyAcceptBlock, /validatePolicySnapshot\(snapshot\)/);
assert.match(
  authoritativePolicyAcceptBlock,
  /policy\.policyRevision < currentRevision/,
);
assert.match(
  authoritativePolicyAcceptBlock,
  /type\(minimumRevision\) == 'number'[\s\S]*policy\.policyRevision >= minimumRevision[\s\S]*return true/,
);
assert.match(authoritativePolicyAcceptBlock, /authoritative policy revision moved backwards/);
assert.match(authoritativePolicyAcceptBlock, /commitPolicySnapshot\(policy, true\)/);
assert.match(authoritativePolicyAcceptBlock, /policySynchronized = true\s*\n\s*openProtectionGate\(\)/);
const controlPlaneHeartbeatBlock = blockBetween(
  server,
  "local function heartbeat()",
  "local UPDATE_REQUIRED_FILES = {",
);
assert.match(
  controlPlaneHeartbeatBlock,
  /local minimumPolicyRevision = WailsSessionSecurityPrivate\.controlPlanePolicyRevision[\s\S]*acceptAuthoritativePolicySnapshot\(\s*result\.data,\s*minimumPolicyRevision\s*\)/,
);
assert.match(controlPlaneHeartbeatBlock, /if not connect\(\) then return false end/);
assert.match(
  controlPlaneHeartbeatBlock,
  /if not WailsSessionSecurityPrivate\.refreshBanListSafely\(\) then return false end/,
);
assert.match(server, /reconnectPollMs = 250/);
assert.match(server, /reconnectInitialBackoffMs = 250/);
assert.match(server, /reconnectMaximumBackoffMs = 15000/);
assert.match(server, /requestedReconnectDelayMs = 0/);
assert.match(
  server,
  /local nextRecoveryAt = GetGameTimer\(\)\s*\n\s*\+ WailsSessionSecurityPrivate\.reconnectInitialBackoffMs/,
);
assert.match(
  server,
  /Wait\(WailsSessionSecurityPrivate\.reconnectPollMs\)[\s\S]*wailsIsConnected\(\)[\s\S]*recoveryPending[\s\S]*timerReached\(now, nextRecoveryAt\)[\s\S]*requestedReconnectDelayMs[\s\S]*math\.max\([\s\S]*recoveryBackoffMs[\s\S]*requestedDelayMs[\s\S]*recoveryBackoffMs \* 2/,
);
assert.match(
  nodeTransport,
  /function retryAfterMilliseconds\(headers\)[\s\S]*headers\['retry-after'\][\s\S]*Date\.parse\(value\)[\s\S]*AUTH_RATE_LIMIT_MAX_RETRY_MS/,
);
assert.match(
  nodeTransport,
  /const rateLimited = res\.statusCode === 429[\s\S]*const errorCode = rateLimited[\s\S]*\? 'rate_limited'[\s\S]*retryAfterMs: retryAfterMilliseconds\(res\.headers\)[\s\S]*AUTH_RATE_LIMIT_DEFAULT_RETRY_MS/,
);
assert.match(
  nodeTransport,
  /Number\.isInteger\(err\.retryAfterMs\)[\s\S]*retryAfterMs: err\.retryAfterMs/,
);
assert.match(
  nodeTransport,
  /function validLegacyDetectionPolicy\(value\)[\s\S]*if \(value === undefined\) return true;[\s\S]*Object\.keys\(value\)\.length > 64/,
);
assert.match(
  nodeTransport,
  /function validPolicySnapshot\(value\)[\s\S]*validLegacyDetectionPolicy\(value\.legacyDetectionPolicy\)/,
);
assert.match(
  nodeTransport,
  /function validAuthResponse\(value\)[\s\S]*'sessionMode'[\s\S]*'capabilities'[\s\S]*AUTH_CAPABILITIES\.every/,
);
assert.doesNotMatch(
  blockBetween(nodeTransport, "function validAuthResponse(value)", "function validConnectedMessage(value)"),
  /configuration|runtimeSettings|legacyDetectionPolicy/,
);
assert.match(
  nodeTransport,
  /function validConnectedMessage\(value\)[\s\S]*'legacyDetectionPolicy'[\s\S]*validPolicySnapshot\(value\)/,
);
assert.doesNotMatch(
  nui,
  /setInterval\(\(\) => console\.log\(legacyDevtoolsProbe\)/,
  "the default-disabled legacy DevTools detector must not spam the FiveM F8 console",
);
assert.match(
  nui,
  /fetch\(`https:\/\/\$\{GetParentResourceName\(\)\}\/legacy_devtools_config`[\s\S]*browserCapability: webrtcBrowserCapability[\s\S]*body\.enabled === true[\s\S]*console\.log\(legacyDevtoolsProbe\)/,
);
const legacyDevtoolsCallbacks = blockBetween(
  client,
  "local function hasAuthorizedLegacyDevtoolsBrowser(data)",
  "threadRuntime.create(function()",
);
assert.match(legacyDevtoolsCallbacks, /data\.browserCapability == webrtcBrowserCapability/);
assert.match(legacyDevtoolsCallbacks, /invalid_browser_capability/);
assert.match(legacyDevtoolsCallbacks, /internalRegisterNUICallback\('legacy_devtools_config'[\s\S]*enabled = enabled\('AntiDevTools'\)/);
assert.match(nui, /legacy_devtools`[\s\S]*browserCapability: webrtcBrowserCapability/);
const retryAfterParserBlock = blockBetween(
  nodeTransport,
  "function retryAfterMilliseconds(headers)",
  "// Capability negotiation deliberately lives",
);
const retryAfterMilliseconds = new Function(
  `
    const AUTH_RATE_LIMIT_MAX_RETRY_MS = 5 * 60 * 1000;
    ${retryAfterParserBlock}
    return retryAfterMilliseconds;
  `,
)();
assert.equal(retryAfterMilliseconds({ "retry-after": "2" }), 2000);
assert.equal(retryAfterMilliseconds({ "retry-after": "0" }), 250);
assert.equal(retryAfterMilliseconds({ "retry-after": "999999" }), 300000);
assert.equal(retryAfterMilliseconds({ "retry-after": "not-a-delay" }), null);
assert.match(nodeTransport, /registerPrivateExport\('wailsGetPolicy'/);
assert.match(server, /or not WailsSessionSecurityPrivate\.policySynchronized/);
assert.equal(
  server.split("WailsSessionSecurityPrivate.resolveDetectionConfig(").length - 1,
  3,
  "both the encrypted report and authenticated heartbeat witness must resolve the same bounded policy history",
);
assert.doesNotMatch(server, /previousDetectionConfig(?:Revision|ExpiresAt)?/);
for (const policyReportBlock of [
  reportHandler,
  blockBetween(server, "local function handleHeartbeatDetectionReportWitness", "local function describeHeartbeatPacketValue(value)"),
]) {
  const unresolvedStart = policyReportBlock.indexOf("if not reportConfig then");
  assert.notEqual(unresolvedStart, -1, "missing unresolved policy-revision branch");
  const unresolvedTail = policyReportBlock.slice(unresolvedStart, unresolvedStart + 700);
  assert.match(unresolvedTail, /disconnectClientSession/);
  assert.doesNotMatch(
    unresolvedTail,
    /detection-report:ack|markReceivedDetectionReportId/,
    "an unadmitted report must not be ACKed or marked delivered",
  );
}
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.pushDetectionConfig\(target\)[\s\S]*?'wails:detection-config:update',\s*target,\s*sessionTokens\[target\],\s*WailsSessionSecurityPrivate\.detectionConfigRevision,\s*detectionConfig,\s*WailsSessionSecurityPrivate\.legacyDetectionPolicy/,
);
const configurationUpdateHandler = blockBetween(
  client,
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionConfigUpdate)",
  "internalRegisterNetEvent('wails:init')",
);
assert.match(
  configurationUpdateHandler,
  /internalAddEventHandler\(AUTHORITATIVE_CLIENT_EVENTS\.detectionConfigUpdate, function\(\s*token,\s*revision,\s*configuration,\s*legacyPolicy/,
);
assert.match(
  configurationUpdateHandler,
  /if not isAuthoritativeServerEvent\('detection-config-update'\) or token ~= sessionToken then return end/,
);
assert.match(configurationUpdateHandler, /if not isValidPolicyRevision\(revision\) then/);
assert.match(configurationUpdateHandler, /'invalid-detection-config-revision'/);
assert.match(configurationUpdateHandler, /if revision < detectionConfigRevision then return end/);
assert.match(configurationUpdateHandler, /local cleanConfig = sanitizeDetectionConfig\(configuration\)/);
assert.match(configurationUpdateHandler, /Trusted\.sanitizeLegacyDetectionPolicy\(legacyPolicy\)/);
assert.match(
  configurationUpdateHandler,
  /Trusted\.ReportClientProtocolFailure\('invalid-detection-config'\)/,
);
assert.match(
  configurationUpdateHandler,
  /if revision == detectionConfigRevision and \([\s\S]*not detectionConfigsEqual\(cleanConfig, detectionConfig\)[\s\S]*detectionConfigFingerprint\(cleanConfig, cleanLegacyPolicy\)/,
);
assert.match(configurationUpdateHandler, /'detection-config-revision-collision'/);
assert.doesNotMatch(client, /secureControlHandlers\.detection_config_update/);
assert.match(configurationUpdateHandler, /updateDetectionConfigBaseline\(detectionConfig\)/);
assert.match(configurationUpdateHandler, /detectionConfigRevision = revision/);
assert.match(configurationUpdateHandler, /trustedDetectionConfigRevision = revision/);
assert.match(configurationUpdateHandler, /trustedDetectionConfigView = trustedWailsTable\.DetectionConfig/);

// One named-vs-raw mismatch is not permanent-ban proof. Keep the same target selected and require
// three consecutive mismatches before latching the fixed hard-context code; call/ped availability
// failures remain non-tamper diagnostics.
const nativeCrossCheck = blockBetween(
  client,
  "local nativeCrossCheckConfig",
  "local transportBacking = {}",
);
assert.match(nativeCrossCheck, /enabled = true/);
// The server's pulse baseline requires every lane to advance PAST the counter it saw on the first
// heartbeat. This loop's boot pass falls inside that baseline, so at a flat 15s cadence the joining
// player stayed in the spawn isolation bucket for ~32s waiting on this one lane. The warmup has to
// stay strictly shorter than the steady interval, and it must not replace it.
assert.match(nativeCrossCheck, /warmupPasses = 4,/);
assert.match(nativeCrossCheck, /warmupIntervalMs = 1000,/);
assert.match(
  nativeCrossCheck,
  /if completedPasses < nativeCrossCheckConfig\.warmupPasses then[\s\S]{0,200}?Trusted\.Citizen\.Wait\(nativeCrossCheckConfig\.warmupIntervalMs\)[\s\S]{0,80}?else[\s\S]{0,80}?Trusted\.Citizen\.Wait\(nativeCrossCheckConfig\.intervalMs\)/,
  "the warmup must fall back to the steady interval once its passes are spent",
);
const crossCheckWarmupMs = Number(nativeCrossCheck.match(/warmupIntervalMs = (\d+),/)[1]);
const crossCheckIntervalMs = Number(nativeCrossCheck.match(/intervalMs = (\d+),/)[1]);
assert.ok(
  crossCheckWarmupMs < crossCheckIntervalMs,
  "a warmup at or above the steady interval would defeat its own purpose",
);

assert.match(nativeCrossCheck, /local REQUIRED_CONSECUTIVE_MISMATCHES = 3/);
assert.match(nativeCrossCheck, /streak >= REQUIRED_CONSECUTIVE_MISMATCHES/);
assert.match(nativeCrossCheck, /reportTamper\('native-cross-check-confirmed', target\.name\)/);
assert.doesNotMatch(nativeCrossCheck, /trustedBanPlayer|native-cross-check-mismatch|native-cross-check-ban-path/);
assert.doesNotMatch(nativeCrossCheck, /secureSend,\s*['"]native_cross_check['"]/);
assert.doesNotMatch(server, /native_cross_check|nativecrosscheck|handleNativeCrossCheck/);

// Pre-session/bootstrap and unauthenticated static tamper carriers are fail-closed containment
// inputs, never direct durable-ban inputs.
const bootstrapCompromiseHandler = blockBetween(
  server,
  "RegisterServerEvent('wails:bootstrapCompromised')",
  "wails:nativeTampered",
);
assert.match(bootstrapCompromiseHandler, /WailsSessionSecurityPrivate\.disconnectClientSession\(/);
assert.doesNotMatch(bootstrapCompromiseHandler, /reportAndBanPlayer|queueOfflineBan/);
const staticTamperContainmentHandler = blockBetween(
  server,
  "RegisterServerEvent('wails:nativeTampered')",
  "RegisterServerEvent('wails:scriptError')",
);
assert.match(staticTamperContainmentHandler, /heartbeatContainment\.isolate\(src\)/);
assert.doesNotMatch(staticTamperContainmentHandler, /reportAndBanPlayer|queueOfflineBan/);
const clientTamperPolicyBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.provenClientTamperContexts = {",
  "local function handleHeartbeatDetectionReportWitness",
);
for (const hardContext of [
  "chunk-environment-upvalue",
  "global-environment-slot",
  "global-library-member",
  "closure-upvalue",
  "state-bag-token-write",
]) {
  assert.match(clientTamperPolicyBlock, new RegExp(`\\['${hardContext}'\\] = true`));
}
assert.match(clientTamperPolicyBlock, /context == 'debug-private-reference' and detail == 'identity'/);
assert.match(clientTamperPolicyBlock, /return false, nil/);
assert.match(clientTamperPolicyBlock, /WailsSessionSecurityPrivate\.disconnectClientSession\(/);
assert.match(clientTamperPolicyBlock, /reportAndBanPlayer\(/);
assert.match(
  clientTamperPolicyBlock,
  /logPlayerWarn\([\s\S]*disconnecting %s after inconclusive client integrity finding via %s: %s/,
  "authenticated reconnect-only findings must remain visible in the operator console",
);
for (const softContext of [
  "primitive-provenance",
  "native-exec-bootstrap",
  "native-exec-unisolated",
  "execution-anomaly-threshold",
  "watchdog-error",
  "nui-send",
  "native-cross-check-confirmed",
  "critical-closure-environment",
  "public-closure-upvalue",
]) {
  assert.doesNotMatch(
    clientTamperPolicyBlock,
    new RegExp(`\\['${softContext}'\\] = true`),
    `${softContext} must remain reconnect-only and fail closed`,
  );
}
assert.match(
  client,
  /if contextText ~= 'native-exec-unisolated'\s*\n\s*and not latchedTamperSet\[finding\]/,
  "a blocked unisolated native call must remain visible through the static carrier without becoming a terminal heartbeat finding",
);

// Post-bootstrap wrappers and raw proxy shadows are restored and reported through the captured
// TriggerServerEvent reference, not through the public slot being inspected.
assert.match(client, /global-native-slot/);
assert.match(client, /(?:Trusted\.rawset|sweepRawset|tickRawset)\(globalEnvironment, name, trusted\)/);
assert.match(client, /native-shadow/);
assert.match(client, /Trusted\.pcall\(trustedTriggerServerEvent, 'wails:nativeTampered'/);
assert.match(client, /local trustedWailsTable = Wails/);
assert.match(client, /(?:Trusted\.rawset|sweepRawset|tickRawset)\(globalEnvironment, '_G', globalEnvironment\)/);
assert.match(client, /local Wails = \{\}/);
assert.match(client, /rawset\(globalEnvironment, 'Wails', nil\)/);
assert.match(client, /(?:Trusted\.rawget|sweepRawget|tickRawget)\(globalEnvironment, 'Wails'\) ~= nil/);
assert.match(client, /(?:Trusted\.rawset|sweepRawset|tickRawset)\(globalEnvironment, 'Wails', nil\)/);
assert.doesNotMatch(client, /rawset\(globalEnvironment, 'Wails', Wails\)/);
assert.match(client, /reportTamper\('global-environment-slot', '_G'\)/);
assert.match(client, /reportTamper\('global-environment-slot', 'Wails'\)/);

// Bootstrap must reject both deleted primitives and common no-op replacements before treating them
// as trusted references. A surviving table with a poisoned debug/json/Citizen member is equally a
// compromise, not a harmless partial environment.
assert.match(client, /local primitiveProbeOk, primitiveProbePassed = bootstrapPcall\(function\(\)/);
assert.match(client, /signalBootstrapCompromise\('primitive-semantics'\)/);
assert.match(client, /bootstrapRawset\(probeTable, probeKey, probeValue\)/);
assert.match(client, /local libraryProbeOk, libraryProbeFailure = bootstrapPcall\(function\(\)/);
assert.match(client, /if string\.lower\('WAILS'\) ~= 'wails' then return 'string\.lower' end/);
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
// The probe must still prove that debug.getupvalue can reach a known captured value, but it may no
// longer assume a fixed index: Luraph strips upvalue names, and an unobfuscated build carries an
// extra _ENV cell because VM(NONE) is a real global read until the obfuscator consumes it.
assert.match(client, /debug\.getupvalue\(debugProbe, probeIndex\)/);
assert.match(client, /if upvalueValue == captured then capturedFound = true end/);
// debugProbe must stay literal/unvirtualized under Luraph (2026-07-25, confirmed root cause of the
// real-build false-ban: a virtualized debugProbe's real upvalues are Luraph's own interpreter
// state, not this file's `captured`, so debug.getupvalue was truthfully describing a different
// closure than the one the check meant to test) - without VM(NONE) this regresses silently.
assert.match(client, /local debugProbeOk, debugProbeFault = \(function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\)/);
assert.match(client, /Citizen\.SetEventRoutine/);
assert.match(client, /Citizen\.SetBoundaryRoutine/);
// A forwarding Lua wrapper installed before Wails starts must not pass merely because it preserves
// ordinary primitive behavior. The bootstrap admits only the expected non-dumpable C/runtime
// standard-library closures, using string.dump and debug.getinfo as independent provenance probes.
assert.match(client, /local bootstrapStringDump = string and string\.dump/);
assert.match(client, /local bootstrapDebugGetInfo = debug and debug\.getinfo/);
assert.match(client, /string\.dump, function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\) return true end, true/);
assert.match(client, /local function isTrustedRuntimePrimitive\(fn\)/);
assert.match(client, /local dumpOk = bootstrapPcall\(bootstrapStringDump, fn, true\)/);
assert.match(client, /info\.what == 'C'/);
assert.match(client, /signalBootstrapCompromise\('primitive-provenance:' \.\. primitive\[1\]\)/);
const provenancePrimitiveBlock = blockBetween(
  client,
  "local provenancePrimitives = {",
  "for i = 1, #provenancePrimitives do",
);
for (const stablePrimitive of [
  "'type'",
  "'pcall'",
  "'string.lower'",
  "'string.dump'",
  "'table.remove'",
  "'math.min'",
  "'debug.getinfo'",
]) {
  assert.match(
    provenancePrimitiveBlock,
    new RegExp(stablePrimitive.replace(".", "\\.")),
    `stable ${stablePrimitive} must retain the strict C/runtime provenance pass`,
  );
}
for (const intentionallyMissingCfxDebugPrimitive of [
  "'debug.setupvalue'",
  "'debug.gethook'",
  "'debug.sethook'",
]) {
  assert.doesNotMatch(
    provenancePrimitiveBlock,
    new RegExp(intentionallyMissingCfxDebugPrimitive.replace(".", "\\.")),
    `${intentionallyMissingCfxDebugPrimitive} is intentionally absent from stock Cfx and must not reject a clean client`,
  );
}
for (const [label, value] of [
  ["xpcall", "bootstrapXpcall"],
  ["tonumber", "bootstrapTonumber"],
  ["error", "bootstrapError"],
  ["load", "bootstrapLoad"],
  ["table.pack", "table.pack"],
  ["table.unpack", "table.unpack"],
  ["table.sort", "table.sort"],
  ["math.random", "math.random"],
  ["math.max", "math.max"],
  ["math.abs", "math.abs"],
  ["math.sin", "math.sin"],
  ["math.cos", "math.cos"],
  ["math.sqrt", "math.sqrt"],
  ["coroutine.running", "coroutine.running"],
  ["coroutine.status", "coroutine.status"],
  ["json.encode", "json.encode"],
  ["json.decode", "json.decode"],
  ["Citizen.CreateThread", "Citizen.CreateThread"],
  ["Citizen.CreateThreadNow", "Citizen.CreateThreadNow"],
  ["Citizen.Wait", "Citizen.Wait"],
]) {
  assert.match(
    provenancePrimitiveBlock,
    new RegExp(`\\{\\s*'${label.replaceAll(".", "\\.")}',\\s*${value.replaceAll(".", "\\.")}\\s*\\}`),
    `${label} must use the strict C/runtime provenance pass before it receives private Wails state`,
  );
}
for (const artifactSpecificPrimitive of [
  "Citizen.InvokeNative",
  "Citizen.InvokeNative2",
  "Citizen.GetNative",
  "Citizen.LoadNative",
]) {
  assert.doesNotMatch(
    provenancePrimitiveBlock,
    new RegExp(artifactSpecificPrimitive.replace(".", "\\.")),
    `${artifactSpecificPrimitive} must remain behind its artifact-specific admission fence`,
  );
}
for (const requiredBootstrap of ["'xpcall'", "'tonumber'", "'error'", "'load'"]) {
  assert.match(client, new RegExp(requiredBootstrap));
}
assert.match(client, /'AddEventHandler', 'RemoveEventHandler'/);
assert.match(client, /'json', 'coroutine', 'Citizen'/);
assert.match(client, /bootstrapType\(coroutine\.running\) ~= 'function'/);
assert.match(client, /coroutine\.status\(runningThread\) ~= 'running'/);
assert.match(client, /bootstrapRawget\(bootstrapGlobal, 'CreateThread'\) ~= Citizen\.CreateThread/);
assert.match(client, /bootstrapRawget\(bootstrapGlobal, 'Wait'\) ~= Citizen\.Wait/);
assert.match(client, /if math\.abs\(-3\) ~= 3 then return 'math\.abs' end/);
assert.match(client, /local packed = table\.pack\('W', 'ails'\)/);
assert.match(client, /table\.sort\(sortable\)/);
assert.match(client, /if math\.abs\(-3\) ~= 3 then return 'math\.abs' end/);
assert.match(client, /local loaded = bootstrapLoad\('return 17'/);
// A hook already installed on the main bootstrap coroutine can inspect private closures before
// any child watchdog gets its first turn. The bootstrap must use the proven raw debug primitives,
// clear and verify that hook, report it, and abort rather than initializing session material.
assert.match(client, /local bootstrapDebugGetHook = debug and debug\.gethook/);
assert.match(client, /local bootstrapDebugSetHook = debug and debug\.sethook/);
const bootstrapHookFence = blockBetween(
  client,
  "local bootstrapGetHookType = bootstrapType(bootstrapDebugGetHook)",
  "local globalEnvironment = _G",
);
assert.match(bootstrapHookFence, /bootstrapGetHookType == 'nil' and bootstrapSetHookType == 'nil'/);
assert.match(bootstrapHookFence, /bootstrap-debug-hook-api/);
assert.match(bootstrapHookFence, /bootstrapPcall\(bootstrapDebugSetHook\)/);
assert.match(bootstrapHookFence, /hookVerifyOk, remainingHook = bootstrapPcall\(bootstrapDebugGetHook\)/);
assert.match(bootstrapHookFence, /remainingHook == nil/);
assert.match(bootstrapHookFence, /'preexisting-debug-hook'/);
assert.match(bootstrapHookFence, /'preexisting-debug-hook-clear-failed'/);
assert.match(
  bootstrapHookFence,
  /if preexistingHook ~= nil then[\s\S]*bootstrapPcall\(bootstrapDebugSetHook\)[\s\S]*signalBootstrapCompromise\(/,
);

// `_ENV` is a lexical chunk upvalue rather than an `_G` slot. Capture it before even the Luraph
// development shim and the file-level attribute run (v15 requires that attribute as the first statement
// of the file), then monitor it from a non-virtualized closure that can restore a nil
// upvalue and report through already-localized primitives without performing a global lookup.
assert.match(client, /local trustedChunkEnvironment = _ENV/);
{
  // v15 requires LPH_ATTRIBUTES(ERROR_HANDLING(false)) as the first statement of the file, and the
  // unobfuscated build needs its dev shim ahead of it; nothing else may run before the capture.
  const attributeLine = "LPH_ATTRIBUTES(ERROR_HANDLING(false))\n";
  const afterAttribute = client.slice(client.indexOf(attributeLine) + attributeLine.length);
  assert.match(
    afterAttribute,
    /^(?:[ \t]*(?:--[^\n]*)?\n)*local trustedChunkEnvironment = _ENV/,
    "the chunk environment must be captured before any other executable Wails client code",
  );
}
const chunkEnvironmentGuard = blockBetween(
  client,
  "local chunkEnvironmentGuard = function() LPH_ATTRIBUTES(VM(NONE))",
  "Trusted.pcall(threadRuntime.create, chunkEnvironmentGuard)",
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
assert.match(client, /local lazyNativeIndex =/);
assert.match(client, /pcall\(lazyNativeIndex, globalEnvironment, name\)/);
const dynamicFunctionResolverBlock = blockBetween(
  client,
  "local protectedDynamicFunctions = {}",
  "local publicNativeBacking = {}",
);
assert.match(
  dynamicFunctionResolverBlock,
  /if name == 'TriggerEventInternal' then[\s\S]*?local previousValue = rawget\(globalEnvironment, name\)[\s\S]*?rawset\(globalEnvironment, name, nil\)[\s\S]*?pcall\(lazyNativeIndex, globalEnvironment, name\)[\s\S]*?rawget\(globalEnvironment, name\) == loadedValue/,
  "TriggerEventInternal must be re-resolved with its raw slot absent instead of inheriting a preboot shadow",
);
assert.match(
  dynamicFunctionResolverBlock,
  /else\s*\n\s*rawset\(globalEnvironment, name, previousValue\)\s*\n\s*nativeSnapshot\[name\] = nil/,
  "an incompatible TriggerEventInternal resolver must restore the host slot but fail the private baseline closed",
);

const dynamicBridgeResolveVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(dynamicBridgeResolveVm);
const dynamicBridgeResolveVector = `
  local fakeCalls, genuineCalls = 0, 0
  local fake = function() fakeCalls = fakeCalls + 1 end
  local genuine = function() genuineCalls = genuineCalls + 1 end
  local environment = { TriggerEventInternal = fake }

  local function admittedLazyLoader(target, name)
    local value = rawget(target, name)
    if not value and name == 'TriggerEventInternal' then
      rawset(target, name, genuine)
      value = genuine
    end
    return value
  end

  local naiveCapture = admittedLazyLoader(environment, 'TriggerEventInternal')
  local previousValue = rawget(environment, 'TriggerEventInternal')
  rawset(environment, 'TriggerEventInternal', nil)
  local ok, loadedValue = pcall(admittedLazyLoader, environment, 'TriggerEventInternal')
  local trustedCapture = nil
  if ok and type(loadedValue) == 'function'
      and rawget(environment, 'TriggerEventInternal') == loadedValue then
    trustedCapture = loadedValue
  else
    rawset(environment, 'TriggerEventInternal', previousValue)
  end

  naiveCapture()
  trustedCapture()
  return naiveCapture == fake, trustedCapture == genuine,
    rawget(environment, 'TriggerEventInternal') == genuine,
    fakeCalls, genuineCalls
`;
assert.equal(
  lauxlib.luaL_loadstring(dynamicBridgeResolveVm, to_luastring(dynamicBridgeResolveVector)),
  lua.LUA_OK,
  "preseeded TriggerEventInternal resolver vector must compile",
);
assert.equal(
  lua.lua_pcall(dynamicBridgeResolveVm, 0, 5, 0),
  lua.LUA_OK,
  "preseeded TriggerEventInternal resolver vector must run",
);
for (let index = -5; index <= -3; index += 1) {
  assert.equal(lua.lua_toboolean(dynamicBridgeResolveVm, index), true);
}
assert.equal(lua.lua_tointeger(dynamicBridgeResolveVm, -2), 1);
assert.equal(lua.lua_tointeger(dynamicBridgeResolveVm, -1), 1);
lua.lua_close(dynamicBridgeResolveVm);

// The lazy loader itself is an admission root: a preboot `_G` metatable replacement otherwise
// selects every later "trusted" named native. Admit the genuine Cfx loader before the snapshot,
// verify its runtime source and proven primitive upvalues before the synchronous snapshot re-read.
const lazyNativeAdmissionFence = blockBetween(
  client,
  "local nativeLoaderReady = false",
  "local globalEnvironment = _G",
);
assert.match(lazyNativeAdmissionFence, /source == 'citizen:\/scripting\/lua\/natives_loader\.lua'/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\.rg == bootstrapRawget/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\.rs == bootstrapRawset/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\.type == bootstrapType/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\.load == bootstrapLoad/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\._ln == Citizen\.LoadNative/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\.nilCache/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalues\.nativeEnv/);
assert.match(lazyNativeAdmissionFence, /loaderUpvaluesExact/);
assert.match(lazyNativeAdmissionFence, /loaderUpvalueCount == 7/);
assert.match(lazyNativeAdmissionFence, /signalBootstrapCompromise\('lazy-native-loader-provenance:' \.\. nativeLoaderDetail\)/);
assert.match(lazyNativeAdmissionFence, /nativeLoaderDetail = \(source == 'citizen:\/scripting\/lua\/natives_loader\.lua' and 'S' or 's'\)/);
assert.match(
  client,
  /local mtOk, globalMetatable = pcall\(debug\.getmetatable, globalEnvironment\)[\s\S]*pcall\(lazyNativeIndex, globalEnvironment, name\)/,
);
assert.ok(
  client.indexOf("pcall(lazyNativeIndex, globalEnvironment, name)")
    < client.indexOf("protectedDynamicFunctions[name] = value"),
  "dynamic natives must consult Cfx's admitted lazy loader before baselining",
);
const dynamicNamesBlock = blockBetween(
  client,
  "local PROTECTED_DYNAMIC_FUNCTION_NAMES = {",
  "local protectedDynamicFunctions",
);
const protectedDynamicNames = new Set(
  [...dynamicNamesBlock.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
);
const clientWithoutLuaLineComments = client.replace(/--[^\r\n]*/g, "");
for (const name of protectedDynamicNames) {
  assert.doesNotMatch(
    clientWithoutLuaLineComments,
    new RegExp(`(?<![.:A-Za-z0-9_])${name}\\s*\\(`),
    `publicly denied dynamic native still has a legitimate bare client.lua call site: ${name}`,
  );
}
for (const requiredName of [
  "GetGameTimer", "PlayerPedId", "PlayerId", "GetEntityCoords", "GetEntityModel",
  "GetSelectedPedWeapon", "GetGameplayCamCoord", "GetGameplayCamRot", "GetPlayerInvincible",
  "GetEntityProofs", "NetworkGetEntityOwner", "LoadResourceFile", "CancelEvent",
  "GetPlayerPed", "IsControlPressed", "SetStateBagValue",
  "QuitGame", "DeleteVehicle", "DeleteObject", "DeletePed", "RemoveWeaponFromPed",
  "GetResourceKvpString", "SetResourceKvp", "DeleteResourceKvp",
]) {
  assert.ok(protectedDynamicNames.has(requiredName), `missing protected dynamic function: ${requiredName}`);
}
for (const match of client.matchAll(/\{ name = '([A-Za-z0-9_]+)'/g)) {
  assert.ok(protectedDynamicNames.has(match[1]), `native-watch dependency is not pinned: ${match[1]}`);
}
const clientCodeWithoutLineComments = client.replace(/--[^\r\n]*/g, "");
for (const match of clientCodeWithoutLineComments.matchAll(/(?<![\.:A-Za-z0-9_])([A-Z][A-Za-z0-9_]*)\s*\(/g)) {
  // LPH_ATTRIBUTES/VM/PRESET/ERROR_HANDLING are consumed by Luraph at build time; their development shims are
  // intentionally inert. They are not FiveM natives that belong in the dynamic-native baseline.
  if (["TriggerServerEvent", "LPH_ATTRIBUTES", "VM", "PRESET", "ERROR_HANDLING"].includes(match[1])) continue;
  assert.ok(protectedDynamicNames.has(match[1]), `bare client native call is not pinned: ${match[1]}`);
}
const protectedGlobalsBlock = blockBetween(
  client,
  "local protectedGlobalFunctions = {",
  "local function repairProtectedMetatable",
);
const protectedGlobalNames = new Set(
  [...protectedGlobalsBlock.matchAll(/'([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
);
for (const requiredName of [
  "rawget", "rawset", "type", "tostring", "pairs", "next", "ipairs", "pcall", "xpcall",
  "assert", "collectgarbage", "error", "setmetatable", "tonumber", "CreateThreadOld",
  "DuplicateFunctionReference", "DeleteFunctionReference", "encode", "decode", "rawencode", "rawdecode",
]) {
  assert.ok(protectedGlobalNames.has(requiredName), `missing protected global function: ${requiredName}`);
}
assert.match(
  protectedGlobalsBlock,
  /Trusted\.rawget\(globalEnvironment, name\) == value/,
  "only values that still occupy a real global slot may join the public-global watchdog",
);

// nativeSnapshot also carries private Wails authority mirrors. They are deliberately not globals;
// adding one to protectedGlobalFunctions makes the watchdog write its own missing _G slot and then
// report global-native-slot on a clean join. Exercise the production enumeration with both shapes.
const protectedGlobalsVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(protectedGlobalsVm);
const protectedGlobalsVector = `
  local publicBridge = function() end
  local privatePulseReader = function() return 0 end
  local globalEnvironment = { PublicBridge = publicBridge }
  local nativeSnapshot = {
    PublicBridge = publicBridge,
    __wailsGameplayThreadPulseReader = privatePulseReader,
    __wailsPrivateAuthority = function() end,
  }
  local Trusted = { next = next, type = type, rawget = rawget }
  ${protectedGlobalsBlock}
  return protectedGlobalFunctionSet.PublicBridge == true,
    protectedGlobalFunctionSet.__wailsGameplayThreadPulseReader == nil,
    protectedGlobalFunctionSet.__wailsPrivateAuthority == nil,
    globalEnvironment.__wailsGameplayThreadPulseReader == nil
`;
assert.equal(
  lauxlib.luaL_loadstring(protectedGlobalsVm, to_luastring(protectedGlobalsVector)),
  lua.LUA_OK,
  "private native-snapshot authority filter must compile",
);
assert.equal(
  lua.lua_pcall(protectedGlobalsVm, 0, 4, 0),
  lua.LUA_OK,
  "private native-snapshot authority filter must run",
);
for (let stackIndex = -4; stackIndex <= -1; stackIndex += 1) {
  assert.equal(lua.lua_toboolean(protectedGlobalsVm, stackIndex), true);
}
lua.lua_close(protectedGlobalsVm);
// The user-owned Noclip block is reviewed separately from the executable native-call baseline.
// This works whether the block is temporarily disabled with --[[ ... ]] or active in a local test.
const clientLineEnding = client.includes("\r\n") ? "\r\n" : "\n";
const noclipStartText = `threadRuntime.create(function()${clientLineEnding}    local state = {`;
const noclipStartIndex = client.indexOf(noclipStartText);
assert.notEqual(noclipStartIndex, -1, `missing Noclip block start: ${noclipStartText}`);
const noclipEndText = `${clientLineEnding}end, 'noClipV1V15')${clientLineEnding}`;
const noclipEndIndex = client.indexOf(noclipEndText, noclipStartIndex + noclipStartText.length);
assert.notEqual(noclipEndIndex, -1, "missing Noclip block end");
const noclipDraft = client.slice(noclipStartIndex, noclipEndIndex);
const clientWithoutNoclip = client.slice(0, noclipStartIndex)
  + client.slice(noclipEndIndex + noclipEndText.length);
const clientWithoutLineComments = clientWithoutNoclip.replace(/--[^\r\n]*/g, "");
const allowedNativeMembers = new Set([
  "AddEventHandler", "CreateThread", "debug", "getmetatable", "ipairs", "json", "pcall", "print",
  "GetAmmoInClip", "GetCurrentPedWeapon", "GetEntityProofs", "GetGroundZFor_3dCoord",
  "GetActiveScreenResolution", "GetHashKey", "GetMaxAmmo", "GetModelDimensions", "GetNuiCursorPosition",
  "GetPedLastWeaponImpactCoord", "GetGameTimer",
  "RegisterNetEvent", "RegisterNUICallback", "SendNUIMessage", "setmetatable", "string",
  "table", "tonumber", "tostring", "TriggerServerEvent", "type", "Wait",
]);
for (const match of clientWithoutLineComments.matchAll(/\bNative\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
  assert.ok(allowedNativeMembers.has(match[1]), `unsafe or unreviewed Native snapshot member: ${match[1]}`);
}

// A frozen library entry is a proxy, not the original global table. Comparing _G.json directly
// against nativeSnapshot.json caused a deterministic false ban on the first watchdog tick.
assert.match(client, /local originalTableIdentities = \{\}/);
assert.match(client, /local frozenTableBaselines = \{\}/);
assert.match(client, /originalTableIdentities\[name\] = value/);
assert.match(client, /frozenTableBaselines\[name\] = baseline/);
assert.match(client, /not sweepSame\(sweepRawget\(globalEnvironment, tableName\), original\)/);
assert.doesNotMatch(
  client,
  /sweepRawget\(globalEnvironment, tableName\) ~= original/,
  "a table slot must be compared with rawequal: an __eq on a planted table answers a plain comparison",
);
// Both watchdog bodies read and write through aliases bound once per sub-tick. What the literal
// Trusted.* form exists to guarantee is that the sweep restores through the trusted primitive
// rather than a bare global, so that is asserted directly: the aliases are bound from exactly
// those slots, and the body they live in never yields, so nothing can swap a Trusted slot between
// the binding and its use.
//
// This used to also pin that the alias stayed confined to two loops. That confinement was only a
// proxy for the property above, and the weaker of the two - it said nothing about staleness, and
// it would have passed just as happily for an alias bound across a yield inside those two loops.
// The staleness invariant is pinned directly below instead, for both bodies.
assert.match(
  client,
  /local sweepRawget, sweepRawset, sweepNext = Trusted\.rawget, Trusted\.rawset, Trusted\.next/,
);
assert.match(client, /local sweepTostring = Trusted\.tostring/);
assert.match(client, /local sweepGlobalOverrides = Trusted\.PublicSurface\.globalOverrides/);
assert.doesNotMatch(client, /local sweepRawget[^\n]*= rawget/);
assert.doesNotMatch(client, /local sweepTostring[^\n]*= tostring/);
assert.match(client, /sweepRawget\(original, member\) ~= trustedValue/);
assert.match(client, /for member, trustedValue in sweepNext, baseline do/);
assert.match(client, /sweepRawget\(backing, member\) ~= trustedValue/);
assert.match(client, /for member in sweepNext, proxy do/);
assert.match(
  client,
  /local tickRawget, tickRawset, tickNext = Trusted\.rawget, Trusted\.rawset, Trusted\.next/,
);
assert.match(client, /local tickType, tickTostring = Trusted\.type, Trusted\.tostring/);
assert.match(client, /local tickFloor = Trusted\.math\.floor/);
assert.doesNotMatch(client, /local tickRawget[^\n]*= rawget/);
assert.doesNotMatch(client, /local tickType[^\n]*= type,/);

// The staleness invariant, asserted for both per-tick alias bindings: no yield may occur between
// the binding and the end of the body it is live for. If one could, a Trusted slot swapped in that
// gap would leave the alias restoring the pre-swap value for the rest of the tick - exactly the
// failure the literal form exists to prevent. A binding that spans a yield is NOT equivalent,
// which is why these must stay inside the per-tick body and never move to chunk scope.
for (const [label, bindAnchor] of [
  ["globalIntegrityWatchdog", "local sweepRawget, sweepRawset, sweepNext = Trusted.rawget"],
  ["nativeExecWatchdog", "local tickRawget, tickRawset, tickNext = Trusted.rawget"],
]) {
  const bindIndex = client.indexOf(bindAnchor);
  assert.ok(bindIndex > 0, `${label}: per-tick Trusted alias binding not found`);
  const bodyTail = client.slice(bindIndex);
  const bodyEnd = bodyTail.search(/\n {8,12}end\)\n/);
  assert.ok(bodyEnd > 0, `${label}: could not delimit the per-tick body`);
  const liveRegion = bodyTail.slice(0, bodyEnd);
  assert.doesNotMatch(
    liveRegion,
    /Citizen\.Wait|coroutine\.yield|Citizen\.Await/,
    `${label}: the per-tick Trusted alias must not stay live across a yield`,
  );
}
assert.match(client, /(?:Trusted\.rawset|sweepRawset|tickRawset)\(globalEnvironment, name, trusted\)/);
assert.match(client, /not sweepSame\(sweepRawget\(globalEnvironment, '_G'\), globalEnvironment\)/);
assert.match(client, /local trustedVersionGlobal = rawget\(globalEnvironment, 'VERSION'\)/);
assert.match(client, /(?:Trusted\.rawget|sweepRawget|tickRawget)\(globalEnvironment, 'VERSION'\) ~= trustedVersionGlobal/);
assert.match(client, /reportTamper\('global-environment-slot', 'VERSION'\)/);
assert.doesNotMatch(client, /Trusted\.rawget\(globalEnvironment, 'json'\) ~= nativeSnapshot\.json/);
assert.match(client, /DEEP_FREEZE_TABLE_NAMES = \{[^\n]*'io'[^\n]*'package'/);

// Read-only proxies must never return their private source/backing as pairs() state. Every exposed
// iterator enumerates a disposable copy, and the Native/DetectionConfig proxies are purged
// generically rather than through an incomplete name list.
assert.match(client, /local function readonlyPairs\(source\)/);
assert.match(client, /return bootstrapNext, copy, nil/);
assert.match(client, /local function readonlyPublicNativePairs\(source\)/);
const privateNativeKeysBlock = blockBetween(
  client,
  "local PRIVATE_NATIVE_KEYS = {",
  "local function readonlyPublicNativePairs",
);
for (const privateNative of [
  // Event/NUI trust-boundary surfaces.
  "TriggerServerEvent", "TriggerLatentServerEvent", "TriggerEvent", "RegisterNetEvent",
  "AddEventHandler", "RegisterNUICallback", "RegisterNuiCallback", "RemoveEventHandler", "SendNUIMessage",
  "RegisterNuiCallbackType", "SendNuiMessage", "CancelEvent", "TriggerEventInternal",
  "TriggerServerEventInternal", "TriggerLatentServerEventInternal", "RegisterResourceAsEventHandler",
  // Runtime, loader and introspection roots.
  "Citizen", "debug", "io", "os", "package", "coroutine", "rawget", "rawset",
  "setmetatable", "getmetatable", "collectgarbage", "require", "module", "dofile", "load",
  "loadfile", "loadstring", "dostring", "getregistry", "newproxy", "DuplicateFunctionReference",
  "DeleteFunctionReference", "CreateThreadOld",
  // Destructive/control natives.
  "QuitGame", "ToggleUsePickupsForPlayer", "DisableVehicleWeapon", "SetEntityAsMissionEntity",
  "DeleteVehicle", "DeleteObject", "DeletePed", "RemoveWeaponFromPed", "DeleteEntity",
  "DetachEntity", "SetWeaponDamageModifier", "ClearPedLastWeaponDamage", "ClearEntityLastWeaponDamage",
  // Resource-KVP identity read/write/enumeration.
  "GetResourceKvpString", "GetResourceKvpInt", "GetResourceKvpFloat", "SetResourceKvp",
  "SetResourceKvpNoSync", "SetResourceKvpInt", "SetResourceKvpIntNoSync",
  "SetResourceKvpFloat", "SetResourceKvpFloatNoSync", "DeleteResourceKvp",
  "StartFindKvp", "FindKvp", "EndFindKvp",
]) {
  assert.match(privateNativeKeysBlock, new RegExp(`\\b${privateNative} = true`));
}
for (const runtimeHelper of ["DuplicateFunctionReference", "DeleteFunctionReference"]) {
  assert.match(privateNativeKeysBlock, new RegExp(`${runtimeHelper} = true`));
  assert.ok(
    protectedDynamicNames.has(runtimeHelper),
    `${runtimeHelper} must be eagerly resolved before Wails seals Cfx's lazy native loader`,
  );
}
assert.match(
  client,
  /protectedDynamicFunctions\.DuplicateFunctionReference\) ~= 'function'[\s\S]*protectedDynamicFunctions\.DeleteFunctionReference\) ~= 'function'[\s\S]*'function-reference-runtime-missing'/,
  "missing Cfx function-reference runtime helpers must reject before scheduler.lua crashes",
);
assert.match(client, /local publicNativeBacking = \{\}/);
assert.match(client, /local publicNativeBaseline = \{\}/);
assert.match(client, /__index = function\(_, key\) return publicNativeBacking\[key\] end/);
assert.match(client, /(?:Trusted\.rawget|sweepRawget|tickRawget)\(publicNativeBacking, name\) ~= expected/);
assert.match(client, /reportTamper\('public-native-backing', (?:Trusted\.tostring|sweepTostring|tickTostring)\(name\)\)/);
assert.match(client, /deny = function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\) return nil end/);
assert.match(client, /denyLoader = function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\) return nil, 'blocked' end/);
assert.match(client, /local blockedInternalApi = Trusted\.PublicSurface\.deny/);
assert.match(client, /public-blocker-upvalue/);
assert.match(client, /'AddEventHandler',\s*'RemoveEventHandler'/);
const nativeProxyBlock = blockBetween(client, "local nativeProxyMetatable = {", "local trustedNativeProxyMetatableFields");
assert.doesNotMatch(nativeProxyBlock.replace(/--[^\r\n]*/g, ""), /nativeSnapshot|Trusted|reportTamper/);
assert.doesNotMatch(client, /__pairs\s*=\s*function\(\)\s*return\s+next,\s*(?:backing|source|nativeSnapshot)/);
assert.match(client, /for name in (?:Trusted\.next|sweepNext|tickNext), Native do/);
assert.match(client, /reportTamper\('native-shadow', (?:Trusted\.tostring|sweepTostring|tickTostring)\(name\)\)/);
assert.match(client, /for key in (?:Trusted\.next|sweepNext|tickNext), trustedDetectionConfigView do/);
assert.match(client, /detection-config-shadow/);
assert.match(client, /local trustedDetectionConfigPublicBacking = nil/);
assert.match(client, /__index = publicBacking/);
assert.match(client, /trustedDetectionConfigPublicBaseline = publicBaseline/);
assert.match(client, /detection-config-public-backing/);

// Metatable poisoning may not kill the watchdog. Public getmetatable is locked, repair uses the
// privately captured debug primitives, and the whole pass is protected by pcall.
assert.match(client, /WAILS_METATABLE_LOCK = 'Wails:locked'/);
assert.match(client, /Trusted\.debug\.getmetatable/);
assert.match(client, /Trusted\.debug\.setmetatable/);
assert.match(client, /local integrityOk, integrityError = Trusted\.pcall\(function\(\)/);
assert.match(client, /global-environment-metatable/);

// Public event/NUI bridges are deny-only closures with no reusable capability/raw-original
// upvalues. Core registration uses private boot-captured originals instead.
assert.doesNotMatch(client, /internalApiCapability/);
assert.match(client, /local privateInternalApis = \{/);
assert.match(client, /GetResourceKvpString = protectedDynamicFunctions\.GetResourceKvpString/);
assert.match(client, /SetResourceKvp = protectedDynamicFunctions\.SetResourceKvp/);
for (const name of [
  "TriggerServerEvent",
  "RegisterNetEvent",
  "AddEventHandler",
  "RemoveEventHandler",
  "RegisterNUICallback",
  "SendNUIMessage",
  "RegisterNuiCallbackType",
  "SendNuiMessage",
]) {
  assert.match(client, new RegExp(`'${name}'`));
}
const publicInternalApiDenyBlock = blockBetween(
  client,
  "local blockedInternalApi = Trusted.PublicSurface.deny",
  "local blockedEventBridge = Trusted.PublicSurface.deny",
);
assert.match(publicInternalApiDenyBlock, /local blockedInternalApi = Trusted\.PublicSurface\.deny/);
assert.match(publicInternalApiDenyBlock, /wrappedNativeWrappers\[name\] = blockedInternalApi/);
assert.match(publicInternalApiDenyBlock, /nativeSnapshot\[name\] = blockedInternalApi/);
assert.match(publicInternalApiDenyBlock, /updatePublicNativeEntry\(name, blockedInternalApi\)/);
assert.match(publicInternalApiDenyBlock, /Trusted\.rawset\(globalEnvironment, name, blockedInternalApi\)/);
for (const deniedPublicApi of [
  "TriggerServerEvent", "RegisterNetEvent", "AddEventHandler", "RemoveEventHandler",
  "RegisterNUICallback", "RegisterNuiCallback", "SendNUIMessage", "RegisterNuiCallbackType", "SendNuiMessage",
]) {
  assert.match(
    publicInternalApiDenyBlock,
    new RegExp(`'${deniedPublicApi}'`),
    `${deniedPublicApi} must remain in the exact deny-only public API block`,
  );
}
assert.match(client, /local blockedEventBridge = Trusted\.PublicSurface\.deny/);
assert.match(client, /Trusted\.pcall\(privateInternalApis\.RegisterResourceAsEventHandler, eventName\)/);
const dynamicNativePublicSealBlock = blockBetween(
  client,
  "for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do\n        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]\n        if Trusted.type(protectedDynamicFunctions[name]) == 'function' then",
  "if Trusted.type(Trusted.metatableSnapshots.globalMetatable) ~= 'table' then",
);
assert.match(
  dynamicNativePublicSealBlock,
  /if name == 'DuplicateFunctionReference' or name == 'DeleteFunctionReference' then/,
);
assert.match(dynamicNativePublicSealBlock, /wrappedNativeWrappers\[name\] = runtimeOriginal/);
assert.match(dynamicNativePublicSealBlock, /nativeSnapshot\[name\] = runtimeOriginal/);
assert.match(
  dynamicNativePublicSealBlock,
  /Trusted\.PublicSurface\.globalOverrides\[name\] = runtimeOriginal/,
);
assert.match(dynamicNativePublicSealBlock, /Trusted\.rawset\(globalEnvironment, name, runtimeOriginal\)/);
const directEventBridgeBlock = blockBetween(
  client,
  "do\n    local trustedTriggerServerEventInternal = protectedDynamicFunctions.TriggerServerEventInternal",
  "Trusted.metatableSnapshots = {",
);
assert.match(directEventBridgeBlock, /for i = 1, 64 do/);
assert.match(directEventBridgeBlock, /packerMatches == 1/);
assert.match(directEventBridgeBlock, /eventSource == 'citizen:\/scripting\/lua\/scheduler\.lua'/);
assert.match(
  directEventBridgeBlock,
  /local trustedTriggerEventInternal = protectedDynamicFunctions\.TriggerEventInternal/,
);
assert.match(
  directEventBridgeBlock,
  /Trusted\.SignalInstalledRuntimeReady = function\(\)[\s\S]*?trustedMsgpackPackArgs\(\)[\s\S]*?trustedTriggerEventInternal\(\s*'__cfx_internal:wails:installed-runtime-ready',\s*payload,\s*payload:len\(\)\s*\)/,
  "the runtime-ready signal must use a fixed-name, no-argument raw local-event capability",
);
assert.match(directEventBridgeBlock, /Trusted\.eventBridgeReady = true/);
assert.match(directEventBridgeBlock, /trustedTriggerServerEvent = function\(\) return nil end/);
assert.doesNotMatch(
  directEventBridgeBlock,
  /Fall back to the scheduler wrapper|trustedTriggerServerEvent = nativeSnapshot\.TriggerServerEvent[\s\S]*else\s*\n\s*trustedTriggerServerEvent = nativeSnapshot\.TriggerServerEvent/,
);

// Cfx's scheduler-level TriggerEvent reads TriggerEventInternal from its live environment. Once
// Wails seals that public slot, the high-level function becomes a black hole. Prove that the fixed
// private emitter still reaches the raw bridge and cannot change its event name or payload shape.
const installedRuntimeEmitterVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(installedRuntimeEmitterVm);
const installedRuntimeEmitterVector = `
  local delivered = 0
  local deliveredName = nil
  local deliveredLength = nil

  local function msgpack_pack_args(...)
    local count = select('#', ...)
    return { len = function() return count end }
  end

  local function rawTriggerEventInternal(eventName, payload, payloadLength)
    delivered = delivered + 1
    deliveredName = eventName
    deliveredLength = payloadLength
  end

  TriggerEventInternal = rawTriggerEventInternal
  local function schedulerTriggerEvent(eventName, ...)
    local payload = msgpack_pack_args(...)
    return TriggerEventInternal(eventName, payload, payload:len())
  end

  local trustedTriggerEventInternal = TriggerEventInternal
  local function signalInstalledRuntimeReady(...)
    local payload = msgpack_pack_args()
    return trustedTriggerEventInternal(
      '__cfx_internal:wails:installed-runtime-ready',
      payload,
      payload:len()
    )
  end

  TriggerEventInternal = function() return nil end
  schedulerTriggerEvent('__cfx_internal:wails:installed-runtime-ready')
  pcall(signalInstalledRuntimeReady, 'forged:event', 'forged-payload')

  return delivered, deliveredName, deliveredLength
`;
assert.equal(
  lauxlib.luaL_loadstring(installedRuntimeEmitterVm, to_luastring(installedRuntimeEmitterVector)),
  lua.LUA_OK,
  "installed-runtime fixed emitter vector must compile",
);
assert.equal(
  lua.lua_pcall(installedRuntimeEmitterVm, 0, 3, 0),
  lua.LUA_OK,
  "installed-runtime fixed emitter vector must run",
);
assert.equal(lua.lua_tointeger(installedRuntimeEmitterVm, -3), 1);
assert.equal(
  to_jsstring(lua.lua_tostring(installedRuntimeEmitterVm, -2)),
  "__cfx_internal:wails:installed-runtime-ready",
);
assert.equal(lua.lua_tointeger(installedRuntimeEmitterVm, -1), 0);
lua.lua_close(installedRuntimeEmitterVm);

assert.match(client, /rejectNativeExecBootstrap\('missing-direct-event-bridge'\)/);
assert.match(client, /rejectNativeExecBootstrap\('missing-direct-nui-bridge'\)/);
// Event registration is implemented by Lua scheduler closures and therefore cannot use the
// non-dumpable-C primitive test. Still require the genuine scheduler source, shared private
// eventHandlers identity and expected upvalue shape before any Wails net/NUI handler is installed.
const registrationBridgeFence = blockBetween(
  client,
  "do\n    local schedulerEventHandlers = nil",
  "Trusted.metatableSnapshots = {",
);
assert.match(registrationBridgeFence, /schedulerSource\(fn\) ~= 'citizen:\/scripting\/lua\/scheduler\.lua'/);
assert.match(registrationBridgeFence, /name == 'eventHandlers'/);
assert.match(registrationBridgeFence, /schedulerEventHandlers ~= handlers/);
assert.match(registrationBridgeFence, /upvalueCount ~= requiredUpvalues\.__count/);
assert.match(registrationBridgeFence, /if requiredUpvalues\[name\] == nil or seen\[name\] ~= nil then exactShape = false end/);
assert.match(registrationBridgeFence, /eventKey = 'number'/);
assert.match(registrationBridgeFence, /ignoreNetEvent = 'table'/);
assert.match(registrationBridgeFence, /error = 'function'/);
assert.match(registrationBridgeFence, /error = Trusted\.error/);
assert.doesNotMatch(
  registrationBridgeFence,
  /inspectSchedulerRegistration\(privateInternalApis\.RemoveEventHandler,[\s\S]*?_ENV = 'table'/,
  "Cfx RemoveEventHandler closes over localized error and eventHandlers, not _ENV",
);
assert.match(registrationBridgeFence, /Trusted\.registrationBridgeReady = addReady and registerReady and removeReady/);
assert.match(client, /or Trusted\.registrationBridgeReady ~= true/);
const registrationAbortFence = blockBetween(
  client,
  "if Trusted.registrationBridgeReady ~= true then",
  "local internalTriggerServerEvent = trustedTriggerServerEvent",
);
assert.match(registrationAbortFence, /if Trusted\.registrationBridgeReady ~= true then/);
assert.match(registrationAbortFence, /'wails:bootstrapCompromised'/);
assert.match(registrationAbortFence, /'event-registration-provenance:' \.\. \(Trusted\.registrationBridgeDetail or '\?'\)/);
assert.match(registrationAbortFence, /\n\s*return\s*\nend/);
assert.match(client, /SendNuiMessage = protectedDynamicFunctions\.SendNuiMessage/);
assert.match(client, /local internalSendNUIMessage = \(function\(rawSendNuiMessage\)/);
assert.match(client, /Trusted\.pcall\(rawSendNuiMessage, encoded\)/);
assert.match(client, /end\)\(privateInternalApis\.SendNuiMessage\)/);
assert.doesNotMatch(client, /local internalSendNUIMessage = privateInternalApis\.SendNUIMessage/);
assert.match(client, /secure_transport_capability_challenge/);
assert.match(client, /secure_transport_browser_confirm/);
assert.match(client, /webrtc_capability_challenge/);
assert.match(client, /webrtc_browser_confirm/);
const transportBrowserHandshake = blockBetween(
  client,
  "local function issueTransportBrowserChallenge(candidate)",
  "internalRegisterNUICallback('secure_transport_packet'",
);
assert.match(transportBrowserHandshake, /Trusted\.type\(sessionToken\) ~= 'string'/);
assert.match(transportBrowserHandshake, /Trusted\.type\(transportSessionId\) ~= 'string'/);
assert.match(transportBrowserHandshake, /transport_session_pending/);
assert.match(transportBrowserHandshake, /issuedAt = now/);
assert.match(transportBrowserHandshake, /challengeAge > 2000/);
assert.match(transportBrowserHandshake, /challenge\.attempts >= 3/);
assert.doesNotMatch(transportBrowserHandshake, /transportSessionId or 'bootstrap'/);
const webrtcBrowserHandshake = blockBetween(
  client,
  "local function issueWebrtcBrowserChallenge(candidate)",
  "internalRegisterNUICallback('webrtc_event'",
);
assert.match(webrtcBrowserHandshake, /transportBrowserReady ~= true/);
assert.match(webrtcBrowserHandshake, /transportBrowserCapability/);
assert.match(webrtcBrowserHandshake, /\^\[0-9a-f\]\+\$/);
assert.match(webrtcBrowserHandshake, /challengeAge > 2000/);
assert.match(webrtcBrowserHandshake, /challenge\.attempts >= 3/);
assert.doesNotMatch(webrtcBrowserHandshake, /transportSessionId or 'bootstrap'/);
const identifierFingerprintHandler = blockBetween(
  client,
  "internalRegisterNUICallback('identifier_fingerprint'",
  "internalRegisterNUICallback('secure_transport_status'",
);
assert.match(identifierFingerprintHandler, /data\.browserCapability ~= transportBrowserCapability/);
assert.match(identifierFingerprintHandler, /transportBrowserReady ~= true/);
assert.match(identifierFingerprintHandler, /Trusted\.type\(transportBrowserCapability\) ~= 'string'/);
assert.match(identifierFingerprintHandler, /privateInternalApis\.GetResourceKvpString\(kvpKey\)/);
assert.match(identifierFingerprintHandler, /privateInternalApis\.SetResourceKvp\(kvpKey, kvpIdentifier\)/);
assert.doesNotMatch(
  identifierFingerprintHandler,
  /protectedDynamicFunctions\.(?:GetResourceKvpString|SetResourceKvp)/,
  "host-created NUI callback coroutines must use only the narrow pre-gate KVP references",
);
assert.match(nui, /secure_transport_browser_confirm/);
assert.match(nui, /webrtc_browser_confirm/);
assert.match(nui, /webrtcBrowserCapabilityConfirmed/);
assert.match(nui, /webrtcBrowserChallengePending/);
assert.match(nui, /WEBRTC_BROWSER_READY_MAX_ATTEMPTS = 240/);
assert.match(nui, /if \(webrtcBrowserCapabilityConfirmed \|\| webrtcBrowserChallengePending\) return/);
const livePlayerStateBlock = blockBetween(
  server,
  "local function readPlayerState(playerId)",
  "local broadcastLiveState = (function()",
);
assert.match(livePlayerStateBlock, /state\.ped = nil/);
assert.match(livePlayerStateBlock, /state\.vehicleStateKnown = nil/);
assert.match(livePlayerStateBlock, /clientState\.fps ~= nil then state\.fps = clientState\.fps/);
assert.match(client, /local transportBacking = \{\}/);
assert.doesNotMatch(client, /local transportBacking = \{\s*Send\s*=/);
const transportProxyBlock = blockBetween(client, "local transportBacking = {}", "local Transport =");
assert.doesNotMatch(transportProxyBlock.replace(/--[^\r\n]*/g, ""), /Trusted|reportTamper|secureSend/);
assert.match(client, /browserCapability ~= transportBrowserCapability/);
assert.match(client, /webrtcBrowserCapability/);
for (const [start, end, capabilityPattern] of [
  ["internalRegisterNUICallback('secure_transport_packet'", "internalRegisterNUICallback('secure_transport_ready'", /transportBrowserReady ~= true[\s\S]*Trusted\.type\(transportBrowserCapability\) ~= 'string'/],
  ["internalRegisterNUICallback('secure_transport_ready'", "internalRegisterNUICallback('identifier_fingerprint'", /transportBrowserReady == true[\s\S]*Trusted\.type\(transportBrowserCapability\) == 'string'/],
  ["internalRegisterNUICallback('secure_transport_status'", "local nativeWatchRevision", /transportBrowserReady == true[\s\S]*Trusted\.type\(transportBrowserCapability\) == 'string'/],
  ["internalRegisterNUICallback('secure_transport_control'", "local HEARTBEAT_SEND_INTERVAL_MS = 5000", /transportBrowserReady ~= true[\s\S]*Trusted\.type\(transportBrowserCapability\) ~= 'string'/],
  ["internalRegisterNUICallback('webrtc_event'", "internalRegisterNUICallback('evidence_upload'", /Trusted\.type\(webrtcBrowserCapability\) ~= 'string'/],
  ["internalRegisterNUICallback('evidence_upload'", "local NATIVE_WATCH_LIST = {", /Trusted\.type\(webrtcBrowserCapability\) ~= 'string'/],
]) {
  assert.match(blockBetween(client, start, end), capabilityPattern);
}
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
assert.match(client, /local heartbeatTamperReason = \(function\(\)[\s\S]*?return function\(operation, value\)/);
assert.match(client, /latchedHardTamperFinding = nil/);
assert.match(client, /local provenContext = \(contextText == 'debug-private-reference' and keyText == 'identity'\)/);
assert.match(
  client,
  /securityThreadPulses\.latchedHardTamperFinding or latchedTamperFindings\[1\]/,
  "a later proven mutation must outrank an earlier soft/inconclusive heartbeat finding",
);
assert.match(client, /latchedTamperFindings\[1\]/);
assert.match(client, /MAX_HEARTBEAT_TAMPER_REASON_LENGTH = 160/);
assert.match(client, /local function flushTamperReport\(\)/);
assert.match(client, /'wails:nativeTampered', 'aggregate', summary/);
const tamperFlushBlock = blockBetween(
  client,
  "local function flushTamperReport()",
  "local WAILS_METATABLE_LOCK",
);
assert.doesNotMatch(tamperFlushBlock, /table\.sort/);
assert.match(tamperFlushBlock, /for index = 2, #pendingTamperFindings do/);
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
assert.match(nativeExecBlock, /local function rejectNativeExecBootstrap\(reason\)/);
assert.match(nativeExecBlock, /reportScriptError\('native-exec-bootstrap', reason\)/);
assert.doesNotMatch(nativeExecBlock, /reportTamper\('native-exec-bootstrap'/);
assert.match(nativeExecBlock, /Trusted\.type\(trustedLoadResourceFile\) ~= 'function'/);
assert.match(nativeExecBlock, /rejectNativeExecBootstrap\('missing-prerequisite'\)/);
assert.match(nativeExecBlock, /#resourceName == 0/);
assert.match(nativeExecBlock, /rejectNativeExecBootstrap\('invalid-resource-name'\)/);
assert.match(nativeExecBlock, /local stateOk, resourceState = Trusted\.pcall\(trustedGetResourceState, resourceName\)/);
assert.match(nativeExecBlock, /resourceState ~= 'starting' and resourceState ~= 'started'/);
assert.match(nativeExecBlock, /rejectNativeExecBootstrap\('invalid-resource-state'\)/);
assert.match(nativeExecBlock, /local WAILS_CLIENT_SCRIPT_PATH = 'stuff\/client\/client\.lua'/);
assert.match(nativeExecBlock, /local directCaller = stacks\[2 \+ additionalStacks\]/);
assert.match(nativeExecBlock, /exec-direct-callsite/);
assert.match(
  nativeExecBlock,
  /if resource ~= resourceName or fileName ~= WAILS_CLIENT_SCRIPT_PATH then\s*\n\s*siteValidityCache\[cacheKey\] = false\s*\n\s*trackCacheEntry\(siteCacheByResource, resource or resourceName, cacheKey\)\s*\n\s*return false/,
  "a protected execution native may only be called by the fused Wails client chunk, never a spoofed sibling resource",
);
assert.match(
  nativeExecBlock,
  /local obfuscatedClientArtifact = LPH_OBFUSCATED == true/,
  "source-line enforcement must use the build marker rather than guessing Luraph from output formatting",
);
assert.doesNotMatch(
  nativeExecBlock,
  /Trusted\.string\.find\(currentLineString, 'getfenv'|Trusted\.string\.find\(currentLineString, '_ENV'/,
  "a token anywhere in a giant generated line must never authorize an arbitrary callsite",
);
// blockBetween above already proves a standalone "initNativeExecValidation()" call exists AFTER
// the full "local function initNativeExecValidation()" definition text (its end-marker search
// starts past the start-marker's own extent) - i.e. the function is actually invoked, not just
// defined. No separate assertion needed; this comment documents why.

// Exact line tuples inside private Cfx scheduler files are not a stable security contract.
assert.doesNotMatch(nativeExecBlock, /SCHEDULER_CALL_PATTERNS|schedulerPatternConfirmations|exec#6:/);
assert.match(nativeExecBlock, /Trusted\.debug\.getinfo\(i, i == startLevel \+ 2 and 'SnlLt' or 'Snlt'\)/);

// Rejected calls are blocked (never fall through to the real native) and reported through the
// existing aggregate tamper pipeline, not a new/separate reporting path.
const protectNativeBlock = blockBetween(nativeExecBlock, "local function protectNative(name)", "PROTECTED_EXEC_NATIVES");
assert.match(client, /Trusted\.WailsCoroutines = \{\}/);
const wrappedThreadBlock = blockBetween(
  client,
  "threadRuntime.wrap = function(",
  "threadRuntime.create = function(fn, gameplayWorkerName)",
);
assert.match(wrappedThreadBlock, /Trusted\.WailsCoroutines\[runningThread\] = true/);
assert.match(wrappedThreadBlock, /Trusted\.WailsCoroutines\[runningThread\] = nil/);
assert.doesNotMatch(wrappedThreadBlock, /Trusted\.xpcall\(fn/);
assert.match(wrappedThreadBlock, /registerOwner\('bind', gameplayWorkerName, runningThread, fn\)/);
assert.match(wrappedThreadBlock, /local sourceFn, sourceGetInfo, sourcePcall = fn, Trusted\.debug\.getinfo, Trusted\.pcall/);
assert.match(wrappedThreadBlock, /sourcePcall\(sourceFn, \.\.\.\)/);
assert.ok(
  wrappedThreadBlock.indexOf("Trusted.WailsCoroutines[runningThread] = true")
    < wrappedThreadBlock.indexOf("sourcePcall(sourceFn"),
  "the private coroutine lease must be established before the Wails thread body runs",
);
assert.ok(
  wrappedThreadBlock.indexOf("sourcePcall(sourceFn")
    < wrappedThreadBlock.lastIndexOf("Trusted.WailsCoroutines[runningThread] = nil"),
  "the private coroutine lease must cover the complete yielding Wails thread body",
);
assert.match(
  protectNativeBlock,
  /if not runningThread or Trusted\.WailsCoroutines\[runningThread\] ~= true then\s*\n\s*if reportTamper then reportTamper\('native-exec-unisolated', name\) end\s*\n\s*return/,
);
assert.match(protectNativeBlock, /if not obfuscatedClientArtifact then/);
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
assert.match(nativeExecBlock, /local wrapperFrame = stacks\[1 \+ additionalStacks\] or \{\}/);
assert.match(nativeExecBlock, /if wrapperFrame\.istailcall == true then\s*\n\s*return false, 'exec#4:' \.\. funcName/);
assert.doesNotMatch(
  nativeExecBlock,
  /if not info2\.name and info2\.namewhat == '' then|isValidFunctionCall|resourceName [~=]= 'Wails'/,
  "missing inferred function names are normal for anonymous callbacks and must not stand in for Lua's real tailcall bit",
);

// Execute Lua 5.4's real debug metadata for the exact two stack shapes behind detection #4. A
// normal anonymous callback invoked by pcall has no inferred name but is NOT a tail call. Only a
// real `return protectedWrapper()` invocation sets istailcall on the protected callee frame.
const nativeExecTailcallVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(nativeExecTailcallVm);
const nativeExecTailcallVector = `
  local normalTail, normalName, normalNamewhat
  local actualTail
  local actionTail, actionName, actionNamewhat

  local function protectedWrapper(mode)
    local wrapperFrame = debug.getinfo(1, 'nt')
    local directCaller = debug.getinfo(2, 'nt')
    if mode == 'action' then
      actionTail, actionName, actionNamewhat =
        wrapperFrame.istailcall, directCaller.name, directCaller.namewhat
      return
    end
    return wrapperFrame.istailcall, directCaller.name, directCaller.namewhat
  end

  pcall(function()
    normalTail, normalName, normalNamewhat = protectedWrapper()
  end)

  local function tailCaller()
    return protectedWrapper()
  end
  pcall(function()
    actualTail = tailCaller()
  end)

  local function togglePickupForPlayer()
    protectedWrapper('action')
  end
  pcall(function()
    togglePickupForPlayer()
  end)

  return normalTail, normalName == nil, normalNamewhat, actualTail,
    actionTail, actionName, actionNamewhat
`;
assert.equal(
  lauxlib.luaL_loadstring(nativeExecTailcallVm, to_luastring(nativeExecTailcallVector)),
  lua.LUA_OK,
  "native-exec tailcall metadata vector must compile",
);
assert.equal(
  lua.lua_pcall(nativeExecTailcallVm, 0, 7, 0),
  lua.LUA_OK,
  "native-exec tailcall metadata vector must run",
);
assert.equal(lua.lua_toboolean(nativeExecTailcallVm, -7), false);
assert.equal(lua.lua_toboolean(nativeExecTailcallVm, -6), true);
assert.equal(to_jsstring(lua.lua_tostring(nativeExecTailcallVm, -5)), "");
assert.equal(lua.lua_toboolean(nativeExecTailcallVm, -4), true);
assert.equal(lua.lua_toboolean(nativeExecTailcallVm, -3), false);
assert.equal(to_jsstring(lua.lua_tostring(nativeExecTailcallVm, -2)), "togglePickupForPlayer");
assert.equal(to_jsstring(lua.lua_tostring(nativeExecTailcallVm, -1)), "upvalue");
lua.lua_close(nativeExecTailcallVm);

// Regression (2026-08-20, confirmed clean-client false reconnect): handing a protected native
// straight to pcall makes pcall's [C] frame its immediate caller. A non-tailcalling Lua helper
// preserves the real source and line which native-exec requires. Exercise Lua's actual debug
// metadata so a future refactor cannot turn another internal protected call into the same shape.
const nativeExecDirectPcallVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(nativeExecDirectPcallVm);
const nativeExecDirectPcallVector = `
  local directSource, directLine, directTail
  local helperSource, helperLine, helperTail

  local function protectedTriggerEvent(mode)
    local wrapperFrame = debug.getinfo(1, 't')
    local directCaller = debug.getinfo(2, 'Sl')
    if mode == 'direct' then
      directSource, directLine, directTail =
        directCaller.short_src, directCaller.currentline, wrapperFrame.istailcall
    else
      helperSource, helperLine, helperTail =
        directCaller.short_src, directCaller.currentline, wrapperFrame.istailcall
    end
  end

  pcall(protectedTriggerEvent, 'direct')

  local function signalInstalledRuntimeReady()
    protectedTriggerEvent('helper')
  end
  pcall(signalInstalledRuntimeReady)

  return directSource, directLine, directTail,
    helperSource, helperLine, helperTail
`;
assert.equal(
  lauxlib.luaL_loadstring(nativeExecDirectPcallVm, to_luastring(nativeExecDirectPcallVector)),
  lua.LUA_OK,
  "native-exec direct-pcall source vector must compile",
);
assert.equal(
  lua.lua_pcall(nativeExecDirectPcallVm, 0, 6, 0),
  lua.LUA_OK,
  "native-exec direct-pcall source vector must run",
);
assert.match(
  to_jsstring(lua.lua_tostring(nativeExecDirectPcallVm, -6)),
  /^\[(?:C|JS)\]$/,
  "Fengari exposes its host pcall frame as [JS], while FiveM's native Lua runtime exposes [C]",
);
assert.ok(lua.lua_tointeger(nativeExecDirectPcallVm, -5) <= 0);
assert.equal(lua.lua_toboolean(nativeExecDirectPcallVm, -4), false);
assert.doesNotMatch(to_jsstring(lua.lua_tostring(nativeExecDirectPcallVm, -3)), /^\[(?:C|JS)\]$/);
assert.ok(lua.lua_tointeger(nativeExecDirectPcallVm, -2) > 0);
assert.equal(lua.lua_toboolean(nativeExecDirectPcallVm, -1), false);
lua.lua_close(nativeExecDirectPcallVm);

assert.match(protectNativeBlock, /if name == 'SetStateBagValue' then/);
assert.match(protectNativeBlock, /protectedStateBagKeys\[key\]/);
assert.match(protectNativeBlock, /reportTamper\('state-bag-token-write', key\)/);
assert.match(protectNativeBlock, /nativeSnapshot\[name\] = privateWrapper/);
assert.match(protectNativeBlock, /protectedDynamicFunctions\[name\] = privateWrapper/);
assert.match(protectNativeBlock, /updatePublicNativeEntry\(name, privateWrapper\)/);
assert.match(protectNativeBlock, /wrappedNativeWrappers\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectNativeBlock, /Trusted\.PublicSurface\.globalOverrides\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectNativeBlock, /Trusted\.rawset\(globalEnvironment, name, Trusted\.PublicSurface\.deny\)/);
assert.doesNotMatch(protectNativeBlock, /Trusted\.rawset\(globalEnvironment, name, privateWrapper\)/);
const protectCitizenNativeBlock = blockBetween(
  nativeExecBlock,
  "local function protectCitizenNative(name)",
  "protectCitizenNative('InvokeNative')",
);
assert.match(protectCitizenNativeBlock, /wrappedCitizenMembers\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectCitizenNativeBlock, /Trusted\.rawset\(citizenTable, name, Trusted\.PublicSurface\.deny\)/);
assert.doesNotMatch(protectCitizenNativeBlock, /return original\(\.\.\.\)/);
assert.doesNotMatch(protectCitizenNativeBlock, /validateNativeCallStack/);
const publicThreadLockBlock = blockBetween(
  nativeExecBlock,
  "local blockedPublicCreateThread = Trusted.PublicSurface.deny",
  "local function protectDebugFunction(name)",
);
assert.match(publicThreadLockBlock, /local blockedPublicCreateThread = Trusted\.PublicSurface\.deny/);
assert.match(publicThreadLockBlock, /wrappedCitizenMembers\.CreateThread = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /Trusted\.Citizen\.CreateThread = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /threadRuntime\.rawCreateThread = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /threadRuntime\.create = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /threadRuntime\.wrap = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /nativeSnapshot\.CreateThread = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /protectedDynamicFunctions\.CreateThread = blockedPublicCreateThread/);
assert.match(publicThreadLockBlock, /Trusted\.rawset\(globalEnvironment, 'CreateThread', blockedPublicCreateThread\)/);
assert.doesNotMatch(
  client,
  /Trusted\.Citizen\.CreateThread\(function\(\)\s*\n\s*Trusted\.Citizen\.Wait\(0\)\s*\n\s*if Trusted\.type\(Trusted\.lockPublicThreadCreation\) == 'function'/,
  "public coroutine enrollment must not remain open for a deferred scheduler tick",
);
const synchronousThreadSeal =
  `if Trusted.type(Trusted.lockPublicThreadCreation) == 'function' then${clientLineEnding}`
  + `    Trusted.lockPublicThreadCreation()${clientLineEnding}`
  + "end";
assert.equal(
  client.trimEnd().endsWith(synchronousThreadSeal),
  true,
  "public coroutine enrollment must be sealed synchronously at the literal end of the fused chunk",
);
assert.ok(
  client.lastIndexOf("threadRuntime.create(function()")
    < client.lastIndexOf(synchronousThreadSeal),
  "every static Wails thread must be registered before public enrollment is sealed",
);
assert.equal(
  [...client.matchAll(/Trusted\.lockPublicThreadCreation\(\)/g)].length,
  1,
  "the only enrollment seal must be the synchronous end-of-chunk call",
);
const internalAddEventHandlerBlock = blockBetween(
  client,
  "local internalAddEventHandler = function(eventName, callback, retirable, allowLocalNetworkEvent)",
  "local internalRegisterNUICallback = function",
);
const nativeExecCacheBootstrapBlock = blockBetween(
  client,
  ";(function(callbackA, callbackB, callbackC)",
  "local internalSendNUIMessage = (function(rawSendNuiMessage)",
);
assert.doesNotMatch(
  client,
  /nativeSnapshot\.AddEventHandler\('onClientResource(?:Start|Stop)', clearResourceCaches\)/,
  "native-exec cache callbacks must not bypass the canonical handler ledger",
);
assert.match(nativeExecBlock, /NativeExecResourceCacheHandler', clearResourceCaches/);
assert.match(nativeExecBlock, /nativeExecResourceCacheHandler',\s*clearResourceCaches/);
assert.match(nativeExecBlock, /__wailsNativeExecResourceCacheHandler', clearResourceCaches/);
assert.match(nativeExecCacheBootstrapBlock, /internalAddEventHandler\('onClientResourceStart', callback\)/);
assert.match(nativeExecCacheBootstrapBlock, /internalAddEventHandler\('onClientResourceStop', callback\)/);
assert.match(nativeExecCacheBootstrapBlock, /native-exec-cache-handler-registration/);
assert.match(
  internalAddEventHandlerBlock,
  /local callbackA = callback[\s\S]*local callbackB = callback[\s\S]*local callbackC = callback[\s\S]*local wrappedCallback = function\(\.\.\.\) LPH_ATTRIBUTES\(VM\(NONE\)\)[\s\S]*Trusted\.WailsCoroutines\[runningThread\] = true[\s\S]*Trusted\.pcall\(\s*privateInternalApis\.AddEventHandler,\s*eventName,\s*wrappedCallback\s*\)/,
  "only the already-private registered callback wrapper may lease its Cfx scheduler coroutine",
);
const protectedHandlerRegistrationBlock = blockBetween(
  client,
  "privateInternalApis.schedulerEventHandlers = Trusted.schedulerEventHandlers",
  "local internalRegisterNUICallback = function",
);
assert.doesNotMatch(internalAddEventHandlerBlock, /Trusted\.xpcall\(callback/);
assert.match(internalAddEventHandlerBlock, /Trusted\.pcall\(trustedCallback, \.\.\.\)/);
assert.match(internalAddEventHandlerBlock, /callbackA == callbackB or callbackA == callbackC/);
assert.match(internalAddEventHandlerBlock, /event-callback-upvalue:/);
assert.match(
  internalAddEventHandlerBlock,
  /if runningThread and previousLease ~= true then Trusted\.WailsCoroutines\[runningThread\] = nil end/,
  "the callback lease must be removed immediately after the exact registered callback returns",
);
assert.match(internalAddEventHandlerBlock, /handlerLedger\('append', record\)/);
assert.match(internalAddEventHandlerBlock, /event-register-ledger-authority/);
assert.match(internalAddEventHandlerBlock, /mirrorRecords\[key\] = wrappedCallback/);
assert.doesNotMatch(internalAddEventHandlerBlock, /record\.active|protectedHandlerCanonical/);
assert.match(internalAddEventHandlerBlock, /networked = networked/);
assert.match(internalAddEventHandlerBlock, /event-handler-preexisting:/);
assert.match(internalAddEventHandlerBlock, /privateInternalApis\.RetireProtectedEventHandler = function\(registration\)/);
// Ends before the per-period cache/flush gate rather than inside it: that section is now wrapped in
// `if fullPeriod then`, so extracting up to clearCacheIfOversized would cut the block mid-`if`.
const protectedHandlerWatchdogBlock = blockBetween(
  nativeExecBlock,
  "local privateApiMetatableOk, privateApiMetatable = Trusted.pcall(",
  "if fullPeriod then",
);
assert.match(client, /local protectedHandlerLedger\s*\n/);
assert.match(protectedHandlerRegistrationBlock, /local function createRecordCapsule\(record\)/);
assert.match(protectedHandlerRegistrationBlock, /local function readRecordCapsule\(capsule\)/);
assert.match(protectedHandlerRegistrationBlock, /records\[capsule\] = count/);
assert.match(protectedHandlerWatchdogBlock, /trustedLedger\('count'\)/);
assert.match(protectedHandlerWatchdogBlock, /trustedLedger\('record', recordIndex\)/);
assert.match(protectedHandlerWatchdogBlock, /trustedLedger\(\s*'active',\s*record\.registration\s*\)/);
assert.match(protectedHandlerWatchdogBlock, /event-ledger-authority-reference/);
assert.match(protectedHandlerRegistrationBlock, /__wailsProtectedHandlerLedger/);
assert.match(protectedHandlerWatchdogBlock, /event-canonical-count/);
assert.doesNotMatch(protectedHandlerWatchdogBlock, /local protectedCount = privateInternalApis\.protectedHandlerCount/);
assert.doesNotMatch(protectedHandlerWatchdogBlock, /trustedDebugReferenceBaseline\.protectedHandler(?:Canonical|Count)|record\.active/);
// The record pass and the cross-check no longer share a sub-tick. The pass runs on the first
// AUDIT_SLICES ticks, the cross-check on the rest against the set the last record tick froze, so no
// single sub-tick carries a record slice AND the whole cross-check - that combination was the
// 6-14ms outlier in a profile of the shipping build. The period and the detection latency are
// unchanged: the pass still completes and is still cross-checked inside one period.
assert.match(
  client,
  /local auditPhase = fullPeriod and \(SWEEP_PHASES - 1\) or \(sweepPhase - 1\)/,
);
assert.match(protectedHandlerWatchdogBlock, /if auditPhase < AUDIT_SLICES and auditExpected ~= nil then/);
assert.match(protectedHandlerWatchdogBlock, /for recordIndex = recordFirst, recordLast do/);
// A pass must restart, never resume, when the ledger changes size: mixing two generations into one
// accumulator would let the cross-check delete a live handler.
assert.match(
  protectedHandlerWatchdogBlock,
  // The bounded gap allows the callback-cell cadence decision, which is also taken once at the
  // start of a pass; what is pinned is that phase 0 resets the accumulator and that a size change
  // in any later phase abandons it rather than resuming into it.
  /if auditPhase == 0 then\s*\n\s*auditExpected = \{\}\s*\n\s*auditCount = protectedCount[\s\S]{0,600}?\n\s*elseif auditExpected ~= nil and auditCount ~= protectedCount then\s*\n\s*auditExpected = nil/,
);
// The cross-check deletes anything the records do not account for, so it may only ever see a set
// that is both COMPLETE and still current. Both are re-checked on every half, not once at freeze.
assert.match(
  protectedHandlerWatchdogBlock,
  /local crossCheckUsable = auditPhase >= AUDIT_SLICES\s*\n\s*and auditPending ~= nil\s*\n\s*and auditPendingCount == protectedCount/,
);
assert.match(
  protectedHandlerWatchdogBlock,
  /if auditPhase == AUDIT_SLICES - 1 and auditExpected ~= nil and auditCount == protectedCount then\s*\n\s*auditPending = auditExpected/,
);
// Frozen by key snapshot, for the same reason as the integrity walks: the mirror half deletes
// entries from the very table it walks.
assert.match(protectedHandlerWatchdogBlock, /for eventName in (?:Trusted\.next|tickNext), auditPending do/);
assert.match(protectedHandlerWatchdogBlock, /for eventName in (?:Trusted\.next|tickNext), protectedMirror do/);
assert.match(protectedHandlerWatchdogBlock, /for keyIndex = crossCheckFirst, crossCheckLast do/);
assert.match(protectedHandlerWatchdogBlock, /for keyIndex = mirrorFirst, mirrorLast do/);
// An unusable ledger root abandons the frozen set too - it was built from a root that is no longer
// trustworthy, and the cross-check deletes on the strength of that set.
assert.match(
  protectedHandlerWatchdogBlock,
  /auditExpected = nil\s*\n(?:\s*--[^\n]*\n)*\s*auditPending = nil\s*\n\s*reportTamper\('wails-private-state-leak', 'event-canonical-root'\)/,
);
assert.match(protectedHandlerWatchdogBlock, /expectedByEvent\[record\.eventName\]/);
assert.match(protectedHandlerWatchdogBlock, /(?:Trusted\.rawset|tickRawset)\(schedulerHandlers, eventName, expected\.entry\)/);
assert.match(protectedHandlerWatchdogBlock, /(?:Trusted\.rawset|tickRawset)\(expected\.handlers, handlerKey, record\.callback\)/);
assert.match(protectedHandlerWatchdogBlock, /event-handler-extra:/);
assert.match(protectedHandlerWatchdogBlock, /event-mirror-record:/);
assert.match(protectedHandlerWatchdogBlock, /private-api-metatable/);
for (const apiName of [
  "AddEventHandler", "RegisterNetEvent", "RemoveEventHandler",
  "RegisterNuiCallbackType", "RegisterResourceAsEventHandler", "RetireProtectedEventHandler",
]) {
  assert.match(protectedHandlerWatchdogBlock, new RegExp(`${apiName} =`));
}
assert.match(
  client,
  /local internalRegisterNUICallback = function\(callbackType, callback\)[\s\S]*return internalAddEventHandler\('__cfx_nui:' \..*callbackType/,
  "NUI callbacks must pass through the same canonical handler seal as local and net events",
);
// Deliberately NOT wrapped - see the block header for why (hot-path + self-recursion risk). Scoped
// to just the PROTECTED_EXEC_NATIVES table contents, not the whole block - 'CreateThread' also
// legitimately appears in FUNCTION_START_TERMS above (an unrelated source-pattern string, not a
// wrapped native), which a whole-block substring search would false-positive against.
const protectedExecNativesTable = blockBetween(
  nativeExecBlock,
  "local PROTECTED_EXEC_NATIVES = {",
  "for i = 1, #PROTECTED_EXEC_NATIVES do",
);
const protectedExecNames = [...protectedExecNativesTable.matchAll(/'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
const expectedProtectedExecNames = [
  "TriggerEvent", "TriggerLatentServerEvent", "RegisterCommand", "RenderScriptCams",
  "SetEntityCoords", "SetEntityCoordsNoOffset", "SetPedCoordsKeepVehicle", "SetPedIntoVehicle",
  "TaskWarpPedIntoVehicle", "SetEntityHealth", "SetEntityProofs", "SetEntityCanBeDamaged",
  "SetPlayerInvincible", "SetEntityInvincible", "SetEntityVisible", "CreateRuntimeTxd",
  "CreateWeaponObject", "NetworkRegisterEntityAsNetworked", "CreateObject", "CreateObjectNoOffset",
  "CreateVehicle", "CreatePed", "CreatePedInsideVehicle", "ClonePed", "ClonePedEx",
  "SpawnVehicle", "SpawnObject", "SetStateBagValue", "GiveWeaponToPed", "AddAmmoToPed",
  "SetPedInfiniteAmmo", "SetRunSprintMultiplierForPlayer", "SetPedMoveRateOverride",
  "SetEntityVelocity", "ApplyForceToEntity", "SetVehicleCheatPowerIncrease",
  "NetworkSetInSpectatorMode", "SetNightvision", "AddExplosion", "SetEntityCollision",
  "SetEntityCompletelyDisableCollision", "SetEntityNoCollisionEntity", "FreezeEntityPosition",
  "SetEntityAlpha", "ResetEntityAlpha", "SetPedArmour", "SetPedMaxHealth",
  "SetEntityMaxHealth", "SetPedCanRagdoll", "SetPedConfigFlag", "SetPedSuffersCriticalHits",
  "SetCurrentPedWeapon", "GiveDelayedWeaponToPed", "RemoveAllPedWeapons", "SetPedAmmo",
  "SetAmmoInClip", "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier",
  "SetVehicleEngineTorqueMultiplier", "SetVehicleFixed", "SetVehicleEngineHealth",
  "SetVehicleBodyHealth", "SetVehicleUndriveable", "NetworkResurrectLocalPlayer",
  "ResurrectPed", "ClearPedTasksImmediately", "QuitGame", "ToggleUsePickupsForPlayer",
  "DisableVehicleWeapon", "SetEntityAsMissionEntity", "DeleteVehicle", "DeleteObject",
  "DeletePed", "RemoveWeaponFromPed", "DeleteEntity", "DetachEntity", "SetWeaponDamageModifier",
  "ClearPedLastWeaponDamage", "ClearEntityLastWeaponDamage", "GetResourceKvpString",
  "GetResourceKvpInt", "GetResourceKvpFloat", "SetResourceKvp", "SetResourceKvpNoSync",
  "SetResourceKvpInt", "SetResourceKvpIntNoSync", "SetResourceKvpFloat",
  "SetResourceKvpFloatNoSync", "DeleteResourceKvp", "StartFindKvp", "FindKvp", "EndFindKvp",
];
for (const name of protectedExecNames) {
  assert.doesNotMatch(
    clientCodeWithoutLineComments,
    new RegExp(`(?<![.:A-Za-z0-9_])${name}\\s*\\(`),
    `publicly denied execution native still has a legitimate bare client.lua call site: ${name}`,
  );
}
assert.deepEqual(
  [...protectedExecNames].sort(),
  [...expectedProtectedExecNames].sort(),
  "the curated protected-exec surface changed without an explicit security-contract review",
);
assert.ok(
  !protectedExecNames.includes("CancelEvent"),
  "CancelEvent must not use the source-sensitive native-exec wrapper; FiveM can dispatch it without a stable Lua frame",
);
assert.ok(
  protectedDynamicNames.has("CancelEvent"),
  "CancelEvent must remain pinned by the dynamic-native integrity baseline",
);
assert.match(
  nativeExecBlock,
  /if name ~= 'SetEntityCoords' then PRIVATE_NATIVE_KEYS\[name\] = true end\s*\n\s*protectNative\(name\)/,
  "every protected execution native except the reviewed NoClip recovery call must stay private",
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
assert.ok(protectedExecNames.length > 0, "PROTECTED_EXEC_NATIVES extraction must not be empty");
for (const name of protectedExecNames) {
  if (protectedGlobalNames.has(name) || protectedDynamicNames.has(name)) {
    assert.match(protectNativeBlock, /nativeSnapshot\[name\] = privateWrapper/);
    assert.match(protectNativeBlock, /protectedDynamicFunctions\[name\] = privateWrapper/);
    assert.match(protectNativeBlock, /Trusted\.PublicSurface\.globalOverrides\[name\] = Trusted\.PublicSurface\.deny/);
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
  "local level, levelInfo = searchInStacksDesc(stacks, 'citizen:/scripting/lua/scheduler.lua', 64, 69, 67, 'wrap')",
);
assert.match(detection1CodeBlock, /return false, 'exec#1:' \.\. funcName\s*\n\s*end/);
assert.doesNotMatch(detection1CodeBlock, /source == '=\?'/, "detection #1 must reject on short_src=='?' alone, not require source=='=?' too");
assert.doesNotMatch(detection1CodeBlock, /info2\.name/, "detection #1 must reject on short_src=='?' alone, not require info2.name too");
const laterEarlyExitBlock = blockBetween(nativeExecBlock, "local level, levelInfo = searchInStacksDesc(stacks, 'citizen:/scripting/lua/scheduler.lua', 64, 69, 67, 'wrap')", "if info.what == 'Lua' and info.namewhat ~= 'metamethod' and info2.namewhat ~= '' and");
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

// Runtime compilation has no legitimate caller in this fused resource. It is denied outright
// instead of routed through a validator closure whose upvalues would expose the raw compiler.
assert.doesNotMatch(nativeExecBlock, /local function isSpoofedResourceChunkname\(chunkname\)/);
const protectLoadBlock = blockBetween(
  nativeExecBlock,
  "local function protectLoadFunction(name)",
  "protectLoadFunction('load')",
);
assert.match(protectLoadBlock, /wrappedNativeWrappers\[name\] = Trusted\.PublicSurface\.denyLoader/);
assert.match(protectLoadBlock, /nativeSnapshot\[name\] = Trusted\.PublicSurface\.denyLoader/);
assert.match(protectLoadBlock, /Trusted\.PublicSurface\.globalOverrides\[name\] = Trusted\.PublicSurface\.denyLoader/);
assert.match(protectLoadBlock, /Trusted\.rawset\(globalEnvironment, name, Trusted\.PublicSurface\.denyLoader\)/);
assert.doesNotMatch(protectLoadBlock, /return original\(/);
assert.doesNotMatch(protectLoadBlock, /local wrapper = function/);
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
assert.match(protectCitizenBlock, /wrappedCitizenMembers\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectCitizenBlock, /Trusted\.rawset\(citizenTable, name, Trusted\.PublicSurface\.deny\)/);
assert.doesNotMatch(protectCitizenBlock, /local wrapper = function/);
assert.doesNotMatch(protectCitizenBlock, /return original\(\.\.\.\)/);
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
assert.doesNotMatch(protectDebugBlock.replace(/--[^\r\n]*/g, ""), /reportTamper/);
assert.match(protectDebugBlock, /wrappedDebugMembers\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectDebugBlock, /debugBacking\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectDebugBlock, /debugBaseline\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(protectDebugBlock, /Trusted\.rawset\(debugTable, name, Trusted\.PublicSurface\.deny\)/);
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
assert.match(nativeExecBlock, /not tickSame\(tickRawget\(globalEnvironment, 'Citizen'\), citizenTable\)/);
assert.match(nativeExecBlock, /reportTamper\('citizen-member-shadow', name\)/);
assert.match(nativeExecBlock, /reportTamper\('debug-member-shadow', name\)/);
assert.doesNotMatch(client, /GetFunctionSource\s*=\s*function/);
assert.match(client, /trustedWailsTable\.Functions = \{\}/);
assert.match(client, /reportTamper\('wails-functions-shadow'/);

// Once every reviewed dynamic native is pinned, the original Cfx lazy loader must no longer be
// reachable through a public closure/upvalue. Unknown globals fail closed without carrying a
// private loader baseline that debug/upvalue tooling could extract.
assert.match(nativeExecBlock, /local blockedGlobalNativeIndex = Trusted\.PublicSurface\.deny/);
assert.match(nativeExecBlock, /Trusted\.rawset\(Trusted\.metatableSnapshots\.globalMetatable, '__index', blockedGlobalNativeIndex\)/);
assert.match(nativeExecBlock, /Trusted\.metatableSnapshots\.globalFields\.__index = blockedGlobalNativeIndex/);
assert.doesNotMatch(nativeExecBlock, /guardedGlobalNativeIndex|originalGlobalNativeIndex/);
assert.match(nativeExecBlock, /Trusted\.metatableSnapshots\.globalFields\.__metatable = false/);
assert.match(nativeExecBlock, /local blockedFileLoader = Trusted\.PublicSurface\.denyLoader/);
for (const loader of ["'loadfile'", "'dofile'"]) assert.match(nativeExecBlock, new RegExp(loader));
assert.match(
  client,
  /PublicSurface = \{\s*deny = function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\) return nil end,\s*denyLoader = function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\) return nil, 'blocked' end,\s*globalOverrides = \{\},\s*\}/,
  "public capability blockers must remain literal zero-upvalue functions",
);
assert.match(client, /Trusted\.PublicSurface\.globalOverrides\.CreateThread = Trusted\.PublicSurface\.deny/);
assert.match(client, /Trusted\.rawset\(globalEnvironment, 'CreateThread', Trusted\.PublicSurface\.deny\)/);
assert.match(client, /Trusted\.rawset\(nativeSnapshot\.Citizen, 'CreateThread', Trusted\.PublicSurface\.deny\)/);
assert.match(
  client,
  /local trusted = (?:Trusted\.PublicSurface\.globalOverrides|sweepGlobalOverrides)\[name\] or nativeSnapshot\[name\]/,
);
assert.match(
  client,
  /local privateExpected = nativeSnapshot\[name\][\s\S]*protectedDynamicFunctions\[name\] ~= privateExpected[\s\S]*protectedDynamicFunctions\[name\] = privateExpected[\s\S]*local trusted = (?:Trusted\.PublicSurface\.globalOverrides|sweepGlobalOverrides)\[name\] or privateExpected/,
  "the mutable private detection table must be repaired from an independent pinned baseline",
);
const publicDynamicDenyBlock = blockBetween(
  nativeExecBlock,
  "for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do\n        local name = PROTECTED_DYNAMIC_FUNCTION_NAMES[i]\n        if Trusted.type(protectedDynamicFunctions[name]) == 'function' then",
  "if Trusted.type(Trusted.metatableSnapshots.globalMetatable) ~= 'table' then",
);
assert.match(publicDynamicDenyBlock, /for i = 1, #PROTECTED_DYNAMIC_FUNCTION_NAMES do/);
assert.match(publicDynamicDenyBlock, /wrappedNativeWrappers\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(publicDynamicDenyBlock, /Trusted\.PublicSurface\.globalOverrides\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(publicDynamicDenyBlock, /Trusted\.rawset\(globalEnvironment, name, Trusted\.PublicSurface\.deny\)/);
for (const sourceContract of [
  /local blockedInternalApi = Trusted\.PublicSurface\.deny/,
  /local blockedEventBridge = Trusted\.PublicSurface\.deny/,
  /local blockedGlobalNativeIndex = Trusted\.PublicSurface\.deny/,
]) {
  assert.match(client, sourceContract);
}
const publicNativeWrapperAssignments = [
  ...client.matchAll(/wrappedNativeWrappers\[name\]\s*=\s*([^\r\n]+)/g),
].map((match) => match[1].trim());
for (const assignedValue of publicNativeWrapperAssignments) {
  assert.ok(
    [
      "Trusted.PublicSurface.deny",
      "Trusted.PublicSurface.denyLoader",
      "blockedFileLoader",
      "blockedInternalApi",
      "blockedEventBridge",
      // Only Cfx's two MsgPack function-reference refcount helpers may retain their admitted
      // runtime-owned named-native identity; the exact two-name branch is asserted above.
      "runtimeOriginal",
    ].includes(assignedValue),
    `public native watchdog retained a stateful/private wrapper: ${assignedValue}`,
  );
}
assert.doesNotMatch(client, /wrappedNativeWrappers\[name\] = privateWrapper/);
assert.doesNotMatch(client, /wrappedCitizenMembers\[name\] = privateWrapper/);
assert.doesNotMatch(client, /wrappedDebugMembers\[name\] = privateWrapper/);

// Confirm real Lua 5.4-style upvalue semantics, not only source spelling: every custom Lua function
// identity that can be installed into a public capability slot has zero retrievable upvalues.
const publicBlockerVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(publicBlockerVm);
// Mirrors the production shape exactly, including the unobfuscated cost of the macro: the
// VM(NONE) call is an ordinary global read until Luraph consumes it, so the
// blockers legitimately carry an _ENV cell here. Nothing beyond that single environment upvalue may
// ever be retrievable, which is the property the runtime guard enforces.
const publicBlockerProbe = `
LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local blockers = {
  deny = function() LPH_ATTRIBUTES(VM(NONE)) return nil end,
  denyLoader = function() LPH_ATTRIBUTES(VM(NONE)) return nil, 'blocked' end,
}
for name, fn in pairs(blockers) do
  for index = 1, 8 do
    local upvalueName, upvalueValue = debug.getupvalue(fn, index)
    if upvalueName == nil then break end
    if upvalueValue ~= _ENV then return false, name .. ':' .. upvalueName end
  end
end
return true, 'ok'
`;
assert.equal(
  lauxlib.luaL_loadstring(publicBlockerVm, to_luastring(publicBlockerProbe)),
  lua.LUA_OK,
  "public blocker upvalue probe must compile",
);
assert.equal(
  lua.lua_pcall(publicBlockerVm, 0, 2, 0),
  lua.LUA_OK,
  "public blocker upvalue probe must run",
);
assert.equal(lua.lua_toboolean(publicBlockerVm, -2), true);
assert.equal(to_jsstring(lua.lua_tostring(publicBlockerVm, -1)), "ok");
lua.lua_close(publicBlockerVm);
// The gameplay cycle fence is anchored on the coroutine, not on the call stack. Pin both halves:
// the thread comparison must stay, and the owner record must only ever accept a real registered
// function (handed over by the private scheduler at declare, never taken from the stack).
assert.match(
  client,
  /local witnessAccepted = record ~= nil and runningThread ~= nil\s*\n\s*and record\.thread == runningThread/,
);
assert.match(
  client,
  /local function registerOwner\(operation, workerName, runningThread, caller\)\s*\n\s*if not isRosterWorker\(workerName\) or Trusted\.type\(caller\) ~= 'function' then return false end/,
);
// Reintroducing a stack-derived caller comparison here re-breaks every obfuscated build: under a
// virtualizing obfuscator debug.getinfo(2) reports the VM dispatch closure, never the worker.
assert.doesNotMatch(client, /ownerCaller == caller|record\.caller == caller/);

assert.match(client, /local function blockerHasUpvalues\(fn\)/);
assert.match(
  client,
  /local inspected, upvalueName, upvalueValue =\s*Trusted\.pcall\(Trusted\.debug\.getupvalue, fn, blockerIndex\)/,
);
// Exactly one tolerated cell, and only when it is the chunk environment itself.
assert.match(client, /if upvalueValue ~= globalEnvironment then return true end/);
assert.match(
  client,
  /if blockerHasUpvalues\(Trusted\.PublicSurface\.deny\)\s*or blockerHasUpvalues\(Trusted\.PublicSurface\.denyLoader\)/,
);
assert.match(
  client,
  /Trusted\.pcall\(trustedTriggerServerEvent, 'wails:bootstrapCompromised', 'public-blocker-upvalue'\)/,
);
assert.ok(
  client.indexOf("if blockerHasUpvalues(Trusted.PublicSurface.deny)")
    < client.indexOf("Trusted.rawset(globalEnvironment, 'CreateThread', Trusted.PublicSurface.deny)"),
  "post-Luraph blocker identities must be verified before any public slot can expose them",
);
const preResolvedNativeGateBlock = blockBetween(
  nativeExecBlock,
  "local function protectPreResolvedNative(name, original)",
  "local function protectNative(name)",
);
assert.match(preResolvedNativeGateBlock, /Trusted\.WailsCoroutines\[runningThread\] ~= true/);
assert.match(preResolvedNativeGateBlock, /reportTamper\('native-exec-unisolated', name\)/);
assert.match(preResolvedNativeGateBlock, /return original\(\.\.\.\)/);
assert.match(preResolvedNativeGateBlock, /wrappedNativeWrappers\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(preResolvedNativeGateBlock, /nativeSnapshot\[name\] = privateWrapper/);
assert.match(preResolvedNativeGateBlock, /updatePublicNativeEntry\(name, privateWrapper\)/);
assert.match(preResolvedNativeGateBlock, /Trusted\.PublicSurface\.globalOverrides\[name\] = Trusted\.PublicSurface\.deny/);
assert.match(preResolvedNativeGateBlock, /Trusted\.rawset\(globalEnvironment, name, Trusted\.PublicSurface\.deny\)/);
assert.doesNotMatch(preResolvedNativeGateBlock, /Trusted\.rawset\(globalEnvironment, name, privateWrapper\)/);
assert.match(preResolvedNativeGateBlock, /info\.source == '@' \.\. name \.\. '\.lua'/);
assert.match(preResolvedNativeGateBlock, /protectedDynamicFunctions\[name\] == nil/);

// Cross-check comparisons remain strict, but missing/throwing calls and a temporarily absent ped
// are availability states. Only three consecutive value mismatches on the same target escalate.
assert.match(nativeCrossCheck, /namedBoolean ~= nil and rawBoolean ~= nil and namedBoolean == rawBoolean/);
assert.match(nativeCrossCheck, /Trusted\.type\(namedValue\) == 'number'/);
assert.match(nativeCrossCheck, /Trusted\.type\(rawValue\) == 'number'/);
assert.match(nativeCrossCheck, /return false\s*\n\s*end\s*\n\s*local crossCheckResultMarkers = \{/);
assert.doesNotMatch(nativeCrossCheck, /noteWeakExecutionAnomaly\('native-cross-check-call'/);
assert.match(nativeCrossCheck, /clearWeakExecutionAnomaly\('native-cross-check-call', 'player-ped'\)/);
assert.match(nativeCrossCheck, /mismatchStreaks\[target\.name\] = nil/);
assert.doesNotMatch(nativeCrossCheck, /local checkCompleted = false/);
assert.match(nativeCrossCheck, /if executionContextOk then/);
assert.doesNotMatch(nativeCrossCheck, /if executionContextOk and checkCompleted then/);
assert.match(nativeCrossCheck, /securityThreadPulses\.nativeCrossCheck = securityThreadPulses\.nativeCrossCheck \+ 1/);

// POCs 1-3 and 9-10: the public helpers' actual function bodies and their private state are
// baselined and repaired. This explicitly covers in-place edits of the extracted detectionConfig
// table, setupvalue(secureSend = noop), setupvalue(sessionToken = nil), and the "same function
// identity, changed behaviour" case without relying on Luraph's Lua-5.1-only NO_UPVALUES macro.
assert.match(
  client,
  /local trustedSessionState = \{\s*\n\s*token = nil,\s*\n\s*transportSessionId = nil,\s*\n\s*transportEpoch = nil,/,
);
assert.doesNotMatch(client, /trustedWailsTable\.SessionToken\s*=/);
assert.match(client, /(?:Trusted\.rawget|sweepRawget|tickRawget)\(trustedWailsTable, 'SessionToken'\) ~= nil/);
assert.match(client, /(?:Trusted\.rawset|sweepRawset|tickRawset)\(trustedWailsTable, 'SessionToken', nil\)/);
assert.match(client, /local trustedSecureSend = secureSend/);
assert.match(client, /local trustedDetectionConfigSnapshot = \{\}/);
assert.match(client, /updateDetectionConfigBaseline\(detectionConfig\)/);
assert.match(client, /trustedWailsTable\.BanPlayer = trustedBanPlayerBody/);
assert.match(client, /trustedDebugReferenceBaseline\.banPlayerAuthorityA = trustedBanPlayer/);
assert.match(client, /trustedDebugReferenceBaseline\.banPlayerAuthorityE = trustedBanPlayer/);
assert.match(client, /if bestVotes < 3 and reportTamper then/);
assert.match(client, /reportTamper\('wails-private-state-leak', 'ban-player-local'\)/);
assert.match(client, /trustedWailsTable\.IsEnabled = trustedIsEnabledBody/);
const trustedIsEnabledBlock = blockBetween(
  client,
  "local trustedIsEnabledBody = function(detectionType)",
  "trustedWailsTable.IsEnabled = trustedIsEnabledBody",
);
assert.match(trustedIsEnabledBlock, /local expected = Trusted\.rawget\(trustedDetectionConfigSnapshot, detectionType\)/);
assert.match(trustedIsEnabledBlock, /Trusted\.rawget\(trustedDetectionConfig, detectionType\) ~= expected/);
assert.match(trustedIsEnabledBlock, /Trusted\.rawset\(trustedDetectionConfig, detectionType, expected\)/);
assert.match(trustedIsEnabledBlock, /return expected == true/);
assert.doesNotMatch(trustedIsEnabledBlock, /return trustedDetectionConfig\[detectionType\] == true/);
const gameplayDecisionLeaseBlock = blockBetween(
  client,
  "trustedWailsTable.IsEnabled = trustedIsEnabledBody",
  "trustedWailsTable.Functions = {}",
);
assert.match(
  gameplayDecisionLeaseBlock,
  /local isDetectionEnabled = function\(detectionType\)\s*\n\s*securityThreadPulses\.gameplayDecision = securityThreadPulses\.gameplayDecision \+ 1\s*\n\s*return trustedIsEnabledBody\(detectionType\)/,
);
assert.match(client, /local trustedIsDetectionEnabled = isDetectionEnabled/);
assert.match(client, /label = 'isDetectionEnabled',[\s\S]*?fn = trustedIsDetectionEnabled/);
assert.match(
  client,
  /if isDetectionEnabled ~= trustedIsDetectionEnabled then\s*\n\s*isDetectionEnabled = trustedIsDetectionEnabled\s*\n\s*if reportTamper then reportTamper\('closure-upvalue', 'legacy-gate\.isDetectionEnabled'\) end/,
  "the private gameplay policy gate must be restored even when an executor changes only its lexical local",
);
assert.match(client, /local clientFullyInitialized = false/);
assert.match(
  client,
  /if detectionType == 'AntiCheatTamper' or detectionType == 'AntiVanity' then return true end/,
);
assert.match(client, /if not clientFullyInitialized then return false end/);
assert.match(client, /local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'/);
// Admission handshake speed-up: before admission the client heartbeats and sends live_state once a
// second, and the server nudges the next heartbeat. Every admission decision still happens on an
// authenticated heartbeat; the nudge is server-source and session-token bound and carries no data.
assert.match(
  client,
  /internalAddEventHandler\(AUTHORITATIVE_CLIENT_EVENTS\.heartbeatNow, function\(token\)\s*\n\s*if not isAuthoritativeServerEvent\('heartbeat-now'\) then return end\s*\n\s*if token ~= sessionToken then return end\s*\n\s*Trusted\.heartbeatWakeRequested = true\s*\n\s*end\)/,
  "the heartbeat nudge must be server-source and session-token bound and only set the wake flag",
);
assert.match(
  client,
  /if trustedSessionState\.sessionAdmittedAt ~= 0 then\s*\n\s*Trusted\.Citizen\.Wait\(HEARTBEAT_SEND_INTERVAL_MS\)/,
  "after admission the heartbeat keeps its normal cadence",
);
assert.match(client, /not \(Trusted\.heartbeatWakeRequested and waited >= 250\)/, "early heartbeats stay at least 250ms apart");
assert.match(
  client,
  /Trusted\.Citizen\.Wait\(1000\)\s*if sessionToken then/,
  "live_state runs at 1s: the held-state server lanes judge five 1s samples",
);
assert.equal(
  (server.match(/TriggerClientEvent\(WailsSessionSecurityPrivate\.heartbeatNowEvent, (src|targetId), sessionTokens\[\1\]\)/g) || []).length,
  2,
  "the server nudges exactly on live_state establishment and on the finished clientloader",
);
{
  // 1/s before admission must fit the buckets that guard both lanes (a relation, not the numbers).
  const bucket = (name) => {
    const match = server.match(new RegExp(name + String.raw` = \{ burst = (\d+), window = (\d+) \}`));
    assert.ok(match, name + " bucket must exist");
    return Number(match[1]) / (Number(match[2]) / 1000);
  };
  assert.ok(bucket("livestate") >= 1, "the livestate bucket must allow one frame per second");
  assert.ok(bucket("heartbeat") >= 1.25, "the heartbeat bucket must allow 1/s plus nudged heartbeats");
  const ingressLiveState = read("Wails/stuff/server/ingress.js").match(/live_state: Object\.freeze\(\{ maxBytes: [^,]+, burst: (\d+) \}\)/);
  assert.ok(ingressLiveState && Number(ingressLiveState[1]) >= 10, "ingress must allow ten live_state frames per window");
}
assert.match(client, /local REQUIRED_HEARTBEAT_SUCCESSES = 3/);
assert.match(client, /isAuthoritativeServerEvent\('heartbeat-ready'\)/);
assert.match(client, /clientFullyInitialized = true/);
assert.match(client, /isDetectionEnabled\('NoClip'\)/);
assert.match(client, /local trustedWailsNewIndex = nativeSnapshot\.rawset/);
assert.match(client, /trustedBanPlayer\('NoClip',/);
assert.doesNotMatch(client, /Wails\.Report/);
assert.doesNotMatch(client, /reportDetection/);
assert.match(client, /local detectionReportAlreadySent = false/);
assert.match(client, /detectionReportAlreadySent = true/);
assert.match(client, /trustedDetectionReportAlreadySent = true/);
assert.match(client, /BanPlayer\.detectionReportAlreadySent/);
const trustedBanPlayerBlock = blockBetween(
  client,
  "local trustedBanPlayerBody = function(detectionType, reason)",
  "trustedWailsTable.BanPlayer = trustedBanPlayerBody",
);
assert.match(
  trustedBanPlayerBlock,
  /if detectionType ~= 'AntiCheatTamper'[\s\S]*and detectionType ~= 'AntiTriggerClientEvent'[\s\S]*and not clientFullyInitialized[\s\S]*then\s*return false/,
);
assert.match(trustedBanPlayerBlock, /local reportPending = #pendingDetectionReports > 0/);
assert.match(
  trustedBanPlayerBlock,
  /if detectionReportAlreadySent ~= reportPending\s*\n\s*or trustedDetectionReportAlreadySent ~= reportPending/,
);
assert.match(trustedBanPlayerBlock, /reportTamper\('detection-report-state', 'latch-invariant'\)/);
assert.match(trustedBanPlayerBlock, /if not sessionToken then[\s\S]*setPreReadyMandatoryReport\(reason\)[\s\S]*return false\s*end/);
assert.match(trustedBanPlayerBlock, /detectionType == 'AntiTriggerClientEvent'/);
assert.doesNotMatch(client, /securityThreadPulses\.preReadyMandatoryReport/);
assert.match(client, /local setPreReadyMandatoryReport, takePreReadyMandatoryReport = \(function\(\)/);
assert.match(client, /local issued = 0[\s\S]*local consumed = 0[\s\S]*local capsule = nil/);
assert.equal(
  [...client.matchAll(/takePreReadyMandatoryReport\(\)/g)].length,
  2,
  "the mandatory boot-window report must flush after init and after heartbeat-ready",
);
assert.equal(
  [...client.matchAll(/trustedBanPlayer\('AntiTriggerClientEvent', preReadyReason\)/g)].length,
  2,
);
assert.equal(
  [...client.matchAll(/if preReadyIntact ~= true then/g)].length,
  2,
  "both flush lanes must reject a poisoned mandatory-report capsule even when pending was forged false",
);
assert.equal(
  [...client.matchAll(/reportTamper\('wails-private-state-leak', 'pre-ready-mandatory-report'\)/g)].length,
  2,
);
assert.doesNotMatch(trustedBanPlayerBlock, /or reportPending then return/);
assert.match(trustedBanPlayerBlock, /local reportId, isNewReport = notePendingDetectionReport\(detectionType, reason\)/);
assert.match(trustedBanPlayerBlock, /if not reportId then return false end/);
assert.match(trustedBanPlayerBlock, /if not isNewReport then return true end/);
assert.match(trustedBanPlayerBlock, /configRevision = detectionConfigRevision/);
assert.ok(
  trustedBanPlayerBlock.indexOf("and detectionType ~= 'AntiTriggerClientEvent'")
    < trustedBanPlayerBlock.indexOf("notePendingDetectionReport(detectionType, reason)")
    && trustedBanPlayerBlock.indexOf("detectionReportAlreadySent = true")
    < trustedBanPlayerBlock.indexOf("secureSend('detection_report'"),
  "normal gameplay reports must be ready-gated before they enter the witness queue, and the local latch must be owned before delivery",
);
assert.doesNotMatch(trustedBanPlayerBlock, /clearPendingDetectionReport/);
assert.match(client, /internalRegisterNetEvent\(AUTHORITATIVE_CLIENT_EVENTS\.detectionReportAck\)/);
const reportAckHandler = blockBetween(
  client,
  "internalAddEventHandler(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck",
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionConfigUpdate)",
);
assert.match(
  reportAckHandler,
  /if not isAuthoritativeServerEvent\('detection-report-ack'\) or token ~= sessionToken then return end/,
);
assert.match(reportAckHandler, /if clearPendingDetectionReport\(token, reportId\) then/);
assert.ok(
  reportAckHandler.indexOf("clearPendingDetectionReport(token, reportId)")
    < reportAckHandler.indexOf("detectionReportAlreadySent = reportPending"),
  "only an ACK for the exact pending report may recompute the aggregate client latch",
);
assert.doesNotMatch(client, /secureControlHandlers\.detection_report_ack/);
const clientDetectionWitnessBlock = blockBetween(
  client,
  "local function notePendingDetectionReport(detectionType, reason)",
  "if preexistingWailsValue ~= nil",
);
assert.match(clientDetectionWitnessBlock, /createdHeartbeatTick = securityThreadPulses\.heartbeat/);
assert.doesNotMatch(client, /trustedDebugReferenceBaseline\.pendingDetectionReportCanonical/);
assert.doesNotMatch(client, /privateInternalApis\.pendingDetectionReportCanonical/);
assert.doesNotMatch(client, /securityThreadPulses\.pendingDetectionReportCanonical/);
assert.match(client, /local canonicalSeal = \{\}/);
assert.match(client, /local canonicalCount = 0[\s\S]*local canonicalCountMirror = 0/);
assert.match(client, /local canonicalSequence = 0[\s\S]*local canonicalSequenceMirror = 0/);
assert.match(client, /Trusted\.rawset\(canonical, capsule, reportId\)/);
assert.match(clientDetectionWitnessBlock, /heartbeatTamperReason\('append', \{/);
assert.match(
  clientDetectionWitnessBlock,
  /heartbeatTamperReason\('remove', \{ token = token, reportId = reportId \}\)/,
);
assert.match(client, /label = 'heartbeatTamperReason',[\s\S]*canonicalCount = true,[\s\S]*canonicalSequenceMirror = true/);
assert.match(clientDetectionWitnessBlock, /heartbeatTamperReason\('find', \{/);
assert.match(
  clientDetectionWitnessBlock,
  /if #pendingDetectionReports >= MAX_PENDING_DETECTION_REPORTS then\s*\n\s*Trusted\.noteDroppedDetectionReport\(detectionType\)\s*\n\s*return nil, false/,
  "a full queue still drops the new report, but it is counted instead of vanishing",
);
assert.doesNotMatch(clientDetectionWitnessBlock, /Trusted\.table\.remove\(pendingDetectionReports, 1\)/);
assert.match(clientDetectionWitnessBlock, /local reportPending = #pendingDetectionReports > 0/);
assert.match(clientDetectionWitnessBlock, /reportTamper\('detection-report-state', 'heartbeat-latch-invariant'\)/);
assert.match(
  clientDetectionWitnessBlock,
  /return heartbeatTamperReason\('witness', securityThreadPulses\.heartbeat\)/,
);
assert.match(client, /heartbeatTick - snapshot\.createdHeartbeatTick >= 2/);
assert.match(client, /reportTamper\('wails-private-state-leak', 'detection-report-queue'\)/);
assert.doesNotMatch(client, /DETECTION_REPORT_HEARTBEAT_GRACE_MS/);

// Enqueue success is part of detector state. A full queue must not clear a strike or permanently
// consume a one-shot finding before any authenticated report owns it.
assert.match(
  legacyReportAuthorityBlock,
  /if not enabled\(name\) then return false end[\s\S]*return candidate\(name, reason\) == true/,
);
const legacyConfirmBlock = blockBetween(
  legacyClientDetectionSuite,
  "local function confirm(name, key, threshold, windowMs, reason, grant)",
  "local function policyHashName",
);
const legacyStateAuthorityBlock = blockBetween(
  legacyClientDetectionSuite,
  "local strikeLedger, strikeLedgerMutation = (function()",
  "local function resetStrike(key)",
);
const heartbeatFieldSanitizerBlock = blockBetween(
  client,
  "local function sanitizeHeartbeatField(value, maxLength, allowComma)",
  "local clientBootGeneration = Trusted.string.gsub(",
);
const detectionQueueRepairBlock = blockBetween(
  client,
  "local heartbeatTamperReason = (function()",
  "local function notePendingDetectionReport(detectionType, reason)",
);
assert.match(legacyConfirmBlock, /if report\(name, reason\) then\s*\n\s*resetStrike\(key\)\s*\n\s*return true/);
assert.doesNotMatch(legacyConfirmBlock, /resetStrike\(key\)\s*\n\s*report\(name, reason\)/);
assert.match(legacyConfirmBlock, /strikeLedger\(\s*'increment', suite\.states, key, now, windowMs, strikeLedgerMutation/);
assert.doesNotMatch(legacyConfirmBlock, /suite\.states\.(?:strikes|strikeTimes)\[/);
// Two private copies per capsule since 2026-10-01 (detect, never repair): enough to see any
// single-copy tampering, which is all a detect-and-ban model needs.
assert.match(legacyStateAuthorityBlock, /local ledgerA, ledgerB = \{\}, \{\}/);
assert.match(legacyStateAuthorityBlock, /local mapA, mapB = \{\}, \{\}/);
// Fail-safe decisions under disagreement: the larger strike count wins, an allowance needs both.
assert.match(legacyStateAuthorityBlock, /if countB ~= nil and \(count == nil or countB > count\) then/);
assert.match(legacyStateAuthorityBlock, /local present = rawA == true and rawB == true/);
assert.match(legacyStateAuthorityBlock, /providedCapability ~= mutationCapability/);
assert.match(legacyStateAuthorityBlock, /Trusted\.WailsCoroutines\[runningThread\] == true/);
assert.match(legacyStateAuthorityBlock, /operation == 'seal-bootstrap'[\s\S]*bootstrapOpen = false/);
assert.match(
  legacyClientDetectionSuite,
  /if enabled\('AntiDevTools'\) then\s*\n\s*report\('AntiDevTools', 'Player tried to use dev tools \(V\d+\)'\)/,
);
assert.doesNotMatch(legacyClientDetectionSuite, /devToolsReported/);
const preexistingWailsDiagnostic = blockBetween(
  client,
  "if preexistingWailsValue ~= nil then",
  "local function clearCurrentDebugHook(context)",
);
assert.match(preexistingWailsDiagnostic, /bootstrap cleared pre-existing Wails global/);
assert.match(preexistingWailsDiagnostic, /queueLiveStateDevLog\('warn'/);
assert.doesNotMatch(preexistingWailsDiagnostic, /reportTamper/);
const serverDetectionWitnessHandler = blockBetween(
  server,
  "local function handleHeartbeatDetectionReportWitness(src, reportWitness)",
  "local function describeHeartbeatPacketValue(value)",
);
assert.match(serverDetectionWitnessHandler, /if reportWitness == '-' then return true end/);
assert.match(
  serverDetectionWitnessHandler,
  /reportWitness:match\('\^\(%d\+\),\(%d\+\),\(\[\^,\]\+\),\(\[\^,\]\*\)\$'\)/,
  "the fallback witness must bind the report to its detection-policy revision",
);
assert.match(
  serverDetectionWitnessHandler,
  /if hasReceivedDetectionReportId\(src, reportId\) and not healthRefillReplay\s*and not WailsSessionSecurityPrivate\.healthRefillReportKey\(detectionType, reason\)\s*then/,
  "health report ACKs must not bypass canonical reason and policy revision matching",
);
assert.match(serverDetectionWitnessHandler, /reportState\.ackWitnessCounts\[reportId\] >= 5/);
assert.match(
  serverDetectionWitnessHandler,
  /if healthRefillReplay and healthRefillReplay\.revision == reportRevision\s*and healthRefillReplay\.canonicalReason == WailsSessionSecurityPrivate\.healthRefillReportKey\(detectionType, reason\)[\s\S]*receivedState\.ackWitnessCounts\[reportId\] >= 5/,
  "matching health report replays retain the existing heartbeat ACK stall limit",
);
assert.match(serverDetectionWitnessHandler, /Client protection acknowledgement stalled/);
assert.match(
  serverDetectionWitnessHandler,
  /TriggerClientEvent\('wails:detection-report:ack', src, sessionTokens\[src\], reportId\)/,
  "a received report witness must get an idempotent, session-bound ACK",
);
assert.match(
  serverDetectionWitnessHandler,
  /reportAndBanPlayer\(\s*src,\s*detectionType,\s*reasonText,\s*false,\s*function\(\)\s*acknowledgeDurableDetectionReport\(src, reportId\)/,
  "a suppressed encrypted gameplay report must be enforced as the original policy-bound detection",
);
const legacyTamperWitnessStart = serverDetectionWitnessHandler.indexOf("if detectionType == 'AntiCheatTamper' then");
const gameplayWitnessStart = serverDetectionWitnessHandler.indexOf(
  "if reportRevision > WailsSessionSecurityPrivate.detectionConfigRevision then",
);
assert.notEqual(legacyTamperWitnessStart, -1);
assert.notEqual(gameplayWitnessStart, -1);
const legacyTamperWitnessBlock = serverDetectionWitnessHandler.slice(
  legacyTamperWitnessStart,
  gameplayWitnessStart,
);
assert.match(legacyTamperWitnessBlock, /WailsSessionSecurityPrivate\.disconnectClientSession\(/);
assert.doesNotMatch(legacyTamperWitnessBlock, /reportAndBanPlayer|acknowledgeDurableDetectionReport/);
assert.match(noclipDraft, /universalWarns = 0/);
assert.match(noclipDraft, /universalWindowAt = PN\.GetGameTimer\(\)/);
assert.match(noclipDraft, /local now = PN\.GetGameTimer\(\)/);
assert.match(noclipDraft, /if \(now - state\.universalWindowAt\) % 4294967296 >= 30000/);
assert.doesNotMatch(noclipDraft, /currentNoClipStrike|state\.strikes|state\.strikeTimes/);
// V6 is gone and V10 now confirms, so the single-sample contract covers the rest. Both were
// removed from this list deliberately, not by omission:
//
//   V6 banned on `IsPedFalling and not GetIsTaskActive(ped, 423)`. Task 423 is CTaskNMHighFall,
//   the natural-motion task for a HIGH fall - an ordinary jump, a step off a kerb, falling out
//   of a vehicle and a parachute descent all set IsPedFalling without it, so the signature was
//   plain jumping. noClipLegacy makes the same comparison off the same switch with a ragdoll
//   exclusion and a confirmation series, so deleting V6 costs no coverage.
//
//   V10 required CanPedRagdoll, which is true for every normal player and therefore filters
//   nothing; what was left described a stumble. It was removed on 2026-10-08 (owner decision, after a
//   false ban that three consecutive samples did not prevent). The movement is judged by the server lanes.
for (const variant of ["V1", "V2", "V4", "V5", "V7", "V8", "V9", "V11", "V15 / Susano"]) {
  assert.match(
    noclipDraft,
    new RegExp(`trustedBanPlayer\\('NoClip', 'Player tried to use noclip \\(${variant.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\)'\\)`),
    `${variant} must ban on its first confirmed observation without a strike series`,
  );
}
// V13 and V14 share one three-flag counter (2026-10-08, owner-authorised after Rule 2 confirmation).
// Flags one and two put the ped back on its last grounded position; the third bans. V13 is no longer a
// single-sample ban, so its label may appear only on that third banning sample.
assert.match(
  noclipDraft,
  /state\.universalWarns = state\.universalWarns \+ 1\s*if state\.universalWarns >= 3 then\s*state\.universalWarns = 0\s*if state\.safeCoords and #\(coords - state\.safeCoords\) > 10\.0 then\s*trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V13\)'\)\s*else\s*trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V14\)'\)\s*end\s*elseif state\.safeCoords then\s*privatePinnedNative\('SetEntityCoords'\)\(ped, state\.safeCoords\.x, state\.safeCoords\.y, state\.safeCoords\.z, false, false, false, false\)/,
  "V13/V14 must share one three-flag counter; flags one and two reset to safeCoords instead of banning",
);
assert.equal(
  noclipDraft.split("Player tried to use noclip (V13)").length - 1,
  1,
  "V13 must appear exactly once, on the third-flag ban branch",
);
// Falling/ragdoll/climbing are read once per sample; every check reads the cached values.
assert.match(noclipDraft, /local ragdoll = PN\.IsPedRagdoll\(ped\)/);
assert.match(noclipDraft, /local falling = PN\.IsPedFalling\(ped\)/);
assert.match(noclipDraft, /local climbing = PN\.IsPedClimbing\(ped\)/);
// The V1-V15 body only (variantsCheck, built once ahead of the loop): AntiHeadingNoClip/AntiNoGround define their
// own helpers and read their own states under their own switches.
const noclipVariantsAt = noclipDraft.indexOf("    local function variantsCheck() LPH_ATTRIBUTES(PRESET(FAST))");
const noclipSlotClockAt = noclipDraft.indexOf("    local slotClock = Trusted.newSlotClock(Trusted.GAMEPLAY_SLOTS.noClipV1V15)");
assert.ok(noclipVariantsAt > 0 && noclipSlotClockAt > noclipVariantsAt, "the V1-V15 variants are one function built before the loop");
assert.match(noclipDraft.slice(noclipSlotClockAt), /cycleOk, cycleError = Trusted\.pcall\(variantsCheck, true\)/);
const noclipLoopBody = noclipDraft.slice(noclipVariantsAt, noclipSlotClockAt);
for (const name of ["IsPedFalling", "IsPedRagdoll", "IsPedClimbing"]) {
  assert.equal(noclipLoopBody.split(`PN.${name}(ped)`).length - 1, 1, `${name} is read once per sample`);
}
assert.match(noclipDraft, /if falling and ragdoll\s*and PN\.IsPedRunningRagdollTask\(ped\)\s*and not PN\.CanPedRagdoll\(ped\)\s*then\s*trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V7\)'\)/);
assert.match(noclipDraft, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V7\)'\)/);
// V6 and V10 must not come back, in either spelling.
assert.doesNotMatch(client, /noclip \(V10/);
assert.doesNotMatch(client, /NOCLIP_RAGDOLL_MOTION_SAMPLES|ragdollMotionRun/);
assert.doesNotMatch(noclipDraft, /noclip \(V6\)/);
assert.doesNotMatch(noclipDraft, /GetIsTaskActive'\)\(ped, 423\)/);
assert.match(noclipDraft, /lastCoords = nil/);
assert.match(noclipDraft, /PN\.GetEntityCollisionDisabled\(ped\)/);
// V15's threshold is a speed, not a per-sample distance. It was written as a bare `movement >= 1.0`
// while the worker happened to poll at ~1000ms, which silently tied the intended 1.0m/s to one
// specific interval - the jitter alone already made it mean 0.87-1.18m/s, and doubling the poll
// would have halved it to 0.5m/s and put ordinary walking on the wrong side of the line. Require
// the elapsed time to appear in the comparison so the threshold survives the next interval change.
assert.match(noclipDraft, /movement \/ \(movedForMs \/ 1000\.0\) >= 1\.0/);
assert.match(noclipDraft, /local movedForMs = state\.lastCoordsAt/);
assert.match(noclipDraft, /movedForMs > 0 and movedForMs < 10000/);
assert.doesNotMatch(
  noclipDraft,
  /and movement >= 1\.0/,
  "V15 must not compare a raw per-sample distance against a speed threshold",
);
assert.match(noclipDraft, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V15 \/ Susano\)'\)/);
assert.match(noclipDraft, /PN\.IsPedClimbing\(ped\)[\s\S]*PN\.IsPlayerClimbing\(playerId\)/);
assert.doesNotMatch(noclipDraft, /Wait\(30000\)/);
// Exactly one reset call, and it is the V13/V14 flag reset (see the shared counter pin above).
assert.equal(noclipDraft.match(/SetEntityCoords/g)?.length ?? 0, 1);
assert.match(noclipDraft, /privatePinnedNative\('SetEntityCoords'\)\(ped, state\.safeCoords\.x, state\.safeCoords\.y, state\.safeCoords\.z, false, false, false, false\)/);
assert.doesNotMatch(noclipDraft, /vel\.[xyz] == 0/);
assert.doesNotMatch(noclipDraft, /local weapondamage/);
assert.doesNotMatch(client, /LPH_ATTRIBUTES\(NO_UPVALUES\)/);
assert.match(client, /local publicClosureBaselines = \{/);
assert.match(
  client,
  /restoreNamedUpvalue\(\s*trustedBanPlayerBody, 'BanPlayer', 'sessionToken', trustedSessionState\.token, upvalueScans\s*\)/,
);
assert.match(client, /restoreNamedUpvalue\(\s*trustedBanPlayerBody, 'BanPlayer', 'secureSend', trustedSecureSend, upvalueScans\s*\)/);
assert.match(client, /restoreNamedUpvalue\(\s*trustedBanPlayerBody, 'BanPlayer', 'detectionConfigRevision', trustedDetectionConfigRevision, upvalueScans\s*\)/);
assert.match(client, /restoreNamedUpvalue\(\s*trustedIsEnabledBody, 'IsEnabled', 'detectionConfig', trustedDetectionConfig, upvalueScans\s*\)/);
assert.match(
  client,
  /restoreNamedUpvalue\(\s*trustedSecureSend,\s*'secureSend',\s*'transportSessionId',\s*trustedSessionState\.transportSessionId,\s*upvalueScans\s*\)/,
);
assert.match(
  client,
  /restoreNamedUpvalue\(\s*trustedSecureSend,\s*'secureSend',\s*'transportEpoch',\s*trustedSessionState\.transportEpoch,\s*upvalueScans\s*\)/,
);
assert.match(
  client,
  /if detectionConfigRevision ~= trustedDetectionConfigRevision then\s*\n\s*detectionConfigRevision = trustedDetectionConfigRevision/,
);
assert.match(
  client,
  /if gameplayProofRevision ~= trustedGameplayProofRevision then\s*\n\s*gameplayProofRevision = trustedGameplayProofRevision/,
);
assert.match(client, /for key, expected in Trusted\.next, trustedDetectionConfigSnapshot do/);
assert.match(client, /reportTamper\('detection-config-upvalue', Trusted\.tostring\(key\)\)/);
assert.match(client, /captureStableUpvalues\(trustedBanPlayer, \{[\s\S]*detectionReportAlreadySent = true,[\s\S]*\}\)/);
assert.match(client, /captureStableUpvalues\(trustedIsEnabled, \{[\s\S]*clientFullyInitialized = true,[\s\S]*\}\)/);
assert.match(client, /label = 'secureSend'/);
assert.match(client, /captureStableUpvalues\(trustedSecureSend, \{/);
assert.match(client, /transportSessionId = true,\s*\n\s*transportEpoch = true,/);
assert.match(client, /transportBrowserCapability = true/);
assert.match(
  client,
  /transportSessionId = config\.sessionId\s*\n\s*transportEpoch = config\.epoch\s*\n\s*trustedSessionState\.transportSessionId = config\.sessionId\s*\n\s*trustedSessionState\.transportEpoch = config\.epoch/,
);
assert.match(
  client,
  /if transportEpoch ~= trustedSessionState\.transportEpoch then\s*\n\s*transportEpoch = trustedSessionState\.transportEpoch\s*\n\s*if reportTamper then reportTamper\('closure-upvalue', 'secureSend\.transportEpoch'\) end/,
);
assert.match(client, /label = 'chunkEnvironmentGuard'/);
assert.match(client, /local context = expected\.name == '_ENV'/);
assert.match(client, /'critical-closure-environment'/);
assert.match(client, /reportTamper\(context, closure\.label/);
assert.match(client, /watchdogContextOk = verifyTrustedPublicClosures\(step - 3\) == true/);

// Private debug roots must be checked independently from the public debug-table wrappers. Weak
// execution-context anomalies are intentionally thresholded: only Wails-owned security threads
// are checked, and three consecutive malformed coroutine observations are required to report.
assert.match(client, /local trustedDebugReferenceBaseline = \{/);
assert.match(client, /local function verifyTrustedDebugReferences\(\)/);
assert.match(client, /Trusted\.debug\.getinfo ~= trustedDebugReferenceBaseline\.getinfo/);
assert.match(client, /reportTamper\('debug-private-reference', 'identity'\)/);
assert.doesNotMatch(client, /reportTamper\('debug-private-reference', 'getinfo-semantics'\)/);
assert.match(client, /local WEAK_EXECUTION_ANOMALY_THRESHOLD = 3/);
assert.match(client, /reportTamper\('execution-anomaly-threshold', id\)/);
const securityCoroutineContextBlock = blockBetween(
  client,
  "local function verifySecurityCoroutineContext(context)",
  "local function sanitizeHeartbeatField",
);
assert.match(securityCoroutineContextBlock, /Trusted\.coroutine\.status, runningThread/);
for (const rejectedContext of [
  "noteWeakExecutionAnomaly(context, 'coroutine-prerequisite')",
  "noteWeakExecutionAnomaly(context, 'coroutine-running')",
  "noteWeakExecutionAnomaly(context, 'coroutine-status')",
]) {
  assert.match(
    securityCoroutineContextBlock,
    new RegExp(`${rejectedContext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\n\\s*return false`),
    `${rejectedContext} must immediately return false so its caller cannot advance a liveness pulse`,
  );
}
assert.match(securityCoroutineContextBlock, /weakExecutionAnomalies\[context \.\. ':' \.\. 'coroutine-prerequisite'\] = nil\s*\n\s*weakExecutionAnomalies\[context \.\. ':' \.\. 'coroutine-running'\] = nil\s*\n\s*weakExecutionAnomalies\[context \.\. ':' \.\. 'coroutine-status'\] = nil\s*\n\s*return true/);
assert.match(client, /verifySecurityCoroutineContext\('chunk-environment'\)/);
assert.match(client, /verifyTrustedDebugReferences\(\)/);
assert.match(client, /verifySecurityCoroutineContext\('wails-watchdog'\)/);

const weakAnomalyHelpers = blockBetween(client, 'local WEAK_EXECUTION_ANOMALY_THRESHOLD = 3',
  'local function verifySecurityCoroutineContext(context)');
const securityContextSource = blockBetween(client, 'local function verifySecurityCoroutineContext(context)',
  'local function verifyTrustedDebugReferences()');
const contextResetPattern = /weakExecutionAnomalies\[context \.\. ':' \.\. '(coroutine-[^']+)'\] = nil/g;
assert.equal([...securityContextSource.matchAll(contextResetPattern)].length, 3);
const previousSecurityContext = securityContextSource
  .replace(contextResetPattern, "clearWeakExecutionAnomaly(context, '$1')")
  .replace('local function verifySecurityCoroutineContext', 'local function previousSecurityCoroutineContext');
const contextResetVector = `
  local function run(reference, fault, customContext, writeFault)
    local events, reports, resets, writeCount, concatCount = {}, 0, 0, 0, 0
    local mode = fault
    local Trusted = { type = type, coroutine = {} }
    Trusted.pcall = function(fn, ...)
      events[#events + 1] = 'pcall'
      local result = table.pack(pcall(fn, ...))
      events[#events + 1] = 'pcall-result:' .. tostring(result[1]) .. ':' .. result.n
      return table.unpack(result, 1, result.n)
    end
    local function reportTamper(context, detail)
      reports = reports + 1
      events[#events + 1] = 'report:' .. context .. ':' .. detail
    end
    ${weakAnomalyHelpers.replace('local function clearWeakExecutionAnomaly(context, key)',
      'local function clearWeakExecutionAnomaly(context, key)\n    resets = resets + 1')}
    setmetatable(weakExecutionAnomalies, { __newindex = function(t, k, v)
      writeCount = writeCount + 1
      events[#events + 1] = 'write:' .. k .. ':' .. tostring(v)
      if writeCount == writeFault then error('write failure') end
      rawset(t, k, v)
    end })
    local context = customContext and setmetatable({}, { __concat = function(left, right)
      concatCount = concatCount + 1
      events[#events + 1] = 'concat:' .. concatCount .. ':' .. right
      return 'context' .. right
    end }) or 'context'
    ${securityContextSource}
    ${previousSecurityContext}
    local verify = reference and previousSecurityCoroutineContext or verifySecurityCoroutineContext
    local function call(nextMode)
      mode = nextMode
      Trusted.coroutine.running = function()
        events[#events + 1] = 'running'
        if mode == 'running-error' then error('running failure') end
        if mode == 'nil-thread' then return nil end
        return 'thread', mode == 'main'
      end
      Trusted.coroutine.status = function(thread)
        events[#events + 1] = 'status:' .. tostring(thread)
        if mode == 'status-error' then error('status failure') end
        if mode == 'nil-status' then return nil end
        return mode == 'suspended' and 'suspended' or 'running'
      end
      if mode == 'missing-running' then Trusted.coroutine.running = nil end
      if mode == 'false-running' then Trusted.coroutine.running = false end
      if mode == 'missing-status' then Trusted.coroutine.status = nil end
      local result = table.pack(pcall(verify, context))
      local value = tostring(result[2]):gsub('^.-:%d+: ', '')
      events[#events + 1] = 'return:' .. tostring(result[1]) .. ':' .. result.n .. ':' .. value
    end
    for i = 1, 3 do call(fault) end
    for i = 1, 2 do call(fault) end
    call('good')
    call(fault)
    call('good')
    local state = {}
    for k, v in next, weakExecutionAnomalies do state[#state + 1] = k .. ':' .. tostring(v) end
    table.sort(state)
    return table.concat(events, ','), table.concat(state, ','), reports, resets
  end
  local cases = 0
  for _, fault in ipairs({ 'good', 'missing-running', 'false-running', 'missing-status', 'running-error',
      'nil-thread', 'main', 'status-error', 'nil-status', 'suspended' }) do
    for _, customContext in ipairs({ false, true }) do
      for _, writeFault in ipairs({ 0, 2 }) do
        local oldTrace, oldState, oldReports, oldResets = run(true, fault, customContext, writeFault)
        local newTrace, newState, newReports, newResets = run(false, fault, customContext, writeFault)
        assert(oldTrace == newTrace and oldState == newState and oldReports == newReports,
          'context reset changed errors, calls, writes, concatenation or anomaly state')
        assert(newResets == 0, 'healthy reset must not call the clear helper')
        if writeFault == 0 then
          assert(oldResets == (fault == 'good' and 24 or 6), 'healthy reset helper count changed')
          assert(newReports == (fault == 'good' and 0 or 1), 'threshold or healthy reset changed')
          assert(newState == '', 'healthy reset must clear every anomaly category')
        end
        cases = cases + 1
      end
    end
  end
  return 'PASS (' .. cases .. ' source-derived cases; healthy helper calls 3 -> 0)'
`;
const contextResetVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(contextResetVm);
assert.equal(lauxlib.luaL_loadstring(contextResetVm, to_luastring(contextResetVector)), lua.LUA_OK,
  'context-reset vector must compile');
assert.equal(lua.lua_pcall(contextResetVm, 0, 1, 0), lua.LUA_OK,
  to_jsstring(lua.lua_tostring(contextResetVm, -1)));
console.log('Coroutine context reset (real Lua VM): ' + to_jsstring(lua.lua_tostring(contextResetVm, -1)));
lua.lua_close(contextResetVm);

// Server-to-client NetEvents may also be invoked locally. The init and dynamically registered
// transport lanes must reject every caller except FiveM's reserved server source before parsing
// attacker-controlled payloads or baselining a new session.
const initHandler = blockBetween(
  client,
  "internalAddEventHandler('wails:init'",
  "threadRuntime.create(function()\n    Trusted.Citizen.Wait(0)",
);
assert.match(client, /isAuthoritativeServerEvent = function\(eventName\)/);
assert.match(client, /Trusted\.rawget\(globalEnvironment, 'source'\) ~= 65535/);
assert.match(client, /reportTamper\('server-event-source', eventName\)/);
assert.match(client, /local getInvokingResource = protectedDynamicFunctions\.GetInvokingResource/);
assert.match(client, /Trusted\.type\(getInvokingResource\) ~= 'function'/);
assert.match(client, /local clientBootGeneration = Trusted\.string\.gsub\(/);
assert.match(
  client,
  /Trusted\.tostring\(\{\}\) \.\. Trusted\.tostring\(Trusted\.coroutine\.running\(\)\) \.\. Trusted\.tostring\(readClientTimer\(\)\)/,
);
assert.match(client, /if #clientBootGeneration < 16 then/);
assert.match(client, /if #clientBootGeneration > 64 then/);
assert.match(initHandler, /if not isAuthoritativeServerEvent\('wails:init'\) then/);
assert.match(
  initHandler,
  /Trusted\.type\(token\) ~= 'string'\s*\n\s*or #token ~= 32\s*\n\s*or Trusted\.string\.match\(token, '\^\[A-Za-z0-9\]\+\$'\) == nil\s*\n\s*or not cleanConfig\s*\n\s*or not cleanLegacyPolicy\s*\n\s*or not Trusted\.legacyDetectionPolicyCompatible\(cleanConfig, cleanLegacyPolicy\)\s*\n\s*or Trusted\.type\(gameplayProof\) ~= 'boolean'\s*\n\s*or not isValidPolicyRevision\(configRevision\)\s*\n\s*or not isValidPolicyRevision\(proofRevision\)/,
);
assert.match(initHandler, /'invalid-init-envelope'/);
assert.match(initHandler, /local tokenChanged = sessionToken ~= token/);
assert.match(
  initHandler,
  /if sessionToken == token\s*\n\s*and \(configRevision < detectionConfigRevision or proofRevision < gameplayProofRevision\)/,
);
assert.match(
  initHandler,
  /configRevision == detectionConfigRevision\s*\n\s*and \([\s\S]*not detectionConfigsEqual\(cleanConfig, detectionConfig\)[\s\S]*detectionConfigFingerprint\(cleanConfig, cleanLegacyPolicy\)/,
);
assert.match(initHandler, /'init-config-revision-collision'/);
assert.match(
  initHandler,
  /proofRevision == gameplayProofRevision\s*\n\s*and gameplayProof ~= gameplayProofEnabled/,
);
assert.match(initHandler, /'init-gameplay-proof-revision-collision'/);
assert.match(initHandler, /gameplayProofEnabled = gameplayProof == true/);
assert.match(initHandler, /detectionConfigRevision = configRevision/);
assert.match(initHandler, /trustedDetectionConfigRevision = configRevision/);
assert.match(initHandler, /gameplayProofRevision = proofRevision/);
assert.match(initHandler, /trustedGameplayProofRevision = proofRevision/);
assert.match(
  initHandler,
  /if tokenChanged or nativeWatchRevisionEnvelope >= nativeWatchRevision then/,
  "the atomic init envelope must restore an already-active native watch after a client resource restart",
);
assert.match(
  initHandler,
  /if not tokenChanged\s*\n\s*and nativeWatchRevisionEnvelope == nativeWatchRevision\s*\n\s*and nativeWatchEnabledEnvelope ~= nativeWatchExpectedEnabled/,
);
assert.match(initHandler, /'native-watch-init-revision-collision'/);
assert.match(initHandler, /nativeWatchRevision = nativeWatchRevisionEnvelope/);
assert.match(initHandler, /nativeWatchExpectedEnabled = nativeWatchEnabledEnvelope/);
assert.match(initHandler, /if setNativeWatchEnabled then setNativeWatchEnabled\(nativeWatchEnabledEnvelope\) end/);
assert.match(initHandler, /'invalid-heartbeat-key-batch'/);
assert.match(initHandler, /'invalid-transport-config'/);
assert.match(client, /isAuthoritativeServerEvent\('transport-control:' \.\. laneName\)/);
assert.match(
  client,
  /internalTriggerServerEvent\('wails:requestInit', clientBootGeneration, transportBrowserCapability\)/,
);
assert.ok(
  initHandler.indexOf("isAuthoritativeServerEvent('wails:init')") < initHandler.indexOf("sessionToken = token"),
  "a local wails:init must be rejected before it can become the trusted session baseline",
);
const nativeWatchInitCollisionPosition = initHandler.indexOf(
  "nativeWatchRevisionEnvelope == nativeWatchRevision",
);
for (const forbiddenEarlyCommit of [
  "installTransportConfig(transportConfigJson)",
  "sessionToken = token",
  "trustedSessionState.token = token",
  "detectionConfig = cleanConfig",
  "nativeWatchRevision = nativeWatchRevisionEnvelope",
]) {
  assert.ok(
    nativeWatchInitCollisionPosition !== -1
      && nativeWatchInitCollisionPosition < initHandler.indexOf(forbiddenEarlyCommit),
    `native-watch revision collisions must be rejected before ${forbiddenEarlyCommit}`,
  );
}

// POCs 7-8: string method syntax uses the shared string metatable, and debug hooks can alter
// execution without replacing any public Wails slot. Both now have explicit integrity guards.
assert.match(client, /Trusted\.metatableSnapshots = \{\s*stringMetatable = nil,\s*stringFields = \{\}/);
assert.match(client, /repairProtectedMetatable\(\s*'',\s*Trusted\.metatableSnapshots\.stringMetatable,\s*Trusted\.metatableSnapshots\.stringFields,\s*'string-metatable'/);
assert.match(client, /Trusted\.metatableSnapshots\.citizenMetatable = citizenMt/);
assert.match(client, /'citizen-metatable'/);
assert.match(client, /'sethook', 'gethook'/);
assert.match(client, /Trusted\.pcall\(Trusted\.debug\.sethook\)/);
const clearCurrentDebugHookBlock = blockBetween(
  client,
  "local function clearCurrentDebugHook(context)",
  "local CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS = 1000",
);
assert.match(clearCurrentDebugHookBlock, /getHookType == 'nil' and setHookType == 'nil'/);
assert.match(clearCurrentDebugHookBlock, /context \.\. ':missing'\)\s*end\s*\n\s*return false/);
assert.match(clearCurrentDebugHookBlock, /context \.\. ':get-failed'\)\s*end\s*\n\s*return false/);
assert.match(clearCurrentDebugHookBlock, /return clearOk and verifyOk and remainingHook == nil/);
assert.match(clearCurrentDebugHookBlock, /return true\s*\n\s*end/);
assert.match(client, /clearCurrentDebugHook\('wails-watchdog'\)/);
assert.match(client, /clearCurrentDebugHook\('heartbeat'\)/);
assert.match(client, /clearCurrentDebugHook\('native-watch'\)/);
assert.match(client, /if hook ~= nil then/);
assert.match(client, /remainingHook == nil and 'debug-hook' or 'debug-hook-api'/);
assert.match(client, /context \.\. ':clear-failed'/);
const reportScriptErrorBlock = blockBetween(
  client,
  "local function reportScriptError(sourceLabel, message)",
  "threadRuntime.wrap = function(",
);
assert.match(reportScriptErrorBlock, /Trusted\.ReportAuthenticatedScriptError/);
assert.doesNotMatch(reportScriptErrorBlock, /reportTamper|trustedTriggerServerEvent/);
assert.match(client, /securityThreadPulses\.chunkEnvironment = securityThreadPulses\.chunkEnvironment \+ 1/);
assert.match(client, /securityThreadPulses\.globalWatchdog = securityThreadPulses\.globalWatchdog \+ 1/);
assert.match(client, /securityThreadPulses\.nativeExecWatchdog = securityThreadPulses\.nativeExecWatchdog \+ 1/);
assert.match(
  chunkEnvironmentGuard,
  /if guardPass then\s*\n\s*securityThreadPulses\.chunkEnvironment = securityThreadPulses\.chunkEnvironment \+ 1/,
);
assert.match(
  nativeExecBlock,
  /elseif executionContextOk then\s*\n\s*securityThreadPulses\.nativeExecWatchdog = securityThreadPulses\.nativeExecWatchdog \+ 1/,
);
assert.match(
  nativeCrossCheck,
  /if executionContextOk then\s*\n\s*securityThreadPulses\.nativeCrossCheck = securityThreadPulses\.nativeCrossCheck \+ 1/,
);
const globalWatchdogPulseBlock = blockBetween(
  client,
  "local watchdogContextOk = false",
  "local function initNativeExecValidation()",
);
assert.match(globalWatchdogPulseBlock, /watchdogContextOk = verifyTrustedPublicClosures\(step - 3\) == true/);
// Since 2026-10-02 the verifier runs as four parts on window steps 4-7 and the pulse advances once
// per 2s window: only when no tick of the window failed and every verifier part passed. A failed
// tick or part must spoil the window, and the window must reset after it is judged.
assert.match(
  globalWatchdogPulseBlock,
  /if not integrityOk then\s*\n\s*integrityWindowOk = false\s*\n\s*reportScriptError\('global-watchdog', integrityError\)\s*\n\s*elseif step >= 4 and not watchdogContextOk then\s*\n\s*integrityWindowOk = false\s*\n\s*end/,
);
assert.match(
  globalWatchdogPulseBlock,
  /if step == INTEGRITY_WINDOW_STEPS - 1 then\s*\n\s*if integrityWindowOk then\s*\n\s*securityThreadPulses\.globalWatchdog = securityThreadPulses\.globalWatchdog \+ 1\s*\n\s*end\s*\n\s*integrityWindowOk = true/,
);
assert.match(globalWatchdogPulseBlock, /if step >= 4 and verifyTrustedPublicClosures then/);
const trustedPublicClosureVerifier = blockBetween(
  client,
  "verifyTrustedPublicClosures = function(part) LPH_ATTRIBUTES(PRESET(FAST))",
  "local webrtcBrowserCapability = nil",
);
// Four parts, one per window step 4-7; every part repairs the debug roots and shared cells first.
assert.match(trustedPublicClosureVerifier, /^verifyTrustedPublicClosures = function\(part\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)\s*\n\s*verifyTrustedDebugReferences\(\)\s*\n\s*local closureIntegrityOk = true/);
assert.match(trustedPublicClosureVerifier, /if part == 1 or part == 2 then/);
assert.match(trustedPublicClosureVerifier, /if part == 3 then/);
assert.match(
  trustedPublicClosureVerifier,
  /local executionContextOk = verifySecurityCoroutineContext\('wails-watchdog'\)/,
);
assert.match(trustedPublicClosureVerifier, /local hookOk = clearCurrentDebugHook\('wails-watchdog'\)/);
assert.match(trustedPublicClosureVerifier, /local closureIntegrityOk = true/);
assert.match(trustedPublicClosureVerifier, /Trusted\.type\(Trusted\.debug\.setupvalue\) == 'function'/);
assert.match(trustedPublicClosureVerifier, /return executionContextOk and hookOk and closureIntegrityOk/);

// The search index lasts one verifier call. A cached VALUE or a cross-tick cache would conceal
// a later upvalue swap; exercise the production helper with real Lua closures, not just a regex.
const namedUpvalueRepair = blockBetween(
  client,
  "local restoreNamedUpvalue = function(",
  "verifyTrustedPublicClosures = function(part) LPH_ATTRIBUTES(PRESET(FAST))",
);
assert.equal([...namedUpvalueRepair.matchAll(/\{\}/g)].length, 1,
  "each newly encountered closure must allocate only its name-index table");
assert.match(trustedPublicClosureVerifier, /local upvalueScans = \{\}/);
assert.equal(
  [...trustedPublicClosureVerifier.matchAll(/restoreNamedUpvalue\([\s\S]*?,\s*upvalueScans\s*\)/g)].length,
  16,
  "every live-state repair must use this pass's search index",
);
const upvalueScanVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(upvalueScanVm);
const upvalueScanVector = `
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local Trusted = { type = type, pcall = pcall, debug = {} }
  local findings, reads, stripped, failedIndex, repairMode = {}, 0, false, nil, nil
  local trace = {}
  local function reportTamper(context, detail)
    findings[#findings + 1] = context .. ':' .. detail
    trace[#trace + 1] = 'report:' .. context .. ':' .. detail
  end
  local function readCell(fn, index)
    reads = reads + 1
    trace[#trace + 1] = 'read:' .. index
    if index == failedIndex then error('unreadable cell') end
    local name, value = debug.getupvalue(fn, index)
    if stripped and name then name = '(upvalue)' end
    return name, value
  end
  local function writeCell(fn, index, value)
    trace[#trace + 1] = 'write:' .. index
    if repairMode == 'throw' then error('unwritable cell') end
    if repairMode == 'noop' then return end
    return debug.setupvalue(fn, index, value)
  end
  Trusted.debug.getupvalue, Trusted.debug.setupvalue = readCell, writeCell
  ${namedUpvalueRepair}

  -- Exact previous two-level representation, kept independent of the production source.
  local function twoLevelRepair(fn, functionName, targetName, expectedValue, scans)
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return true end
    if Trusted.type(fn) ~= 'function' then return false end
    local scan = scans[fn]
    if not scan then
      scan = { indices = {}, nextIndex = 1 }
      scans[fn] = scan
    end
    local knownIndex = scan.indices[targetName]
    for i = knownIndex or scan.nextIndex, knownIndex or 30 do
      local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
      if not readOk then return false end
      if knownIndex and name ~= targetName then return false end
      if not name then
        scan.nextIndex = 31
        return true
      end
      if not knownIndex then
        if scan.indices[name] == nil then scan.indices[name] = i end
        scan.nextIndex = i + 1
      end
      if name == targetName then
        if value ~= expectedValue then
          if reportTamper then reportTamper('closure-upvalue', functionName .. '.' .. targetName) end
          if Trusted.type(Trusted.debug.setupvalue) ~= 'function' then return false end
          local repairOk = Trusted.pcall(Trusted.debug.setupvalue, fn, i, expectedValue)
          local verifyOk, verifyName, verifyValue = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
          return repairOk and verifyOk and verifyName == targetName and verifyValue == expectedValue
        end
        return true
      end
    end
    return true
  end

  -- Original implementation, retained as the behavior oracle.
  local function referenceRepair(fn, functionName, targetName, expectedValue)
    if Trusted.type(Trusted.debug.getupvalue) ~= 'function' then return true end
    for i = 1, 30 do
      local readOk, name, value = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
      if not readOk then return false end
      if not name then return true end
      if name == targetName then
        if value ~= expectedValue then
          if reportTamper then reportTamper('closure-upvalue', functionName .. '.' .. targetName) end
          if Trusted.type(Trusted.debug.setupvalue) ~= 'function' then return false end
          local repairOk = Trusted.pcall(Trusted.debug.setupvalue, fn, i, expectedValue)
          local verifyOk, verifyName, verifyValue = Trusted.pcall(Trusted.debug.getupvalue, fn, i)
          return repairOk and verifyOk and verifyName == targetName and verifyValue == expectedValue
        end
        return true
      end
    end
    return true
  end

  local function expected(i)
    if i == 1 then return false end
    if i == 2 then return nil end
    return i
  end
  local function fixture(count)
    local declarations, names = {}, {}
    for i = 1, count do
      names[i] = 'v' .. i
      declarations[i] = 'local v' .. i .. ' = ' .. tostring(expected(i))
    end
    return assert(load(table.concat(declarations, '\\n') .. '\\nreturn function() return '
      .. table.concat(names, ',') .. ' end'))()
  end
  local targets = { 8, 1, 5, 3, 12, 2, 7, 30, 4, 6, 9, 10, 11, 31, 1, 2 }
  local checked = 0
  for _, count in ipairs({ 0, 1, 2, 12, 30, 31 }) do
    for _, hideNames in ipairs({ false, true }) do
      for _, tamper in ipairs({ false, true }) do
        stripped = hideNames
        local function run(repair)
          local fn, scans, verdicts = fixture(count), {}, {}
          if tamper then for i = 1, count do debug.setupvalue(fn, i, 'tampered') end end
          findings, reads, trace = {}, 0, {}
          for _, i in ipairs(targets) do
            verdicts[#verdicts + 1] = tostring(repair(fn, 'fixture', 'v' .. i, expected(i), scans))
          end
          for i = 1, count do
            local _, value = debug.getupvalue(fn, i)
            verdicts[#verdicts + 1] = tostring(value)
          end
          return table.concat(verdicts, ','), table.concat(findings, ','), reads, table.concat(trace, ',')
        end
        local oldValues, oldFindings, oldReads = run(referenceRepair)
        local priorValues, priorFindings, priorReads, priorTrace = run(twoLevelRepair)
        local newValues, newFindings, newReads, newTrace = run(restoreNamedUpvalue)
        assert(oldValues == newValues and oldFindings == newFindings, 'repair behavior changed')
        assert(newReads <= oldReads, 'search increased primitive calls')
        assert(priorValues == newValues and priorFindings == newFindings
          and priorReads == newReads and priorTrace == newTrace, 'table layout changed live operations')
        checked = checked + 1
      end
    end
  end

  stripped = false
  assert(not restoreNamedUpvalue(nil, 'fixture', 'v1', false, {}))
  assert(not restoreNamedUpvalue(0 / 0, 'fixture', 'v1', false, {}))
  local fn, scans = fixture(12), {}
  assert(restoreNamedUpvalue(fn, 'fixture', 'v8', 8, scans))
  -- v1 was encountered while finding v8; its current value must still be read and repaired.
  debug.setupvalue(fn, 1, 'tampered')
  assert(restoreNamedUpvalue(fn, 'fixture', 'v1', false, scans))
  local _, value = debug.getupvalue(fn, 1)
  assert(value == false)
  debug.setupvalue(fn, 2, 'tampered')
  assert(restoreNamedUpvalue(fn, 'fixture', 'v2', nil, scans))
  _, value = debug.getupvalue(fn, 2)
  assert(value == nil)
  local other = fixture(12)
  debug.setupvalue(other, 8, 'tampered')
  assert(restoreNamedUpvalue(other, 'fixture', 'v8', 8, scans), 'closures must not share discovery')

  failedIndex = 1
  assert(not restoreNamedUpvalue(fn, 'fixture', 'v1', false, scans), 'cached reads must fail closed')
  local fresh = {}
  assert(not restoreNamedUpvalue(fn, 'fixture', 'v8', 8, fresh), 'new scans must fail closed')
  failedIndex = nil
  assert(restoreNamedUpvalue(fn, 'fixture', 'v8', 8, fresh), 'read failure must not skip a cell')
  for _, mode in ipairs({ 'throw', 'noop', 'unavailable' }) do
    repairMode = mode
    Trusted.debug.setupvalue = mode ~= 'unavailable' and writeCell or nil
    debug.setupvalue(fn, 1, 'tampered')
    assert(not restoreNamedUpvalue(fn, 'fixture', 'v1', false, scans), 'failed repair must fail closed')
  end
  repairMode, Trusted.debug.setupvalue = nil, writeCell
  assert(restoreNamedUpvalue(fn, 'fixture', 'v1', false, {}), 'next tick must find and repair tamper')

  -- Duplicate names resolve to their first occurrence; stripped/missing names retain the old
  -- bounded-search behavior. Never assume a Luraph dispatcher exposes source-level cell names.
  Trusted.debug.getupvalue = function(f, i)
    local name, v = readCell(f, i)
    return name and 'duplicate', v
  end
  assert(restoreNamedUpvalue(fn, 'fixture', 'absent', nil, scans))
  assert(restoreNamedUpvalue(fn, 'fixture', 'duplicate', false, scans))
  Trusted.debug.getupvalue = readCell
  stripped, reads = true, 0
  scans = {}
  for i = 1, 8 do assert(restoreNamedUpvalue(fn, 'fixture', 'v' .. i, expected(i), scans)) end
  local optimizedReads = reads
  reads = 0
  for i = 1, 8 do assert(referenceRepair(fn, 'fixture', 'v' .. i, expected(i))) end
  assert(optimizedReads == 13 and reads == 104, 'one scan must replace eight identical scans')
  local referenceReads = reads

  -- Native boundary variants include hostile names without reserving a key in their index map.
  local shapeCases = 0
  local savedReport = reportTamper
  for _, firstName in ipairs({ 'nextIndex', 'indices', '', 0, 1, true, false, {},
      function() end, coroutine.create(function() end), 0 / 0, 'function-key' }) do
    for _, readMode in ipairs({ 'normal', 'stripped', 'duplicate', 'throw', 'throw-nil', 'missing', 'replace' }) do
      for _, writeMode in ipairs({ 'normal', 'throw', 'noop', 'missing' }) do
        for _, mutation in ipairs({ 'none', 'rename', 'report' }) do
          local function run(repair)
            local a, b, registry, events = fixture(7), fixture(7), {}, {}
            local names = { firstName == 'function-key' and a or firstName,
              'wanted', 'nextIndex', 'indices', 'duplicate', 'duplicate', '' }
            local cells = { [a] = { false, false, 3, 4, 5, 6, 7 }, [b] = { false, false, 3, 4, 5, 6, 7 } }
            local function read(f, i)
              events[#events + 1] = 'read:' .. (f == a and 'a' or 'b') .. ':' .. i
              if i == 2 and readMode == 'throw' then error('read failure') end
              if i == 2 and readMode == 'throw-nil' then error(nil) end
              local name = names[i]
              if name and readMode == 'stripped' then name = '(upvalue)' end
              if name and readMode == 'duplicate' then name = 'duplicate' end
              return name, cells[f][i]
            end
            Trusted.debug.getupvalue = readMode ~= 'missing' and function(f, i)
              if readMode == 'replace' and i == 1 then
                Trusted.debug.getupvalue = function(g, j)
                  events[#events + 1] = 'replacement'
                  return read(g, j)
                end
              end
              return read(f, i)
            end or nil
            Trusted.debug.setupvalue = writeMode ~= 'missing' and function(f, i, value)
              events[#events + 1] = 'write:' .. (f == a and 'a' or 'b') .. ':' .. i
              if writeMode == 'throw' then error('write failure') end
              if writeMode ~= 'noop' then cells[f][i] = value end
            end or nil
            reportTamper = function(context, detail)
              events[#events + 1] = 'report:' .. context .. ':' .. detail
              if mutation == 'report' then cells[a][3] = 'callback tamper' end
            end
            local function call(f, name, value, scans)
              local result = table.pack(pcall(repair, f, 'fixture', name, value, scans or registry))
              local valueText = tostring(result[2]):gsub('^.-:%d+: ', '')
              events[#events + 1] = 'return:' .. tostring(result[1]) .. ':' .. result.n .. ':' .. valueText
            end
            call(a, 'wanted', false)
            cells[a][2] = 'later tamper'
            call(a, 'wanted', false)
            call(a, 'indices', 4)
            call(a, 'nextIndex', 3)
            call(b, 'wanted', false)
            if mutation == 'rename' then names[2] = 'renamed' end
            call(a, 'wanted', false)
            call(a, 'duplicate', 5)
            call(a, '', 7)
            call(a, 'absent', nil)
            cells[a][2] = 'next tick tamper'
            call(a, 'wanted', false, {})
            call(nil, 'wanted', false)
            for _, f in ipairs({ a, b }) do
              for i = 1, 7 do events[#events + 1] = 'value:' .. tostring(cells[f][i]) end
            end
            return table.concat(events, ',')
          end
          assert(run(twoLevelRepair) == run(restoreNamedUpvalue), 'name/callback/error trace changed')
          shapeCases = shapeCases + 1
        end
      end
    end
  end
  reportTamper, Trusted.debug.getupvalue, Trusted.debug.setupvalue = savedReport, readCell, writeCell
  stripped = false
  local function tableCount(repair)
    local registry, seen, count = {}, {}, 0
    for _, fields in ipairs({ 8, 5, 2, 1 }) do
      local closure = fixture(12)
      for i = 1, fields do assert(repair(closure, 'fixture', 'v' .. i, expected(i), registry)) end
    end
    local function visit(value)
      if type(value) ~= 'table' or seen[value] then return end
      seen[value], count = true, count + 1
      for k, v in next, value do visit(k); visit(v) end
    end
    visit(registry)
    return count
  end
  assert(tableCount(twoLevelRepair) == 9 and tableCount(restoreNamedUpvalue) == 5,
    'four closures must retain only one name-index table each plus the pass registry')
  return 'PASS (' .. checked .. ' real closure cases; ' .. shapeCases .. ' exact shape traces; tables 9 -> 5; stripped reads '
    .. referenceReads .. ' -> ' .. optimizedReads .. ')'
`;
assert.equal(lauxlib.luaL_loadstring(upvalueScanVm, to_luastring(upvalueScanVector)), lua.LUA_OK,
  "named-upvalue search vector must compile");
const upvalueScanStatus = lua.lua_pcall(upvalueScanVm, 0, 1, 0);
assert.equal(upvalueScanStatus, lua.LUA_OK, to_jsstring(lua.lua_tostring(upvalueScanVm, -1)));
console.log("Luraph closure search (real Lua VM): " + to_jsstring(lua.lua_tostring(upvalueScanVm, -1)));
lua.lua_close(upvalueScanVm);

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
assert.match(nativeExecBlock, /local C_COMMENT_OPEN = '\/' \.\. '\*'/);
const currentClientHasExecutableCCommentToken = client
  .replace(/\r\n?/g, "\n")
  .split("\n")
  .some((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith("--") && trimmed.includes("/*");
  });
assert.equal(
  currentClientHasExecutableCCommentToken,
  false,
  "the active-lines scanner must not detect its own C-comment token literal",
);

const staticTamperHandler = blockBetween(
  server,
  "RegisterServerEvent('wails:nativeTampered')",
  "RegisterServerEvent('wails:scriptError')",
);
assert.match(staticTamperHandler, /context == 'aggregate'/);
assert.match(staticTamperHandler, /heartbeatContainment\.isolate\(src\)/);
assert.doesNotMatch(staticTamperHandler, /reportAndBanPlayer|queueOfflineBan/);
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
assert.match(nodeTransport, /TriggerEvent\(internalEventName\('wails:internal:result'\), internalEventCapability/);
assert.match(nodeTransport, /TriggerEvent\(internalEventName\('wails:push:' \+ message\.type\), internalEventCapability/);
assert.match(nodeTransport, /internalEventName\('wails:transport:v2:message'\),\s*internalEventCapability/s);
assert.match(nodeTransport, /function internalEventName\(baseName\) \{ return baseName \+ ':' \+ internalEventCapability; \}/);
assert.match(server, /function Wails\.internalEvent\(baseName\)\s*\n\s*return baseName \.\. ':' \.\. internalEventCapability/);
assert.doesNotMatch(nodeTransport, /TriggerEvent\('wails:(?:internal|push)/);
assert.doesNotMatch(server, /AddEventHandler\('wails:(?:internal|push|transport:v2)/);
assert.doesNotMatch(nodeTransport, /\n\s*sessions,\n/);
assert.match(server, /local function guardInternalEvent\(capability, eventName\)/);
for (const eventName of [
  "wails:internal:result",
  "wails:transport:v2:violation",
  "wails:transport:v2:message",
  "wails:push:webrtc:start_stream_request",
  "wails:push:player:ban",
  "wails:push:player:kick",
  "wails:push:player:message",
  "wails:push:player:watchNatives",
  "wails:push:console:execute",
]) {
  const handlerStart = server.indexOf(`AddEventHandler(Wails.internalEvent('${eventName}')`);
  assert.notEqual(handlerStart, -1, `missing protected internal handler ${eventName}`);
  assert.match(
    server.slice(handlerStart, handlerStart + 450),
    /(?:isTrustedInternalEvent|guardInternalEvent)\(capability/,
    `internal handler lacks capability/origin guard: ${eventName}`,
  );
}

const privateMessageHandlerStart = server.indexOf("AddEventHandler(Wails.internalEvent('wails:push:player:message')");
const privateMessageHandler = server.slice(privateMessageHandlerStart, privateMessageHandlerStart + 1800);
assert.match(privateMessageHandler, /resolveBoundPlayerTarget\(data, 'serverId'\)/);
assert.match(privateMessageHandler, /sendSecureControl\(serverId, 'admin_message'/);
assert.doesNotMatch(privateMessageHandler, /chat:addMessage/);
assert.match(client, /secureControlHandlers\.admin_message\s*=\s*function/);
assert.match(client, /type\s*=\s*'wails_admin_message'/);
assert.match(nui, /message\.type\s*!==\s*'wails_admin_message'/);
assert.match(nui, /const DISPLAY_MS = 3000/);

// Ban/kick overlays are server-filtered through the canonical live Wails.Bypass decision, then
// travel only through each accepted recipient's encrypted control session. The ban choke point
// distinguishes durable bans from kick-only fallback, while the Panel kick notifies before drop.
const moderationNotifyHelper = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.notifyGameplayBypassHolders",
  "local function newTransportWatchState(src)",
);
assert.match(moderationNotifyHelper, /WailsSessionSecurityPrivate\.hasGameplayBypass\(recipient\)/);
assert.match(moderationNotifyHelper, /sendSecureControl\(recipient, 'ban_notify', payload\)/);
assert.doesNotMatch(moderationNotifyHelper, /TriggerClientEvent|TriggerClientEventInternal/);
const centralBanPipeline = blockBetween(
  server,
  "local function reportAndBanPlayer",
  "function WailsSessionSecurityPrivate.stageDisconnectedBan(snapshot, detectionType, reason)",
);
assert.match(centralBanPipeline, /dropForDetection\(detectionType, 'kick'\)/);
assert.match(centralBanPipeline, /dropForDetection\(banRecord\.detectionType, 'ban'/);
const liveKickHandlerStart = server.indexOf("AddEventHandler(Wails.internalEvent('wails:push:player:kick')");
const liveKickHandler = server.slice(liveKickHandlerStart, liveKickHandlerStart + 1200);
assert.match(liveKickHandler, /notifyGameplayBypassHolders\([\s\S]*'kick'/);
assert.ok(
  liveKickHandler.indexOf('notifyGameplayBypassHolders(') < liveKickHandler.indexOf('DropPlayer(serverId'),
  "the staff overlay must be queued before the kicked connection is removed",
);
assert.match(client, /secureControlHandlers\.ban_notify\s*=\s*function/);
assert.match(client, /type\s*=\s*'wails_ban_notify'/);
assert.match(nui, /message\.type\s*!==\s*'wails_ban_notify'/);
assert.match(nui, /#wails-ban-notify-stage/);
assert.match(nui, /const DISPLAY_MS = 3000/);

// Signed update data is revalidated at the Lua write boundary; only the complete current resource
// set may reach SaveResourceFile. ui.html is part of both local and Panel integrity boundaries.
assert.match(server, /local UPDATE_REQUIRED_FILES = \{/);
for (const requiredPath of [
  "fxmanifest.lua",
  "stuff/server/server.lua",
  "stuff/server/ingress.js",
  "stuff/client/client.lua",
  "stuff/clientloader/clientloader.lua",
  "stuff/shared/shared.lua",
  "stuff/shared/shared.js",
  "web/ui.html",
  "web/ui.js",
]) {
  assert.match(server, new RegExp(`'${requiredPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
  assert.match(ingressHandlers, new RegExp(`"${requiredPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
}
assert.match(server, /not UPDATE_ALLOWED_FILES\[file\.path\]/);
assert.match(server, /missing_update_file:/);

// A signed bundle has to physically fit through the update socket, and three constants decide
// whether it does: ingress.js's inbound frame cap, ingress.js's base64 budget and server.lua's
// decoded budget. They were sized once and then quietly outgrown by the obfuscated release, at
// which point every booting server lost its socket inside the update preflight and looped forever
// on "signed update preflight unavailable" - with no way to self-heal, because the fix itself can
// only travel over that same path. Pin the relationships between them, not the individual numbers.
const numericConstant = (source, pattern, label) => {
  const match = source.match(pattern);
  assert.ok(match, `could not read ${label}`);
  return Number(new Function(`return (${match[1].replace(/_/g, "")});`)());
};
const updateFrameCap = numericConstant(
  nodeTransport,
  /const MAX_INGRESS_WS_MESSAGE_BYTES = ([^;]+);/,
  "MAX_INGRESS_WS_MESSAGE_BYTES",
);
const updateBase64Cap = numericConstant(
  nodeTransport,
  /const MAX_UPDATE_BUNDLE_BASE64_BYTES = ([^;]+);/,
  "MAX_UPDATE_BUNDLE_BASE64_BYTES",
);
const updateLimits = server.match(
  /local UPDATE_LIMITS = \{ maxFileBytes = ([^,]+), maxTotalBytes = ([^}]+)\}/,
);
assert.ok(updateLimits, "could not read server.lua's UPDATE_LIMITS");
const updateFileCap = Number(new Function(`return (${updateLimits[1]});`)());
const updateTotalCap = Number(new Function(`return (${updateLimits[2]});`)());
assert.strictEqual(
  updateBase64Cap,
  Math.ceil(updateTotalCap / 3) * 4,
  "ingress.js's base64 budget must be the exact base64 expansion of server.lua's decoded budget, "
    + "or one of the two gates is silently the real limit",
);
assert.ok(
  updateFrameCap > updateBase64Cap,
  "the inbound frame cap must clear the whole base64 bundle plus its envelope; below that, `ws` "
    + "closes the socket with 1009 before validUpdateBundle ever sees a byte",
);
assert.ok(
  updateFileCap <= updateTotalCap,
  "a single file may never be allowed to exceed the whole-bundle decoded budget",
);

// The Panel must refuse to publish a release the fleet cannot receive - by the time a running
// resource rejects one it is already too late to ship a fix through the updater.
for (const [panelConstant, resourceValue, label] of [
  ["RESOURCE_MAX_BUNDLE_BASE64_BYTES", updateBase64Cap, "base64 budget"],
  ["RESOURCE_MAX_BUNDLE_DECODED_BYTES", updateTotalCap, "decoded budget"],
  ["RESOURCE_MAX_BUNDLE_FILE_DECODED_BYTES", updateFileCap, "per-file decoded budget"],
]) {
  assert.strictEqual(
    numericConstant(adminRoutes, new RegExp(`const ${panelConstant} = ([^;]+);`), panelConstant),
    resourceValue,
    `${panelConstant} must mirror the resource-side ${label} exactly`,
  );
}
assert.match(adminRoutes, /error: "bundle_exceeds_resource_limits"/);
assert.match(adminRoutes, /encodedSize > RESOURCE_MAX_BUNDLE_BASE64_BYTES/);
assert.ok(
  adminRoutes.indexOf('"bundle_exceeds_resource_limits"')
    < adminRoutes.indexOf("const signature = signUpdateBundle("),
  "the size guard must reject before the bundle is signed and stored",
);

// Early warning: the caps have to keep real headroom over the built artifact, because Luraph and
// the bundled `ws` runtime inflate these sources well past their repository size. The 2026-08-30
// outage was exactly this - the unobfuscated sources alone had already outgrown the base64 budget.
const RELEASE_SOURCE_PATHS = [
  "Wails/fxmanifest.lua",
  "Wails/stuff/server/ingress.js",
  "Wails/stuff/server/server.lua",
  "Wails/stuff/client/client.lua",
  "Wails/stuff/clientloader/clientloader.lua",
  "Wails/stuff/shared/shared.lua",
  "Wails/stuff/shared/shared.js",
  "Wails/web/ui.html",
  "Wails/web/ui.js",
];
const OBFUSCATION_GROWTH_HEADROOM = 4;
const releaseSourceBytes = RELEASE_SOURCE_PATHS.reduce(
  (total, relativePath) => total + fs.statSync(path.join(ROOT, relativePath)).size,
  0,
);
assert.ok(
  Math.ceil(releaseSourceBytes / 3) * 4 * OBFUSCATION_GROWTH_HEADROOM <= updateBase64Cap,
  `the update caps no longer keep ${OBFUSCATION_GROWTH_HEADROOM}x headroom over the unobfuscated `
    + `sources (${releaseSourceBytes} bytes) - raise them together with the Panel mirrors before `
    + "the next release becomes undeliverable",
);

// The bundle is a transfer, not a round trip. Each layer's deadline has to outlast the one beneath
// it, so the socket-facing timeout is what declares a stall - otherwise an update that was merely
// still downloading is reported as unavailable and closes the protection gate behind it.
const getUpdateAckTimeout = numericConstant(
  nodeTransport,
  /getUpdate: (\d+),/,
  "CRITICAL_ACK_TIMEOUT_MS.getUpdate",
);
const getUpdateSendTimeout = numericConstant(
  nodeTransport,
  /send\('getUpdate', \{ currentVersion \}\), (\d+), 'getUpdate'\)/,
  "wailsGetUpdate's withTimeout",
);
const getUpdateAwaitTimeout = numericConstant(
  server,
  /ingress\(\):wailsGetUpdate\(currentVersion, requestId\)\s*end, (\d+), WAILS_VERSION\)/,
  "checkForUpdate's callIngress timeout",
);
assert.ok(
  getUpdateAckTimeout >= 60000,
  "the getUpdate ACK deadline must allow a full bundle download on a modest uplink",
);
assert.ok(
  getUpdateSendTimeout > getUpdateAckTimeout,
  "the outer withTimeout must not pre-empt the getUpdate ACK deadline",
);
assert.ok(
  getUpdateAwaitTimeout > getUpdateSendTimeout,
  "Lua must not give up on the update before ingress.js has reported the stall",
);
const signedUpdaterBlock = blockBetween(
  server,
  "local UPDATE_REQUIRED_FILES = {",
  "local function checkMetatables()",
);
assert.match(signedUpdaterBlock, /local stagePath = f\.path \.\. '\.wails-update-stage'/);
assert.match(
  signedUpdaterBlock,
  /WailsSessionSecurityPrivate\.writeUpdateFileExactly\(\s*stagePath,\s*f\.content/s,
);
assert.match(
  signedUpdaterBlock,
  /WailsSessionSecurityPrivate\.rollbackActivatedUpdate\(\s*originalFiles,\s*attemptedPaths/s,
);
assert.match(signedUpdaterBlock, /finalReadback ~= stagedFiles\[f\.path\]/);
assert.ok(
  signedUpdaterBlock.indexOf("'fxmanifest.lua'")
    > signedUpdaterBlock.indexOf("'stuff/server/server.lua'"),
  "fxmanifest/version must commit only after all other signed update files",
);
const localIntegrityFileBlock = blockBetween(
  server,
  "local INTEGRITY_CHECK_FILES = {",
  "local function verifyIntegrity()",
);
assert.match(localIntegrityFileBlock, /'web\/ui\.html'/);

// ACKs are correlated by a unique request id, not a message-type FIFO that becomes permanently
// shifted after one timeout.
assert.match(nodeTransport, /const pendingById = new Map\(\)/);
assert.doesNotMatch(nodeTransport, /pendingByType/);
assert.match(nodeTransport, /\{ type, requestId, payload \}/);
assert.match(ingressWsProtocol, /requestId\?: string/);
assert.match(
  ingressWsProtocol,
  /export function createRequestResponse\([\s\S]*if \(!message\.requestId\) return null/,
);
assert.match(
  ingressWsProtocol,
  /type: `\$\{message\.type\}:ack`,[\s\S]*requestId: message\.requestId[\s\S]*type: "error"[\s\S]*requestId: message\.requestId/,
);
assert.match(
  ingressWs,
  /const response = createRequestResponse\(message, result\);\s*\n\s*if \(response\) ws\.send\(encodeOutboundFrame\(policyState\.controlPlane, JSON\.stringify\(response\)\)\)/,
);
assert.match(
  ingressWs,
  /function encodeOutboundFrame\(controlPlane: ControlPlaneWebSocketState \| null, json: string\)[\s\S]*controlPlane \? sealControlPlaneWebSocketFrame\(controlPlane, json\) : json/,
  "a legacy (non-control-plane) session must still be able to send plaintext frames unchanged",
);
const banPipeline = blockBetween(
  server,
  "local function reportAndBanPlayer",
  "local function disconnectForTransportProtocolFault",
);
assert.match(server, /local BAN_SOLO_BUCKET_BASE = 2000000000/);
assert.match(server, /SetRoutingBucketEntityLockdownMode, targetBucket, 'strict'/);
assert.match(server, /SetRoutingBucketPopulationEnabled, targetBucket, false/);
assert.match(server, /SetPlayerRoutingBucket, src, targetBucket/);
const identifierSyncBlock = blockBetween(
  server,
  "function Wails.SyncPlayerIdentifiers",
  "WailsSessionSecurityPrivate.validateAdmissionIdentifiers = function(identifiers)",
);
assert.match(identifierSyncBlock, /local connectionEpoch = WailsSessionSecurityPrivate\.ensureConnectionEpoch\(src\)/);
assert.match(
  identifierSyncBlock,
  /WailsSessionSecurityPrivate\.connectionEpochs\[src\] == connectionEpoch[\s\S]*DropPlayer\(src,/,
);
assert.match(identifierSyncBlock, /local includeIpInBan = Wails\.RuntimeSettings\.BanIpAddress == true/);
assert.match(identifierSyncBlock, /if includeIpInBan or identifier\.type ~= 'IP' then/);
const transportProtocolFaultBlock = blockBetween(
  server,
  "local function disconnectForTransportProtocolFault",
  "local function makeHeartbeatWebrtcProbeId(src)",
);
assert.match(transportProtocolFaultBlock, /WailsSessionSecurityPrivate\.disconnectClientSession/);
assert.match(transportProtocolFaultBlock, /Secure client transport failed/);
assert.doesNotMatch(transportProtocolFaultBlock, /reportAndBanPlayer|queueOfflineBan|banPlayer/);
const evidenceTransportRetryBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.retryableEvidenceTransportFaults = {",
  "CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))\n    local LATE_INIT_SCAN_INTERVAL_MS = 1000",
);
assert.match(
  evidenceTransportRetryBlock,
  /retryableEvidenceTransportFaults = \{[\s\S]*replay = true[\s\S]*frame_rate_exceeded = true[\s\S]*message_kind_rate_exceeded = true/,
  "only non-semantic latent delivery faults may enter the bounded evidence retry path",
);
assert.match(
  evidenceTransportRetryBlock,
  /local pendingCapture = pendingEvidenceCaptures\[src\][\s\S]*failEvidenceCapture\([\s\S]*true[\s\S]*return/,
  "a retryable fault during evidence must close that capture without replacing the secure session",
);
// An over-budget detection report is logged and dropped, not a reason to replace the session: the
// client re-sends a finding that keeps firing, and ingress.js names the case apart for this.
assert.match(
  evidenceTransportRetryBlock,
  /logOnlyTransportFaults = \{\s*detection_report_rate_exceeded = true,\s*screenshot_rate_exceeded = true,\s*ingame_admin_rate_exceeded = true,\s*installed_holder_rate_exceeded = true,\s*installed_intent_rate_exceeded = true,\s*callsite_attest_rate_exceeded = true,\s*\}/,
  "only the over-budget detection report, player screenshot, in-game admin request, holder, intent and callsite attestation may be log-only at the transport violation handler",
);
assert.match(
  evidenceTransportRetryBlock,
  /logOnlyTransportFaults\[reason\] == true then return end[\s\S]*local pendingCapture = pendingEvidenceCaptures\[src\]/,
  "the log-only exit sits before any evidence or session handling",
);
assert.doesNotMatch(
  evidenceTransportRetryBlock.match(/logOnlyTransportFaults = \{[\s\S]*?\n\}/)[0],
  /message_kind_rate_exceeded|frame_rate_exceeded|replay|auth_failed/,
  "the log-only table must never absorb the generic transport faults",
);
const evidenceUploadHandler = blockBetween(
  server,
  "local function handleSecureEvidenceUpload(src, data)",
  "secureMessageHandlers.evidence_upload = handleSecureEvidenceUpload",
);
const evidenceClientFailureCodes = blockBetween(
  server,
  "local clientEvidenceFailureCodes = {",
  "local function handleSecureEvidenceUpload(src, data)",
);
const evidenceChunkBytesMatch = nui.match(
  /const EVIDENCE_UPLOAD_CHUNK_BYTES = (\d+) \* 1024/,
);
const evidenceMaxBytesMatch = nui.match(
  /const EVIDENCE_MAX_UPLOAD_BYTES = (\d+) \* 1024 \* 1024/,
);
const serverEvidenceBurstMatch = server.match(
  /evidence = \{ burst = (\d+), window = 10000 \}/,
);
const ingressEvidenceBurstMatch = ingressWs.match(
  /const EVIDENCE_RATE_BURST = (\d+)/,
);
assert.ok(
  evidenceChunkBytesMatch
    && evidenceMaxBytesMatch
    && serverEvidenceBurstMatch
    && ingressEvidenceBurstMatch,
  "missing cross-layer evidence chunk/rate constants",
);
const evidenceChunkBytes = Number(evidenceChunkBytesMatch[1]) * 1024;
const evidenceMaxBytes = Number(evidenceMaxBytesMatch[1]) * 1024 * 1024;
const evidenceMaxChunkCount = Math.ceil(evidenceMaxBytes / evidenceChunkBytes);
const serverEvidenceBurst = Number(serverEvidenceBurstMatch[1]);
const ingressEvidenceBurst = Number(ingressEvidenceBurstMatch[1]);
// 48KiB, not the historical 16KiB: that figure was tuned against the reliable-event size
// ceiling, which stopped applying when evidence moved to the metered latent carrier, and it
// left the upload costing ~188ms per chunk of serial ACK round trip.
// Regression (2026-08-29, live): raising the chunk to 48KiB was checked against the 192KiB
// transport frame cap and shipped, but evidence_upload carries its own, much lower plaintext
// ceiling in ingress.js's KIND_LIMITS. The first chunk came back message_kind_too_large, which
// replaced the transport session, dropped the player and left the ban with no evidence. Derive
// both bounds from the source instead of trusting a comment, so a future resize has to clear the
// limit that actually bites first.
const evidenceKindLimitMatch = nodeTransport.match(
  /evidence_upload: Object\.freeze\(\{ maxBytes: (\d+) \* 1024,/,
);
assert.ok(evidenceKindLimitMatch, "missing evidence_upload kind limit");
const evidenceKindLimitBytes = Number(evidenceKindLimitMatch[1]) * 1024;
const evidenceChunkBase64Bytes = Math.ceil(evidenceChunkBytes / 3) * 4;
assert.ok(
  evidenceChunkBase64Bytes + 1024 <= evidenceKindLimitBytes,
  `a base64 evidence chunk (${evidenceChunkBase64Bytes} B) plus envelope must fit the `
    + `evidence_upload kind limit (${evidenceKindLimitBytes} B)`,
);
const maxPlaintextMatch = nodeTransport.match(/MAX_PLAINTEXT_BYTES = (\d+) \* 1024;/);
assert.ok(maxPlaintextMatch, "missing MAX_PLAINTEXT_BYTES");
assert.ok(
  evidenceKindLimitBytes <= Number(maxPlaintextMatch[1]) * 1024,
  "the evidence_upload kind limit must stay within the global plaintext ceiling",
);
// Fourth limit on the same chunk, and the one that survived two resizes: ingress.js decoded the
// base64 behind its own hardcoded ceiling. A chunk that cleared the transport then died as "local
// spool chunk failed", which reads like disk trouble rather than arithmetic. It must stay derived.
assert.doesNotMatch(
  nodeTransport,
  /value\.length > \d+$/m,
  "the evidence base64 bound must be derived from MAX_EVIDENCE_CHUNK_BYTES, never written out",
);
assert.match(
  nodeTransport,
  /const MAX_EVIDENCE_CHUNK_BASE64_BYTES = Math\.ceil\(MAX_EVIDENCE_CHUNK_BYTES \/ 3\) \* 4;/,
);
assert.match(nodeTransport, /value\.length > MAX_EVIDENCE_CHUNK_BASE64_BYTES/);

const serverChunkBoundMatch = server.match(/#data\.chunkBase64 > (\d+)/);
assert.ok(serverChunkBoundMatch, "missing server-side chunkBase64 bound");
assert.ok(
  Number(serverChunkBoundMatch[1]) >= evidenceChunkBase64Bytes,
  "server.lua must accept a full-size base64 chunk",
);
assert.ok(
  Number(serverChunkBoundMatch[1]) < evidenceKindLimitBytes,
  "server.lua's bound must stay below the kind limit so the transport is never the rejecting layer",
);

assert.equal(evidenceChunkBytes, 32 * 1024);
assert.equal(evidenceMaxBytes, 4 * 1024 * 1024);
assert.equal(evidenceMaxChunkCount, 128);
assert.equal(serverEvidenceBurst, 264);
// ingress-api retains the legacy evidenceStart/evidenceChunk protocol for older resources, whose
// 2KiB chunks still need the historical 520-message socket budget. The current resource finalizes
// locally and sends one evidenceUpload frame, so only its FXServer-side 256-chunk budget differs.
assert.equal(ingressEvidenceBurst, 520);
assert.ok(
  serverEvidenceBurst >= evidenceMaxChunkCount + 2,
  "the evidence bucket must admit every max-size chunk plus begin/finalize",
);
assert.match(
  evidenceUploadHandler,
  /data\.totalChunks > WailsSessionSecurityPrivate\.maxEvidenceCaptureChunks/,
);
assert.match(
  evidenceClientFailureCodes,
  /clip_empty = true[\s\S]*clip_too_large = true[\s\S]*recorder_unavailable = true[\s\S]*transport_failed = true/,
);
assert.match(
  evidenceUploadHandler,
  /if data\.phase == 'abort' then[\s\S]*clientEvidenceFailureCodes\[data\.failureCode\][\s\S]*failEvidenceCapture/,
);
assert.match(
  evidenceUploadHandler,
  /'authenticated client capture failure: ' \.\. failureCode,[\s\S]*failureCode == 'transport_failed'/,
  "only an authenticated transport failure reported by the active capture may request a retry",
);
assert.ok(
  evidenceUploadHandler.indexOf("if data.phase == 'abort' then")
    < evidenceUploadHandler.indexOf("if not allowRequest(src, 'evidence') then"),
  "an authenticated capture abort must resolve the ban worker even after the bulk evidence budget is exhausted",
);
assert.match(
  blockBetween(client, "internalRegisterNUICallback('evidence_upload'", "local NATIVE_WATCH_LIST = {"),
  /isCaptureAbort[\s\S]*failureCode = data\.failureCode/,
);
assert.match(nui, /const NORMAL_CAPTURE_WIDTH = 1280/);
assert.match(nui, /const NORMAL_CAPTURE_HEIGHT = 720/);
assert.match(nui, /const NORMAL_CAPTURE_FPS = 40/);
assert.match(nui, /const BOOSTED_CAPTURE_FPS = 30/);
assert.match(nui, /1080p30fps \(boosted, viewer watching\)/);
assert.match(nui, /720p40fps \(no-viewer evidence baseline\)/);
assert.match(nui, /const EVIDENCE_CAPTURE_WIDTH = 1280/);
assert.match(nui, /const EVIDENCE_CAPTURE_HEIGHT = 720/);
// Tuned down twice after measuring the upload as bandwidth-bound near 100KB/s: at that rate the
// clip size is the only thing standing between a detection and the player leaving the server.
// Measured ban latency 19.7s -> 14.2s -> 9.5s across those steps.
assert.match(nui, /const EVIDENCE_CAPTURE_FPS = 20/);
assert.match(nui, /const EVIDENCE_VIDEO_BITS_PER_SECOND = 750_000/);
assert.match(nui, /const EVIDENCE_CAPTURE_DURATION_MS = 4_000/);
assert.match(server, /maxEvidenceCaptureAttempts = 1/);
assert.match(server, /maxEvidenceCaptureChunks = 256/);
assert.match(server, /maxEvidenceCaptureBase64Bytes = 5600000/);
assert.match(server, /SetTimeout\(75000, function\(\)/);
assert.match(nui, /const EVIDENCE_ACK_WINDOW_CHUNKS = 1/);
assert.match(server, /evidenceAckWindowChunks = 1/);
assert.match(
  nui,
  /function createEvidenceStreamUploader\(captureId\)[\s\S]*phase: 'chunk'[\s\S]*async append\(blob\)[\s\S]*EVIDENCE_MAX_UPLOAD_BYTES/,
);
assert.match(
  nui,
  /async function ensureEvidenceMediaStream\(\)[\s\S]*drawImage\([\s\S]*EVIDENCE_PROFILE\.width[\s\S]*captureStream\(EVIDENCE_PROFILE\.fps\)/,
);
// Pre-roll (owner request 2026-10-07, not rolled out): with the flag off every profile value is
// exactly the pre-existing 720p/20fps evidence and 720p/40fps idle capture. It is on in the repo for
// the owner's test-box run; flipping it back to false before a release is a manual step.
assert.match(nui, /const EVIDENCE_PREROLL_ENABLED = (?:true|false);/);
if (/const EVIDENCE_PREROLL_ENABLED = true;/.test(nui)) {
  console.warn("WARNING: EVIDENCE_PREROLL_ENABLED is true - not measured on a real client; set false before a fleet release");
}
assert.match(
  nui,
  /const IDLE_CAPTURE_WIDTH = EVIDENCE_PREROLL_ENABLED \? PREROLL_PROFILE\.width : NORMAL_CAPTURE_WIDTH;[\s\S]*const IDLE_CAPTURE_HEIGHT = EVIDENCE_PREROLL_ENABLED \? PREROLL_PROFILE\.height : NORMAL_CAPTURE_HEIGHT;[\s\S]*const IDLE_CAPTURE_FPS = EVIDENCE_PREROLL_ENABLED \? PREROLL_PROFILE\.fps : NORMAL_CAPTURE_FPS;/,
  "the idle capture must follow the recorder's own preset, never be smaller than it",
);
assert.match(
  nui,
  /const EVIDENCE_PROFILE = EVIDENCE_PREROLL_ENABLED\s*\n\s*\? PREROLL_PROFILE\s*\n\s*: \{\s*\n\s*width: EVIDENCE_CAPTURE_WIDTH,\s*\n\s*height: EVIDENCE_CAPTURE_HEIGHT,\s*\n\s*fps: EVIDENCE_CAPTURE_FPS,\s*\n\s*bitsPerSecond: EVIDENCE_VIDEO_BITS_PER_SECOND,/,
);
{
  const preset = nui.match(/const PREROLL_PROFILE = \{ width: (\d+), height: (\d+), fps: (\d+), bitsPerSecond: ([\d_]+) \};/);
  assert.ok(preset, "PREROLL_PROFILE must be one literal preset");
  const [width, height, fps, bps] = [preset[1], preset[2], preset[3], preset[4].replaceAll("_", "")].map(Number);
  // The clip is at most 7s (6s pre-roll + 1s post-roll); it must stay far inside the 4MiB upload
  // ceiling even if CEF overshoots the bitrate hint several times over (see the ceiling comment).
  assert.ok((bps / 8) * 7 * 4 < 4 * 1024 * 1024, "a 4x bitrate overshoot of the longest clip must fit the upload ceiling");
  assert.ok(width >= 854 && height >= 480 && fps >= 5 && fps <= 30, "preset must be a plausible capture size");
}
assert.match(nui, /videoBitsPerSecond: EVIDENCE_PROFILE\.bitsPerSecond/);
assert.doesNotMatch(nui, /videoBitsPerSecond: EVIDENCE_VIDEO_BITS_PER_SECOND/);
// The first attempt of a pre-roll capture keeps the running segment (header + seconds already
// recorded); only a retry resets it. Segments are never spliced.
assert.match(
  nui,
  /async function uploadEvidence\(captureId\) \{[\s\S]*await startEvidenceRecorderOnDemand\(\);\s*\n[^\n]*\n\s*dropPrerollBackup\(\);[\s\S]*if \(!\(EVIDENCE_PREROLL_ENABLED && attempt === 1\)\) await resetEvidenceSegmentForCapture\(\)/,
);
assert.match(nui, /if \(prerollActive\(\)\) restartPrerollAfterCapture\(\);\s*\n\s*else stopEvidenceRecorder\(\);/);
// Rotation must never touch a recorder a capture owns, and a pre-roll recorder reads the shared
// capture, so the idle release has to rebuild it instead of leaving a frozen source.
assert.match(
  nui,
  /function prerollTick\(\) \{\s*\n\s*if \(!prerollActive\(\) \|\| evidenceCaptureActive \|\| evidenceCaptureInFlight\) return;/,
);
// Two overlapping instances: the older one always holds MIN..2*MIN of video, the capture keeps it,
// and the promoted instance writes into its own chunk list (never a shared one, never spliced).
assert.match(nui, /const EVIDENCE_PREROLL_MIN_MS = 3_000;/);
assert.match(nui, /const EVIDENCE_PREROLL_POST_MS = 1_000;/);
assert.match(nui, /prerollTimer = setInterval\(prerollTick, EVIDENCE_PREROLL_MIN_MS\)/);
assert.match(
  nui,
  /function promotePrerollBackup\(\) \{[\s\S]*evidenceRecorderGeneration \+= 1;[\s\S]*evidenceRecorder = next\.recorder;[\s\S]*evidenceSegmentChunks = next\.chunks;[\s\S]*discardEvidenceRecorderInstance\(retired\)/,
);
assert.match(nui, /if \(prerollBackup\) promotePrerollBackup\(\);\s*\n\s*prerollBackup = createPrerollBackup\(evidenceMediaStream\);/);
assert.match(nui, /function stopEvidenceRecorder\(\) \{\s*\n\s*dropPrerollBackup\(\);/);
assert.match(nui, /\(EVIDENCE_PREROLL_ENABLED \? EVIDENCE_PREROLL_POST_MS : EVIDENCE_CAPTURE_DURATION_MS\)/);
assert.match(nui, /function rebuildCaptureForPreroll\(\) \{\s*\n\s*return ensureCapturing\(\)/);
assert.match(nui, /if \(prerollActive\(\)\) return rebuildCaptureForPreroll\(\);/);
assert.match(nui, /if \(gameplayProofEnabled\) startPrerollLoop\(\);/);
assert.match(
  nui,
  /chunkIndex % EVIDENCE_ACK_WINDOW_CHUNKS === 0[\s\S]*waitForEvidenceServerAck\(captureId, chunkIndex\)/,
);
assert.match(
  nui,
  /postEvidenceUpload\(\{ captureId, phase: 'begin'[\s\S]*waitForEvidenceServerAck\(captureId, 0\)[\s\S]*createEvidenceStreamUploader\(captureId\)/,
  "chunk zero must wait for an application-level durable-begin ACK because latent transfers may overtake one another",
);
assert.match(nui, /state = \{ highest: -1, waiters: \[\] \}/);
assert.match(nui, /\|\| nextChunk < 0/);
assert.doesNotMatch(nui, /EVIDENCE_CHUNK_PACING_MS/);
assert.match(browserTransport, /delivery: data\.delivery === 'latent' \? 'latent' : 'reliable'/);
assert.match(
  client,
  /privateInternalApis\.TriggerLatentServerEvent[\s\S]*512 \* 1024[\s\S]*data\.frameJson/,
);
assert.match(
  blockBetween(client, "internalRegisterNUICallback('evidence_upload'", "local NATIVE_WATCH_LIST = {"),
  /secureSend\('evidence_upload', payload, 'bulk', nil, data\.sendReceipt, 'latent'\)/,
);
const evidenceDevLogCallback = blockBetween(
  client,
  "internalRegisterNUICallback('evidence_dev_log'",
  "internalRegisterNUICallback('evidence_upload'",
);
assert.match(
  evidenceDevLogCallback,
  /data\.browserCapability ~= webrtcBrowserCapability[\s\S]*#data\.message > 480[\s\S]*queueLiveStateDevLog\('dev', 'evidence: ' \.\. message\)/,
);
assert.match(
  nui,
  /fetch\(`https:\/\/\$\{GetParentResourceName\(\)\}\/evidence_dev_log`[\s\S]*browserCapability: webrtcBrowserCapability[\s\S]*\.catch\(\(\) => \{\}\)/,
);
assert.doesNotMatch(
  nui,
  /console\.(?:log|warn|error)\([^)]*(?:evidence|MediaRecorder)/i,
  "evidence diagnostics must never leak into the player's F8 console",
);
assert.match(
  nui,
  /await resetEvidenceSegmentForCapture\(\)[\s\S]*captureStartedAt = performance\.now\(\)[\s\S]*captureDurationPromise = \(async \(\) => \{[\s\S]*EVIDENCE_CAPTURE_DURATION_MS[\s\S]*EVIDENCE_RECORDER_CLOSE_MARGIN_MS[\s\S]*performance\.now\(\) - captureStartedAt[\s\S]*sleep\(remainingDuration\)[\s\S]*postEvidenceUpload\(\{ captureId, phase: 'begin'[\s\S]*uploader\.append\(recorderChunk\)[\s\S]*phase: 'finalize'/,
);
assert.match(
  nui,
  /async function reportEvidenceFailure\(captureId, error\)[\s\S]*phase: 'abort'[\s\S]*failureCode[\s\S]*allowWhenDisabled: true/,
);
assert.match(
  nui,
  /\.catch\(async \(err\) => \{[\s\S]*await reportEvidenceFailure\(captureId, err\)/,
);
assert.match(
  blockBetween(client, "secureControlHandlers.evidence_upload_ack", "secureControlHandlers.evidence_capture"),
  /nextChunk[\s\S]*Trusted\.math\.floor[\s\S]*data\.nextChunk < 0[\s\S]*data\.nextChunk > 256[\s\S]*type = 'evidence_upload_ack'/,
);
assert.match(server, /maxEvidenceCaptureChunks = 256/);
assert.match(
  evidenceUploadHandler,
  /capture\.nextChunk % WailsSessionSecurityPrivate\.evidenceAckWindowChunks == 0[\s\S]*sendSecureControl\(src, 'evidence_upload_ack'[\s\S]*failed to acknowledge locally cached evidence window/,
);
assert.match(
  evidenceUploadHandler,
  /capture\.phase = 'streaming'[\s\S]*sendSecureControl\(src, 'evidence_upload_ack', \{[\s\S]*nextChunk = capture\.nextChunk[\s\S]*failed to acknowledge locally cached evidence begin/,
  "the server must ACK the begin phase before accepting chunk zero",
);
const liveBanPipeline = blockBetween(
  server,
  "local function reportAndBanPlayer(src, detectionType, reason, dropIfOffline, onDurable)",
  "RegisterServerEvent('wails:bootstrapCompromised')",
);
assert.match(
  liveBanPipeline,
  /if not ingress\(\):wailsIsConnected\(\) then[\s\S]*dropForDetection\(banRecord\.detectionType, 'ban'\)[\s\S]*releaseRecord\(\)[\s\S]*return/,
);
assert.doesNotMatch(liveBanPipeline, /ingressOfflineAtDurableBoundary/);
const nodeEvidenceAckValidationBlock = blockBetween(
  nodeTransport,
  "function validEvidenceUploadAck(value)",
  "function websocketMessageText(data)",
);
const nodeLocalEvidenceBlock = blockBetween(
  nodeTransport,
  "function validEvidenceCaptureId(value)",
  "function settlePending(originSocket, requestId, type, ok, value)",
);
const nodeLocalCaptureBlock = blockBetween(
  nodeTransport,
  "function evidenceStart(payload)",
  "function validLocalEvidenceManifest(value, captureId)",
);
const nodeCachedEvidenceUploadBlock = blockBetween(
  nodeTransport,
  "async function uploadCachedEvidenceLegacy(manifest, clip)",
  "function deleteCachedEvidence(captureId)",
);
const nodeEvidenceExportBlock = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsEvidenceStart'",
  "registerPrivateExport('wailsSyncWebrtcEvent'",
);
assert.match(nodeEvidenceAckValidationBlock, /value\.evidenceUrl\.length <= 2048/);
assert.match(nodeEvidenceAckValidationBlock, /value\.screenshotReady === true/);
assert.match(nodeTransport, /const nodeFs = require\('node:fs'\)/);
assert.match(nodeTransport, /const nodePath = require\('node:path'\)/);
assert.match(nodeTransport, /const MAX_ACTIVE_EVIDENCE_CAPTURES = 4/);
assert.match(nodeTransport, /const MAX_EVIDENCE_CAPTURE_BYTES = 4 \* 1024 \* 1024/);
assert.match(nodeTransport, /const MAX_EVIDENCE_CHUNK_BYTES = 32 \* 1024/);
assert.match(nodeTransport, /const MAX_EVIDENCE_CAPTURE_CHUNKS = 256/);
assert.match(nodeTransport, /const MAX_EVIDENCE_SPOOL_ENTRIES = 205/);
assert.match(nodeTransport, /const MAX_EVIDENCE_SPOOL_BYTES = 256 \* 1024 \* 1024/);
assert.match(nodeTransport, /const EVIDENCE_INCOMPLETE_TTL_MS = 15 \* 60 \* 1000/);
assert.match(nodeTransport, /const EVIDENCE_ORPHAN_TTL_MS = 7 \* 24 \* 60 \* 60 \* 1000/);
assert.match(nodeLocalEvidenceBlock, /nodePath\.relative\(root, directory\)/);
assert.match(nodeLocalEvidenceBlock, /relative\.startsWith\('\.\.'\)/);
assert.match(nodeLocalEvidenceBlock, /nodeFs\.fsyncSync\(fd\)/);
assert.match(nodeLocalEvidenceBlock, /nodeFs\.renameSync\(temporary, filePath\)/);
assert.match(nodeLocalEvidenceBlock, /function fsyncDirectory\(directory\)/);
assert.match(nodeLocalEvidenceBlock, /fsyncDirectory\(nodePath\.dirname\(filePath\)\)/);
assert.match(nodeLocalCaptureBlock, /nodeFs\.fsyncSync\(capture\.fd\)/);
assert.match(nodeLocalCaptureBlock, /nodeFs\.renameSync\(capture\.paths\.part, capture\.paths\.clip\)/);
assert.match(nodeLocalCaptureBlock, /fsyncDirectory\(capture\.paths\.directory\)/);
assert.match(nodeLocalCaptureBlock, /\.update\('wails-evidence-v1\\0'\)/);
assert.doesNotMatch(
  nodeLocalCaptureBlock,
  /\bsend\(|\bsocket\b|sendUnacknowledged/,
  "Evidence Start/Chunk/Finalize must stop at the durable local spool and never write to the remote socket",
);
assert.match(
  nodeCachedEvidenceUploadBlock,
  /cachedEvidenceUploadProtocol === 'legacy'[\s\S]*uploadCachedEvidenceLegacy\(manifest, clip\)[\s\S]*send\('evidenceUpload', \{[\s\S]*clipSha256,[\s\S]*clipBase64: clip\.toString\('base64'\)/,
);
assert.match(
  nodeCachedEvidenceUploadBlock,
  /send\('evidenceStart'[\s\S]*LEGACY_CACHED_EVIDENCE_ACK_WINDOW[\s\S]*acknowledgements\.push\(send\('evidenceChunk'[\s\S]*Promise\.all\(acknowledgements\)[\s\S]*send\('evidenceFinalize'/,
);
assert.match(nodeTransport, /const LEGACY_CACHED_EVIDENCE_ACK_WINDOW = 24/);
assert.match(nodeTransport, /let cachedEvidenceUploadProtocol = 'legacy'/);
assert.match(
  nodeTransport,
  /function selectCachedEvidenceUploadProtocol\(headers\)[\s\S]*value === EVIDENCE_UPLOAD_PROTOCOL_ONE_SHOT_V1[\s\S]*\? 'one-shot'[\s\S]*: 'legacy'/,
);
assert.match(
  nodeTransport,
  /const response = await postAuthJson\('\/auth'[\s\S]*selectCachedEvidenceUploadProtocol\(response\.headers\)[\s\S]*return response\.body/,
);
const nodeEvidenceProtocolSelectionBlock = blockBetween(
  nodeTransport,
  "let cachedEvidenceUploadProtocol = 'legacy';",
  "const AUTH_ERROR_CODES",
);
const evidenceProtocolRuntime = new Function(`
  const EVIDENCE_UPLOAD_PROTOCOL_HEADER = "x-wails-evidence-upload";
  const EVIDENCE_UPLOAD_PROTOCOL_ONE_SHOT_V1 = "one-shot-v1";
  ${nodeEvidenceProtocolSelectionBlock}
  return {
    current: () => cachedEvidenceUploadProtocol,
    select: selectCachedEvidenceUploadProtocol,
    pinLegacy: () => {
      cachedEvidenceUploadProtocol = "legacy";
      cachedEvidenceUploadProtocolPinnedLegacy = true;
    },
  };
`)();
assert.equal(evidenceProtocolRuntime.current(), "legacy");
evidenceProtocolRuntime.select({});
assert.equal(evidenceProtocolRuntime.current(), "legacy");
evidenceProtocolRuntime.select({ "x-wails-evidence-upload": "one-shot-v1" });
assert.equal(evidenceProtocolRuntime.current(), "one-shot");
evidenceProtocolRuntime.select({ "x-wails-evidence-upload": ["one-shot-v1"] });
assert.equal(evidenceProtocolRuntime.current(), "legacy");
evidenceProtocolRuntime.pinLegacy();
evidenceProtocolRuntime.select({ "x-wails-evidence-upload": "one-shot-v1" });
assert.equal(evidenceProtocolRuntime.current(), "legacy");
assert.match(
  nodeTransport,
  /cachedEvidenceUploadProtocolPinnedLegacy = true[\s\S]*message\.error === 'invalid_message_type'[\s\S]*requireLegacyCachedEvidenceUpload\(ws\)[\s\S]*abortConnectAttempt\(attempt, 'legacy_evidence_upload_required'\)/,
);
assert.match(nodeCachedEvidenceUploadBlock, /const existing = localEvidenceUploads\.get\(captureId\)/);
assert.match(nodeCachedEvidenceUploadBlock, /localEvidenceUploads\.set\(captureId, operation\)/);
assert.match(nodeCachedEvidenceUploadBlock, /local_evidence_in_progress/);
assert.match(nodeCachedEvidenceUploadBlock, /local_evidence_read_failed/);
assert.doesNotMatch(nodeTransport, /function sendUnacknowledged/);
for (const exportName of [
  "wailsEvidenceStart",
  "wailsEvidenceChunk",
  "wailsEvidenceFinalize",
  "wailsEvidenceFinalizePartial",
  "wailsEvidenceAbort",
  "wailsEvidenceUploadCached",
  "wailsEvidenceDeleteCached",
]) {
  assert.match(nodeEvidenceExportBlock, new RegExp(`registerPrivateExport\\('${exportName}'`));
}

function createLocalEvidenceRuntime(resourcePath, options = {}) {
  const remoteCalls = [];
  const factory = new Function(
    "deps",
    `
      const {
        nodeFs, nodePath, nodeCrypto, resourcePath, remoteCalls, sendImpl,
        maxEntries, maxBytes,
      } = deps;
      const currentResourceName = "Wails";
      const resourceBootId = "ab".repeat(32);
      const global = { GetResourcePath: () => resourcePath };
      const MAX_ACTIVE_EVIDENCE_CAPTURES = 4;
      const MAX_EVIDENCE_CAPTURE_BYTES = 4 * 1024 * 1024;
      const MAX_EVIDENCE_CHUNK_BYTES = 32 * 1024;
      const MAX_EVIDENCE_CAPTURE_CHUNKS = 256;
      const MAX_EVIDENCE_CAPTURE_AGE_MS = 90_000;
      const MAX_EVIDENCE_SPOOL_ENTRIES = maxEntries;
      const MAX_EVIDENCE_SPOOL_BYTES = maxBytes;
      const EVIDENCE_INCOMPLETE_TTL_MS = 15 * 60 * 1000;
      const EVIDENCE_ORPHAN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
      let cachedEvidenceUploadProtocol = "one-shot";
      const LEGACY_CACHED_EVIDENCE_CHUNK_BYTES = 2 * 1024;
      const LEGACY_CACHED_EVIDENCE_ACK_WINDOW = 24;
      const localEvidenceCaptures = new Map();
      const localEvidenceUploads = new Map();
      function log() {}
      function isPlainObject(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return false;
        const prototype = Object.getPrototypeOf(value);
        return prototype === Object.prototype || prototype === null;
      }
      function hasOnlyKeys(value, allowed) {
        return isPlainObject(value)
          && Object.keys(value).every((key) => allowed.has(key));
      }
      ${nodeEvidenceAckValidationBlock}
      function send(type, payload) {
        remoteCalls.push({ type, payload });
        return sendImpl(type, payload);
      }
      ${nodeLocalEvidenceBlock}
      return {
        evidenceStart,
        evidenceChunk,
        evidenceFinalize,
        evidenceFinalizePartial,
        uploadCachedEvidence,
        deleteCachedEvidence,
        abortLocalEvidenceCapture,
        evidencePaths,
        evidenceSpoolUsage,
        activeCount: () => localEvidenceCaptures.size,
        useLegacyUpload: () => { cachedEvidenceUploadProtocol = "legacy"; },
      };
    `,
  );
  const runtime = factory({
    nodeFs: fs,
    nodePath: path,
    nodeCrypto: crypto,
    resourcePath,
    remoteCalls,
    maxEntries: options.maxEntries ?? 205,
    maxBytes: options.maxBytes ?? 256 * 1024 * 1024,
    sendImpl: options.sendImpl ?? (async (_type, payload) => {
      const clip = Buffer.from(payload.clipBase64, "base64");
      const evidenceHash = crypto
        .createHash("sha256")
        .update("wails-evidence-v1\0")
        .update(clip)
        .digest("hex");
      clip.fill(0);
      return {
        data: {
          evidenceUrl: `https://panel.invalid/evidence/${payload.captureId}`,
          evidenceHash,
          screenshotReady: true,
        },
      };
    }),
  });
  return { runtime, remoteCalls };
}

const localEvidenceTestRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "wails-local-evidence-regression-"),
);
try {
  const resourcePath = path.join(localEvidenceTestRoot, "resource");
  fs.mkdirSync(resourcePath, { recursive: true });
  const { runtime, remoteCalls } = createLocalEvidenceRuntime(resourcePath);
  const captureId = "7-12345-123456789012345";
  const startPayload = {
    captureId,
    playerId: 7,
    playerName: "Offline Player",
    playerLicense: "license:offline",
    detectionType: "RegressionVector",
    reason: "local evidence durability vector",
    mimeType: "video/webm",
  };
  assert.equal(runtime.evidenceStart(startPayload), true);
  assert.equal(runtime.evidenceStart(startPayload), false, "a capture id must never be overwritten");
  assert.equal(runtime.activeCount(), 1);
  assert.equal(
    runtime.evidenceChunk({
      captureId,
      chunkIndex: 0,
      chunkBase64: Buffer.alloc((32 * 1024) + 1, 0x41).toString("base64"),
    }),
    false,
    "decoded chunks above 32 KiB must be rejected",
  );
  const clip = Buffer.from("offline-evidence-replay-vector", "utf8");
  assert.equal(runtime.evidenceChunk({
    captureId,
    chunkIndex: 0,
    chunkBase64: clip.toString("base64"),
  }), true);
  assert.equal(
    runtime.evidenceChunk({
      captureId,
      chunkIndex: 0,
      chunkBase64: clip.toString("base64"),
    }),
    false,
    "duplicate/out-of-order chunks must not advance the durable file",
  );
  const finalized = await runtime.evidenceFinalize({ captureId, totalChunks: 1 });
  assert.equal(finalized.data.cached, true);
  assert.equal(finalized.data.captureId, captureId);
  assert.equal(finalized.data.videoBytes, clip.length);
  const evidencePaths = runtime.evidencePaths(captureId);
  const manifest = JSON.parse(fs.readFileSync(evidencePaths.manifest, "utf8"));
  const expectedClipHash = crypto.createHash("sha256").update(clip).digest("hex");
  const expectedEvidenceHash = crypto
    .createHash("sha256")
    .update("wails-evidence-v1\0")
    .update(clip)
    .digest("hex");
  assert.equal(manifest.clipSha256, expectedClipHash);
  assert.equal(manifest.evidenceHash, expectedEvidenceHash);
  assert.equal(finalized.data.evidenceHash, expectedEvidenceHash);
  assert.equal(
    runtime.abortLocalEvidenceCapture(captureId),
    true,
    "abort is idempotent for a completed capture",
  );
  assert.equal(
    fs.existsSync(evidencePaths.directory),
    true,
    "abort must not delete completed evidence already referenced by the A/B ban spool",
  );
  const uploadResult = await runtime.uploadCachedEvidence(captureId);
  assert.equal(uploadResult.data.evidenceHash, expectedEvidenceHash);
  assert.equal(remoteCalls.length, 1);
  assert.equal(remoteCalls[0].type, "evidenceUpload");
  assert.equal(remoteCalls[0].payload.captureId, captureId);
  assert.equal(remoteCalls[0].payload.clipSha256, expectedClipHash);
  assert.equal(
    Buffer.from(remoteCalls[0].payload.clipBase64, "base64").equals(clip),
    true,
  );
  assert.equal(runtime.deleteCachedEvidence(captureId), true);
  assert.equal(fs.existsSync(evidencePaths.directory), false);
  assert.equal(runtime.deleteCachedEvidence(captureId), true, "cache deletion must be idempotent");

  const partialCaptureId = "15-12350-123456789012352";
  const partialClip = Buffer.from("disconnect-preserved-evidence-prefix", "utf8");
  assert.equal(runtime.evidenceStart({
    ...startPayload,
    captureId: partialCaptureId,
    playerId: 15,
  }), true);
  assert.equal(runtime.evidenceChunk({
    captureId: partialCaptureId,
    chunkIndex: 0,
    chunkBase64: partialClip.toString("base64"),
  }), true);
  const partialResult = runtime.evidenceFinalizePartial(partialCaptureId);
  assert.equal(partialResult?.cached, true);
  assert.equal(partialResult?.partial, true);
  assert.equal(partialResult?.videoBytes, partialClip.length);
  const partialPaths = runtime.evidencePaths(partialCaptureId);
  const partialManifest = JSON.parse(fs.readFileSync(partialPaths.manifest, "utf8"));
  assert.equal(partialManifest.complete, true);
  assert.equal(partialManifest.partial, true);
  assert.equal(runtime.activeCount(), 0);
  assert.equal(
    runtime.evidenceFinalizePartial(partialCaptureId)?.evidenceHash,
    partialResult.evidenceHash,
    "disconnect finalization must be idempotent after the complete manifest is durable",
  );
  assert.equal(runtime.abortLocalEvidenceCapture(partialCaptureId), true);
  assert.equal(fs.existsSync(partialPaths.directory), true);
  const partialUpload = await runtime.uploadCachedEvidence(partialCaptureId);
  assert.equal(partialUpload.data.evidenceHash, partialResult.evidenceHash);
  assert.equal(runtime.deleteCachedEvidence(partialCaptureId), true);

  const legacyPath = path.join(localEvidenceTestRoot, "legacy-upload");
  fs.mkdirSync(legacyPath, { recursive: true });
  const legacyClipParts = [];
  let legacyChunksInFlight = 0;
  let legacyMaxChunksInFlight = 0;
  const { runtime: legacyRuntime, remoteCalls: legacyCalls } =
    createLocalEvidenceRuntime(legacyPath, {
      sendImpl: async (type, payload) => {
        if (type === "evidenceStart") {
          legacyClipParts.length = 0;
          return { data: undefined };
        }
        if (type === "evidenceChunk") {
          legacyChunksInFlight += 1;
          legacyMaxChunksInFlight = Math.max(
            legacyMaxChunksInFlight,
            legacyChunksInFlight,
          );
          legacyClipParts[payload.chunkIndex] =
            Buffer.from(payload.chunkBase64, "base64");
          await new Promise((resolve) => setImmediate(resolve));
          legacyChunksInFlight -= 1;
          return { data: undefined };
        }
        assert.equal(type, "evidenceFinalize");
        const assembled = Buffer.concat(legacyClipParts);
        const evidenceHash = crypto
          .createHash("sha256")
          .update("wails-evidence-v1\0")
          .update(assembled)
          .digest("hex");
        assembled.fill(0);
        return {
          data: {
            evidenceUrl: `https://panel.invalid/evidence/${payload.captureId}`,
            evidenceHash,
            screenshotReady: true,
          },
        };
      },
    });
  const legacyId = "14-12349-123456789012351";
  const legacyClip = Buffer.alloc((2 * 1024 * 25) + 17, 0x4c);
  assert.equal(
    legacyRuntime.evidenceStart({ ...startPayload, captureId: legacyId, playerId: 14 }),
    true,
  );
  const legacyChunkSize = 16 * 1024;
  const legacyTotalChunks = Math.ceil(legacyClip.length / legacyChunkSize);
  for (let chunkIndex = 0; chunkIndex < legacyTotalChunks; chunkIndex += 1) {
    const chunkStart = chunkIndex * legacyChunkSize;
    assert.equal(legacyRuntime.evidenceChunk({
      captureId: legacyId,
      chunkIndex,
      chunkBase64: legacyClip
        .subarray(chunkStart, Math.min(chunkStart + legacyChunkSize, legacyClip.length))
        .toString("base64"),
    }), true);
  }
  await legacyRuntime.evidenceFinalize({
    captureId: legacyId,
    totalChunks: legacyTotalChunks,
  });
  legacyRuntime.useLegacyUpload();
  const legacyResult = await legacyRuntime.uploadCachedEvidence(legacyId);
  assert.equal(
    legacyResult.data.evidenceHash,
    crypto
      .createHash("sha256")
      .update("wails-evidence-v1\0")
      .update(legacyClip)
      .digest("hex"),
  );
  assert.equal(legacyCalls[0].type, "evidenceStart");
  assert.equal(legacyCalls.at(-1).type, "evidenceFinalize");
  const legacyChunkCalls =
    legacyCalls.filter((call) => call.type === "evidenceChunk");
  assert.equal(legacyChunkCalls.length, 26);
  assert.equal(legacyChunkCalls.at(-1).payload.chunkIndex, 25);
  assert.equal(
    Buffer.from(legacyChunkCalls.at(-1).payload.chunkBase64, "base64").length,
    17,
  );
  assert.equal(
    legacyMaxChunksInFlight,
    24,
    "legacy evidence replay must pipeline exactly one bounded ACK window",
  );
  assert.equal(legacyRuntime.deleteCachedEvidence(legacyId), true);

  const concurrentPath = path.join(localEvidenceTestRoot, "concurrent-upload");
  fs.mkdirSync(concurrentPath, { recursive: true });
  let releaseConcurrentUpload;
  const concurrentRemote = new Promise((resolve) => {
    releaseConcurrentUpload = resolve;
  });
  const { runtime: concurrentRuntime, remoteCalls: concurrentCalls } =
    createLocalEvidenceRuntime(concurrentPath, {
      sendImpl: () => concurrentRemote,
    });
  const concurrentId = "13-12348-123456789012350";
  assert.equal(
    concurrentRuntime.evidenceStart({ ...startPayload, captureId: concurrentId, playerId: 13 }),
    true,
  );
  assert.equal(concurrentRuntime.evidenceChunk({
    captureId: concurrentId,
    chunkIndex: 0,
    chunkBase64: clip.toString("base64"),
  }), true);
  await concurrentRuntime.evidenceFinalize({ captureId: concurrentId, totalChunks: 1 });
  const firstConcurrentUpload = concurrentRuntime.uploadCachedEvidence(concurrentId);
  const secondConcurrentUpload = concurrentRuntime.uploadCachedEvidence(concurrentId);
  for (let attempt = 0; attempt < 100 && concurrentCalls.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.equal(concurrentCalls.length, 1, "same capture id must have one remote upload in flight");
  assert.equal(
    concurrentRuntime.deleteCachedEvidence(concurrentId),
    false,
    "an in-flight upload must pin its local clip",
  );
  releaseConcurrentUpload({
    data: {
      evidenceUrl: `https://panel.invalid/evidence/${concurrentId}`,
      evidenceHash: expectedEvidenceHash,
      screenshotReady: true,
    },
  });
  const concurrentResults = await Promise.all([firstConcurrentUpload, secondConcurrentUpload]);
  assert.equal(concurrentResults[0].data.evidenceHash, expectedEvidenceHash);
  assert.equal(concurrentResults[1].data.evidenceHash, expectedEvidenceHash);
  assert.equal(concurrentRuntime.deleteCachedEvidence(concurrentId), true);

  const corruptId = "8-12346-123456789012346";
  assert.equal(runtime.evidenceStart({ ...startPayload, captureId: corruptId, playerId: 8 }), true);
  assert.equal(runtime.evidenceChunk({
    captureId: corruptId,
    chunkIndex: 0,
    chunkBase64: clip.toString("base64"),
  }), true);
  await runtime.evidenceFinalize({ captureId: corruptId, totalChunks: 1 });
  const corruptPaths = runtime.evidencePaths(corruptId);
  fs.writeFileSync(corruptPaths.clip, Buffer.alloc(clip.length, 0x5a));
  const callsBeforeCorruptUpload = remoteCalls.length;
  await assert.rejects(
    runtime.uploadCachedEvidence(corruptId),
    (error) => error?.errorCode === "local_evidence_corrupt",
    "tampered cached bytes must fail before any remote upload",
  );
  assert.equal(remoteCalls.length, callsBeforeCorruptUpload);
  assert.equal(runtime.deleteCachedEvidence(corruptId), true);

  const activeId = "9-12347-123456789012347";
  assert.equal(runtime.evidenceStart({ ...startPayload, captureId: activeId, playerId: 9 }), true);
  await assert.rejects(
    runtime.uploadCachedEvidence(activeId),
    (error) => error?.errorCode === "local_evidence_in_progress",
    "reconnect replay must defer rather than delete an active client capture",
  );
  assert.equal(runtime.deleteCachedEvidence(activeId), false);
  assert.equal(runtime.abortLocalEvidenceCapture(activeId), true);
  assert.equal(fs.existsSync(runtime.evidencePaths(activeId).directory), false);
  assert.throws(
    () => runtime.evidencePaths("../outside"),
    (error) => error?.errorCode === "local_evidence_invalid",
    "capture ids must never escape the spool root",
  );

  const entryQuotaPath = path.join(localEvidenceTestRoot, "entry-quota");
  fs.mkdirSync(entryQuotaPath, { recursive: true });
  const { runtime: entryQuotaRuntime } = createLocalEvidenceRuntime(entryQuotaPath, {
    maxEntries: 1,
  });
  const quotaOne = { ...startPayload, captureId: "10-1-123456789012348", playerId: 10 };
  const quotaTwo = { ...startPayload, captureId: "11-2-123456789012349", playerId: 11 };
  assert.equal(entryQuotaRuntime.evidenceStart(quotaOne), true);
  assert.equal(entryQuotaRuntime.evidenceStart(quotaTwo), false);
  assert.equal(entryQuotaRuntime.abortLocalEvidenceCapture(quotaOne.captureId), true);

  const byteQuotaPath = path.join(localEvidenceTestRoot, "byte-quota");
  fs.mkdirSync(byteQuotaPath, { recursive: true });
  const { runtime: byteQuotaRuntime } = createLocalEvidenceRuntime(byteQuotaPath, {
    maxBytes: 1,
  });
  assert.equal(byteQuotaRuntime.evidenceStart(quotaOne), true);
  assert.equal(byteQuotaRuntime.evidenceStart(quotaTwo), false);
  assert.equal(byteQuotaRuntime.abortLocalEvidenceCapture(quotaOne.captureId), true);
} finally {
  fs.rmSync(localEvidenceTestRoot, { recursive: true, force: true });
}

const evidenceFinalizeAwait = evidenceUploadHandler.indexOf("ingress():wailsEvidenceFinalize");
const evidenceIdentityGuard = evidenceUploadHandler.indexOf(
  "if not stillCurrentCapture then return end",
);
const evidenceSlotClear = evidenceUploadHandler.lastIndexOf("pendingEvidenceCaptures[src] = nil");
assert.ok(
  evidenceFinalizeAwait !== -1
    && evidenceIdentityGuard > evidenceFinalizeAwait
    && evidenceSlotClear > evidenceIdentityGuard,
  "an old async local-cache finalize may clear only the exact capture object that started its await",
);
const banExportBlock = blockBetween(
  server,
  "exports('BanPlayer'",
  "exports('GetTrustedPlayerState'",
);
assert.match(banExportBlock, /ensureConnectionEpoch\(targetId\)/);
assert.match(banExportBlock, /connectionEpochs\[targetId\] ~= connectionEpoch/);
const offlineBanReplayBlock = blockBetween(
  server,
  "local function flushOneOfflineBan(record)",
  "WailsSessionSecurityPrivate.PANEL_UPDATE_REASON = 'panel update in progress'",
);
const cachedEvidenceFunctionsBlock = blockBetween(
  server,
  "OFFLINE_STATE.validEvidenceAckData = function(result)",
  "OFFLINE_STATE.removeDurableRecord = function(record)",
);
const replayEvidencePosition = offlineBanReplayBlock.indexOf(
  "OFFLINE_STATE.resolveCachedEvidence(record)",
);
const replayProjectionPosition = offlineBanReplayBlock.indexOf(
  "OFFLINE_STATE.encodeIngressBan(record)",
);
const replayBanPosition = offlineBanReplayBlock.indexOf("ingress():wailsReportBan");
assert.ok(
  replayEvidencePosition !== -1
    && replayProjectionPosition > replayEvidencePosition
    && replayBanPosition > replayProjectionPosition,
  "offline replay must resolve cached evidence before projecting and sending the remote ban",
);
assert.match(
  cachedEvidenceFunctionsBlock,
  /OFFLINE_STATE\.encodeIngressBan = function\(record\)[\s\S]*evidenceUrl = record\.evidenceUrl,[\s\S]*evidenceHash = record\.evidenceHash/,
);
assert.doesNotMatch(
  blockBetween(
    cachedEvidenceFunctionsBlock,
    "OFFLINE_STATE.encodeIngressBan = function(record)",
    "OFFLINE_STATE.clearEvidenceReference = function(record, captureId, reason)",
  ),
  /evidenceCaptureId\s*=/,
  "local evidenceCaptureId recovery metadata must never enter the strict remote ban JSON",
);
assert.doesNotMatch(
  blockBetween(
    cachedEvidenceFunctionsBlock,
    "OFFLINE_STATE.encodeIngressBan = function(record)",
    "OFFLINE_STATE.clearEvidenceReference = function(record, captureId, reason)",
  ),
  /operationPriority\s*=/,
  "local operation priority must never enter the strict remote ban JSON",
);
assert.match(offlineBanReplayBlock, /OFFLINE_STATE\.claimRecord\(record, owner\)/);
assert.match(offlineBanReplayBlock, /OFFLINE_STATE\.releaseRecord\(record, owner\)/);
assert.match(offlineBanReplayBlock, /local allResolved = true/);
assert.match(
  offlineBanReplayBlock,
  /OFFLINE_STATE\.recordOwners\[record\] == nil[\s\S]*return false, 'busy'/,
  "a live-owned durable record must defer replay instead of being mislabeled as an offline failure",
);
assert.doesNotMatch(
  offlineBanReplayBlock,
  /Uploading %d ban\(s\) queued during offline mode/,
  "the general durable queue must not claim that every online ban happened in offline mode",
);
assert.match(
  cachedEvidenceFunctionsBlock,
  /record\.evidenceUrl = evidence\.evidenceUrl[\s\S]*record\.evidenceHash = evidence\.evidenceHash[\s\S]*record\.evidenceCaptureId = nil[\s\S]*OFFLINE_STATE\.persistSpool\(record\)[\s\S]*wailsEvidenceDeleteCached\(captureId\)/,
  "cached bytes may be deleted only after URL/hash and capture-id removal cross the verified A/B boundary",
);
assert.match(
  cachedEvidenceFunctionsBlock,
  /data\.screenshotReady ~= true/,
  "the server must keep local evidence until the panel confirms that its screenshot exists",
);
const cachedEvidenceVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(cachedEvidenceVm);
const cachedEvidenceVector = `
  local calls = {}
  local persistOk = true
  local projected = nil
  local nextResult = nil
  local OFFLINE_STATE = {}
  local json = {
    encode = function(value)
      projected = value
      return "projected"
    end,
  }
  local function logDev() end
  local function logOk() end
  local ingressApi = {}
  function ingressApi:wailsIsConnected()
    calls[#calls + 1] = "connected"
    return true
  end
  function ingressApi:wailsEvidenceUploadCached(captureId)
    calls[#calls + 1] = "upload:" .. captureId
    return true
  end
  function ingressApi:wailsEvidenceDeleteCached(captureId)
    calls[#calls + 1] = "delete:" .. captureId
    return true
  end
  function ingressApi:wailsEvidenceAbort(captureId)
    calls[#calls + 1] = "abort:" .. captureId
    return true
  end
  local function ingress() return ingressApi end
  local function callIngress(callback, _, captureId)
    callback(captureId, "request-id")
    return nextResult
  end
  function OFFLINE_STATE.persistSpool()
    calls[#calls + 1] = "persist"
    return persistOk
  end

  ${cachedEvidenceFunctionsBlock}

  local projectedRecord = {
    playerLicense = "license:projection",
    playerName = "Projection",
    identifiers = {},
    banIdentifiers = {},
    reason = "projection vector",
    detectionType = "RegressionVector",
    ruleVersion = "0.2.1",
    evidenceUrl = "https://panel.invalid/evidence/projection",
    evidenceHash = "${"a".repeat(64)}",
    evidenceCaptureId = "1-2-123456789012345",
    expiresAtUnix = 123,
  }
  local encodeOk, encoded = OFFLINE_STATE.encodeIngressBan(projectedRecord)
  assert(encodeOk and encoded == "projected")
  assert(projected.evidenceUrl == projectedRecord.evidenceUrl)
  assert(projected.evidenceHash == projectedRecord.evidenceHash)
  assert(projected.evidenceCaptureId == nil)

  local captureId = "2-3-123456789012346"
  local record = {
    playerName = "Durable boundary",
    evidenceCaptureId = captureId,
  }
  nextResult = {
    ok = true,
    data = {
      evidenceUrl = "https://panel.invalid/evidence/durable",
      evidenceHash = "${"b".repeat(64)}",
      screenshotReady = true,
    },
  }
  persistOk = false
  calls = {}
  assert(not OFFLINE_STATE.resolveCachedEvidence(record))
  assert(record.evidenceCaptureId == captureId)
  assert(record.evidenceUrl == nil and record.evidenceHash == nil)
  assert(table.concat(calls, ",") == "connected,upload:" .. captureId .. ",persist")

  persistOk = true
  calls = {}
  assert(OFFLINE_STATE.resolveCachedEvidence(record))
  assert(record.evidenceCaptureId == nil)
  assert(record.evidenceUrl == nextResult.data.evidenceUrl)
  assert(record.evidenceHash == nextResult.data.evidenceHash)
  assert(table.concat(calls, ",") ==
    "connected,upload:" .. captureId .. ",persist,delete:" .. captureId)

  local clearId = "3-4-123456789012347"
  local clearRecord = {
    playerName = "Clear boundary",
    evidenceCaptureId = clearId,
  }
  persistOk = false
  calls = {}
  assert(not OFFLINE_STATE.clearEvidenceReference(clearRecord, clearId, "test"))
  assert(clearRecord.evidenceCaptureId == clearId)
  assert(table.concat(calls, ",") == "persist")

  persistOk = true
  calls = {}
  assert(OFFLINE_STATE.clearEvidenceReference(clearRecord, clearId, "test"))
  assert(clearRecord.evidenceCaptureId == nil)
  assert(table.concat(calls, ",") ==
    "persist,abort:" .. clearId .. ",delete:" .. clearId)

  local invalidMediaId = "4-5-123456789012348"
  local invalidMediaRecord = {
    playerName = "Invalid media",
    evidenceCaptureId = invalidMediaId,
  }
  nextResult = { ok = false, error = "evidence_conflict" }
  persistOk = true
  calls = {}
  assert(OFFLINE_STATE.resolveCachedEvidence(invalidMediaRecord))
  assert(invalidMediaRecord.evidenceCaptureId == nil)
  assert(table.concat(calls, ",") ==
    "connected,upload:" .. invalidMediaId .. ",persist,abort:" ..
      invalidMediaId .. ",delete:" .. invalidMediaId)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(cachedEvidenceVm, to_luastring(cachedEvidenceVector)),
  lua.LUA_OK,
  "cached-evidence durable-boundary vector must compile",
);
const cachedEvidenceStatus = lua.lua_pcall(cachedEvidenceVm, 0, 1, 0);
const cachedEvidenceError = cachedEvidenceStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(cachedEvidenceVm, -1));
assert.equal(
  cachedEvidenceStatus,
  lua.LUA_OK,
  `cached-evidence durable-boundary vector must run: ${cachedEvidenceError}`,
);
assert.equal(lua.lua_toboolean(cachedEvidenceVm, -1), true);
lua.lua_close(cachedEvidenceVm);

assert.ok(
  banPipeline.indexOf("local banIsolation = placePlayerInSoloSession(src, BAN_SOLO_BUCKET_BASE, 'ban', 300)")
    < banPipeline.indexOf("local evidence = requestBanEvidence(src, banRecord, captureId)"),
  "ban target must enter its solo routing bucket before evidence collection",
);
assert.doesNotMatch(
  banPipeline,
  /restorePlayerFromSoloSession\(src, banIsolation\)/,
  "an accepted local ban signal must fail closed and must never be restored after an ingress failure",
);
assert.match(banPipeline, /local connectionEpoch = WailsSessionSecurityPrivate\.ensureConnectionEpoch\(src\)/);
assert.match(banPipeline, /existingOperation\.superseded = true/);
assert.match(banPipeline, /WailsSessionSecurityPrivate\.connectionEpochs\[src\] == connectionEpoch/);
assert.match(
  banPipeline,
  /banRecord\.evidenceCaptureId = captureId[\s\S]*OFFLINE_STATE\.persistSpool\(banRecord\)[\s\S]*local evidence = requestBanEvidence\(src, banRecord, captureId\)[\s\S]*if operation\.superseded then/,
  "the capture id must enter the A/B ban spool before offline-capable client collection starts",
);
assert.match(
  banPipeline,
  /queueOfflineBan\(banRecord\)[\s\S]*OFFLINE_STATE\.claimRecord\(banRecord, operation\)[\s\S]*requestBanEvidence\(src, banRecord, captureId\)/,
  "a live worker must own the durable record before any capture await lets reconnect flush run",
);
assert.match(
  banPipeline,
  /CreateThread\(function\(\)[\s\S]*Citizen\.Await\(banPromise\)[\s\S]*releaseRecord\(\)[\s\S]*end\)/,
  "the immediate-ban worker must retain record ownership until its asynchronous ACK settles",
);
assert.match(
  banPipeline,
  /local evidence = requestBanEvidence\(src, banRecord, captureId\)[\s\S]*if not enforcedImmediately then[\s\S]*releaseRecord\(\)[\s\S]*CreateThread\(function\(\)[\s\S]*flushOfflineBanQueue\(\)[\s\S]*dropForDetection\(banRecord\.detectionType, 'ban'\)/,
  "normal bans must drop immediately after the local capture boundary and replay remotely in the background",
);
assert.match(
  offlineBanReplayBlock,
  /OFFLINE_STATE\.resolveCachedEvidence\(record\)[\s\S]*OFFLINE_STATE\.encodeIngressBan\(record\)[\s\S]*wailsReportBan/,
  "background replay must attach cached evidence and strip local fields before reporting the ban",
);
assert.match(
  blockBetween(
    server,
    "local function requestBanEvidence(src, banRecord, captureId)",
    "local function reportAndBanPlayer",
  ),
  /playerName = banRecord\.playerName,[\s\S]*playerLicense = banRecord\.playerLicense/,
  "evidence identity must be frozen from the durable ban record, never re-read after source reuse",
);
assert.match(
  evidenceUploadHandler,
  /playerName = capture\.playerName,[\s\S]*playerLicense = capture\.playerLicense/,
);
assert.match(
  evidenceUploadHandler,
  /cached == true[\s\S]*cachedCaptureId == capture\.captureId[\s\S]*capture\.promise:resolve\(\{[\s\S]*cached = true/,
  "client finalize must accept only a matching durable-local cache receipt",
);
assert.doesNotMatch(
  evidenceUploadHandler,
  /evidenceUrl = resultData|resultData\.evidenceUrl/,
  "client finalize no longer owns remote evidence URL creation",
);
assert.match(
  banPipeline,
  /local evidence = requestBanEvidence\(src, banRecord, captureId\)[\s\S]*if operation\.superseded then/,
  "disconnecting while optional evidence is pending must not veto an already-accepted ban record",
);
assert.doesNotMatch(
  banPipeline,
  /requestBanEvidence\(src, banRecord, captureId\)\s*\n\s*if not sameConnection\(\) then return end/,
);
assert.match(
  banPipeline,
  /if operation\.superseded then[\s\S]*releaseRecord\(\)[\s\S]*return[\s\S]*if not enforcedImmediately then[\s\S]*local shouldDrop = markTerminal\(\)[\s\S]*releaseRecord\(\)[\s\S]*flushOfflineBanQueue\(\)[\s\S]*if shouldDrop then dropForDetection/,
  "normal enforcement must depend on durable local state, not on remote evidence or Panel latency",
);
assert.match(
  banPipeline,
  /for attempt = 1, WailsSessionSecurityPrivate\.maxEvidenceCaptureAttempts do[\s\S]*local retryable = type\(evidence\) == 'table' and evidence\.retryable == true[\s\S]*attempt >= WailsSessionSecurityPrivate\.maxEvidenceCaptureAttempts[\s\S]*not sameConnection\(\)/,
  "gameplay evidence stays bounded to the single confirmed five-second attempt",
);
assert.doesNotMatch(
  banPipeline,
  /if not sameConnection\(\) then return end\s*\n\s*local result = callIngress\(/,
);
assert.doesNotMatch(
  banPipeline,
  /if not enforcedImmediately then[\s\S]*OFFLINE_STATE\.resolveCachedEvidence\(banRecord\)/,
  "the live player must not wait for remote evidence processing after the recorder stops",
);
assert.match(banPipeline, /queueOfflineBan\(banRecord\)[\s\S]*?if markTerminal\(\) then[\s\S]*?dropForDetection/);
// A ban that could not be staged names its detection type in the console without DevMode; the
// reason stays off the console like everywhere else.
assert.match(
  banPipeline,
  /if not staged or not banRecord then\s*\n\s*logPlayerWarn\(src, \('ban could not be saved, player kicked instead: type=%s'\):format\(tostring\(detectionType\)\)\)/,
);
// Regression (2026-07-24, user-reported): the FXServer console log() lines used to print the full
// reason - the Panel (already gated to admins via serializeBan) is now the ONLY place the full
// reason is shown anywhere, not the operator console either. Locking in detectionType there too.
assert.match(
  banPipeline,
  /log\(\('\^1BANNED \(offline, queued\)\^7 %s \^8\|\^7 %s \^8\|\^7 BAN-ID: %s'\):format\(\s*playerName,\s*banRecord\.detectionType,\s*banRecord\.banId\s*\)\)/,
);
// A successful ban prints exactly one console line, in one format, whichever enforcement route it
// took - the durable-spool steps behind it are implementation detail and stay on logDev. Only the
// offline variant above keeps a marker, because there the Panel row genuinely does not exist yet.
assert.equal(
  banPipeline.match(/\^1BANNED\^7 %s \^8\|\^7 %s \^8\|\^7 BAN-ID: %s/g)?.length,
  2,
  "the durable and immediate enforcement routes must log the same single BANNED line",
);
assert.doesNotMatch(banPipeline, /BANNED \(evidence queued\)|Was banned for/);
assert.doesNotMatch(
  banPipeline,
  /logOk\(\('cached ban evidence uploaded|logOk\(\('ban synced to panel/,
  "the durable spool's own progress must not reach the operator console on the success path",
);
assert.doesNotMatch(
  banPipeline,
  /:format\(playerName, reason\)/,
  "no console log() line may print the raw ban reason - detectionType only, same as the player-facing messages",
);
assert.match(banPipeline, /local enforcedImmediately = not gameplayProofEnabled/);
assert.match(banPipeline, /or detectionType == 'AntiCheatTamper'/);
assert.match(
  banPipeline,
  /if enforcedImmediately then[\s\S]*wailsReportBan\(payload, requestId\)[\s\S]*CreateThread\(function\(\)[\s\S]*end\)[\s\S]*if markTerminal\(\) then[\s\S]*dropForDetection\([\s\S]*return/,
  "evidence-disabled and guaranteed tamper bans must start their report and drop in the same tick",
);
// Offline mode (2026-07-23): a transient connectivity loss during an already-open session gets a
// grace window (enterOfflineModeOrLockGate) instead of the immediate hard lockdown
// (lockProtectionGate) - but only for genuine connectivity blips. Security/config issues must keep
// going straight to the hard lockdown, so both directions are locked in here.
assert.match(server, /local OFFLINE_STATE = \{[\s\S]*?graceMs = 120000/);
assert.match(server, /briefInterruptionThresholdMs = 1000/);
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
assert.match(offlineModeBlock, /WailsSessionSecurityPrivate\.timerReached\(now, OFFLINE_STATE\.deadline\)/);
assert.match(
  offlineModeBlock,
  /if not OFFLINE_STATE\.deadlineEnforced[\s\S]*WailsSessionSecurityPrivate\.timerReached\(now, OFFLINE_STATE\.deadline\)[\s\S]*OFFLINE_STATE\.deadlineEnforced = true[\s\S]*lockProtectionGate\(reason\)/,
);
assert.match(
  offlineModeBlock,
  /CreateThread\(function\(\)\s*\n\s*while true do\s*\n\s*Wait\(250\)[\s\S]*announceControlPlaneInterruption\(now\)[\s\S]*OFFLINE_STATE\.active[\s\S]*not OFFLINE_STATE\.deadlineEnforced[\s\S]*timerReached\(now, OFFLINE_STATE\.deadline\)[\s\S]*lockProtectionGate\('offline protection grace expired'\)/,
  "offline deadline enforcement must run independently of a blocked fetch/queue flush",
);
assert.match(
  server,
  /WailsSessionSecurityPrivate\.announceControlPlaneInterruption = function\(now\)[\s\S]*elapsed < OFFLINE_STATE\.briefInterruptionThresholdMs[\s\S]*License server connection lost/,
);
assert.match(
  server,
  /WailsSessionSecurityPrivate\.finishControlPlaneInterruption = function\(\)[\s\S]*announceControlPlaneInterruption\(now\)[\s\S]*if wasAnnounced then[\s\S]*Reconnected after[\s\S]*else[\s\S]*logDev\([\s\S]*brief license-server interruption/,
);
assert.doesNotMatch(
  offlineModeBlock,
  /connection lost Waiting for reconnection/,
  "sub-second interruptions must not print the old eager disconnect warning",
);
assert.match(
  connectBlock,
  /OFFLINE_STATE\.interruptionActive and not OFFLINE_STATE\.announced[\s\S]*logDev\('license-server socket restored during brief-interruption window'\)[\s\S]*Trying to reconnect/,
);
// Connectivity-loss triggers use the soft entry point...
for (const snippet of [
  "enterOfflineModeOrLockGate(WailsSessionSecurityPrivate.connectionLostReason())",
  "enterOfflineModeOrLockGate('license server heartbeat failed')",
]) {
  assert.ok(server.includes(snippet), `expected connectivity-loss trigger to use offline mode: ${snippet}`);
}
assert.equal(
  server.split("enterOfflineModeOrLockGate(WailsSessionSecurityPrivate.connectionLostReason())").length - 1,
  2,
  "both connection-lost call sites (heartbeat + refreshBanList) must use offline mode",
);
// A panel update (1012 close frame, unauthenticated) may only change wording. Its reason is read in
// exactly the three log sites and nowhere that decides anything.
assert.match(
  server,
  /connectionLostReason = function\(\)[\s\S]{0,300}wailsLastCloseWasPanelUpdate\(\)[\s\S]{0,200}return 'license server connection lost'/,
);
assert.equal(
  server.split("== WailsSessionSecurityPrivate.PANEL_UPDATE_REASON").length - 1
    + server.split("~= WailsSessionSecurityPrivate.PANEL_UPDATE_REASON").length - 1,
  3,
  "PANEL_UPDATE_REASON must only select log wording (announce, finish, connect)",
);
assert.match(nodeTransport, /lastCloseWasPanelUpdate = !!event && event\.code === 1012;/);
assert.match(
  nodeTransport,
  /registerPrivateExport\('wailsLastCloseWasPanelUpdate', \(\) => socket === null && lastCloseWasPanelUpdate\)/,
);
// ...security/config triggers must NOT be softened by offline mode.
for (const snippet of [
  "lockProtectionGate('server tamper: ' .. reason, true)",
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
assert.doesNotMatch(
  commandPermissionPreflight,
  /while true do\s*\n\s*end/,
  "a missing ACE permission must fail closed without pinning the FXServer scheduler in a busy loop",
);
assert.match(
  commandPermissionPreflight,
  /if not trustedIsPrincipalAceAllowed\('resource\.Wails', 'command'\) then[\s\S]*?\n\s*return\s*\n\s*end/,
  "the server chunk must stop before registering handlers/threads when the required ACE is absent",
);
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
assert.match(requiredPermissionsBlock, /wailsHasUnsafeWorkerPermission\(\)/);
assert.match(requiredPermissionsBlock, /add_unsafe_worker_permission "Wails"/);
assert.match(requiredPermissionsBlock, /wailsEnsureUnsafeWorkerPermissionConfig\(\)/);
assert.match(requiredPermissionsBlock, /repairStatus == 'worker_permission_added'/);
assert.match(requiredPermissionsBlock, /workerPermissionReadyAfterRestart = true/);
assert.match(requiredPermissionsBlock, /GetResourceState\('monitor'\) ~= 'started'/);
assert.match(requiredPermissionsBlock, /wailsRestartAfterSharedInstall\(\)/);
assert.match(requiredPermissionsBlock, /permissionRepairRestartScheduled = true/);
assert.match(requiredPermissionsBlock, /FXServer restarts automatically in 5 seconds to activate the worker permission/);
assert.match(requiredPermissionsBlock, /Protection remains closed until txAdmin completes the automatic FXServer restart/);
assert.doesNotMatch(requiredPermissionsBlock, /IsPrincipalAceAllowed|ExecuteCommand/);
assert.match(requiredPermissionsBlock, /requiredServerPermissionsReady = true/);
assert.match(requiredPermissionsBlock, /lockProtectionGate\('required server\.cfg permissions are missing', true\)/);

// When the authenticated policy disables NPC population, Wails must mirror WaveShield's OneSync
// Population prerequisite. The resource stops itself (not the entire FXServer) unless the server
// explicitly sets `onesync_population false`; an omitted Cvar therefore fails closed as `true`.
const npcPopulationRequirement = blockBetween(
  server,
  "WailsSessionSecurityPrivate.enforceNpcPopulationRequirement = function(policy)",
  "local OFFLINE_STATE = {",
);
assert.match(npcPopulationRequirement, /policy\.DisableNPCPopulation ~= true then return true/);
assert.match(npcPopulationRequirement, /GetConvar\('onesync_population', 'true'\)/);
assert.match(npcPopulationRequirement, /populationState == 'false' then return true/);
assert.match(npcPopulationRequirement, /lockProtectionGate\(reason, true\)/);
assert.match(npcPopulationRequirement, /set onesync_population false/);
assert.match(npcPopulationRequirement, /trustedPcall\(StopResource, resourceName\)/);
assert.doesNotMatch(npcPopulationRequirement, /os\.exit|StopServer/);
const policyCommit = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.commitPolicySnapshot(snapshot, broadcast)",
  "local function getCrossChannelLiveness",
);
assert.match(
  policyCommit,
  /local enforceNpcPopulationRequirement = WailsSessionSecurityPrivate\.enforceNpcPopulationRequirement[\s\S]*not enforceNpcPopulationRequirement\(snapshot\.legacyDetectionPolicy\)[\s\S]*return false/,
);
assert.ok(
  policyCommit.indexOf("enforceNpcPopulationRequirement(snapshot.legacyDetectionPolicy)")
    < policyCommit.indexOf("detectionConfig = snapshot.configuration"),
  "the OneSync Population requirement must reject a policy before it becomes live",
);

const protectionLockBlock = blockBetween(
  server,
  "local function lockProtectionGate(reason, hard)",
  "local OFFLINE_STATE = {",
);
const supportNoticeBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.supportGateRules = {",
  "AddEventHandler(Wails.internalEvent('wails:internal:result'), function(capability, requestId, resultJson)",
);
assert.match(
  protectionLockBlock,
  /if hard == true and not WailsSessionSecurityPrivate\.protectionHardLockReason then/,
);
const reportServerTamperBlock = blockBetween(
  server,
  "local function reportServerTamper(reason)",
  "local function latchPendingServerTamper(reason)",
);
assert.match(reportServerTamperBlock, /lockProtectionGate\('server tamper: ' \.\. reason, true\)/);
assert.match(
  server,
  /local function latchPendingServerTamper\(reason\)[\s\S]*lockProtectionGate\('server tamper pending report: ' \.\. reason, true\)/,
);
assert.equal(
  server.match(/WailsSessionSecurityPrivate\.protectionHardLockReason\s*=/g)?.length ?? 0,
  1,
  "a latched hard-lock reason must have no runtime clear/reset assignment",
);

const integrityVerificationBlock = blockBetween(
  server,
  "local function verifyIntegrity()",
  "WailsSessionSecurityPrivate.completeBootPreflight = function()",
);
assert.match(integrityVerificationBlock, /trustedLoadResourceFile\(resourceName, path\)/);
assert.match(integrityVerificationBlock, /wailsHashIntegrityContent\(content\)/);
assert.match(integrityVerificationBlock, /protocol = 'sha256-v1'/);
assert.match(integrityVerificationBlock, /files\[#files \+ 1\] = \{ path = path, sha256 = sha256 \}/);
assert.doesNotMatch(integrityVerificationBlock, /files\[#files \+ 1\] = \{ path = path, content = content \}/);
assert.match(integrityVerificationBlock, /verdict == 'BLACKLISTED'/);
assert.match(integrityVerificationBlock, /data\.antiCrackEnforced == true/);
assert.match(
  integrityVerificationBlock,
  /lockProtectionGate\('resource integrity mismatch confirmed by Panel', true\)/,
);
assert.match(integrityVerificationBlock, /verdict == 'ADMIN_EXEMPTED'/);
assert.doesNotMatch(
  integrityVerificationBlock,
  /NOT_APPLICABLE/,
  "a missing integrity reference is not proof and must never open the protection gate",
);
assert.match(
  integrityVerificationBlock,
  /verdict == 'UPDATE_REQUIRED'[\s\S]*data\.verified == false[\s\S]*data\.antiCrackEnforced == false[\s\S]*type\(data\.requiredVersion\) == 'string'[\s\S]*lockProtectionGate\([\s\S]*'resource update required before protection can start: ' \.\. data\.requiredVersion[\s\S]*true[\s\S]*\)[\s\S]*return false/,
);
assert.match(
  integrityVerificationBlock,
  /verdict == 'REFERENCE_MISSING'[\s\S]*data\.verified == false[\s\S]*data\.antiCrackEnforced == false[\s\S]*lockProtectionGate\('resource integrity reference is unavailable', true\)[\s\S]*return false/,
);
assert.match(integrityVerificationBlock, /WailsSessionSecurityPrivate\.integrityAccepted = true/);
assert.match(
  integrityVerificationBlock,
  /WailsSessionSecurityPrivate\.resyncAfterControlPlaneFault\(\s*'resource integrity verdict was malformed'\s*\)/,
);

// Run the exact production verdict parser in Lua. This protects the negative capability of the
// integrity protocol: retired/unknown verdict names and incomplete new verdicts must not inherit
// the old NOT_APPLICABLE acceptance path, while the two explicit availability verdicts close the
// gate without falsely turning into an anti-crack blacklist.
const integrityVerdictVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(integrityVerdictVm);
const integrityVerdictVector = `
  local currentResult = nil
  local hardLockReason = nil
  local offlineReason = nil
  local resyncReason = nil
  local gateOpen = true
  local resourceName = "Wails"
  local WAILS_VERSION = "0.2.1"
  local INTEGRITY_CHECK_FILES = { "fxmanifest.lua" }
  local trustedPcall = pcall
  local json = {
    encode = function() return "{}" end,
  }
  local WailsSessionSecurityPrivate = {
    integrityAccepted = true,
  }
  function WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(reason)
    resyncReason = reason
    gateOpen = false
  end
  local function trustedLoadResourceFile() return "trusted-resource-content" end
  local function ingress()
    return {
      wailsHashIntegrityContent = function()
        return string.rep("a", 64)
      end,
      wailsReportIntegrity = function() end,
    }
  end
  local function callIngress() return currentResult end
  local function logDev() end
  local function lockProtectionGate(reason, hard)
    gateOpen = false
    if hard == true then hardLockReason = reason end
  end
  local function enterOfflineModeOrLockGate(reason)
    gateOpen = false
    offlineReason = reason
  end
  ${integrityVerificationBlock}

  local function reset(result)
    currentResult = result
    hardLockReason = nil
    offlineReason = nil
    resyncReason = nil
    gateOpen = true
    WailsSessionSecurityPrivate.integrityAccepted = true
  end

  reset({
    ok = true,
    data = {
      integrityVerdict = "NOT_APPLICABLE",
      verified = false,
      antiCrackEnforced = false,
    },
  })
  assert(not verifyIntegrity())
  assert(WailsSessionSecurityPrivate.integrityAccepted == false)
  assert(gateOpen == false)
  assert(hardLockReason == nil and offlineReason == nil)
  assert(resyncReason == "resource integrity verdict was malformed")

  reset({
    ok = true,
    data = {
      integrityVerdict = "UPDATE_REQUIRED",
      verified = false,
      antiCrackEnforced = false,
      requiredVersion = "0.2.2",
    },
  })
  assert(not verifyIntegrity())
  assert(WailsSessionSecurityPrivate.integrityAccepted == false)
  assert(gateOpen == false)
  assert(hardLockReason == "resource update required before protection can start: 0.2.2")
  assert(offlineReason == nil and resyncReason == nil)

  reset({
    ok = true,
    data = {
      integrityVerdict = "REFERENCE_MISSING",
      verified = false,
      antiCrackEnforced = false,
    },
  })
  assert(not verifyIntegrity())
  assert(WailsSessionSecurityPrivate.integrityAccepted == false)
  assert(gateOpen == false)
  assert(hardLockReason == "resource integrity reference is unavailable")
  assert(offlineReason == nil and resyncReason == nil)

  -- A structurally incomplete UPDATE_REQUIRED verdict is not allowed to select a softer branch.
  reset({
    ok = true,
    data = {
      integrityVerdict = "UPDATE_REQUIRED",
      verified = false,
      antiCrackEnforced = false,
    },
  })
  assert(not verifyIntegrity())
  assert(WailsSessionSecurityPrivate.integrityAccepted == false)
  assert(gateOpen == false)
  assert(hardLockReason == nil and offlineReason == nil)
  assert(resyncReason == "resource integrity verdict was malformed")

  reset({
    ok = true,
    data = {
      integrityVerdict = "VERIFIED",
      verified = true,
      antiCrackEnforced = false,
    },
  })
  assert(verifyIntegrity())
  assert(WailsSessionSecurityPrivate.integrityAccepted == true)
  assert(gateOpen == true)
  assert(hardLockReason == nil and offlineReason == nil and resyncReason == nil)

  reset({
    ok = true,
    data = {
      integrityVerdict = "ADMIN_EXEMPTED",
      verified = false,
      antiCrackEnforced = false,
    },
  })
  assert(verifyIntegrity())
  assert(WailsSessionSecurityPrivate.integrityAccepted == true)
  assert(gateOpen == true)
  assert(hardLockReason == nil and offlineReason == nil and resyncReason == nil)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(integrityVerdictVm, to_luastring(integrityVerdictVector)),
  lua.LUA_OK,
  "production integrity-verdict vector must compile",
);
const integrityVerdictStatus = lua.lua_pcall(integrityVerdictVm, 0, 1, 0);
const integrityVerdictError = integrityVerdictStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(integrityVerdictVm, -1));
assert.equal(
  integrityVerdictStatus,
  lua.LUA_OK,
  `production integrity-verdict vector must run: ${integrityVerdictError}`,
);
assert.equal(lua.lua_toboolean(integrityVerdictVm, -1), true);
lua.lua_close(integrityVerdictVm);

const controlPlaneResyncBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.resyncAfterControlPlaneFault = function(reason)",
  "CreateThread(function()\n    while true do\n        Wait(250)",
);
assert.match(controlPlaneResyncBlock, /controlPlaneResyncGeneration \+ 1/);
assert.match(controlPlaneResyncBlock, /authConfigurationReady = false/);
assert.match(controlPlaneResyncBlock, /integrityAccepted = false/);
assert.match(controlPlaneResyncBlock, /bootPreflightComplete = false/);
assert.match(controlPlaneResyncBlock, /bootPreflightGeneration = nil/);
assert.match(controlPlaneResyncBlock, /wailsDisconnect\('control_plane_resync'\)/);
assert.match(controlPlaneResyncBlock, /lockProtectionGate\(reason or 'authenticated control-plane update was malformed', true\)/);
assert.doesNotMatch(
  controlPlaneResyncBlock,
  /enterOfflineModeOrLockGate/,
  "an authenticated malformed control-plane message must close protection immediately, without offline grace",
);
const bootPreflightBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.completeBootPreflight = function()",
  "function WailsSessionSecurityPrivate.banRefreshAuthorityLost(",
);
assert.match(server, /bootPreflightGeneration = nil/);
assert.ok(
  bootPreflightBlock.indexOf("not WailsSessionSecurityPrivate.authConfigurationReady")
    < bootPreflightBlock.indexOf("if WailsSessionSecurityPrivate.bootPreflightComplete"),
  "a reconnect cannot reuse completed boot preflight before its fresh auth config is validated",
);
assert.match(bootPreflightBlock, /local updateScheduled, updateCheckComplete = checkForUpdate\(\)/);
assert.match(bootPreflightBlock, /if not verifyIntegrity\(\) then return false end/);
assert.match(
  bootPreflightBlock,
  /local preflightGeneration = WailsSessionSecurityPrivate\.controlPlaneResyncGeneration/,
);
assert.match(
  bootPreflightBlock,
  /bootPreflightComplete\s*\n\s*and WailsSessionSecurityPrivate\.bootPreflightGeneration == preflightGeneration/,
);
const verifyIntegrityPosition = bootPreflightBlock.indexOf("if not verifyIntegrity() then return false end");
const generationFencePosition = bootPreflightBlock.indexOf(
  "WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= preflightGeneration",
);
const preflightCommitPosition = bootPreflightBlock.indexOf(
  "WailsSessionSecurityPrivate.bootPreflightComplete = true",
);
assert.ok(
  verifyIntegrityPosition !== -1
    && generationFencePosition > verifyIntegrityPosition
    && preflightCommitPosition > generationFencePosition,
  "a yielded integrity check may commit boot readiness only after rechecking its captured control-plane generation",
);
assert.match(
  bootPreflightBlock,
  /bootPreflightComplete = true\s*\n\s*WailsSessionSecurityPrivate\.bootPreflightGeneration = preflightGeneration/,
);
assert.match(nodeTransport, /registerPrivateExport\('wailsDisconnect'/);
assert.match(
  ingressHandlers,
  /integrityVerdict: antiCrackEnforced \? "BLACKLISTED" : "ADMIN_EXEMPTED"/,
);
assert.match(ingressHandlers, /"REFERENCE_MISSING" \| "UPDATE_REQUIRED"/);
assert.match(ingressHandlers, /integrityVerdict: verdict/);
assert.match(ingressHandlers, /integrityVerdict: "VERIFIED"/);
const ingressIntegrityHandlerBlock = blockBetween(
  ingressHandlers,
  "export async function handleReportIntegrity",
  "const nativeWatchChangeSchema",
);
// One lean release listing (metadata + bundle id only, never bundle contents) decides both "is this
// a known release?" and the single accepted reference; the one reference bundle is read by id
// afterwards. Loading `bundle.files` for every release made each report grow with the history.
assert.match(
  ingressIntegrityHandlerBlock,
  /const versions = await db\.version\.findMany\(\{\s*select: \{[^}]*bundle: \{ select: \{ id: true, signature: true \} \}/,
);
assert.doesNotMatch(
  ingressIntegrityHandlerBlock,
  /findMany\(\{\s*include: \{ bundle: true \}/,
  "the release listing must not load every bundle's contents",
);
assert.match(
  ingressIntegrityHandlerBlock,
  /const latestReference = latestWailsVersion\(\s*versions\.filter\(\(candidate\) => candidate\.isActive && candidate\.bundle\)\s*\)/,
);
assert.match(
  ingressIntegrityHandlerBlock,
  /if \(!latestReference\) \{[\s\S]*"REFERENCE_MISSING"/,
);
const ingressReferenceDigestLoader = blockBetween(
  ingressHandlers,
  "async function loadReferenceDigests(",
  "export async function handleReportIntegrity",
);
assert.match(
  ingressIntegrityHandlerBlock,
  /loadReferenceDigests\(\s*latestReference\.id,\s*latestReference\.bundle\?\.signature,?\s*\)[\s\S]*if \(!referenceDigests\) \{[\s\S]*"REFERENCE_MISSING"/,
  "the reference is read for the server-selected current release only",
);
assert.match(
  ingressReferenceDigestLoader,
  /db\.version\.findUnique\(\{\s*where: \{ id: releaseId \},\s*select: \{ bundle: \{ select: \{ files: true, signature: true \} \} \}/,
  "a cache miss reads exactly one bundle by id",
);
assert.match(
  ingressReferenceDigestLoader,
  /createHash\("sha256"\)\.update\(Buffer\.from\(file\.contentBase64, "base64"\)\)\.digest\("hex"\)/,
  "the expected digest is the sha256 of the decoded reference bytes",
);
assert.match(
  ingressReferenceDigestLoader,
  /const probedKey = probedSignature \? `\$\{releaseId\}:\$\{probedSignature\}` : null;/,
  "the cache is keyed on release and signature, so a different bundle can never inherit digests",
);
assert.match(
  ingressReferenceDigestLoader,
  /typeof signature === "string" && signature\.length > 0/,
  "a reference without a signature is never cached",
);
assert.match(
  ingressIntegrityHandlerBlock,
  /if \(!version\) \{[\s\S]*blacklistUnlessDevMode\([\s\S]*unknown version/,
);
assert.match(
  ingressIntegrityHandlerBlock,
  /if \(version\.version !== latestReference\.version\) \{[\s\S]*"UPDATE_REQUIRED"[\s\S]*latestReference\.version/,
);
assert.match(
  ingressIntegrityHandlerBlock,
  /compareWailsVersions\(latestReference\.version, "0\.2\.0"\)[\s\S]*TRANSPORT_V2_REQUIRED_INTEGRITY_PATHS/,
);
assert.match(
  ingressIntegrityHandlerBlock,
  /const expectedSha256 = referenceDigests\.get\(path\);[\s\S]*expectedSha256 === undefined/,
);
assert.doesNotMatch(
  ingressIntegrityHandlerBlock,
  /compareWailsVersions\(parsed\.data\.version, "0\.2\.0"\)/,
  "a client-selected legacy version must not choose a weaker integrity allow-list",
);
assert.match(
  ingressWs,
  /if \(antiCrackEnforced\) \{[\s\S]*ws\.close\(1008, "anti_crack_violation"\)/,
);
// A ban that lands while offline is staged first, may finish its optional local capture without a
// socket, and is then enforced locally instead of being silently dropped or kicked-with-no-record.
const offlineBanBlock = blockBetween(
  banPipeline,
  "if not ingress():wailsIsConnected() then",
  "if enforcedImmediately then",
);
assert.match(
  banPipeline,
  /queueOfflineBan\(banRecord\)[\s\S]*WailsSessionSecurityPrivate\.cacheBannedIdentifier\(\s*id,\s*\{ category = banRecord\.detectionType, banId = banRecord\.banId \}\s*\)[\s\S]*requestBanEvidence\(src, banRecord, captureId\)[\s\S]*if not ingress\(\):wailsIsConnected\(\) then/,
);
assert.ok(
  banPipeline.indexOf("staged, banRecord = queueOfflineBan(banRecord)")
    < banPipeline.indexOf(
      "if not ingress():wailsIsConnected() then",
    ),
  "the complete basis ban must be durably staged before the offline branch can ACK or drop",
);
assert.match(
  offlineBanBlock,
  /dropForDetection\(banRecord\.detectionType, 'ban'\)/,
);
assert.match(banPipeline, /local configuredBanMessage = type\(Wails\.RuntimeSettings\.BanMessage\) == 'string'/);
assert.match(banPipeline, /DropPlayer\(src, dropMessage or \(configuredBanMessage \.\. '\\nReason: ' \.\. tostring\(currentDetectionType\)\)\)/);
assert.ok(
  !/if dropIfOffline then/.test(offlineBanBlock),
  "offline enforcement must be unconditional, not gated behind dropIfOffline (that flag only matters once ingress is reachable)",
);
// Reconnect must publish the pending-ban overlay, finish the queue flush, and only then reopen
// admission. A connected WebSocket plus a stale pre-flush snapshot is not a confirmed recovery.
const refreshBanListSuccessTail = blockBetween(server, "local authoritativeSet = set", "return true");
assert.match(refreshBanListSuccessTail, /openProtectionGate\(\)/);
assert.match(refreshBanListSuccessTail, /flushOfflineBanQueue\(\)/);
assert.ok(
  refreshBanListSuccessTail.indexOf("flushOfflineBanQueue()") < refreshBanListSuccessTail.indexOf("openProtectionGate()"),
  "queued offline bans must finish persisting before admission reopens",
);
assert.match(
  server,
  /OFFLINE_STATE\.mergeReconciliationOverlay\(mergedSet, authoritativeSet\)[\s\S]*bannedIdentifiers = mergedSet/,
);
assert.ok(
  refreshBanListSuccessTail.indexOf("flushOfflineBanQueue()")
    < refreshBanListSuccessTail.indexOf(
      "OFFLINE_STATE.mergeReconciliationOverlay(mergedSet, authoritativeSet)",
    ),
  "the staged overlay must be rebuilt only after the queue flush has updated its durable state",
);
assert.doesNotMatch(
  refreshBanListSuccessTail,
  /OFFLINE_STATE\.mergeReconciliationOverlay\(bannedIdentifiers,/,
  "reconciliation must not mutate the published ban cache before the final generation fence",
);

// ---------------------------------------------------------------------------
// One player's identifier list is a contract across three places, and they were not equal.
//
// server.lua admitted up to 64 while the panel's schemas accepted 32, so a player whose client
// reports enough hardware tokens (up to 8 account identifiers + one hwid per token + 3 client
// fingerprints, so anything past 21 tokens) joined normally and then failed EVERY payload about
// themselves with invalid_body - the reported symptom. That is not cosmetic: handleBan is rejected
// the same way, so the ban never reaches the panel while server.lua still enforces it locally
// through a reconciliation overlay that clears only when an authoritative snapshot contains the
// identifier. It never does, unbanning in the panel cannot help because there is no ban there, and
// the spool survives restarts. The player is locked out permanently.
//
// So the numbers are checked against each other rather than each being pinned to a literal.
// ---------------------------------------------------------------------------
{
  const resourceLimit = Number(
    /WailsSessionSecurityPrivate\.MAX_PLAYER_IDENTIFIERS = (\d+)/.exec(server)?.[1],
  );
  assert.ok(resourceLimit > 0, "server.lua must declare MAX_PLAYER_IDENTIFIERS");

  // Admission and the produced list must both use it, never a second literal.
  assert.match(
    server,
    /#identifiers > WailsSessionSecurityPrivate\.MAX_PLAYER_IDENTIFIERS/,
    "admission must reject exactly the list length the wire accepts",
  );
  assert.match(
    server,
    /if #identifiers >= WailsSessionSecurityPrivate\.MAX_PLAYER_IDENTIFIERS then break end/,
    "GetPlayerSecurityIdentifiers must cap the list it produces",
  );
  // Hardware tokens are the numerous, least identifying entries, so they are the ones that get
  // truncated - never the license the ban is keyed on. Sorted, so the same player yields the same
  // set every session and an offline replay of one ban cannot become a ban_id_conflict.
  assert.match(
    server,
    /table\.sort\(tokenIdentifiers\)\s*\n\s*for index = 1, #tokenIdentifiers do/,
    "hardware tokens must be the truncated tail, in a stable order",
  );

  const handlersPath = path.join(ROOT, "Panel/apps/ingress-api/src/handlers.ts");
  if (fs.existsSync(handlersPath)) {
    const handlers = fs.readFileSync(handlersPath, "utf8");
    const panelLimit = Number(
      /const MAX_PLAYER_IDENTIFIERS = (\d+);/.exec(handlers)?.[1],
    );
    assert.equal(
      panelLimit,
      resourceLimit,
      `the panel accepts ${panelLimit} identifiers per player while the resource produces and `
        + `admits up to ${resourceLimit} - every payload about a player in between is rejected `
        + "with invalid_body, including their ban",
    );
    assert.equal(
      (handlers.match(/identifierSchema\)\.min\(1\)\.max\(MAX_PLAYER_IDENTIFIERS\)/g) || []).length,
      3,
      "playerUpsertSchema.identifiers, reportBanSchema.identifiers and .banIdentifiers must all "
        + "use the shared constant",
    );
    assert.doesNotMatch(
      handlers,
      /identifierSchema\)\.min\(1\)\.max\(\d+\)/,
      "no identifier array may carry its own literal cap",
    );
  }
}

assert.match(server, /OFFLINE_STATE\.markRecordUploaded = function\(record\)/);
assert.match(
  server,
  /OFFLINE_STATE\.reconcileIdentifiers\[value\] = \{\s*cacheEntry = cacheEntry,\s*pending = true,\s*startedAt = GetGameTimer\(\),\s*\}/,
);
assert.match(
  server,
  /overlay\.pending = false\s*\n\s*overlay\.expiresAt = expiresAt/,
);
assert.match(
  server,
  /elseif overlay\.pending ~= true[\s\S]*timerReached\(GetGameTimer\(\), overlay\.expiresAt\)/,
);
assert.match(
  refreshBanListSuccessTail,
  /local queueFlushed, queueStatus = flushOfflineBanQueue\(\)[\s\S]*if not queueFlushed then[\s\S]*wailsIsConnected\(\)[\s\S]*license server connection lost during queued ban reconciliation[\s\S]*queueStatus ~= 'busy'[\s\S]*retrying on the active license session/,
);
assert.doesNotMatch(refreshBanListSuccessTail, /enterOfflineModeOrLockGate\('queued ban reconciliation failed'\)/);
assert.match(server, /enterOfflineModeOrLockGate\('ban list refresh failed'\)/);
const admissionReadiness = blockBetween(
  server,
  "WailsSessionSecurityPrivate.isProtectionReadyForAdmission = function(requireOpenGate)",
  "local function openProtectionGate()",
);
assert.match(admissionReadiness, /or not banListLoaded/);
assert.match(
  admissionReadiness,
  /\(OFFLINE_STATE\.active or #OFFLINE_STATE\.pendingBans ~= 0\)\s*and not WailsSessionSecurityPrivate\.localBanAdmissionWindow\(\)/,
  "pending reconciliation closes admission unless it is only a locally accepted ban",
);
const localBanWindow = blockBetween(
  server,
  "WailsSessionSecurityPrivate.localBanAdmissionWindow = function()",
  "local function openProtectionGate()",
);
for (const guard of ["localBanOnly ~= true", "interruptionActive", "faultLatched", "queueOverflowed", "spoolHealthy ~= true"]) {
  assert.ok(localBanWindow.includes(guard), `local ban admission window must stay closed on ${guard}`);
}
assert.match(localBanWindow, /timerReached\(GetGameTimer\(\), OFFLINE_STATE\.deadline\)/, "the window ends at the grace deadline");
assert.match(
  server.slice(server.indexOf("local function queueOfflineBan(record)"), server.indexOf("WailsSessionSecurityPrivate.PANEL_UPDATE_REASON = 'panel update in progress'")),
  /OFFLINE_STATE\.localBanOnly = true/,
  "only queueOfflineBan opens the local-ban-only window",
);
assert.equal(
  (server.match(/OFFLINE_STATE\.localBanOnly = true/g) || []).length,
  1,
  "no other path may mark the offline state as local-ban-only",
);
assert.match(
  blockBetween(server, "local function enterOfflineModeOrLockGate(reason)", "WailsSessionSecurityPrivate.resyncAfterControlPlaneFault"),
  /OFFLINE_STATE\.localBanOnly = false/,
  "a connection loss ends the local-ban-only window",
);
assert.match(admissionReadiness, /or not WailsSessionSecurityPrivate\.authConfigurationReady/);
assert.match(admissionReadiness, /or not WailsSessionSecurityPrivate\.integrityAccepted/);
assert.match(admissionReadiness, /or not WailsSessionSecurityPrivate\.bootPreflightComplete/);
assert.match(admissionReadiness, /or WailsSessionSecurityPrivate\.protectionHardLockReason/);
assert.match(admissionReadiness, /or WailsSessionSecurityPrivate\.fxServerDetectionProtectionsReady ~= true/);
assert.match(admissionReadiness, /or WailsSessionSecurityPrivate\.fxServerDetectionProtectionRetryScheduled/);
assert.match(server, /WailsSessionSecurityPrivate\.openProtectionGate = openProtectionGate/);
assert.equal(
  server.split("WailsSessionSecurityPrivate.isProtectionReadyForAdmission(true)").length - 1,
  3,
  "playerConnecting, playerJoining and requestInit must share the complete readiness predicate",
);
const offlineQueueBlock = blockBetween(
  server,
  "local function queueOfflineBan(record)",
  "WailsSessionSecurityPrivate.PANEL_UPDATE_REASON = 'panel update in progress'",
);
assert.match(offlineQueueBlock, /OFFLINE_STATE\.cacheRecordForReconciliation\(record\)/);
assert.match(offlineQueueBlock, /lockProtectionGate\('offline ban queue capacity exceeded'\)/);
assert.doesNotMatch(
  offlineQueueBlock,
  /table\.remove\(OFFLINE_STATE\.pendingBans, 1\)/,
  "queue pressure must fail closed instead of evicting an unpersisted ban",
);
assert.match(offlineQueueBlock, /failed to encode queued offline ban, keeping it queued/);
assert.match(
  offlineQueueBlock,
  /if not allResolved[\s\S]*return false, 'failed'[\s\S]*if #OFFLINE_STATE\.pendingBans ~= 0 then[\s\S]*return false, 'busy'[\s\S]*return true/,
);
assert.match(server, /spoolPath = 'stuff\/server\/\.offline-ban-spool\.json'/);
assert.match(
  server,
  /spoolPaths = \{\s*'stuff\/server\/\.offline-ban-spool\.a\.json',\s*'stuff\/server\/\.offline-ban-spool\.b\.json',\s*\}/,
);
assert.match(server, /faultPath = 'stuff\/server\/\.offline-ban-spool\.fault'/);
assert.match(server, /OFFLINE_STATE\.persistSpool = function\(atRiskRecord\)/);
assert.match(server, /OFFLINE_STATE\.loadSpool = function\(\)/);
assert.match(
  server,
  /pcall\(\s*trustedSaveResourceFile,\s*resourceName,\s*OFFLINE_STATE\.spoolPaths\[targetSlot\],\s*snapshotPayload,\s*-1\s*\)/,
);
assert.match(
  server,
  /pcall\(\s*trustedLoadResourceFile,\s*resourceName,\s*OFFLINE_STATE\.spoolPaths\[targetSlot\]\s*\)/,
);
assert.match(server, /verifiedPayload ~= snapshotPayload/);
assert.match(server, /verifiedGeneration ~= generation/);
assert.match(server, /verifiedState ~= statePayload/);
assert.match(
  server,
  /envelope\.checksum ~= OFFLINE_STATE\.spoolChecksum\(envelope\.state\)/,
);
assert.match(
  server,
  /for slot, path in ipairs\(OFFLINE_STATE\.spoolPaths\) do[\s\S]*candidate\.generation > selected\.generation/,
);
assert.match(
  server,
  /pcall\(\s*trustedSaveResourceFile,\s*resourceName,\s*OFFLINE_STATE\.faultPath,\s*marker,\s*-1\s*\)/,
);
assert.match(
  server,
  /pcall\(\s*trustedLoadResourceFile,\s*resourceName,\s*OFFLINE_STATE\.faultPath\s*\)/,
);
const persistSpoolBlock = blockBetween(
  server,
  "OFFLINE_STATE.persistSpool = function(atRiskRecord)",
  "OFFLINE_STATE.loadSpool = function()",
);
assert.doesNotMatch(
  persistSpoolBlock,
  /OFFLINE_STATE\.spoolPath(?!s)/,
  "new snapshots must alternate between verified A/B slots; the legacy path is read-only migration input",
);
assert.match(
  persistSpoolBlock,
  /offline ban spool could not be encoded',\s*\n\s*atRiskRecord/,
  "an encode failure must preserve the exact record whose queue mutation was not made durable",
);
assert.match(
  persistSpoolBlock,
  /offline ban spool could not be persisted',\s*\n\s*atRiskRecord/,
  "a SaveResourceFile failure must preserve the exact record whose queue mutation was not made durable",
);
assert.match(server, /if not OFFLINE_STATE\.loadSpool\(\) then/);
assert.match(server, /if not OFFLINE_STATE\.spoolHealthy then/);
assert.match(
  offlineQueueBlock,
  /OFFLINE_STATE\.queueOverflowed = true\s*\n\s*OFFLINE_STATE\.overflowRecord = record\s*\n\s*if not OFFLINE_STATE\.persistSpool\(record\) then return false, nil end/,
);
assert.match(server, /overflowRecord = OFFLINE_STATE\.overflowRecord/);
assert.match(server, /faultRecord = OFFLINE_STATE\.faultRecord/);
assert.match(server, /OFFLINE_STATE\.latchRecordLossFault = function\(reason, record\)/);
assert.match(
  offlineQueueBlock,
  /OFFLINE_STATE\.latchRecordLossFault\(\s*'second distinct record exceeded the durable offline ban queue',\s*record\s*\)/,
);
assert.match(
  server,
  /lockProtectionGate\('offline ban persistence requires operator reconciliation', true\)/,
);
assert.match(
  offlineQueueBlock,
  /OFFLINE_STATE\.pendingBans\[#OFFLINE_STATE\.pendingBans \+ 1\] =\s*\n?\s*OFFLINE_STATE\.overflowRecord[\s\S]*OFFLINE_STATE\.queueOverflowed = false/,
  "the distinct overflow ban must be durable and promoted once a confirmed upload makes room",
);
assert.match(
  offlineQueueBlock,
  /if OFFLINE_STATE\.validBanAckData\(result, record\.banId\) then[\s\S]*OFFLINE_STATE\.removeDurableRecord\(record\)/,
  "a queued ban may leave the crash-durable spool only after ingress acknowledged it",
);
assert.ok(
  offlineQueueBlock.indexOf("if not OFFLINE_STATE.persistSpool(record) then")
    < offlineQueueBlock.indexOf("OFFLINE_STATE.markRecordUploaded(record)"),
  "the reconciliation overlay may start its bounded post-upload TTL only after the shortened spool is durable",
);
const refreshBanListBlock = blockBetween(
  server,
  "refreshBanList = function(connectionEpoch, cacheMutationRevision)",
  "WailsSessionSecurityPrivate.refreshBanListSafely = function(force)",
);
const banCacheMutationBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.cacheBannedIdentifier = function(identifier, cacheEntry)",
  "local DEV = false",
);
const internalCallbackLeaseBlock = blockBetween(
  client,
  "local internalAddEventHandler = function(eventName, callback, retirable, allowLocalNetworkEvent)",
  "local internalRegisterNUICallback",
);
assert.match(internalCallbackLeaseBlock, /local previousLease = runningThread and Trusted\.WailsCoroutines\[runningThread\]/);
assert.match(internalCallbackLeaseBlock, /Trusted\.WailsCoroutines\[runningThread\] = true/);
assert.match(internalCallbackLeaseBlock, /previousLease ~= true[\s\S]*Trusted\.WailsCoroutines\[runningThread\] = nil/);
assert.match(server, /controlPlaneConnectionEpoch = 0/);
assert.match(server, /banRefreshInFlight = false/);
assert.match(server, /banCacheMutationRevision = 0/);
assert.match(server, /banCacheAdditiveRevision = 0/);
// Adding a locally issued ban is additive and is already carried by the reconciliation overlay, so
// it must advance the additive counter, never the supersession guard. Counting it there made every
// ban supersede its own in-flight refresh and manufacture a connection loss.
assert.match(
  server,
  /WailsSessionSecurityPrivate\.cacheBannedIdentifier = function\(identifier, cacheEntry\)[\s\S]*bannedIdentifiers\[identifier\] = cacheEntry[\s\S]*banCacheAdditiveRevision \+ 1/,
);
assert.doesNotMatch(
  banCacheMutationBlock,
  /banCacheMutationRevision/,
  "an additive ban insert must not advance the refresh supersession guard",
);
assert.equal(
  [...server.matchAll(/bannedIdentifiers\[[^\]]+\]\s*=/g)].length,
  1,
  "every point mutation of the admission ban cache must advance a cache revision",
);
// A stale snapshot is a retry; only a lost socket/epoch/auth configuration is a control-plane fault.
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.banRefreshAuthorityLost\(/,
);
assert.doesNotMatch(
  refreshBanListBlock,
  /enterOfflineModeOrLockGate\('ban list refresh was superseded'\)/,
  "a superseded snapshot must not announce a license-server interruption",
);
assert.match(
  refreshBanListBlock,
  /authorityLoss == 'fault'[\s\S]*enterOfflineModeOrLockGate\('ban list refresh lost its control-plane authority'\)[\s\S]*elseif authorityLoss then[\s\S]*logDev\('ban list refresh superseded by a newer cache publication'\)/,
);
// One interval floor for every recurring caller keeps getBans inside the Panel work budget even
// while OFFLINE_STATE.active drives the 250ms recovery backoff.
assert.match(server, /banRefreshMinimumIntervalMs = 5000/);
assert.match(
  server,
  /refreshBanListSafely = function\(force\)[\s\S]*force ~= true[\s\S]*banRefreshMinimumIntervalMs[\s\S]*return false/,
);
assert.match(
  server,
  /lastBanRefreshStartedAt = startedAt[\s\S]{0,80}banRefreshInFlight = true/,
);
assert.equal(
  [...server.matchAll(/refreshBanListSafely\(true\)/g)].length,
  3,
  "only the boot load and an operator unban (console or in-game panel) may bypass the ban refresh interval floor",
);
assert.match(
  connectBlock,
  /controlPlaneConnectionEpoch =\s*\n\s*WailsSessionSecurityPrivate\.controlPlaneConnectionEpoch \+ 1/,
);
assert.ok(
  connectBlock.lastIndexOf(
    "WailsSessionSecurityPrivate.controlPlaneResyncGeneration ~= resyncGeneration",
  ) < connectBlock.indexOf(
    "WailsSessionSecurityPrivate.controlPlaneConnectionEpoch =",
  ),
  "a socket may acquire its ban-refresh epoch only after the final post-commit resync fence",
);
// The epoch/auth/socket fence and the snapshot-staleness check now live in one helper, and every
// call site in refreshBanList must route through it rather than re-deriving the comparison.
const banRefreshAuthorityBlock = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.banRefreshAuthorityLost(",
  "refreshBanList = function(connectionEpoch, cacheMutationRevision)",
);
assert.match(
  banRefreshAuthorityBlock,
  /connectionEpoch ~= WailsSessionSecurityPrivate\.controlPlaneConnectionEpoch[\s\S]*authConfigurationReady[\s\S]*requireSocket and not ingress\(\):wailsIsConnected\(\)[\s\S]*return 'fault'/,
);
assert.match(
  banRefreshAuthorityBlock,
  /cacheMutationRevision ~= WailsSessionSecurityPrivate\.banCacheMutationRevision[\s\S]*return 'stale'/,
);
assert.equal(
  [...refreshBanListBlock.matchAll(/banRefreshAuthorityLost\(/g)].length,
  4,
  "every refresh authority fence must go through the shared helper",
);
assert.doesNotMatch(
  refreshBanListBlock,
  /cacheMutationRevision ~= WailsSessionSecurityPrivate\.banCacheMutationRevision/,
);
// Validation lives in a pure helper so an unchanged snapshot can reuse the set it produced
// (test-ban-snapshot-reuse.mjs runs both paths against always-full validation).
const validateBanSnapshotBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.validateBanSnapshot = function(data)",
  "refreshBanList = function(connectionEpoch, cacheMutationRevision)",
);
assert.match(refreshBanListBlock, /snapshotOk, set, count = pcall\(WailsSessionSecurityPrivate\.validateBanSnapshot, result\.data\)/);
assert.match(validateBanSnapshotBlock, /for index, ban in pairs\(data\) do/);
assert.match(validateBanSnapshotBlock, /for identifierIndex, identifier in pairs\(ban\.identifiers\) do/);
assert.match(validateBanSnapshotBlock, /malformed ban snapshot record/);
assert.match(validateBanSnapshotBlock, /malformed ban identifier snapshot/);
assert.doesNotMatch(validateBanSnapshotBlock, /result\.|bannedIdentifiers|lastBanSnapshot/, "validation must stay pure");
assert.match(
  refreshBanListBlock,
  /resyncAfterControlPlaneFault\(\s*'malformed ban list response'\s*\)/,
);
assert.match(
  refreshBanListBlock,
  /resyncAfterControlPlaneFault\(\s*'malformed ban list snapshot'\s*\)/,
);
assert.doesNotMatch(
  refreshBanListBlock,
  /enterOfflineModeOrLockGate\('malformed ban list (?:response|snapshot)'\)/,
  "malformed authenticated snapshots must lock immediately instead of receiving connectivity grace",
);
const banFlushPosition = refreshBanListBlock.indexOf(
  "local queueFlushed, queueStatus = flushOfflineBanQueue()",
);
const banFinalFencePosition = refreshBanListBlock.lastIndexOf(
  "WailsSessionSecurityPrivate.banRefreshAuthorityLost(",
);
const banCachePublishPosition = refreshBanListBlock.indexOf("bannedIdentifiers = mergedSet");
const banGateOpenPosition = refreshBanListBlock.indexOf("openProtectionGate()");
assert.ok(
  banFlushPosition !== -1
    && banFinalFencePosition > banFlushPosition
    && banCachePublishPosition > banFinalFencePosition
    && banGateOpenPosition > banCachePublishPosition,
  "a fetched ban snapshot must stay staged through queue flush and the final socket/mutation fence",
);
const safeBanRefreshBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.refreshBanListSafely = function(force)",
  "function Wails:drawLogo()",
);
assert.match(safeBanRefreshBlock, /if WailsSessionSecurityPrivate\.banRefreshInFlight then return false end/);
assert.match(safeBanRefreshBlock, /WailsSessionSecurityPrivate\.banRefreshInFlight = true/);
assert.match(
  safeBanRefreshBlock,
  /local connectionEpoch = WailsSessionSecurityPrivate\.controlPlaneConnectionEpoch/,
);
assert.match(
  safeBanRefreshBlock,
  /local cacheMutationRevision = WailsSessionSecurityPrivate\.banCacheMutationRevision/,
);
assert.match(
  safeBanRefreshBlock,
  /pcall\(\s*refreshBanList,\s*connectionEpoch,\s*cacheMutationRevision\s*\)/,
);
assert.match(safeBanRefreshBlock, /WailsSessionSecurityPrivate\.banRefreshInFlight = false/);
assert.match(safeBanRefreshBlock, /lockProtectionGate\('ban list refresh crashed'\)/);
assert.equal(
  server.split("refreshBanList()").length - 1,
  0,
  "all refresh call sites must go through the fail-closed pcall wrapper",
);

// The first health report must follow the actual initial ban-list attempt, not a guessed timeout.
// A failed attempt still settles the barrier so banListReady=false is reported immediately rather
// than hidden. This guards the startup race that previously emitted a false failure after 5s while
// getBans was still allowed to run for up to 12s.
assert.match(server, /initialBanListRefreshSettled = false,/);
assert.match(
  safeBanRefreshBlock,
  /WailsSessionSecurityPrivate\.banRefreshInFlight = false\s+WailsSessionSecurityPrivate\.initialBanListRefreshSettled = true\s+if not refreshOk then/,
  "the initialization barrier must settle for both successful and failed refresh attempts",
);
const healthTelemetryBlock = blockBetween(
  server,
  "local HEALTH_REPORT_INTERVAL_MS = 60000",
  "math.randomseed(math.floor((os.clock() * 1000000) % 2147483647) + os.time())",
);
assert.doesNotMatch(
  healthTelemetryBlock,
  /Wait\(5000\).*first ban refresh settle/,
  "health readiness must never be inferred from a fixed startup delay",
);
assert.match(
  healthTelemetryBlock,
  /while not WailsSessionSecurityPrivate\.initialBanListRefreshSettled do\s+Wait\(250\)\s+end\s+while not sendHealthReport\(\) do/,
  "the initial health report must wait for the real ban-list attempt to complete",
);
assert.match(
  healthTelemetryBlock,
  /if not ingress\(\):wailsIsConnected\(\) then return false end[\s\S]*if not result\.ok then[\s\S]*return false\s+end\s+return true/,
  "initial health delivery must retry transport failures without swallowing a real failed check",
);

// Execute the exact ban snapshot + single-flight wrapper. The simulated yield boundaries mutate
// the committed socket epoch or append a real local ban while the snapshot is in flight. Every
// stale attempt must preserve the cache that existed at that moment; only a subsequent fresh retry
// may replace it and reopen admission.
const banRefreshVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(banRefreshVm);
const banRefreshVector = `
  local oldEntry = { category = "old-cache" }
  local bannedIdentifiers = { ["license:old"] = oldEntry }
  local banListLoaded = true
  local mode = "none"
  local ingressConnected = true
  local gateOpens = 0
  local ingressCalls = 0
  local flushCalls = 0
  local nestedRefreshResult = nil
  local offlineReasons = {}
  local hardLocks = {}
  local clock = 0
  function GetGameTimer() return clock end
  local overlayEntries = {}
  local WailsSessionSecurityPrivate = {
    controlPlaneConnectionEpoch = 1,
    banCacheMutationRevision = 0,
    banCacheAdditiveRevision = 0,
    authConfigurationReady = true,
    banRefreshInFlight = false,
    banRefreshMinimumIntervalMs = 5000,
    lastBanRefreshStartedAt = nil,
    timerElapsed = function(a, b) return a - b end,
  }
  local OFFLINE_STATE = {
    spoolHealthy = true,
    active = true,
    deadlineEnforced = true,
  }
  -- Model the production overlay: queueOfflineBan registers a locally issued ban, and every
  -- authoritative snapshot gets those rows re-applied on top. This is why an additive local ban
  -- cannot invalidate an in-flight refresh.
  function OFFLINE_STATE.mergeReconciliationOverlay(target)
    for identifier, entry in pairs(overlayEntries) do target[identifier] = entry end
  end
  local function stageLocalBan(identifier, entry)
    overlayEntries[identifier] = entry
    WailsSessionSecurityPrivate.cacheBannedIdentifier(identifier, entry)
  end
  function WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(reason)
    error("unexpected resync: " .. tostring(reason))
  end
  function WailsSessionSecurityPrivate.finishControlPlaneInterruption() end
  ${banCacheMutationBlock}

  local authoritativeSnapshot = {
    {
      id = "ban-fresh",
      detectionType = "AntiCheatTamper",
      playerLicense = "license:fresh",
      identifiers = {
        { type = "LICENSE", value = "license:fresh" },
      },
    },
  }
  local ingressClient = {
    wailsIsConnected = function() return ingressConnected end,
    wailsFetchBans = function() end,
  }
  local function ingress() return ingressClient end
  local function callIngress(callback)
    ingressCalls = ingressCalls + 1
    callback("request-" .. tostring(ingressCalls))
    if mode == "fetch-reconnect" then
      WailsSessionSecurityPrivate.controlPlaneConnectionEpoch =
        WailsSessionSecurityPrivate.controlPlaneConnectionEpoch + 1
    elseif mode == "fetch-local-ban" then
      stageLocalBan("license:local-fetch", { category = "local-fetch" })
    end
    return { ok = true, data = authoritativeSnapshot }
  end
  local function flushOfflineBanQueue()
    flushCalls = flushCalls + 1
    if mode == "flush-reconnect" then
      WailsSessionSecurityPrivate.controlPlaneConnectionEpoch =
        WailsSessionSecurityPrivate.controlPlaneConnectionEpoch + 1
    elseif mode == "flush-local-ban" then
      stageLocalBan("license:local-flush", { category = "local-flush" })
    elseif mode == "fresh-reentrant" then
      nestedRefreshResult = WailsSessionSecurityPrivate.refreshBanListSafely(true)
    end
    return true
  end
  local function enterOfflineModeOrLockGate(reason)
    offlineReasons[#offlineReasons + 1] = reason
  end
  local function lockProtectionGate(reason)
    hardLocks[#hardLocks + 1] = reason
  end
  local function openProtectionGate()
    gateOpens = gateOpens + 1
    return true
  end
  local function logDev() end
  local function logOk() end
  ${banRefreshAuthorityBlock}
  ${refreshBanListBlock}
  ${safeBanRefreshBlock}

  local function resetScenario(nextEpoch)
    oldEntry = { category = "old-cache" }
    bannedIdentifiers = { ["license:old"] = oldEntry }
    banListLoaded = true
    WailsSessionSecurityPrivate.controlPlaneConnectionEpoch = nextEpoch
    WailsSessionSecurityPrivate.banCacheMutationRevision = 0
    WailsSessionSecurityPrivate.banCacheAdditiveRevision = 0
    WailsSessionSecurityPrivate.authConfigurationReady = true
    WailsSessionSecurityPrivate.banRefreshInFlight = false
    WailsSessionSecurityPrivate.lastBanRefreshStartedAt = nil
    overlayEntries = {}
    OFFLINE_STATE.spoolHealthy = true
    OFFLINE_STATE.active = true
    OFFLINE_STATE.deadlineEnforced = true
    ingressConnected = true
    gateOpens = 0
    ingressCalls = 0
    flushCalls = 0
    nestedRefreshResult = nil
    offlineReasons = {}
    hardLocks = {}
  end
  local function assertOldCacheOnly()
    assert(bannedIdentifiers["license:old"] == oldEntry)
    assert(bannedIdentifiers["license:fresh"] == nil)
  end

  -- A replaced socket is a real control-plane fault and must still abandon the snapshot.
  resetScenario(10)
  mode = "fetch-reconnect"
  assert(not WailsSessionSecurityPrivate.refreshBanListSafely(true))
  assertOldCacheOnly()
  assert(gateOpens == 0 and flushCalls == 0)
  assert(WailsSessionSecurityPrivate.banRefreshInFlight == false)
  assert(#offlineReasons == 1)

  resetScenario(20)
  mode = "flush-reconnect"
  assert(not WailsSessionSecurityPrivate.refreshBanListSafely(true))
  assertOldCacheOnly()
  assert(gateOpens == 0 and flushCalls == 1)
  assert(#offlineReasons == 1)

  -- A local ban issued while the snapshot is in flight is additive. It must NOT abandon the
  -- refresh, must NOT announce a license-server interruption, and must survive the publish through
  -- the reconciliation overlay. Treating it as a supersession manufactured a connection loss plus a
  -- reconnect storm on every single ban.
  resetScenario(30)
  mode = "fetch-local-ban"
  assert(WailsSessionSecurityPrivate.refreshBanListSafely(true))
  assert(bannedIdentifiers["license:local-fetch"].category == "local-fetch")
  assert(bannedIdentifiers["license:fresh"].category == "AntiCheatTamper")
  assert(WailsSessionSecurityPrivate.banCacheAdditiveRevision == 1)
  assert(#offlineReasons == 0 and #hardLocks == 0)
  assert(gateOpens == 1 and flushCalls == 1)
  assert(OFFLINE_STATE.active == false)

  resetScenario(40)
  mode = "flush-local-ban"
  assert(WailsSessionSecurityPrivate.refreshBanListSafely(true))
  assert(bannedIdentifiers["license:local-flush"].category == "local-flush")
  assert(bannedIdentifiers["license:fresh"].category == "AntiCheatTamper")
  assert(WailsSessionSecurityPrivate.banCacheAdditiveRevision == 1)
  assert(#offlineReasons == 0 and #hardLocks == 0)
  assert(gateOpens == 1 and flushCalls == 1)

  -- The interval floor is what keeps OFFLINE_STATE.active from turning the 250ms recovery backoff
  -- into a getBans burst the Panel answers by closing the socket.
  resetScenario(45)
  mode = "none"
  clock = 100000
  assert(WailsSessionSecurityPrivate.refreshBanListSafely())
  local callsAfterFirst = ingressCalls
  clock = clock + 4999
  assert(not WailsSessionSecurityPrivate.refreshBanListSafely())
  assert(ingressCalls == callsAfterFirst, "a throttled refresh must not reach ingress")
  assert(#offlineReasons == 0 and #hardLocks == 0)
  assert(WailsSessionSecurityPrivate.refreshBanListSafely(true))
  assert(ingressCalls == callsAfterFirst + 1, "force must bypass the interval floor")
  clock = clock + 5000
  assert(WailsSessionSecurityPrivate.refreshBanListSafely())
  assert(ingressCalls == callsAfterFirst + 2)
  clock = 0

  resetScenario(50)
  mode = "fresh-reentrant"
  assert(WailsSessionSecurityPrivate.refreshBanListSafely(true))
  assert(nestedRefreshResult == false)
  assert(ingressCalls == 1 and flushCalls == 1)
  assert(bannedIdentifiers["license:old"] == nil)
  assert(bannedIdentifiers["license:fresh"].category == "AntiCheatTamper")
  assert(banListLoaded == true)
  assert(WailsSessionSecurityPrivate.banCacheMutationRevision == 1)
  assert(WailsSessionSecurityPrivate.banRefreshInFlight == false)
  assert(#offlineReasons == 0 and #hardLocks == 0)
  assert(OFFLINE_STATE.active == false and OFFLINE_STATE.deadlineEnforced == false)
  assert(gateOpens == 1)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(banRefreshVm, to_luastring(banRefreshVector)),
  lua.LUA_OK,
  "production ban-refresh epoch/mutation vector must compile",
);
assert.equal(
  lua.lua_pcall(banRefreshVm, 0, 1, 0),
  lua.LUA_OK,
  "production ban-refresh epoch/mutation vector must run",
);
assert.equal(lua.lua_toboolean(banRefreshVm, -1), true);
lua.lua_close(banRefreshVm);

// The bootstrap retry window is 500s (owner's call), not the original 60s/30s: a healthy join on
// a content-heavy server was measuring ~30s just to reach ready_confirmed, and a character-select
// screen adds its own time on top. The player retries inside a strict solo bucket the whole time,
// so the window costs containment nothing - it only decides how long a slow client gets before
// being told to reconnect. Both deadlines move together: raising only one just swaps which kick
// message fires first.
assert.match(server, /local TRANSPORT_INIT_TIMEOUT_MS = 500000/);
assert.match(server, /local HEARTBEAT_FIRST_MISS_GRACE_MS = 500000/);
// The first accepted heartbeat's counter jump is capped at INITIAL_MAX + grace / send interval
// (server.lua heartbeat handler). That derived cap has to stay inside the first key batch, or a
// window long enough to need it would outrun the keys the client was issued.
{
  const luaNumber = (name) => {
    const match = server.match(new RegExp(`local ${name} = (\\d+)`));
    assert(match, `${name} must be a plain numeric local in server.lua`);
    return Number(match[1]);
  };
  const firstHeartbeatCounterCap =
    luaNumber("HEARTBEAT_COUNTER_INITIAL_MAX") +
    Math.floor(luaNumber("HEARTBEAT_FIRST_MISS_GRACE_MS") / luaNumber("HEARTBEAT_SEND_INTERVAL_MS"));
  const initialKeyBatch = nodeTransport.match(/HEARTBEAT_KEY_INITIAL_BATCH_SIZE = (\d+)/);
  assert(initialKeyBatch, "ingress.js must declare HEARTBEAT_KEY_INITIAL_BATCH_SIZE");
  assert(
    firstHeartbeatCounterCap < Number(initialKeyBatch[1]),
    `first-heartbeat counter cap ${firstHeartbeatCounterCap} must stay below the initial key batch ${initialKeyBatch[1]}`,
  );
}
assert.match(
  server,
  /if not state\.banning\s*\n\s*and not state\.ready\s*\n\s*and WailsSessionSecurityPrivate\.timerReached\(now, state\.initDeadline\)/,
);
assert.match(server, /Heartbeat could not start \(2\)/);
assert.match(server, /Client protection did not become ready/);
// Both bootstrap kicks leave a Panel notice BEFORE the player is dropped (the console line and the
// stage logs are DevMode-only, so without it support cannot tell which kick a customer hit or on which
// window the resource runs). The notice states the window in seconds - a 180s vs 500s value identifies
// the resource generation - and a neutral stage summary, never the raw internal stage names.
assert.match(
  server,
  /emitSupportNotice\(\s*'Bootstrap timeout',[\s\S]{0,420}?supportStageSummary\(state\)[\s\S]{0,160}?DropPlayer\(src, '\[WailsAC\]\\nHeartbeat could not start \(2\)\./,
  "the (2) kick must leave a Panel notice before the player is dropped",
);
assert.match(
  server,
  /emitSupportNotice\(\s*'Readiness timeout',[\s\S]{0,420}?supportStageSummary\(state\)[\s\S]{0,160}?DropPlayer\(src, '\[WailsAC\]\\nClient protection did not become ready\./,
  "the readiness kick must leave a Panel notice before the player is dropped",
);
assert.match(server, /math\.floor\(TRANSPORT_INIT_TIMEOUT_MS \/ 1000\)/);
assert.match(server, /math\.floor\(HEARTBEAT_FIRST_MISS_GRACE_MS \/ 1000\)/);
// The Panel text for a closed gate is a whitelist. A raw reason (tamper kinds, integrity paths,
// detection names) must never be concatenated into a Panel notice.
const gateNoticeCall = protectionLockBlock.match(/emitSupportNotice\(([\s\S]*?)\n\s*\)/);
assert(gateNoticeCall, "lockProtectionGate must leave a Panel notice");
assert.doesNotMatch(
  gateNoticeCall[1].replace(/supportGateText\(reason\)/g, ""),
  /\breason\b/,
  "gate reasons must pass through supportGateText, never reach the Panel raw",
);
assert.match(server, /'Protection paused: ' \.\. WailsSessionSecurityPrivate\.supportGateText\(reason\)/);
assert.match(server, /BOOTSTRAP_ISOLATION_REASSERT_MS = 2000/);
// Dev mode is server-owned state the client only mirrors, carried inside the MAC'd heartbeat so an
// overwritten local is provable rather than suspected. It is NOT a boot constant: it is an
// admin-only RuntimeLicenseSettings entry, so a Panel toggle changes it under connected players.
// It therefore has to travel with the policy revision it was committed in, and may only be
// compared against a client that already reports that revision - the unconditional comparison
// against a durable AntiCheatTamper ban banned everyone who was online when staff flipped it.
assert.match(server, /local clientDevMode = devModePart == '1'/);
assert.match(
  server,
  /WailsSessionSecurityPrivate\.devMode = DEV/,
  "the DEV local must be mirrored where the policy push helpers can read it",
);
assert.match(
  server,
  /pushDetectionConfig\(target\)[\s\S]*?WailsSessionSecurityPrivate\.legacyDetectionPolicy,[\s\S]*?WailsSessionSecurityPrivate\.devMode == true/,
  "a policy push must carry dev mode, or a lagging client can never converge on the new value",
);
assert.match(
  client,
  /AUTHORITATIVE_CLIENT_EVENTS\.detectionConfigUpdate, function\([\s\S]*?legacyPolicy,\s*\n\s*devMode\s*\n\s*\)/,
  "the client must accept dev mode on the same event that carries the config revision",
);
assert.match(
  client,
  /if Trusted\.type\(devMode\) == 'boolean' then clientDevMode = devMode end/,
);
// Gated on revision equality and reconnect-only, exactly like the config fingerprint and the
// evidence/native-watch witnesses beside it. A durable ban must never come back here.
assert.match(
  server,
  /if configRevision == WailsSessionSecurityPrivate\.detectionConfigRevision\s*\n\s*and clientDevMode ~= DEV\s*\n\s*then\s*\n\s*return WailsSessionSecurityPrivate\.disconnectClientSession\(/,
);
assert.doesNotMatch(server, /Tried to overwrite the dev-mode local/);
assert.ok(
  !/clientDevMode ~= DEV[\s\S]{0,400}?reportAndBanPlayer\(/.test(server),
  "a dev-mode disagreement must never reach the ban pipeline",
);
// The four block-level virtualization exemptions are gone (2026-08-29). What must never come back
// is the marker on a closure that inspects ITSELF: under Luraph such a closure is the generic
// interpreter-dispatch closure at the real VM level, so debug.getupvalue/getinfo report Luraph's
// bytecode tables rather than this file's locals - which banned every joining player on a real
// customer build via library-semantics:debug.getupvalue. AGENTS.md trap 3.
for (const guarded of [
  "local debugProbeOk, debugProbeFault = (function() LPH_ATTRIBUTES(VM(NONE))",
  "local chunkEnvironmentGuard = function() LPH_ATTRIBUTES(VM(NONE))",
  "local wrappedCallback = function(...) LPH_ATTRIBUTES(VM(NONE))",
]) {
  assert.ok(client.includes(guarded), `self-inspecting closure lost its exemption: ${guarded}`);
}
// Blocks that do no introspection must stay virtualized like the rest of the resource.
assert.doesNotMatch(client, /^function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\)$/m);
assert.doesNotMatch(server, /^function\(\) LPH_ATTRIBUTES\(VM\(NONE\)\)$/m);
// Dropping the VM(NONE) identifier left these IIFEs starting with a bare "(", which
// Lua joins to the preceding statement as a call - shipped as
// "server.lua:13837: attempt to call a table value". It compiles cleanly either way, so only
// the leading empty statement keeps them separate.
for (const [name, source] of [["client", client], ["server", server]]) {
  assert.doesNotMatch(
    source,
    /^\(function\(\)$/m,
    `${name}: a top-level IIFE must start with ";(" or the parser calls the previous value`,
  );
}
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
  /heartbeatKeyBatch: randomHeartbeatKeyBatch\(HEARTBEAT_KEY_INITIAL_BATCH_SIZE\)/,
);
assert.match(nodeTransport, /const bytes = nodeCrypto\.randomBytes\(count \* 32\)/);
assert.match(nodeTransport, /registerPrivateExport\('wailsHeartbeatKeyBatch'/);
assert.match(nodeTransport, /registerPrivateExport\('wailsHeartbeatKeyRefill'/);
const nodeHeartbeatRefillBlock = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsHeartbeatKeyRefill'",
  "registerPrivateExport('wailsTransportDestroySession'",
);
assert.match(nodeHeartbeatRefillBlock, /const fresh = randomHeartbeatKeyBatch\(HEARTBEAT_KEY_REFILL_BATCH_SIZE\)/);
assert.match(nodeHeartbeatRefillBlock, /for \(const key of fresh\) key\.fill\(0\)/);
assert.doesNotMatch(
  nodeHeartbeatRefillBlock,
  /heartbeatKeyBatch\.(?:push|splice)|session\.heartbeatKeyBatch\s*=/,
  "Node must not retain every live refill; Lua owns the append/compaction state",
);
assert.match(server, /local heartbeatKeyBatches = \{\}/);
assert.match(server, /local heartbeatCounters = \{\}/);
assert.match(server, /ingress\(\):wailsHeartbeatKeyBatch\(src\)/);
assert.match(
  server,
  /TriggerClientEvent\(\s*'wails:init',\s*src,\s*token,\s*detectionConfig,\s*transportConfigJson,\s*heartbeatKeyBatchJson,\s*gameplayProofEnabled,\s*WailsSessionSecurityPrivate\.detectionConfigRevision,\s*WailsSessionSecurityPrivate\.gameplayProofRevision,\s*\(Wails\.NativeWatch and Wails\.NativeWatch\.revisions and Wails\.NativeWatch\.revisions\[src\]\) or 0,\s*Wails\.NativeWatch ~= nil[\s\S]*Wails\.NativeWatch\.active\[src\] == true,\s*WailsSessionSecurityPrivate\.legacyDetectionPolicy,[\s\S]*?DEV,[\s\S]*?WailsSessionSecurityPrivate\.routingEnvelope\(src\)\s*\)/,
);
assert.match(client, /local heartbeatKeyBatch = \{\}/);
assert.doesNotMatch(client, /ghbzsregf783t2zgrfezdugfv827rg287fb27gfs8dfb83beguiheriughsg79r8ze73g389rbge7gvf387/, "the old hardcoded heartbeat key must not remain in the client");
assert.doesNotMatch(server, /ghbzsregf783t2zgrfezdugfv827rg287fb27gfs8dfb83beguiheriughsg79r8ze73g389rbge7gvf387/, "the old hardcoded heartbeat key must not remain server-side");
assert.doesNotMatch(client, /nonce = "823560150328"/, "the old hardcoded, reused-on-every-message nonce must not remain");
// No cipher/nonce at all anymore - the counter has nothing to hide, only to authenticate.
assert.doesNotMatch(client, /chacha20_block/, "the ChaCha20 heartbeat cipher must not be reintroduced client-side");
assert.doesNotMatch(server, /chacha20_block/, "the ChaCha20 heartbeat cipher must not be reintroduced server-side");
assert.match(client, /local tag = bytesToHex\(poly1305Mac\(plaintext, key\)\)/);
assert.match(client, /Trusted\.pcall\(zumserver, 'machmaldieseseinedingoderso', plaintext, tag\)/);
// Poly1305 auth tag: validated against the RFC 8439 §2.5.2 published test vector, cross-checked
// byte-for-byte between the client and server copies, and explicit tamper-rejection cases - see
// scripts/test-heartbeat-crypto.mjs, which actually executes this code in a Lua VM rather than
// just matching source text like the checks here.
// Client-side Poly1305 is VM(NONE). Once the config fingerprint left the VM it became the
// heartbeat's remaining cost - 2.236ms of 3.056ms - because 130-bit arithmetic in Lua limbs turns
// every partial product into a VM dispatch. Safe under the same criterion as the fingerprint: RFC
// 8439 is published and all of the security sits in the server-issued one-time key, which is data
// rather than code. The server keeps JIT_MAX; its cost was never measured and is its own decision.
assert.match(client, /local poly1305Mac = function\(msg, otk\) LPH_ATTRIBUTES\(VM\(NONE\)\)/);
assert.match(server, /local poly1305Mac = function\(msg, otk\) LPH_ATTRIBUTES\(VM\(NONE\)\)/);
// Client-side this is VM(NONE), not PRESET(FAST): it measured 7.783ms per heartbeat on a
// real obfuscated build, 78% of the whole heartbeat, because JIT_MAX keeps the block in Luraph's VM
// and every one of its ~2780 arithmetic folds was a VM dispatch. The server deliberately keeps
// JIT_MAX instead: its copy is cached per policy revision (see cachedDetectionConfigFingerprint),
// so it no longer runs per heartbeat and there is nothing left to buy by un-virtualizing it.
assert.match(client, /local detectionConfigFingerprint = function\(config, legacyPolicy\) LPH_ATTRIBUTES\(VM\(NONE\)\)/);
// The server must not recompute its own fingerprint per heartbeat. Keyed on both table identities
// and the revision: applyPolicySnapshot replaces both tables but returns before bumping the
// revision when `broadcast` is false, so a revision-only key would serve a stale fingerprint for
// the new policy and disconnect every client with a fingerprint mismatch.
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.cachedDetectionConfigFingerprint\(config, legacyPolicy, revision\)[\s\S]*cache\.config == config and cache\.legacyPolicy == legacyPolicy[\s\S]*cache\.revision == revision/,
);
assert.match(
  server,
  /configFingerprintPart ~= WailsSessionSecurityPrivate\.cachedDetectionConfigFingerprint\(/,
  "the heartbeat handler must use the cached fingerprint, not a fresh walk per player",
);
assert.match(server, /WailsSessionSecurityPrivate\.detectionConfigFingerprint = function\(config, legacyPolicy\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/);
// bytesToHex now closes over a 256-entry pair table, so the directive sits on the returned encoder
// rather than on the outer expression. It must still be PRESET(FAST) and must NOT have drifted to
// VM(NONE): unlike poly1305 this one has no published-algorithm argument for coming out
// of the VM, and it is on the heartbeat's authenticated path.
assert.match(
  client,
  /local bytesToHex = \(function\(\)[\s\S]{0,400}?return function\(value\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/,
);
assert.match(
  server,
  /WailsSessionSecurityPrivate\.bytesToHex = \(function\(\)[\s\S]{0,400}?return function\(value\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/,
);
assert.doesNotMatch(client, /local bytesToHex = \(function\(\)[\s\S]{0,400}?VM\(NONE\)/);
assert.doesNotMatch(
  server,
  /WailsSessionSecurityPrivate\.bytesToHex = \(function\(\)[\s\S]{0,400}?VM\(NONE\)/,
);
// The gsub rewrite must keep its replacement-count check: without it the pair table silently
// accepts a partial pass and returns a short hex string, which on the heartbeat path is a tag that
// cannot match rather than a loud failure.
assert.match(client, /if replaced ~= #value or #encoded ~= replaced \* 2 then return nil end/);
assert.match(server, /if replaced ~= #value or #encoded ~= replaced \* 2 then return nil end/);
assert.match(server, /local function heartbeatKeyForCounter\(src, counter\)/);
assert.match(server, /local index = counter - batch\.startCounter/);
assert.match(server, /or #plaintext > 1024/);
assert.match(server, /or #tag ~= 32/);
assert.match(server, /or tag:match\('\^\[0-9a-f\]\+\$'\) == nil/);
assert.match(server, /local tagOk, expectedTag = pcall\(poly1305Mac, plaintext, key\)/);
assert.match(server, /expectedTag = tagOk and WailsSessionSecurityPrivate\.bytesToHex\(expectedTag\) or nil/);
assert.match(server, /if not expectedTag or expectedTag ~= tag then/);

// Regression guard (originally found 2026-07-24 for the single-key design; still applies to the
// batch version): ingress.js hands back HEX strings, which must be decoded to raw 32-byte keys
// with hexToBytesServer before use - storing/using the hex STRING itself as "the key" was the
// original bug and made every single heartbeat fail to authenticate, deterministically.
assert.match(server, /local raw = hexToBytesServer\(hexArray\[i\]\)/);
assert.match(server, /if not raw or #raw ~= 32 then return nil end/);

const sendClientInitBlock = blockBetween(
  server,
  "local function sendClientInit(src, rotateToken)",
  "local function requestBanEvidence",
);
const sendClientTokenRotationBlock = blockBetween(
  sendClientInitBlock,
  "if rotateToken or not token then",
  "elseif not transportWatch[src] then",
);
for (const resetState of [
  "crossChannelLiveness", "heartbeatKeyBatches", "heartbeatCounters", "heartbeatLastCounterAt",
  "heartbeatLastSeenAt", "heartbeatMissPending", "receivedDetectionReportIds",
  "heartbeatLiveStateCounters", "secureLiveStateCounters", "heartbeatWebrtcProbes",
]) {
  assert.match(
    sendClientTokenRotationBlock,
    new RegExp(`${resetState}\\[src\\] = nil`),
    `token rotation must reset ${resetState}`,
  );
}
assert.match(sendClientTokenRotationBlock, /ingress\(\):wailsTransportDestroySession\(src\)/);
const sendClientInitHeartbeatBlock = blockBetween(
  server,
  "local heartbeatKeyBatchJson = ingress():wailsHeartbeatKeyBatch(src)",
  "    TriggerClientEvent(",
);
// Every batch is decoded and validated, except a JSON text identical to the one the current batch was
// last checked against (the second fire of a join); test-server-hot-paths.mjs proves that equivalent.
assert.match(
  sendClientInitHeartbeatBlock,
  /if batchMemo and batchMemo\.json == heartbeatKeyBatchJson then\s*decodedKeys = batchMemo\.firstKey\s*else\s*decodedKeys = decodeHeartbeatKeyBatchJson\(heartbeatKeyBatchJson\)\s*end/,
);
const serverSameTokenKeyMismatchBlock = blockBetween(
  sendClientInitHeartbeatBlock,
  "if existing and existing.fingerprint ~= decodedKeys[1] then",
  "if not existing then",
);
assert.match(serverSameTokenKeyMismatchBlock, /heartbeatContainment\.isolate\(src\)/);
assert.match(serverSameTokenKeyMismatchBlock, /if state then state\.banning = true end/);
assert.match(serverSameTokenKeyMismatchBlock, /ingress\(\):wailsTransportDestroySession\(src\)/);
assert.match(serverSameTokenKeyMismatchBlock, /Client protection session changed/);
assert.match(serverSameTokenKeyMismatchBlock, /return/);
assert.doesNotMatch(serverSameTokenKeyMismatchBlock, /heartbeatKeyBatches\[src\]\s*=/);
const serverHeartbeatKeyInstallBlock = blockBetween(
  sendClientInitHeartbeatBlock,
  "if not existing then",
  "else\n        heartbeatKeyBatches[src] = nil",
);
assert.match(
  serverHeartbeatKeyInstallBlock,
  /heartbeatKeyBatches\[src\] = \{\s*keys = decodedKeys,\s*startCounter = 0,\s*fingerprint = decodedKeys\[1\],\s*issuedAt = GetGameTimer\(\),\s*\}/,
);
assert.match(serverHeartbeatKeyInstallBlock, /heartbeatCounters\[src\] = 0/);
assert.ok(
  sendClientInitHeartbeatBlock.indexOf("if not existing then")
    < sendClientInitHeartbeatBlock.indexOf("heartbeatCounters[src] = 0"),
  "heartbeatCounters[src] = 0 must be gated behind the batch-changed check, not run unconditionally",
);
assert.match(sendClientInitHeartbeatBlock, /ingress\(\):wailsTransportDestroySession\(src\)/);
assert.match(sendClientInitHeartbeatBlock, /Heartbeat key initialization failed/);
assert.ok(
  sendClientInitHeartbeatBlock.lastIndexOf("return")
    > sendClientInitHeartbeatBlock.lastIndexOf("Heartbeat key initialization failed"),
  "a malformed server heartbeat batch must disconnect and stop before wails:init is emitted",
);
const clientHeartbeatInitBlock = blockBetween(
  client,
  "local decodeOk, hexKeys = Trusted.pcall(Trusted.json.decode, heartbeatKeyBatchJson)",
  "ensureHeartbeatThreadStarted()",
);
const clientSameTokenKeyMismatchBlock = blockBetween(
  clientHeartbeatInitBlock,
  "if sessionToken == token",
  "if not installTransportConfig(transportConfigJson) then",
);
assert.match(clientSameTokenKeyMismatchBlock, /heartbeatSessionFingerprint ~= nil/);
assert.match(clientSameTokenKeyMismatchBlock, /heartbeatSessionFingerprint ~= decodedKeys\[1\]/);
assert.match(
  clientSameTokenKeyMismatchBlock,
  /Trusted\.ReportClientProtocolFailure\('heartbeat-batch-without-session-rotation'\)/,
);
assert.match(clientSameTokenKeyMismatchBlock, /return/);
assert.ok(
  clientHeartbeatInitBlock.indexOf("heartbeat-batch-without-session-rotation")
    < clientHeartbeatInitBlock.indexOf("installTransportConfig(transportConfigJson)")
    && clientHeartbeatInitBlock.indexOf("installTransportConfig(transportConfigJson)")
      < clientHeartbeatInitBlock.indexOf("sessionToken = token"),
  "same-token key-domain changes must fail before transport/session state is committed",
);
const clientSessionRotationCommitBlock = blockBetween(
  clientHeartbeatInitBlock,
  "if tokenChanged then",
  "sessionToken = token",
);
for (const sessionReset of [
  "detectionReportAlreadySent = false",
  "trustedDetectionReportAlreadySent = false",
  "clientFullyInitialized = false",
  "trustedClientFullyInitialized = false",
]) {
  assert.ok(
    clientSessionRotationCommitBlock.includes(sessionReset),
    `client token rotation must reset ${sessionReset}`,
  );
}
assert.doesNotMatch(
  clientSessionRotationCommitBlock,
  /pendingDetectionReports = \{\}|pendingDetectionReportSet = \{\}/,
  "a token change must not erase a report that has not received its exact server ACK",
);
assert.match(clientSessionRotationCommitBlock, /if #pendingDetectionReports == 0 then/);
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
assert.match(client, /internalRegisterNetEvent\(HEARTBEAT_KEY_REFILL_EVENT\)/);
assert.match(client, /isAuthoritativeServerEvent\('heartbeat-key-refill'\)/);
assert.match(server, /local HEARTBEAT_KEY_REFILL_EVENT = 'wails:heartbeat:key-refill'/);
const serverHeartbeatRefillBlock = blockBetween(
  server,
  "local function maybeRefillHeartbeatKeys(src, batch, counter)",
  "local function normalizeDetectionReportId",
);
assert.match(serverHeartbeatRefillBlock, /local pending = batch\.pendingRefill/);
assert.match(serverHeartbeatRefillBlock, /if counter >= pending\.firstCounter then/);
assert.match(
  serverHeartbeatRefillBlock,
  /local resendElapsed = WailsSessionSecurityPrivate\.timerElapsed\(now, pending\.lastSentAt\)\s*\n\s*if resendElapsed >= 5000 then/,
);
assert.match(
  serverHeartbeatRefillBlock,
  /TriggerClientEvent\(\s*HEARTBEAT_KEY_REFILL_EVENT,\s*src,\s*sessionTokens\[src\],\s*pending\.firstCounter,\s*pending\.json\s*\)/,
  "a pending refill retry must resend the exact same session-bound offset and JSON",
);
assert.match(
  serverHeartbeatRefillBlock,
  /pending\.lastSentAt = now\s*\n\s*end\s*\n\s*return/,
  "while a refill is pending the server must never generate a second overlapping batch",
);
assert.match(serverHeartbeatRefillBlock, /if attemptElapsed and attemptElapsed < 10000 then return end/);
assert.match(serverHeartbeatRefillBlock, /firstCounter = firstCounter,\s*\n\s*json = refillJson,\s*\n\s*lastSentAt = now/);
assert.match(
  serverHeartbeatRefillBlock,
  /TriggerClientEvent\(HEARTBEAT_KEY_REFILL_EVENT, src, sessionTokens\[src\], firstCounter, refillJson\)/,
);
const clientHeartbeatRefillHandler = blockBetween(
  client,
  "internalRegisterNetEvent(HEARTBEAT_KEY_REFILL_EVENT)",
  "internalRegisterNetEvent(HEARTBEAT_READY_EVENT)",
);
assert.match(clientHeartbeatRefillHandler, /function\(token, firstCounter, refillJson\)/);
assert.match(
  clientHeartbeatRefillHandler,
  /if not isAuthoritativeServerEvent\('heartbeat-key-refill'\) then return end\s*\n\s*if token ~= sessionToken then return end/,
);
assert.match(
  clientHeartbeatRefillHandler,
  /Trusted\.type\(firstCounter\) ~= 'number'[\s\S]*firstCounter ~= Trusted\.math\.floor\(firstCounter\)[\s\S]*firstCounter < 1/,
);
assert.match(clientHeartbeatRefillHandler, /'invalid-heartbeat-refill-offset'/);
assert.match(clientHeartbeatRefillHandler, /local expectedFirstCounter = heartbeatBatchStartCounter \+ #heartbeatKeyBatch \+ 1/);
assert.match(clientHeartbeatRefillHandler, /if firstCounter < expectedFirstCounter then return end/);
assert.match(clientHeartbeatRefillHandler, /if firstCounter ~= expectedFirstCounter then/);
assert.match(clientHeartbeatRefillHandler, /'gapped-heartbeat-refill'/);
assert.match(clientHeartbeatRefillHandler, /'invalid-heartbeat-refill'/);
assert.match(clientHeartbeatRefillHandler, /heartbeatKeyBatch\[#heartbeatKeyBatch \+ 1\] = decodedKeys\[i\]/);

// The weapon arbitration blocks sit between this handler and isClientDetectionReady and legitimately
// call reportAndBanPlayer; the pin covers the handler and what followed it before they existed.
const clientProtocolFailureHandler = blockBetween(
  server,
  "RegisterNetEvent('wails:clientProtocolFailure')",
  "-- BEGIN weapon inventory arbitration",
);
assert.match(clientProtocolFailureHandler, /local src = source/);
assert.match(clientProtocolFailureHandler, /Client protection update failed/);
assert.doesNotMatch(clientProtocolFailureHandler, /reportAndBanPlayer|queueOfflineBan|banPlayer/);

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
assert.match(
  playerJoiningHandler,
  /WailsSessionSecurityPrivate\.isProtectionReadyForAdmission\(true\)/,
);
assert.match(
  playerJoiningHandler,
  /log\(\('\^3%s\^7 \[%s\] joined the server\.'\):format\(tostring\(connectedName\), tostring\(src\)\)\)/,
  "successful connection logs must use playerJoining's final server ID",
);
const admissionHandler = blockBetween(
  server,
  "AddEventHandler('playerConnecting', function(name, setKickReason, deferrals)",
  "AddEventHandler('playerJoining', function()\n    local src = source",
);
assert.doesNotMatch(
  admissionHandler,
  /is connecting to the server/,
  "playerConnecting's temporary connection handle must not be logged as a server ID",
);

// Regression (2026-08-14, confirmed clean-client false reconnect): protected side-effect natives
// cannot travel through legacy native() or a direct pcall because native-exec would see pcall's
// source-less C frame. Keep every legitimate action in a named lexical helper with a literal,
// attributable native callsite, and guard those helper locals against replacement.
const installedRuntimeReadyClientBlock = blockBetween(
  client,
  "do\n    local signalInstalledRuntimeReady = Trusted.SignalInstalledRuntimeReady",
  "internalAddEventHandler('onClientResourceStop'",
);
assert.ok(
  protectedExecNames.includes("TriggerEvent"),
  "TriggerEvent must remain protected; the false-positive fix may only narrow the private ready signal",
);
assert.match(
  installedRuntimeReadyClientBlock,
  /local signalInstalledRuntimeReady = Trusted\.SignalInstalledRuntimeReady/,
  "the installed-runtime handshake must capture the fixed private emitter",
);
assert.doesNotMatch(
  installedRuntimeReadyClientBlock,
  /nativeSnapshot\.TriggerEvent|protectedDynamicFunctions\.TriggerEventInternal/,
  "the installed-runtime handshake must not return to a protected high-level or public raw event slot",
);
assert.equal(
  [...installedRuntimeReadyClientBlock.matchAll(/Trusted\.pcall\(signalInstalledRuntimeReady\)/g)].length,
  1,
  "the late probe reply must use the attributable readiness helper inside its leased callback",
);
assert.match(
  installedRuntimeReadyClientBlock,
  /threadRuntime\.create\(signalInstalledRuntimeReady\)/,
  "the initial readiness broadcast must run inside Wails' privately leased scheduler",
);
assert.ok(
  client.indexOf("threadRuntime.create(signalInstalledRuntimeReady)")
    < client.lastIndexOf("Trusted.lockPublicThreadCreation()"),
  "the leased readiness worker must be scheduled before Wails seals new thread creation",
);
assert.doesNotMatch(
  installedRuntimeReadyClientBlock,
  /Trusted\.pcall\(\s*nativeSnapshot\.TriggerEvent/,
  "protected TriggerEvent must never be passed directly to pcall",
);

const legacyProtectedActions = blockBetween(
  client,
  "local function togglePickupForPlayer",
  "local report = (function(authorityA, authorityB, authorityC, authorityD, authorityE)",
);
for (const nativeName of [
  "ToggleUsePickupsForPlayer",
  "SetEntityAsMissionEntity",
  "DeleteVehicle",
  "RemoveWeaponFromPed",
  "DeleteEntity",
  "DetachEntity",
  "SetWeaponDamageModifier",
  "ClearPedLastWeaponDamage",
  "ClearEntityLastWeaponDamage",
]) {
  assert.match(
    legacyProtectedActions,
    new RegExp(`privatePinnedNative\\('${nativeName}'\\)\\(`),
    `${nativeName} must have a literal named protected-action callsite`,
  );
  assert.doesNotMatch(
    client,
    new RegExp(`^\\s*native\\('${nativeName}'`, "m"),
    `${nativeName} must never travel through legacy native()/pcall`,
  );
  assert.doesNotMatch(
    client,
    new RegExp(`Trusted\\.pcall\\(privatePinnedNative\\('${nativeName}'\\)`),
    `${nativeName} must never be invoked directly through pcall`,
  );
}
assert.match(client, /togglePickupForPlayer\(playerId, state\.pickupHashes\[index\], false\)/);
assert.match(client, /removeWeaponFromPed\(ped, candidate\.hash\)/);
assert.match(client, /deleteVehicle\((?:currentVehicle|vehicle)\)/);
assert.match(client, /detachAndDeleteEntity\(vehicle\)/);
assert.match(client, /togglePickupForPlayer = togglePickupForPlayer/);
assert.match(client, /deleteVehicle = deleteVehicle/);
assert.match(client, /markEntityAsMission = markEntityAsMission/);
assert.match(client, /removeWeaponFromPed = removeWeaponFromPed/);
assert.match(client, /clearLastWeaponDamage = clearLastWeaponDamage/);
assert.match(client, /setWeaponDamageModifier = setWeaponDamageModifier/);
assert.match(client, /detachAndDeleteEntity = detachAndDeleteEntity/);
// Every one of these helpers is captured once into the authority fence and compared on every
// crossing; a replacement is detected and named there (see scripts/test-lean-fences.mjs), never
// written back.
for (const helperName of [
  "togglePickupForPlayer",
  "deleteVehicle",
  "markEntityAsMission",
  "removeWeaponFromPed",
  "clearLastWeaponDamage",
  "setWeaponDamageModifier",
  "detachAndDeleteEntity",
  "syncLegacyPolicyRevision",
  "pedGenerationState",
  "teleportContinuityState",
  "spoofedBulletChallengeState",
  "weaponInventoryBaselineLatch",
  "strikeLedger",
  "allowedWeaponsAuthority",
  "textureBaselineAuthority",
]) {
  const expectedName = `expected${helperName[0].toUpperCase()}${helperName.slice(1)}`;
  assert.match(client, new RegExp(`local ${expectedName} = guard\\.${helperName}\\n`));
  assert.match(client, new RegExp(`\\n\\s+and ${helperName} == ${expectedName}\\n`));
  assert.doesNotMatch(client, new RegExp(`${helperName} = trustedLegacyLocalGuard\\.${helperName}`));
}

// The legacy suite may read ordinary natives through its pcall-based helper, but every native in
// the native-exec set must retain an attributable Lua callsite. Keep this generic so adding another
// protected native cannot silently reintroduce the same clean-client false positive.
for (const nativeName of protectedExecNames) {
  assert.doesNotMatch(
    client,
    new RegExp(`Trusted\\.pcall\\(\\s*nativeSnapshot\\.${nativeName}\\b`),
    `${nativeName} must not be passed directly from nativeSnapshot to Trusted.pcall`,
  );
  assert.doesNotMatch(
    client,
    new RegExp(`Trusted\\.pcall\\(\\s*privatePinnedNative\\('${nativeName}'\\)`),
    `${nativeName} must not be passed directly from privatePinnedNative to Trusted.pcall`,
  );
  assert.doesNotMatch(
    legacyClientDetectionSuite,
    new RegExp(`native\\(\\s*'${nativeName}'`),
    `${nativeName} must not travel through the legacy pcall-based native helper`,
  );
  assert.doesNotMatch(
    legacyClientDetectionSuite,
    new RegExp(`Trusted\\.pcall\\(\\s*privatePinnedNative\\('${nativeName}'\\)`),
    `${nativeName} must not travel through a direct Trusted.pcall`,
  );
}
assert.doesNotMatch(client, /\bprivateDetectionNative\b/);

// Disabling AntiPickupSpawn must undo the per-player pickup suppression. Ped/policy resets keep
// both the hash catalog and applied bit so a later toggle-off cannot lose the information needed
// to restore the game's pickup state.
const legacyRuntimeReset = blockBetween(
  legacyClientDetectionSuite,
  "local function resetRuntimeState(preserveEvidence)",
  "local trustedLegacyLocalGuard = {",
);
assert.doesNotMatch(legacyRuntimeReset, /state\.pickupHashes = nil/);
assert.doesNotMatch(legacyRuntimeReset, /state\.pickupSuppressionApplied = false/);
assert.match(legacyRuntimeReset, /if preserveEvidence == true then/);
const preserveEvidenceReset = blockBetween(
  legacyRuntimeReset,
  "if preserveEvidence == true then",
  "            return\n        end",
);
assert.doesNotMatch(
  preserveEvidenceReset,
  /state\.(?:weaponAmmo|weaponDamage) = \{\}|state\.lastShot(?:At|Ped|Weapon|Ammo|Clip) =/,
  "alive ped replacement must not erase durable shot or weapon evidence",
);
assert.doesNotMatch(
  preserveEvidenceReset,
  /state\.(?:lastCoords|lastCoordsAt|lastMovementSpeed|freecamLastRotation|teleportStateValid|teleportGraceUntil|lastCamRot|aimReferenceCamRot) =/,
  "alive ped replacement must not erase player-level movement or camera evidence",
);
assert.match(
  legacyClientDetectionSuite,
  /local preserveSecurityEvidence = previousPed ~= 0[\s\S]*resetRuntimeState\(preserveSecurityEvidence\)[\s\S]*pedGenerationState\('write', state, ped, dead\)/,
);
assert.match(legacyClientDetectionSuite, /teleportContinuityState\('reset', state\)/);
assert.match(legacyClientDetectionSuite, /local resurrected = previousPed ~= 0 and previousDead == true and dead ~= true/);
assert.match(legacyClientDetectionSuite, /if previousPed == 0 then[\s\S]*teleportContinuityState\(\s*'grace'/);
assert.doesNotMatch(legacyClientDetectionSuite, /previousDead == true or dead == true then[\s\S]*teleportContinuityState\(\s*'grace'/);
assert.match(legacyClientDetectionSuite, /if not aliveReplacement and not resurrected then return end/);
const antiPickupSpawnBlock = blockBetween(
  legacyClientDetectionSuite,
  "if enabled('AntiPickupSpawn')",
  "if (enabled('AntiWeaponSpawner')",
);
assert.match(antiPickupSpawnBlock, /state\.pickupSuppressionApplied = true/);
assert.match(
  antiPickupSpawnBlock,
  /if state\.pickupSuppressionApplied[\s\S]*togglePickupForPlayer\(playerId, state\.pickupHashes\[index\], true\)[\s\S]*state\.pickupSuppressionApplied = false/,
);
const legacyResourceStopHandler = blockBetween(
  legacyClientDetectionSuite,
  "internalAddEventHandler('onClientResourceStop', function(resourceName)",
  "threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))\n        local nextScanAt = 0",
);
assert.match(legacyResourceStopHandler, /resourceName == native\('GetCurrentResourceName', 'Wails'\)/);
assert.match(legacyResourceStopHandler, /togglePickupForPlayer\(playerId, state\.pickupHashes\[index\], true\)/);

// A component damage multiplier belongs to the damage-modifier policy. With only the component
// policy enabled it must continue to evaluate accuracy/range anomalies instead of breaking early.
const weaponComponentModifierBlock = blockBetween(
  legacyClientDetectionSuite,
  "if enabled('AntiWeaponComponentModifier') then",
  "if enabled('AntiWeaponDamagesModifier') and holding",
);
// The damage gate is read once for the pass rather than once per component, and the 64 component
// hashes are derived from constant names so they are built once instead of on every pass. Neither
// changes which component trips the check.
assert.match(
  weaponComponentModifierBlock,
  /local componentDamageEnabled = enabled\('AntiWeaponDamagesModifier'\)/,
);
assert.match(
  weaponComponentModifierBlock,
  /if componentDamageEnabled and damageModifier > 1\.1 then/,
);
assert.match(
  weaponComponentModifierBlock,
  /if Trusted\.type\(state\.weaponComponentHashes\) ~= 'table' then[\s\S]*state\.weaponComponentHashes\[componentIndex\] = native\(\s*\n?\s*'GetHashKey', 0, suite\.weaponComponentNames\[componentIndex\]/,
);
assert.match(
  weaponComponentModifierBlock,
  /local componentHash = state\.weaponComponentHashes\[componentIndex\]/,
);
assert.match(
  weaponComponentModifierBlock,
  /elseif accuracyModifier > 1\.2 or rangeDamageModifier > 1\.0[\s\S]*report\('AntiWeaponComponentModifier'/,
);

// GetModelDimensions returns vector-like values, but vector3 is not a pinned native. Compute the
// offset numerically after rejecting non-numbers, NaN and infinities.
const hitboxModifierBlock = blockBetween(
  legacyClientDetectionSuite,
  "if enabled('AntiHitboxModifier')",
  "if inVehicle then",
);
assert.doesNotMatch(hitboxModifierBlock, /native\('vector3'/);
assert.match(hitboxModifierBlock, /local dimensionsAreFinite = Trusted\.type\(minimumX\) == 'number'/);
assert.match(hitboxModifierBlock, /minimumX == minimumX[\s\S]*Trusted\.math\.abs\(maximumZ\) < Trusted\.math\.huge/);
assert.match(hitboxModifierBlock, /local minOffset = Trusted\.math\.sqrt\(/);
assert.match(hitboxModifierBlock, /local maxOffset = Trusted\.math\.sqrt\(/);

// Exhausted stamina is ordinary gameplay, not evidence of infinite stamina. Retain only the
// repeated full-stamina observation that matches the detection's actual meaning.
const infiniteStaminaBlock = blockBetween(
  legacyClientDetectionSuite,
  "if enabled('AntiInfiniteStamina')",
  "if enabled('AntiNightVisions')",
);
assert.match(infiniteStaminaBlock, /state\.stamina >= 6[\s\S]*Player tried to use infinite stamina \(V\d+\)/);
assert.doesNotMatch(infiniteStaminaBlock, /remained exhausted|staminaSampleValid|MP0_STAMINA/);

const vehicleModificationsBlock = blockBetween(
  legacyClientDetectionSuite,
  "local vehicleDetectionEnabled = enabled('AntiVehicleModifications')",
  "                    if inVehicle then",
);
assert.match(vehicleModificationsBlock, /native\('GetVehicleModelEstimatedMaxSpeed', nil, model\)/);
assert.match(vehicleModificationsBlock, /currentSpeed > speedLimit/);
assert.match(vehicleModificationsBlock, /maxSpeed \+ tolerance \/ 3\.6/);
assert.match(vehicleModificationsBlock, /or \(maxSpeed \* 1\.5\)/);
assert.match(vehicleModificationsBlock, /local tooQuick = acceleration > 15\.0/);
assert.match(vehicleModificationsBlock, /elapsed > 0\.0 and elapsed < 3\.0/);
assert.match(vehicleModificationsBlock, /report\('AntiVehicleModifications'/);
assert.match(vehicleModificationsBlock, /if nativeWatchExpectedEnabled then/);
assert.match(vehicleModificationsBlock, /queueLiveStateDevLog\('dev', 'vehicle-probe '/);

// Direct-read vehicle-modifier probe (WaveShield-derived, owner-confirmed 2026-09-22): reads
// GetVehicleTopSpeedModifier/CheatPowerIncrease/GravityAmount directly instead of waiting for
// the physics envelope above to see an effect. Gated behind a build flag (ships false) because,
// unlike the physics check, a raw modifier read has no exemption for legitimate nitro/tuning
// scripts that never call GrantPlayerAction('vehicle', ...) - confirm() still supplies the
// enabled()/'vehicle'-grant check and the multi-sample strike pattern every sibling vehicle
// check in this cycle uses.
assert.match(client, /Trusted\.VEHICLE_MODIFIER_PROBE_ENABLED = false/);
assert.match(vehicleModificationsBlock, /if Trusted\.VEHICLE_MODIFIER_PROBE_ENABLED/);
assert.match(vehicleModificationsBlock, /native\('GetPedInVehicleSeat', 0, vehicle, -1\) == ped/);
assert.match(vehicleModificationsBlock, /native\('GetVehicleTopSpeedModifier', 1\.0, vehicle\)/);
assert.match(vehicleModificationsBlock, /native\('GetVehicleCheatPowerIncrease', 1\.0, vehicle\)/);
assert.match(vehicleModificationsBlock, /native\('GetVehicleGravityAmount', 25\.0, vehicle\)/);
assert.match(vehicleModificationsBlock, /local topSpeedLimit = 2\.1/);
assert.match(vehicleModificationsBlock, /topSpeedLimit = 18\.0/);
assert.match(vehicleModificationsBlock, /topSpeedLimit = 20\.0/);
assert.match(vehicleModificationsBlock, /native\('GetHashKey', 0, 'sanchez'\)/);
assert.match(vehicleModificationsBlock, /native\('GetHashKey', 0, 'sanchez2'\)/);
assert.match(vehicleModificationsBlock, /native\('GetHashKey', 0, 'banshee2'\)/);
assert.match(vehicleModificationsBlock, /Trusted\.math\.floor\(cheatPower\) > 1/);
assert.match(vehicleModificationsBlock, /Trusted\.math\.floor\(gravityAmount\) > 25/);
assert.match(vehicleModificationsBlock, /'AntiVehicleModifications', 'vehicle-modifier-topspeed', 3, 9000/);
assert.match(vehicleModificationsBlock, /'AntiVehicleModifications', 'vehicle-modifier-power', 3, 9000/);
assert.match(vehicleModificationsBlock, /'AntiVehicleModifications', 'vehicle-modifier-gravity', 3, 9000/);
for (const key of ["vehicle-modifier-topspeed", "vehicle-modifier-power", "vehicle-modifier-gravity"]) {
  const confirmCall = new RegExp(`confirm\\(\\s*'AntiVehicleModifications', '${key}', 3, 9000,[\\s\\S]{0,400}?, 'vehicle'\\s*\\)`);
  assert.match(vehicleModificationsBlock, confirmCall, `${key} must pass the 'vehicle' grant to confirm()`);
}
assert.doesNotMatch(vehicleModificationsBlock, /print\(|hasGrant\(|FIREAC|VM\(NONE\)/);
for (const match of vehicleModificationsBlock.matchAll(/native\('([^']+)'/g)) {
  assert.ok(protectedDynamicNames.has(match[1]), `vehicle detection native must be captured at bootstrap: ${match[1]}`);
}
assert.match(server, /AntiVehicleModifications = \{ vehicle = true \}/);
for (const retired of ["AntiSpeedIncreaser", "AntiSpeedModifier", "AntiHandlingModifier"]) {
  assert.ok(!client.includes(retired) && !server.includes(retired), `${retired} must have no runtime path`);
}

// Ped replacement must not erase the previous model before AntiPedModelChange can inspect it, and
// a ped/death/policy reset must not reopen the weapon inventory's one-time baseline.
assert.match(legacyClientDetectionSuite, /local previousModel = state\.lastModel[\s\S]*local modelTransition = enabled\('AntiPedModelChange'\)/);
assert.match(legacyClientDetectionSuite, /state\.pendingModelTransition = \{[\s\S]*from = previousModel,[\s\S]*to = nextModel/);
assert.match(legacyClientDetectionSuite, /if not aliveReplacement and not resurrected then return end\s*\n\s*end\s*\n\s*local coords/);
assert.match(legacyClientDetectionSuite, /if transitionAge < 500 then[\s\S]*elseif transitionStillValid then/);
assert.match(legacyClientDetectionSuite, /Player tried to change ped model \(V\d+\)/);
assert.doesNotMatch(legacyRuntimeReset, /state\.weaponInventoryBaselineReady = false|state\.allowedWeapons = \{\}/);
// Same invariant, second lever. The baseline deadline caps how long the latch can stay open while
// waiting for the server's admission confirmation, so it has to run monotonically from the first
// scan of the session. Clearing it on a ped/death/policy reset would let anything that triggers one
// re-arm the cap indefinitely, which reopens the admitting window by the back door - the exact
// effect the assertion above refuses on the front door.
assert.doesNotMatch(legacyRuntimeReset, /weaponBaselineDeadlineAt/);
// The admission flag is set once per session from an authenticated control frame and never
// revoked. A settable-and-clearable flag would hand a controlled client the latch timing.
assert.match(
  client,
  /if data\.admitted == true and trustedSessionState\.sessionAdmittedAt == 0 then/,
);
assert.doesNotMatch(client, /trustedSessionState\.sessionAdmittedAt = 0\s*\n/);
// Server side: the confirmation is only truthful after the solo-bucket release actually succeeded,
// and the cosmetic phase cannot carry it (with connection logs disabled both sends are 'hidden').
assert.match(
  server,
  /restorePlayerFromSoloSession\(src, state\.spawnIsolation\)[\s\S]{0,1200}?sendSecureControl\(src, 'session_gate', \{[\s\S]{0,300}?admitted = true,/,
);
assert.match(server, /phase = Wails\.RuntimeSettings\.WailsConnectionLogs == false and 'hidden' or 'loading',\s*\n\s*admitted = false,/);
const legacyGunshotGenerationGate = blockBetween(
  legacyClientDetectionSuite,
  "local policyChanged = syncLegacyPolicyRevision()",
  "local weapon = native('GetSelectedPedWeapon'",
);
assert.match(legacyGunshotGenerationGate, /local currentPed, _, pedStateIntact = pedGenerationState\('read', suite\.states\)/);
assert.match(legacyGunshotGenerationGate, /elseif currentPed ~= ped then/);
assert.doesNotMatch(legacyGunshotGenerationGate, /suite\.states\.weaponAmmo = \{\}|suite\.states\.lastShotAt = 0/);
assert.match(legacyGunshotGenerationGate, /suite\.states\.silentAimData\.shotData = nil/);
assert.doesNotMatch(
  legacyGunshotGenerationGate,
  /suite\.states\.silentAimData\.shotData = nil\s*\n\s*return/,
  "a shot on the replacement ped must still reach ammo and SilentAim sampling",
);
const legacyAmmoEvidenceBlock = blockBetween(
  legacyClientDetectionSuite,
  "local previous = suite.states.weaponAmmo[weapon]",
  "if enabled('SilentAim')",
);
assert.match(legacyAmmoEvidenceBlock, /sampleElapsed <= 15000/);
assert.match(legacyAmmoEvidenceBlock, /infiniteCount = \(previous\.infiniteCount or 1\) \+ 1/);
assert.match(legacyAmmoEvidenceBlock, /if infiniteCount >= 3 then/);
assert.match(legacyAmmoEvidenceBlock, /Player tried to use infinite ammo \(V\d+\)/);
assert.match(legacyClientDetectionSuite, /ped == suite\.states\.lastShotPed/);
assert.match(legacyClientDetectionSuite, /suite\.states\.lastShotPed = ped/);
const weaponInventoryBlock = blockBetween(
  legacyClientDetectionSuite,
  "if (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist'))",
  "local selectedWeapon = native('GetSelectedPedWeapon'",
);
assert.ok(
  weaponInventoryBlock.indexOf("if enabled('WeaponBlacklist') and blacklistedWeapon then")
    < weaponInventoryBlock.indexOf("elseif not inventoryBaselineReady"),
  "blacklisted weapons must be rejected before the initial inventory baseline is admitted",
);
assert.match(weaponInventoryBlock, /local observedWeapons = \{\}/);
assert.match(weaponInventoryBlock, /observedWeapons\[candidate\.normalized\] = true/);
assert.match(weaponInventoryBlock, /allowedWeaponsAuthority\(\s*'allow', state, candidate\.normalized, allowedWeaponsMutation/);
assert.match(weaponInventoryBlock, /allowedWeaponsAuthority\(\s*'contains', state, candidate\.normalized/);
// The unowned-weapon clear is one batch instead of one authority call per catalog entry. Every key
// still runs the full per-key verification inside the batch; only the key-independent capability,
// coroutine-context, container-type and mirror-identity half is paid once rather than ~115 times.
assert.match(weaponInventoryBlock, /allowedWeaponsBatch\(\s*'remove', state, evictableWeapons, allowedWeaponsMutation/);
assert.match(
  weaponInventoryBlock,
  /local unownedWeapons, droppedSuspects = Trusted\.weaponCatalogPartition\(\s*state\.weaponCatalog, observedWeapons, missStreak, scanInterrupted,/,
);
// The two mechanical halves of the scan are pure table work outside the VM; the deciding code stays virtualized.
assert.match(
  client,
  /Trusted\.weaponCatalogPartition = function\(catalog, observed, missStreak, scanInterrupted[^\n]*LPH_ATTRIBUTES\(VM\(NONE\)\)[\s\S]*if normalized ~= nil and observed\[normalized\] == true then\s*\n\s*missStreak\[normalized\] = nil\s*\n\s*elseif normalized ~= nil and not scanInterrupted then\s*\n\s*unownedCount = unownedCount \+ 1\s*\n\s*unowned\[unownedCount\] = normalized/,
);
assert.match(client, /Trusted\.weaponMissEvictions = function\(unowned, missStreak, limit\) LPH_ATTRIBUTES\(VM\(NONE\)\)/);
// One walk clears the miss streak of every observed weapon (always, even after an interrupted
// scan, as the separate walk did) and collects the unowned ones (never after an interrupted scan).
assert.doesNotMatch(weaponInventoryBlock, /for index = 1, scanInterrupted and 0 or #state\.weaponCatalog do/);
// The batch must not become a shortcut around the per-key work: it has to reuse the same applyKey
// the single-key path uses, and its intact result must be the conjunction over every key.
assert.match(
  client,
  /local function accessBatch\(operation, state, keys, providedCapability\)[\s\S]*gateOperation\(operation, providedCapability\)[\s\S]*verifyContainers\(state\)[\s\S]*for index = 1, #keys do[\s\S]*local key = keys\[index\][\s\S]*applyKey\(\s*\n?\s*operation, key, containersIntact, mirrorIdentityIntact\s*\n?\s*\)[\s\S]*if keyIntact ~= true then batchIntact = false end/,
);
// The one shortcut inside the batch is applyKey's own absent-everywhere remove branch, with the
// same key validation and the same three reads; any key a copy holds still goes through applyKey.
assert.match(
  client,
  /if operation == 'remove' and keyKind == 'weapon' and keyType\(key\) == 'number'\s*\n\s*and key == key and key == keyFloor\(key\) and key >= 0 and key <= 4294967295\s*\n\s*and keyRawget\(mapA, key\) == nil and keyRawget\(mapB, key\) == nil\s*\n\s*and keyRawget\(mirror, key\) == nil\s*\n\s*then\s*\n\s*if not \(containersIntact and mirrorIdentityIntact\) then batchIntact = false end/,
);
assert.doesNotMatch(weaponInventoryBlock, /state\.allowedWeapons\[/);
assert.match(weaponInventoryBlock, /weaponInventoryBaselineLatch\('read', state\)/);
assert.match(weaponInventoryBlock, /weaponInventoryBaselineLatch\('mark', state\)/);
assert.doesNotMatch(weaponInventoryBlock, /not state\.weaponInventoryBaselineReady/);
// The latch may only be marked once the gate agrees. Without this the mark reverts to closing on
// the first settled sample, and "settled" is inferred from client-visible transients that say
// nothing about whether the framework has finished handing over the loadout - the join ban.
assert.match(
  weaponInventoryBlock,
  /if baselineGateOpen and not scanInterrupted then\s*\n(?:\s*--[^\n]*\n)*\s*local baselineMarked, baselineMarkIntact =\s*\n\s*weaponInventoryBaselineLatch\('mark', state\)/,
);
// Two disarm containers, two different expiry rules: the settle window's empties on a timer, the
// suspicion's empties on an outcome. Merging them lets the settle timer silently re-arm a weapon
// that is still under adjudication.
assert.match(weaponInventoryBlock, /local suspectAmmo = state\.suspectWeaponAmmo/);
assert.ok(
  !/for _, entry in Trusted\.pairs\(suspectAmmo\)/.test(weaponInventoryBlock),
  "the suspicion container must not be bulk-restored on the settle timer",
);
const weaponDisableBlock = blockBetween(
  legacyClientDetectionSuite,
  "elseif not (enabled('AntiWeaponSpawner') or enabled('WeaponBlacklist')) then",
  "local selectedWeapon = native('GetSelectedPedWeapon'",
);
assert.doesNotMatch(weaponDisableBlock, /weaponInventoryBaselineReady = false|allowedWeapons = \{\}/);
assert.match(legacyRuntimeReset, /strikeLedger\(\s*'clear-all', state, nil, nil, nil, strikeLedgerMutation/);
assert.doesNotMatch(legacyRuntimeReset, /state\.(?:strikes|strikeTimes) = \{\}/);

assert.match(legacyClientDetectionSuite, /textureBaselineAuthority\(\s*'allow', suite\.states,[\s\S]*textureBaselineMutation/);
assert.match(legacyClientDetectionSuite, /textureBaselineAuthority\(\s*'contains', suite\.states, texture/);
assert.doesNotMatch(legacyClientDetectionSuite, /suite\.states\.textureBaseline\[/);

// The client corroborates the server's selected weapon; it must not require a third unrelated
// weapon or treat locally spoofable ownership as authorization. The server only asks after its
// recent-switch grace has ruled out replication skew.
const spoofedBulletClientBlock = blockBetween(
  legacyClientDetectionSuite,
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck)",
  "local function hasGrant(action)",
);
const spoofedBulletChallengeCapsuleBlock = blockBetween(
  legacyClientDetectionSuite,
  "local spoofedBulletChallengeState, spoofedBulletChallengeMutation = (function()",
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.spoofedBulletCheck)",
);
assert.match(spoofedBulletClientBlock, /currentWeapon == selectedServerWeapon and spoofedWeapon ~= selectedServerWeapon/);
assert.match(spoofedBulletClientBlock, /if confirmations >= 2 and report\(/);
assert.match(spoofedBulletClientBlock, /spoofedBulletChallengeState\(\s*'accept', suite\.states, challengeId, spoofedBulletChallengeMutation/);
assert.match(spoofedBulletClientBlock, /spoofedBulletChallengeState\(\s*'confirm', suite\.states, confirmationAt, spoofedBulletChallengeMutation/);
assert.doesNotMatch(spoofedBulletClientBlock, /challengeId <= suite\.states\.spoofedBulletLastChallengeId/);
assert.match(spoofedBulletChallengeCapsuleBlock, /local challengeA, challengeB, challengeC = 0, 0, 0/);
assert.match(spoofedBulletChallengeCapsuleBlock, /local confirmationsA, confirmationsB, confirmationsC = 0, 0, 0/);
assert.match(spoofedBulletChallengeCapsuleBlock, /state\.spoofedBulletLastChallengeId == challenge/);
assert.doesNotMatch(spoofedBulletClientBlock, /damageTime|GetNetworkTime|age > 500/);
assert.match(spoofedBulletClientBlock, /Player tried to use spoofed bullets \(V\d+\)/);
assert.doesNotMatch(spoofedBulletClientBlock, /\)\:format\(/);
assert.doesNotMatch(spoofedBulletClientBlock, /HasPedGotWeapon|currentWeapon ~= selectedServerWeapon and currentWeapon ~= spoofedWeapon/);
const legacyGunshotWeaponBlock = blockBetween(
  legacyClientDetectionSuite,
  "local weapon = native('GetSelectedPedWeapon'",
  "local ammo = native('GetAmmoInPedWeapon'",
);
assert.doesNotMatch(
  legacyGunshotWeaponBlock,
  /AntiSpoofedBullets|HasPedGotWeapon|unowned-shot/,
  "client-only ownership must never bypass the server-candidate corroboration contract",
);
const spoofedBulletServerBlock = blockBetween(
  server,
  "local senderPedExists = senderPedLive",
  "if enabled('Anti-Invincible V2')",
);
assert.match(spoofedBulletServerBlock, /local stableWeaponMismatch = normalizedPayload ~= normalizedSelected/);
assert.match(spoofedBulletServerBlock, /local confirmed, evidenceCount = strikeState\(/);
assert.match(spoofedBulletServerBlock, /if confirmed then[\s\S]*CancelEvent\(\)/);
assert.match(spoofedBulletServerBlock, /if evidenceCount >= 2[\s\S]*TriggerClientEvent\(/);
assert.match(spoofedBulletServerBlock, /local challengeId = \(spoofedBulletChallengeSequences\[sender\] or 0\) \+ 1/);
assert.doesNotMatch(spoofedBulletServerBlock, /normalizedPayload,[\s\S]*damageTime/);
// The weapon-identity lane itself never bans; only its client corroboration can. The unaimed-shot
// lane after it bans on its own (owner decision 2026-09-24), so the check stops at its marker.
assert.doesNotMatch(
  spoofedBulletServerBlock.slice(0, spoofedBulletServerBlock.indexOf('if antiSpoofedBulletsActive and spoofCandidate and senderPedExists')),
  /\bban\(sender, 'AntiSpoofedBullets'/,
);
assert.match(server, /AntiSpoofedBullets = \{ weapon = true \}/);
// selectedWeaponOk (not `selectedWeapon ~= 0`) gates the mismatch branch: an unarmed ped already
// reads as WEAPON_UNARMED and mismatches any real gun payload through the ordinary branch, so a
// literal 0 read has no special exclusion left - only an unconfirmed read (pcall failed, or the
// ped did not exist) may skip the branch.
assert.match(spoofedBulletServerBlock, /if antiSpoofedBulletsActive and spoofCandidate and selectedWeaponOk/);
assert.doesNotMatch(spoofedBulletServerBlock, /and selectedWeapon ~= 0\b/);
{
  const unaimedMarkerIndex = spoofedBulletServerBlock.indexOf('if antiSpoofedBulletsActive and spoofCandidate and senderPedExists');
  assert.notEqual(unaimedMarkerIndex, -1, 'missing unaimed-shot block marker');
  const unaimedBlock = spoofedBulletServerBlock.slice(unaimedMarkerIndex);
  // Promoted to ban on owner request 2026-09-24, still unverified live: every shot is cancelled,
  // but the ban needs a strike series of at least three, never a single sample.
  assert.match(unaimedBlock, /IsPlayerFreeAiming/);
  assert.match(unaimedBlock, /aimOk and aiming == false/);
  assert.match(unaimedBlock, /CancelEvent\(\)/);
  const unaimedStrikes = Number(/'not-aiming',\s*(\d+),/.exec(unaimedBlock)?.[1]);
  assert.ok(unaimedStrikes >= 3, 'the unaimed-shot ban needs at least three strikes');
  assert.match(unaimedBlock, /if confirmed then\s*return ban\(sender, 'AntiSpoofedBullets'/);
  // Drive-by has its own aim state this native was never confirmed to represent - vehicle
  // occupants must be excluded outright, same guard the projectile carrier lane already uses.
  assert.match(unaimedBlock, /GetVehiclePedIsIn/);
  assert.match(unaimedBlock, /IsPedInAnyVehicle/);
  assert.match(unaimedBlock, /local onFootKnown = /);
  assert.match(unaimedBlock, /hasActionGrant\(sender, 'weapon'\)/);
}

// Every expected resource needs a state check. Only the optional WailsIsAlive export is gated by
// the installer marker; otherwise one ordinary stop event could never satisfy the old 2-hit rule.
const resourceLivenessBlock = blockBetween(
  legacyClientDetectionSuite,
  "threadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))\n        local nextScanAt = 0",
  "local function deleteOwnedDestroyedVehicle",
);
assert.match(resourceLivenessBlock, /for resourceName in Trusted\.pairs\(trustedSessionState\.expectedResources\) do/);
assert.match(resourceLivenessBlock, /nextScanAt = \(now \+ Trusted\.math\.random\(8500, 11500\)\) % 4294967296/);
assert.ok(
  resourceLivenessBlock.indexOf("native('GetResourceState', 'missing', resourceName)")
    < resourceLivenessBlock.indexOf("'wails_shared_integration', 0"),
  "resource state must be checked before the integration-only heartbeat branch",
);
// The cheap primary check keeps its original cadence and window: every expected resource, every
// scan. Only the cross-state WailsIsAlive probe rotates.
assert.match(resourceLivenessBlock, /'resource-stop:' \.\. resourceName, 2, 15000/);
assert.doesNotMatch(
  resourceLivenessBlock,
  /instrumented % HEARTBEAT_ROTATION[\s\S]*?native\('GetResourceState'/,
  "the resource-state check must not be pulled inside the rotating branch",
);
{
  // Rotation and confirm window are one setting. A resource is probed every HEARTBEAT_ROTATION
  // scans, so two strikes land that many scan intervals apart; a window that does not outlast
  // them means the second strike never joins the first and the detection silently stops firing.
  const rotation = resourceLivenessBlock.match(/local HEARTBEAT_ROTATION = (\d+)/);
  const scanInterval = resourceLivenessBlock.match(/Trusted\.math\.random\(\d+, (\d+)\)\) % 4294967296/);
  const heartbeatConfirm = resourceLivenessBlock.match(/'resource-heartbeat:' \.\. resourceName, 2, (\d+)/);
  assert.ok(rotation, "the heartbeat probe must keep an explicit rotation divisor");
  assert.ok(scanInterval, "the scan interval must stay readable");
  assert.ok(heartbeatConfirm, "the heartbeat confirmation must keep an explicit window");
  const strikeGap = Number(rotation[1]) * Number(scanInterval[1]);
  assert.ok(
    Number(heartbeatConfirm[1]) > strikeGap,
    `a ${heartbeatConfirm[1]}ms window cannot hold two strikes ${strikeGap}ms apart`,
  );
  assert.match(resourceLivenessBlock, /heartbeatPhase = \(heartbeatPhase \+ 1\) % HEARTBEAT_ROTATION/);
}
assert.match(resourceLivenessBlock, /local heartbeatFresh = callOk and alive == true/);
assert.match(resourceLivenessBlock, /heartbeat == heartbeat/);
assert.match(resourceLivenessBlock, /heartbeat == Trusted\.math\.floor\(heartbeat\)/);
assert.match(resourceLivenessBlock, /heartbeat >= 0 and heartbeat <= 4294967295/);
assert.match(resourceLivenessBlock, /if heartbeatState\.last ~= nil and heartbeatState\.last ~= heartbeat then\s*heartbeatState\.armed = true/);
assert.match(resourceLivenessBlock, /elseif heartbeatState\.armed then\s*confirm\(/);
assert.match(resourceLivenessBlock, /else\s*resetStrike\('resource-heartbeat:' \.\. resourceName\)/,
  "a resource whose heartbeat compatibility was never proven must not be banned as stopped");
assert.match(client, /expectedResources = \{\},\s*resourceHeartbeats = \{\}/);
assert.match(client, /trustedSessionState\.expectedResources = expected\s*trustedSessionState\.resourceHeartbeats = \{\}/);
assert.match(legacyClientDetectionSuite, /onClientResourceStart[\s\S]*trustedSessionState\.resourceHeartbeats\[resourceName\] = nil/);
assert.match(legacyClientDetectionSuite, /onClientResourceStop[\s\S]*trustedSessionState\.resourceHeartbeats\[resourceName\] = nil/);
assert.doesNotMatch(resourceLivenessBlock, /report\('AntiResourceStop', 'Installed client resource stopped/);

// Execute the production heartbeat state transition itself. A resource-owned loader which never
// exposes a compatible heartbeat must remain unarmed, while a heartbeat that demonstrably advanced
// twice must still become enforceable and produce strikes when it later stops.
const resourceHeartbeatEvaluation = blockBetween(
  resourceLivenessBlock,
  "local heartbeatFresh = callOk and alive == true",
  "\n                        end\n                        checked = checked + 1",
);
const resourceHeartbeatVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(resourceHeartbeatVm);
const resourceHeartbeatVector = `
  local Trusted = { type = type, math = { floor = math.floor } }
  local trustedSessionState = { resourceHeartbeats = {} }
  local resourceName = 'core'
  local confirms = 0
  local resets = 0
  local function confirm() confirms = confirms + 1 end
  local function resetStrike() resets = resets + 1 end
  local function sample(now, callOk, alive, heartbeat)
    for _ = 1, 1 do
      ${resourceHeartbeatEvaluation}
    end
  end

  sample(40000, false, nil, nil)
  sample(50000, false, nil, nil)
  assert(confirms == 0)
  assert(trustedSessionState.resourceHeartbeats.core.armed == false)

  sample(60000, true, true, 59000)
  assert(trustedSessionState.resourceHeartbeats.core.armed == false)
  sample(70000, true, true, 69000)
  assert(trustedSessionState.resourceHeartbeats.core.armed == true)

  sample(80000, false, nil, nil)
  sample(90000, true, true, math.huge)
  assert(confirms == 2)
`;
const resourceHeartbeatLoadStatus = lauxlib.luaL_loadstring(
  resourceHeartbeatVm,
  to_luastring(resourceHeartbeatVector),
);
const resourceHeartbeatLoadError = resourceHeartbeatLoadStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(resourceHeartbeatVm, -1));
assert.equal(resourceHeartbeatLoadStatus, lua.LUA_OK,
  `resource heartbeat compatibility vector must compile: ${resourceHeartbeatLoadError}`);
const resourceHeartbeatRunStatus = lua.lua_pcall(resourceHeartbeatVm, 0, 0, 0);
const resourceHeartbeatRunError = resourceHeartbeatRunStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(resourceHeartbeatVm, -1));
assert.equal(resourceHeartbeatRunStatus, lua.LUA_OK,
  `resource heartbeat compatibility vector failed: ${resourceHeartbeatRunError}`);
lua.lua_close(resourceHeartbeatVm);

const coordinateInvariant = blockBetween(
  client,
  "name = 'coordinate-delta-sequence'",
  "name = 'health-range'",
);
const coordinateDistanceHelper = blockBetween(
  client,
  "local function coordinateDistance(current, previous)",
  "local function compactValue(value)",
);
assert.match(coordinateDistanceHelper, /vectorMagnitude\(current\) == nil/);
assert.match(coordinateDistanceHelper, /vectorMagnitude\(previous\) == nil/);
assert.match(coordinateDistanceHelper, /local dx = current\.x - previous\.x/);
assert.match(coordinateDistanceHelper, /local dy = current\.y - previous\.y/);
assert.match(coordinateDistanceHelper, /local dz = current\.z - previous\.z/);
assert.match(coordinateInvariant, /local delta = coordinateDistance\(values\.coords, history\.coords\)/);
assert.doesNotMatch(coordinateInvariant, /values\.coords\s*-\s*history\.coords/);

// A spoofable animation/death predicate must not erase teleport continuity. Only the bounded
// first-spawn grace may reset the baseline; dead samples leave the last trusted live position
// untouched, while other finite samples stay inside the speed/time envelope.
const teleportContinuityBlock = blockBetween(
  legacyClientDetectionSuite,
  "local movementAuthorized = teleportGraceActive",
  "local speedNow = native('GetGameTimer', 0)",
);
assert.match(teleportContinuityBlock, /local currentCoords = \{ x = coords\.x, y = coords\.y, z = coords\.z \}/);
assert.match(teleportContinuityBlock, /local elapsedMs = \(movementNow - teleportState\.at\) % 4294967296/);
assert.match(teleportContinuityBlock, /local maximumTrustedSpeed = inVehicle and 120\.0 or 30\.0/);
assert.match(teleportContinuityBlock, /local envelopeElapsedMs = Trusted\.math\.min\(elapsedMs, 4500\)/);
assert.match(teleportContinuityBlock, /observedSpeed \* \(envelopeElapsedMs \/ 1000\.0\) \+ 20\.0/);

// The envelope cap and legacyMain's own poll interval are one decision, not two. If the cap is
// ever below the slowest poll, a legitimately fast player is measured against an envelope
// covering less time than actually elapsed - an in-vehicle player at the 120m/s trust ceiling
// covers 240m in two seconds and would be banned by a 1500ms cap allowing only 200m. Derive both
// numbers from the source and assert the relationship instead of pinning two magic constants
// that can drift apart silently.
{
  assert.match(
    client,
    /waitForGameplayDetection\('legacyMain', slotClock\.cycle\(\)\)/,
    "legacyMain must keep a jittered slot poll interval",
  );
  const slowestPollMs = slotPoll(client).maxMs;
  const envelopeCapMs = Number(
    teleportContinuityBlock.match(/Trusted\.math\.min\(elapsedMs, (\d+)\)/)[1],
  );
  assert(
    envelopeCapMs >= slowestPollMs,
    `teleport envelope cap ${envelopeCapMs}ms must not be below legacyMain's slowest poll ` +
      `${slowestPollMs}ms, or a fast vehicle is banned for covering ground it legitimately covered`,
  );
}
assert.match(teleportContinuityBlock, /if movementAuthorized then[\s\S]*teleportContinuityState\('write', state, \{[\s\S]*valid = false/);
assert.match(teleportContinuityBlock, /if coordinatesFinite and not dead then/);
assert.doesNotMatch(teleportContinuityBlock, /movementAuthorized = teleportGraceActive or dead/);
assert.doesNotMatch(teleportContinuityBlock, /state\.teleportStateValid|state\.lastCoordsAt|state\.lastMovementSpeed/);
assert.match(legacyClientDetectionSuite, /local pedGenerationState = \(function\(\)/);
assert.match(legacyClientDetectionSuite, /local teleportContinuityState = \(function\(\)/);
assert.match(legacyClientDetectionSuite, /local appliedPolicyRevisionA = 0[\s\S]*local appliedPolicyRevisionB = 0/);
assert.match(legacyClientDetectionSuite, /local function syncLegacyPolicyRevision\(\)/);
assert.doesNotMatch(legacyClientDetectionSuite, /if state\.policyRevision ~= detectionConfigRevision then resetRuntimeState\(\) end/);
assert.doesNotMatch(
  teleportContinuityBlock,
  /IsPedFalling|IsPedInParachuteFreeFall|IsPedRunningRagdollTask|IsCutscenePlaying|IsEntityAttached/,
);
function teleportEnvelope(previous, current, elapsedMs, previousSpeed, currentSpeed, inVehicle = false) {
  const dx = current.x - previous.x;
  const dy = current.y - previous.y;
  const dz = current.z - previous.z;
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const speedCap = inVehicle ? 120 : 30;
  const observedSpeed = Math.min(Math.max(previousSpeed, currentSpeed), speedCap);
  return distance > Math.max(50, observedSpeed * (Math.min(elapsedMs, 4500) / 1000) + 20);
}
assert.equal(
  teleportEnvelope({ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, 1000, 0, 0),
  true,
  "an attacker-controlled one-tick falling/attachment state must not launder a 100m jump",
);
assert.equal(
  teleportEnvelope({ x: 0, y: 0, z: 0 }, { x: 200, y: 0, z: 0 }, 1000, 0, 200),
  true,
  "a spoofed on-foot speed sample must not expand the teleport envelope around a 200m hop",
);
function applyTeleportContinuitySample(state, current, dead) {
  if (dead) return false;
  const suspicious = state.valid
    ? teleportEnvelope(state.last, current, 1000, state.speed, 0)
    : false;
  state.last = current;
  state.speed = 0;
  state.valid = true;
  return suspicious;
}
const resurrectionContinuity = {
  last: { x: 0, y: 0, z: 0 },
  speed: 0,
  valid: true,
};
assert.equal(
  applyTeleportContinuitySample(resurrectionContinuity, { x: 10, y: 0, z: 0 }, true),
  false,
  "a dead sample itself is not evaluated",
);
assert.deepEqual(
  resurrectionContinuity.last,
  { x: 0, y: 0, z: 0 },
  "a full dead tick must not replace the last trusted live position",
);
assert.equal(
  applyTeleportContinuitySample(resurrectionContinuity, { x: 100, y: 0, z: 0 }, false),
  true,
  "the first resurrected sample must still compare with the pre-death baseline",
);

const legacyCriticalStateBlock = blockBetween(
  legacyClientDetectionSuite,
  "local pedGenerationState = (function()",
  "local appliedPolicyRevisionA = 0",
);
const legacyCriticalStateVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(legacyCriticalStateVm);
const legacyCriticalStateVector = `
  local Trusted = {
    type = type,
    rawget = rawget,
    coroutine = { running = coroutine.running },
    WailsCoroutines = {},
  }
  Trusted.WailsCoroutines[coroutine.running()] = true
  local state = {
    currentPed = 0,
    wasDead = false,
    lastCoords = nil,
    lastCoordsAt = 0,
    lastMovementSpeed = 0.0,
    teleportStateValid = false,
    teleportGraceUntil = 0,
    weaponInventoryBaselineReady = false,
  }
  ${legacyCriticalStateBlock}

  for _, capsule in ipairs({
    pedGenerationState, teleportContinuityState, weaponInventoryBaselineLatch,
  }) do
    for upvalueIndex = 1, 40 do
      local upvalueName = debug.getupvalue(capsule, upvalueIndex)
      if not upvalueName then break end
      assert(upvalueName ~= 'majority', 'a replaceable majority helper must not own capsule integrity')
    end
  end

  assert(pedGenerationState('write', state, 42, false) == true)
  state.currentPed = 0
  local ped, dead, pedIntact = pedGenerationState('read', state)
  assert(ped == 42 and dead == false and pedIntact == false)
  assert(state.currentPed == 42)

  assert(teleportContinuityState('write', state, {
    valid = true, x = 0.0, y = 0.0, z = 0.0,
    at = 1000, speed = 0.0, grace = 0,
  }) == true)
  state.teleportStateValid = false
  state.lastCoords = { x = 100.0, y = 0.0, z = 0.0 }
  state.lastCoordsAt = 2000
  local snapshot, teleportIntact = teleportContinuityState('read', state)
  assert(teleportIntact == false)
  assert(snapshot.valid == true and snapshot.x == 0.0 and snapshot.at == 1000)
  assert(state.teleportStateValid == true and state.lastCoords.x == 0.0)
  local dx = 100.0 - snapshot.x
  assert(math.sqrt(dx * dx) > 50.0)

  local baselineReady, baselineIntact = weaponInventoryBaselineLatch('read', state)
  assert(baselineReady == false and baselineIntact == true)
  local baselineMarked, baselineMarkIntact = weaponInventoryBaselineLatch('mark', state)
  assert(baselineMarked == true and baselineMarkIntact == true)
  state.weaponInventoryBaselineReady = false
  baselineReady, baselineIntact = weaponInventoryBaselineLatch('read', state)
  assert(baselineReady == true and baselineIntact == false)
  assert(state.weaponInventoryBaselineReady == true)
  for upvalueIndex = 1, 20 do
    local upvalueName = debug.getupvalue(weaponInventoryBaselineLatch, upvalueIndex)
    if not upvalueName then break end
    if upvalueName == 'readyA' then
      debug.setupvalue(weaponInventoryBaselineLatch, upvalueIndex, false)
      break
    end
  end
  baselineReady, baselineIntact = weaponInventoryBaselineLatch('read', state)
  assert(baselineReady == true and baselineIntact == false)
  assert(state.weaponInventoryBaselineReady == true)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(legacyCriticalStateVm, to_luastring(legacyCriticalStateVector)),
  lua.LUA_OK,
  "legacy critical-state capsule vector must compile",
);
const legacyCriticalStateStatus = lua.lua_pcall(legacyCriticalStateVm, 0, 1, 0);
const legacyCriticalStateError = legacyCriticalStateStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(legacyCriticalStateVm, -1));
assert.equal(legacyCriticalStateStatus, lua.LUA_OK,
  `legacy critical-state capsule vector must run: ${legacyCriticalStateError}`);
assert.equal(lua.lua_toboolean(legacyCriticalStateVm, -1), true);
lua.lua_close(legacyCriticalStateVm);

const legacyMapAuthorityVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(legacyMapAuthorityVm);
const legacyMapAuthorityVector = `
  local Trusted = {
    type = type,
    rawget = rawget,
    rawset = rawset,
    next = next,
    tonumber = tonumber,
    tostring = tostring,
    string = { match = string.match, find = string.find },
    math = { floor = math.floor },
    coroutine = { running = coroutine.running },
    WailsCoroutines = {},
  }
  local suite = {
    states = {
      strikes = {}, strikeTimes = {}, allowedWeapons = {}, textureBaseline = {},
    },
  }
  ${legacyStateAuthorityBlock}

  -- Possessing both a private helper and its extracted capability is insufficient outside a
  -- leased Wails coroutine. Unauthorized calls must leave every mirror unchanged.
  local foreignStrike = coroutine.create(function()
    return strikeLedger('increment', suite.states, 'foreign', 100, 1000, strikeLedgerMutation)
  end)
  local resumed, foreignResult = coroutine.resume(foreignStrike)
  assert(resumed == true and foreignResult == nil)
  assert(suite.states.strikes.foreign == nil and suite.states.strikeTimes.foreign == nil)

  local foreignWeapon = coroutine.create(function()
    return allowedWeaponsAuthority('allow', suite.states, 123, allowedWeaponsMutation)
  end)
  resumed, foreignResult = coroutine.resume(foreignWeapon)
  assert(resumed == true and foreignResult == false)
  assert(suite.states.allowedWeapons[123] == nil)

  local running = coroutine.running()
  Trusted.WailsCoroutines[running] = true
  local count, intact = strikeLedger(
    'increment', suite.states, 'speed', 100, 1000, strikeLedgerMutation
  )
  assert(count == 1 and intact == true)
  suite.states.strikes.speed = 99
  suite.states.strikeTimes.speed = 0
  count, intact = strikeLedger(
    'increment', suite.states, 'speed', 200, 1000, strikeLedgerMutation
  )
  assert(count == 2 and intact == false)
  assert(suite.states.strikes.speed == 2 and suite.states.strikeTimes.speed == 100)

  for upvalueIndex = 1, 30 do
    local upvalueName, upvalueValue = debug.getupvalue(strikeLedger, upvalueIndex)
    if not upvalueName then break end
    if upvalueName == 'ledgerA' then
      rawset(upvalueValue, 'speed', nil)
      break
    end
  end
  count, intact = strikeLedger(
    'increment', suite.states, 'speed', 300, 1000, strikeLedgerMutation
  )
  assert(count == 3 and intact == false and suite.states.strikes.speed == 3)

  local allowed, allowedIntact = allowedWeaponsAuthority(
    'allow', suite.states, 123, allowedWeaponsMutation
  )
  assert(allowed == true and allowedIntact == true)
  suite.states.allowedWeapons[123] = nil
  allowed, allowedIntact = allowedWeaponsAuthority('contains', suite.states, 123)
  assert(allowed == true and allowedIntact == false and suite.states.allowedWeapons[123] == true)
  -- The private maps now hang off the per-key half of the authority rather than off its entry
  -- point, because the key-independent checks were split out so a batch can pay them once. The
  -- property under test is unchanged - clearing one private cell must be detected and repaired -
  -- so the search descends one level into the entry point's function upvalues to reach it.
  local function clearPrivateWeaponCellAt(fn, depth, targetKey)
    for upvalueIndex = 1, 30 do
      local upvalueName, upvalueValue = debug.getupvalue(fn, upvalueIndex)
      if not upvalueName then break end
      if upvalueName == 'mapA' and type(upvalueValue) == 'table' then
        rawset(upvalueValue, targetKey, nil)
        return true
      end
      if type(upvalueValue) == 'function' and depth > 0
        and clearPrivateWeaponCellAt(upvalueValue, depth - 1, targetKey)
      then
        return true
      end
    end
    return false
  end
  assert(clearPrivateWeaponCellAt(allowedWeaponsAuthority, 2, 123) == true)
  allowed, allowedIntact = allowedWeaponsAuthority('contains', suite.states, 123)
  -- A half-cleared private pair is reported and settles on "not allowed": tampering with one copy
  -- can withdraw an allowance (and is itself the finding) but never grant one.
  assert(allowed == false and allowedIntact == false)
  assert(suite.states.allowedWeapons[123] == nil)
  suite.states.allowedWeapons[456] = true
  allowed, allowedIntact = allowedWeaponsAuthority('contains', suite.states, 456)
  assert(allowed == false and allowedIntact == false and suite.states.allowedWeapons[456] == nil)
  local removed, removeIntact = allowedWeaponsAuthority(
    'remove', suite.states, 123, allowedWeaponsMutation
  )
  assert(removed == true and removeIntact == true)
  allowed, allowedIntact = allowedWeaponsAuthority('contains', suite.states, 123)
  assert(allowed == false and allowedIntact == true)

  -- The batch clear must be indistinguishable from calling the single-key path once per key. Both
  -- halves of the weapon pass depend on that: a batch that skipped work for keys that look absent
  -- would stop normalising a tampered cell. Run the same key set through each and compare the
  -- resulting mirror as well as the intact verdict.
  local batchKeys = { 901, 902, 903, 904 }
  for index = 1, #batchKeys do
    allowedWeaponsAuthority('allow', suite.states, batchKeys[index], allowedWeaponsMutation)
  end
  local perKeyIntact = true
  for index = 1, #batchKeys do
    local _, keyIntact = allowedWeaponsAuthority(
      'remove', suite.states, batchKeys[index], allowedWeaponsMutation
    )
    if keyIntact ~= true then perKeyIntact = false end
  end
  local perKeyMirror = {}
  for index = 1, #batchKeys do
    perKeyMirror[index] = suite.states.allowedWeapons[batchKeys[index]]
  end

  for index = 1, #batchKeys do
    allowedWeaponsAuthority('allow', suite.states, batchKeys[index], allowedWeaponsMutation)
  end
  local batchOk, batchIntact = allowedWeaponsBatch(
    'remove', suite.states, batchKeys, allowedWeaponsMutation
  )
  assert(batchOk == true and batchIntact == perKeyIntact)
  for index = 1, #batchKeys do
    assert(suite.states.allowedWeapons[batchKeys[index]] == perKeyMirror[index])
    local stillThere = allowedWeaponsAuthority('contains', suite.states, batchKeys[index])
    assert(stillThere == false)
  end

  -- A tampered cell inside a batch must still be reported, not swallowed by the shared prologue.
  allowedWeaponsAuthority('allow', suite.states, 905, allowedWeaponsMutation)
  assert(clearPrivateWeaponCellAt(allowedWeaponsAuthority, 2, 905) == true)
  local _, tamperedBatchIntact = allowedWeaponsBatch(
    'remove', suite.states, { 905 }, allowedWeaponsMutation
  )
  assert(tamperedBatchIntact == false)

  -- The batch keeps the same capability and coroutine-context gate as the single-key path.
  assert(select(1, allowedWeaponsBatch('remove', suite.states, { 906 }, function() end)) == false)

  -- Texture writes are briefly legal during the synchronous bootstrap only. Once sealed, the
  -- extracted capability still cannot mutate from an unleased coroutine/main context.
  Trusted.WailsCoroutines[running] = nil
  local textureAllowed, textureIntact = textureBaselineAuthority(
    'allow', suite.states, 'vmenu', textureBaselineMutation
  )
  assert(textureAllowed == true and textureIntact == true)
  local sealed, sealIntact = textureBaselineAuthority(
    'seal-bootstrap', suite.states, nil, textureBaselineMutation
  )
  assert(sealed == true and sealIntact == true)
  textureAllowed, textureIntact = textureBaselineAuthority(
    'allow', suite.states, 'forged', textureBaselineMutation
  )
  assert(textureAllowed == false and suite.states.textureBaseline.forged == nil)
  Trusted.WailsCoroutines[running] = true
  textureAllowed, textureIntact = textureBaselineAuthority(
    'allow', suite.states, 'late-vmenu', textureBaselineMutation
  )
  assert(textureAllowed == true and textureIntact == true)
  suite.states.textureBaseline.injected = true
  textureAllowed, textureIntact = textureBaselineAuthority('contains', suite.states, 'injected')
  assert(textureAllowed == false and textureIntact == false)
  assert(suite.states.textureBaseline.injected == nil)

  local cleared, clearIntact = strikeLedger(
    'clear-all', suite.states, nil, nil, nil, strikeLedgerMutation
  )
  assert(cleared == true and clearIntact == true)
  assert(next(suite.states.strikes) == nil and next(suite.states.strikeTimes) == nil)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(legacyMapAuthorityVm, to_luastring(legacyMapAuthorityVector)),
  lua.LUA_OK,
  "legacy private-map authority vector must compile",
);
const legacyMapAuthorityStatus = lua.lua_pcall(legacyMapAuthorityVm, 0, 1, 0);
const legacyMapAuthorityError = legacyMapAuthorityStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(legacyMapAuthorityVm, -1));
assert.equal(
  legacyMapAuthorityStatus,
  lua.LUA_OK,
  `legacy private-map authority vector must run: ${legacyMapAuthorityError}`,
);
assert.equal(lua.lua_toboolean(legacyMapAuthorityVm, -1), true);
lua.lua_close(legacyMapAuthorityVm);

const spoofedBulletChallengeVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(spoofedBulletChallengeVm);
const spoofedBulletChallengeVector = `
  local Trusted = {
    type = type,
    math = { floor = math.floor },
    coroutine = { running = coroutine.running },
    WailsCoroutines = {},
  }
  local state = {
    spoofedBulletLastChallengeId = 0,
    spoofedBulletConfirmations = 0,
    spoofedBulletConfirmationAt = 0,
  }
  ${spoofedBulletChallengeCapsuleBlock}

  local foreign = coroutine.create(function()
    return spoofedBulletChallengeState('accept', state, 9000, spoofedBulletChallengeMutation)
  end)
  local resumed, foreignAccepted = coroutine.resume(foreign)
  assert(resumed == true and foreignAccepted == nil)
  assert(state.spoofedBulletLastChallengeId == 0)
  Trusted.WailsCoroutines[coroutine.running()] = true

  for upvalueIndex = 1, 20 do
    local upvalueName = debug.getupvalue(spoofedBulletChallengeState, upvalueIndex)
    if not upvalueName then break end
    assert(upvalueName ~= 'majority', 'a replaceable majority helper must not own challenge state')
  end

  local accepted, intact = spoofedBulletChallengeState(
    'accept', state, 1, spoofedBulletChallengeMutation
  )
  assert(accepted == true and intact == true)
  state.spoofedBulletLastChallengeId = 0
  accepted, intact = spoofedBulletChallengeState(
    'accept', state, 1, spoofedBulletChallengeMutation
  )
  assert(accepted == false and intact == false)
  assert(state.spoofedBulletLastChallengeId == 1)

  for upvalueIndex = 1, 20 do
    local upvalueName = debug.getupvalue(spoofedBulletChallengeState, upvalueIndex)
    if not upvalueName then break end
    if upvalueName == 'challengeA' then
      debug.setupvalue(spoofedBulletChallengeState, upvalueIndex, 0)
      break
    end
  end
  accepted, intact = spoofedBulletChallengeState(
    'accept', state, 1, spoofedBulletChallengeMutation
  )
  assert(accepted == false and intact == false)
  assert(state.spoofedBulletLastChallengeId == 1)
  accepted, intact = spoofedBulletChallengeState(
    'accept', state, 2, spoofedBulletChallengeMutation
  )
  assert(accepted == true and intact == true)

  local confirmations, confirmationIntact = spoofedBulletChallengeState(
    'confirm', state, 1000, spoofedBulletChallengeMutation
  )
  assert(confirmations == 1 and confirmationIntact == true)
  state.spoofedBulletConfirmations = 0
  state.spoofedBulletConfirmationAt = 0
  confirmations, confirmationIntact = spoofedBulletChallengeState(
    'confirm', state, 2000, spoofedBulletChallengeMutation
  )
  assert(confirmations == 2 and confirmationIntact == false)
  assert(state.spoofedBulletConfirmations == 2 and state.spoofedBulletConfirmationAt == 2000)
  local cleared, clearIntact = spoofedBulletChallengeState(
    'clear', state, nil, spoofedBulletChallengeMutation
  )
  assert(cleared == true and clearIntact == true)
  accepted, intact = spoofedBulletChallengeState(
    'accept', state, 2, spoofedBulletChallengeMutation
  )
  assert(accepted == false and intact == true)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(spoofedBulletChallengeVm, to_luastring(spoofedBulletChallengeVector)),
  lua.LUA_OK,
  "spoofed-bullet challenge capsule vector must compile",
);
const spoofedBulletChallengeStatus = lua.lua_pcall(spoofedBulletChallengeVm, 0, 1, 0);
const spoofedBulletChallengeError = spoofedBulletChallengeStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(spoofedBulletChallengeVm, -1));
assert.equal(
  spoofedBulletChallengeStatus,
  lua.LUA_OK,
  `spoofed-bullet challenge capsule vector must run: ${spoofedBulletChallengeError}`,
);
assert.equal(lua.lua_toboolean(spoofedBulletChallengeVm, -1), true);
lua.lua_close(spoofedBulletChallengeVm);

const secureDetectionReportHandler = blockBetween(
  server,
  "local function handleSecureDetectionReport(src, body)",
  "local secureMessageHandlers = {",
);
assert.match(secureDetectionReportHandler, /if detectionType == 'Teleport' then[\s\S]*awaiting server corroboration[\s\S]*acknowledgeDurableDetectionReport\(src, reportId\)[\s\S]*return/);
const teleportHeartbeatWitnessHandler = blockBetween(
  server,
  "local function handleHeartbeatDetectionReportWitness(src, reportWitness)",
  "local function describeHeartbeatPacketValue(value)",
);
assert.match(teleportHeartbeatWitnessHandler, /if detectionType == 'Teleport' then[\s\S]*awaiting server corroboration[\s\S]*acknowledgeDurableDetectionReport\(src, reportId\)[\s\S]*return true/);
const heartbeatTeleportCandidateBlock = blockBetween(
  teleportHeartbeatWitnessHandler,
  "if detectionType == 'Teleport' then",
  "reportAndBanPlayer(\n        src,\n        detectionType,\n        reasonText,",
);
assert.doesNotMatch(
  heartbeatTeleportCandidateBlock,
  /reportAndBanPlayer/,
  "the heartbeat fallback must not turn a client-only Teleport candidate into a durable ban",
);
const serverMovementMirror = blockBetween(
  server,
  "if sampleMovement\n                            and (teleportActive or speedHackActive or noClipActive or healthTelemetryActive\n                                or slowNoClipActive\n                                or activeFor(src, 'AntiReplicatedFastRun', now)\n                                or activeFor(src, 'AntiNativeHookSpoof', now))\n                        then",
  "local function foreignPlayerPed(sender, networkId)",
);
// AntiNoClipDescent was removed (owner decision 2026-10-02). An inconclusive descent is never a
// ban on its own; the lane must not come back without a new decision.
assert.doesNotMatch(server, /AntiNoClipDescent|descentNoClipCandidate|'noclip-descent'/);
assert.match(
  serverMovementMirror,
  /local replicatedSpeed = math\.max\([\s\S]*previous\.speed[\s\S]*current\.speed[\s\S]*\)/,
  "the teleport envelope must be built from replicated OneSync speed only",
);
assert.match(serverMovementMirror, /math\.min\(replicatedSpeed, 90\.0\) \* math\.min\(elapsed, 2\.0\) \+ 25\.0/);
assert.match(serverMovementMirror, /local teleportAllowedDistance = math\.max\(\s*50\.0,/);
assert.match(
  serverMovementMirror,
  /local teleportCandidate = teleportActive\s*and distance > teleportAllowedDistance/,
  "free fall keeps status ON_FOOT, so the teleport rule needs a velocity/time envelope",
);
assert.match(serverMovementMirror, /local movementCandidate = teleportCandidate or speedCandidate[\s\S]*local granted = movementCandidate[\s\S]*hasActionGrant\(src, 'movement'\)/);
assert.match(serverMovementMirror, /current\.noClipOnFootStableSince =[\s\S]*noClipStableOnFoot =[\s\S]*>= 3000/);
assert.match(serverMovementMirror, /verticalNoClipCandidate = noClipActive and noClipStableOnFoot/);
assert.match(serverMovementMirror, /horizontalNoClipCandidate = noClipActive and noClipStableOnFoot/);
assert.match(serverMovementMirror, /local descending = dz < -1\.5/);
assert.match(serverMovementMirror, /local fallVelocityObserved = descending[\s\S]*current\.verticalVelocity < -1\.5/);
assert.match(serverMovementMirror, /local descentVelocityInconclusive = descending and not fallVelocityObserved/);
assert.match(serverMovementMirror, /current\.speed < 1\.5 and dz > 1\.5/);
assert.match(serverMovementMirror, /if fallVelocityObserved or descentVelocityInconclusive then[\s\S]*serverMovementStrikes\[src\]\.noclip = nil/);
assert.match(serverMovementMirror, /ban\(src, 'NoClip'/,
  "the server NoClip rule must remain active after adding the vehicle false-ban guard");
assert.doesNotMatch(
  serverMovementMirror,
  /local previous = trustedMovement\[src\][\s\S]*local granted = WailsSessionSecurityPrivate\.hasActionGrant/,
  "a movement grant must not be consumed before a concrete OneSync candidate exists",
);
// Owner 2026-12-03 (rule 2): the first unexplained jump bans; there is no Teleport strike series any more.
assert.match(serverMovementMirror, /elseif teleportCandidate then\s*if not WailsSessionSecurityPrivate\.consumeClientMovementWitness\(src, current\.position\) then\s*ban\(src, 'Teleport', 'Player tried to teleport \(V198\)'\)/);
assert.doesNotMatch(serverMovementMirror, /'teleport(?:-long)?', threshold|TeleportDetectionThreshold or 2/);
// The bounded client movement witness may suppress one Teleport adjudication, and nothing else.
assert.match(
  serverMovementMirror,
  /if not WailsSessionSecurityPrivate\.consumeClientMovementWitness\(src, current\.position\) then\s*ban\(src, 'Teleport', 'Player tried to teleport \(V198\)'\)\s*end/,
  "the client movement witness gates only the Teleport ban",
);
// Two Teleport lanes (on foot, and with/out of a vehicle) may spend it; every use must feed the
// Teleport strike right after it, never a SpeedHack/NoClip verdict.
const movementWitnessLanes = [...serverMovementMirror.matchAll(/consumeClientMovementWitness/g)];
assert.ok(movementWitnessLanes.length >= 1);
for (const use of movementWitnessLanes) {
  const following = serverMovementMirror.slice(use.index, use.index + 700);
  const teleportBan = following.search(/ban\(src, 'Teleport', 'Player tried to teleport \(V19[68]\)'\)/);
  assert.ok(teleportBan > 0, "every witness use is followed by the Teleport ban");
  assert.doesNotMatch(
    following.slice(0, teleportBan),
    /ban\(/,
    "SpeedHack and NoClip must keep the server-issued grant as their only movement authority",
  );
}
assert.doesNotMatch(
  blockBetween(serverMovementMirror, "if not granted and speedCandidate then", "current.sampledAt = now"),
  /consumeClientMovementWitness/,
);
const clientMovementWitnessRecorder = blockBetween(
  server,
  "function WailsSessionSecurityPrivate.recordClientMovementWitness(target, originResource, detail, nativeName)",
  "function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)",
);
assert.match(clientMovementWitnessRecorder, /if epoch == nil then return false end/);
assert.match(clientMovementWitnessRecorder, /state\.connectionEpoch ~= epoch/);
assert.match(clientMovementWitnessRecorder, /clientMovementWitnessWindowMs/);
assert.doesNotMatch(
  clientMovementWitnessRecorder,
  /grantPlayerAction\(|recordInstalledPersistentState\(|recordInstalledEntityIntent\(|pushActionGrant\(|clientReportActionWindows/,
  "a client movement observation must remain bounded evidence without minting grants",
);
assert.match(clientMovementWitnessRecorder, /function WailsSessionSecurityPrivate\.consumeClientMovementWitness\(target, position\)/);
assert.match(
  clientMovementWitnessRecorder,
  /state\.spent >= WailsSessionSecurityPrivate\.clientMovementWitnessBudget[\s\S]*?return refuse\(/,
  "the witness budget must fail closed once exhausted",
);
assert.match(
  clientMovementWitnessRecorder,
  /state\.spent = state\.spent \+ 1\s*state\.expiresAt = nil[\s\S]*?return true/,
  "a consumed witness must be single-use and count against the budget",
);
assert.match(
  clientMovementWitnessRecorder,
  /isInstalledIntegrationResource\(state\.resource\)[\s\S]*?state\.expiresAt = nil\s*return refuse\(/,
);
assert.match(server, /clientMovementWitnessTtlMs = 5000/);
assert.match(server, /clientMovementWitnessBudget = 4/);
assert.match(server, /clientMovementWitnessWindowMs = 60000/);
assert.match(server, /WailsSessionSecurityPrivate\.clientMovementWitnesses\[src\] = nil/);
const trustedPlayerStateReader = blockBetween(
  server,
  "local readTrustedPlayerState = (function()",
  "Wails.GetTrustedPlayerState = readTrustedPlayerState",
);
assert.match(trustedPlayerStateReader, /or x ~= x or y ~= y or z ~= z/);
assert.match(trustedPlayerStateReader, /math\.abs\(x\) >= math\.huge/);
assert.match(trustedPlayerStateReader, /type\(result\) == 'number' and result == result[\s\S]*math\.abs\(result\) < math\.huge/);
assert.match(trustedPlayerStateReader, /trustedPcall\(natives\.GetEntityVelocity, ped\)/);
assert.match(trustedPlayerStateReader, /verticalVelocity = velocityZ/);
assert.match(trustedPlayerStateReader, /verticalVelocity = verticalVelocity/);
const panelPlayerStateReader = blockBetween(
  server,
  "local function readPlayerState(playerId)",
  "local broadcastLiveState = (function()",
);
assert.match(
  panelPlayerStateReader,
  /state\.ped = nil[\s\S]*state\.vehicleStateKnown = nil[\s\S]*state\.verticalVelocity = nil/,
  "server-only fall evidence must never leak into the strict Panel live-state payload",
);
assert.match(trustedPlayerStateReader, /trustedPcall\(natives\.GetVehiclePedIsIn, ped, false\)/);
assert.match(trustedPlayerStateReader, /local inVehicle = vehicleEntity ~= 0 or anyVehicle/);
assert.match(trustedPlayerStateReader, /local vehicleStateKnown = vehicleProbeKnown or inVehicle/);
assert.match(trustedPlayerStateReader, /vehicleStateKnown = vehicleStateKnown/);

const trustedPlayerStateVehicleVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(trustedPlayerStateVehicleVm);
const trustedPlayerStateVehicleVector = `
  local vehicleValue, vehicleFails, anyVehicleValue = 0, false, false
  local WailsSessionSecurityPrivate = {
    resourceBootId = 'boot',
    ensureConnectionEpoch = function() return 9 end,
  }
  local trustedPcall = pcall
  function GetPlayerPed() return 100 end
  function GetEntityCoords() return { x = 1, y = 2, z = 3 } end
  function GetEntityHealth() return 200 end
  function GetVehiclePedIsIn()
    if vehicleFails then error('replication unavailable') end
    return vehicleValue
  end
  function IsPedInAnyVehicle() return anyVehicleValue end
  function IsPedSwimming() return false end
  function GetEntitySpeed(entity) return entity == 777 and 20 or 0.2 end
  function GetEntityModel() return 123 end
  function GetPlayerName() return 'Player' end
  function GetPlayerIdentifierByType() return 'license:test' end
  function GetPlayerPing() return 25 end
  function GetPedArmour() return 0 end
  function GetEntityHeading() return 90 end
  ${trustedPlayerStateReader}

  vehicleValue, vehicleFails, anyVehicleValue = 777, false, false
  local state = assert(readTrustedPlayerState(42))
  assert(state.status == 'IN_VEHICLE')
  assert(state.vehicleStateKnown == true)
  assert(state.vehicle and state.vehicle.speed == 20)

  vehicleValue, vehicleFails, anyVehicleValue = 0, false, true
  state = assert(readTrustedPlayerState(42))
  assert(state.status == 'IN_VEHICLE' and state.vehicleStateKnown == true)

  vehicleValue, vehicleFails, anyVehicleValue = 0, true, false
  state = assert(readTrustedPlayerState(42))
  assert(state.status == 'ON_FOOT' and state.vehicleStateKnown == false)

  vehicleValue, vehicleFails, anyVehicleValue = 0, false, false
  state = assert(readTrustedPlayerState(42))
  assert(state.status == 'ON_FOOT' and state.vehicleStateKnown == true)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(
    trustedPlayerStateVehicleVm,
    to_luastring(trustedPlayerStateVehicleVector),
  ),
  lua.LUA_OK,
  "trusted vehicle-state vector must compile",
);
const trustedPlayerStateVehicleStatus = lua.lua_pcall(trustedPlayerStateVehicleVm, 0, 1, 0);
const trustedPlayerStateVehicleError = trustedPlayerStateVehicleStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(trustedPlayerStateVehicleVm, -1));
assert.equal(
  trustedPlayerStateVehicleStatus,
  lua.LUA_OK,
  `trusted vehicle-state vector must run: ${trustedPlayerStateVehicleError}`,
);
assert.equal(lua.lua_toboolean(trustedPlayerStateVehicleVm, -1), true);
lua.lua_close(trustedPlayerStateVehicleVm);

const optionalNativeFastpath = "local natives = optional\n    if natives == nil then natives = optionalNatives() end";
assert.equal(trustedPlayerStateReader.split(optionalNativeFastpath).length, 2);
assert.equal((trustedPlayerStateReader.match(/optionalNatives\(/g) || []).length, 2);
const optionalReaderFactory = (source) => `function(context)
    local base = _ENV
    local _ENV = setmetatable({
        trustedPcall = function(...) context.trace[#context.trace + 1] = 'pcall'; return pcall(...) end,
        WailsSessionSecurityPrivate = { resourceBootId = 'boot', ensureConnectionEpoch = function(src)
            context.trace[#context.trace + 1] = 'epoch:' .. src; return 9
        end },
        _G = setmetatable({}, { __index = function(_, name)
            context.probes = context.probes + 1
            context.trace[#context.trace + 1] = 'probe:' .. name
            if context.probes == context.failAt then error(context.token, 0) end
            if context.missing then return false end
            return context.api[name]
        end }),
    }, { __index = function(_, name) return context.api[name] or base[name] end })
    ${source.replace("local function optionalNatives()", "local function optionalNatives()\n        context.calls = context.calls + 1")}
    return readTrustedPlayerState
end`;
const optionalNativeVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(optionalNativeVm);
const optionalNativeVector = `
local factories = {
    ${optionalReaderFactory(trustedPlayerStateReader.replace(optionalNativeFastpath, "local natives = optionalNatives()"))},
    ${optionalReaderFactory(trustedPlayerStateReader)},
}
local function encode(value, token)
    if value == token then return 'error-token' end
    if type(value) ~= 'table' then
        if type(value) == 'string' then value = value:gsub('^.-:%d+: ', '') end
        return type(value) .. ':' .. tostring(value)
    end
    local keys, parts = {}, {}
    for key in pairs(value) do keys[#keys + 1] = key end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    for _, key in ipairs(keys) do parts[#parts + 1] = tostring(key) .. '=' .. encode(value[key], token) end
    return '{' .. table.concat(parts, ',') .. '}'
end
local function execute(factory, old, mode, failAt)
    local context = { api = {}, trace = {}, calls = 0, probes = 0, token = {}, failAt = failAt,
        missing = mode == 'missing' }
    local function setApi(generation)
        for _, name in ipairs({ 'GetPlayerPed', 'GetEntityCoords', 'GetEntityHealth', 'GetVehiclePedIsIn',
            'IsPedInAnyVehicle', 'IsPedSwimming', 'GetEntitySpeed', 'GetEntityVelocity', 'GetSelectedPedWeapon',
            'GetAmmoInPedWeapon', 'GetEntityModel', 'GetPlayerName', 'GetPlayerIdentifierByType',
            'GetPlayerPing', 'GetPedArmour', 'GetEntityHeading' }) do
            context.api[name] = function(...)
                context.trace[#context.trace + 1] = name .. ':' .. generation .. ':' .. encode(table.pack(...), context.token)
                if mode == name then error(context.token, 0) end
                if name == 'GetPlayerPed' then return 100 end
                if name == 'GetEntityCoords' then
                    local x = 1
                    if mode == 'bad-coords' then x = false end
                    return { x = x, y = 2, z = 3 }
                end
                if name == 'GetEntityHealth' then return 200 end
                if name == 'GetVehiclePedIsIn' then return mode == 'vehicle' and 777 or 0 end
                if name == 'IsPedInAnyVehicle' or name == 'IsPedSwimming' then return false end
                if name == 'GetEntityVelocity' then return { z = -3 } end
                if name == 'GetSelectedPedWeapon' then return 453432689 end
                if name == 'GetPlayerName' then return 'Player-' .. generation end
                if name == 'GetPlayerIdentifierByType' then return 'license:test' end
                return generation
            end
        end
    end
    setApi(1)
    local reader, results = factory(context), {}
    local targets = table.pack(nil, false, 0, -1, 'bad', 42, 43, '44')
    for index = 1, targets.n do
        if index == 7 then setApi(2); context.missing = false end
        local result = table.pack(pcall(reader, targets[index]))
        results[#results + 1] = encode(result, context.token)
        if index <= 5 then assert(context.calls == 0 and context.probes == 0 and result.n == 2 and result[2] == nil) end
        if mode == 'healthy' and failAt == 0 and index >= 6 then
            assert(result[1] and result[2].id == tonumber(targets[index]))
            assert(result[2].speed == 1 and result[2].name == 'Player-' .. (index == 6 and 1 or 2),
                'optional natives remain the first snapshot; ordinary native calls stay fresh')
        end
        if index == 6 and failAt > 0 then
            assert(result.n == 2 and result[1] == false and result[2] == context.token,
                'an interrupted first snapshot propagates the original error')
        end
        if mode == 'missing' and index >= 6 and (failAt == 0 or index > 6) then
            assert(result[1] and result[2])
            if failAt == 0 then
                assert(result[2].speed == nil and result[2].verticalVelocity == nil,
                    'missing optional natives remain false-memoized after their globals appear')
            else
                assert(result[2].speed == 2 and result[2].verticalVelocity == -3,
                    'an interrupted first snapshot retries against the now available natives')
            end
        end
    end
    assert(context.calls == (old and 3 or (failAt > 0 and 2 or 1)), 'warm getter calls removed; failed initialization retries')
    assert(context.probes == 10 + failAt, 'identical first-use native probes and retry order')
    return table.concat(results, '|') .. '/' .. table.concat(context.trace, '|')
end
local cases = 0
for _, mode in ipairs({ 'healthy', 'missing', 'vehicle', 'bad-coords', 'GetPlayerPed', 'GetEntityCoords',
    'GetEntityVelocity', 'GetEntitySpeed', 'GetPlayerName' }) do
    for _, failAt in ipairs({ 0, 1, 5, 10 }) do
        assert(execute(factories[1], true, mode, failAt) == execute(factories[2], false, mode, failAt),
            mode .. '/' .. failAt)
        cases = cases + 1
    end
end
return cases
`;
const optionalNativeStatus = lauxlib.luaL_dostring(optionalNativeVm, to_luastring(optionalNativeVector));
assert.equal(optionalNativeStatus, lua.LUA_OK,
  `optional native cache fastpath must preserve the complete reader: ${lua.lua_tojsstring(optionalNativeVm, -1)}`);
assert.equal(lua.lua_tointeger(optionalNativeVm, -1), 36);
lua.lua_close(optionalNativeVm);

const requestInitHandler = blockBetween(
  server,
  "RegisterNetEvent('wails:requestInit')",
  "AddEventHandler('playerDropped', function()",
);
assert.match(requestInitHandler, /previousBoot ~= nil and previousBoot ~= bootGeneration/);
assert.match(requestInitHandler, /previousBrowser ~= browserGeneration/);
assert.match(requestInitHandler, /Client protection generation changed/);
assert.match(requestInitHandler, /sendClientInit\(src, false\)/);
assert.doesNotMatch(
  requestInitHandler,
  /sendClientInit\(src, true\)|local rotate\s*=/,
  "a client-supplied generation mismatch must never authorize in-place session rotation",
);
const sessionPlayerDroppedHandler = blockBetween(
  server,
  "AddEventHandler('playerDropped', function()",
  "WailsSessionSecurityPrivate.victimRestore = {",
);
assert.match(
  sessionPlayerDroppedHandler,
  /wailsEvidenceFinalizePartial\(pendingCapture\.captureId\)[\s\S]*disconnectedEvidence = \{[\s\S]*cached = true[\s\S]*pendingCapture\.promise:resolve\(disconnectedEvidence\)[\s\S]*wailsTransportDestroySession\(src\)/,
  "disconnect must finalize received evidence chunks before destroying the secure transport session",
);
const generationMismatchStart = requestInitHandler.indexOf("if (previousBoot ~= nil");
const generationCommitStart = requestInitHandler.indexOf(
  "WailsSessionSecurityPrivate.clientBootGenerations[src] = bootGeneration",
);
assert.ok(
  generationMismatchStart !== -1
    && generationCommitStart !== -1
    && generationMismatchStart < generationCommitStart,
  "generation mismatches must be rejected before either generation map is committed",
);

const heartbeatEventHandler = blockBetween(
  server,
  "AddEventHandler('machmaldieseseinedingoderso', function(plaintext, tag)",
  "CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))\n    while true do\n        Wait(CLIENT_HEARTBEAT_CHECK_INTERVAL_MS)",
);
assert.match(
  client,
  /return trustedTriggerServerEventInternal\(eventName, payload, payload:len\(\)\)/,
  "the direct Cfx event path must use msgpack's native buffer length, matching scheduler.lua",
);
assert.doesNotMatch(
  client,
  /return trustedTriggerServerEventInternal\(eventName, payload, #payload\)/,
  "the generic Lua length operator must not size a binary msgpack buffer",
);
assert.match(server, /local function describeHeartbeatPacketValue\(value\)/);
assert.match(server, /local function logMalformedHeartbeatPacket\(src, stage, plaintext, tag\)/);
assert.match(heartbeatEventHandler, /logMalformedHeartbeatPacket\(src, 'argument-shape', plaintext, tag\)/);
assert.match(heartbeatEventHandler, /logMalformedHeartbeatPacket\(src, 'plaintext-shape', plaintext, tag\)/);
assert.match(
  server,
  /Rejected malformed heartbeat packet \(%s; plaintext=%s; tag=%s\)/,
  "malformed heartbeat diagnostics must retain only the redacted type/length summary",
);
assert.match(heartbeatEventHandler, /local counterAdvance = counter - lastCounter/);
assert.match(heartbeatEventHandler, /local maxCounterAdvance = HEARTBEAT_COUNTER_INITIAL_MAX/);
assert.match(heartbeatEventHandler, /if counterAdvance > maxCounterAdvance then/);
assert.match(heartbeatEventHandler, /Client heartbeat counter jumped outside its time window/);
assert.match(heartbeatEventHandler, /timerElapsed\(acceptedTimer, heartbeatBatch\.issuedAt\)/);
assert.match(heartbeatEventHandler, /heartbeatLastCounterAt\[src\] = acceptedTimer/);
// A heartbeat from a source with no bound session is ignored, never escalated: an old chunk or
// anonymous junk on this public event may not disconnect the replacement session.
assert.match(heartbeatEventHandler, /if not sessionTokens\[src\] then return end/);
const heartbeatStaleSessionBlock = blockBetween(
  heartbeatEventHandler,
  "if not WailsSessionSecurityPrivate.matchesCurrentPublicSession(",
  "if not allowRequest(src, 'heartbeat') then",
);
assert.doesNotMatch(heartbeatStaleSessionBlock, /disconnectClientSession|reportAndBanPlayer/);
const heartbeatRateExhaustionBlock = blockBetween(
  heartbeatEventHandler,
  "if not allowRequest(src, 'heartbeat') then",
  "if type(tag) ~= 'string'",
);
assert.match(heartbeatRateExhaustionBlock, /WailsSessionSecurityPrivate\.disconnectClientSession/);
assert.match(heartbeatRateExhaustionBlock, /Heartbeat packet rate exceeded/);
assert.match(heartbeatRateExhaustionBlock, /return/);
assert.match(server, /heartbeat = \{ burst = 15, window = 10000 \}/);
assert.match(heartbeatEventHandler, /counter <= lastCounter/, "a replayed or out-of-order counter must be rejected");
assert.match(heartbeatEventHandler, /Client heartbeat replayed or arrived out of order/);
assert.match(heartbeatEventHandler, /Client heartbeat authentication failed/);
assert.doesNotMatch(
  heartbeatEventHandler.slice(0, heartbeatEventHandler.indexOf("local boundBootGeneration")),
  /reportAndBanPlayer\(src, 'AntiCheatTamper', 'Client heartbeat failed to authenticate'/,
);
assert.match(heartbeatEventHandler, /heartbeatCounters\[src\] = counter/);
assert.match(heartbeatEventHandler, /local acceptedAt = acceptedTimer/);
assert.match(heartbeatEventHandler, /heartbeatLastSeenAt\[src\] = acceptedAt/);
assert.match(heartbeatEventHandler, /heartbeatWebrtcProbes\[src\] = nil/);
assert.match(heartbeatEventHandler, /heartbeatMissPending\[src\] = nil/);
assert.match(heartbeatEventHandler, /heartbeatContainment\.restore\(src\)/);
assert.match(
  heartbeatEventHandler,
  /if noteAcceptedHeartbeat\([\s\S]*src,[\s\S]*acceptedAt,[\s\S]*clientReadyWitness,[\s\S]*securityPulsesReady,[\s\S]*policyCurrent,[\s\S]*schedulerGraceActive[\s\S]*\) then/,
);
assert.match(server, /local HEARTBEAT_READY_EVENT = 'wails:heartbeat:ready'/);
assert.match(server, /local REQUIRED_HEARTBEAT_SUCCESSES = 3/);
const noteAcceptedHeartbeatBlock = blockBetween(
  server,
  "local function noteAcceptedHeartbeat(",
  "WailsSessionSecurityPrivate.noteLiveStateCounterLead = function(",
);
assert.match(noteAcceptedHeartbeatBlock, /state\.heartbeatTotal = state\.heartbeatTotal \+ 1/);
assert.match(
  noteAcceptedHeartbeatBlock,
  /if clientReadyWitness then[\s\S]*state\.clientReadyConfirmed = true/,
);
assert.match(
  noteAcceptedHeartbeatBlock,
  /if state\.heartbeatTotal >= REQUIRED_HEARTBEAT_SUCCESSES\s*\n\s*and state\.liveStateEstablished\s*\n\s*and securityPulsesReady\s*\n\s*and policyCurrent\s*\n\s*and not state\.clientReadyConfirmed/,
);
assert.doesNotMatch(noteAcceptedHeartbeatBlock, /heartbeatTotal == REQUIRED_HEARTBEAT_SUCCESSES/);
assert.match(noteAcceptedHeartbeatBlock, /state\.clientReadyIssued = true/);
assert.match(
  noteAcceptedHeartbeatBlock,
  /TriggerClientEvent\(HEARTBEAT_READY_EVENT, src, sessionTokens\[src\], state\.heartbeatTotal\)/,
);
assert.match(server, /local function isClientDetectionReady\(src\)/);
assert.match(server, /return state ~= nil and state\.clientReadyIssued == true/);
assert.match(reportHandler, /if detectionType == 'AntiCheatTamper' then/);
assert.match(reportHandler, /not isClientDetectionReady\(src\)/);
assert.match(heartbeatEventHandler, /Client protection channels desynchronized\. Please reconnect/);
const heartbeatIdentityBindingBlock = blockBetween(
  heartbeatEventHandler,
  "local identityToken, identityTransportSessionId, identityTransportSessionEpochPart =",
  "if not allowRequest(src, 'heartbeat') then",
);
assert.match(
  heartbeatIdentityBindingBlock,
  /plaintext:match\('\^v9\|\(\[%w\]\+\)\|\(\[0-9a-f\]\+\)\|\(%d\+\)\|'\)/,
);
assert.match(heartbeatIdentityBindingBlock, /WailsSessionSecurityPrivate\.matchesCurrentPublicSession\(/);
assert.match(heartbeatIdentityBindingBlock, /identityToken,/);
assert.match(heartbeatIdentityBindingBlock, /identityTransportSessionId,/);
assert.match(heartbeatIdentityBindingBlock, /identityTransportSessionEpoch/);
// Still a plain return - an old chunk or anonymous junk on this public event may never disconnect
// the replacement session. The DEV diagnostic added above sits between the check and that return.
assert.match(heartbeatIdentityBindingBlock, /\n\s*return\s*\n\s*end/);
assert.doesNotMatch(heartbeatIdentityBindingBlock, /reportAndBanPlayer|disconnectClientSession/);
assert.ok(
  heartbeatEventHandler.includes(
    "'^v9|([%w]+)|([0-9a-f]+)|(%d+)|([%w]+)|([0-9a-f%-]+)|(%d+)|(%d+)|([^|]*)|([^|]*)|(%d+)|([01])|'",
  ),
  "server must parse only the session-, generation-, policy- and native-watch-bound v9 heartbeat tuple",
);
assert.doesNotMatch(heartbeatEventHandler, /plaintext:match\('\^v[1-8]\|/);
assert.match(heartbeatEventHandler, /type\(sessionPart\) ~= 'string'\s*\n\s*or #sessionPart ~= 32/);
assert.match(heartbeatEventHandler, /sessionPart ~= identityToken/);
assert.match(heartbeatEventHandler, /transportSessionIdPart ~= identityTransportSessionId/);
assert.match(heartbeatEventHandler, /transportSessionEpoch ~= identityTransportSessionEpoch/);
assert.match(heartbeatEventHandler, /validClientBootGeneration\(bootGeneration\)/);
assert.match(heartbeatEventHandler, /validBrowserGeneration\(browserGeneration\)/);
assert.match(heartbeatEventHandler, /local heartbeatPulse = tonumber\(heartbeatPulsePart\)/);
assert.match(heartbeatEventHandler, /local gameplayPulse = tonumber\(gameplayPulsePart\)/);
assert.match(heartbeatEventHandler, /local gameplayDecisionPulse = tonumber\(gameplayDecisionPulsePart\)/);
assert.match(heartbeatEventHandler, /isValidHeartbeatSecurityPulse\(gameplayPulse\)/);
assert.match(heartbeatEventHandler, /local nativeWatchPulse = tonumber\(nativeWatchPulsePart\)/);
assert.match(heartbeatEventHandler, /isValidHeartbeatSecurityPulse\(nativeWatchPulse\)/);
assert.match(heartbeatEventHandler, /configFingerprintPart:match\('\^%d\+:%d\+\$'\) == nil/);
assert.match(heartbeatEventHandler, /local liveStateCounter = tonumber\(liveStateCounterPart\)/);
assert.match(heartbeatEventHandler, /local clientReadyWitness = clientReadyPart == '1'/);
assert.ok(
  heartbeatEventHandler.indexOf("WailsSessionSecurityPrivate.matchesCurrentPublicSession(")
    < heartbeatEventHandler.indexOf("if not allowRequest(src, 'heartbeat') then")
    && heartbeatEventHandler.indexOf("if not allowRequest(src, 'heartbeat') then")
      < heartbeatEventHandler.indexOf("local key = heartbeatKeyForCounter(src, counter)")
    && heartbeatEventHandler.indexOf("local key = heartbeatKeyForCounter(src, counter)")
      < heartbeatEventHandler.indexOf("pcall(poly1305Mac, plaintext, key)"),
  "old-session packets must be ignored before rate accounting, key selection or MAC comparison",
);
assert.match(heartbeatEventHandler, /Client protection readiness was out of sequence/);
const heartbeatSecurityPulseBlock = blockBetween(
  server,
  "local HEARTBEAT_SECURITY_PULSE_MAX = 1000000000000",
  "RegisterNetEvent('machmaldieseseinedingoderso')",
);
assert.match(heartbeatSecurityPulseBlock, /local state = batch\.securityPulses/);
assert.match(heartbeatSecurityPulseBlock, /batch\.securityPulses = state/);
assert.match(heartbeatSecurityPulseBlock, /advanced = false/);
assert.match(heartbeatSecurityPulseBlock, /return true, nil, nil, allAdvanced/);
assert.match(heartbeatSecurityPulseBlock, /local HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS = 30000/);
assert.match(heartbeatSecurityPulseBlock, /local HEARTBEAT_CROSS_CHECK_PULSE_TIMEOUT_MS = 75000/);
assert.match(heartbeatSecurityPulseBlock, /local HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS = 6000/);
assert.match(
  heartbeatSecurityPulseBlock,
  /\{ key = 'gameplay', label = 'gameplay-thread', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS \}/,
);
assert.match(
  heartbeatSecurityPulseBlock,
  /\{ key = 'gameplayDecision', label = 'gameplay-decision-gate', timeout = HEARTBEAT_FAST_SECURITY_PULSE_TIMEOUT_MS \}/,
);
for (const pulseKey of ["heartbeat", "chunk", "global", "nativeExec", "crossCheck", "gameplay", "gameplayDecision"]) {
  assert.match(heartbeatSecurityPulseBlock, new RegExp(`key = '${pulseKey}'`));
}
assert.match(
  heartbeatSecurityPulseBlock,
  /if current > previous\.value then\s*\n\s*previous\.advanced = true/,
  "a carried nonzero pulse is not fresh session liveness; only post-baseline advancement earns readiness",
);
assert.match(heartbeatEventHandler, /validateHeartbeatSecurityPulses\(src, acceptedTimer/);
assert.match(heartbeatEventHandler, /Client protection watchdog became invalid/);
assert.match(heartbeatSecurityPulseBlock, /local function validateNativeWatchPulse\(/);
assert.match(heartbeatSecurityPulseBlock, /batch\.nativeWatchPulse/);
assert.match(heartbeatEventHandler, /validateNativeWatchPulse\(/);
assert.match(heartbeatEventHandler, /Client native-watch protection became invalid/);
assert.match(heartbeatEventHandler, /Client protection policy fingerprint mismatched/);
assert.match(heartbeatEventHandler, /Client evidence policy mismatched/);
assert.match(heartbeatEventHandler, /Client native-watch policy mismatched/);
const heartbeatPolicyLagBlock = blockBetween(
  heartbeatEventHandler,
  "if not policyCurrent then",
  "heartbeatCounters[src] = counter",
);
assert.match(
  heartbeatPolicyLagBlock,
  /local policyLagKey = tostring\(WailsSessionSecurityPrivate\.detectionConfigRevision\)/,
);
assert.doesNotMatch(
  heartbeatPolicyLagBlock,
  /local policyLagKey = tostring\(configRevision\)/,
  "client-controlled stale revisions must not reset the bounded policy-lag deadline",
);
assert.match(
  heartbeatEventHandler,
  /if livenessState\.clientReadyConfirmed and not clientReadyWitness then\s*\n\s*return WailsSessionSecurityPrivate\.disconnectClientSession\(/,
);
assert.match(heartbeatEventHandler, /heartbeatContainment\.isolate\(src\)/);
assert.doesNotMatch(
  heartbeatEventHandler,
  /reportAndBanPlayer\(src, 'AntiCheatTamper', 'Authenticated client (?:heartbeat|native-watch|protection|policy)/,
);
assert.match(heartbeatEventHandler, /heartbeatLiveStateCounters\[src\] = liveStateCounter/);
assert.match(
  server,
  /acceptedLiveStateCounter - heartbeatLiveStateCounter[\s\S]*liveStateHeartbeatCounterSlack/,
);
assert.match(
  heartbeatEventHandler,
  /noteLiveStateCounterLead\([\s\S]*if sustainedCounterLead then[\s\S]*disconnectClientSession\([\s\S]*Client protection channels desynchronized/,
);
assert.doesNotMatch(
  heartbeatEventHandler,
  /Encrypted live_state advanced without matching authenticated Lua heartbeat witness/,
  "cross-lane lag is containment/reconnect evidence, not sufficient proof for a permanent malformed-packet ban",
);
assert.match(heartbeatEventHandler, /tamperFinding:find\(/);
assert.match(heartbeatEventHandler, /if tamperCount > 0 then/);
assert.match(heartbeatEventHandler, /WailsSessionSecurityPrivate\.enforceAuthenticatedClientTamper\(/);
assert.match(
  heartbeatEventHandler,
  /if not handleHeartbeatDetectionReportWitness\(src, reportWitness\) then\s*\n\s*return\s*\n\s*end/,
);
assert.ok(
  heartbeatEventHandler.indexOf("pcall(poly1305Mac, plaintext, key)")
    < heartbeatEventHandler.indexOf("handleHeartbeatDetectionReportWitness(src, reportWitness)"),
  "the detection-report witness may only act after v8 Poly1305 authentication",
);
assert.ok(
  heartbeatEventHandler.indexOf("if tamperCount > 0 then")
    < heartbeatEventHandler.indexOf("handleHeartbeatDetectionReportWitness(src, reportWitness)")
    && heartbeatEventHandler.indexOf("handleHeartbeatDetectionReportWitness(src, reportWitness)")
      < heartbeatEventHandler.indexOf("if policyCurrent and not heartbeatContainment.restore(src) then"),
  "authenticated tamper/report findings must enter enforcement before heartbeat containment can be released",
);
assert.match(
  heartbeatEventHandler,
  /if heartbeatBatch and usedKeyIndex >= 256 then[\s\S]*heartbeatBatch\.keys = remainingKeys\s*\n\s*heartbeatBatch\.startCounter = counter/,
);

// Regression (2026-07-24, confirmed live false ban on join): sendClientInit must NOT seed
// heartbeatLastSeenAt at connect time. A freshly-connecting player on a content-heavy server can
// easily take longer than the ongoing miss threshold just to finish streaming in and start ticking
// Lua threads; seeding a "last seen" timestamp before any real heartbeat ever arrived made the
// periodic miss-check indistinguishable from "stopped heartbeating" and banned people on join.
assert.doesNotMatch(
  sendClientInitBlock,
  /heartbeatLastSeenAt\[src\] = os\.time\(\)/,
  "sendClientInit must not seed heartbeatLastSeenAt - it must only ever be set by a real accepted heartbeat",
);
assert.match(sendClientInitBlock, /crossChannelLiveness\[src\] = nil/);

// A joining or already-spawned player stays isolated until the full heartbeat/live-state/security
// readiness witness is MAC-confirmed, not merely until movement or one heartbeat is observed.
assert.match(server, /local HEARTBEAT_FIRST_MISS_GRACE_MS = 500000/);
const markSpawnedBlock = blockBetween(server, "local function markSpawnedIfMoved(src, state, now)", "local function sendClientInit");
assert.doesNotMatch(
  markSpawnedBlock,
  /restorePlayerFromSoloSession\(src, state\.spawnIsolation\)/,
  "markSpawnedIfMoved must not release spawnIsolation on its own - only the heartbeat handler or the heartbeatDeadline kick may",
);
assert.match(markSpawnedBlock, /state\.heartbeatDeadline = now \+ HEARTBEAT_FIRST_MISS_GRACE_MS/);
const newTransportWatchStateBlock = blockBetween(
  server,
  "local function newTransportWatchState(src)",
  "for _, playerId in ipairs(GetPlayers()) do\n    local src = tonumber(playerId)",
);
const existingPedIsolationBlock = blockBetween(
  newTransportWatchStateBlock,
  "if existingPed and existingPed ~= 0 then",
  "else",
);
assert.match(existingPedIsolationBlock, /state\.spawned = true/);
assert.match(existingPedIsolationBlock, /state\.initDeadline = now \+ TRANSPORT_INIT_TIMEOUT_MS/);
assert.match(existingPedIsolationBlock, /state\.heartbeatDeadline = now \+ HEARTBEAT_FIRST_MISS_GRACE_MS/);
assert.match(
  existingPedIsolationBlock,
  /state\.spawnIsolation = placePlayerInSoloSession\(src, SPAWN_SOLO_BUCKET_BASE, 'bootstrap', 100\)/,
);
assert.match(
  newTransportWatchStateBlock,
  /bootstrapIsolationReassertAt = now \+ WailsSessionSecurityPrivate\.BOOTSTRAP_ISOLATION_REASSERT_MS/,
);
assert.match(newTransportWatchStateBlock, /bootstrapIsolationChecks = 0/);
assert.match(newTransportWatchStateBlock, /bootstrapHitchGraceUsedMs = 0/);
assert.match(newTransportWatchStateBlock, /bootstrapStageLogs = \{\}/);
assert.match(newTransportWatchStateBlock, /logBootstrapStage\([\s\S]*'isolated'/);
assert.match(newTransportWatchStateBlock, /if not state\.spawnIsolation or not state\.spawnIsolation\.active then/);
assert.match(newTransportWatchStateBlock, /Client protection isolation failed/);
const bootstrapIsolationReassertBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.reassertBootstrapIsolation = function(src, state, now)",
  "local hexToBytesServer = (function()",
);
assert.match(server, /WailsSessionSecurityPrivate\.BOOTSTRAP_ISOLATION_REASSERT_MS = 2000/);
assert.match(server, /WailsSessionSecurityPrivate\.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS = 3/);
assert.match(bootstrapIsolationReassertBlock, /liveness and liveness\.clientReadyConfirmed/);
assert.match(
  bootstrapIsolationReassertBlock,
  /timerReached\(now, state\.bootstrapIsolationReassertAt\)/,
);
assert.match(
  bootstrapIsolationReassertBlock,
  /state\.bootstrapIsolationReassertAt = now \+ WailsSessionSecurityPrivate\.BOOTSTRAP_ISOLATION_REASSERT_MS/,
);
assert.match(
  bootstrapIsolationReassertBlock,
  /state\.bootstrapIsolationChecks = \(tonumber\(state\.bootstrapIsolationChecks\) or 0\) \+ 1/,
);
assert.match(
  bootstrapIsolationReassertBlock,
  /state\.bootstrapIsolationChecks % WailsSessionSecurityPrivate\.BOOTSTRAP_ISOLATION_ROTATE_EVERY_CHECKS == 0/,
);
assert.match(bootstrapIsolationReassertBlock, /local randomOffset = math\.random\(0, 65535\)/);
assert.match(bootstrapIsolationReassertBlock, /entry\.bucket = rotatedBucket/);
assert.match(bootstrapIsolationReassertBlock, /isolation\.soloBucket = rotatedBucket/);
assert.match(
  bootstrapIsolationReassertBlock,
  /entry\.bucket = previousBucket[\s\S]*isolation\.soloBucket = previousBucket[\s\S]*return false/,
  "a failed bucket rotation must restore the existing claim before failing closed",
);
assert.match(
  bootstrapIsolationReassertBlock,
  /if readOk and currentBucket == targetBucket then return true end/,
  "the 2-second guard must not churn a player who is already in the chosen solo bucket",
);
assert.match(
  bootstrapIsolationReassertBlock,
  /return WailsSessionSecurityPrivate\.applyIsolationTarget\(src, isolationState, targetBucket\)/,
);
const restartPlayerPreseedBlock = blockBetween(
  server,
  "for _, playerId in ipairs(GetPlayers()) do\n    local src = tonumber(playerId)",
  "heartbeatContainment.isolate = function(src)",
);
assert.match(restartPlayerPreseedBlock, /for _, playerId in ipairs\(GetPlayers\(\)\) do/);
assert.match(restartPlayerPreseedBlock, /transportWatch\[src\] = newTransportWatchState\(src\)/);
const serverLineEnding = server.includes("\r\n") ? "\r\n" : "\n";
const readyIsolationReleaseBlock = blockBetween(
  heartbeatEventHandler,
  "if livenessState.clientReadyConfirmed and policyCurrent",
  `end)${serverLineEnding}end`,
);
assert.match(readyIsolationReleaseBlock, /restorePlayerFromSoloSession\(src, state\.spawnIsolation\)/);
// With the Auto Clientloader on, admission (solo-bucket release) waits for every managed resource.
assert.match(
  heartbeatEventHandler,
  /if livenessState\.clientReadyConfirmed and policyCurrent\s*\n\s*and WailsSessionSecurityPrivate\.autoClientLoaderReleaseReady\(src\)\s*\n\s*then/,
);
// Gameplay reports before admission are ignored; self-protection, manual and external bans are not.
assert.match(
  server,
  /nonExemptibleDetections\[detectionType\] ~= true\s*\n\s*and detectionType ~= 'ExternalResource'\s*\n\s*and WailsSessionSecurityPrivate\.admittedAt\[src\] == nil/,
);
assert.match(readyIsolationReleaseBlock, /logBootstrapStage\([\s\S]*'bucket_released'/);
assert.ok(
  heartbeatEventHandler.indexOf("if tamperCount > 0 then")
    < heartbeatEventHandler.indexOf("if livenessState.clientReadyConfirmed and policyCurrent"),
  "an authenticated tamper finding must enter server-side classification before bootstrap isolation can be released",
);
assert.equal(
  [...heartbeatEventHandler.matchAll(/restorePlayerFromSoloSession\(src, state\.spawnIsolation\)/g)].length,
  1,
  "the heartbeat handler may release spawn isolation only inside the MAC-confirmed readiness block",
);

const watchdogLoopTail = blockBetween(
  server,
  "if not state.banning\n                            and not state.ready",
  "RegisterNetEvent('wails:transportInitFailed')",
);

// The readiness branch must stay independent of state.ready: the encrypted transport can become
// ready well before a player has actually spawned/heartbeated on a content-heavy server.
assert.match(
  watchdogLoopTail,
  /if not state\.banning\s*\n\s*and not state\.ready\s*\n\s*and WailsSessionSecurityPrivate\.timerReached\(now, state\.initDeadline\)/,
);
assert.match(watchdogLoopTail, /not liveness or not liveness\.clientReadyConfirmed/);
assert.match(
  server,
  /local liveness = crossChannelLiveness\[src\][\s\S]*not WailsSessionSecurityPrivate\.reassertBootstrapIsolation\(src, state, now\)[\s\S]*Client protection isolation could not be reasserted/,
);
assert.match(
  watchdogLoopTail,
  /WailsSessionSecurityPrivate\.timerReached\(now, state\.heartbeatDeadline\)/,
);
assert.match(watchdogLoopTail, /Client protection did not become ready/);
assert.match(
  watchdogLoopTail,
  /Please reconnect\.'\)\s*\n\s*end\s*\n\s*\n\s*if not state\.banning\s*\n\s*and \(not liveness or not liveness\.clientReadyConfirmed\)/,
  "the readiness branch must stay a sibling of the initDeadline check (closed with its own 'end' first), not nested inside it",
);
const bootstrapWatchdogLoop = blockBetween(
  server,
  "CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))\n    local LATE_INIT_SCAN_INTERVAL_MS = 1000",
  "RegisterNetEvent('wails:transportInitFailed')",
);
assert.ok(
  bootstrapWatchdogLoop.indexOf("WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(now)")
    < bootstrapWatchdogLoop.indexOf("timerReached(now, state.initDeadline)"),
  "the watchdog must account for its own scheduler delay before evaluating bootstrap deadlines",
);
assert.match(server, /bootstrapSchedulerHitchThresholdMs = 1000/);
assert.match(server, /bootstrapHitchGraceBudgetMs = 180000/);
assert.match(
  server,
  /applyBootstrapHitchGrace = function\(now, elapsed\)[\s\S]*state\.spawnDeadline[\s\S]*state\.initDeadline[\s\S]*state\.heartbeatDeadline[\s\S]*installedEventCompatibilityUntil/,
  "a bounded hitch allowance must cover every still-isolated bootstrap deadline and compatibility lane",
);

// A total heartbeat loss and selective one-lane suppression are both reconnect-only. Early
// isolation remains, while reconnect enforcement requires a sustained multi-pass confirmation.
// A watchdog interval delayed by FXServer itself must clear suspicion and open bounded grace.
const heartbeatMonitorLoop = blockBetween(
  server,
  "CreateThread(function() LPH_ATTRIBUTES(PRESET(FAST))\n    while true do\n        Wait(CLIENT_HEARTBEAT_CHECK_INTERVAL_MS)",
  "AddEventHandler(Wails.internalEvent('wails:transport:v2:violation')",
);
assert.match(
  heartbeatMonitorLoop,
  /for src, lastSeenAt in pairs\(heartbeatLastSeenAt\) do\s*\n\s*local checkOk, checkError = pcall\(function\(\)/,
  "one malformed player's monitor state must not kill the entire heartbeat watchdog thread",
);
assert.match(heartbeatMonitorLoop, /if not checkOk then/);
assert.match(heartbeatMonitorLoop, /Heartbeat monitor recovered from an internal check error/);
const heartbeatMissLoop = heartbeatMonitorLoop;
assert.match(heartbeatMissLoop, /WailsSessionSecurityPrivate\.disconnectClientSession\([\s\S]*Heartbeat timed out/);
assert.match(heartbeatMissLoop, /didLiveStateOutliveHeartbeat\(src, lastSeenAt, now\)/);
assert.match(heartbeatMissLoop, /Client protection channels desynchronized/);
assert.doesNotMatch(heartbeatMissLoop, /reportAndBanPlayer/);
// Owner target (2026-10-02): a lost heartbeat kicks after ~15s. The first stale observation lands
// within one check interval after the threshold, every further confirmation one check later. The
// threshold must also stay above twice the client's admitted send cadence, so one lost heartbeat
// plus jitter is containment-free.
{
  const num = (source, pattern, label) => {
    const match = source.match(pattern);
    assert.ok(match, `could not read ${label}`);
    return Number(match[1]);
  };
  const threshold = num(server, /^local CLIENT_HEARTBEAT_MISS_THRESHOLD_MS = (\d+)$/m, "miss threshold");
  const check = num(server, /^local CLIENT_HEARTBEAT_CHECK_INTERVAL_MS = (\d+)$/m, "check interval");
  const confirmations = num(server, /heartbeatMissConfirmations = (\d+),/, "miss confirmations");
  const clientSend = num(client, /^local HEARTBEAT_SEND_INTERVAL_MS = (\d+)$/m, "client send interval");
  const earliestKick = threshold + (confirmations - 1) * check;
  const latestKick = earliestKick + check;
  assert.ok(earliestKick >= 13000 && latestKick <= 17000,
    `heartbeat kick window ${earliestKick}-${latestKick}ms is not ~15s`);
  assert.ok(threshold > 2 * clientSend, "the miss threshold must tolerate one lost client heartbeat");
  assert.ok(confirmations >= 2, "a single stale observation must never kick on its own");
}
assert.match(server, /heartbeatMonitorHitchThresholdMs = 3500/);
assert.match(server, /heartbeatMonitorHitchGraceMs = 8000/);
assert.match(
  server,
  /noteHeartbeatMonitorTick = function\(now\)[\s\S]*elapsed > WailsSessionSecurityPrivate\.heartbeatMonitorHitchThresholdMs[\s\S]*openHeartbeatSchedulerGrace\(now\)/,
  "a delayed FXServer watchdog interval must open bounded grace and discard accumulated misses",
);
assert.match(
  server,
  /openHeartbeatSchedulerGrace = function\(now\)[\s\S]*for src in pairs\(heartbeatMissPending\)[\s\S]*heartbeatMissPending\[src\] = nil[\s\S]*for _, state in pairs\(crossChannelLiveness\)[\s\S]*resetCrossChannelDesyncConfirmations\(state\)/,
  "scheduler grace must clear every accumulated cross-channel suspicion, not only heartbeat misses",
);
assert.match(
  heartbeatMissLoop,
  /if schedulerGraceActive then\s*heartbeatMissPending\[src\] = nil\s*elseif WailsSessionSecurityPrivate\.timerElapsed\(now, lastSeenAt\)/,
  "the watchdog must reject its own delayed interval before judging any client heartbeat",
);
assert.match(server, /local heartbeatContainment = \{[\s\S]*bucketBase = 2050000000/);
assert.match(server, /heartbeatContainment\.isolate = function\(src\)/);
assert.match(server, /heartbeatContainment\.restore = function\(src\)/);
assert.match(
  heartbeatMissLoop,
  /pending = \{ lastSeenAt = lastSeenAt, confirmations = 1 \}[\s\S]*heartbeatMissPending\[src\] = pending[\s\S]*if not heartbeatContainment\.isolate\(src\) then/,
);
assert.match(
  heartbeatMissLoop,
  /pending\.confirmations >= WailsSessionSecurityPrivate\.heartbeatMissConfirmations[\s\S]*logProtectionChannelDesync[\s\S]*disconnectClientSession/,
  "a stale lane must survive the full confirmation budget before reconnect enforcement",
);
assert.match(
  heartbeatMissLoop,
  /heartbeatMissPending\[src\] = nil[\s\S]*local heartbeatBatch = heartbeatKeyBatches\[src\][\s\S]*local policyLagActive = heartbeatBatch ~= nil\s*\n\s*and heartbeatBatch\.policyLagCount ~= nil\s*\n\s*if not policyLagActive and not heartbeatContainment\.restore\(src\) then/,
  "the timeout monitor must never undo isolation owned by a stale authenticated policy heartbeat",
);
assert.doesNotMatch(heartbeatMissLoop, /startHeartbeatWebrtcProbe\(src, lastSeenAt\)/);
assert.match(server, /webrtcHeartbeatProbeRequiredHealthChecks = 2/);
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
assert.match(server, /sequence ~= WailsSessionSecurityPrivate\.webrtcHeartbeatProbeRequiredHealthChecks/);
assert.match(
  server,
  /probe\.healthChecks ~=\s*\n?\s*WailsSessionSecurityPrivate\.webrtcHeartbeatProbeRequiredHealthChecks - 1/,
);
assert.match(server, /Client liveness channels desynchronized\. Please reconnect/);
assert.doesNotMatch(server, /Heartbeat stopped while a Panel-requested WebRTC liveness probe remained connected/);
assert.match(client, /probeId = data\.probeId/);

const secureLiveStateHandler = blockBetween(
  server,
  "local function handleSecureLiveState(src, data)",
  "secureMessageHandlers.live_state = handleSecureLiveState",
);
assert.match(client, /local liveStateCounter = 0/);
const clientHeartbeatThreadBlock = blockBetween(
  client,
  "local function ensureHeartbeatThreadStarted()",
  "internalRegisterNetEvent(HEARTBEAT_KEY_REFILL_EVENT)",
);
assert.match(
  clientHeartbeatThreadBlock,
  /local heartbeatContextOk = clearCurrentDebugHook\('heartbeat'\)\s*\n\s*and verifySecurityCoroutineContext\('heartbeat'\)/,
);
assert.match(
  clientHeartbeatThreadBlock,
  /if heartbeatContextOk then\s*\n\s*securityThreadPulses\.heartbeat = securityThreadPulses\.heartbeat \+ 1/,
);
// Config witness reuse (Owner-Entscheidung 2026-10-09): a value may be reused only for an unchanged
// config - same tables, same revision, after admission - for at most four heartbeats in a row (widened from two on 2026-10-09), and a
// recompute is also drawn at random so the point cannot be predicted. Every guard is pinned: dropping
// one lets a changed policy keep reporting the old fingerprint or makes the lag unbounded.
assert.match(clientHeartbeatThreadBlock, /configFingerprint = detectionConfigFingerprint\(detectionConfig, witnessPolicyNow\)/);
for (const guard of [
  /witnessConfig == detectionConfig/,
  /witnessPolicy == witnessPolicyNow/,
  /witnessRevision == detectionConfigRevision/,
  /trustedSessionState\.sessionAdmittedAt ~= 0/,
  /witnessReuse < 4/,
  /Trusted\.math\.random\(1, 4\) ~= 1/,
  /witnessRevision, witnessReuse = detectionConfigRevision, 0/,
]) assert.match(clientHeartbeatThreadBlock, guard, `config witness reuse guard missing: ${guard}`);
assert.equal((clientHeartbeatThreadBlock.match(/detectionConfigFingerprint\(/g) || []).length, 1, 'the heartbeat computes the fingerprint in exactly one place');
assert.match(clientHeartbeatThreadBlock, /local plaintext = 'v9\|' \.\. Trusted\.table\.concat\(\{/);
for (const field of [
  "sessionToken", "transportSessionId", "Trusted.tostring(transportEpoch)", "clientBootGeneration",
  "heartbeatBrowserCapability or '-'", "heartbeatDetectionReportWitness()",
  "Trusted.tostring(liveStateCounter)", "clientFullyInitialized and '1' or '0'",
  "Trusted.tostring(detectionConfigRevision)", "configFingerprint",
  "Trusted.tostring(gameplayProofRevision)", "gameplayProofEnabled and '1' or '0'",
  "Trusted.tostring(nativeWatchRevision)", "nativeWatchExpectedEnabled and '1' or '0'",
]) {
  assert.ok(clientHeartbeatThreadBlock.includes(field), `heartbeat serializer must contain ${field}`);
}
assert.match(clientHeartbeatThreadBlock, /\}, '\|'\)/);
assert.match(clientHeartbeatThreadBlock, /clientProfiler\.record\('heartbeat-config'/);
assert.match(clientHeartbeatThreadBlock, /clientProfiler\.record\('heartbeat-mac'/);
assert.match(clientHeartbeatThreadBlock, /clientProfiler\.record\('heartbeat-send'/);
for (const pulse of [
  "heartbeat", "chunkEnvironment", "globalWatchdog", "nativeExecWatchdog", "nativeCrossCheck",
  "gameplayDecision", "nativeWatch",
]) {
  assert.match(clientHeartbeatThreadBlock, new RegExp(`securityThreadPulses\\.${pulse}`));
}
assert.match(clientHeartbeatThreadBlock, /GameplayThreadPulseReader[\s\S]*Trusted\.tostring\(gameplayThreadPulse\)/);
assert.doesNotMatch(clientHeartbeatThreadBlock, /Trusted\.tostring\(securityThreadPulses\.gameplayThread\)/);
assert.match(clientHeartbeatThreadBlock, /local tag = bytesToHex\(poly1305Mac\(plaintext, key\)\)/);
const clientPolicyFingerprintBlock = blockBetween(
  client,
  "local detectionConfigFingerprint = function(config, legacyPolicy) LPH_ATTRIBUTES(VM(NONE))",
  "local function isValidPolicyRevision",
);
const serverPolicyFingerprintBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.detectionConfigFingerprint = function(config, legacyPolicy) LPH_ATTRIBUTES(PRESET(FAST))",
  "WailsSessionSecurityPrivate.bytesToHex = (function()",
);
assert.doesNotMatch(clientPolicyFingerprintBlock, /table\.sort/);
assert.match(clientPolicyFingerprintBlock, /for index = 2, #keys do/);
for (const fingerprintBlock of [clientPolicyFingerprintBlock, serverPolicyFingerprintBlock]) {
  assert.match(fingerprintBlock, /local hash1, hash2 = 104729, 130363/);
  assert.match(fingerprintBlock, /local function orderedKeys\(value\)/);
  assert.match(fingerprintBlock, /local function visit\(value\)/);
  assert.match(fingerprintBlock, /local tag = value and 257 or 263/);
  assert.match(fingerprintBlock, /digestBytes\([^\n]*, 104729, 130363\)/, "strings digest from the string seed");
  assert.match(fingerprintBlock, /digestBytes\([a-zA-Z.]+\('%\.6f', value\), 7919, 7927\)/, "numbers digest their %.6f text from the number seed");
  assert.equal(
    (fingerprintBlock.match(/hash1 = \(hash1 \* 131 \+ (digest1|tag|count)\) % 2147483647\n\s*hash2 = \(hash2 \* 137 \+ (digest2|tag|count)\) % 2147483629/g) || []).length,
    fingerprintBlock === clientPolicyFingerprintBlock ? 6 : 4,
    "each scalar type and each table folds exactly once into both running hashes "
      + "(the client additionally folds a table's keys and scalar entries inline: one fold each)",
  );
}
// The inlined client folds must stay the digests visit() applies: the same seeds, the same
// signed-zero/NaN rule, and booleans as their tag on both hashes. test-heartbeat-crypto compares the
// result against the server on a full-size config; these pins name the rules that comparison relies on.
assert.equal((clientPolicyFingerprintBlock.match(/digestBytes\([a-z]+, 104729, 130363\)/g) || []).length, 3);
assert.equal((clientPolicyFingerprintBlock.match(/digestBytes\(fingerprintFormat\('%\.6f', [a-z]+\), 7919, 7927\)/g) || []).length, 3);
assert.match(clientPolicyFingerprintBlock, /local cacheable = key == key and key ~= 0\n/);
assert.match(clientPolicyFingerprintBlock, /local cacheable = entry == entry and entry ~= 0\n/);
assert.match(clientPolicyFingerprintBlock, /digest1 = entry and 257 or 263\n\s*digest2 = digest1\n/);
// The server recomputes the client's fingerprint from its own copy and compares; a disagreement
// disconnects every client. The two must therefore run the same arithmetic, written the same way:
// fengari (this repo's oracle) wraps integers at 32 bits where Lua 5.4 is exact, so only identical
// expressions are guaranteed to agree in both. digestBytes is compared textually, with the one
// permitted difference being the client's captured string.byte.
{
  const digestBody = (block) => {
    const start = block.indexOf("    local function digestBytes(value, digest1, digest2)");
    const end = block.indexOf("    local function orderedKeys(value)", start);
    assert.ok(start >= 0 && end > start, "digestBytes must precede orderedKeys in both fingerprints");
    return block.slice(start, end).replace(/fingerprintStringByte\(/g, "string.byte(");
  };
  assert.equal(
    digestBody(clientPolicyFingerprintBlock),
    digestBody(serverPolicyFingerprintBlock),
    "client and server must digest strings and numbers with the identical arithmetic",
  );
}
// Client only: digests are cached by value, which is exact because a value is immutable and a
// tampered entry is a different value. Two values share a table key without sharing a digest and
// must never be cached: 0 and -0.0 (one key, "%.6f" gives "0.000000" vs "-0.000000" in Lua 5.4), and
// NaN (not a valid key). fengari formats -0.0 as "0.000000", so the vector in test-heartbeat-crypto
// cannot observe the signed-zero case - this pin is the only guard for it.
assert.match(clientPolicyFingerprintBlock, /local cacheable = value == value and value ~= 0\n/);
assert.match(clientPolicyFingerprintBlock, /if cacheable then digest1, digest2 = number1\[value\], number2\[value\] end/);
assert.match(clientPolicyFingerprintBlock, /if digests\.string1 == nil or digests\.count > 16384 then/);
assert.match(client, /Trusted\.detectionFingerprintDigests = \{ count = 0 \}\n/);
assert.doesNotMatch(serverPolicyFingerprintBlock, /detectionFingerprintDigests/,
  "the server computes once per policy and has no reason to cache digests");
assert.match(clientPolicyFingerprintBlock, /local fingerprintStringByte, fingerprintFormat = Trusted\.string\.byte, Trusted\.string\.format/);
assert.equal(
  (clientPolicyFingerprintBlock.match(/Trusted\.string\.byte/g) || []).length,
  1,
  "string.byte must be captured into a local once, never indexed off Trusted per byte",
);
assert.match(heartbeatEventHandler, /configFingerprintPart ~= WailsSessionSecurityPrivate\.cachedDetectionConfigFingerprint\(\s*detectionConfig,\s*WailsSessionSecurityPrivate\.legacyDetectionPolicy,\s*WailsSessionSecurityPrivate\.detectionConfigRevision\s*\)/);
assert.match(
  clientHeartbeatThreadBlock,
  /if keyIndex >= 256 then[\s\S]*heartbeatKeyBatch = remainingKeys\s*\n\s*heartbeatBatchStartCounter = heartbeatCounter/,
);
const gameplayLeaseBlock = blockBetween(
  client,
  "local securityThreadPulses = {",
  "local MAX_PENDING_LIVE_STATE_DEVLOGS",
);
const gameplayCycleAuthorityBlock = blockBetween(
  client,
  "local waitForGameplayDetection, commitGameplayDetection = (function() LPH_ATTRIBUTES(PRESET(FAST))",
  "updatePublicNativeEntry('Wait', Trusted.PublicSurface.deny)",
);
assert.match(gameplayLeaseBlock, /gameplayThread = 0/);
assert.match(gameplayLeaseBlock, /gameplayDecision = 0/);
assert.match(gameplayLeaseBlock, /nativeWatch = 0/);
assert.match(
  gameplayCycleAuthorityBlock,
  /registerGameplayWorkerOwner[\s\S]*local function waitFn\(workerName, duration, resumeOnly\)[\s\S]*Trusted\.Citizen\.Wait\(duration\)[\s\S]*Trusted\.debug\.getinfo\(2, 'f'\)[\s\S]*runAuthorityFence\(gameplayCycleLabel\(workerName, 'worker:'\)\)[\s\S]*record\.thread == runningThread[\s\S]*record\.ticket = sequence\s*\n\s*record\.ticketCaller = caller/,
);
assert.match(
  gameplayCycleAuthorityBlock,
  /gameplay-cycle-commit[\s\S]*record\.ticket = 0[\s\S]*gameplay-completion-fence[\s\S]*if cycleOk ~= true then[\s\S]*reportScriptError\('gameplay-worker:'[\s\S]*if advancedWorkers >= 13 then\s*\n\s*if rosterAdvanced\(\) then\s*\n\s*commitRoster\(\)\s*\n\s*aggregate = aggregate \+ 1/,
);
// One private record per worker; the triplicated capsules and their five-way votes are gone for
// good (owner decision 2026-10-01: detect, never repair). Their absence is pinned so a later
// change cannot quietly bring back the cost without the decision.
assert.match(gameplayCycleAuthorityBlock, /local records = \{\}/);
assert.doesNotMatch(gameplayCycleAuthorityBlock, /progressA|ownersA|pendingA|MajorityFive|materializeCycle|materializeProgress/);
assert.match(
  client,
  /if authorityA == authorityB and authorityA == authorityC\s*\n\s*and authorityA == authorityD and authorityA == authorityE\s*\n\s*and isDetectionEnabled == authorityA\s*\n\s*and Trusted\.type\(authorityA\) == 'function'\s*\n\s*then\s*\n\s*return authorityA\(name\)/,
  "the enabled() gate must keep its exact agreement fast path",
);
// The shared cycle machinery runs at ~35 fence passes per second and carries PRESET(FAST) for that
// reason. JIT keeps the block inside the VM and only relaxes its bytecode passes - it must never
// become VM(NONE) here, which would lift this block out of the VM entirely.
assert.match(
  client,
  /local waitForGameplayDetection, commitGameplayDetection = \(function\(\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/,
);
assert.doesNotMatch(gameplayCycleAuthorityBlock, /VM\(NONE\)/);
// The concession stops at the shared machinery. Detection bodies are what an attacker most wants
// to read, so they stay on the default preset until a measurement says otherwise.
// antiPlayerCrasher's poll interval is coupled to its own sample window, and the coupling is a
// trap: the counter resets whenever more than 1000ms passed since the first invalid sample, and a
// report needs three of them. The third sample lands at twice the interval, so an interval above
// 500ms makes the counter reset forever and silently disables the detection entirely - no error,
// no finding, just a check that can never fire again. The lower bound matters too: the report also
// requires at least 100ms between the first and third sample.
{
  const crasherInterval = client.match(
    /waitForGameplayDetection\('antiPlayerCrasher', Trusted\.math\.random\((\d+), (\d+)\)\)/,
  );
  assert.ok(crasherInterval, "antiPlayerCrasher must keep a randomized poll interval");
  const sampleWindow = client.match(
    /if invalidSamples == 0[\s\S]*?% 4294967296 > (\d+)/,
  );
  assert.ok(sampleWindow, "antiPlayerCrasher must keep its documented sample window");
  const minInterval = Number(crasherInterval[1]);
  const maxInterval = Number(crasherInterval[2]);
  const windowMs = Number(sampleWindow[1]);
  const minimumAgeMs = 100;
  assert.ok(minInterval > 0 && minInterval <= maxInterval, "interval bounds must be ordered");
  // Both values are read from the source so the relationship is checked, not the numbers. The
  // third sample lands at twice the interval; if that is not comfortably inside the window the
  // counter resets forever and the detection stops firing without any error or finding.
  assert.ok(
    2 * maxInterval < windowMs,
    `a ${maxInterval}ms poll cannot collect three samples inside a ${windowMs}ms reset window`,
  );
  // The meaningful quantity is slack over the worst-case third sample (two full polls), not a
  // multiple of the interval itself. Half a poll of slack absorbs ordinary Citizen.Wait overshoot,
  // which lands within a frame or two in steady state; the pathological multi-second scheduler
  // hitches happen during load, where there is no invalid rappel task to sample anyway.
  assert.ok(
    windowMs - 2 * maxInterval >= maxInterval / 2,
    `only ${windowMs - 2 * maxInterval}ms of slack over the worst-case third sample at ${2 * maxInterval}ms`,
  );
  assert.ok(
    2 * minInterval >= minimumAgeMs,
    `a ${minInterval}ms poll reaches the third sample before the ${minimumAgeMs}ms minimum age`,
  );
}
for (const hotWorker of ["antiPlayerCrasher", "aimBot"]) {
  assert.doesNotMatch(
    client,
    new RegExp(`'${hotWorker}'[^\\n]*\\n[\\s\\S]{0,200}?PRESET\\(FAST\\)`),
    `${hotWorker}'s body must not be downgraded to a JIT block without a profile backing it`,
  );
}
// The live-state sampler body is the client's one strictly periodic item (1/s, no jitter) and carries
// PRESET(FAST) (owner decision 2026-10-10); it must stay inside the VM, never VM(NONE).
assert.match(
  client,
  /profilerScopeBegin\('liveState'\) end[\s\S]{0,420}?Trusted\.pcall\(function\(\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/,
  "the live-state sampler body carries PRESET(FAST)",
);

// A worker whose whole body sits behind one policy switch must back off while that switch is off.
// aimBot did not, so with AimBot disabled in the panel the single most frequent worker in the
// client still took a full authority-fence pass 9.5 times a second to look at its own gate and do
// nothing - while its four siblings had all had this backoff for a long time. The asymmetry was
// invisible because nothing looked at these workers side by side.
for (const [worker, gate] of [
  ["aimBot", "aimBotActive"],
  ["antiPlayerCrasher", "antiPlayerCrasherActive"],
  ["noClipV1V15", "noClipActive"],
  ["noClipLegacy", "noClipActive"],
]) {
  assert.match(
    client,
    new RegExp(
      String.raw`commitGameplayDetection\('` + worker + String.raw`'[^\n]*\)\s*(?:\n\s*--[^\n]*)*\n\s*`
        + `if not ${gate}` + String.raw`[^\n]*then Trusted\.Citizen\.Wait\(\d+\) end`,
    ),
    `${worker} must stop polling at full rate while its policy switch is off`,
  );
}

// aimbot-steady-fov is a TWO-stage confirmation, and the stages multiply. One ledger strike costs
// `samplesPerStrike` consecutive worker cycles, and the ledger then needs `threshold` strikes
// inside a window that starts at the FIRST strike - strikeLedger resets on
// `(now - startedAt) > windowMs`, so it is a fixed window, not a rolling one. The real cost to
// confirm is therefore interval * samplesPerStrike * (threshold - 1), and it has to fit at the
// SLOW end of the worker's own jitter, not at its mean.
//
// It did not. At 135ms the cost is 135*10*4 = 5400ms against a 5000ms window, so the check could
// not confirm at all whenever the random intervals ran slow, and even the 105ms mean consumed 84%
// of the window. That is a detection failing on a dice roll, which no amount of testing at one
// fixed interval would surface - hence deriving it here instead of pinning the numbers.
{
  // aimBot polls adaptively: the fast bound applies while the player is aiming, which is the only
  // state either half of this detection can fire in, and so the only state a sample is judged in.
  // The derivation below therefore uses the FAST upper bound - a slow sample is never evaluated.
  const aimInterval = client.match(
    /aimIntervalFast and Trusted\.math\.random\((\d+), (\d+)\) or Trusted\.math\.random\((\d+), (\d+)\)/,
  );
  assert.ok(aimInterval, "aimBot's sampling interval must stay readable for this derivation");
  assert.ok(
    Number(aimInterval[3]) > Number(aimInterval[2]),
    "aimBot's slow bound must actually be slower than its fast one",
  );
  const samplesPerStrike = client.match(/state\.aimInternalStrikes >= (\d+) then/);
  assert.ok(samplesPerStrike, "aimbot-steady-fov's per-strike sample count must stay readable");
  const ledger = client.match(
    /'AimBot', 'aimbot-steady-fov', (\d+), (\d+),/,
  );
  assert.ok(ledger, "aimbot-steady-fov's confirm threshold and window must stay readable");

  const worstCaseIntervalMs = Number(aimInterval[2]);
  const perStrike = Number(samplesPerStrike[1]);
  const threshold = Number(ledger[1]);
  const windowMs = Number(ledger[2]);
  const worstCaseMs = worstCaseIntervalMs * perStrike * (threshold - 1);

  assert.ok(
    worstCaseMs <= windowMs,
    `aimbot-steady-fov cannot confirm at the slow end of its own jitter: ${worstCaseIntervalMs}ms `
      + `* ${perStrike} samples * ${threshold - 1} further strikes = ${worstCaseMs}ms, `
      + `window is ${windowMs}ms`,
  );
  // And the other direction, so a future violation cannot be "fixed" by widening the window until
  // unrelated, minutes-apart events accumulate into a ban.
  assert.ok(
    windowMs <= worstCaseMs * 3,
    `aimbot-steady-fov's ${windowMs}ms window is far wider than the ${worstCaseMs}ms it needs, `
      + "which stops it being a confirmation window at all",
  );
  // The fast bound above is the only interval that matters, and that is true only while the three
  // guards below hold. Without them the slow phase is a detection hole rather than a saved fence
  // crossing:
  //   1. A slow sample is never judged. `delta > 12.0` is the camera movement BETWEEN two samples,
  //      so across half a second it describes an ordinary fast turn rather than a snap.
  //   2. Judging resumes only after a full suppression window of uninterrupted fast sampling. The
  //      suppression evidence (recoil task 299, a collision normal, a weapon change) is recorded by
  //      this worker itself, so a transient that fell inside the slow phase was never seen and
  //      could not suppress the aim that follows it.
  //   3. Both accumulators are cleared across the gap, so a streak measured before it cannot be
  //      completed after it.
  assert.match(
    client,
    /local aimMayJudge = aimIntervalFast and aimFastSince ~= 0\s*\n\s*and \(now - aimFastSince\) % 4294967296 >= \d+/,
    "aimBot must gate judgement on a fast sample that has already run for a settling window",
  );
  const aimWarmupMs = Number(
    client.match(/and \(now - aimFastSince\) % 4294967296 >= (\d+)/)[1],
  );
  const aimSuppressionWindows = [
    ...client.matchAll(/\(now - state\.aimLast\w+\) % 4294967296 <= (\d+)/g),
  ].map((m) => Number(m[1]));
  assert.ok(aimSuppressionWindows.length >= 3, "aimBot's suppression windows must stay readable");
  assert.ok(
    aimWarmupMs >= Math.max(...aimSuppressionWindows),
    "aimBot's " + aimWarmupMs + "ms warm-up is shorter than its widest "
      + Math.max(...aimSuppressionWindows) + "ms suppression window, so a transient missed while "
      + "polling slowly could still produce a finding it should have suppressed",
  );
  assert.match(
    client,
    /elseif not aimMayJudge then\s*\n(?:\s*--[^\n]*\n)*\s*state\.aimSnap = 0/,
    "aimBot must drop the snap streak across a cadence gap it never measured over",
  );
  assert.match(
    client,
    /if not aimMayJudge then\s*\n\s*state\.aimSteadyFrames = 0\s*\n\s*state\.aimLastFov = 0\s*\n\s*return/,
    "aimBot must clear the steady-FOV accumulators across a cadence gap and skip that path",
  );
  // The suppression timestamps themselves must keep updating on every cycle, fast or slow - that
  // is what lets a resuming fast phase trust evidence gathered during the slow one.
  assert.ok(
    client.indexOf("state.aimLastWeapon = weapon")
      < client.search(/if not aimMayJudge then\s*\n\s*state\.aimSteadyFrames = 0/),
    "aimBot's suppression timestamps must be refreshed before the not-judging early return",
  );

// The regex pins above describe the adaptive cadence; this runs it. The state machine is lifted
// verbatim out of the worker and driven through the transitions that decide whether the slow phase
// is a saved fence crossing or a detection hole: aiming starts, aiming stops, aiming resumes, and
// a suppression transient that lands inside the slow phase.
//
// What has to hold is one property: between the instant aiming begins and the first sample that is
// judged, at least one full suppression window of fast samples must have elapsed. Everything the
// detection suppresses on - recoil, a collision, a weapon change - is recorded by this worker, so
// that window is exactly how long it takes for its evidence to be trustworthy again.
const aimCadenceMachine = blockBetween(
  client,
  "local aimingNow = freeAiming == true",
  "if freeAiming and rotation",
);
const aimCadenceVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(aimCadenceVm);
const aimCadenceVector = `
  local FAST_MAX, SLOW_MIN = ${Number(/random\((\d+), (\d+)\) or/.exec(client)[2])}, 400
  local aimPollFast, aimFastSince = true, 0

  -- One worker cycle, driven with the cadence the machine itself selected on the previous one.
  local function step(now, freeAiming, camActive)
    local aimIntervalFast = aimPollFast
    local native = function(name) if name == 'IsAimCamActive' then return camActive end end
${aimCadenceMachine.split("\n").map((l) => `    ${l.replace(/^\s{20}/, "")}`).join("\n")}
    return aimMayJudge, aimIntervalFast
  end

  -- Not aiming: never judged, and the cadence drops to slow immediately.
  local now = 0
  for _ = 1, 20 do
    now = now + FAST_MAX
    local judged = step(now, false, false)
    assert(judged == false, 'a sample taken while not aiming must never be judged')
  end
  assert(aimPollFast == false, 'the cadence must be slow while nobody is aiming')

  -- Aiming begins. The first sample after it still followed a SLOW wait, so it cannot be judged -
  -- its camera delta spans that whole slow interval and would read as a snap.
  now = now + SLOW_MIN
  local judged, wasFast = step(now, true, false)
  assert(wasFast == false and judged == false, 'the transition sample must not be judged')

  -- From here on the wait is fast. Count how long until judging is allowed.
  local startedAimingAt = now
  local firstJudgedAt = nil
  for _ = 1, 60 do
    now = now + FAST_MAX
    local ok = step(now, true, false)
    if ok and not firstJudgedAt then firstJudgedAt = now end
  end
  assert(firstJudgedAt, 'judging must resume while the player keeps aiming')

  -- The property. WIDEST_SUPPRESSION is the longest window this detection suppresses over, so a
  -- transient that landed in the slow phase can no longer be relevant by the time judging resumes.
  local WIDEST_SUPPRESSION = ${Math.max(
    ...[...client.matchAll(/\(now - state\.aimLast\w+\) % 4294967296 <= (\d+)/g)].map((m) => Number(m[1])),
  )}
  assert(
    firstJudgedAt - startedAimingAt >= WIDEST_SUPPRESSION,
    'judging resumed only ' .. (firstJudgedAt - startedAimingAt)
      .. 'ms after aiming began, inside the ' .. WIDEST_SUPPRESSION .. 'ms suppression window'
  )

  -- Aiming stops for a single sample and resumes: the warm-up must be paid again, not skipped
  -- because the fast cadence had been running moments earlier.
  now = now + FAST_MAX
  step(now, false, false)
  now = now + SLOW_MIN
  step(now, true, false)
  local resumedAt, secondJudgedAt = now, nil
  for _ = 1, 60 do
    now = now + FAST_MAX
    local ok = step(now, true, false)
    if ok and not secondJudgedAt then secondJudgedAt = now end
  end
  assert(secondJudgedAt, 'judging must resume after a break in aiming')
  assert(
    secondJudgedAt - resumedAt >= WIDEST_SUPPRESSION,
    'a resumed aim skipped its warm-up'
  )

  -- Aim-camera-only counts as aiming: the steady-FOV half of this detection runs on IsAimCamActive,
  -- so treating it as idle would leave that half polling at the slow rate while it can fire.
  now = now + FAST_MAX * 40
  step(now, false, false)
  assert(aimPollFast == false)
  now = now + SLOW_MIN
  step(now, false, true)
  assert(aimPollFast == true, 'the aim camera alone must raise the cadence')
`;
const aimCadenceStatus = lauxlib.luaL_dostring(aimCadenceVm, to_luastring(aimCadenceVector));
const aimCadenceError = aimCadenceStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(aimCadenceVm, -1));
lua.lua_close(aimCadenceVm);
assert.equal(
  aimCadenceStatus,
  lua.LUA_OK,
  `aimBot adaptive cadence regression failed: ${aimCadenceError}`,
);
console.log("aimBot adaptive cadence (real Lua VM): PASS");

// The gameplay fence's owner validator and both late authority fences used to elect their
// references by a five-way vote, pinned here as an exhaustive equivalence between two formulations
// of that vote. Since 2026-10-01 nothing votes any more: each reference is captured once and
// compared (scripts/test-lean-fences.mjs runs the shipped blocks). Pin that the vote stays gone.
assert.doesNotMatch(client, /local function ownerMajorityFive\(|gameplayMajorityFive|makeOwnerValidator/);
  // The derivation above is only valid while the ledger window is anchored at the first strike.
  assert.match(
    client,
    /if startedAt == nil or \(now - startedAt\) % 4294967296 > windowMs then\s+count, startedAt = 0, now/,
    "strikeLedger must stay a fixed window anchored at the first strike",
  );

// The per-call capsule constructors went away with the capsules themselves (single private record
// per worker since 2026-10-01); pinned absent in the cycle-fence block checks above.

// The profiler instrumentation ships off, and every call site stays behind a switch. Shipping it
// on is silent - the scopes cost about ten virtualized operations plus a native transition
// roughly two hundred times a second and produce nothing unless someone is recording - so it is
// exactly the kind of thing that gets left enabled after a measuring build.
assert.match(
  client,
  /\nTrusted\.PROFILER_SCOPES_BUILD = false\n/,
  "the profiler instrumentation must ship disabled",
);
// DevMode turns the scopes on without a rebuild, from the authenticated envelope and from the
// policy snapshot - both places clientDevMode is assigned, or a live Panel toggle would leave
// the two disagreeing.
assert.equal(
  (client.match(/Trusted\.PROFILER_SCOPES = Trusted\.PROFILER_SCOPES_BUILD or clientDevMode == true/g) || []).length,
  2,
  "both clientDevMode assignments must re-derive the profiler scope state",
);
// Begin and End are gated on DIFFERENT flags on purpose. Several workers hold a scope open across
// their Citizen.Wait, so gating both on the live switch would skip an End for a Begin that already
// happened and leave that coroutine's nesting wrong for the rest of the session. The End latch is
// set when a scope actually opens and never cleared.
assert.match(client, /Trusted\.PROFILER_SCOPES_ANY = true/);
assert.match(
  client,
  /if not Trusted\.pcall\(natives\.enter, name\) then return end\s*\n(?:\s*--[^\n]*\n)*\s*Trusted\.PROFILER_SCOPES_ANY = true/,
  "the End gate must latch only once a scope has actually opened",
);
{
  const ungated = client
    .split("\n")
    .map((line, index) => [index + 1, line])
    .filter(([, line]) => /^\s*Trusted\.profilerScope(Begin|End)\(/.test(line));
  assert.deepEqual(
    ungated.map(([lineNumber]) => lineNumber),
    [],
    "every profiler scope call must sit behind its gate",
  );
  const begins = (client.match(/if Trusted\.PROFILER_SCOPES then Trusted\.profilerScopeBegin/g) || []).length;
  const ends = (client.match(/if Trusted\.PROFILER_SCOPES_ANY then Trusted\.profilerScopeEnd/g) || []).length;
  assert.ok(begins >= 20 && ends >= 20, "the gated profiler scopes went missing rather than being gated");
  assert.equal(
    (client.match(/if Trusted\.PROFILER_SCOPES then Trusted\.profilerScopeEnd/g) || []).length,
    0,
    "an End gated on the live switch can be skipped for a Begin that already ran",
  );
}
}
assert.match(gameplayCycleAuthorityBlock, /gameplay-cycle-witness/);
assert.match(gameplayCycleAuthorityBlock, /gameplay-cycle-commit/);
assert.match(gameplayCycleAuthorityBlock, /legacy-authority-fence-mirror/);
assert.doesNotMatch(gameplayCycleAuthorityBlock, /issueCycle|verifyOrConsumeCycle|consumeCycle/);
assert.doesNotMatch(gameplayCycleAuthorityBlock, /Trusted\.next, securityThreadPulses\.gameplayWorkers/);
assert.match(gameplayCycleAuthorityBlock, /workerName == 'nativeInvariant'[\s\S]*workerName == 'resourceLiveness'/);
assert.match(gameplayCycleAuthorityBlock, /GameplayThreadPulseReader/);
assert.doesNotMatch(client, /waitForGameplayDetection\([^\n]*nil/);
assert.match(gameplayLeaseBlock, /updatePublicNativeEntry\('Wait', Trusted\.PublicSurface\.deny\)/);
assert.match(
  client,
  /local isDetectionEnabled = function\(detectionType\)\s*\n\s*securityThreadPulses\.gameplayDecision = securityThreadPulses\.gameplayDecision \+ 1\s*\n\s*return trustedIsEnabledBody\(detectionType\)/,
);
assert.match(noclipDraft, /threadRuntime\.create\(function\(\)/);
assert.match(noclipDraft, /local function resetCurrentNoClip\(ped, preserveEvidence\)/);
assert.match(noclipDraft, /if preserveEvidence == true then return end/);
assert.match(noclipDraft, /resetCurrentNoClip\(ped, true\)/);
assert.match(
  noclipDraft,
  /waitForGameplayDetection\('noClipV1V15', slotClock\.cycle\(\)\)[\s\S]*local noClipActive = isDetectionEnabled\('NoClip'\)[\s\S]*commitGameplayDetection\('noClipV1V15'[\s\S]*Trusted\.Citizen\.Wait\(9000\)/,
  "NoClip must decide policy after its trusted boundary and retain a post-commit disabled idle",
);
assert.match(predecessorNoClip, /local noClipActive = legacyNcEnabled\(\)/);
assert.match(predecessorNoClip, /commitGameplayDetection\('noClipLegacy'[\s\S]*Trusted\.Citizen\.Wait\(8000\)/);
assert.match(
  predecessorNoClip,
  /if legacyNc\.ped ~= ped then[\s\S]*if legacyNc\.lastSample == nil then[\s\S]*elseif legacyNc\.wasInVehicle ~= inVehicle then/,
  "a live ped generation change must preserve legacy NoClip movement continuity",
);
assert.doesNotMatch(client, /waitForNoClipActivation/);
assert.match(client, /waitForGameplayDetection\('legacyMain', slotClock\.cycle\(\)\)/);
// Before admission luaMenu only cycles (1s, no check) so the gameplay pulse cannot hold a join.
assert.match(
  client,
  /waitForGameplayDetection\(\s*'luaMenu',\s*trustedSessionState\.sessionAdmittedAt == 0 and 1000 or Trusted\.math\.random\(8500, 11500\)\s*\)/,
);
assert.match(client, /if trustedSessionState\.sessionAdmittedAt ~= 0 and enabled\('AntiLuaMenu'\) then/);
assert.match(
  client,
  /waitForGameplayDetection\(\s*'executorSampler',\s*trustedSessionState\.sessionAdmittedAt == 0 and 1000 or Trusted\.math\.random\(4900, 5100\)\s*\)[\s\S]*local active = trustedSessionState\.legacyDetectionPolicy\.NoCarKill == true[\s\S]*commitGameplayDetection\('executorSampler', true\)[\s\S]*if not active then Trusted\.Citizen\.Wait\(9000\) end/,
  "the executor sampler must decide policy only after its trusted boundary and idle after commit",
);
// The E1-E6 executor cursor-warp family was removed entirely (2026-08-31, owner decision), so its
// worker, its three helpers, its state and its five-vote authority entries must all be gone rather
// than merely disabled. Pinned because a partial removal is the dangerous shape: a surviving fence
// entry for a worker that never runs would fail the authority vote, and a surviving state field
// would be reset forever by a detector nobody can enable.
for (const removed of [
  "executorDetection",
  "anyLegacyExecutorCheckEnabled",
  "resetOtherExecutorFlags",
  "legacyExecutorFlag",
  "executorFlags",
  "executorLastMouseMove",
  "executorScreenAt",
]) {
  assert.doesNotMatch(
    client,
    new RegExp(`\b${removed}\b`),
    `${removed} is left over from the removed E1-E6 family`,
  );
}
// The toggles themselves must not come back through the panel either.
for (const toggle of ["E1", "E2", "E3", "E4", "E5", "E6"]) {
  assert.doesNotMatch(
    client,
    new RegExp(`enabled\('${toggle}'\)`),
    `${toggle} is still read by the client`,
  );
}
assert.match(
  client,
  /waitForGameplayDetection\(\s*\n\s*'aimBot',\s*\n\s*aimIntervalFast and Trusted\.math\.random/,
  "aimBot must still cross the trusted cycle boundary on every sample, at either cadence",
);
assert.match(client, /local nextLiveStateCounter = liveStateCounter \+ 1/);
assert.match(client, /luaCounter = Trusted\.tostring\(nextLiveStateCounter\)/);
assert.match(client, /local getFrameTime = protectedDynamicFunctions\.GetFrameTime/);
assert.match(client, /sampledFps = Trusted\.math\.floor\(\(1\.0 \/ frameTime\) \+ 0\.5\)/);
assert.match(client, /fps = fps/);
assert.match(client, /if secureSend\('live_state', state, 'normal'\) then\s*liveStateCounter = nextLiveStateCounter/);
assert.match(server, /local heartbeatLiveStateCounters = \{\}/);
assert.match(server, /local secureLiveStateCounters = \{\}/);
assert.match(server, /liveStateHeartbeatCounterSlack = 8/);
assert.match(secureLiveStateHandler, /local luaCounter = type\(data\) == 'table' and data\.luaCounter or nil/);
assert.match(secureLiveStateHandler, /luaCounter <= lastLuaCounter/);
assert.match(secureLiveStateHandler, /secureLiveStateCounters\[src\] = luaCounter/);
assert.match(secureLiveStateHandler, /clientLiveState\[src\] = state/);
assert.match(server, /type\(data\.fps\) == 'number'[\s\S]*state\.fps = math\.floor\(data\.fps\)/);
assert.match(
  secureLiveStateHandler,
  /local acceptedAt = GetGameTimer\(\)[\s\S]*noteBootstrapWatchdogTick\(acceptedAt\)[\s\S]*noteAcceptedLiveState\(src, acceptedAt\)/,
);
assert.match(server, /local CROSS_CHANNEL_REQUIRED_SUCCESSES = 4/);
assert.match(server, /local CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS = 3500/);
assert.match(server, /crossChannelCounterLeadConfirmations = 4/);
assert.match(server, /crossChannelCounterLeadMinMs = 6000/);
assert.match(
  server,
  /noteLiveStateCounterLead = function\([\s\S]*counterLeadConfirmations[\s\S]*crossChannelCounterLeadConfirmations[\s\S]*crossChannelCounterLeadMinMs/,
  "counter distance must be sustained across several authenticated heartbeat observations",
);
assert.match(server, /local function didLiveStateOutliveHeartbeat\(src, lastHeartbeatAt, now\)/);
assert.match(server, /state\.heartbeatEstablished/);
assert.match(server, /state\.liveStateSuccessesSinceHeartbeat >= CROSS_CHANNEL_REQUIRED_SUCCESSES/);
assert.match(
  server,
  /WailsSessionSecurityPrivate\.timerElapsed\(now, state\.lastLiveStateAt\)\s*<= CROSS_CHANNEL_LIVE_STATE_FRESHNESS_MS/,
);
assert.match(server, /crossChannelLiveness\[src\] = nil/);

const heartbeatSchedulerHelpers = blockBetween(
  server,
  "WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive = function(now)",
  "local function noteAcceptedHeartbeat(",
);
const heartbeatCounterLeadHelper = blockBetween(
  server,
  "WailsSessionSecurityPrivate.noteLiveStateCounterLead = function(",
  "local function noteAcceptedLiveState(src, acceptedAt)",
);
const heartbeatHitchVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(heartbeatHitchVm);
const heartbeatHitchVector = `
  local WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    heartbeatMonitorLastCheckAt = 1000,
    heartbeatSchedulerGraceUntil = 0,
    heartbeatMonitorHitchThresholdMs = 3500,
    heartbeatMonitorHitchGraceMs = 8000,
    liveStateHeartbeatCounterSlack = 8,
    crossChannelCounterLeadConfirmations = 4,
    crossChannelCounterLeadMinMs = 6000,
  }
  function WailsSessionSecurityPrivate.timerDelta(later, earlier)
    local delta = ((later % WailsSessionSecurityPrivate.timerModulus)
      - (earlier % WailsSessionSecurityPrivate.timerModulus))
      % WailsSessionSecurityPrivate.timerModulus
    if delta >= WailsSessionSecurityPrivate.timerHalfRange then
      delta = delta - WailsSessionSecurityPrivate.timerModulus
    end
    return delta
  end
  function WailsSessionSecurityPrivate.timerElapsed(later, earlier)
    local delta = WailsSessionSecurityPrivate.timerDelta(later, earlier)
    return delta >= 0 and delta or 0
  end
  function WailsSessionSecurityPrivate.timerReached(now, deadline)
    return WailsSessionSecurityPrivate.timerDelta(now, deadline) >= 0
  end
  local heartbeatMissPending = {}
  local crossChannelLiveness = {
    [9] = {
      liveStateSuccessesSinceHeartbeat = 3,
      heartbeatSuccessesSinceLiveState = 3,
      counterLeadConfirmations = 3,
      counterLeadFirstAt = 100,
    },
  }

  ${heartbeatSchedulerHelpers}
  ${heartbeatCounterLeadHelper}

  local grace, elapsed = WailsSessionSecurityPrivate.noteHeartbeatMonitorTick(3000)
  assert(grace == false and elapsed == 2000)
  heartbeatMissPending[7] = { lastSeenAt = 1000, confirmations = 4 }
  grace, elapsed = WailsSessionSecurityPrivate.noteHeartbeatMonitorTick(7000)
  assert(grace == true and elapsed == 4000)
  assert(heartbeatMissPending[7] == nil)
  assert(crossChannelLiveness[9].liveStateSuccessesSinceHeartbeat == 0)
  assert(crossChannelLiveness[9].heartbeatSuccessesSinceLiveState == 0)
  assert(crossChannelLiveness[9].counterLeadConfirmations == 0)
  assert(crossChannelLiveness[9].counterLeadFirstAt == 0)
  assert(WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(14000) == true)
  assert(WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive(15000) == false)

  local state = { counterLeadConfirmations = 0, counterLeadFirstAt = 0 }
  local enforced, lead = WailsSessionSecurityPrivate.noteLiveStateCounterLead(state, 1000, 20, 10, false)
  assert(enforced == false and lead == 10 and state.counterLeadConfirmations == 1)
  assert(WailsSessionSecurityPrivate.noteLiveStateCounterLead(state, 3000, 22, 12, false) == false)
  assert(WailsSessionSecurityPrivate.noteLiveStateCounterLead(state, 5000, 24, 14, false) == false)
  assert(WailsSessionSecurityPrivate.noteLiveStateCounterLead(state, 7000, 26, 16, false) == true)
  assert(state.counterLeadConfirmations == 4)
  assert(WailsSessionSecurityPrivate.noteLiveStateCounterLead(state, 9000, 20, 18, false) == false)
  assert(state.counterLeadConfirmations == 0 and state.counterLeadFirstAt == 0)
  assert(WailsSessionSecurityPrivate.noteLiveStateCounterLead(state, 10000, 40, 10, true) == false)
  assert(state.counterLeadConfirmations == 0 and state.counterLeadFirstAt == 0)
`;
const heartbeatHitchStatus = lauxlib.luaL_dostring(
  heartbeatHitchVm,
  to_luastring(heartbeatHitchVector),
);
const heartbeatHitchError = heartbeatHitchStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(heartbeatHitchVm, -1));
lua.lua_close(heartbeatHitchVm);
assert.equal(
  heartbeatHitchStatus,
  lua.LUA_OK,
  `heartbeat hitch/counter confirmation regression failed: ${heartbeatHitchError}`,
);

const bootstrapHitchHelpers = blockBetween(
  server,
  "WailsSessionSecurityPrivate.extendBootstrapDeadline = function",
  "local function sendSecureControl",
);
const bootstrapHitchVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(bootstrapHitchVm);
const bootstrapHitchVector = `
  local WailsSessionSecurityPrivate = {
    timerModulus = 4294967296,
    timerHalfRange = 2147483648,
    heartbeatMonitorHitchGraceMs = 8000,
    heartbeatSchedulerGraceUntil = 0,
    bootstrapWatchdogIntervalMs = 100,
    bootstrapSchedulerHitchThresholdMs = 1000,
    bootstrapHitchGraceBudgetMs = 180000,
    bootstrapWatchdogLastCheckAt = 1000,
    BOOTSTRAP_ISOLATION_REASSERT_MS = 2000,
    connectionEpochs = { [7] = 1 },
  }
  function WailsSessionSecurityPrivate.timerDelta(later, earlier)
    local delta = ((later % WailsSessionSecurityPrivate.timerModulus)
      - (earlier % WailsSessionSecurityPrivate.timerModulus))
      % WailsSessionSecurityPrivate.timerModulus
    if delta >= WailsSessionSecurityPrivate.timerHalfRange then
      delta = delta - WailsSessionSecurityPrivate.timerModulus
    end
    return delta
  end
  function WailsSessionSecurityPrivate.timerElapsed(later, earlier)
    local delta = WailsSessionSecurityPrivate.timerDelta(later, earlier)
    return delta >= 0 and delta or 0
  end
  function WailsSessionSecurityPrivate.isHeartbeatSchedulerGraceActive()
    return false
  end
  function WailsSessionSecurityPrivate.openHeartbeatSchedulerGrace()
    WailsSessionSecurityPrivate.graceOpened = true
  end
  function WailsSessionSecurityPrivate.logBootstrapStage(_, state, stage)
    state.loggedStage = stage
  end
  function logDev() end

  local transportWatch = {
    [7] = {
      connectionEpoch = 1,
      banning = false,
      spawned = false,
      ready = false,
      spawnDeadline = 30000,
      initDeadline = 60000,
      heartbeatDeadline = 30000,
      bootstrapIsolationReassertAt = 2000,
      bootstrapHitchGraceUsedMs = 0,
    },
  }
  local crossChannelLiveness = {
    [7] = {
      clientReadyConfirmed = false,
      installedEventCompatibilityUntil = 120000,
    },
  }

  ${bootstrapHitchHelpers}

  assert(WailsSessionSecurityPrivate.extendBootstrapDeadline(4294967200, 200) == 104)
  local grace, elapsed, affected, extended =
    WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(5100)
  assert(grace == true and elapsed == 4100 and affected == 1 and extended == 4000)
  assert(WailsSessionSecurityPrivate.graceOpened == true)
  assert(transportWatch[7].spawnDeadline == 34000)
  assert(transportWatch[7].initDeadline == 64000)
  assert(transportWatch[7].heartbeatDeadline == 34000)
  assert(transportWatch[7].bootstrapIsolationReassertAt == 7100)
  assert(transportWatch[7].bootstrapHitchGraceUsedMs == 4000)
  assert(transportWatch[7].loggedStage == 'server_hitch_grace')
  assert(crossChannelLiveness[7].installedEventCompatibilityUntil == 124000)

  crossChannelLiveness[7].clientReadyConfirmed = true
  grace, elapsed, affected, extended = WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(9200)
  assert(grace == true and elapsed == 4100 and affected == 0 and extended == 0)
  assert(transportWatch[7].heartbeatDeadline == 34000)

  crossChannelLiveness[7].clientReadyConfirmed = false
  transportWatch[7].bootstrapHitchGraceUsedMs = 179500
  grace, elapsed, affected, extended = WailsSessionSecurityPrivate.noteBootstrapWatchdogTick(13300)
  assert(grace == true and elapsed == 4100 and affected == 1 and extended == 500)
  assert(transportWatch[7].spawnDeadline == 34500)
  assert(transportWatch[7].initDeadline == 64500)
  assert(transportWatch[7].heartbeatDeadline == 34500)
  assert(transportWatch[7].bootstrapHitchGraceUsedMs == 180000)
`;
const bootstrapHitchStatus = lauxlib.luaL_dostring(
  bootstrapHitchVm,
  to_luastring(bootstrapHitchVector),
);
const bootstrapHitchError = bootstrapHitchStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(bootstrapHitchVm, -1));
lua.lua_close(bootstrapHitchVm);
assert.equal(
  bootstrapHitchStatus,
  lua.LUA_OK,
  `bootstrap hitch deadline regression failed: ${bootstrapHitchError}`,
);

// Confirm-before-act: isolation begins on the first stale observation, but enforcement needs five
// consecutive watchdog confirmations. A new heartbeat timestamp or scheduler-hitch grace clears
// the pending run, so disjoint lag spikes can never accumulate into a reconnect.
assert.match(server, /local heartbeatMissPending = \{\}/);
assert.match(heartbeatMissLoop, /type\(pending\) ~= 'table' or pending\.lastSeenAt ~= lastSeenAt/);
assert.match(heartbeatMissLoop, /pending = \{ lastSeenAt = lastSeenAt, confirmations = 1 \}/);
assert.match(heartbeatMissLoop, /pending\.confirmations = math\.min\(/);
const heartbeatTimeoutReason = "'[WailsAC]\\nHeartbeat timed out.\\nPlease reconnect.'";
assert.ok(
  heartbeatMissLoop.indexOf("pending.confirmations >= WailsSessionSecurityPrivate.heartbeatMissConfirmations")
    < heartbeatMissLoop.indexOf(heartbeatTimeoutReason),
  "the kick must be gated behind the five-pass confirmation check",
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
assert.match(client, /configRevision = detectionConfigRevision/);
assert.doesNotMatch(client, /Transport\.Send\(/);
assert.match(client, /secure_transport_browser_ready/);
assert.match(client, /postPendingTransportInit/);
const secureSendBlock = blockBetween(
  client,
  "local function secureSend(messageType, payload, priority, lane, receiptId, delivery)",
  "local trustedSecureSend = secureSend",
);
assert.match(secureSendBlock, /sessionId = transportSessionId/);
assert.match(secureSendBlock, /epoch = transportEpoch/);
assert.match(secureSendBlock, /return internalSendNUIMessage\(\{/);
const sessionBoundFailureBlock = blockBetween(
  client,
  "Trusted.ReportSessionBoundFailure = function(eventName, code, detail)",
  "local function postPendingTransportInit()",
);
assert.match(
  sessionBoundFailureBlock,
  /Trusted\.type\(sessionToken\) ~= 'string'[\s\S]*Trusted\.type\(transportSessionId\) ~= 'string'[\s\S]*Trusted\.type\(transportEpoch\) ~= 'number'/,
);
assert.match(
  sessionBoundFailureBlock,
  /internalTriggerServerEvent,\s*\n\s*eventName,[\s\S]*sessionToken,\s*\n\s*transportSessionId,\s*\n\s*transportEpoch/,
);
assert.match(sessionBoundFailureBlock, /'wails:transportInitFailed'/);
assert.match(sessionBoundFailureBlock, /'wails:clientProtocolFailure'/);
assert.match(sessionBoundFailureBlock, /'wails:scriptError'/);
assert.match(browserTransport, /nuiCallback\('secure_transport_browser_ready'/);
assert.match(browserTransport, /result\.success === false/);
assert.match(browserTransport, /data\.sessionId !== active\.id\s*\n\s*\|\| data\.epoch !== active\.epoch/);
assert.match(browserTransport, /throw new Error\('stale_send_session'\)/);
assert.match(browserTransport, /await nuiCallback\('secure_transport_control'/);
assert.match(browserTransport, /await nuiCallback\('secure_transport_control'[\s\S]*commit\(active\.s2cReplay, sequence\)/);
const transportInstallBlock = blockBetween(
  client,
  "local function installTransportConfig(configJson)",
  "local function issueTransportBrowserChallenge(candidate)",
);
assert.match(transportInstallBlock, /local replacingTransportSession = transportSessionId ~= nil/);
assert.match(transportInstallBlock, /privateInternalApis\.RetireProtectedEventHandler\(registration\.handler\)/);
assert.match(transportInstallBlock, /Trusted\.pcall\(privateInternalApis\.RemoveEventHandler, registration\.handler\)/);
assert.match(transportInstallBlock, /transportSessionId ~= laneSessionId or transportEpoch ~= laneSessionEpoch/);
assert.match(transportInstallBlock, /handler = handlerRegistration/);
assert.match(transportInstallBlock, /sessionId = laneSessionId/);
assert.match(transportInstallBlock, /epoch = laneSessionEpoch/);

// Ban evidence starts only at the detection boundary and records at least five playable seconds.
// The evidence encoder uses its own bounded 720p40 track and a 4MiB local spool contract.
// The client no longer captures/uploads a separate screenshot at all (removed 2026-07-22):
// ingress-api derives the ban-detail thumbnail from the uploaded clip's own first frame
// server-side (via ffmpeg). The bounded screenshot worker is awaited, so the successful evidence
// ACK means both clip.webm and screenshot.webp are ready before the Panel ban is written. Must
// never return to the oversized single-finalize-event payload that silently disappeared inside
// FXServer either.
assert.match(nui, /const EVIDENCE_CAPTURE_DURATION_MS = 4_000/);
assert.match(nui, /const EVIDENCE_RECORDER_CLOSE_MARGIN_MS = 100/);
assert.match(nui, /evidenceCanvas\.captureStream\(EVIDENCE_PROFILE\.fps\)/);
assert.match(
  nui,
  /let evidenceRecorderGeneration = 0[\s\S]*evidenceRecorder !== recorder \|\| evidenceRecorderGeneration !== generation[\s\S]*segmentChunks\.push\(event\.data\)/,
  "stale MediaRecorder callbacks must not append headerless chunks to a newer ban capture",
);
assert.match(
  nui,
  /EVIDENCE_WEBM_EBML_HEADER = Object\.freeze\(\[0x1a, 0x45, 0xdf, 0xa3\]\)[\s\S]*currentEvidenceSegmentHasWebmHeader[\s\S]*EVIDENCE_WEBM_HEADER_MAX_ATTEMPTS[\s\S]*fresh recorder produced no valid WebM header; restarting before upload/,
  "evidence must validate a real WebM EBML header and restart locally before opening the server spool",
);
assert.match(nui, /function applyGameplayProofSetting\(enabled\)/);
const gameplayProofSettingBlock = blockBetween(
  nui,
  "function applyGameplayProofSetting(enabled)",
  "window.addEventListener('wails:gameplay-proof-config'",
);
assert.doesNotMatch(
  gameplayProofSettingBlock,
  /startEvidenceRecorder/,
  "enabling gameplay proof must not start a background recorder",
);
assert.match(gameplayProofSettingBlock, /if \(!gameplayProofEnabled\) \{[\s\S]*stopEvidenceRecorder\(\)/);
assert.match(nui, /function createEvidenceRecorderInstance\(stream\) \{\s*\n\s*if \(!gameplayProofEnabled\) return/);
assert.match(nui, /function stopEvidenceRecorder\(\)/);
assert.match(
  nui,
  /function finalizeEvidenceRecorderSegment\(\)[\s\S]*recorder\.stop\(\)[\s\S]*await finalizeEvidenceRecorderSegment\(\)/,
  "ban clips must close their WebM container before the upload is finalized",
);
assert.doesNotMatch(nui, /startEvidenceRecorderWithRetry/);
assert.match(nui, /const EVIDENCE_ON_DEMAND_START_MAX_ATTEMPTS = 8/);
assert.match(
  nui,
  /async function startEvidenceRecorderOnDemand\(\)[\s\S]*await startEvidenceRecorder\(\)[\s\S]*stopEvidenceRecorder\(\)[\s\S]*EVIDENCE_ON_DEMAND_START_RETRY_MS/,
  "recorder retries must exist only inside an on-demand ban capture",
);
assert.match(
  nui,
  /async function uploadEvidence\(captureId\) \{[\s\S]*await startEvidenceRecorderOnDemand\(\)[\s\S]*finally \{[\s\S]*evidenceCaptureActive = false;[\s\S]*stopEvidenceRecorder\(\)/,
  "ban evidence must start on demand and fully stop after the five-second capture",
);
assert.match(nui, /captureGeneration !== setupGeneration[\s\S]*capture_setup_superseded/);
assert.match(nui, /let captureQualityTransition = Promise\.resolve\(\)/);
assert.match(
  nui,
  /function setCaptureQuality\(boosted\)[\s\S]*captureQualityTransition[\s\S]*applyCaptureQualityNow\(requestedBoosted\)/,
  "multistream quality changes must serialize around the shared evidence GameView",
);
assert.match(
  nui,
  /if \(requestedStreams\.size > 0 \|\| activeConnections\.size > 0 \|\| capturingPromise[\s\S]*evidenceRecorder && evidenceRecorder\.state !== 'inactive'/,
  "idle teardown must preserve only an active multistream or on-demand evidence recorder",
);
const nuiIdleCaptureRelease = blockBetween(
  nui,
  "function releaseMultistreamCaptureWhenIdle(",
  "// =========================================================================\n  // WebRTC:",
);
assert.match(
  nuiIdleCaptureRelease,
  /captureQualityTransition[\s\S]*\.then\(\(\) => \{[\s\S]*requestedStreams\.size > 0 \|\| activeConnections\.size > 0[\s\S]*teardownCapture\(\)/,
  "idle release must re-check replacement streams after earlier capture work settles",
);
assert.doesNotMatch(nuiIdleCaptureRelease, /setCaptureQuality\(false\)|ensureCapturing\(\)/);
const createIdleReleaseForTest = Function(
  "teardownCapture",
  "evidenceCaptureActive",
  `let captureQualityTransition = Promise.resolve();
   let pendingCaptureBoosted = null;
   let captureBoosted = true;
   let captureWidth = 1920, captureHeight = 1080, captureFps = 30;
   const IDLE_CAPTURE_WIDTH = 1280, IDLE_CAPTURE_HEIGHT = 720, IDLE_CAPTURE_FPS = 40;
   const prerollActive = () => false;
   const rebuildCaptureForPreroll = () => { throw new Error('pre-roll rebuild must not run with the flag off'); };
   ${nuiIdleCaptureRelease}
   return { releaseMultistreamCaptureWhenIdle, state: () => ({ captureBoosted, captureWidth, pendingCaptureBoosted }) };`,
);
let idleCaptureTeardowns = 0;
const idleRelease = createIdleReleaseForTest(() => { idleCaptureTeardowns += 1; }, false);
const idleRequestedStreams = new Set();
const idleActiveConnections = new Map();
const queuedIdleRelease = idleRelease.releaseMultistreamCaptureWhenIdle(idleRequestedStreams, idleActiveConnections);
idleRequestedStreams.add("replacement-started-before-release-executes");
await queuedIdleRelease;
assert.equal(idleCaptureTeardowns, 0, "a stop followed by an immediate start must preserve the warm capture");
assert.equal(idleRelease.state().captureBoosted, true);
idleRequestedStreams.clear();
await idleRelease.releaseMultistreamCaptureWhenIdle(idleRequestedStreams, idleActiveConnections);
assert.equal(idleCaptureTeardowns, 1, "a genuinely idle capture is released once without a baseline rebuild");
assert.equal(idleRelease.state().captureBoosted, false);
assert.equal(idleRelease.state().captureWidth, 1280);
const evidenceOwnedRelease = createIdleReleaseForTest(() => { throw new Error("evidence capture was torn down"); }, true);
await evidenceOwnedRelease.releaseMultistreamCaptureWhenIdle(new Set(), new Map());
assert.equal(evidenceOwnedRelease.state().pendingCaptureBoosted, false);

const nuiFrameWait = blockBetween(nui, "async function waitForGameViewFrame(", "function startHealthCheck(");
const createFrameWaitForTest = Function(
  "captureCanvas", "gameView", "Date", "sleep", "checkGameViewHealth",
  `const captureGeneration = 1;
   const CAPTURE_FRAME_READY_TIMEOUT_MS = 3000, CAPTURE_FRAME_READY_POLL_MS = 100;
   ${nuiFrameWait}
   return waitForGameViewFrame;`,
);
const frameWaitCanvas = {};
const frameWaitView = { isAlive: () => true };
let frameWaitNow = 0;
let frameWaitChecks = 0;
const waitForReadyFrame = createFrameWaitForTest(
  frameWaitCanvas, frameWaitView, { now: () => frameWaitNow },
  async (delay) => { frameWaitNow += delay; },
  (_canvas, reportWarnings) => {
    assert.equal(reportWarnings, false);
    frameWaitChecks += 1;
    return frameWaitChecks >= 3;
  },
);
await waitForReadyFrame(frameWaitCanvas, frameWaitView, 1);
assert.equal(frameWaitChecks, 3, "capture readiness must wait beyond a merely allocated canvas");
await assert.rejects(waitForReadyFrame({}, frameWaitView, 1), /capture_setup_superseded/);
frameWaitNow = 0;
const waitForMissingFrame = createFrameWaitForTest(
  frameWaitCanvas, frameWaitView, { now: () => frameWaitNow },
  async (delay) => { frameWaitNow += delay; }, () => false,
);
assert.equal(await waitForMissingFrame(frameWaitCanvas, frameWaitView, 1), false);
assert.equal(frameWaitNow, 3000, "a flat game scene must not block negotiation beyond the bounded warmup");
const nuiWebrtcLifecycle = blockBetween(
  nui,
  "const activeConnections = new Map();",
  "// =========================================================================\n  // NUI message dispatch",
);
assert.match(nuiWebrtcLifecycle, /const requestedStreams = new Set\(\)/);
assert.match(
  nuiWebrtcLifecycle,
  /async function handleStartStream[\s\S]*requestedStreams\.add\(streamId\)[\s\S]*await setCaptureQuality\(true\)[\s\S]*if \(!requestedStreams\.has\(streamId\)\) return/,
  "a stopped stream must not resume after its asynchronous capture warmup",
);
assert.match(
  nuiWebrtcLifecycle,
  /async function handleOffer[\s\S]*if \(!requestedStreams\.has\(streamId\)\) return;[\s\S]*await setCaptureQuality\(true\)[\s\S]*if \(!requestedStreams\.has\(streamId\)\) return/,
  "late offers must not recreate a stream that was already stopped",
);
assert.match(
  nuiWebrtcLifecycle,
  /if \(!heartbeatProbeStreams\.has\(streamId\)\) \{[\s\S]*await waitForGameViewFrame/,
  "pixel readiness must apply only to visible streams, never to hidden heartbeat probes",
);
assert.match(
  nuiWebrtcLifecycle,
  /async function handleIceCandidate[\s\S]*if \(!requestedStreams\.has\(streamId\)\) return/,
  "late ICE candidates must not recreate pending state for a stopped stream",
);
assert.match(
  nuiWebrtcLifecycle,
  /function stopStream[\s\S]*requestedStreams\.delete\(streamId\)[\s\S]*if \(requestedStreams\.size === 0 && activeConnections\.size === 0\)/,
  "stopping an old stream must not downgrade capture while a replacement is starting",
);
assert.match(
  nuiWebrtcLifecycle,
  /function stopStream[\s\S]*if \(requestedStreams\.size === 0 && activeConnections\.size === 0\) \{\n\s*scheduleMultistreamIdleRelease\(\);/,
  "the last viewer must arm the idle grace period, never release the warm capture immediately",
);
assert.match(
  nuiWebrtcLifecycle,
  /async function handleStartStream\(streamId, iceServers, probeId\) \{\n\s*requestedStreams\.add\(streamId\);\n\s*cancelMultistreamIdleRelease\(\);/,
  "a replacement start inside the grace window must keep the warm capture",
);
const createNuiWebrtcLifecycleForTest = Function(
  "fetch",
  "GetParentResourceName",
  "webrtcBrowserCapability",
  "setCaptureQuality",
  "stopCapturingIfIdle",
  "releaseMultistreamCaptureWhenIdle",
  "setTimeout",
  "clearTimeout",
  '"use strict";\n' + nuiWebrtcLifecycle +
    "\nreturn { activeConnections, requestedStreams, pendingRemoteIceCandidates, handleStartStream, handleOffer, handleIceCandidate, stopStream, MULTISTREAM_IDLE_RELEASE_DELAY_MS, STREAM_CONNECT_DEADLINE_MS };",
);
const testCaptureStream = { getVideoTracks: () => [] };
let releaseStoppedWarmup;
const stoppedWarmupMessages = [];
const stoppedWarmupLifecycle = createNuiWebrtcLifecycleForTest(
  async (_url, init) => {
    stoppedWarmupMessages.push(JSON.parse(init.body));
    return { status: 204 };
  },
  () => "Wails",
  "test-capability",
  (boosted) => boosted
    ? new Promise((resolve) => { releaseStoppedWarmup = () => resolve(testCaptureStream); })
    : Promise.resolve(testCaptureStream),
  () => {},
  () => Promise.resolve(),
  () => 1,
  () => {},
);
const stoppedWarmup = stoppedWarmupLifecycle.handleStartStream("stopped-during-warmup", [], undefined);
await Promise.resolve();
stoppedWarmupLifecycle.stopStream("stopped-during-warmup", "requested");
await stoppedWarmupLifecycle.handleIceCandidate({}, "stopped-during-warmup");
releaseStoppedWarmup();
await stoppedWarmup;
assert.equal(stoppedWarmupLifecycle.pendingRemoteIceCandidates.size, 0);
assert.equal(
  stoppedWarmupMessages.some(({ eventType }) => eventType === "stream_started"),
  false,
  "a stream stopped during capture warmup must not come back to life",
);

const replacementQualityRequests = [];
const replacementMessages = [];
const replacementLifecycle = createNuiWebrtcLifecycleForTest(
  async (_url, init) => {
    replacementMessages.push(JSON.parse(init.body));
    return { status: 204 };
  },
  () => "Wails",
  "test-capability",
  async (boosted) => {
    replacementQualityRequests.push(boosted);
    return testCaptureStream;
  },
  () => {},
  () => Promise.resolve(),
  () => 1,
  () => {},
);
const supersededStart = replacementLifecycle.handleStartStream("superseded", [], undefined);
const replacementStart = replacementLifecycle.handleStartStream("replacement", [], undefined);
replacementLifecycle.stopStream("superseded", "requested");
await Promise.all([supersededStart, replacementStart]);
await replacementLifecycle.handleOffer({}, "superseded");
await replacementLifecycle.handleIceCandidate({}, "superseded");
assert.deepEqual(
  replacementQualityRequests,
  [true, true],
  "an old stop must not queue a capture downgrade behind a replacement start",
);
assert.deepEqual([...replacementLifecycle.requestedStreams], ["replacement"]);
assert.equal(replacementLifecycle.pendingRemoteIceCandidates.has("superseded"), false);
assert.equal(
  replacementMessages.some(
    ({ eventType, data }) => eventType === "stream_started" && data.streamId === "superseded",
  ),
  false,
  "a superseded start must not report itself as live",
);
assert.equal(
  replacementMessages.some(
    ({ eventType, data }) => eventType === "stream_started" && data.streamId === "replacement",
  ),
  true,
  "the replacement stream must continue starting without a page refresh",
);
// The whole point of the grace window is that an off/on toggle reuses the warm capture instead of
// rebuilding canvas + WebGL hook + captureStream, so prove all three legs: a stop only arms a timer,
// a restart inside the window disarms it, and a client nobody watches still releases.
const graceTimers = new Map();
let graceTimerId = 0;
let graceReleases = 0;
const graceLifecycle = createNuiWebrtcLifecycleForTest(
  async () => ({ status: 204 }),
  () => "Wails",
  "test-capability",
  async () => testCaptureStream,
  () => { throw new Error("stopCapturingIfIdle tore down a capture inside the grace window"); },
  async () => { graceReleases += 1; },
  (callback, delay) => {
    graceTimerId += 1;
    graceTimers.set(graceTimerId, { callback, delay });
    return graceTimerId;
  },
  (id) => graceTimers.delete(id),
);
const idleReleaseTimers = () => [...graceTimers.values()]
  .filter((timer) => timer.delay === graceLifecycle.MULTISTREAM_IDLE_RELEASE_DELAY_MS);
await graceLifecycle.handleStartStream("first", [], undefined);
graceLifecycle.stopStream("first", "requested");
assert.equal(graceReleases, 0, "the last viewer must not release the capture synchronously");
assert.equal(graceTimers.size, 1, "a stopped stream must leave only the idle release armed");
assert.equal(idleReleaseTimers().length, 1, "the last viewer must arm exactly one idle release");
await graceLifecycle.handleStartStream("second", [], undefined);
assert.equal(idleReleaseTimers().length, 0, "a restart inside the grace window must disarm the pending release");
graceLifecycle.stopStream("second", "requested");
assert.equal(graceTimers.size, 1, "stopping the restarted stream must disarm its connect deadline");
const [pendingGraceRelease] = idleReleaseTimers();
pendingGraceRelease.callback();
await Promise.resolve();
assert.equal(graceReleases, 1, "an expired grace window must still release a capture nobody watches");
// A stream that never connects must end itself: the Panel's stop can be lost, and a connection that
// stays new/connecting is ended by nothing else, so it would keep the capture and its relay ports.
const deadlineTimers = new Map();
let deadlineTimerId = 0;
const deadlineMessages = [];
const deadlineLifecycle = createNuiWebrtcLifecycleForTest(
  async (_url, init) => {
    deadlineMessages.push(JSON.parse(init.body));
    return { status: 204 };
  },
  () => "Wails",
  "test-capability",
  async () => testCaptureStream,
  () => {},
  async () => {},
  (callback, delay) => {
    deadlineTimerId += 1;
    deadlineTimers.set(deadlineTimerId, { callback, delay });
    return deadlineTimerId;
  },
  (id) => deadlineTimers.delete(id),
);
assert.notEqual(
  deadlineLifecycle.STREAM_CONNECT_DEADLINE_MS,
  deadlineLifecycle.MULTISTREAM_IDLE_RELEASE_DELAY_MS,
  "the two timers are told apart by their delay in these tests",
);
const connectDeadlineTimers = () => [...deadlineTimers.values()]
  .filter((timer) => timer.delay === deadlineLifecycle.STREAM_CONNECT_DEADLINE_MS);
assert.ok(
  deadlineLifecycle.STREAM_CONNECT_DEADLINE_MS > 12000,
  "the NUI deadline is only a backstop and must outlast the Panel's own 12 s connect attempt",
);
await deadlineLifecycle.handleStartStream("silent", [], undefined);
assert.equal(connectDeadlineTimers().length, 1, "every started stream must arm a connect deadline");
connectDeadlineTimers()[0].callback();
assert.equal(deadlineLifecycle.requestedStreams.has("silent"), false, "a stream that never connected must be stopped");
assert.equal(
  deadlineMessages.some(({ eventType, data }) =>
    eventType === "stream_stopped" && data.streamId === "silent" && data.reason === "connect_timeout"),
  true,
  "the server must be told, or its slot stays occupied",
);
await deadlineLifecycle.handleStartStream("live", [], undefined);
let liveClosed = false;
deadlineLifecycle.activeConnections.set("live", {
  connectionState: "connected",
  getSenders: () => [],
  close: () => { liveClosed = true; },
});
connectDeadlineTimers().at(-1).callback();
assert.equal(deadlineLifecycle.requestedStreams.has("live"), true, "a connected stream must outlive the deadline");
assert.equal(liveClosed, false);
assert.doesNotMatch(
  nui,
  /iceCandidatePoolSize:\s*[1-9]/,
  "a non-zero candidate pool opens that many TURN allocations per connection and exhausts the relay ports",
);
assert.doesNotMatch(
  blockBetween(nui, "function stopCapturingIfIdle()", "// =========================================================================\n  // WebRTC:"),
  /gameplayProofEnabled/,
  "the enabled setting alone must never keep GameView capture running in the background",
);
assert.match(nui, /evidenceSegmentChunks = \[\]/);
assert.match(nui, /if \(!gameplayProofEnabled\) throw new Error\('gameplay_proof_disabled'\)/);
assert.match(nui, /const MAX_QUEUED_EVIDENCE_CAPTURES = 1/);
assert.match(nui, /if \(captureId === evidenceCaptureId\) return evidenceCaptureInFlight/);
assert.match(nui, /capture queued behind active retry boundary/);
assert.match(nui, /setTimeout\(\(\) => pumpEvidenceCaptureQueue\(\), 0\)/);
assert.match(nui, /window\.addEventListener\('pagehide', stopQueuedTransportWork/);
assert.match(nui, /window\.dispatchEvent\(new CustomEvent\('wails:secure-transport-stopped'\)\)/);
assert.match(
  nui,
  /wails:secure-transport-stopped[\s\S]*pending\.reject\(new Error\('secure_transport_stopped'\)\)[\s\S]*clearQueuedEvidenceCaptures\(\)/,
  "disconnect teardown must reject pending evidence receipts and queued retry captures",
);
assert.match(
  nui,
  /if \(videoBytes \+ incoming\.byteLength > EVIDENCE_MAX_UPLOAD_BYTES\) \{[\s\S]*evidence byte ceiling reached; finalizing valid prefix[\s\S]*return false/,
  "an oversized CEF recorder slice must preserve the already-valid WebM prefix instead of aborting all evidence",
);
assert.match(
  nui,
  /if \(!await uploader\.append\(recorderChunk\)\) \{\s*byteCeilingReached = true;\s*break;/,
  "capture streaming must finalize after the last complete recorder slice that fits the spool",
);
assert.doesNotMatch(
  nui,
  /throw new Error\('evidence_clip_size_' \+ oversizedBytes\)/,
  "the live 4MiB CEF overrun must not discard an otherwise valid evidence prefix",
);
const evidenceUploaderSource = blockBetween(
  nui,
  "function createEvidenceStreamUploader(captureId)",
  "async function uploadEvidence(captureId)",
);
const loadEvidenceUploaderForTest = Function(
  "EVIDENCE_UPLOAD_CHUNK_BYTES",
  "EVIDENCE_MAX_UPLOAD_BYTES",
  "EVIDENCE_ACK_WINDOW_CHUNKS",
  "EVIDENCE_CHUNK_LOG_INTERVAL",
  "gameplayProofEnabled",
  "evidenceBytesToBase64",
  "postEvidenceUpload",
  "waitForEvidenceServerAck",
  "evidenceLog",
  "Uint8Array",
  `"use strict"; ${evidenceUploaderSource}; return {
    create: createEvidenceStreamUploader,
    disable: () => { gameplayProofEnabled = false; },
  };`,
);
function evidenceUploaderHarness({ chunkBytes = 4, maxBytes = 64, post = async () => {}, ack = async () => {} } = {}) {
  const packets = [], logs = [], buffers = [], acknowledgements = [];
  let allocatedBytes = 0;
  class TrackedBytes extends Uint8Array {
    constructor(...args) {
      super(...args);
      buffers.push(this);
      // ArrayBuffer/subarray views allocate no byte storage. Numeric lengths and slice() do.
      if (typeof args[0] === "number" || ArrayBuffer.isView(args[0])) allocatedBytes += this.byteLength;
    }
  }
  const runtime = loadEvidenceUploaderForTest(
    chunkBytes, maxBytes, 1, 64, true,
    (bytes) => Buffer.from(bytes).toString("base64"),
    async (packet) => { packets.push(packet); await post(packet); },
    async (captureId, target) => { acknowledgements.push(target); await ack(captureId, target); },
    (...args) => logs.push(args.join(" ")),
    TrackedBytes,
  );
  return {
    uploader: runtime.create("1-2-3"), disable: runtime.disable, packets, logs, acknowledgements,
    bytes: () => Buffer.concat(packets.map((packet) => Buffer.from(packet.chunkBase64, "base64"))),
    assertWiped: () => assert.ok(buffers.every((bytes) => bytes.every((byte) => byte === 0))),
    allocatedBytes: () => allocatedBytes,
  };
}
const evidenceCap = evidenceUploaderHarness({ maxBytes: 10 });
assert.equal(await evidenceCap.uploader.append(new Blob([Uint8Array.from([1, 2, 3, 4, 5, 6])])), true);
assert.equal(await evidenceCap.uploader.append(new Blob([Uint8Array.from([7, 8, 9, 10, 11])])), false);
assert.deepEqual(await evidenceCap.uploader.finalize(), { totalChunks: 2, videoBytes: 6 });
assert.deepEqual(
  evidenceCap.packets.map((packet) => ({ chunkIndex: packet.chunkIndex, bytes: Buffer.from(packet.chunkBase64, "base64").length })),
  [{ chunkIndex: 0, bytes: 4 }, { chunkIndex: 1, bytes: 2 }],
  "overflow handling must finalize only the complete recorder data accepted before the byte ceiling",
);
assert.deepEqual(evidenceCap.bytes(), Buffer.from([1, 2, 3, 4, 5, 6]));
assert.ok(evidenceCap.logs.some((entry) => entry.includes("finalizing valid prefix")));
evidenceCap.assertWiped();
let lateEvidenceReads = 0;
const lateEvidenceBlob = { arrayBuffer() { lateEvidenceReads += 1; throw new Error("late read"); } };
await assert.rejects(evidenceCap.uploader.append(lateEvidenceBlob), /evidence_uploader_closed/);
await assert.rejects(evidenceCap.uploader.finalize(), /evidence_uploader_closed/);
assert.equal(lateEvidenceReads, 0, "completed uploaders must not consume late recorder slices");

// Recorder boundaries must never affect wire chunks or byte order, including an empty slice
// between partial chunks. The final case measures buffer storage using realistic slice sizes.
for (const lengths of [[0], [1], [4], [5], [2, 2], [2, 9, 1], [7, 0, 7], [1, 2, 3, 4, 5], [0, 4, 0, 4, 1],
  [46750, 48123, 44901, 49417, 46875, 47113, 47789, 48221, 9831]]) {
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const chunkBytes = total > 64 ? 32 * 1024 : 4;
  const test = evidenceUploaderHarness({ chunkBytes, maxBytes: Math.max(64, total) });
  const expected = Uint8Array.from({ length: total }, (_, index) => (index * 37 + 1) % 256);
  let offset = 0;
  for (const length of lengths) {
    assert.equal(await test.uploader.append(new Blob([expected.subarray(offset, offset + length)])), true);
    offset += length;
  }
  if (total === 0) {
    await assert.rejects(test.uploader.finalize(), /evidence_clip_size_0/);
  } else {
    const totalChunks = Math.ceil(total / chunkBytes);
    assert.deepEqual(await test.uploader.finalize(), { totalChunks, videoBytes: total });
    assert.deepEqual(test.bytes(), Buffer.from(expected));
    assert.deepEqual(test.packets.map((packet) => packet.chunkIndex), Array.from({ length: totalChunks }, (_, index) => index));
    assert.deepEqual(test.acknowledgements, Array.from({ length: totalChunks }, (_, index) => index + 1));
    assert.deepEqual(test.packets.map((packet) => Buffer.from(packet.chunkBase64, "base64").length),
      Array.from({ length: totalChunks }, (_, index) => Math.min(chunkBytes, total - index * chunkBytes)));
  }
  assert.equal(test.allocatedBytes(), chunkBytes, "only one chunk-sized remainder buffer may be allocated");
  test.assertWiped();
}

let unlockEvidenceAck, evidenceAckReached;
const evidenceAckGate = new Promise((resolve) => { unlockEvidenceAck = resolve; });
const evidenceAckEntered = new Promise((resolve) => { evidenceAckReached = resolve; });
const blockedEvidence = evidenceUploaderHarness({ ack: async (_, target) => {
  if (target === 1) { evidenceAckReached(); await evidenceAckGate; }
} });
const blockedEvidenceAppend = blockedEvidence.uploader.append(new Blob([Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]));
await evidenceAckEntered;
assert.equal(blockedEvidence.packets.length, 1, "chunk two must wait for the durable ACK for chunk one");
await assert.rejects(blockedEvidence.uploader.append(lateEvidenceBlob), /evidence_uploader_busy/);
await assert.rejects(blockedEvidence.uploader.finalize(), /evidence_uploader_busy/);
assert.equal(lateEvidenceReads, 0, "reentrant calls must not read or overwrite the active byte buffers");
unlockEvidenceAck();
await blockedEvidenceAppend;
assert.deepEqual(await blockedEvidence.uploader.finalize(), { totalChunks: 3, videoBytes: 10 });
assert.deepEqual(blockedEvidence.bytes(), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
blockedEvidence.assertWiped();

// Failures must wipe both the previous remainder and incoming bytes, including failures that
// occur after the transport accepted a chunk but before its durable server ACK.
for (const phase of ["post", "ack", "read", "disabled", "finalize"]) {
  const fail = async () => { throw new Error("evidence test failure"); };
  const test = evidenceUploaderHarness({
    post: phase === "post" || phase === "finalize" ? fail : undefined,
    ack: phase === "ack" ? fail : undefined,
  });
  await test.uploader.append(new Blob([Uint8Array.from([11, 12])]));
  if (phase === "disabled") test.disable();
  const operation = phase === "finalize" ? test.uploader.finalize()
    : test.uploader.append(phase === "read" ? { arrayBuffer: fail }
      : new Blob([Uint8Array.from([13, 14, 15, 16, 17, 18])]));
  await assert.rejects(operation, /evidence test failure|gameplay_proof_disabled/);
  test.assertWiped();
  await assert.rejects(test.uploader.append(lateEvidenceBlob), /evidence_uploader_closed/);
  await assert.rejects(test.uploader.finalize(), /evidence_uploader_closed/);
}
assert.equal(lateEvidenceReads, 0);
assert.doesNotMatch(nui, /canvasScreenshotBlob/);
assert.doesNotMatch(nui, /screenshotBase64/);
assert.doesNotMatch(server, /screenshotBase64/);
assert.doesNotMatch(server, /totalScreenshotChunks/);
assert.match(
  bansPage,
  /<EvidenceVideoPlayer[\s\S]*?src=\{`\$\{ban\.evidenceUrl\}\/clip\.webm`\}[\s\S]*?poster=\{`\$\{ban\.evidenceUrl\}\/screenshot\.webp`\}[\s\S]*?\/>[\s\S]*?<img[\s\S]*?src=\{`\$\{ban\.evidenceUrl\}\/screenshot\.webp`\}[\s\S]*?crossOrigin="use-credentials"/,
  "ban details must render the authenticated evidence player with its derived poster directly above the screenshot",
);
assert.match(
  evidenceVideoPlayer,
  /<video[\s\S]*?src=\{src\}[\s\S]*?poster=\{poster\}[\s\S]*?preload="auto"[\s\S]*?crossOrigin="use-credentials"/,
  "the evidence player must preload its clip and poster through the authenticated evidence proxy",
);
assert.match(ingressHandlers, /extractFirstFrameScreenshot/);
assert.match(ingressHandlers, /ffmpeg/);
assert.match(ingressHandlers, /-frames:v.*1/);
assert.match(
  ingressHandlers,
  /catch \(error\) \{[\s\S]*stat\(screenshotPath\)[\s\S]*screenshot\.isFile\(\)[\s\S]*screenshot\.size > 0[\s\S]*EvidenceMediaUnprocessableError/,
  "a disconnect-truncated WebM must keep a first frame that FFmpeg decoded before its EOF exit",
);
assert.match(ingressHandlers, /-q:v", "95"/);
assert.match(ingressHandlers, /await scheduleEvidenceScreenshot\(\{/);
assert.match(ingressHandlers, /if \(screenshot\.length < 1\)/);
assert.match(ingressHandlers, /readFile\(path\.join\(directory, "screenshot\.webp"\)\)/);
assert.doesNotMatch(ingressHandlers, /screenshotPartPath/);
assert.doesNotMatch(ingressHandlers, /totalScreenshotChunks/);
assert.match(evidenceRoute, /Exact 5-second capture after detection · 720p \/ 40 FPS/);
assert.match(bansPage, /\$\{ban\.evidenceUrl\}\/screenshot\.webp/);

// Repeated transport_ready frames are idempotent and cannot re-arm the bootstrap deadline once it
// has already been cleared - only the initial not-yet-ready -> ready transition does that.
const readyHandler = blockBetween(server, "local function handleSecureTransportReady", "local POLY_LIMB_BITS = 13");
assert.match(readyHandler, /if not state\.ready then[\s\S]*state\.initDeadline = 0/);
assert.match(readyHandler, /noteBootstrapWatchdogTick\(GetGameTimer\(\)\)/);
assert.match(readyHandler, /logBootstrapStage\([\s\S]*'transport_ready'/);
assert.doesNotMatch(server, /sanitizeLogText/);
assert.match(
  server,
  /logProtectionChannelDesync = function[\s\S]*boundedPublicDiagnostic\(code, 64\)[\s\S]*boundedPublicDiagnostic\(details or '', 180\)/,
  "the desync logger must use the existing bounded diagnostic helper and never call an undefined sanitizer",
);
for (const stage of [
  "isolated",
  "spawn_observed",
  "transport_ready",
  "first_heartbeat",
  "first_live_state",
  "live_state_established",
  "ready_issued",
  "ready_confirmed",
  "bucket_released",
]) {
  assert.ok(server.includes(`'${stage}'`), `missing one-shot bootstrap diagnostic stage: ${stage}`);
}

const initFailureHandler = blockBetween(
  server,
  "RegisterNetEvent('wails:transportInitFailed')",
  "RegisterNetEvent('wails:clientProtocolFailure')",
);
assert.match(initFailureHandler, /matchesCurrentPublicSession\(/);
assert.match(initFailureHandler, /disconnectClientSession\(/);
assert.doesNotMatch(initFailureHandler, /DropPlayer\(/);
assert.doesNotMatch(initFailureHandler, /reportAndBanPlayer\(/);

// Static C2S events are reserved for bootstrap/restart recovery, bootstrap/protocol failure,
// emergency tamper and the independently Poly1305-authenticated heartbeat. Every ordinary
// application path (detections, evidence, WebRTC, live state) must use the encrypted dispatcher,
// with no legacy downgrade handler left registered.
assert.match(client, /local sessionToken\s*\n/);
assert.match(client, /^sessionToken = nil$/m);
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
assert.match(client, /Trusted\.pcall\(internalTriggerServerEvent, data\.eventName, data\.frameJson\)/);
assert.match(client, /TriggerLatentServerEventInternal[\s\S]*payload:len\(\)[\s\S]*Trusted\.tonumber\(bps\)/);
assert.match(server, /secureMessageHandlers\.evidence_upload/);
assert.match(server, /secureMessageHandlers\.live_state/);
assert.match(server, /secureMessageHandlers\.webrtc_client_event/);
assert.match(server, /secureMessageHandlers\.native_watch/);
assert.match(server, /RegisterNetEvent\('machmaldieseseinedingoderso'\)/);
assert.match(client, /local zumserver = trustedTriggerServerEvent/);
assert.match(client, /Trusted\.pcall\(zumserver, 'machmaldieseseinedingoderso'/);
for (const reservedStaticEvent of [
  "wails:requestInit", "wails:clientProtocolFailure", "wails:transportInitFailed",
  "wails:nativeTampered", "machmaldieseseinedingoderso",
]) {
  assert.ok(
    client.includes(`'${reservedStaticEvent}'`) && server.includes(`'${reservedStaticEvent}'`),
    `missing reviewed static bootstrap/tamper/heartbeat event: ${reservedStaticEvent}`,
  );
}

// Only the reviewed Auto Clientloader, bootstrap, policy and report-ACK events may be sent through
// literal S2C names. The heartbeat ready/refill names are private constants and are asserted
// separately below.
const staticServerToClientEvents = [
  ...new Set([...server.matchAll(/TriggerClientEvent\(\s*'([^']+)'/g)].map((match) => match[1])),
].sort();
assert.deepEqual(staticServerToClientEvents, [
  "__wails_clientloader:status",
  "wails:action-grant:update",
  "wails:detection-config:update",
  "wails:detection-report:ack",
  "wails:gameplay-proof:update",
  "wails:init",
  "wails:installed-weapon:update",
  "wails:movement-rebase",
  "wails:native-watch:update",
  "wails:resource-catalog:update",
  "wails:spoofed-bullet:check",
]);
const staticClientRegistrations = [
  ...client.matchAll(/internalRegisterNetEvent\(\s*'([^']+)'/g),
].map((match) => match[1]);
assert.deepEqual(staticClientRegistrations, ["wails:init"]);
for (const [eventName, clientKey] of [
  ["wails:detection-report:ack", "detectionReportAck"],
  ["wails:detection-config:update", "detectionConfigUpdate"],
  ["wails:gameplay-proof:update", "gameplayProofUpdate"],
  ["wails:native-watch:update", "nativeWatchUpdate"],
  ["wails:action-grant:update", "actionGrantUpdate"],
  ["wails:movement-rebase", "movementRebase"],
  ["wails:installed-weapon:update", "installedWeaponUpdate"],
  ["wails:resource-catalog:update", "resourceCatalogUpdate"],
  ["wails:spoofed-bullet:check", "spoofedBulletCheck"],
]) {
  assert.match(server, new RegExp(`['"]${eventName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]`));
  assert.match(client, new RegExp(`${clientKey}\\s*=\\s*['"]${eventName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]`));
  assert.match(client, new RegExp(`internalRegisterNetEvent\\(AUTHORITATIVE_CLIENT_EVENTS\\.${clientKey}\\)`));
}
const actionGrantHandler = blockBetween(
  client,
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.actionGrantUpdate)",
  "internalRegisterNetEvent('wails:init')",
);
assert.match(actionGrantHandler, /isAuthoritativeServerEvent\('action-grant-update'\)/);
assert.match(actionGrantHandler, /token ~= sessionToken/);
assert.match(actionGrantHandler, /durationMs < 0 or durationMs > 5000/);
assert.match(actionGrantHandler, /remainingUses < 0 or remainingUses > 8/);
assert.match(actionGrantHandler, /revision <= trustedSessionState\.actionGrantRevision/);
assert.match(server, /'wails\.integration\.grace'/);
assert.match(server, /exports\('GrantPlayerAction'/);
assert.doesNotMatch(server, /RegisterNetEvent\('wails:action-grant/);
assert.match(server, /installedActionDurationMs\s*=\s*3000/);
assert.match(server, /RegisterNetEvent\('wails:installedActionObservation'/);
// Session identity first, then a rate bucket: the shared 'installed' one, or the dedicated one for
// weapon handovers so other observation traffic cannot starve an attribution.
assert.match(
  server,
  /matchesCurrentPublicSession\([\s\S]*?allowRequest\(src, weaponHandover and 'installedweapon' or 'installed'\)/,
);
assert.match(server, /installed = \{ burst = 80, window = 10000 \}/);
assert.match(server, /installedweapon = \{ burst = 48, window = 10000 \}/);
assert.match(server, /exports\('ObserveInstalledAction'/);
assert.match(server, /isInstalledIntegrationResource\(invokingResource\)/);
assert.match(server, /installedActionNativeCategories\[nativeName\]/);
assert.match(server, /recordInstalledEntityIntent\(\s*0,/);
assert.match(server, /consumeInstalledEntityIntent\(\s*sender, entityType, model\s*\)/);
assert.match(server, /consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)/);
const explosionEventHandler = blockBetween(
  server,
  "AddEventHandler('explosionEvent'",
  "AddEventHandler('fireEvent'",
);
assert.match(
  explosionEventHandler,
  /if spawnExplosionActive[\s\S]*?explosionType ~= 34[\s\S]*?ignoredExplosionWeaponHashes\[weaponHash\] ~= true[\s\S]*?hasActionGrant\(sender, 'entity'\)[\s\S]*?consumeInstalledEntityIntent\(sender, 'explosion', explosionType\)[\s\S]*?ban\(sender, 'SpawnExplosion'/,
  "only the exact active SpawnExplosion lane may consume either one-shot provenance source",
);
// Being inside the SpawnExplosion lane is not enough on its own: resolving provenance before the
// benign early returns spends the intent belonging to the next legitimate spawn on an event this
// handler was never going to judge. The consumption has to sit after every one of those returns.
const explosionBenignReturn = explosionEventHandler.indexOf("if tonumber(data.damageScale or 0) <= 0");
const explosionIntentConsumptions = [...explosionEventHandler.matchAll(
  /consumeInstalledEntityIntent\(sender, 'explosion', explosionType\)/g,
)].map((match) => match.index);
assert.equal(explosionIntentConsumptions.length, 1);
assert.ok(
  explosionBenignReturn !== -1 && explosionIntentConsumptions[0] > explosionBenignReturn,
  "explosion provenance must not be consumed before the benign payload returns",
);
const particleEventHandler = blockBetween(
  server,
  "AddEventHandler('ptFxEvent'",
  "AddEventHandler('weaponDamageEvent'",
);
assert.match(
  particleEventHandler,
  /if spawnParticleActive and not particleAllowed then[\s\S]*?hasActionGrant\(sender, 'entity'\)[\s\S]*?consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)[\s\S]*?ban\(sender, 'SpawnParticle'/,
  "only the exact active SpawnParticle lane may consume either one-shot provenance source",
);
// Same ordering rule as explosions, with one more case: an allowlisted particle is never judged
// by this lane, so it must not spend the intent either.
const particleAllowlistRead = particleEventHandler.indexOf(
  "local particleAllowed = policyHashContains('WhiteListedParticles', data.effectHash)",
);
const particleAggregateGuard = particleEventHandler.indexOf("aggregateRateExceeded(sender, 'particle', 90)");
const particleIntentConsumptions = [...particleEventHandler.matchAll(
  /consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)/g,
)].map((match) => match.index);
assert.equal(particleIntentConsumptions.length, 1);
assert.ok(
  particleAllowlistRead !== -1 && particleAggregateGuard !== -1
    && particleIntentConsumptions[0] > particleAllowlistRead
    && particleIntentConsumptions[0] > particleAggregateGuard,
  "particle provenance must not be consumed before the allowlist verdict or the rate guard",
);

function exactSpawnProvenanceDecision(active, actionGranted, intentGranted) {
  let actionGrantReads = 0;
  let installedIntentReads = 0;
  let hasActionGrant = false;
  let hasInstalledIntent = false;
  if (active) {
    actionGrantReads += 1;
    hasActionGrant = actionGranted;
    installedIntentReads += 1;
    hasInstalledIntent = intentGranted;
  }
  return {
    actionGrantReads,
    installedIntentReads,
    authorized: hasActionGrant || hasInstalledIntent,
  };
}
assert.deepEqual(
  exactSpawnProvenanceDecision(false, true, true),
  { actionGrantReads: 0, installedIntentReads: 0, authorized: false },
  "a disabled or exactly bypassed spawn lane must not steal provenance from the next event",
);
assert.deepEqual(
  exactSpawnProvenanceDecision(true, true, true),
  { actionGrantReads: 1, installedIntentReads: 1, authorized: true },
  "both one-shot sources must be consumed independently even when the first one authorizes",
);
const entityCreatingHandler = blockBetween(
  server,
  "AddEventHandler('entityCreating'",
  "AddEventHandler('startNetworkSyncedSceneEvent'",
);
const playerScriptFamilyRead = entityCreatingHandler.indexOf(
  "local playerScriptFamilyActive = playerScriptEntityFamilyActiveFor(sender, entityType)",
);
const populationRead = entityCreatingHandler.indexOf("local populationType = GetEntityPopulationType(entity)");
const ambientPopulationBypass = entityCreatingHandler.indexOf("if populationType <= 4 then");
const type5AiBranchStart = entityCreatingHandler.indexOf("if populationType == 5 then");
const aiOnlyScriptReturn = entityCreatingHandler.indexOf("if not playerScriptFamilyActive then return end");
const firstOwnerCancellation = entityCreatingHandler.indexOf("if firstOwner ~= sender then");
const modelZeroCancellation = entityCreatingHandler.indexOf("if model == 0 and entityType ~= 0 then");
const entityGrantConsumption = entityCreatingHandler.indexOf(
  "WailsSessionSecurityPrivate.hasActionGrant(sender, 'entity')",
);
assert.ok(
  playerScriptFamilyRead !== -1
    && playerScriptFamilyRead < populationRead
    && populationRead < ambientPopulationBypass
    && ambientPopulationBypass < type5AiBranchStart
    && type5AiBranchStart < aiOnlyScriptReturn
    && aiOnlyScriptReturn < firstOwnerCancellation
    && ambientPopulationBypass < firstOwnerCancellation
    && firstOwnerCancellation < modelZeroCancellation
    && modelZeroCancellation < entityGrantConsumption,
  "Type-5 and AI-only Type-6/7 isolation must happen before model/provenance enforcement",
);
assert.match(
  entityCreatingHandler,
  /if isPed or isVehicle then[\s\S]*populationType < 1 or populationType > 7 then return end[\s\S]*populationType <= 4 then[\s\S]*if disableNpcPopulation then CancelEvent\(\) end[\s\S]*if populationType == 5 then[\s\S]*if disableNpcPopulation then[\s\S]*CancelEvent\(\)[\s\S]*return/,
  "ordinary population must stay isolated while Type-5 AIv2 remains independently reachable",
);
// A migrated Ped/Vehicle (first owner differs from the current owner) is never judged or banned
// against the current owner, who may be the victim. Only a curated blacklisted model is cancelled,
// and that cancellation bans nobody. Objects keep the plain cancellation.
const migratedOwnerBranch = entityCreatingHandler.slice(firstOwnerCancellation, modelZeroCancellation);
assert.doesNotMatch(
  migratedOwnerBranch,
  /\bban\(/,
  "a migrated Ped/Vehicle is never banned against its current owner",
);
assert.match(
  migratedOwnerBranch,
  /activeFor\(sender, 'VehicleBlacklist'\)[\s\S]*policyHashContains\('BlackListedVehicles'[\s\S]*CancelEvent\(\)/,
  "a listed vehicle model still cancels on a migrated entity",
);
assert.match(
  migratedOwnerBranch,
  /activeFor\(sender, 'PedBlacklist'\)[\s\S]*policyHashContains\('BlackListedPeds'[\s\S]*CancelEvent\(\)/,
  "a listed ped model still cancels on a migrated entity",
);

// Ground check: a probe that has not finished yields no verdict. Treating its missing hit as
// "no ground" banned standing players whenever the probe lagged.
assert.match(
  client,
  /local ready, hit = readRay\(ray\)\s*if ready ~= 2 then\s*pending = true/,
  "an unfinished ground probe must not be read as a missing hit",
);
// A shot stamp is set before the unarmed filter: a shot with an unarmed weapon read still counts as a
// shot for the damage-without-shot check.
assert.match(
  client,
  /suite\.states\.lastShotAt = gunshotAt\s*if weapon == 0 or weapon == -1569615261 then return end/,
  "the shot stamp must not depend on the armed weapon read",
);
// An unreadable ped is not a ped change: the cycle returns without clearing the strike ledger.
assert.doesNotMatch(
  client,
  /if ped == 0 or playerId < 0 or not native\('DoesEntityExist', false, ped\) then\s*resetRuntimeState\(\)/,
  "an unreadable ped must not reset the runtime state",
);
// Native-triggered settle windows (fade, cutscene, switch) are capped, so a hook holding one of them
// true cannot keep every lane that waits for the window silent.
assert.match(
  client,
  /nativeWithinCap = nativeTrigger\s*and \(settleClock - state\.settleNativeSince\) % 4294967296 <= 60000/,
  "native settle triggers must be capped",
);
assert.doesNotMatch(
  entityCreatingHandler,
  /entityType == 2 and populationType == 0 then\s*CancelEvent\(\)/,
  "unknown vehicle population must remain untouched instead of being cancelled",
);

function entityPopulationDecision({
  kind, populationType, disableNpcPopulation = false, currentOwner = 7, firstOwner = 7,
  normalFamilyActive = false, spawnAiActive = false, marked = false, ownedByPlayer = false,
  markedBurstCount = 0, playerPed = false,
}) {
  if (currentOwner == null) return "untouched";
  if (!Number.isInteger(populationType) || populationType < 1 || populationType > 7) return "untouched";
  if (populationType <= 4) return disableNpcPopulation ? "suppressed" : "untouched";
  if (populationType === 5) {
    if (disableNpcPopulation) return "suppressed";
    if (!spawnAiActive || firstOwner !== currentOwner || playerPed || !marked) return "untouched";
    if (kind === "vehicle") return ownedByPlayer ? "blocked" : "untouched";
    return markedBurstCount >= 6 ? "blocked" : "untouched";
  }
  if (!normalFamilyActive || firstOwner !== currentOwner || playerPed) return "untouched";
  return "player_or_script_detection_path";
}

for (const kind of ["ped", "vehicle"]) {
  for (let populationType = 1; populationType <= 5; populationType += 1) {
    assert.equal(
      entityPopulationDecision({ kind, populationType }),
      "untouched",
      `${kind} population type ${populationType} must remain untouched without an explicit policy`,
    );
    assert.equal(
      entityPopulationDecision({ kind, populationType, disableNpcPopulation: true }),
      "suppressed",
      `DisableNPCPopulation must suppress ${kind} population type ${populationType} without banning`,
    );
  }
  for (const populationType of [0, -1, 8]) {
    assert.equal(entityPopulationDecision({ kind, populationType }), "untouched");
  }
  for (const populationType of [6, 7]) {
    assert.equal(
      entityPopulationDecision({ kind, populationType, spawnAiActive: true }),
      "untouched",
      `AI-only ${kind} type ${populationType} must not reach model or provenance handling`,
    );
    assert.equal(
      entityPopulationDecision({ kind, populationType, normalFamilyActive: true }),
      "player_or_script_detection_path",
      `normal ${kind} detections must retain type-${populationType} enforcement`,
    );
  }
}
for (let markedBurstCount = 1; markedBurstCount <= 5; markedBurstCount += 1) {
  assert.equal(
    entityPopulationDecision({
      kind: "ped", populationType: 5, spawnAiActive: true, marked: true, markedBurstCount,
    }),
    "untouched",
    "a single/short released-ped sequence must remain untouched",
  );
}
assert.equal(
  entityPopulationDecision({
    kind: "ped", populationType: 5, spawnAiActive: true, marked: true, markedBurstCount: 6,
  }),
  "blocked",
  "SpawnPedAI must cancel the sixth strongly marked Type-5 ped without requiring population disable",
);
assert.equal(
  entityPopulationDecision({
    kind: "vehicle", populationType: 5, spawnAiActive: true, marked: true, ownedByPlayer: true,
  }),
  "blocked",
  "SpawnVehicleAI must cancel released, player-owned Type-5 vehicle evidence",
);
assert.equal(
  entityPopulationDecision({
    kind: "vehicle", populationType: 5, spawnAiActive: true, marked: true, ownedByPlayer: false,
  }),
  "untouched",
  "an ordinary released ambient vehicle, including a train, is not enforcement proof",
);
assert.equal(
  entityPopulationDecision({
    kind: "vehicle", populationType: 5, disableNpcPopulation: true,
    spawnAiActive: true, marked: true, ownedByPlayer: true,
  }),
  "suppressed",
  "population disable remains prevention-only even when AI evidence also matches",
);
assert.equal(
  entityPopulationDecision({
    kind: "ped", populationType: 5, spawnAiActive: true, marked: true,
    markedBurstCount: 6, firstOwner: 8,
  }),
  "untouched",
  "ambiguous owner attribution must never cancel an AI entity",
);

const aiEvidenceVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(aiEvidenceVm);
const aiEvidenceVector = `
local currentOwner = 7
local firstOwner = 7
local marked = true
local owned = true
local playerPed = false
local markedCalls = 0
local ownedCalls = 0
local vehicleSpeed = 0.0
local engineRunning = false
local lockStatus = 0
local vehicleX = 0.5

local function validPlayer(value)
    if value == 7 then return 7 end
    return nil
end

function NetworkGetEntityOwner()
    return currentOwner
end

function NetworkGetFirstEntityOwner()
    return firstOwner
end

function HasEntityBeenMarkedAsNoLongerNeeded()
    markedCalls = markedCalls + 1
    if marked == 'error' then error('marked unavailable') end
    return marked
end

function HasVehicleBeenOwnedByPlayer()
    ownedCalls = ownedCalls + 1
    if owned == 'error' then error('owned unavailable') end
    return owned
end

function IsPedAPlayer()
    return playerPed
end

function GetEntitySpeed()
    if vehicleSpeed == 'error' then error('speed unavailable') end
    return vehicleSpeed
end

function GetIsVehicleEngineRunning()
    if engineRunning == 'error' then error('engine unavailable') end
    return engineRunning
end

function GetVehicleDoorLockStatus()
    if lockStatus == 'error' then error('lock unavailable') end
    return lockStatus
end

function GetPlayerPed()
    return 909
end

-- fengari has no CFX vector3, so model just enough of it that #(a - b) means distance.
local vectorMeta = {}
vectorMeta.__index = vectorMeta
vectorMeta.__sub = function(a, b)
    return setmetatable({ x = a.x - b.x, y = a.y - b.y, z = a.z - b.z }, vectorMeta)
end
vectorMeta.__len = function(v)
    return math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
end
local function makeVector(x, y, z)
    return setmetatable({ x = x, y = y, z = z }, vectorMeta)
end

function GetEntityCoords(entity)
    if entity == 909 then return makeVector(0.0, 0.0, 0.0) end
    return makeVector(vehicleX, 0.0, 0.0)
end

${aiEvidenceHelpers}

local vehicleMatch, vehicleReason = hasReleasedPlayerOwnedVehicle(101, 7)
assert(vehicleMatch == true and vehicleReason == 'released-player-owned')
owned = false
assert(hasReleasedPlayerOwnedVehicle(101, 7) == false)
marked = false
assert(hasReleasedPlayerOwnedVehicle(101, 7) == false)
marked = true
owned = 'error'
assert(hasReleasedPlayerOwnedVehicle(101, 7) == false)
owned = true
currentOwner = 8
markedCalls = 0
ownedCalls = 0
assert(hasReleasedPlayerOwnedVehicle(101, 7) == false)
assert(markedCalls == 0 and ownedCalls == 0)

-- Staged menu spawn: released, never player-owned, stationary, engine off, unlocked, at the
-- spawner's feet. Each condition is then broken one at a time; every one of them alone has to be
-- enough to withdraw the evidence, otherwise an ordinary nearby car satisfies the signature.
currentOwner = 7
firstOwner = 7
marked = true
owned = false
local stagedMatch, stagedReason = hasStagedVehicleSpawnEvidence(101, 7)
assert(stagedMatch == true and stagedReason == 'released-staged-at-spawner')
owned = true
assert(hasStagedVehicleSpawnEvidence(101, 7) == false)
owned = false
vehicleSpeed = 0.4
assert(hasStagedVehicleSpawnEvidence(101, 7) == false)
vehicleSpeed = 0.0
engineRunning = true
assert(hasStagedVehicleSpawnEvidence(101, 7) == false)
engineRunning = false
lockStatus = 2
assert(hasStagedVehicleSpawnEvidence(101, 7) == false)
lockStatus = 0
vehicleX = 9.0
assert(hasStagedVehicleSpawnEvidence(101, 7) == false)
vehicleX = 0.5
assert(hasStagedVehicleSpawnEvidence(101, 7) == true)
-- A build without one of these natives must produce no evidence rather than a wrong verdict.
lockStatus = 'error'
assert(hasStagedVehicleSpawnEvidence(101, 7) == false)
lockStatus = 0
owned = true
marked = true

currentOwner = 7
firstOwner = 7
playerPed = false
marked = true
assert(hasPedAiV2Evidence(202, 7) == true)
playerPed = true
assert(hasPedAiV2Evidence(202, 7) == false)
playerPed = false
marked = 'error'
assert(hasPedAiV2Evidence(202, 7) == false)
marked = true
firstOwner = 8
markedCalls = 0
assert(hasPedAiV2Evidence(202, 7) == false)
assert(markedCalls == 0)
return 'ok'
`;
assert.equal(lauxlib.luaL_loadstring(aiEvidenceVm, to_luastring(aiEvidenceVector)), lua.LUA_OK);
assert.equal(lua.lua_pcall(aiEvidenceVm, 0, 1, 0), lua.LUA_OK);
assert.equal(to_jsstring(lua.lua_tostring(aiEvidenceVm, -1)), "ok");
lua.lua_close(aiEvidenceVm);

assert.match(
  entityCreatingHandler,
  /actionGrant = WailsSessionSecurityPrivate\.hasActionGrant\(sender, 'entity'\) == true,[\s\S]*installedIntent = WailsSessionSecurityPrivate\.consumeInstalledEntityIntent\(\s*sender, entityType, model\s*\) == true,[\s\S]*local function hasInstalledEntityIntent\(\)[\s\S]*return resolveEntityProvenance\(\)\.installedIntent[\s\S]*local function hasEntityProvenance\(\)[\s\S]*return resolved\.actionGrant or resolved\.installedIntent/,
  "generic entity grace and exact installed spawn provenance must remain distinct",
);
const vehicleBlacklistHandler = blockBetween(
  entityCreatingHandler,
  "if activeFor(sender, 'VehicleBlacklist') and vehicleBlacklisted and isPlayerOrScriptVehicle then",
  "if activeFor(sender, 'VehicleWhitelist') and not vehicleAllowed then",
);
assert.match(
  entityCreatingHandler,
  /local isPlayerOrScriptVehicle = isVehicle and \(populationType == 6 or populationType == 7\)[\s\S]*local vehicleBlacklisted, blacklistedVehicle = policyHashContains\('BlackListedVehicles', model\)[\s\S]*if activeFor\(sender, 'VehicleBlacklist'\) and vehicleBlacklisted and isPlayerOrScriptVehicle then/,
  "the authenticated Panel blacklist must enforce only explicitly player/script-created population types",
);
assert.match(
  vehicleBlacklistHandler,
  /CancelEvent\(\)[\s\S]*if hasInstalledEntityIntent\(\) then return end[\s\S]*ban\(sender, 'VehicleBlacklist'/,
  "an exact installed resource intent must block the vehicle without banning its assigned player",
);
assert.doesNotMatch(
  vehicleBlacklistHandler,
  /hasEntityActionGrant|hasEntityProvenance/,
  "a generic entity grant must never bypass VehicleBlacklist",
);

function vehicleBlacklistDecision({
  currentOwner, firstOwner, populationType, disableNpcPopulation = false,
  trustedInstalledIntent, intendedModel, model, blacklisted,
}) {
  if (currentOwner == null || firstOwner !== currentOwner) return { blocked: false, banned: false };
  if (!Number.isInteger(populationType) || populationType < 1 || populationType > 7) {
    return { blocked: false, banned: false };
  }
  if (populationType <= 5 && !disableNpcPopulation) return { blocked: false, banned: false };
  if (!blacklisted) return { blocked: false, banned: false };
  if (populationType <= 5) return { blocked: false, banned: false };
  const exactInstalledIntent = trustedInstalledIntent === true && intendedModel === model;
  return { blocked: true, banned: !exactInstalledIntent };
}
assert.deepEqual(
  vehicleBlacklistDecision({
    currentOwner: 7, firstOwner: 7, populationType: 7, trustedInstalledIntent: true,
    intendedModel: 111, model: 111, blacklisted: true,
  }),
  { blocked: true, banned: false },
  "a valid exact resource/model intent must prevent the false ban while retaining the blacklist block",
);
assert.deepEqual(
  vehicleBlacklistDecision({
    currentOwner: 7, firstOwner: 7, populationType: 7, trustedInstalledIntent: false,
    intendedModel: 111, model: 111, blacklisted: true,
  }),
  { blocked: true, banned: true },
  "an unattributed player-owned blacklisted spawn must retain the existing ban path",
);
assert.deepEqual(
  vehicleBlacklistDecision({
    currentOwner: 7, firstOwner: 7, populationType: 6, trustedInstalledIntent: true,
    intendedModel: 222, model: 111, blacklisted: true,
  }),
  { blocked: true, banned: true },
  "an intent for another model must not authorize the observed blacklisted model",
);
assert.deepEqual(
  vehicleBlacklistDecision({
    currentOwner: 7, firstOwner: 8, populationType: 7, trustedInstalledIntent: false,
    intendedModel: 111, model: 111, blacklisted: true,
  }),
  { blocked: false, banned: false },
  "owner migration ambiguity must remain completely untouched",
);
assert.deepEqual(
  vehicleBlacklistDecision({
    currentOwner: 7, firstOwner: 7, populationType: 7, trustedInstalledIntent: false,
    intendedModel: 111, model: 333, blacklisted: false,
  }),
  { blocked: false, banned: false },
  "a vehicle absent from the Panel blacklist must not enter the VehicleBlacklist enforcement path",
);
for (let populationType = 1; populationType <= 5; populationType += 1) {
  assert.deepEqual(
    vehicleBlacklistDecision({
      currentOwner: 7, firstOwner: 7, populationType, trustedInstalledIntent: false,
      intendedModel: null, model: 111, blacklisted: true,
    }),
    { blocked: false, banned: false },
    `NPC population type ${populationType} must never punish its assigned network owner`,
  );
}
for (const populationType of [6, 7]) {
  assert.deepEqual(
    vehicleBlacklistDecision({
      currentOwner: 7, firstOwner: 7, populationType, trustedInstalledIntent: false,
      intendedModel: null, model: 111, blacklisted: true,
    }),
    { blocked: true, banned: true },
    `unattributed blacklisted player/script population type ${populationType} must retain cancellation and ban`,
  );
}
assert.deepEqual(
  vehicleBlacklistDecision({
    currentOwner: 7, firstOwner: 7, populationType: 0, trustedInstalledIntent: false,
    intendedModel: null, model: 111, blacklisted: true,
  }),
  { blocked: false, banned: false },
  "an unknown population type must remain untouched instead of being cancelled or banned",
);
const vehicleLimiterHandler = blockBetween(
  entityCreatingHandler,
  "if vehicleLimiterApplies then",
  "if activeFor(sender, 'AntiThrowVehicles')",
);
assert.match(
  entityCreatingHandler,
  /local isPlayerOrScriptVehicle = isVehicle and \(populationType == 6 or populationType == 7\)[\s\S]*?local vehicleLimiterApplies = activeFor\(sender, 'VehicleLimiter'\) and isPlayerOrScriptVehicle/,
  "VehicleLimiter applicability must require an explicitly player/script-created population type",
);
assert.match(
  vehicleLimiterHandler,
  /if vehicleLimiterApplies then[\s\S]*?entityRateExceeded\(\s*sender,\s*'vehicle'/,
  "only attributed population types 6/7 may enter the VehicleLimiter counter",
);
assert.doesNotMatch(
  vehicleLimiterHandler,
  /if enabled\('VehicleLimiter'\) then/,
  "VehicleLimiter must not count a vehicle solely because its Panel switch is enabled",
);

function vehicleLimiterCountsSpawn({ populationType, currentOwner, firstOwner }) {
  return currentOwner != null
    && firstOwner === currentOwner
    && (populationType === 6 || populationType === 7);
}
for (let populationType = 1; populationType <= 5; populationType += 1) {
  assert.equal(
    vehicleLimiterCountsSpawn({ populationType, currentOwner: 7, firstOwner: 7 }),
    false,
    `NPC vehicle population type ${populationType} must not increment VehicleLimiter`,
  );
}
for (const populationType of [6, 7]) {
  assert.equal(
    vehicleLimiterCountsSpawn({ populationType, currentOwner: 7, firstOwner: 7 }),
    true,
    `attributed player/script vehicle population type ${populationType} must retain VehicleLimiter`,
  );
}
assert.equal(
  vehicleLimiterCountsSpawn({ populationType: 7, currentOwner: 7, firstOwner: 8 }),
  false,
  "ambiguous vehicle ownership must not increment VehicleLimiter",
);
assert.equal(
  vehicleLimiterCountsSpawn({ populationType: 0, currentOwner: 7, firstOwner: 7 }),
  false,
  "unknown vehicle population must not increment VehicleLimiter",
);
const antiThrowOccupantGuard = blockBetween(
  server,
  "local function vehicleHasAnyOccupant(vehicle)",
  "AddEventHandler('entityCreating'",
);
assert.match(antiThrowOccupantGuard, /for seat = -1, 31 do/);
assert.match(
  antiThrowOccupantGuard,
  /local readOk, occupant = pcall\(GetPedInVehicleSeat, vehicle, seat\)/,
  "AntiThrowVehicles must treat every driver/passenger seat as server-observed state",
);
assert.match(
  antiThrowOccupantGuard,
  /if not readOk or occupant == nil or occupant ~= 0 then return true end/,
  "an occupied or unreadable seat must make AntiThrowVehicles inconclusive",
);
assert.match(
  antiThrowOccupantGuard,
  /local function entityRemainsAttributedToPlayer\(entity, sender\)[\s\S]*?pcall\(NetworkGetEntityOwner, entity\)[\s\S]*?pcall\(NetworkGetFirstEntityOwner, entity\)[\s\S]*?currentOwner == sender[\s\S]*?firstOwner == sender[\s\S]*?local function vehicleRemainsAttributedToPlayer\(vehicle, sender\)[\s\S]*?entityRemainsAttributedToPlayer\(vehicle, sender\)/,
  "AntiThrowVehicles must retain exact current/first-owner attribution throughout sampling",
);
assert.match(
  antiThrowOccupantGuard,
  /local function readAntiThrowVehicleSpeed\(vehicle, sender, expectedConnectionEpoch\)[\s\S]*?connectionEpochs\[sender\] ~= expectedConnectionEpoch[\s\S]*?vehicleRemainsAttributedToPlayer\(vehicle, sender\)[\s\S]*?vehicleHasAnyOccupant\(vehicle\)/,
  "each AntiThrowVehicles speed sample must fail closed on source reuse, ambiguous ownership or occupancy",
);
const antiThrowVehicleHandler = blockBetween(
  entityCreatingHandler,
  "if activeFor(sender, 'AntiThrowVehicles')",
  "if activeFor(sender, 'SpawnVehicle')",
);
assert.match(
  antiThrowVehicleHandler,
  /if activeFor\(sender, 'AntiThrowVehicles'\) and vehicleRemainsAttributedToPlayer\(entity, sender\)[\s\S]*?and not vehicleHasAnyOccupant\(entity\)/,
  "occupied or ambiguously attributed vehicles must be excluded before sampling",
);
assert.match(
  antiThrowVehicleHandler,
  /local senderConnectionEpoch = WailsSessionSecurityPrivate\.connectionEpochs\[sender\][\s\S]*?for sample = 1, 4 do[\s\S]*?readAntiThrowVehicleSpeed\([\s\S]*?entity,[\s\S]*?sender,[\s\S]*?senderConnectionEpoch[\s\S]*?Wait\(200\)/,
  "AntiThrowVehicles must collect four independently guarded speed samples",
);
assert.match(
  antiThrowVehicleHandler,
  /connectionEpochs\[sender\][\s\S]*?== senderConnectionEpoch[\s\S]*?vehicleRemainsAttributedToPlayer\(entity, sender\)[\s\S]*?not vehicleHasAnyOccupant\(entity\)[\s\S]*?DeleteEntity\(entity\)/,
  "AntiThrowVehicles must rebind source generation, owners and seats immediately before enforcement",
);
assert.doesNotMatch(
  antiThrowVehicleHandler,
  /speed >= 40|delayedSpeed >= 100|delayedSpeed >= 24 and delayedSpeed <= 26|retained exploit velocity/,
  "single velocity observations and the brittle 24-26m/s band must not enforce AntiThrowVehicles",
);
assert.match(
  antiThrowVehicleHandler,
  /firstGain <= -3\.0 or secondGain <= -3\.0 or thirdGain <= -3\.0 then return end/,
  "a clearly decelerating empty vehicle must leave AntiThrowVehicles without enforcement",
);
assert.match(
  antiThrowVehicleHandler,
  /firstGain >= 4\.0 and secondGain >= 4\.0[\s\S]*?secondGain >= 4\.0 and thirdGain >= 4\.0[\s\S]*?totalGain >= 10\.0[\s\S]*?speeds\[4\] >= releasedVehicleLimits\.sustainedThrowMps/,
  "AntiThrowVehicles must require repeated significant acceleration, total gain, and minimum final speed",
);

function antiThrowVehicleDecision({
  sender = 7,
  currentOwners,
  firstOwners,
  occupied,
  speeds,
  connectionEpochs,
  expectedConnectionEpoch = 1,
  finalConnectionEpoch,
}) {
  const observedEpochs = connectionEpochs ?? [
    expectedConnectionEpoch,
    expectedConnectionEpoch,
    expectedConnectionEpoch,
    expectedConnectionEpoch,
  ];
  for (let sample = 0; sample < 4; sample += 1) {
    if (observedEpochs[sample] !== expectedConnectionEpoch
      || currentOwners[sample] !== sender
      || firstOwners[sample] !== sender
      || occupied[sample]) {
      return "skip";
    }
  }
  const gains = [speeds[1] - speeds[0], speeds[2] - speeds[1], speeds[3] - speeds[2]];
  if (gains.some((gain) => gain <= -3)) return "clean_decelerating";
  const repeatedSignificantAcceleration =
    (gains[0] >= 4 && gains[1] >= 4) || (gains[1] >= 4 && gains[2] >= 4);
  if (repeatedSignificantAcceleration && speeds[3] - speeds[0] >= 10 && speeds[3] >= 24) {
    if ((finalConnectionEpoch ?? expectedConnectionEpoch) !== expectedConnectionEpoch) return "skip";
    return "ban_acceleration";
  }
  return "clean";
}
const stableOwners = [7, 7, 7, 7];
const emptySeats = [false, false, false, false];
for (let occupiedSample = 0; occupiedSample < 4; occupiedSample += 1) {
  const occupied = [...emptySeats];
  occupied[occupiedSample] = true;
  assert.equal(antiThrowVehicleDecision({
    currentOwners: stableOwners,
    firstOwners: stableOwners,
    occupied,
    speeds: [0, 8, 16, 25],
  }), "skip", `an occupant at sample ${occupiedSample + 1} must stop AntiThrowVehicles`);
}
assert.equal(antiThrowVehicleDecision({
  currentOwners: [7, 7, 8, 8],
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [0, 8, 16, 25],
}), "skip", "owner migration must make delayed AntiThrowVehicles evidence inconclusive");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [0, 8, 16, 25],
  connectionEpochs: [1, 1, 2, 2],
  expectedConnectionEpoch: 1,
}), "skip", "source-ID reuse during sampling must not transfer AntiThrowVehicles evidence");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [0, 8, 16, 25],
  expectedConnectionEpoch: 1,
  finalConnectionEpoch: 2,
}), "skip", "source-ID reuse immediately before enforcement must suppress AntiThrowVehicles");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [25.17, 24.8, 24.4, 24.1],
}), "clean", "an empty vehicle rolling down naturally from the reported false-ban speed must remain clean");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [25, 31, 27, 35],
}), "clean_decelerating", "a clear slowdown must disprove sustained throw acceleration");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [10, 11, 12, 13],
}), "clean", "minor downhill or replication gains must stay below the acceleration threshold");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [0, 16, 16.5, 17],
}), "clean", "one isolated network correction must not count as repeated acceleration");
assert.equal(antiThrowVehicleDecision({
  currentOwners: stableOwners,
  firstOwners: stableOwners,
  occupied: emptySeats,
  speeds: [0, 8, 16, 25],
}), "ban_acceleration", "repeated significant acceleration of an empty attributed spawn must enforce AntiThrowVehicles");
const spawnObjectHandler = blockBetween(
  entityCreatingHandler,
  "if activeFor(sender, 'SpawnObject')",
  "if WailsSessionSecurityPrivate.legacyDetectionPolicy.LogObjectSpawnsToConsole",
);
assert.match(
  spawnObjectHandler,
  /serverLaneState\.judgeUnattributedObject\(entity, sender, model, hasEntityProvenance\(\), objectAllowed\)/,
  "SpawnObject must judge through the proximity-gated helper and hand it the whitelist verdict",
);
assert.match(
  entityCreatingHandler,
  /local objectAllowed = policyHashContains\('WhiteListedObjects', model\)/,
  "one whitelist lookup feeds the object blacklist, whitelist, limiter and SpawnObject",
);
assert.match(
  entityCreatingHandler,
  /if activeFor\(sender, 'ObjectLimiter'\) and not objectAllowed then/,
  "a whitelisted object model must not count toward ObjectLimiter",
);
const spawnObjectJudge = blockBetween(
  server,
  "function serverLaneState.judgeUnattributedObject(",
  "-- END SpawnObject proximity",
);
assert.doesNotMatch(
  spawnObjectJudge,
  /exceedsRate|entityRateExceeded|Wait\s*\(/,
  "SpawnObject must reject the first unattributed object without a count or time threshold",
);
assert.match(spawnObjectJudge, /CancelEvent\(\)[\s\S]*?ban\(sender, 'SpawnObject'/);
assert.match(spawnObjectJudge, /Player tried to spawn object \(V\d+\)/);
assert.doesNotMatch(
  configurationPage,
  /\["(?:EnableScreenShots|EnableGameplayRecord|CommandPrefix)",/,
  "dead settings must not be presented as working controls",
);
assert.doesNotMatch(configurationPage, /id="gameplay-proof"/);
assert.match(configurationPage, /Persist detection bans \(off = kick only\)/);
assert.match(configurationPage, /Stop server on backdoor detection/);
assert.match(client, /'wails:installedActionObservation'/);
assert.doesNotMatch(
  noclipDraft,
  /Trusted\.HasAnyActionGrace\('movement'\)|Trusted\.HasActionGrant\('movement'\)/,
  "NoClip V1-V15 must not accept mutable client-side grants as a skip authority",
);
assert.doesNotMatch(
  predecessorNoClip,
  /Trusted\.HasAnyActionGrace\('movement'\)|Trusted\.HasActionGrant\('movement'\)/,
  "legacy NoClip must always report candidates for server-owned adjudication",
);
const clientObservationAuthority = blockBetween(
  client,
  "Trusted.HasInstalledActionObservation = function(action)",
  "Trusted.NormalizeInstalledIntentValue = function(value)",
);
assert.match(clientObservationAuthority, /return false/);
assert.match(clientObservationAuthority, /return Trusted\.HasActionGrant\(action\)/);
assert.doesNotMatch(clientObservationAuthority, /installedActionObservations|installedAllowedWeapons|installedAllowedTextures/);
const clientObservationExportStart = client.indexOf("Trusted.pcall(Trusted.registerInstalledActionExport, 'ObserveInstalledAction'");
const clientObservationExportEnd = client.indexOf("internalAddEventHandler('onClientResourceStop'", clientObservationExportStart);
assert.ok(clientObservationExportStart >= 0 && clientObservationExportEnd > clientObservationExportStart);
const clientObservationExport = client.slice(clientObservationExportStart, clientObservationExportEnd);
assert.match(
  clientObservationExport,
  /if action == 'camera' and Trusted\.ProvenanceCheckedObservationNatives\[nativeName\] == true then\s*trustedSessionState\.installedCameraActionAt = now\s*Trusted\.TrackInstalledCamera\(invokingResource, nativeName, detail\)\s*end/,
);
// Camera attribution and the freecam settle window are tracked ahead of the per-resource bucket,
// and only after the injected-call refusal, so a busy resource keeps its cameras attributed while
// an injected camera call earns neither.
assert.ok(
  clientObservationExport.indexOf("if unmanaged == true and Trusted.ProvenanceCheckedObservationNatives[nativeName] == true then")
    < clientObservationExport.indexOf("trustedSessionState.installedCameraActionAt = now")
  && clientObservationExport.indexOf("trustedSessionState.installedCameraActionAt = now")
    < clientObservationExport.indexOf("local bucket = trustedSessionState.installedActionBuckets[invokingResource]"),
);
assert.doesNotMatch(clientObservationExport, /installedActionObservations|lastInstalledTeleportAt|lastInstalledCamEaseAt/);
assert.doesNotMatch(clientObservationExport, /UpdateInstalledWeaponAuthorization|UpdateInstalledTextureAuthorization/);
assert.doesNotMatch(sharedLua, /GrantPlayerAction/);
assert.doesNotMatch(sharedJs, /GrantPlayerAction/);
assert.match(sharedLua, /originalExports\.Wails:ObserveInstalledAction\(nativeName, target, detail\)/);
assert.match(sharedJs, /wailsExports\.ObserveInstalledAction\(nativeName, playerId, detail\)/);
assert.match(server, /durationMs < 0 or durationMs > 5000/);
assert.match(server, /remainingUses = 1,[\s\S]*?resource = invokingResource/);
const publicInstalledObservation = blockBetween(
  server,
  "RegisterNetEvent('wails:installedActionObservation')",
  "WailsSessionSecurityPrivate.isInstalledEventProtectionReady = function(src)",
);
assert.doesNotMatch(publicInstalledObservation, /grantPlayerAction\(|recordInstalledPersistentState\(|recordInstalledEntityIntent\(/);
// The only thing a client observation may do is record a bounded witness. It still creates no
// grant, intent or persistent state. Exactly four witnesses exist and each is narrowly keyed:
// movement by category, appearance by the single native SetPlayerModel, weapon by the single
// native GiveWeaponToPed, health refill by four healing natives. The trailing `end` makes
// this an exhaustive list rather than a list of the branches someone remembered to pin.
assert.match(
  publicInstalledObservation,
  /if action == 'movement' then\s*WailsSessionSecurityPrivate\.recordClientMovementWitness\(src, originResource, detail, nativeName\)/,
);
assert.match(
  publicInstalledObservation,
  /elseif nativeName == 'SetPlayerModel' then[\s\S]*WailsSessionSecurityPrivate\.recordClientAppearanceWitness\(src, originResource\)/,
);
assert.match(
  publicInstalledObservation,
  /elseif nativeName == 'GiveWeaponToPed' or nativeName == 'GiveDelayedWeaponToPed' then[\s\S]*WailsSessionSecurityPrivate\.recordClientWeaponWitness\(src, originResource, detail\)\s*elseif nativeName == 'SetEntityHealth'/,
);
assert.match(
  publicInstalledObservation,
  /elseif nativeName == 'SetEntityHealth' or nativeName == 'ResurrectPed'\s*or nativeName == 'ReviveInjuredPed' or nativeName == 'NetworkResurrectLocalPlayer'\s*then\s*WailsSessionSecurityPrivate\.recordClientHealthRefillWitness\(src, originResource, nativeName\)\s*end/,
);
// The client sends only the observations the server consumes (and the shared hooks only make those on
// the client). Derived from the server handler, not restated: a witness branch the client set misses
// would silently never receive its observation, and a native the client set has but the server
// ignores would spend the player's 'installed' bucket for nothing.
{
  const consumedBlock = blockBetween(client, "Trusted.ServerConsumedObservationNatives = {", "\n    }");
  const clientConsumed = new Set([...consumedBlock.matchAll(/(\w+) = true/g)].map((match) => match[1]));
  const serverCategories = blockBetween(server, "    installedActionNativeCategories = {", "\n    },");
  const serverConsumed = new Set([
    ...[...serverCategories.matchAll(/(\w+) = 'movement'/g)].map((match) => match[1]),
    ...[...publicInstalledObservation.matchAll(/nativeName == '(\w+)'/g)].map((match) => match[1]),
  ]);
  assert.ok(serverConsumed.size >= 16, "server witness natives must be readable from the handler");
  assert.deepEqual([...clientConsumed].sort(), [...serverConsumed].sort(),
    "client observation filter must match the server's witness branches exactly");
  const clientObserve = clientObservationExport;
  assert.ok(
    clientObserve.indexOf("Trusted.TrackInstalledCamera(invokingResource, nativeName, detail)")
      < clientObserve.indexOf("if Trusted.ServerConsumedObservationNatives[nativeName] ~= true then return true end")
    && clientObserve.indexOf("if Trusted.ServerConsumedObservationNatives[nativeName] ~= true then return true end")
      < clientObserve.indexOf("local bucket = trustedSessionState.installedActionBuckets[invokingResource]"),
    "camera attribution stays local and ahead of the filter; the filter sits ahead of the bucket",
  );
  assert.doesNotMatch(clientObserve, /installedIntentNativeKinds/, "client entity intents are never sent");
}
// The quiet failure mode is widening this to `action == 'appearance'`: SetEntityVisible,
// SetEntityAlpha, ResetEntityAlpha, SetPedCanRagdoll and both plate setters share that category
// and ordinary framework code calls them constantly, which would turn a narrow ped-model escape
// into a steady witness supply for anything running inside an instrumented resource.
assert.doesNotMatch(publicInstalledObservation, /action == 'appearance'/);
// Same failure mode, same reason, for the weapon witness: AddAmmoToPed, AddPedAmmo, SetPedAmmo,
// SetAmmoInClip and RefillAmmoInstantly all share the `weapon` category and run constantly.
assert.doesNotMatch(publicInstalledObservation, /action == 'weapon'/);
assert.doesNotMatch(publicInstalledObservation, /action == 'protection'/);
assert.match(
  publicInstalledObservation,
  /matchesCurrentPublicSession\([\s\S]*allowRequest\(src, weaponHandover and 'installedweapon' or 'installed'\)[\s\S]*isInstalledIntegrationResource\(originResource\)[\s\S]*recordClientMovementWitness/,
  "the witness must sit behind the full source/session/resource validation chain",
);
// AntiPedModelChange is the only consumer of the appearance witness, and its suppression path is
// the only place either escape is reachable from a client report.
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.consumeClientAppearanceWitness\(target\)/,
);
const appearanceWitnessConsumers = server.split('consumeClientAppearanceWitness(').length - 1;
assert.equal(
  appearanceWitnessConsumers,
  2,
  "the appearance witness must have exactly one definition and one consumer (pedModelReportSuppressed)",
);
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.pedModelReportSuppressed\(target\)[\s\S]*isAllowedPedModel\(model\)[\s\S]*consumeClientAppearanceWitness\(target\)/,
  "server-observed allowlist first, bounded client witness only afterwards",
);
// Both report carriers must route AntiPedModelChange through the same suppressor. The heartbeat
// lane is a full fallback carrier: leaving it out would mean a report that the encrypted lane
// suppresses still bans if it arrives over the heartbeat instead.
assert.equal(
  server.split('pedModelReportSuppressed(src)').length - 1,
  2,
  "both the encrypted and the heartbeat report lane must consult the suppressor",
);
assert.match(server, /clientReportActionWindows = \{\}/);
assert.match(server, /clientReportActionCategories = \{[\s\S]*?AntiFreeCam = \{ camera = true \}/);
assert.match(server, /AntiLuaMenu = \{ ui = true \}/);
assert.match(server, /AntiVoiceExploits = \{ voice = true \}/);
assert.match(server, /AntiWeaponSpawner = \{ weapon = true \}/);
assert.match(server, /function WailsSessionSecurityPrivate\.hasClientReportActionWindow\(target, detectionType, reason\)/);
assert.match(server, /clientReportDeliveryGraceMs = 5000/);
assert.match(server, /expiresAt = \(expiresAt \+ WailsSessionSecurityPrivate\.clientReportDeliveryGraceMs\)/);
assert.match(server, /WailsSessionSecurityPrivate\.clientReportActionWindows\[src\] = nil/);
assert.match(sharedLua, /installEntityIntentHook\('CreateVehicleServerSetter'/);
assert.match(sharedJs, /\["CreateVehicleServerSetter", \(model\) => model\]/);
assert.match(server, /CreateVehicleServerSetter = 'entity'/);
assert.match(server, /CreateVehicleServerSetter = 2/);
const txAdminVehicleAuthorization = blockBetween(
  server,
  "AddEventHandler('txsv:logger:menuEvent'",
  "function WailsSessionSecurityPrivate.handleInstalledBackdoorFinding",
);
assert.match(txAdminVehicleAuthorization, /trustedGetInvokingResource\(\) ~= 'monitor'/);
assert.match(txAdminVehicleAuthorization, /GetResourceState\('monitor'\) ~= 'started'/);
assert.match(txAdminVehicleAuthorization, /action ~= 'spawnVehicle'/);
assert.match(txAdminVehicleAuthorization, /allowed ~= true/);
assert.match(txAdminVehicleAuthorization, /recordInstalledEntityIntent\([\s\S]*?'CreateVehicleServerSetter'/);
assert.match(txAdminVehicleAuthorization, /grantPlayerAction\([\s\S]*?'entity'/);
const txAdminVehicleAuthorizationVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(txAdminVehicleAuthorizationVm);
const txAdminVehicleAuthorizationVector = `
  local handlers, invokingResource = {}, nil
  local intentCalls, grantCalls = 0, 0
  local WailsSessionSecurityPrivate = {
    installedActionDurationMs = 3000,
    recordInstalledEntityIntent = function(target, nativeName, model, resource)
      assert(target == 42)
      assert(nativeName == 'CreateVehicleServerSetter')
      assert(model == 'adder')
      assert(resource == 'monitor')
      intentCalls = intentCalls + 1
      return true
    end,
    grantPlayerAction = function(target, action, duration, scope)
      assert(target == 42 and action == 'entity' and duration == 3000)
      assert(scope.remainingUses == 4)
      assert(scope.nativeName == 'CreateVehicleServerSetter')
      assert(scope.detail == 'adder' and scope.resource == 'monitor')
      grantCalls = grantCalls + 1
      return true
    end,
  }
  local function trustedGetInvokingResource() return invokingResource end
  local function GetResourceState(name) return name == 'monitor' and 'started' or 'missing' end
  function GetPlayerName(target) return target == 42 and 'Admin' or nil end
  local function AddEventHandler(name, callback) handlers[name] = callback end
  ${txAdminVehicleAuthorization}
  local callback = assert(handlers['txsv:logger:menuEvent'])
  invokingResource = nil
  callback(42, 'spawnVehicle', true, 'adder')
  invokingResource = 'evil-resource'
  callback(42, 'spawnVehicle', true, 'adder')
  invokingResource = 'monitor'
  callback(42, 'spawnVehicle', false, 'adder')
  callback(42, 'deleteVehicle', true, 'adder')
  callback(42, 'spawnVehicle', true, 'adder\\nforged')
  assert(intentCalls == 0 and grantCalls == 0)
  callback(42, 'spawnVehicle', true, 'adder')
  assert(intentCalls == 1 and grantCalls == 1)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(
    txAdminVehicleAuthorizationVm,
    to_luastring(txAdminVehicleAuthorizationVector),
  ),
  lua.LUA_OK,
  "txAdmin vehicle authorization vector must compile",
);
assert.equal(
  lua.lua_pcall(txAdminVehicleAuthorizationVm, 0, 1, 0),
  lua.LUA_OK,
  "only monitor's already-allowed exact spawn may create a Wails entity grant",
);
assert.equal(lua.lua_toboolean(txAdminVehicleAuthorizationVm, -1), true);
lua.lua_close(txAdminVehicleAuthorizationVm);
const isolatedVehicleProtection = blockBetween(
  client,
  "if isolatedOn and firstObservedVehicle",
  "            return true\n        end\n        while true do",
);
const clientVehiclePopulationBoundary = blockBetween(
  client,
  "local owner = (magnetoOn or attachOn or isolatedOn)",
  "            return true\n        end\n        while true do",
);
assert.match(
  clientVehiclePopulationBoundary,
  /if attachOn or isolatedOn then\s*populationType = native\('GetEntityPopulationType', 0, vehicle\)[\s\S]*local isPlayerOrScriptVehicle = populationType == 6 or populationType == 7/,
  "client vehicle cleanup must classify population before tracking an owned vehicle",
);
assert.match(
  clientVehiclePopulationBoundary,
  /if isPlayerOrScriptVehicle and owner == playerId and not previouslyOwned then[\s\S]*state\.ownedVehicles\[vehicle\] = detectionNow/,
  "AntiAttachVehicles must only track explicitly player/script-created vehicles",
);
assert.match(
  isolatedVehicleProtection,
  /\(populationType == 6 or populationType == 7\)[\s\S]*report\('AntiSpawnIsolatedVehicles'/,
  "AntiSpawnIsolatedVehicles must retain its existing player/script population boundary",
);
const isolatedDriverVehicleProtection = blockBetween(
  client,
  "if enabled('AntiSpawnIsolatedVehicles') and inVehicle then",
  "            return true\n        end\n        while true do",
);
assert.match(
  isolatedDriverVehicleProtection,
  /GetEntityPopulationType', 0, currentVehicle[\s\S]*firstObservedVehicle[\s\S]*\(populationType == 6 or populationType == 7\)[\s\S]*deleteVehicle\(currentVehicle\)/,
  "the driver cleanup path must also leave NPC and ambiguous vehicle population untouched",
);

function antiAttachTracksVehicle({ populationType, owner, playerId, previouslyOwned }) {
  const playerOrScriptVehicle = populationType === 6 || populationType === 7;
  return playerOrScriptVehicle && owner === playerId && !previouslyOwned;
}
for (const populationType of [0, 1, 2, 3, 4, 5, 8]) {
  assert.equal(
    antiAttachTracksVehicle({ populationType, owner: 12, playerId: 12, previouslyOwned: false }),
    false,
    `AntiAttachVehicles must not track ambiguous/NPC population type ${populationType}`,
  );
}
for (const populationType of [6, 7]) {
  assert.equal(
    antiAttachTracksVehicle({ populationType, owner: 12, playerId: 12, previouslyOwned: false }),
    true,
    `AntiAttachVehicles must retain attributed player/script population type ${populationType}`,
  );
}
assert.match(isolatedVehicleProtection, /Trusted\.HasActionGrant\(\s*'entity',\s*'CreateVehicleServerSetter',\s*model/);
assert.match(isolatedVehicleProtection, /if not preserveAuthorizedVehicle then deleteVehicle\(/);
assert.match(isolatedVehicleProtection, /report\('AntiSpawnIsolatedVehicles'/);
assert.ok(
  isolatedVehicleProtection.indexOf("if not preserveAuthorizedVehicle then deleteVehicle(")
    < isolatedVehicleProtection.indexOf("report('AntiSpawnIsolatedVehicles'"),
  "a local txAdmin grant may prevent destructive cleanup but must never suppress the server report",
);
const legacyClientGrantBoundary = blockBetween(
  client,
  "local function hasGrant(action)",
  "local function resetStrike",
);
assert.match(legacyClientGrantBoundary, /return false/, "a mutable client grant local must not suppress a detection before the server evaluates it");
const secureDetectionHandler = blockBetween(
  server,
  "local function handleSecureDetectionReport(src, body)",
  "local secureMessageHandlers =",
);
assert.match(
  secureDetectionHandler,
  /hasClientReportActionWindow\(src, detectionType, reason\)[\s\S]*?acknowledgeDurableDetectionReport\(src, reportId, detectionType, reason, reportRevision\)/,
);
const heartbeatDetectionWitnessHandler = blockBetween(
  server,
  "local function handleHeartbeatDetectionReportWitness(src, reportWitness)",
  "local function describeHeartbeatPacketValue",
);
assert.match(
  heartbeatDetectionWitnessHandler,
  /hasClientReportActionWindow\(src, detectionType, reason\)[\s\S]*?acknowledgeDurableDetectionReport\(src, reportId, detectionType, reasonText, reportRevision\)/,
);
assert.match(client, /local trustedLegacyLocalGuard = \{[\s\S]*?hasGrant = hasGrant,[\s\S]*?confirm = confirm/);
assert.match(client, /enabledAuthorityA = enabled,[\s\S]*enabledAuthorityE = enabled/);
assert.match(client, /reportAuthorityA = report,[\s\S]*reportAuthorityE = report/);
// The authority fence takes its expected values from this guard table exactly once and names a
// swapped cell instead of restoring it (scripts/test-lean-fences.mjs runs it).
assert.match(client, /local expectedHasGrant = guard\.hasGrant\n/);
assert.match(client, /local expectedSuiteStates = guard\.states\n/);
assert.match(client, /if hasGrant ~= expectedHasGrant then\s*\n\s*reportTamper\('wails-private-state-leak', 'legacy-caller-local:hasGrant'\)/);
assert.match(client, /if Trusted\.rawget\(expectedSuite, 'states'\) ~= expectedSuiteStates then\s*\n\s*reportTamper\('wails-private-state-leak', 'legacy-caller-suite\.states'\)/);
assert.doesNotMatch(client, /repairLegacyLocal/);
const sharedInstallerFlow = blockBetween(
  server,
  "WailsSessionSecurityPrivate.runSharedInstaller = function(mode, forceRestart)",
  "WailsSessionSecurityPrivate.completeBootPreflight = function()",
);
assert.match(sharedInstallerFlow, /mode ~= 'install' and mode ~= 'uninstall'/);
assert.match(sharedInstallerFlow, /forceRestart = forceRestart == true/);
assert.match(
  sharedInstallerFlow,
  /wailsRunSharedInstaller\(\s*installerMode,\s*ignoredJson,\s*autoClientLoaderEnabled,\s*blacklistJson,\s*requestId\s*\)/,
);
assert.match(sharedInstallerFlow, /Wails\.RuntimeSettings\.AutoClientLoader == true/);
assert.match(sharedInstallerFlow, /existing_clientloader_detected/);
assert.doesNotMatch(sharedJs, /function knownCoreClientLoader/);
assert.doesNotMatch(sharedJs, /function buildKnownCoreAutoClientLoader/);
assert.doesNotMatch(sharedJs, /paradise_clientloader_bps/);
const sharedInstallerResultValidatorSource = blockBetween(
  nodeTransport,
  "function validateSharedInstallerResult(value)",
  "registerPrivateExport('wailsRunSharedInstaller'",
);
const validateSharedInstallerResultVector = new Function(
  `${sharedInstallerResultValidatorSource}; return validateSharedInstallerResult;`,
)();
const validExistingLoaderResult = {
  installed: 0,
  updated: 1,
  removed: 0,
  unchanged: 0,
  skipped: 0,
  errors: [],
  clientLoader: {
    installed: 0,
    restored: 1,
    unchanged: 0,
    skipped: 1,
    warnings: [{ resource: "core", reason: "existing_clientloader_detected" }],
  },
  coverage: {
    version: 1,
    fingerprint: "a".repeat(64),
    totals: {
      total: 0,
      instrumented: 0,
      ignored: 0,
      escrow: 0,
      unsupported: 0,
      failed: 0,
      dynamic: 0,
    },
    resources: [],
    truncated: false,
  },
};
assert.deepEqual(
  validateSharedInstallerResultVector(validExistingLoaderResult)?.clientLoader.warnings,
  validExistingLoaderResult.clientLoader.warnings,
  "installer bridge must accept the worker's existing-loader warning contract",
);
// Every warning reason the worker pushes must pass; an unknown one must not. Accepting only the
// first made the whole result invalid, which locks the protection gate.
for (const reason of ["started_before_wails", "monitor_guard_unwritable", "stale_clientloader_state", "custom_loader_detected"]) {
  const withReason = JSON.parse(JSON.stringify(validExistingLoaderResult));
  withReason.clientLoader.warnings = [{ resource: "monitor", reason }];
  assert.deepEqual(validateSharedInstallerResultVector(withReason)?.clientLoader.warnings,
    withReason.clientLoader.warnings, `installer bridge must accept the ${reason} warning`);
}
{
  const unknownReason = JSON.parse(JSON.stringify(validExistingLoaderResult));
  unknownReason.clientLoader.warnings = [{ resource: "monitor", reason: "something_else" }];
  assert.equal(validateSharedInstallerResultVector(unknownReason), null);
}
const invalidMysqlProviderResult = JSON.parse(JSON.stringify(validExistingLoaderResult));
invalidMysqlProviderResult.coverage.totals.total = 1;
invalidMysqlProviderResult.coverage.totals.instrumented = 1;
invalidMysqlProviderResult.coverage.resources.push({
  name: "core",
  status: "instrumented",
  lua: true,
  js: true,
  clientLua: true,
  clientJs: false,
  serverLua: false,
  serverJs: false,
  trustedBootstrapIgnored: false,
  sourceHash: "b".repeat(64),
  outgoing: [],
  handlers: [],
  rpcOutgoing: [],
  rpcHandlers: [],
  dynamicOutgoing: 0,
  dynamicHandlers: 0,
  truncated: false,
  mysqlProvider: "true",
});
assert.equal(
  validateSharedInstallerResultVector(invalidMysqlProviderResult),
  null,
  "installer bridge must reject non-boolean mysql provider trust",
);
const obsoleteForeignLoaderResult = JSON.parse(JSON.stringify(validExistingLoaderResult));
obsoleteForeignLoaderResult.clientLoader.warnings[0].reason = "foreign_clientloader_detected";
assert.equal(
  validateSharedInstallerResultVector(obsoleteForeignLoaderResult),
  null,
  "installer bridge must reject obsolete warning values",
);
assert.match(sharedInstallerFlow, /local desiredState = mode == 'install' and 'enabled' or 'disabled'/);
assert.match(sharedInstallerFlow, /setSharedInstallerState\(desiredState\)/);
assert.match(sharedInstallerFlow, /if changed > 0 or forceRestart then[\s\S]*sharedInstallerMutationPending = true/);
assert.match(server, /GetResourceState\('monitor'\) ~= 'started'/);
assert.match(server, /ingress\(\):wailsRestartAfterSharedInstall\(\)/);
assert.match(sharedInstallerFlow, /data\.restartScheduled = WailsSessionSecurityPrivate\.scheduleSharedInstallerRestart/);
assert.match(sharedInstallerFlow, /logWarn\(statusLine\)/);
assert.match(server, /FXServer restarts in 5 seconds/);
assert.match(sharedInstallerFlow, /shared installer partially changed manifests before an error/);
assert.match(server, /GetResourceKvpString,[\s\S]*sharedInstallerStateKvp/);
assert.match(server, /SetResourceKvp,[\s\S]*sharedInstallerStateKvp,[\s\S]*state/);
assert.match(server, /state == 'skip-once' or state == 'disabled'/);
assert.match(server, /setSharedInstallerState\('enabled'\)/);
assert.match(server, /sharedInstallerLiveMetadataMatches\(true\)[\s\S]*runSharedInstaller\('uninstall'\)/);
assert.match(server, /setSharedInstallerState\('disabled'\)/);
assert.match(server, /Shared integration is disabled; target manifests are clean\./);
assert.doesNotMatch(server, /Shared auto-install skipped for this boot/);
assert.match(server, /sharedInstallerAutoRunDecisionMade = true[\s\S]*consumeSharedInstallerAutoRun\(\)/);
assert.match(server, /ensureSharedInstallerReady[\s\S]*runSharedInstaller\(/);
assert.match(server, /runSharedInstaller\('install', autoClientLoaderChanged\)/);
assert.doesNotMatch(server, /CreateThread\(WailsSessionSecurityPrivate\.runSharedInstaller\)/);
assert.match(nodeTransport, /const trustedProcessExit = typeof process\.exit === 'function'[\s\S]*process\.exit\.bind\(process\)[\s\S]*: null/);
const sharedInstallerRestartExport = blockBetween(
  nodeTransport,
  "registerPrivateExport('wailsRestartAfterSharedInstall'",
  "function collectSharedInstallerInventory",
);
assert.match(sharedInstallerRestartExport, /if \(sharedInstallerRestartScheduled\) return true/);
assert.match(sharedInstallerRestartExport, /if \(typeof trustedProcessExit !== 'function'\) return false/);
assert.match(sharedInstallerRestartExport, /setTimeout\(\(\) => trustedProcessExit\(1\), SHARED_INSTALLER_RESTART_DELAY_MS\)/);
assert.match(nodeTransport, /const SHARED_INSTALLER_RESTART_DELAY_MS = 5000/);
assert.match(nodeTransport, /require\('node:worker_threads'\)/);
assert.match(nodeTransport, /registerPrivateExport\('wailsHasUnsafeWorkerPermission'/);
assert.match(nodeTransport, /new _workerThreads\.Worker\(WORKER_PERMISSION_PROBE_SOURCE/);
assert.match(nodeTransport, /Atomics\.wait\(state, 0, 0, WORKER_PERMISSION_PROBE_TIMEOUT_MS\)/);
assert.match(nodeTransport, /return Atomics\.load\(state, 0\) === 1/);
assert.match(nodeTransport, /registerPrivateExport\('wailsEnsureUnsafeWorkerPermissionConfig'/);
assert.match(nodeTransport, /typeof _execFileSync !== 'function'/);
assert.match(nodeTransport, /global\.GetCurrentResourceName\(\) !== 'Wails'/);
assert.match(nodeTransport, /WINDOWS_WORKER_PERMISSION_REPAIR_SCRIPT/);
assert.match(nodeTransport, /POSIX_WORKER_PERMISSION_REPAIR_SCRIPT/);
assert.match(nodeTransport, /worker_permission_cfg_ambiguous/);
assert.match(nodeTransport, /new _workerThreads\.Worker\(installerPath, \{/);
assert.match(nodeTransport, /argv: \['--wails-install'\]/);
assert.match(nodeTransport, /stdin: true,[\s\S]*stdout: true,[\s\S]*stderr: true/);
assert.doesNotMatch(nodeTransport, /_childProcess\.spawn\(nodeExecutable/);

const workerPermissionProbeState = new Int32Array(
  new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
);
const workerPermissionProbe = new Worker(`
  const { workerData } = require('node:worker_threads');
  const state = new Int32Array(workerData);
  Atomics.store(state, 0, 1);
  Atomics.notify(state, 0, 1);
`, {
  eval: true,
  execArgv: [],
  workerData: workerPermissionProbeState.buffer,
});
workerPermissionProbe.on("error", () => {});
Atomics.wait(workerPermissionProbeState, 0, 0, 2000);
assert.equal(
  Atomics.load(workerPermissionProbeState, 0),
  1,
  "worker permission capability probe must observe actual worker execution",
);
await workerPermissionProbe.terminate();

assert.match(nodeTransport, /registerPrivateExport\('wailsCreateBanId',[\s\S]*nodeCrypto\.randomUUID\(\)/);
assert.match(nodeTransport, /registerPrivateExport\('wailsUnban',[\s\S]*send\('unban', \{ banId \}\)/);
assert.match(ingressHandlers, /banId: z\.string\(\)\.uuid\(\)\.optional\(\)/);
assert.match(ingressHandlers, /async function findExistingBanReceipt\(/);
assert.match(ingressHandlers, /data: \{[\s\S]*id: data\.banId,[\s\S]*licenseId: license\.id/);
assert.match(ingressHandlers, /export async function handleUnban\(/);
assert.match(ingressHandlers, /where: \{ id: ban\.id, licenseId: license\.id, revokedAt: null \}/);
assert.match(ingressWsProtocol, /"unban"/);
assert.match(ingressWs, /case "unban":[\s\S]*handleUnban\(license, message\.payload\)/);
assert.match(server, /OFFLINE_STATE\.ensureBanId = function\(record\)/);
assert.match(server, /banId = record\.banId,[\s\S]*playerLicense = record\.playerLicense/);
assert.match(server, /validBanAckData\(result, banRecord\.banId\)/);
const wailsCommandSurface = blockBetween(
  server,
  "RegisterCommand('wails',",
  "RegisterCommand('wailsban', function(source, args)",
);
assert.match(wailsCommandSurface, /if source ~= 0 then return end/);
assert.match(wailsCommandSurface, /command == 'ban'/);
assert.match(wailsCommandSurface, /runManualBanCommand\(args, 'wails ban'\)/);
assert.match(wailsCommandSurface, /command == 'unban'/);
assert.match(wailsCommandSurface, /ingress\(\):wailsUnban\(id, requestId\)/);
assert.match(wailsCommandSurface, /command == 'install' or command == 'uninstall'/);
assert.match(wailsCommandSurface, /runSharedInstaller\(command\)/);
assert.match(server, /The Player %s Was manually banned for %s \| BAN-ID: %s/);
assert.match(wailsCommandSurface, /output\[2\] = 'FXServer restart scheduled\.'/);
assert.match(server, /reportAndBanPlayer\(targetId, 'Manuell', reason, true,/);
assert.match(server, /local reason = sanitizeReason\(/);
const manualBanReasonPreviewBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.manualBanReasonPreview = function(value)",
  "WailsSessionSecurityPrivate.runManualBanCommand = function(args, usageCommand)",
);
const manualBanReasonVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(manualBanReasonVm);
const manualBanReasonVector = `
  local WailsSessionSecurityPrivate = {}
  ${manualBanReasonPreviewBlock}
  assert(WailsSessionSecurityPrivate.manualBanReasonPreview("1234567890") == "1234567890")
  assert(WailsSessionSecurityPrivate.manualBanReasonPreview("12345678901") == "1234567890...")
  assert(WailsSessionSecurityPrivate.manualBanReasonPreview("ä234567890X") == "ä234567890...")
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(manualBanReasonVm, to_luastring(manualBanReasonVector)),
  lua.LUA_OK,
  "manual ban reason preview vector must compile",
);
assert.equal(
  lua.lua_pcall(manualBanReasonVm, 0, 1, 0),
  lua.LUA_OK,
  "manual ban reason preview vector must run",
);
assert.equal(lua.lua_toboolean(manualBanReasonVm, -1), true);
lua.lua_close(manualBanReasonVm);
const sharedInstallerStateFlow = blockBetween(
  server,
  "WailsSessionSecurityPrivate.setSharedInstallerState = function(state)",
  "WailsSessionSecurityPrivate.runSharedInstaller = function(mode, forceRestart)",
);
const sharedInstallerStateVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(sharedInstallerStateVm);
const sharedInstallerStateVector = `
  local storedState = "disabled"
  local warnings = 0
  local WailsSessionSecurityPrivate = {
    sharedInstallerStateKvp = "wails:shared-installer-state",
    sharedInstallerSkipAutomaticForBoot = false,
  }
  local function GetResourceKvpString(key)
    assert(key == WailsSessionSecurityPrivate.sharedInstallerStateKvp)
    return storedState
  end
  local function SetResourceKvp(key, value)
    assert(key == WailsSessionSecurityPrivate.sharedInstallerStateKvp)
    storedState = value
  end
  local function logWarn() warnings = warnings + 1 end
  ${sharedInstallerStateFlow}
  assert(not WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun())
  assert(storedState == "disabled")
  assert(WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot == true)
  assert(WailsSessionSecurityPrivate.setSharedInstallerState("enabled"))
  assert(WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun())
  assert(WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot == false)
  assert(WailsSessionSecurityPrivate.setSharedInstallerState("skip-once"))
  assert(not WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun())
  assert(storedState == "skip-once")
  assert(WailsSessionSecurityPrivate.setSharedInstallerState("disabled"))
  assert(not WailsSessionSecurityPrivate.consumeSharedInstallerAutoRun())
  assert(storedState == "disabled")
  assert(WailsSessionSecurityPrivate.sharedInstallerSkipAutomaticForBoot == true)
  assert(warnings == 0)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(sharedInstallerStateVm, to_luastring(sharedInstallerStateVector)),
  lua.LUA_OK,
  "shared installer persistent disabled state vector must compile",
);
assert.equal(
  lua.lua_pcall(sharedInstallerStateVm, 0, 1, 0),
  lua.LUA_OK,
  "shared installer persistent disabled state vector must run",
);
assert.equal(lua.lua_toboolean(sharedInstallerStateVm, -1), true);
lua.lua_close(sharedInstallerStateVm);
const clientHeartbeatReadyHandler = blockBetween(
  client,
  "internalRegisterNetEvent(HEARTBEAT_READY_EVENT)",
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.detectionReportAck)",
);
assert.match(clientHeartbeatReadyHandler, /function\(token, successCount\)/);
assert.match(
  clientHeartbeatReadyHandler,
  /if not isAuthoritativeServerEvent\('heartbeat-ready'\) then return end\s*\n\s*if token ~= sessionToken then return end/,
);
assert.match(
  clientHeartbeatReadyHandler,
  /Trusted\.type\(successCount\) ~= 'number'[\s\S]*successCount < REQUIRED_HEARTBEAT_SUCCESSES[\s\S]*successCount ~= Trusted\.math\.floor\(successCount\)/,
);
assert.match(clientHeartbeatReadyHandler, /clientFullyInitialized = true/);
assert.match(clientHeartbeatReadyHandler, /trustedClientFullyInitialized = true/);
assert.match(client, /internalRegisterNetEvent\(HEARTBEAT_KEY_REFILL_EVENT\)/);
const gameplayProofUpdateHandler = blockBetween(
  client,
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.gameplayProofUpdate)",
  "local function issueWebrtcBrowserChallenge",
);
assert.match(
  gameplayProofUpdateHandler,
  /internalAddEventHandler\(AUTHORITATIVE_CLIENT_EVENTS\.gameplayProofUpdate, function\(token, revision, enabled\)/,
);
assert.match(
  gameplayProofUpdateHandler,
  /if not isAuthoritativeServerEvent\('gameplay-proof-update'\) or token ~= sessionToken then return end/,
);
assert.match(
  gameplayProofUpdateHandler,
  /if not isValidPolicyRevision\(revision\) or Trusted\.type\(enabled\) ~= 'boolean' then/,
);
assert.match(
  gameplayProofUpdateHandler,
  /Trusted\.ReportClientProtocolFailure\('invalid-gameplay-proof'\)/,
);
assert.match(gameplayProofUpdateHandler, /if revision < gameplayProofRevision then return end/);
assert.match(
  gameplayProofUpdateHandler,
  /if revision == gameplayProofRevision and enabled ~= gameplayProofEnabled then/,
);
assert.match(gameplayProofUpdateHandler, /'gameplay-proof-revision-collision'/);
assert.match(gameplayProofUpdateHandler, /gameplayProofEnabled = enabled/);
assert.match(gameplayProofUpdateHandler, /trustedGameplayProofEnabled = enabled/);
assert.match(gameplayProofUpdateHandler, /gameplayProofRevision = revision/);
assert.match(gameplayProofUpdateHandler, /trustedGameplayProofRevision = revision/);
assert.match(client, /local trustedGameplayProofEnabled = false/);
assert.match(client, /trustedGameplayProofEnabled = gameplayProofEnabled/);
assert.match(
  client,
  /if gameplayProofEnabled ~= trustedGameplayProofEnabled then\s*\n\s*gameplayProofEnabled = trustedGameplayProofEnabled\s*\n\s*if reportTamper then reportTamper\('closure-upvalue', 'evidence\.gameplayProofEnabled'\) end/,
);
for (const controlKind of [
  "evidence_capture", "webrtc_start_stream", "webrtc_offer",
  "webrtc_ice_candidate", "webrtc_stop_stream",
]) {
  assert.match(server, new RegExp(`['"]${controlKind}['"]`));
  assert.match(client, new RegExp(`secureControlHandlers\\.${controlKind}`));
}
for (const retiredControlKind of [
  "detection_config_update", "gameplay_proof_update", "detection_report_ack",
  "native_watch_set_enabled",
]) {
  assert.doesNotMatch(client, new RegExp(`secureControlHandlers\\.${retiredControlKind}`));
}
const nativeWatchUpdateHandler = blockBetween(
  client,
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate)",
  "threadRuntime.create(function()\n    local state = {",
);
assert.match(
  nativeWatchUpdateHandler,
  /if not isAuthoritativeServerEvent\('native-watch-update'\) or token ~= sessionToken then return end/,
);
assert.match(nativeWatchUpdateHandler, /if revision < nativeWatchRevision then return end/);
assert.match(nativeWatchUpdateHandler, /if revision == nativeWatchRevision then/);
assert.match(nativeWatchUpdateHandler, /'native-watch-revision-collision'/);
assert.match(nativeWatchUpdateHandler, /nativeWatchExpectedEnabled = enabled/);
assert.match(nativeWatchUpdateHandler, /setNativeWatchEnabled\(enabled\)/);
const nativeWatchWorkerBlock = blockBetween(
  client,
  "local nativeWatchAvailable = nil",
  "internalRegisterNetEvent(AUTHORITATIVE_CLIENT_EVENTS.nativeWatchUpdate)",
);
const nativeWatchListBlock = blockBetween(client, "local NATIVE_WATCH_LIST = {", "local NATIVE_WATCH_INTERVAL_MS");
const nativeWatchSampleBlock = blockBetween(
  nativeWatchWorkerBlock,
  "local fn = protectedDynamicFunctions[entry.name]",
  "                    if callOk then",
);
assert.doesNotMatch(nativeWatchListBlock, /function\s*\(/);
for (const [, name] of nativeWatchListBlock.matchAll(/name = '([^']+)'/g)) {
  assert.ok(!protectedExecNames.includes(name), `${name}: diagnostic getter must not enter the stack-sensitive execution guard`);
}
assert.doesNotMatch(nativeWatchWorkerBlock, /entry\.call|callPinnedWatchNative/);
assert.match(nativeWatchWorkerBlock, /local tickOk, tickError = Trusted\.pcall\(function\(\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)/);
const nativeWatchSamplingVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(nativeWatchSamplingVm);
const nativeWatchSamplingVector = `
  local Trusted = { type = type, tostring = tostring, pcall = pcall }
  local protectedDynamicFunctions = {}
  ${nativeWatchListBlock}
  local function sample(entry, ctx)
    ${nativeWatchSampleBlock}
    return callOk, value
  end
  -- Independent calling convention of the former 57 closures.
  local expectedNames = [[IsPedFalling IsPedRagdoll IsPedRunning IsPedSprinting IsPedStrafing
    IsPedWalking IsPedStopped IsPedSwimming IsPedSwimmingUnderWater IsPedJumping IsPedDiving
    IsPedClimbing IsPedVaulting IsPedOnFoot IsPedOnVehicle IsPedInParachuteFreeFall
    IsPedInFlyingVehicle IsPedDucking IsPedGettingUp IsPedGettingIntoAVehicle IsPedShooting
    IsPedReloading IsPedInMeleeCombat IsPedDoingDriveby IsPedAimingFromCover IsPedInCover
    IsPedArmed IsPedCurrentWeaponSilenced IsPedGoingIntoCover IsPlayerFreeAiming
    IsPlayerTargettingAnything IsPedDeadOrDying IsEntityDead IsPedFatallyInjured IsPedInjured
    IsPedHuman IsPedCuffed IsPedBeingArrested IsPedBeingJacked IsPedJacking IsEntityInvincible
    IsPedInAnyVehicle IsPedInAnyPoliceVehicle IsPedInAnyHeli IsPedInAnyPlane IsPedInAnyBoat
    IsPedInAnySub IsPedInAnyTaxi IsPedHangingOnToVehicle IsPedOnMount IsAimCamActive
    IsFirstPersonAimCamActive IsGameplayCamRendering GetEntityHealth GetPedArmour
    GetEntitySpeed GetSelectedPedWeapon]]
  local playerNames = { IsPlayerFreeAiming = true, IsPlayerTargettingAnything = true }
  local cameraNames = { IsAimCamActive = true, IsFirstPersonAimCamActive = true, IsGameplayCamRendering = true }
  local extra = { IsPedArmed = 7, IsPedDeadOrDying = true, IsPedInAnyVehicle = false }
  local ctx = { ped = 123, playerId = 456 }
  local index, nativeCalls = 0, 0
  for name in expectedNames:gmatch('%S+') do
    index = index + 1
    local entry = NATIVE_WATCH_LIST[index]
    assert(entry and entry.name == name, 'watch list changed')
    local function valueNative(...)
      nativeCalls = nativeCalls + 1
      local args = table.pack(...)
      local expectedCount = cameraNames[name] and 0 or (extra[name] ~= nil and 2 or 1)
      assert(args.n == expectedCount, name .. ': wrong argument count')
      if expectedCount > 0 then assert(args[1] == (playerNames[name] and ctx.playerId or ctx.ped)) end
      if expectedCount == 2 then assert(args[2] == extra[name]) end
      return 17, 'ignored second return'
    end
    protectedDynamicFunctions[name] = valueNative
    local ok, value = sample(entry, ctx)
    assert(ok and value == (name == 'GetSelectedPedWeapon' and '17' or 17))
    for _, returned in ipairs({ false, true, 0 }) do
      protectedDynamicFunctions[name] = function() return returned end
      ok, value = sample(entry, ctx)
      local expected = returned
      if name == 'GetSelectedPedWeapon' then expected = tostring(expected) end
      assert(ok and value == expected, 'valid false/zero result was lost')
    end
    for _, unavailable in ipairs({ false, {}, 42 }) do
      protectedDynamicFunctions[name] = unavailable
      ok, value = sample(entry, ctx)
      assert(ok and value == (name == 'GetSelectedPedWeapon' and 'nil' or nil))
    end
    protectedDynamicFunctions[name] = nil
    ok, value = sample(entry, ctx)
    assert(ok and value == (name == 'GetSelectedPedWeapon' and 'nil' or nil))
    protectedDynamicFunctions[name] = function() end
    ok, value = sample(entry, ctx)
    if name == 'GetSelectedPedWeapon' then
      assert(not ok, 'tostring must still reject a native with zero return values')
    else
      assert(ok and value == nil, 'zero native returns must remain an empty sample')
    end
    protectedDynamicFunctions[name] = function() return nil end
    ok, value = sample(entry, ctx)
    assert(ok and value == (name == 'GetSelectedPedWeapon' and 'nil' or nil), 'explicit nil differs from zero returns')
    protectedDynamicFunctions[name] = function() error('native failed') end
    assert(not sample(entry, ctx), 'native errors must stay contained per entry')
    protectedDynamicFunctions[name] = valueNative
    assert(sample(entry, ctx), 'native replacement must be read on the next sample')
  end
  assert(index == 57 and #NATIVE_WATCH_LIST == 57 and nativeCalls == 114)
  Trusted.tostring = function() error('format failed') end
  assert(not sample(NATIVE_WATCH_LIST[57], ctx), 'format errors must stay contained')
  return 'PASS'
`;
assert.equal(lauxlib.luaL_loadstring(nativeWatchSamplingVm, to_luastring(nativeWatchSamplingVector)), lua.LUA_OK);
const nativeWatchSamplingStatus = lua.lua_pcall(nativeWatchSamplingVm, 0, 1, 0);
assert.equal(nativeWatchSamplingStatus, lua.LUA_OK, to_jsstring(lua.lua_tostring(nativeWatchSamplingVm, -1)));
console.log("Native-watch direct sampling (real Lua VM): PASS (57 native signatures)");
lua.lua_close(nativeWatchSamplingVm);
assert.doesNotMatch(nativeWatchWorkerBlock, /local nativeWatchWorkerGeneration/);
assert.match(
  nativeWatchWorkerBlock,
  /securityThreadPulses\.nativeWatchGeneration = securityThreadPulses\.nativeWatchGeneration \+ 1/,
);
assert.match(
  nativeWatchWorkerBlock,
  /if not enabled then[\s\S]*securityThreadPulses\.nativeWatchGeneration = securityThreadPulses\.nativeWatchGeneration \+ 1\s*\n\s*nativeWatchRunning = false/,
);
assert.match(
  nativeWatchWorkerBlock,
  /securityThreadPulses\.nativeWatchGeneration = securityThreadPulses\.nativeWatchGeneration \+ 1\s*\n\s*nativeWatchRunning = true/,
);
assert.match(
  nativeWatchWorkerBlock,
  /threadRuntime\.create\(function\(\)\s*while true do/,
);
assert.match(
  nativeWatchWorkerBlock,
  // Armed, the cadence stays NATIVE_WATCH_INTERVAL_MS - the server expects a pulse inside
  // HEARTBEAT_NATIVE_WATCH_PULSE_TIMEOUT_MS. Unarmed it idles, because the pulse is only bumped in
  // the armed branch and the server drops the expectation entirely while native-watch is off.
  // `[\s\S]{0,200}?` tolerates the temporary DEBUG-THREADPRINT and DEBUG-PROFILERSCOPE lines.
  /Trusted\.Citizen\.Wait\(nativeWatchRunning and NATIVE_WATCH_INTERVAL_MS or \d+\)[\s\S]{0,200}?\n\s*if nativeWatchRunning then/,
  "native-watch policy changes must arm one fixed pre-seal worker instead of creating runtime workers",
);
assert.doesNotMatch(nativeWatchWorkerBlock, /workerGeneration|threadRuntime\.create\(function\(\)[\s\S]*while nativeWatchRunning/);
assert.match(
  nativeWatchWorkerBlock,
  /nativeWatchBaseline = \{ __pending = \{\} \}/,
  "a newly-enabled watcher must retain its initial snapshot until the authenticated transport accepts it",
);
assert.match(
  nativeWatchWorkerBlock,
  /Trusted\.table\.insert\(pending, \{ native = entry\.name, to = value \}\)/,
  "the initial native readings must reach the Panel as a snapshot instead of being silently discarded",
);
assert.match(
  nativeWatchWorkerBlock,
  /local count = Trusted\.math\.min\(#pending, NATIVE_WATCH_MAX_CHANGES_PER_REPORT\)/,
  "a native-watch snapshot must respect the 50-entry server and ingress cap",
);
assert.match(
  nativeWatchWorkerBlock,
  /if secureSend\('native_watch', \{\s*\n\s*changes = report,\s*\n\s*snapshot = snapshot,\s*\n\s*snapshotStart = snapshotStart,\s*\n\s*\}, 'normal'\) then\s*\n\s*local pendingCount = #pending\s*\n\s*local removeCount = Trusted\.math\.min\(count, pendingCount\)\s*\n\s*local remaining = pendingCount - removeCount\s*\n\s*for index = 1, remaining do pending\[index\] = pending\[index \+ removeCount\] end\s*\n\s*for index = remaining \+ 1, pendingCount do pending\[index\] = nil end/,
  "accepted native-watch entries must be discarded with one linear prefix compaction",
);
assert.doesNotMatch(nativeWatchWorkerBlock, /Trusted\.table\.remove\(pending, 1\)/);
assert.match(nativeWatchWorkerBlock, /nativeWatchBaseline\.__snapshotInProgress = true/);
assert.match(nativeWatchWorkerBlock, /nativeWatchBaseline\.__nextResyncAt = \(now \+ 15000\) % 4294967296/);
assert.match(server, /function Wails\.NativeWatch\.sendReport\(serverId, changes, snapshot, snapshotStart\)/);
assert.match(
  server,
  /Wails\.NativeWatch = Wails\.NativeWatch or \{\}\s*Wails\.NativeWatch\.CHECK_INTERVAL_MS = 500\s*Wails\.NativeWatch\.MISMATCH_THRESHOLD_MS = 1000\s*Wails\.NativeWatch\.MAX_CHANGES_PER_REPORT = 50\s*Wails\.NativeWatch\.MAX_NATIVE_NAME_LEN = 64\s*Wails\.NativeWatch\.MAX_STRING_VALUE_LEN = 128/,
  "the pre-reserved native-watch table must receive every numeric limit explicitly",
);
assert.doesNotMatch(
  server,
  /Wails\.NativeWatch = Wails\.NativeWatch or \{\s*CHECK_INTERVAL_MS\s*=/,
  "native-watch defaults must not hide behind an initializer skipped by the pre-reserved table",
);
assert.match(ingressHandlers, /snapshot: z\.boolean\(\)\.optional\(\)/);
assert.match(ingressHandlers, /snapshotStart: z\.boolean\(\)\.optional\(\)/);
assert.match(
  client,
  /local nativeWatchContextOk = clearCurrentDebugHook\('native-watch'\)\s*\n\s*and verifySecurityCoroutineContext\('native-watch'\)/,
);
assert.match(client, /securityThreadPulses\.nativeWatch = securityThreadPulses\.nativeWatch \+ 1/);
assert.match(server, /Wails\.NativeWatch\.revisions = \{\}/);
assert.match(server, /function Wails\.NativeWatch\.nextRevision\(serverId\)/);
assert.match(server, /function Wails\.NativeWatch\.pushState\(serverId\)/);
assert.match(
  server,
  /TriggerClientEvent\(\s*'wails:native-watch:update',\s*serverId,\s*token,\s*revision,\s*Wails\.NativeWatch\.active\[serverId\] == true\s*\)/,
);
assert.doesNotMatch(
  server,
  /sendSecureControl\(serverId, 'native_watch_set_enabled'/,
  "the NUI plaintext-control path must not own the native-watch security switch",
);
assert.match(heartbeatEventHandler, /nativeWatchRevision < expectedNativeWatchRevision/);
assert.match(heartbeatEventHandler, /Wails\.NativeWatch\.pushState\(src\)/);
assert.match(
  heartbeatEventHandler,
  /and nativeWatchRevision == expectedNativeWatchRevision\s*\n\s*and nativeWatchEnabled == expectedNativeWatchEnabled/,
);
assert.doesNotMatch(
  server,
  /state\.banning = false/,
  "a closed protection gate must never clear an already-terminal disconnect/ban state",
);

// Run the exact production connect/abort/mark-ready functions against a deterministic fake
// WebSocket runtime. This covers two races source ordering alone cannot prove:
//  1. a `connected` frame arriving after the 10s connect timeout must stay aborted; and
//  2. pushes arriving after WS connect but before Lua commits auth are FIFO-buffered until the
//     matching 24-hex attempt is marked ready (with bounded overflow failing closed).
const nodeWithTimeoutBlock = blockBetween(
  nodeTransport,
  "function withTimeout(promise, ms, label)",
  "function safe(promise)",
);

function createIngressConnectRuntime() {
  const timers = [];
  const sockets = [];
  const pushedEvents = [];
  let randomByte = 0x40;

  class FakeWebSocket {
    constructor() {
      this.readyState = 0;
      this.listeners = new Map();
      this.closeCalls = [];
      this.sent = [];
      sockets.push(this);
    }

    addEventListener(type, handler, options = {}) {
      const listeners = this.listeners.get(type) ?? [];
      listeners.push({ handler, once: options.once === true });
      this.listeners.set(type, listeners);
    }

    emit(type, event = {}) {
      const listeners = [...(this.listeners.get(type) ?? [])];
      for (const listener of listeners) {
        if (listener.once) {
          const current = this.listeners.get(type) ?? [];
          this.listeners.set(type, current.filter((item) => item !== listener));
        }
        listener.handler(event);
      }
    }

    close(code, reason) {
      this.closeCalls.push({ code, reason });
      this.readyState = 3;
      this.emit("close", { code, reason });
    }

    terminate() {
      this.readyState = 3;
    }

    send(payload) {
      if (this.throwOnSend) throw new Error("simulated send failure");
      this.sent.push(payload);
    }
  }

  const fakeSetTimeout = (callback, ms) => {
    const timer = { callback, ms, cleared: false };
    timers.push(timer);
    return timer;
  };
  const fakeClearTimeout = (timer) => {
    if (timer) timer.cleared = true;
  };
  const cryptoStub = {
    randomBytes(length) {
      randomByte = (randomByte + 1) & 0xff;
      return Buffer.alloc(length, randomByte);
    },
  };

  const factory = new Function(
    "deps",
    `
      const {
      WebSocket, nodeCrypto, setTimeout, clearTimeout, TriggerEvent,
      } = deps;
      const wsUrl = "wss://unit.invalid";
      const ingressHeaders = {};
      const AUTH_PROTOCOL_VERSION = 4;
      const POLICY_SCHEMA_VERSION = 1;
      const internalEventCapability = "unit-capability";
      function internalEventName(baseName) { return baseName + ':' + internalEventCapability; }
      const websocketSupportsHeaders = true;
      const MAX_INGRESS_WS_MESSAGE_BYTES = 32 * 1024 * 1024;
      const MAX_CONNECTED_MESSAGE_BYTES = 64 * 1024;
       const MAX_DOWNSTREAM_PUSH_BYTES = 128 * 1024;
       const MAX_SOCKET_BUFFERED_BYTES = 8 * 1024 * 1024;
       const MAX_OUTBOUND_REQUEST_BYTES = 512 * 1024;
       const MAX_REPORT_INTEGRITY_REQUEST_BYTES = 16 * 1024;
       const MAX_EVIDENCE_UPLOAD_REQUEST_BYTES = 6 * 1024 * 1024;
       const MAX_PENDING_ACKS = 128;
      const RESERVED_CRITICAL_ACKS = 24;
      const MAX_UPDATE_BUNDLE_FILES = 250;
      const MAX_UPDATE_BUNDLE_BASE64_BYTES = 24 * 1024 * 1024;
      const CRITICAL_ACK_TIMEOUT_MS = Object.freeze({
        heartbeat: 9000,
        getUpdate: 120000,
        reportIntegrity: 14000,
      });
      const MAX_BUFFERED_PRECOMMIT_PUSHES = 64;
      const MAX_BUFFERED_PRECOMMIT_PUSH_BYTES = 2 * 1024 * 1024;
      const ALLOWED_DOWNSTREAM_PUSH_TYPES = new Set([
        "configuration:update",
        "webrtc:offer",
       ]);
       const pendingById = new Map();
       const outboundRequestPrefix = nodeCrypto.randomBytes(12).toString("hex");
      let outboundRequestCounter = 0n;
      let socket = null;
      let sessionInfo = null;
      let activeConnectAttempt = null;
      const privateExports = {};
      function registerPrivateExport(name, handler) {
        privateExports[name] = handler;
      }
      function log() {}
      function authRequest() {
        return Promise.resolve({
          sessionToken: "session-token",
          latestVersion: "0.2.1",
        });
      }
      function websocketMessageText(data) {
        if (typeof data !== "string") return null;
        return Buffer.byteLength(data, "utf8") <= MAX_INGRESS_WS_MESSAGE_BYTES
          ? data
          : null;
      }
      function isPlainObject(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return false;
        const prototype = Object.getPrototypeOf(value);
        return prototype === Object.prototype || prototype === null;
      }
      function hasOnlyKeys(value, allowed) {
        return isPlainObject(value)
          && Object.keys(value).every((key) => allowed.has(key));
      }
      ${nodeUpdateAckValidationBlock}
      function verifyBundle() {
        return true;
      }
      function validRequestId(value) {
        return typeof value === "string" && /^[0-9a-f]{24}-[1-9][0-9]*$/.test(value);
      }
      function validConnectedMessage(message) {
        return hasOnlyKeys(message, new Set([
          "type",
          "serverName",
          "protocolVersion",
          "policySchemaVersion",
          "sessionMode",
          "policyRevision",
          "configuration",
          "runtimeSettings",
          "gameplayProofEnabled",
          "legacyDetectionPolicy",
        ]))
          && message.type === "connected"
          && typeof message.serverName === "string"
          && message.protocolVersion === AUTH_PROTOCOL_VERSION
          && message.policySchemaVersion === POLICY_SCHEMA_VERSION
          && (message.sessionMode === "full" || message.sessionMode === "update_only")
          && Number.isSafeInteger(message.policyRevision)
          && message.policyRevision >= 1
          && message.configuration
          && typeof message.configuration === "object"
          && !Array.isArray(message.configuration)
          && message.runtimeSettings
          && typeof message.runtimeSettings === "object"
          && !Array.isArray(message.runtimeSettings)
          && typeof message.gameplayProofEnabled === "boolean";
      }
      ${nodeSendBlock}
      ${nodeSettlePendingBlock}
      ${nodeWithTimeoutBlock}
      ${nodeAbortConnectBlock}
      ${nodeConnectBlock}
      ${nodeMarkAuthReadyBlock}
      return {
        connect,
        send,
        markAuthReady: privateExports.wailsMarkAuthReady,
        validGetUpdateAck,
        pendingCount: () => pendingById.size,
        state: () => ({ socket, sessionInfo, activeConnectAttempt }),
      };
    `,
  );

  const runtime = factory({
    WebSocket: FakeWebSocket,
  nodeCrypto: cryptoStub,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    TriggerEvent: (name, capability, payload) => {
      pushedEvents.push({ name, capability, payload: JSON.parse(payload) });
    },
  });
  return { runtime, timers, sockets, pushedEvents };
}

async function flushConnectMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

const updateAckValidationHarness = createIngressConnectRuntime();
const structurallyValidUpdateBundle = {
  version: "0.2.2",
  files: [
    {
      path: "fxmanifest.lua",
      contentBase64: "",
    },
  ],
  signature: Buffer.alloc(64, 0x5a).toString("base64"),
};
assert.equal(
  updateAckValidationHarness.runtime.validGetUpdateAck({ upToDate: true }),
  true,
);
assert.equal(
  updateAckValidationHarness.runtime.validGetUpdateAck({
    upToDate: false,
    bundle: structurallyValidUpdateBundle,
  }),
  true,
);
for (const malformedAck of [
  undefined,
  null,
  {},
  { upToDate: true, bundle: structurallyValidUpdateBundle },
  { upToDate: false },
  { upToDate: false, bundle: structurallyValidUpdateBundle, extra: true },
  {
    upToDate: false,
    bundle: {
      ...structurallyValidUpdateBundle,
      files: [{ path: "../server.lua", contentBase64: "" }],
    },
  },
]) {
  assert.equal(
    updateAckValidationHarness.runtime.validGetUpdateAck(malformedAck),
    false,
    "malformed update acknowledgements must be rejected structurally",
  );
}

const integrityLimitHarness = createIngressConnectRuntime();
const integrityLimitConnect = integrityLimitHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
const integrityLimitSocket = integrityLimitHarness.sockets[0];
integrityLimitSocket.readyState = 1;
integrityLimitSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "integrity-limits",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 2,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
  }),
});
const integrityLimitAuth = await integrityLimitConnect;
assert.equal(
  integrityLimitHarness.runtime.markAuthReady(integrityLimitAuth.connectionAttemptId),
  true,
);
await assert.rejects(
  integrityLimitHarness.runtime.send("healthReport", {
    blob: "x".repeat(600 * 1024),
  }),
  /outbound_message_too_large/,
);
await assert.rejects(
  integrityLimitHarness.runtime.send("reportIntegrity", {
    blob: "x".repeat(17 * 1024),
  }),
  /outbound_message_too_large/,
);
const acceptedDigestIntegrity = integrityLimitHarness.runtime.send(
  "reportIntegrity",
  currentIntegrityPayload,
);
const acceptedDigestIntegrityFrame = JSON.parse(integrityLimitSocket.sent.at(-1));
assert.ok(Buffer.byteLength(integrityLimitSocket.sent.at(-1), "utf8") <= 16 * 1024);
integrityLimitSocket.emit("message", {
  data: JSON.stringify({
    type: "reportIntegrity:ack",
    requestId: acceptedDigestIntegrityFrame.requestId,
    data: { verified: true },
  }),
});
await acceptedDigestIntegrity;
await assert.rejects(
  integrityLimitHarness.runtime.send("reportIntegrity", {
    blob: "x".repeat(17 * 1024),
  }),
  /outbound_message_too_large/,
);
assert.equal(integrityLimitHarness.runtime.pendingCount(), 0);

// A malformed authenticated getUpdate ACK is a critical control-plane fault. Execute the exact
// production send/settle/abort blocks to prove it rejects the request and tears down the socket,
// rather than being interpreted as "already up to date".
const malformedUpdateHarness = createIngressConnectRuntime();
const malformedUpdateConnect = malformedUpdateHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
const malformedUpdateSocket = malformedUpdateHarness.sockets[0];
malformedUpdateSocket.readyState = 1;
malformedUpdateSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "malformed-update",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 2,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
  }),
});
const malformedUpdateAuth = await malformedUpdateConnect;
assert.equal(
  malformedUpdateHarness.runtime.markAuthReady(malformedUpdateAuth.connectionAttemptId),
  true,
);
const malformedUpdateRequest = malformedUpdateHarness.runtime.send("getUpdate", {
  currentVersion: "0.2.1",
});
const malformedUpdateOutbound = JSON.parse(malformedUpdateSocket.sent.at(-1));
const malformedUpdateRejection = assert.rejects(
  malformedUpdateRequest,
  /invalid_get_update_ack/,
);
malformedUpdateSocket.emit("message", {
  data: JSON.stringify({
    type: "getUpdate:ack",
    requestId: malformedUpdateOutbound.requestId,
    data: { upToDate: false },
  }),
});
await malformedUpdateRejection;
assert.equal(malformedUpdateHarness.runtime.pendingCount(), 0);
assert.equal(malformedUpdateHarness.runtime.state().socket, null);
assert.equal(malformedUpdateHarness.runtime.state().sessionInfo, null);
assert.equal(malformedUpdateHarness.runtime.state().activeConnectAttempt, null);
assert.ok(
  malformedUpdateSocket.closeCalls.some(
    (call) => call.reason === "invalid_get_update_ack",
  ),
);

const lateConnectHarness = createIngressConnectRuntime();
const lateConnectResult = lateConnectHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
assert.equal(lateConnectHarness.sockets.length, 1);
const lateSocket = lateConnectHarness.sockets[0];
lateSocket.readyState = 1;
const connectTimeout = lateConnectHarness.timers.find(
  (timer) => timer.ms === 10000 && !timer.cleared,
);
assert.ok(connectTimeout, "production connect runtime must arm its timeout");
connectTimeout.callback();
await assert.rejects(lateConnectResult, /connect_timeout after 10000ms/);
assert.equal(lateConnectHarness.runtime.state().socket, null);
assert.equal(lateConnectHarness.runtime.state().sessionInfo, null);
assert.equal(lateConnectHarness.runtime.state().activeConnectAttempt, null);
assert.ok(lateSocket.closeCalls.some((call) => call.reason === "connect_failed"));
lateSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "late",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 2,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
  }),
});
assert.equal(lateConnectHarness.runtime.state().socket, null);
assert.equal(lateConnectHarness.runtime.state().sessionInfo, null);
assert.equal(lateConnectHarness.pushedEvents.length, 0);

const pushBufferHarness = createIngressConnectRuntime();
const bufferedConnect = pushBufferHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
assert.equal(pushBufferHarness.sockets.length, 1);
const bufferedSocket = pushBufferHarness.sockets[0];
bufferedSocket.readyState = 1;
bufferedSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "buffered",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 2,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
    legacyDetectionPolicy: { marker: "preserved-through-connect" },
  }),
});
const bufferedAuth = await bufferedConnect;
assert.match(bufferedAuth.connectionAttemptId, /^[0-9a-f]{24}$/);
assert.deepEqual(
  bufferedAuth.legacyDetectionPolicy,
  { marker: "preserved-through-connect" },
  "the authenticated legacy policy must survive the WebSocket-to-Lua bridge",
);
for (const sequence of [1, 2]) {
  bufferedSocket.emit("message", {
    data: JSON.stringify({
      type: "configuration:update",
      sequence,
    }),
  });
}
assert.equal(pushBufferHarness.pushedEvents.length, 0);
assert.equal(pushBufferHarness.runtime.markAuthReady("0".repeat(24)), false);
assert.equal(pushBufferHarness.pushedEvents.length, 0);
assert.equal(
  pushBufferHarness.runtime.markAuthReady(bufferedAuth.connectionAttemptId),
  true,
);
assert.deepEqual(
  pushBufferHarness.pushedEvents.map((event) => event.payload.sequence),
  [1, 2],
);
bufferedSocket.emit("message", {
  data: JSON.stringify({
    type: "configuration:update",
    sequence: 3,
  }),
});
assert.deepEqual(
  pushBufferHarness.pushedEvents.map((event) => event.payload.sequence),
  [1, 2, 3],
);
assert.equal(
  pushBufferHarness.runtime.markAuthReady(bufferedAuth.connectionAttemptId),
  false,
  "the commit capability is one-shot for one exact connection attempt",
);

const overflowHarness = createIngressConnectRuntime();
const overflowConnect = overflowHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
const overflowSocket = overflowHarness.sockets[0];
overflowSocket.readyState = 1;
overflowSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "overflow",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 2,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
  }),
});
await overflowConnect;
for (let sequence = 1; sequence <= 65; sequence += 1) {
  overflowSocket.emit("message", {
    data: JSON.stringify({
      type: "configuration:update",
      sequence,
    }),
  });
}
assert.equal(overflowHarness.runtime.state().socket, null);
assert.equal(overflowHarness.runtime.state().activeConnectAttempt, null);
assert.equal(overflowHarness.pushedEvents.length, 0);
assert.ok(
  overflowSocket.closeCalls.some((call) => call.reason === "precommit_push_overflow"),
);

// A frame already queued on an old WebSocket can run after the replacement socket has committed.
// Exercise both dispatch lanes with the production functions: neither an allowed push nor an ACK
// carrying the replacement requestId may cross socket ownership, and synchronous send failure must
// leave no immortal pending ACK entry/timer behind.
const socketOwnershipHarness = createIngressConnectRuntime();
const oldConnect = socketOwnershipHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
const oldSocket = socketOwnershipHarness.sockets[0];
oldSocket.readyState = 1;
oldSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "old",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 2,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
  }),
});
const oldAuth = await oldConnect;
assert.equal(
  socketOwnershipHarness.runtime.markAuthReady(oldAuth.connectionAttemptId),
  true,
);

const replacementConnect = socketOwnershipHarness.runtime.connect("0.2.1");
await flushConnectMicrotasks();
const replacementSocket = socketOwnershipHarness.sockets[1];
replacementSocket.readyState = 1;
replacementSocket.emit("message", {
  data: JSON.stringify({
    type: "connected",
    serverName: "replacement",
    protocolVersion: 4,
    policySchemaVersion: 1,
    sessionMode: "full",
    policyRevision: 3,
    configuration: {},
    runtimeSettings: {},
    gameplayProofEnabled: false,
  }),
});
const replacementAuth = await replacementConnect;
assert.equal(
  socketOwnershipHarness.runtime.markAuthReady(replacementAuth.connectionAttemptId),
  true,
);

const pendingHeartbeat = socketOwnershipHarness.runtime.send("heartbeat", { sequence: 1 });
const outboundHeartbeat = JSON.parse(replacementSocket.sent.at(-1));
assert.equal(socketOwnershipHarness.runtime.pendingCount(), 1);
oldSocket.emit("message", {
  data: JSON.stringify({
    type: "configuration:update",
    sequence: "stale-old-socket-push",
  }),
});
oldSocket.emit("message", {
  data: JSON.stringify({
    type: "heartbeat:ack",
    requestId: outboundHeartbeat.requestId,
    data: { socket: "old" },
  }),
});
assert.equal(socketOwnershipHarness.pushedEvents.length, 0);
assert.equal(
  socketOwnershipHarness.runtime.pendingCount(),
  1,
  "a superseded socket must not settle a request owned by the replacement",
);
replacementSocket.emit("message", {
  data: JSON.stringify({
    type: "heartbeat:ack",
    requestId: outboundHeartbeat.requestId,
    data: { socket: "replacement" },
  }),
});
assert.deepEqual(await pendingHeartbeat, { data: { socket: "replacement" } });
assert.equal(socketOwnershipHarness.runtime.pendingCount(), 0);

replacementSocket.throwOnSend = true;
const timerCountBeforeThrow = socketOwnershipHarness.timers.length;
await assert.rejects(
  socketOwnershipHarness.runtime.send("healthReport", { sequence: 2 }),
  /simulated send failure/,
);
assert.equal(socketOwnershipHarness.runtime.pendingCount(), 0);
const failedSendTimers = socketOwnershipHarness.timers.slice(timerCountBeforeThrow);
assert.equal(failedSendTimers.length, 1);
assert.equal(failedSendTimers[0].ms, 30000);
assert.equal(failedSendTimers[0].cleared, true);

// Once the socket has authenticated, malformed control-plane frames are terminal. In particular,
// data that contains a pending requestId but has no valid typed envelope must neither settle that
// ACK nor reach Lua as a push. Exercise all JSON/envelope shape branches against the exact
// production connect/abort/send/settle functions.
const malformedAuthenticatedFrames = [
  {
    label: "malformed JSON",
    closeReason: "invalid_json",
    frame: () => "{",
  },
  {
    label: "null envelope",
    closeReason: "invalid_message_envelope",
    frame: () => "null",
  },
  {
    label: "array envelope",
    closeReason: "invalid_message_envelope",
    frame: (requestId) => JSON.stringify([
      {
        type: "heartbeat:ack",
        requestId,
        data: { bypass: true },
      },
      {
        type: "configuration:update",
        sequence: "array-bypass",
      },
    ]),
  },
  {
    label: "missing type",
    closeReason: "invalid_message_envelope",
    frame: (requestId) => JSON.stringify({
      requestId,
      data: { bypass: true },
      nestedPush: {
        type: "configuration:update",
        sequence: "missing-type-bypass",
      },
    }),
  },
];

for (const vector of malformedAuthenticatedFrames) {
  const harness = createIngressConnectRuntime();
  const connectResult = harness.runtime.connect("0.2.1");
  await flushConnectMicrotasks();
  const authenticatedSocket = harness.sockets[0];
  authenticatedSocket.readyState = 1;
  authenticatedSocket.emit("message", {
    data: JSON.stringify({
      type: "connected",
      serverName: `malformed-${vector.label}`,
      protocolVersion: 4,
      policySchemaVersion: 1,
      sessionMode: "full",
      policyRevision: 4,
      configuration: {},
      runtimeSettings: {},
      gameplayProofEnabled: false,
    }),
  });
  const authenticated = await connectResult;
  assert.equal(
    harness.runtime.markAuthReady(authenticated.connectionAttemptId),
    true,
    `${vector.label}: connection must be committed before the malformed frame`,
  );

  const pendingRequest = harness.runtime.send("heartbeat", { vector: vector.label });
  const outboundRequest = JSON.parse(authenticatedSocket.sent.at(-1));
  const pendingRejection = assert.rejects(
    pendingRequest,
    /socket_closed/,
    `${vector.label}: malformed frame must reject every pending request`,
  );
  authenticatedSocket.emit("message", {
    data: vector.frame(outboundRequest.requestId),
  });
  await pendingRejection;

  assert.equal(harness.runtime.pendingCount(), 0, `${vector.label}: pending map must be empty`);
  assert.equal(harness.runtime.state().socket, null, `${vector.label}: socket must be torn down`);
  assert.equal(harness.runtime.state().sessionInfo, null, `${vector.label}: session must be cleared`);
  assert.equal(
    harness.runtime.state().activeConnectAttempt,
    null,
    `${vector.label}: authenticated attempt must be invalidated`,
  );
  assert.ok(
    authenticatedSocket.closeCalls.some((call) => call.reason === vector.closeReason),
    `${vector.label}: socket must close with ${vector.closeReason}`,
  );
  assert.equal(
    harness.pushedEvents.length,
    0,
    `${vector.label}: malformed envelope must not dispatch a downstream push`,
  );

  // Frames already queued behind the terminal malformed one remain powerless after teardown.
  authenticatedSocket.emit("message", {
    data: JSON.stringify({
      type: "configuration:update",
      sequence: "after-terminal-malformed-frame",
    }),
  });
  authenticatedSocket.emit("message", {
    data: JSON.stringify({
      type: "heartbeat:ack",
      requestId: outboundRequest.requestId,
      data: { bypass: true },
    }),
  });
  assert.equal(harness.pushedEvents.length, 0);
  assert.equal(harness.runtime.pendingCount(), 0);
}

// Execute the exact production init handler at the equal-native-watch-revision collision branch.
// This is intentionally a runtime assertion: merely finding the guard in source does not prove it
// returns before transport-lane installation or before any piece of the previous session mutates.
const nativeWatchInitVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(nativeWatchInitVm);
const nativeWatchInitVector = `
  local registeredInit = nil
  local protocolFailures = {}
  local transportInstallCalls = 0
  local nativeWatchApplyCalls = 0
  local originalToken = string.rep("a", 32)
  local originalTrustedToken = originalToken
  local originalConfig = { Initial = true }
  local sessionToken = originalToken
  local originalLegacyPolicy = { ClientReviveEvent = "" }
  local trustedSessionState = { token = originalTrustedToken, legacyDetectionPolicy = originalLegacyPolicy }
  local detectionConfig = originalConfig
  local detectionConfigRevision = 7
  local trustedDetectionConfigRevision = 7
  local gameplayProofEnabled = false
  local trustedGameplayProofEnabled = false
  local gameplayProofRevision = 8
  local trustedGameplayProofRevision = 8
  local nativeWatchRevision = 5
  local nativeWatchExpectedEnabled = false
  local Trusted = {
    type = type,
    math = { floor = math.floor },
    string = { match = string.match },
    pcall = pcall,
    ReportClientProtocolFailure = function(reason)
      protocolFailures[#protocolFailures + 1] = { "wails:clientProtocolFailure", reason }
    end,
  }
  local function internalAddEventHandler(_, handler) registeredInit = handler end
  local function internalTriggerServerEvent(eventName, reason)
    protocolFailures[#protocolFailures + 1] = { eventName, reason }
  end
  local function isAuthoritativeServerEvent() return true end
  local function sanitizeDetectionConfig(value) return value end
  Trusted.sanitizeLegacyDetectionPolicy = function(value) return value end
  Trusted.legacyDetectionPolicyCompatible = function() return true end
  -- The routing field of the init envelope: absent is valid, and the collision branch below returns
  -- before anything is stored.
  Trusted.validRoutingEnvelope = function(envelope) return envelope == nil end
  Trusted.storeRoutingEnvelope = function() error("a rejected init must not store the routing field") end
  local function isValidPolicyRevision(value)
    return type(value) == "number" and value == math.floor(value) and value >= 0
  end
  local function detectionConfigsEqual() return true end
  local function detectionConfigFingerprint() return "1:1" end
  local function installTransportConfig()
    transportInstallCalls = transportInstallCalls + 1
    return true
  end
  local function setNativeWatchEnabled()
    nativeWatchApplyCalls = nativeWatchApplyCalls + 1
  end
  ${initHandler}

  assert(type(registeredInit) == "function")
  registeredInit(
    originalToken,
    { Initial = true },
    "transport-config-must-not-install",
    "heartbeat-batch-must-not-decode",
    false,
    7,
    8,
    5,
    true,
    originalLegacyPolicy
  )
  assert(#protocolFailures == 1)
  assert(protocolFailures[1][1] == "wails:clientProtocolFailure")
  assert(protocolFailures[1][2] == "native-watch-init-revision-collision")
  assert(transportInstallCalls == 0)
  assert(nativeWatchApplyCalls == 0)
  assert(sessionToken == originalToken)
  assert(trustedSessionState.token == originalTrustedToken)
  assert(detectionConfig == originalConfig)
  assert(detectionConfigRevision == 7 and trustedDetectionConfigRevision == 7)
  assert(gameplayProofEnabled == false and trustedGameplayProofEnabled == false)
  assert(gameplayProofRevision == 8 and trustedGameplayProofRevision == 8)
  assert(nativeWatchRevision == 5 and nativeWatchExpectedEnabled == false)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(nativeWatchInitVm, to_luastring(nativeWatchInitVector)),
  lua.LUA_OK,
  "production native-watch init-collision vector must compile",
);
assert.equal(
  lua.lua_pcall(nativeWatchInitVm, 0, 1, 0),
  lua.LUA_OK,
  "production native-watch init-collision vector must run",
);
assert.equal(lua.lua_toboolean(nativeWatchInitVm, -1), true);
lua.lua_close(nativeWatchInitVm);

// Execute the production full-policy validator/commit/reconciliation path. Local Redis pushes are
// separately constrained to current+1 above; this DB-backed authoritative path may intentionally
// bridge a lost-notification gap, but stale/duplicate/malformed snapshots must never partially
// rewrite any of the three policy components.
const policyVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(policyVm);
const policyVector = `
  local detectionConfig = { Initial = true }
  local gameplayProofEnabled = false
  local pendingEvidenceCaptures = {}
  local history = {}
  local broadcasts = 0
  local resyncs = {}
  local gateOpens = 0
  local protectionReconciles = 0
  local netEventBlockPasses = 0
  local Wails = {
    RuntimeSettings = { valid = true, label = "initial" },
  }
  local WailsSessionSecurityPrivate = {
    controlPlanePolicyRevision = 1,
    gameplayBypassPolicyGeneration = 0,
    detectionConfigRevision = 10,
    gameplayProofRevision = 20,
    policySynchronized = true,
    legacyDetectionPolicy = { label = "initial" },
  }
  -- Diagnostics only, and defined next to the log helpers rather than inside the extracted
  -- block. Counted so the vector still proves every accepted snapshot reports itself.
  local policyDumps = 0
  local appliedAdminSettings = 0
  function WailsSessionSecurityPrivate.logPolicySnapshot(snapshot, label)
    assert(type(snapshot) == "table")
    assert(type(label) == "string")
    -- DEV/AutoUpdate must already be applied when the snapshot is dumped, so a policy that just
    -- enabled diagnostics reports its own arrival instead of the run after it.
    assert(appliedAdminSettings == policyDumps + 1)
    policyDumps = policyDumps + 1
  end
  function WailsSessionSecurityPrivate.applyRuntimeAdminSettings(runtimeSettings)
    assert(type(runtimeSettings) == "table")
    appliedAdminSettings = appliedAdminSettings + 1
  end
  function WailsSessionSecurityPrivate.reconcileFxServerDetectionProtections(configuration)
    assert(type(configuration) == "table")
    protectionReconciles = protectionReconciles + 1
  end
  function WailsSessionSecurityPrivate.applyBlockedNetGameEvents(configuration)
    assert(type(configuration) == "table")
    netEventBlockPasses = netEventBlockPasses + 1
  end
  function WailsSessionSecurityPrivate.validateDetectionConfiguration(value)
    if type(value) ~= "table" then return nil end
    local copy = {}
    for key, enabled in pairs(value) do
      if type(key) ~= "string" or type(enabled) ~= "boolean" then return nil end
      copy[key] = enabled
    end
    return copy
  end
  function WailsSessionSecurityPrivate.validateRuntimeSettings(value)
    if type(value) ~= "table" or value.valid ~= true or type(value.label) ~= "string" then
      return nil
    end
    return { valid = true, label = value.label }
  end
  function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(value)
    if type(value) ~= "table" or type(value.label) ~= "string" then return nil end
    return { label = value.label }
  end
  function WailsSessionSecurityPrivate.disabledLegacyDetectionPolicyFallback()
    return { label = "disabled-fallback" }
  end
  function WailsSessionSecurityPrivate.legacyDetectionPolicyCompatible(config, policy)
    return config.VehicleWhitelist ~= true or policy.label ~= "disabled-fallback"
  end
  function WailsSessionSecurityPrivate.recordDetectionConfigSnapshot(config, revision)
    history[#history + 1] = { config = config, revision = revision }
  end
  function WailsSessionSecurityPrivate.broadcastClientPolicy()
    broadcasts = broadcasts + 1
  end
  function WailsSessionSecurityPrivate.resyncAfterControlPlaneFault(reason)
    resyncs[#resyncs + 1] = reason
    WailsSessionSecurityPrivate.policySynchronized = false
  end
  local function openProtectionGate()
    gateOpens = gateOpens + 1
    return true
  end
  local function log() end
  local function logDev() end
  local function GetPlayers() return {} end
  ${policyValidationBlock}
  ${authoritativePolicyAcceptBlock}

  local oldIngressPolicy = {
    policyRevision = 2,
    configuration = { Teleport = true },
    runtimeSettings = { valid = true, label = "old-ingress" },
    gameplayProofEnabled = false,
  }
  local normalizedOldIngressPolicy =
    WailsSessionSecurityPrivate.validatePolicySnapshot(oldIngressPolicy)
  assert(normalizedOldIngressPolicy ~= nil)
  assert(normalizedOldIngressPolicy.legacyDetectionPolicy.label == "disabled-fallback")
  oldIngressPolicy.configuration.VehicleWhitelist = true
  assert(WailsSessionSecurityPrivate.validatePolicySnapshot(oldIngressPolicy) == nil)

  -- Initial/reconnect commits can intentionally replace a snapshot without broadcasting or
  -- advancing the Panel revision. The local bypass generation must still advance immediately.
  local reconnectRevision1 = {
    policyRevision = 1,
    configuration = { Reconnected = true },
    runtimeSettings = { valid = true, label = "revision-1-reconnect" },
    gameplayProofEnabled = false,
    legacyDetectionPolicy = { label = "revision-1-reconnect" },
  }
  assert(WailsSessionSecurityPrivate.commitPolicySnapshot(reconnectRevision1, false))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 1)
  assert(WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration == 1)
  assert(detectionConfig.Reconnected == true and detectionConfig.Initial == nil)
  assert(#history == 0 and broadcasts == 0)

  local revision2 = {
    policyRevision = 2,
    configuration = { Speed = true },
    runtimeSettings = { valid = true, label = "revision-2" },
    gameplayProofEnabled = true,
    legacyDetectionPolicy = { label = "revision-2" },
  }
  assert(WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(revision2, 1))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 2)
  assert(detectionConfig.Speed == true and detectionConfig.Initial == nil)
  assert(Wails.RuntimeSettings.label == "revision-2")
  assert(gameplayProofEnabled == true)
  assert(WailsSessionSecurityPrivate.detectionConfigRevision == 11)
  assert(WailsSessionSecurityPrivate.gameplayProofRevision == 21)
  assert(#history == 1 and broadcasts == 1)

  local staleRevision1 = {
    policyRevision = 1,
    configuration = { Stale = true },
    runtimeSettings = { valid = true, label = "stale" },
    gameplayProofEnabled = false,
    legacyDetectionPolicy = { label = "stale" },
  }
  assert(not WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(staleRevision1, 2))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 2)
  assert(detectionConfig.Speed == true and detectionConfig.Stale == nil)
  assert(Wails.RuntimeSettings.label == "revision-2")
  assert(gameplayProofEnabled == true)
  assert(#history == 1 and broadcasts == 1)

  local duplicateRevision2 = {
    policyRevision = 2,
    configuration = { Collision = true },
    runtimeSettings = { valid = true, label = "collision" },
    gameplayProofEnabled = false,
    legacyDetectionPolicy = { label = "collision" },
  }
  assert(WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(duplicateRevision2, 2))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 2)
  assert(detectionConfig.Speed == true and detectionConfig.Collision == nil)
  assert(Wails.RuntimeSettings.label == "revision-2")
  assert(gameplayProofEnabled == true)
  assert(#history == 1 and broadcasts == 1)

  -- A request starts at revision 2. Before its ACK arrives, a valid push advances the local
  -- policy to revision 3. The now-old revision-2 ACK still satisfies the request's lower bound and
  -- therefore must be ignored as concurrent stale data, not treated as an authenticated rollback.
  local concurrentRevision3 = {
    policyRevision = 3,
    configuration = { Concurrent = true },
    runtimeSettings = { valid = true, label = "revision-3-push" },
    gameplayProofEnabled = true,
    legacyDetectionPolicy = { label = "revision-3-push" },
  }
  assert(WailsSessionSecurityPrivate.commitPolicySnapshot(concurrentRevision3, true))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 3)
  local resyncsBeforeOvertakenAck = #resyncs
  local historyBeforeOvertakenAck = #history
  local broadcastsBeforeOvertakenAck = broadcasts
  assert(WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(revision2, 2))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 3)
  assert(detectionConfig.Concurrent == true and detectionConfig.Speed == nil)
  assert(Wails.RuntimeSettings.label == "revision-3-push")
  assert(gameplayProofEnabled == true)
  assert(#resyncs == resyncsBeforeOvertakenAck)
  assert(#history == historyBeforeOvertakenAck)
  assert(broadcasts == broadcastsBeforeOvertakenAck)

  local authoritativeRevision4 = {
    policyRevision = 4,
    configuration = { Teleport = true, Speed = false },
    runtimeSettings = { valid = true, label = "revision-4" },
    gameplayProofEnabled = false,
    legacyDetectionPolicy = { label = "revision-4" },
  }
  assert(WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(authoritativeRevision4, 3))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 4)
  assert(detectionConfig.Teleport == true and detectionConfig.Speed == false)
  assert(Wails.RuntimeSettings.label == "revision-4")
  assert(gameplayProofEnabled == false)
  assert(WailsSessionSecurityPrivate.detectionConfigRevision == 13)
  assert(WailsSessionSecurityPrivate.gameplayProofRevision == 23)
  assert(#history == 3 and broadcasts == 3)

  local malformedRevision5 = {
    policyRevision = 5,
    configuration = { Partial = true },
    runtimeSettings = { valid = false, label = "malformed" },
    gameplayProofEnabled = true,
    legacyDetectionPolicy = { label = "malformed" },
  }
  assert(not WailsSessionSecurityPrivate.acceptAuthoritativePolicySnapshot(malformedRevision5, 4))
  assert(WailsSessionSecurityPrivate.controlPlanePolicyRevision == 4)
  assert(detectionConfig.Teleport == true and detectionConfig.Partial == nil)
  assert(Wails.RuntimeSettings.label == "revision-4")
  assert(gameplayProofEnabled == false)
  assert(#history == 3 and broadcasts == 3)
  assert(#resyncs == 2)
  assert(gateOpens >= 3)
  assert(WailsSessionSecurityPrivate.gameplayBypassPolicyGeneration == 4)
  -- One dump per ACCEPTED snapshot: the rejected malformed revision must not report itself as
  -- applied policy, or the console would show a state the server never adopted.
  assert(policyDumps == #history + 1)
  assert(protectionReconciles == policyDumps)
  -- The one-way net-event blocks are idempotent per boot, but they still have to be re-evaluated
  -- on every accepted snapshot: a switch turned on in a later revision must still take effect.
  assert(netEventBlockPasses == policyDumps)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(policyVm, to_luastring(policyVector)),
  lua.LUA_OK,
  "production authoritative policy-state vector must compile",
);
assert.equal(
  lua.lua_pcall(policyVm, 0, 1, 0),
  lua.LUA_OK,
  "production authoritative policy-state vector must run",
);
assert.equal(lua.lua_toboolean(policyVm, -1), true);
lua.lua_close(policyVm);

// Execute the production reconciliation-overlay semantics. A locally queued row stays pinned
// without a TTL until upload is acknowledged. After that acknowledgement it remains pinned for
// the bounded reconciliation window, and only a raw Panel snapshot or expiry may retire it.
const overlayFunctionBlock = blockBetween(
  server,
  "OFFLINE_STATE.cacheRecordForReconciliation = function(record)",
  "OFFLINE_STATE.recordKey = function(record)",
);
const pendingOverlayMaxMs = Number(
  /OFFLINE_STATE\.PENDING_OVERLAY_MAX_MS = (\d+)/.exec(server)[1],
);
assert.ok(
  pendingOverlayMaxMs >= 3_600_000 && pendingOverlayMaxMs <= 86_400_000,
  "the pending-overlay backstop must stay far longer than any real outage and still be finite",
);
const overlayVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(overlayVm);
const overlayVector = `
  local now = 100
  local function GetGameTimer() return now end
  local warnings = {}
  local function logWarn(message) warnings[#warnings + 1] = message end
  local WailsSessionSecurityPrivate = {
    timerReached = function(current, deadline) return current >= deadline end,
    timerElapsed = function(current, since) return current - since end,
  }
  local OFFLINE_STATE = {
    reconcileIdentifiers = {},
    validBanId = function(value) return type(value) == "string" end,
    -- Read out of the shipped source, so the bound exercised below is the real one.
    PENDING_OVERLAY_MAX_MS = ${pendingOverlayMaxMs},
  }
  ${overlayFunctionBlock}

  local queued = {
    banId = "local-ban-id",
    playerLicense = "license:queued",
    detectionType = "AntiCheatTamper",
    banIdentifiers = {
      { type = "DISCORD", value = "discord:queued" },
    },
  }
  OFFLINE_STATE.cacheRecordForReconciliation(queued)
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"].pending == true)
  assert(OFFLINE_STATE.reconcileIdentifiers["discord:queued"].pending == true)

  local rawSnapshot = {}
  local merged = {}
  assert(OFFLINE_STATE.mergeReconciliationOverlay(merged, rawSnapshot))
  assert(merged["license:queued"].category == "AntiCheatTamper")
  assert(merged["license:queued"].banId == "local-ban-id")
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] ~= nil)
  now = 1000000
  assert(OFFLINE_STATE.mergeReconciliationOverlay({}, rawSnapshot))
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] ~= nil)

  now = 200
  OFFLINE_STATE.markRecordUploaded(queued)
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"].pending == false)
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"].expiresAt == 300200)
  now = 300199
  assert(OFFLINE_STATE.mergeReconciliationOverlay({}, rawSnapshot))
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] ~= nil)
  now = 300200
  assert(OFFLINE_STATE.mergeReconciliationOverlay({}, rawSnapshot))
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] == nil)
  assert(OFFLINE_STATE.reconcileIdentifiers["discord:queued"] == nil)

  OFFLINE_STATE.cacheRecordForReconciliation(queued)
  rawSnapshot["license:queued"] = { category = "AntiCheatTamper", banId = "remote" }
  assert(OFFLINE_STATE.mergeReconciliationOverlay({}, rawSnapshot))
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] == nil)

  -- The backstop. A pending overlay has no expiry on purpose - "we have not managed to ask the
  -- panel yet" must not let a cheater back in - but that is only correct while the upload can
  -- still succeed. Without an upper bound, a record the panel will never accept keeps its
  -- identifiers blocked forever, across restarts, with no ban in the panel to unban. That is how a
  -- legitimate player becomes permanently unable to join, which is the failure this pairs with.
  -- A fresh empty snapshot: the panel has no record of this ban and never will.
  local neverConfirmed = {}
  OFFLINE_STATE.reconcileIdentifiers = {}
  warnings = {}
  now = 500
  OFFLINE_STATE.cacheRecordForReconciliation(queued)
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"].startedAt == 500)

  -- Still enforced right up to the bound, including far past the acknowledged-ban window.
  now = 500 + OFFLINE_STATE.PENDING_OVERLAY_MAX_MS - 1
  local stillBlocked = {}
  assert(OFFLINE_STATE.mergeReconciliationOverlay(stillBlocked, neverConfirmed))
  assert(stillBlocked["license:queued"] ~= nil, "a pending overlay must hold until its bound")
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] ~= nil)
  assert(#warnings == 0)

  now = 500 + OFFLINE_STATE.PENDING_OVERLAY_MAX_MS
  local released = {}
  assert(OFFLINE_STATE.mergeReconciliationOverlay(released, neverConfirmed))
  assert(released["license:queued"] == nil, "the bound must stop enforcing the overlay")
  assert(OFFLINE_STATE.reconcileIdentifiers["license:queued"] == nil)
  assert(OFFLINE_STATE.reconcileIdentifiers["discord:queued"] == nil)
  assert(#warnings > 0, "dropping a ban must be loud, never silent")
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(overlayVm, to_luastring(overlayVector)),
  lua.LUA_OK,
  "production reconciliation-overlay vector must compile",
);
assert.equal(
  lua.lua_pcall(overlayVm, 0, 1, 0),
  lua.LUA_OK,
  "production reconciliation-overlay vector must run",
);
assert.equal(lua.lua_toboolean(overlayVm, -1), true);
lua.lua_close(overlayVm);

// Run the exact production dense-array and record validators. Lua's length operator is undefined
// for sparse tables, so the implementation must corroborate `#value` by visiting every key; holes,
// zero/fractional indexes and associative side keys are all malformed spool input.
const offlineSpoolValidatorBlock = blockBetween(
  server,
  "OFFLINE_STATE.isDenseArray = function(value, maxLength)",
  "OFFLINE_STATE.latchRecordLossFault = function(reason, record)",
);
const denseArrayVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(denseArrayVm);
const denseArrayVector = `
  local OFFLINE_STATE = {}
  ${offlineSpoolValidatorBlock}
  assert(OFFLINE_STATE.isDenseArray({}, 0))
  assert(OFFLINE_STATE.isDenseArray({ "a", "b" }, 2))
  assert(not OFFLINE_STATE.isDenseArray({ "a", "b" }, 1))
  assert(not OFFLINE_STATE.isDenseArray({ [1] = "a", [3] = "c" }, 3))
  assert(not OFFLINE_STATE.isDenseArray({ [0] = "zero", [1] = "a" }, 2))
  assert(not OFFLINE_STATE.isDenseArray({ [1] = "a", [1.5] = "fraction" }, 2))
  assert(not OFFLINE_STATE.isDenseArray({ [1] = "a", side = "value" }, 2))

  local function validRecord()
    return {
      playerLicense = "license:dense",
      playerName = "Dense",
      reason = "vector",
      detectionType = "AntiCheatTamper",
      identifiers = {
        { type = "LICENSE", value = "license:dense" },
      },
      banIdentifiers = {
        { type = "LICENSE", value = "license:dense" },
      },
    }
  end
  assert(OFFLINE_STATE.validSpoolRecord(validRecord()))
  local evidenceRecord = validRecord()
  evidenceRecord.evidenceCaptureId = "12-34-123456789012345"
  evidenceRecord.operationPriority = 2
  assert(OFFLINE_STATE.validSpoolRecord(evidenceRecord))
  for _, invalidCaptureId in ipairs({
    "",
    "../escape",
    "12-34",
    "12-34-notdecimal",
    "12/34/123456789012345",
  }) do
    local invalidEvidenceRecord = validRecord()
    invalidEvidenceRecord.evidenceCaptureId = invalidCaptureId
    assert(not OFFLINE_STATE.validSpoolRecord(invalidEvidenceRecord))
  end
  for _, invalidPriority in ipairs({ 0, 4, 1.5, "2" }) do
    local invalidPriorityRecord = validRecord()
    invalidPriorityRecord.operationPriority = invalidPriority
    assert(not OFFLINE_STATE.validSpoolRecord(invalidPriorityRecord))
  end
  local sparseIdentifiers = validRecord()
  sparseIdentifiers.identifiers = {
    [1] = { type = "LICENSE", value = "license:dense" },
    [3] = { type = "DISCORD", value = "discord:dense" },
  }
  assert(not OFFLINE_STATE.validSpoolRecord(sparseIdentifiers))
  local associativeIdentifiers = validRecord()
  associativeIdentifiers.banIdentifiers.extra =
    { type = "DISCORD", value = "discord:dense" }
  assert(not OFFLINE_STATE.validSpoolRecord(associativeIdentifiers))
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(denseArrayVm, to_luastring(denseArrayVector)),
  lua.LUA_OK,
  "production dense spool-array vector must compile",
);
assert.equal(
  lua.lua_pcall(denseArrayVm, 0, 1, 0),
  lua.LUA_OK,
  "production dense spool-array vector must run",
);
assert.equal(lua.lua_toboolean(denseArrayVm, -1), true);
lua.lua_close(denseArrayVm);

// Exercise both documented SaveResourceFile failure shapes against the exact production spool
// functions. Returning false and throwing must each create a separate durable marker containing
// the at-risk ban, latch the hard gate in memory first, and restore that latch after a fresh state
// reload even though the main spool write never completed.
const offlineSpoolFunctionsBlock = blockBetween(
  server,
  "OFFLINE_STATE.isDenseArray = function(value, maxLength)",
  "OFFLINE_STATE.cacheRecordForReconciliation = function(record)",
);
const spoolFailureVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(spoolFailureVm);
const spoolFailureVector = `
  local resourceName = "Wails"
  local storage = {}
  local codecValues = {}
  local codecCounter = 0
  local failSpoolMode = nil
  local hardLocks = {}
  local cacheCalls = 0

  local function clone(value, seen)
    if type(value) ~= "table" then return value end
    seen = seen or {}
    if seen[value] then return seen[value] end
    local copy = {}
    seen[value] = copy
    for key, child in pairs(value) do
      copy[clone(key, seen)] = clone(child, seen)
    end
    return copy
  end

  local json = {}
  function json.encode(value)
    codecCounter = codecCounter + 1
    local token = "encoded:" .. tostring(codecCounter)
    codecValues[token] = clone(value)
    return token
  end
  function json.decode(token)
    local value = codecValues[token]
    if value == nil then error("unknown encoded token") end
    return clone(value)
  end

  local function trustedSaveResourceFile(_, filePath, payload)
    if filePath == "stuff/server/.offline-ban-spool.a.json"
        or filePath == "stuff/server/.offline-ban-spool.b.json"
    then
      if failSpoolMode == "false" then return false end
      if failSpoolMode == "throw" then error("simulated SaveResourceFile failure") end
    end
    storage[filePath] = payload
    return true
  end
  local function trustedLoadResourceFile(_, filePath)
    return storage[filePath]
  end
  local function GetGameTimer() return 1000 end
  local function lockProtectionGate(reason, hard)
    hardLocks[#hardLocks + 1] = { reason = reason, hard = hard }
  end
  local warnings = {}
  local function logWarn(message) warnings[#warnings + 1] = message end
  local function warned(fragment)
    for _, message in ipairs(warnings) do
      if string.find(message, fragment, 1, true) then return true end
    end
    return false
  end
  local function makeState()
    return {
      spoolPath = "stuff/server/.offline-ban-spool.json",
      spoolPaths = {
        "stuff/server/.offline-ban-spool.a.json",
        "stuff/server/.offline-ban-spool.b.json",
      },
      spoolGeneration = 0,
      spoolActiveSlot = nil,
      removedRecords = setmetatable({}, { __mode = "k" }),
      faultPath = "stuff/server/.offline-ban-spool.fault",
      spoolHealthy = true,
      active = false,
      graceMs = 120000,
      deadline = 0,
      deadlineEnforced = false,
      announced = false,
      pendingBans = {},
      banQueueMax = 200,
      queueOverflowed = false,
      overflowRecord = nil,
      reconcileIdentifiers = {},
      faultLatched = false,
      faultReason = nil,
      faultRecord = nil,
    }
  end

  local OFFLINE_STATE = makeState()
  function OFFLINE_STATE.cacheRecordForReconciliation()
    cacheCalls = cacheCalls + 1
  end
  function OFFLINE_STATE.validBanId(value)
    return type(value) == "string" and #value == 36
  end
  function OFFLINE_STATE.ensureBanId(record)
    if OFFLINE_STATE.validBanId(record.banId) then return true, false end
    if record.banId ~= nil then return false, false end
    record.banId = "123e4567-e89b-42d3-a456-426614174000"
    return true, true
  end
  ${offlineSpoolFunctionsBlock}
  local implementations = {
    validBanId = OFFLINE_STATE.validBanId,
    ensureBanId = OFFLINE_STATE.ensureBanId,
    isDenseArray = OFFLINE_STATE.isDenseArray,
    validSpoolRecord = OFFLINE_STATE.validSpoolRecord,
    spoolChecksum = OFFLINE_STATE.spoolChecksum,
    validStoredSpoolState = OFFLINE_STATE.validStoredSpoolState,
    decodeSpoolSnapshot = OFFLINE_STATE.decodeSpoolSnapshot,
    applyStoredSpoolState = OFFLINE_STATE.applyStoredSpoolState,
    saveFailureText = OFFLINE_STATE.saveFailureText,
    latchRecordLossFault = OFFLINE_STATE.latchRecordLossFault,
    persistSpool = OFFLINE_STATE.persistSpool,
    loadSpool = OFFLINE_STATE.loadSpool,
  }
  local function freshState()
    OFFLINE_STATE = makeState()
    for key, fn in pairs(implementations) do OFFLINE_STATE[key] = fn end
    function OFFLINE_STATE.cacheRecordForReconciliation()
      cacheCalls = cacheCalls + 1
    end
  end
  local function atRiskRecord(suffix)
    return {
      playerLicense = "license:" .. suffix,
      playerName = "Player " .. suffix,
      reason = "persistence vector",
      detectionType = "AntiCheatTamper",
      identifiers = {
        { type = "LICENSE", value = "license:" .. suffix },
      },
      banIdentifiers = {
        { type = "LICENSE", value = "license:" .. suffix },
      },
    }
  end

  for _, mode in ipairs({ "false", "throw" }) do
    storage = {}
    hardLocks = {}
    warnings = {}
    cacheCalls = 0
    freshState()
    local record = atRiskRecord(mode)
    failSpoolMode = mode
    assert(not OFFLINE_STATE.persistSpool(record))
    assert(OFFLINE_STATE.spoolHealthy == false)
    assert(OFFLINE_STATE.faultLatched == true)
    assert(OFFLINE_STATE.faultRecord == record)
    assert(storage[OFFLINE_STATE.spoolPath] == nil)
    assert(type(storage[OFFLINE_STATE.faultPath]) == "string")
    assert(#hardLocks >= 1)
    assert(hardLocks[1].hard == true)
    -- The cause reaches the console without DevMode: the failed slot with the SaveResourceFile
    -- result, the latched reason, and where the marker went.
    assert(warned("Saving stuff/server/.offline-ban-spool."), "slot save failure must be a console warning")
    assert(warned(mode == "throw" and "simulated SaveResourceFile failure" or "SaveResourceFile returned false"))
    assert(warned("Ban records could not be saved: offline ban spool could not be persisted"))
    assert(warned("The ban fault marker was written to stuff/server/.offline-ban-spool.fault"))

    failSpoolMode = nil
    hardLocks = {}
    warnings = {}
    freshState()
    assert(OFFLINE_STATE.loadSpool())
    assert(warned("Ban records could not be saved: offline ban spool could not be persisted"),
      "a marker found at start must name its reason again")
    assert(OFFLINE_STATE.faultLatched == true)
    assert(OFFLINE_STATE.faultReason == "offline ban spool could not be persisted")
    assert(OFFLINE_STATE.faultRecord.playerLicense == record.playerLicense)
    assert(OFFLINE_STATE.active == true)
    assert(OFFLINE_STATE.deadlineEnforced == true)
    assert(OFFLINE_STATE.spoolHealthy == true)
    assert(cacheCalls >= 1)
    assert(#hardLocks >= 1 and hardLocks[1].hard == true)
  end
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(spoolFailureVm, to_luastring(spoolFailureVector)),
  lua.LUA_OK,
  "production SaveResourceFile failure/marker reload vector must compile",
);
const spoolFailureStatus = lua.lua_pcall(spoolFailureVm, 0, 1, 0);
const spoolFailureError = spoolFailureStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(spoolFailureVm, -1));
assert.equal(
  spoolFailureStatus,
  lua.LUA_OK,
  `production SaveResourceFile failure/marker reload vector must run: ${spoolFailureError}`,
);
assert.equal(lua.lua_toboolean(spoolFailureVm, -1), true);
lua.lua_close(spoolFailureVm);

// Execute the production queue-capacity branch with a tiny capacity: one durable pending slot,
// one durable overflow slot, dedupe/upgrade in those slots, then a distinct third identity which
// must latch the restart-stable operator fault instead of overwriting either record.
const offlineQueueFunctionBlock = blockBetween(
  server,
  "OFFLINE_STATE.recordKey = function(record)",
  "OFFLINE_STATE.abandonRejectedRecord = function(record, resultError)",
);
const offlineQueueVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(offlineQueueVm);
const offlineQueueVector = `
  local lockReasons = {}
  local persistCalls = 0
  local persistRisks = {}
  local OFFLINE_STATE = {
    active = false,
    graceMs = 120000,
    deadline = 0,
    deadlineEnforced = false,
    announced = false,
    pendingBans = {
      {
        playerLicense = "license:a",
        detectionType = "SpeedHack",
        operationPriority = 1,
        banIdentifiers = {},
      },
    },
    banQueueMax = 1,
    queueOverflowed = false,
    overflowRecord = nil,
    faultLatched = false,
    recordOwners = setmetatable({}, { __mode = "k" }),
  }
  function OFFLINE_STATE.cacheRecordForReconciliation() end
  local nextBanId = 0
  function OFFLINE_STATE.ensureBanId(record)
    if record.banId ~= nil then return true, false end
    nextBanId = nextBanId + 1
    record.banId = "ban-" .. tostring(nextBanId)
    return true, true
  end
  function OFFLINE_STATE.validSpoolRecord(record)
    return type(record) == "table"
      and type(record.playerLicense) == "string"
      and type(record.detectionType) == "string"
      and type(record.banIdentifiers) == "table"
  end
  function OFFLINE_STATE.persistSpool(atRiskRecord)
    persistCalls = persistCalls + 1
    persistRisks[persistCalls] = atRiskRecord or false
    return true
  end
  function OFFLINE_STATE.latchRecordLossFault(reason, record)
    OFFLINE_STATE.faultLatched = true
    OFFLINE_STATE.faultReason = reason
    OFFLINE_STATE.faultRecord = record
    return true
  end
  local function GetGameTimer() return 100 end
  local function lockProtectionGate(reason) lockReasons[#lockReasons + 1] = reason end
  ${offlineQueueFunctionBlock}
  local ownerRecord = {
    playerLicense = "license:owner",
    detectionType = "SpeedHack",
    operationPriority = 1,
    banIdentifiers = {},
  }
  local ownerA = {}
  local ownerB = {}
  assert(OFFLINE_STATE.claimRecord(ownerRecord, ownerA))
  assert(not OFFLINE_STATE.claimRecord(ownerRecord, ownerB))
  assert(not OFFLINE_STATE.releaseRecord(ownerRecord, ownerB))
  assert(OFFLINE_STATE.claimRecord(ownerRecord, ownerA))
  assert(OFFLINE_STATE.releaseRecord(ownerRecord, ownerA))
  assert(OFFLINE_STATE.claimRecord(ownerRecord, ownerB))
  assert(OFFLINE_STATE.releaseRecord(ownerRecord, ownerB))
  local manualUpgrade = {
    playerLicense = "license:a",
    detectionType = "Manuell",
    operationPriority = 2,
    banIdentifiers = {},
  }
  assert(queueOfflineBan(manualUpgrade))
  assert(OFFLINE_STATE.pendingBans[1] == manualUpgrade)
  local weakerGameplay = {
    playerLicense = "license:a",
    detectionType = "SpeedHack",
    operationPriority = 1,
    banIdentifiers = {},
  }
  local weakerAccepted, acceptedExisting = queueOfflineBan(weakerGameplay)
  assert(weakerAccepted and acceptedExisting == manualUpgrade)
  local overflow = {
    playerLicense = "license:b",
    detectionType = "SpeedHack",
    banIdentifiers = {},
  }
  local overflowAccepted, acceptedOverflow = queueOfflineBan(overflow)
  assert(overflowAccepted and acceptedOverflow == overflow)
  assert(OFFLINE_STATE.queueOverflowed)
  assert(OFFLINE_STATE.overflowRecord == overflow)
  local upgraded = {
    playerLicense = "license:b",
    detectionType = "AntiCheatTamper",
    banIdentifiers = {},
  }
  assert(queueOfflineBan(upgraded))
  assert(OFFLINE_STATE.overflowRecord == upgraded)
  assert(queueOfflineBan({
    playerLicense = "license:b",
    detectionType = "SpeedHack",
    banIdentifiers = {},
  }))
  local fault = {
    playerLicense = "license:c",
    detectionType = "AntiCheatTamper",
    banIdentifiers = {},
  }
  assert(not queueOfflineBan(fault))
  assert(OFFLINE_STATE.faultLatched)
  assert(OFFLINE_STATE.faultRecord == fault)
  assert(OFFLINE_STATE.pendingBans[1].playerLicense == "license:a")
  assert(OFFLINE_STATE.pendingBans[1].operationPriority == 2)
  assert(OFFLINE_STATE.overflowRecord.playerLicense == "license:b")
  assert(persistCalls >= 3)
  assert(persistRisks[1] == manualUpgrade)
  assert(persistRisks[2] == overflow)
  assert(persistRisks[3] == upgraded)
  assert(persistRisks[persistCalls] == false)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(offlineQueueVm, to_luastring(offlineQueueVector)),
  lua.LUA_OK,
  "production offline queue-capacity vector must compile",
);
const offlineQueueStatus = lua.lua_pcall(offlineQueueVm, 0, 1, 0);
const offlineQueueError = offlineQueueStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(offlineQueueVm, -1));
assert.equal(
  offlineQueueStatus,
  lua.LUA_OK,
  `production offline queue-capacity vector must run: ${offlineQueueError}`,
);
assert.equal(lua.lua_toboolean(offlineQueueVm, -1), true);
lua.lua_close(offlineQueueVm);

// Execute the production control-plane resync and gate implementations. A malformed authenticated
// push must invalidate every prior readiness bit, disconnect the socket and drop current players
// in the same call. Separately, a hard lock keeps its first cause and cannot be reopened by later
// successful connectivity/readiness state.
const admissionAndOpenGateBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.isProtectionReadyForAdmission = function(requireOpenGate)",
  "local hasConnectedBefore = false",
);
const controlPlaneVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(controlPlaneVm);
const controlPlaneVector = `
  local protectionGateOpen = true
  local protectionLockdownAnnounced = false
  local banListLoaded = true
  local dropped = {}
  local disconnectReasons = {}
  local warnings = {}
  local devLogs = {}
  local okLogs = 0
  local transportWatch = {
    [11] = { banning = false },
    [12] = { banning = false },
  }
  local OFFLINE_STATE = {
    active = false,
    spoolHealthy = true,
    pendingBans = {},
    queueOverflowed = false,
    faultLatched = false,
  }
  local WailsSessionSecurityPrivate = {
    controlPlaneResyncGeneration = 9,
    authConfigurationReady = true,
    integrityAccepted = true,
    bootPreflightComplete = true,
    bootPreflightGeneration = 9,
    protectionHardLockReason = nil,
    requiredServerPermissionsReady = true,
    updatePending = false,
  }
  local function GetPlayers() return { "11", "12" } end
  local function DropPlayer(src, reason)
    dropped[#dropped + 1] = { src = src, reason = reason }
  end
  local function logWarn(message) warnings[#warnings + 1] = message end
  local function pushDevLog(severity, message)
    devLogs[#devLogs + 1] = { severity = severity, message = message }
  end
  local function logOk() okLogs = okLogs + 1 end
  local ingressClient = {
    wailsIsConnected = function() return true end,
    wailsDisconnect = function(_, reason)
      disconnectReasons[#disconnectReasons + 1] = reason
      return true
    end,
  }
  local function ingress() return ingressClient end
  local panelLogs = {}
  local function GetGameTimer() return 100 end
  WailsSessionSecurityPrivate.timerElapsed = function(later, earlier) return later - earlier end
  WailsSessionSecurityPrivate.emitPanelLog = function(severity, category, message)
    panelLogs[#panelLogs + 1] = { severity = severity, category = category, message = message }
    return true
  end
  ${supportNoticeBlock}
  ${protectionLockBlock}
  ${controlPlaneResyncBlock}
  ${admissionAndOpenGateBlock}

  WailsSessionSecurityPrivate.resyncAfterControlPlaneFault("malformed authenticated push")
  assert(WailsSessionSecurityPrivate.controlPlaneResyncGeneration == 10)
  assert(WailsSessionSecurityPrivate.authConfigurationReady == false)
  assert(WailsSessionSecurityPrivate.integrityAccepted == false)
  assert(WailsSessionSecurityPrivate.bootPreflightComplete == false)
  assert(WailsSessionSecurityPrivate.bootPreflightGeneration == nil)
  assert(protectionGateOpen == false)
  assert(WailsSessionSecurityPrivate.protectionHardLockReason == "malformed authenticated push")
  assert(disconnectReasons[1] == "control_plane_resync")
  assert(#dropped == 2)
  assert(transportWatch[11].banning and transportWatch[12].banning)

  WailsSessionSecurityPrivate.requiredServerPermissionsReady = true
  WailsSessionSecurityPrivate.authConfigurationReady = true
  WailsSessionSecurityPrivate.integrityAccepted = true
  WailsSessionSecurityPrivate.bootPreflightComplete = true
  WailsSessionSecurityPrivate.bootPreflightGeneration = 10
  protectionGateOpen = true
  lockProtectionGate("first fatal cause", true)
  assert(WailsSessionSecurityPrivate.protectionHardLockReason == "malformed authenticated push")
  lockProtectionGate("later fatal cause", true)
  assert(WailsSessionSecurityPrivate.protectionHardLockReason == "malformed authenticated push")
  assert(not openProtectionGate())
  assert(protectionGateOpen == false)
  assert(okLogs == 0)
  assert(#devLogs == 2, "gate reasons must remain once per lockdown episode")
  assert(devLogs[1].severity == "warn")
  assert(devLogs[1].message == "Protection gate closed: malformed authenticated push")
  assert(devLogs[2].severity == "warn")
  assert(devLogs[2].message == "Protection gate closed: first fatal cause")
  for _, warning in ipairs(warnings) do
    assert(not string.find(warning, "Protection gate closed:", 1, true), "gate must stay console-silent")
  end
  assert(#panelLogs == 1, "one gate closure must yield exactly one panel notice")
  assert(panelLogs[1].severity == "warning")
  assert(panelLogs[1].category == "Protection gate")
  assert(not string.find(panelLogs[1].message, "malformed", 1, true), "raw gate reason must not reach the Panel")
  assert(WailsSessionSecurityPrivate.supportGateText("server tamper: global-native-slot:TriggerServerEvent")
    == "Protection is paused; details are only available with DevMode enabled", "tamper kinds must not reach the Panel")
  assert(WailsSessionSecurityPrivate.supportGateText("license server refused the connection (license_banned)")
    == "License server refused the connection: license_banned")
  assert(WailsSessionSecurityPrivate.supportGateText("license server refused the connection (some_internal_code)")
    == "Protection is paused; details are only available with DevMode enabled")
  assert(WailsSessionSecurityPrivate.supportGateText("offline ban persistence requires operator reconciliation")
    == "Offline ban records need operator attention; see the FXServer console")
  assert(WailsSessionSecurityPrivate.supportGateText("shared installer inventory is unavailable")
    == "Shared integration is not ready; check the FXServer console")
  assert(WailsSessionSecurityPrivate.supportGateText("shared installer changes require a full FXServer restart")
    == "Shared integration change pending; a full FXServer restart is required")
  assert(WailsSessionSecurityPrivate.supportGateText("resource integrity mismatch confirmed by Panel")
    == "Protection is paused; details are only available with DevMode enabled", "integrity internals must not reach the Panel")
  assert(WailsSessionSecurityPrivate.supportGateText(nil)
    == "Protection is paused; details are only available with DevMode enabled")

  -- Throttle: one notice per category per window, the suppressed count rides on the next one.
  local probeBefore = #panelLogs
  assert(WailsSessionSecurityPrivate.emitSupportNotice("Probe", "first") == true)
  assert(WailsSessionSecurityPrivate.emitSupportNotice("Probe", "second") == false)
  assert(WailsSessionSecurityPrivate.emitSupportNotice("Probe", "third") == false)
  assert(#panelLogs == probeBefore + 1, "suppressed notices must not reach the Panel")
  WailsSessionSecurityPrivate.timerElapsed = function() return WailsSessionSecurityPrivate.supportNoticeWindowMs end
  assert(WailsSessionSecurityPrivate.emitSupportNotice("Probe", "fourth") == true)
  assert(panelLogs[#panelLogs].message == "fourth (+2 more since the last notice)", panelLogs[#panelLogs].message)
  WailsSessionSecurityPrivate.timerElapsed = function(later, earlier) return later - earlier end
  assert(WailsSessionSecurityPrivate.emitSupportNotice("Probe", "fifth") == false)
  WailsSessionSecurityPrivate.timerElapsed = function() return WailsSessionSecurityPrivate.supportNoticeWindowMs end
  assert(WailsSessionSecurityPrivate.emitSupportNotice("Probe", "sixth") == true)
  assert(panelLogs[#panelLogs].message == "sixth (+1 more since the last notice)", panelLogs[#panelLogs].message)

  -- Stage summary: neutral labels, join order, internal-only stages never listed.
  assert(WailsSessionSecurityPrivate.supportStageSummary({}) == "none")
  assert(WailsSessionSecurityPrivate.supportStageSummary(nil) == "none")
  assert(WailsSessionSecurityPrivate.supportStageSummary({ bootstrapStageLogs = {
    transport_ready = true, isolated = true, security_pulses_ready = true, bucket_released = true,
  } }) == "connected, secure channel up")
  assert(not string.find(WailsSessionSecurityPrivate.supportStageSummary({ bootstrapStageLogs = {
    isolated = true, spawn_observed = true, transport_ready = true, first_heartbeat = true,
    first_live_state = true, live_state_established = true, ready_confirmed = true,
    security_pulses_ready = true,
  } }), "pulses", 1, true))
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(controlPlaneVm, to_luastring(controlPlaneVector)),
  lua.LUA_OK,
  "production immediate control-plane/hard-lock vector must compile",
);
assert.equal(
  lua.lua_pcall(controlPlaneVm, 0, 1, 0),
  lua.LUA_OK,
  "production immediate control-plane/hard-lock vector must run",
);
assert.equal(lua.lua_toboolean(controlPlaneVm, -1), true);
lua.lua_close(controlPlaneVm);

// Execute the production boot-preflight generation fence. The integrity round-trip may yield while
// a control-plane resync happens; that stale invocation must not commit readiness into the newer
// authenticated session. A fresh invocation may commit only its own captured generation.
const preflightVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(preflightVm);
const preflightVector = `
  local AUTO_UPDATE = false
  local mutateGenerationDuringIntegrity = false
  local lockReasons = {}
  local WailsSessionSecurityPrivate = {
    protectionHardLockReason = nil,
    updatePending = false,
    requiredServerPermissionsReady = true,
    authConfigurationReady = true,
    integrityAccepted = false,
    bootPreflightComplete = false,
    bootPreflightGeneration = nil,
    bootPreflightInFlight = false,
    controlPlaneResyncGeneration = 40,
  }
  local ingressClient = {
    wailsIsConnected = function() return true end,
  }
  local function ingress() return ingressClient end
  local function checkForUpdate() return false, true end
  local function enterOfflineModeOrLockGate(reason)
    lockReasons[#lockReasons + 1] = reason
  end
  local function lockProtectionGate(reason)
    lockReasons[#lockReasons + 1] = reason
  end
  local function verifyIntegrity()
    WailsSessionSecurityPrivate.integrityAccepted = true
    if mutateGenerationDuringIntegrity then
      WailsSessionSecurityPrivate.controlPlaneResyncGeneration =
        WailsSessionSecurityPrivate.controlPlaneResyncGeneration + 1
    end
    return true
  end
  ${bootPreflightBlock}

  mutateGenerationDuringIntegrity = true
  assert(not WailsSessionSecurityPrivate.completeBootPreflight())
  assert(WailsSessionSecurityPrivate.controlPlaneResyncGeneration == 41)
  assert(WailsSessionSecurityPrivate.integrityAccepted == false)
  assert(WailsSessionSecurityPrivate.bootPreflightComplete == false)
  assert(WailsSessionSecurityPrivate.bootPreflightGeneration == nil)
  assert(WailsSessionSecurityPrivate.bootPreflightInFlight == false)

  mutateGenerationDuringIntegrity = false
  assert(WailsSessionSecurityPrivate.completeBootPreflight())
  assert(WailsSessionSecurityPrivate.bootPreflightComplete == true)
  assert(WailsSessionSecurityPrivate.bootPreflightGeneration == 41)
  assert(WailsSessionSecurityPrivate.integrityAccepted == true)

  WailsSessionSecurityPrivate.controlPlaneResyncGeneration = 42
  assert(WailsSessionSecurityPrivate.completeBootPreflight())
  assert(WailsSessionSecurityPrivate.bootPreflightGeneration == 42)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(preflightVm, to_luastring(preflightVector)),
  lua.LUA_OK,
  "production boot-preflight generation vector must compile",
);
assert.equal(
  lua.lua_pcall(preflightVm, 0, 1, 0),
  lua.LUA_OK,
  "production boot-preflight generation vector must run",
);
assert.equal(lua.lua_toboolean(preflightVm, -1), true);
lua.lua_close(preflightVm);

// Execute the real production isolation manager against a stubbed routing-bucket runtime. This
// covers ownership/release ordering that source-pattern assertions cannot prove.
const isolationManagerBlock = blockBetween(
  server,
  "WailsSessionSecurityPrivate.isolations = {}",
  "local TRANSPORT_INIT_TIMEOUT_MS = 500000",
);
assert.match(isolationManagerBlock, /claims = \{\}/);
assert.match(isolationManagerBlock, /entry\.claims\[claimId\] = true/);
assert.match(isolationManagerBlock, /entry\.claims\[isolation\.claimId\] = nil/);

const isolationVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(isolationVm);
const isolationVector = `
  local BAN_SOLO_BUCKET_BASE = 2000000000
  local heartbeatContainment = { bucketBase = 2050000000 }
  local SPAWN_SOLO_BUCKET_BASE = 2100000000
  local names = { [7] = "player" }
  local buckets = { [7] = 42 }
  local moveCalls = 0
  local failNextMove = false
  local function logDev() end
  function GetPlayerName(src) return names[src] end
  local function GetPlayerRoutingBucket(src) return buckets[src] end
  local function SetRoutingBucketEntityLockdownMode() end
  local function SetRoutingBucketPopulationEnabled() end
  local function SetPlayerRoutingBucket(src, bucket)
    moveCalls = moveCalls + 1
    if failNextMove then
      failNextMove = false
      error("move failed")
    end
    buckets[src] = bucket
  end
  local WailsSessionSecurityPrivate = {
    connectionEpochs = { [7] = 1 },
    nextConnectionEpoch = 1,
    nextIsolationClaimId = 0,
  }
  function WailsSessionSecurityPrivate.ensureConnectionEpoch(src)
    local epoch = WailsSessionSecurityPrivate.connectionEpochs[src]
    if epoch then return epoch end
    WailsSessionSecurityPrivate.nextConnectionEpoch =
      WailsSessionSecurityPrivate.nextConnectionEpoch + 1
    epoch = WailsSessionSecurityPrivate.nextConnectionEpoch
    WailsSessionSecurityPrivate.connectionEpochs[src] = epoch
    return epoch
  end
  ${isolationManagerBlock}

  local function reset(epoch)
    WailsSessionSecurityPrivate.isolations = {}
    WailsSessionSecurityPrivate.connectionEpochs[7] = epoch
    buckets[7] = 42
    failNextMove = false
  end

  reset(1)
  local bootstrap = placePlayerInSoloSession(7, SPAWN_SOLO_BUCKET_BASE, "bootstrap", 100)
  local heartbeat = placePlayerInSoloSession(7, heartbeatContainment.bucketBase, "heartbeat", 200)
  local ban = placePlayerInSoloSession(7, BAN_SOLO_BUCKET_BASE, "ban", 300)
  assert(bootstrap.active and heartbeat.active and ban.active)
  assert(buckets[7] == BAN_SOLO_BUCKET_BASE + 7)
  assert(restorePlayerFromSoloSession(7, heartbeat))
  assert(buckets[7] == BAN_SOLO_BUCKET_BASE + 7)
  assert(restorePlayerFromSoloSession(7, bootstrap))
  assert(buckets[7] == BAN_SOLO_BUCKET_BASE + 7)
  assert(restorePlayerFromSoloSession(7, ban))
  assert(buckets[7] == 42)

  reset(2)
  local first = placePlayerInSoloSession(7, BAN_SOLO_BUCKET_BASE, "ban", 300)
  local second = placePlayerInSoloSession(7, BAN_SOLO_BUCKET_BASE, "ban", 300)
  assert(first.active and second.active and first.claimId ~= second.claimId)
  assert(restorePlayerFromSoloSession(7, first))
  assert(not first.active and second.active)
  assert(buckets[7] == BAN_SOLO_BUCKET_BASE + 7)
  assert(restorePlayerFromSoloSession(7, second))
  assert(buckets[7] == 42)

  reset(3)
  local stale = placePlayerInSoloSession(7, BAN_SOLO_BUCKET_BASE, "ban", 300)
  WailsSessionSecurityPrivate.connectionEpochs[7] = 4
  local callsBeforeStaleRestore = moveCalls
  assert(not restorePlayerFromSoloSession(7, stale))
  assert(moveCalls == callsBeforeStaleRestore)

  reset(5)
  failNextMove = true
  local failedPlace = placePlayerInSoloSession(7, BAN_SOLO_BUCKET_BASE, "ban", 300)
  assert(not failedPlace.active)
  assert(WailsSessionSecurityPrivate.isolations[7] == nil)
  assert(buckets[7] == 42)

  reset(6)
  local owned = placePlayerInSoloSession(7, BAN_SOLO_BUCKET_BASE, "ban", 300)
  failNextMove = true
  assert(not restorePlayerFromSoloSession(7, owned))
  assert(owned.active)
  assert(WailsSessionSecurityPrivate.isolations[7].reasons.ban.claims[owned.claimId])
  assert(restorePlayerFromSoloSession(7, owned))
  assert(buckets[7] == 42)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(isolationVm, to_luastring(isolationVector)),
  lua.LUA_OK,
  "production isolation ownership vector must compile",
);
assert.equal(
  lua.lua_pcall(isolationVm, 0, 1, 0),
  lua.LUA_OK,
  "production isolation ownership vector must run",
);
assert.equal(lua.lua_toboolean(isolationVm, -1), true);
lua.lua_close(isolationVm);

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
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local NONE, FAST, NO_UPVALUES -- attribute arguments are plain locals here: the guard must run with _ENV = nil
  local trustedChunkEnvironment = _ENV
  local reports = {}
  local append = table.insert
  local Trusted = {
    Citizen = { Wait = function() end },
    threadPrint = function() end,
    -- Temporary DEBUG-PROFILERSCOPE helpers the guard calls around its body.
    profilerScopeBegin = function() end,
    profilerScopeEnd = function() end,
    math = { floor = math.floor },
    pcall = pcall,
  }
  local securityThreadPulses = { chunkEnvironment = 0 }
  local CHUNK_ENVIRONMENT_HOOK_CHECK_INTERVAL_MS = 1000
  local clearCurrentDebugHook = function() return true end
  local verifySecurityCoroutineContext = function() return true end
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

// Cfx resolves function-reference refcount helpers lazily, but its MsgPack extension looks them up
// through _G for every decoded callback and later during __gc. The production public-seal loop must
// keep exactly these admitted identities live while still denying ordinary named natives.
const functionReferenceRuntimeVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(functionReferenceRuntimeVm);
const functionReferenceRuntimeVector = `
  local duplicateCalls = 0
  local deleteCalls = 0
  local duplicateOriginal = function()
    duplicateCalls = duplicateCalls + 1
    return true
  end
  local deleteOriginal = function()
    deleteCalls = deleteCalls + 1
    return true
  end
  local otherOriginal = function() return "unsafe" end
  local globalEnvironment = {}
  local PROTECTED_DYNAMIC_FUNCTION_NAMES = {
    "DuplicateFunctionReference",
    "DeleteFunctionReference",
    "OtherNative",
  }
  local protectedDynamicFunctions = {
    DuplicateFunctionReference = duplicateOriginal,
    DeleteFunctionReference = deleteOriginal,
    OtherNative = otherOriginal,
  }
  local wrappedNativeWrappers = {}
  local nativeSnapshot = {}
  local publicEntries = {}
  local updatePublicNativeEntry = function(name, value)
    publicEntries[name] = value
  end
  local Trusted = {
    type = type,
    rawset = rawset,
    PublicSurface = {
      deny = function() return nil end,
      globalOverrides = {},
    },
  }
  ${dynamicNativePublicSealBlock}

  globalEnvironment.DuplicateFunctionReference("ref")
  globalEnvironment.DeleteFunctionReference("ref")
  local otherDenied = globalEnvironment.OtherNative() == nil

  -- Same identity-only repair semantics as the production native-slot watchdog.
  globalEnvironment.DuplicateFunctionReference = function() end
  for name, expected in pairs(wrappedNativeWrappers) do
    if globalEnvironment[name] ~= expected then
      rawset(globalEnvironment, name, expected)
    end
  end

  return duplicateCalls, deleteCalls,
    globalEnvironment.DuplicateFunctionReference == duplicateOriginal,
    globalEnvironment.DeleteFunctionReference == deleteOriginal,
    Trusted.PublicSurface.globalOverrides.DuplicateFunctionReference == duplicateOriginal,
    Trusted.PublicSurface.globalOverrides.DeleteFunctionReference == deleteOriginal,
    nativeSnapshot.DuplicateFunctionReference == duplicateOriginal,
    otherDenied
`;
assert.equal(
  lauxlib.luaL_loadstring(functionReferenceRuntimeVm, to_luastring(functionReferenceRuntimeVector)),
  lua.LUA_OK,
  "Cfx function-reference runtime-global vector must compile",
);
assert.equal(
  lua.lua_pcall(functionReferenceRuntimeVm, 0, 8, 0),
  lua.LUA_OK,
  "Cfx function-reference runtime-global vector must run",
);
assert.equal(lua.lua_tointeger(functionReferenceRuntimeVm, -8), 1);
assert.equal(lua.lua_tointeger(functionReferenceRuntimeVm, -7), 1);
for (let stackIndex = -6; stackIndex <= -1; stackIndex += 1) {
  assert.equal(lua.lua_toboolean(functionReferenceRuntimeVm, stackIndex), true);
}
lua.lua_close(functionReferenceRuntimeVm);

// A normal wails:init changes secureSend's transportSessionId/transportEpoch cells from nil to the
// authenticated transport identity before the first 1s watchdog pass. They must be excluded from
// the boot-time static closure baseline, while the separate trusted live-state mirror still repairs
// a later mutation. This exact nil -> valid epoch transition caused a clean client reconnect loop.
const stableUpvalueCaptureBlock = blockBetween(
  client,
  "local function captureStableUpvalues(fn, excludedNames)",
  "local publicClosureBaselines = {",
);
const isEnabledClosureBaselineBlock = blockBetween(
  client,
  "label = 'IsEnabled',",
  "label = 'isDetectionEnabled',",
);
const isEnabledLiveRepairBlock = blockBetween(
  client,
  "if trustedDetectionConfig ~= trustedSessionState.detectionConfig then",
  "if detectionConfigRevision ~= trustedDetectionConfigRevision then",
);
assert.match(isEnabledClosureBaselineBlock, /trustedDetectionConfig = true/);
assert.match(isEnabledClosureBaselineBlock, /trustedDetectionConfigSnapshot = true/);
assert.match(
  isEnabledLiveRepairBlock,
  /trustedDetectionConfig = trustedSessionState\.detectionConfig/,
);
assert.match(
  isEnabledLiveRepairBlock,
  /trustedDetectionConfigSnapshot = trustedSessionState\.detectionConfigSnapshot/,
);
const liveSessionRepairBlock = blockBetween(
  client,
  "if sessionToken ~= trustedSessionState.token then",
  "if secureSend ~= trustedSecureSend then",
);
const transportEpochRuntimeVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(transportEpochRuntimeVm);
const transportEpochRuntimeVector = `
  local findings = {}
  local reportTamper = function(context, detail)
    findings[#findings + 1] = context .. ":" .. detail
  end
  local Trusted = {
    type = type,
    debug = { getupvalue = debug.getupvalue },
  }
  local sessionToken = nil
  local transportSessionId = nil
  local transportEpoch = nil
  local trustedSessionState = {
    token = nil,
    transportSessionId = nil,
    transportEpoch = nil,
  }
  local function secureSend()
    return transportSessionId, transportEpoch
  end

  ${stableUpvalueCaptureBlock}
  local secureSendBaseline = captureStableUpvalues(secureSend, {
    transportSessionId = true,
    transportEpoch = true,
  })

  -- Legitimate atomic wails:init transport commit.
  transportSessionId = "0123456789abcdef"
  transportEpoch = 7
  trustedSessionState.transportSessionId = transportSessionId
  trustedSessionState.transportEpoch = transportEpoch
  ${liveSessionRepairBlock}
  local findingsAfterLegitimateInit = #findings

  for index, expected in pairs(secureSendBaseline) do
    local currentName, currentValue = debug.getupvalue(secureSend, index)
    if currentName ~= expected.name or currentValue ~= expected.value then
      findings[#findings + 1] = "static-baseline-drift:" .. tostring(expected.name)
    end
  end
  local findingsAfterStaticBaseline = #findings

  -- A later mutation is still repaired and reported.
  transportSessionId = "attacker-session"
  transportEpoch = 999
  ${liveSessionRepairBlock}
  return findingsAfterLegitimateInit,
    findingsAfterStaticBaseline,
    #findings,
    transportSessionId,
    transportEpoch,
    findings[1],
    findings[2]
`;
assert.equal(
  lauxlib.luaL_loadstring(transportEpochRuntimeVm, to_luastring(transportEpochRuntimeVector)),
  lua.LUA_OK,
  "secureSend live transport-state vector must compile",
);
assert.equal(
  lua.lua_pcall(transportEpochRuntimeVm, 0, 7, 0),
  lua.LUA_OK,
  "secureSend live transport-state vector must run",
);
assert.equal(lua.lua_tointeger(transportEpochRuntimeVm, -7), 0, "legitimate init must not report transport tamper");
assert.equal(lua.lua_tointeger(transportEpochRuntimeVm, -6), 0, "static baseline must ignore legitimate live transport cells");
assert.equal(lua.lua_tointeger(transportEpochRuntimeVm, -5), 2, "both later transport identity mutations must report");
assert.equal(to_jsstring(lua.lua_tostring(transportEpochRuntimeVm, -4)), "0123456789abcdef");
assert.equal(lua.lua_tointeger(transportEpochRuntimeVm, -3), 7);
assert.equal(
  to_jsstring(lua.lua_tostring(transportEpochRuntimeVm, -2)),
  "closure-upvalue:secureSend.transportSessionId",
);
assert.equal(
  to_jsstring(lua.lua_tostring(transportEpochRuntimeVm, -1)),
  "closure-upvalue:secureSend.transportEpoch",
);
lua.lua_close(transportEpochRuntimeVm);

// A valid wails:init replaces the private config table and its immutable snapshot together. Both
// are legitimate live IsEnabled upvalues, not boot-time constants. The old public-closure baseline
// froze their initial empty tables, then emitted public-closure-upvalue on heartbeat/2 and
// disconnected every clean client. The session-owned mirrors retain an independent current value
// for a later malicious upvalue replacement.
const isEnabledConfigVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(isEnabledConfigVm);
const isEnabledConfigVector = `
  local findings = {}
  local function reportTamper(context, detail)
    findings[#findings + 1] = context .. ':' .. detail
  end
  local Trusted = {
    type = type,
    rawget = rawget,
    rawset = rawset,
    tostring = tostring,
    debug = { getupvalue = debug.getupvalue },
  }
  local detectionConfig = {}
  local trustedDetectionConfig = detectionConfig
  local trustedDetectionConfigSnapshot = {}
  local trustedSessionState = {
    detectionConfig = detectionConfig,
    detectionConfigSnapshot = trustedDetectionConfigSnapshot,
  }
  local clientFullyInitialized = false
  local trustedClientFullyInitialized = false
  local function updateDetectionConfigBaseline(config)
    local snapshot = {}
    for key, value in next, config do snapshot[key] = value end
    trustedDetectionConfig = config
    trustedDetectionConfigSnapshot = snapshot
    trustedSessionState.detectionConfig = config
    trustedSessionState.detectionConfigSnapshot = snapshot
  end
  ${trustedIsEnabledBlock}
  local trustedIsEnabled = trustedIsEnabledBody
  ${stableUpvalueCaptureBlock}
  local baseline = captureStableUpvalues(trustedIsEnabled, {
    detectionConfig = true,
    trustedDetectionConfig = true,
    trustedDetectionConfigSnapshot = true,
    clientFullyInitialized = true,
    trustedClientFullyInitialized = true,
  })

  detectionConfig = { Teleport = true, NoClip = false }
  updateDetectionConfigBaseline(detectionConfig)
  clientFullyInitialized = true
  trustedClientFullyInitialized = true
  local staticDrift = false
  local mutableWasCaptured = false
  for index, expected in pairs(baseline) do
    if expected.name == 'trustedDetectionConfig' or expected.name == 'trustedDetectionConfigSnapshot' then
      mutableWasCaptured = true
    end
    local name, value = debug.getupvalue(trustedIsEnabled, index)
    if name ~= expected.name or value ~= expected.value then staticDrift = true end
  end
  local enabledAfterInit = trustedIsEnabled('Teleport')
  local findingsAfterInit = #findings

  -- An in-place upvalue replacement after init is restored from the separately retained current
  -- session mirrors, while a normal authenticated init never generates the false-positive.
  trustedDetectionConfig = { Teleport = false }
  trustedDetectionConfigSnapshot = { Teleport = false }
  ${isEnabledLiveRepairBlock}
  local enabledAfterRepair = trustedIsEnabled('Teleport')
  return enabledAfterInit, not staticDrift, not mutableWasCaptured,
    findingsAfterInit == 0, enabledAfterRepair, #findings == 2
`;
assert.equal(
  lauxlib.luaL_loadstring(isEnabledConfigVm, to_luastring(isEnabledConfigVector)),
  lua.LUA_OK,
  "IsEnabled live config-upvalue vector must compile",
);
assert.equal(
  lua.lua_pcall(isEnabledConfigVm, 0, 6, 0),
  lua.LUA_OK,
  "IsEnabled live config-upvalue vector must run",
);
for (let stackIndex = -6; stackIndex <= -1; stackIndex += 1) {
  assert.equal(lua.lua_toboolean(isEnabledConfigVm, stackIndex), true);
}
lua.lua_close(isEnabledConfigVm);

// Run the exact production registration admission block against closures shaped like Cfx's
// scheduler.lua. RemoveEventHandler deliberately closes over localized `error` + eventHandlers
// and has no `_ENV`; this is the clean-client contract that previously false-rejected every join.
function runRegistrationAdmissionVector(tamperSnippet = "") {
  const registrationVm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(registrationVm);
  const registrationVector = `
    RegisterResourceAsEventHandler = function() end
    local schedulerFactory = assert(load([[
      local error = error
      local eventHandlers = {}
      local eventKey = 10

      function AddEventHandler(eventName, eventRoutine)
        local tableEntry = eventHandlers[eventName]
        if not tableEntry then
          tableEntry = {}
          eventHandlers[eventName] = tableEntry
        end
        if not tableEntry.handlers then tableEntry.handlers = {} end
        eventKey = eventKey + 1
        tableEntry.handlers[eventKey] = eventRoutine
        RegisterResourceAsEventHandler(eventName)
        return { key = eventKey, name = eventName }
      end

      function RemoveEventHandler(eventData)
        if not eventData or not eventData.key or not eventData.name then
          error("Invalid event data passed to RemoveEventHandler()", 2)
        end
        eventHandlers[eventData.name].handlers[eventData.key] = nil
      end

      local ignoreNetEvent = {
        ["__cfx_internal:commandFallback"] = true,
      }
      function RegisterNetEvent(eventName, cb)
        if not ignoreNetEvent[eventName] then
          local tableEntry = eventHandlers[eventName]
          if not tableEntry then
            tableEntry = {}
            eventHandlers[eventName] = tableEntry
          end
          tableEntry.safeForNet = true
        end
        if cb then return AddEventHandler(eventName, cb) end
      end

      return AddEventHandler, RegisterNetEvent, RemoveEventHandler
    ]], "@citizen:/scripting/lua/scheduler.lua", "t", _ENV))
    local addEventHandler, registerNetEvent, removeEventHandler = schedulerFactory()
    ${tamperSnippet}
    local privateInternalApis = {
      AddEventHandler = addEventHandler,
      RegisterNetEvent = registerNetEvent,
      RemoveEventHandler = removeEventHandler,
    }
    local nativeSnapshot = {}
    local globalEnvironment = _G
    local Trusted = {
      debug = {
        getinfo = debug.getinfo,
        getupvalue = debug.getupvalue,
        getmetatable = debug.getmetatable,
      },
      error = error,
      next = next,
      pcall = pcall,
      type = type,
      string = {
        gsub = string.gsub,
      },
    }
    ${registrationBridgeFence}
    return Trusted.registrationBridgeReady
  `;
  const compileStatus = lauxlib.luaL_loadstring(registrationVm, to_luastring(registrationVector));
  const compileError = compileStatus === lua.LUA_OK
    ? ""
    : to_jsstring(lua.lua_tostring(registrationVm, -1));
  assert.equal(
    compileStatus,
    lua.LUA_OK,
    `registration admission vector must compile: ${compileError}`,
  );
  const runtimeStatus = lua.lua_pcall(registrationVm, 0, 1, 0);
  const runtimeError = runtimeStatus === lua.LUA_OK
    ? ""
    : to_jsstring(lua.lua_tostring(registrationVm, -1));
  assert.equal(
    runtimeStatus,
    lua.LUA_OK,
    `registration admission vector must run: ${runtimeError}`,
  );
  const admitted = lua.lua_toboolean(registrationVm, -1);
  lua.lua_close(registrationVm);
  return admitted;
}

assert.equal(
  runRegistrationAdmissionVector(),
  true,
  "the current clean Cfx Add/Register/Remove closure shapes must be admitted",
);
assert.equal(
  runRegistrationAdmissionVector(`
    local replacedError = false
    for i = 1, 8 do
      local name = debug.getupvalue(removeEventHandler, i)
      if name == "error" then
        debug.setupvalue(removeEventHandler, i, function() end)
        replacedError = true
        break
      end
    end
    assert(replacedError, "fixture could not find RemoveEventHandler.error")
  `),
  false,
  "a foreign RemoveEventHandler error primitive must not pass admission",
);
assert.equal(
  runRegistrationAdmissionVector(`
    local foreignRemoveFactory = assert(load([[
      local error = error
      local eventHandlers = {}
      function ForeignRemoveEventHandler(eventData)
        if not eventData or not eventData.key or not eventData.name then
          error("Invalid event data passed to RemoveEventHandler()", 2)
        end
        eventHandlers[eventData.name].handlers[eventData.key] = nil
      end
      return ForeignRemoveEventHandler
    ]], "@citizen:/scripting/lua/scheduler.lua", "t", _ENV))
    removeEventHandler = foreignRemoveFactory()
  `),
  false,
  "registration closures that do not share the same eventHandlers table must not pass admission",
);
assert.equal(
  runRegistrationAdmissionVector(`
    local replacedEnvironment = false
    for i = 1, 8 do
      local name = debug.getupvalue(addEventHandler, i)
      if name == "_ENV" then
        debug.setupvalue(addEventHandler, i, {})
        replacedEnvironment = true
        break
      end
    end
    assert(replacedEnvironment, "fixture could not find AddEventHandler._ENV")
  `),
  false,
  "registration closures detached from the admitted global environment must not pass admission",
);

// The admitted scheduler table is not only checked once. Exercise the production registration
// and watchdog bodies against a scheduler-shaped fixture: deleting both the exposed mirror and the
// real scheduler entry must restore net, local and NUI-style callbacks from the private canonical
// ledger; an explicitly retired transport lane must stay removed.
const handlerSealVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(handlerSealVm);
const handlerSealVector = `
  -- Luraph injects this at build time; unobfuscated it is the identity, which is exactly what the
  -- chunk's own fallback at the top of client.lua does. The vector needs it because the registered
  -- callback wrapper is wrapped in it to survive virtualization (AGENTS.md trap 3).
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  -- Sub-tick state the record audit carries between passes in the real worker. The vector drives
  -- the watchdog block directly rather than through the worker loop, and since the record pass now
  -- runs on phases 0-1 and the cross-check on phases 2-3, a single invocation can no longer do
  -- both - so every point that used to inline the block once now runs a whole period through it.
  -- The shipped tick count (read from client.lua).
  local SWEEP_PHASES = ${shippedWatchdogTicks.sweep}
  local AUDIT_SLICES = math.floor(SWEEP_PHASES / 2)
  local sweepPhase, fullPeriod, auditPhase = 0, false, 0
  local function advancePhase()
    sweepPhase = sweepPhase + 1
    fullPeriod = sweepPhase >= SWEEP_PHASES
    if fullPeriod then sweepPhase = 0 end
    auditPhase = fullPeriod and (SWEEP_PHASES - 1) or (sweepPhase - 1)
  end
  local auditCount = 0
  local auditExpected = nil
  local auditEmptySet = {}
  local auditPending = nil
  local auditPendingCount = 0
  local auditRecordKeys, auditRecordKeyCount = {}, 0
  local auditMirrorKeys, auditMirrorKeyCount = {}, 0
  -- Callback-cell cadence state. The window is deliberately one period here so this vector keeps
  -- exercising the cell verification on every pass, exactly as it did before the cadence existed;
  -- the cadence itself is covered separately in test-watchdog-cadence.mjs.
  local cellAuditEveryNPeriods = 1
  local cellAuditCountdown = 0
  local cellAuditDue = true
  local eventHandlers = {}
  local eventKey = 10
  local function addEventHandler(eventName, callback)
    local entry = eventHandlers[eventName]
    if not entry then entry = {}; eventHandlers[eventName] = entry end
    if not entry.handlers then entry.handlers = {} end
    eventKey = eventKey + 1
    entry.handlers[eventKey] = callback
    return { key = eventKey, name = eventName }
  end
  local function registerNetEvent(eventName)
    local entry = eventHandlers[eventName]
    if not entry then entry = {}; eventHandlers[eventName] = entry end
    entry.safeForNet = true
  end
  local function removeEventHandler(registration)
    local entry = eventHandlers[registration.name]
    if entry and entry.handlers then entry.handlers[registration.key] = nil end
  end

  local findings = {}
  local callbackRuns = 0
  local function reportTamper(context, key)
    findings[#findings + 1] = context .. ':' .. tostring(key)
  end
  local function reportScriptError(context, value)
    error(context .. ':' .. tostring(value))
  end
  local privateInternalApis = {
    AddEventHandler = addEventHandler,
    RegisterNetEvent = registerNetEvent,
    RemoveEventHandler = removeEventHandler,
    RegisterResourceAsEventHandler = function() end,
    RegisterNuiCallbackType = function() end,
  }
  local nativeSnapshot = { __wailsSchedulerEventHandlers = eventHandlers }
  local Trusted = {
    type = type,
    rawget = rawget,
    rawset = rawset,
    next = next,
    pcall = pcall,
    tostring = tostring,
    math = { floor = math.floor },
    table = { pack = table.pack, unpack = table.unpack },
    coroutine = { running = coroutine.running },
    debug = { getmetatable = debug.getmetatable, setmetatable = debug.setmetatable },
    -- Temporary DEBUG-PROFILERSCOPE helpers the native-exec watchdog calls around its sections.
    profilerScopeBegin = function() end,
    profilerScopeEnd = function() end,
    WailsCoroutines = {},
    schedulerEventHandlers = eventHandlers,
    protectedNetEventHandlers = {},
  }
  -- Per-tick Trusted aliases. The production worker binds these once at the top of its non-yielding
  -- tick body and the spliced block below reads through them, so the vector has to reproduce that
  -- part of the sub-tick state exactly like it already reproduces sweepPhase/auditPhase. They are
  -- bound from the same Trusted slots the production body binds them from - a different binding
  -- here would make this vector test something the client does not do.
  local tickRawget, tickRawset, tickNext = Trusted.rawget, Trusted.rawset, Trusted.next
  local tickType, tickTostring = Trusted.type, Trusted.tostring
  local tickFloor = Trusted.math.floor
  local trustedDebugReferenceBaseline = {
    getupvalue = debug.getupvalue,
    setupvalue = debug.setupvalue,
    privateAddEventHandler = addEventHandler,
    privateRegisterNetEvent = registerNetEvent,
    privateRemoveEventHandler = removeEventHandler,
    privateRegisterNuiCallbackType = privateInternalApis.RegisterNuiCallbackType,
    privateRegisterResourceAsEventHandler = privateInternalApis.RegisterResourceAsEventHandler,
  }
  local globalEnvironment = { source = 65535 }
  local protectedDynamicFunctions = {
    GetInvokingResource = function() return nil end,
  }
  local authorityFenceRuns = 0
  local function authorityFence()
    authorityFenceRuns = authorityFenceRuns + 1
    return true
  end
  privateInternalApis.LegacyDetectionAuthorityFence = authorityFence
  trustedDebugReferenceBaseline.legacyDetectionAuthorityFence = authorityFence
  nativeSnapshot.__wailsLegacyDetectionAuthorityFence = authorityFence
  local protectedHandlerLedger

  ${protectedHandlerRegistrationBlock}

  internalRegisterNetEvent('wails:net')
  local netRegistration = internalAddEventHandler(
    'wails:net',
    function() callbackRuns = callbackRuns + 1 end,
    true
  )
  local localRegistrationA = internalAddEventHandler('wails:local', function() callbackRuns = callbackRuns + 1 end)
  local localRegistrationB = internalAddEventHandler('wails:local', function() callbackRuns = callbackRuns + 1 end)
  local nuiRegistration = internalAddEventHandler('__cfx_nui:test', function() callbackRuns = callbackRuns + 1 end)
  local expectedNet = eventHandlers['wails:net'].handlers[netRegistration.key]
  local expectedLocalA = eventHandlers['wails:local'].handlers[localRegistrationA.key]
  local expectedLocalB = eventHandlers['wails:local'].handlers[localRegistrationB.key]
  local expectedNui = eventHandlers['__cfx_nui:test'].handlers[nuiRegistration.key]

  -- Mandatory honeypots own three sealed scheduler keys. Replacing and dispatching one slot before
  -- the periodic ledger runs must leave two genuine callbacks, rather than bypassing the event with
  -- the single transient rawset that defeated the previous one-handler design.
  local honeypotRuns = 0
  local honeypotRegistrations = {}
  local function honeypotCallback() honeypotRuns = honeypotRuns + 1 end
  internalRegisterNetEvent('wails:honeypot')
  for replica = 1, 3 do
    honeypotRegistrations[replica] = internalAddEventHandler(
      'wails:honeypot', honeypotCallback, false, true
    )
  end
  local firstHoneypotRegistration = honeypotRegistrations[1]
  local originalHoneypotWrapper = eventHandlers['wails:honeypot'].handlers[firstHoneypotRegistration.key]
  eventHandlers['wails:honeypot'].handlers[firstHoneypotRegistration.key] = function() end
  globalEnvironment.source = 0
  for replica = 1, 3 do
    local registration = honeypotRegistrations[replica]
    eventHandlers['wails:honeypot'].handlers[registration.key]()
  end
  globalEnvironment.source = 65535
  assert(honeypotRuns == 2)
  eventHandlers['wails:honeypot'].handlers[firstHoneypotRegistration.key] = originalHoneypotWrapper
  authorityFenceRuns = 0

  -- Native-exec source caches used to register directly through the raw Cfx bridge before the
  -- canonical ledger existed. The later legitimate lifecycle handlers then deleted that first
  -- Wails callback and raised event-handler-preexisting on every clean join. Execute the staged
  -- production bootstrap and prove both lifecycle lanes remain clean and callable when another
  -- protected resource-stop handler is added afterward.
  local cacheRuns = 0
  local laterStopRuns = 0
  local cacheCallback = function() cacheRuns = cacheRuns + 1 end
  privateInternalApis.NativeExecResourceCacheHandler = cacheCallback
  trustedDebugReferenceBaseline.nativeExecResourceCacheHandler = cacheCallback
  nativeSnapshot.__wailsNativeExecResourceCacheHandler = cacheCallback
  local findingsBeforeCacheBootstrap = #findings
  ${nativeExecCacheBootstrapBlock}
  assert(#findings == findingsBeforeCacheBootstrap)
  assert(privateInternalApis.NativeExecResourceCacheHandler == nil)
  assert(trustedDebugReferenceBaseline.nativeExecResourceCacheHandler == nil)
  assert(nativeSnapshot.__wailsNativeExecResourceCacheHandler == nil)
  local laterStopRegistration = internalAddEventHandler(
    'onClientResourceStop',
    function() laterStopRuns = laterStopRuns + 1 end
  )
  assert(laterStopRegistration ~= nil)
  assert(#findings == findingsBeforeCacheBootstrap)
  for _, callback in pairs(eventHandlers['onClientResourceStart'].handlers) do callback('example') end
  for _, callback in pairs(eventHandlers['onClientResourceStop'].handlers) do callback('example') end
  assert(cacheRuns == 2 and laterStopRuns == 1)
  assert(#findings == findingsBeforeCacheBootstrap)
  authorityFenceRuns = 0

  -- Coherent deletion of the disposable aliases plus individual local/NUI callback deletion.
  Trusted.protectedNetEventHandlers = {}
  nativeSnapshot.__wailsProtectedNetEventHandlers = {}
  privateInternalApis.protectedHandlerMirror = {}
  eventHandlers['wails:net'] = nil
  eventHandlers['wails:local'].handlers[localRegistrationA.key] = nil
  eventHandlers['wails:local'].handlers[999] = function() end
  eventHandlers['__cfx_nui:test'].handlers[nuiRegistration.key] = nil
  privateInternalApis.AddEventHandler = function() end
  privateInternalApis.protectedHandlerCount = 0
  local ledgerCountPoisoned = false
  for upvalueIndex = 1, 20 do
    local upvalueName = debug.getupvalue(protectedHandlerLedger, upvalueIndex)
    if upvalueName == 'count' then
      debug.setupvalue(protectedHandlerLedger, upvalueIndex, 0)
      ledgerCountPoisoned = true
      break
    end
  end
  assert(ledgerCountPoisoned == true)
  setmetatable(privateInternalApis, { __index = function() return nil end })

  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end

  assert(eventHandlers['wails:net'].handlers[netRegistration.key] == expectedNet)
  assert(eventHandlers['wails:local'].handlers[localRegistrationA.key] == expectedLocalA)
  assert(eventHandlers['wails:local'].handlers[localRegistrationB.key] == expectedLocalB)
  assert(eventHandlers['wails:local'].handlers[999] == nil)
  assert(eventHandlers['__cfx_nui:test'].handlers[nuiRegistration.key] == expectedNui)
  assert(privateInternalApis.AddEventHandler == addEventHandler)
  assert(privateInternalApis.protectedHandlerCount == 10)
  assert(getmetatable(privateInternalApis) == nil)
  assert(Trusted.protectedNetEventHandlers['wails:net'][netRegistration.key] ~= nil)
  expectedNet(); expectedLocalA(); expectedLocalB(); expectedNui()
  assert(callbackRuns == 4)
  assert(authorityFenceRuns == 4)
  assert(#findings > 0)

  -- Replacing the one shared ledger local used to redefine authority for registration and the
  -- watchdog at the same time. Independent mirrors must restore the genuine dispatcher.
  local genuineProtectedHandlerLedger = protectedHandlerLedger
  protectedHandlerLedger = function() return 0, true end
  local findingsBeforeLedgerAuthorityRepair = #findings
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  assert(protectedHandlerLedger == genuineProtectedHandlerLedger)
  assert(#findings > findingsBeforeLedgerAuthorityRepair)

  -- Changing only the live callback upvalue used to preserve every wrapper/table identity while
  -- turning the protected handler into a no-op. The three-cell majority repairs it on invocation.
  local callbackUpvaluePoisoned = false
  for upvalueIndex = 1, 20 do
    local upvalueName = debug.getupvalue(expectedLocalA, upvalueIndex)
    if upvalueName == 'callbackA' then
      debug.setupvalue(expectedLocalA, upvalueIndex, function() end)
      callbackUpvaluePoisoned = true
      break
    end
  end
  assert(callbackUpvaluePoisoned == true)
  local findingsBeforeCallbackRepair = #findings
  expectedLocalA()
  assert(callbackRuns == 5)
  assert(#findings > findingsBeforeCallbackRepair)

  -- Two coherent callback-cell writes defeat the wrapper's local majority. The canonical record
  -- additionally stores the original inner callback, so the watchdog must restore all three cells
  -- before the handler can remain a durable no-op.
  local poisonedCallbackCells = 0
  for upvalueIndex = 1, 20 do
    local upvalueName = debug.getupvalue(expectedLocalB, upvalueIndex)
    if upvalueName == 'callbackA' or upvalueName == 'callbackB' then
      debug.setupvalue(expectedLocalB, upvalueIndex, function() end)
      poisonedCallbackCells = poisonedCallbackCells + 1
    end
  end
  assert(poisonedCallbackCells == 2)
  local findingsBeforeLedgerCallbackRepair = #findings
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  expectedLocalB()
  assert(callbackRuns == 6)
  assert(#findings > findingsBeforeLedgerCallbackRepair)

  -- A ledger read returns a disposable view. Mutating that view and both public aliases must not
  -- replace the callback identities captured in the private record capsule.
  local recordView, recordViewIntact = protectedHandlerLedger('record', 2)
  assert(recordViewIntact == true and recordView.callback == expectedLocalA)
  local forgedCallback = function() end
  recordView.callback = forgedCallback
  recordView.registration = netRegistration
  eventHandlers['wails:local'].handlers[localRegistrationA.key] = forgedCallback
  Trusted.protectedNetEventHandlers['wails:local'][localRegistrationA.key] = forgedCallback
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  assert(eventHandlers['wails:local'].handlers[localRegistrationA.key] == expectedLocalA)
  assert(Trusted.protectedNetEventHandlers['wails:local'][localRegistrationA.key] == expectedLocalA)

  -- The public mirror used to expose each canonical record and its mutable active bit. A forged
  -- retirement in that disposable view must now be discarded while the private ledger restores
  -- the still-active callback.
  Trusted.protectedNetEventHandlers['wails:local'][localRegistrationA.key] = { active = false }
  eventHandlers['wails:local'].handlers[localRegistrationA.key] = nil
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  assert(eventHandlers['wails:local'].handlers[localRegistrationA.key] == expectedLocalA)
  assert(Trusted.protectedNetEventHandlers['wails:local'][localRegistrationA.key] == expectedLocalA)

  assert(privateInternalApis.RetireProtectedEventHandler(netRegistration) == true)
  removeEventHandler(netRegistration)
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  assert(eventHandlers['wails:net'].handlers[netRegistration.key] == nil)
  assert(Trusted.protectedNetEventHandlers['wails:net'] == nil)

  -- A legitimate retirement used to leave a mutable registration table in the private journal.
  -- Replacing that one slot with a still-active registration made the watchdog accept the active
  -- handler as retired. The bidirectional retirement capsule must restore the original journal
  -- entry and consequently restore the forged-away live callback.
  local retirementJournal = nil
  for upvalueIndex = 1, 30 do
    local upvalueName, upvalueValue = debug.getupvalue(protectedHandlerLedger, upvalueIndex)
    if upvalueName == 'retirements' then
      retirementJournal = upvalueValue
      break
    end
  end
  assert(type(retirementJournal) == 'table')
  retirementJournal[1] = localRegistrationA
  eventHandlers['wails:local'].handlers[localRegistrationA.key] = nil
  Trusted.protectedNetEventHandlers['wails:local'][localRegistrationA.key] = nil
  local findingsBeforeRetirementRepair = #findings
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  assert(eventHandlers['wails:local'].handlers[localRegistrationA.key] == expectedLocalA)
  assert(Trusted.protectedNetEventHandlers['wails:local'][localRegistrationA.key] == expectedLocalA)
  assert(#findings > findingsBeforeRetirementRepair)

  -- Only explicitly dynamic lanes may retire, and hundreds of clean authenticated rotations must
  -- compact old retired records instead of exhausting the fixed 512-slot protection ledger.
  assert(privateInternalApis.RetireProtectedEventHandler(localRegistrationA) == false)
  assert(protectedHandlerLedger('retire', localRegistrationA) == false)
  for rotation = 1, 150 do
    local laneName = 'wails:rotation:' .. tostring(rotation)
    internalRegisterNetEvent(laneName)
    local registration = internalAddEventHandler(laneName, function() end, true)
    assert(registration ~= nil)
    assert(privateInternalApis.RetireProtectedEventHandler(registration) == true)
    removeEventHandler(registration)
  end
  local compactedCount, compactedIntact = protectedHandlerLedger('count')
  assert(compactedIntact == true and compactedCount < 100)
  assert(privateInternalApis.protectedHandlerCount == compactedCount)
  for _ = 1, SWEEP_PHASES do advancePhase()
  ${protectedHandlerWatchdogBlock}
  end
  assert(eventHandlers['wails:local'].handlers[localRegistrationA.key] == expectedLocalA)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(handlerSealVm, to_luastring(handlerSealVector)),
  lua.LUA_OK,
  "protected handler seal vector must compile",
);
const handlerSealStatus = lua.lua_pcall(handlerSealVm, 0, 1, 0);
const handlerSealError = handlerSealStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(handlerSealVm, -1));
assert.equal(handlerSealStatus, lua.LUA_OK, `protected handler seal vector must run: ${handlerSealError}`);
assert.equal(lua.lua_toboolean(handlerSealVm, -1), true);
lua.lua_close(handlerSealVm);

// Execute the production queue repairer against the concrete poisoning shape that used to fill
// the eight slots with empty tables. Its IIFE-captured canonical root must win over both disposable
// aliases; malformed sparse entries are removed and the real report survives intact.
const detectionQueueVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(detectionQueueVm);
const detectionQueueVector = `
  local MAX_HEARTBEAT_TAMPER_REASON_LENGTH = 160
  local MAX_HEARTBEAT_DETECTION_TYPE_LENGTH = 48
  local MAX_HEARTBEAT_DETECTION_REASON_LENGTH = 96
  local MAX_PENDING_DETECTION_REPORTS = 8
  local pendingDetectionReports = {}
  local pendingDetectionReportSet = {}
  local sessionToken = 'server-token'
  local authoritativeServerEvent = true
  local function isAuthoritativeServerEvent() return authoritativeServerEvent end
  local securityThreadPulses = {
    heartbeat = 7,
    latchedHardTamperFinding = nil,
  }
  local latchedTamperFindings = {}
  local findings = {}
  local function reportTamper(context, key) findings[#findings + 1] = context .. ':' .. key end
  local Trusted = {
    type = type,
    pcall = pcall,
    next = next,
    tonumber = tonumber,
    tostring = tostring,
    rawget = rawget,
    rawset = rawset,
    math = { floor = math.floor, max = math.max },
    table = { remove = table.remove },
    string = { match = string.match, sub = string.sub, gsub = string.gsub },
    coroutine = { running = coroutine.running },
    WailsCoroutines = {},
    debug = { getmetatable = debug.getmetatable, setmetatable = debug.setmetatable },
  }
  Trusted.WailsCoroutines[coroutine.running()] = true
  ${heartbeatFieldSanitizerBlock}
  ${detectionQueueRepairBlock}

  local mutableLedgerScalars = {
    canonicalCount = true,
    canonicalCountMirror = true,
    canonicalSequence = true,
    canonicalSequenceMirror = true,
  }
  local stableUpvalues = {}
  for upvalueIndex = 1, 30 do
    local upvalueName, upvalueValue = debug.getupvalue(heartbeatTamperReason, upvalueIndex)
    if not upvalueName then break end
    if not mutableLedgerScalars[upvalueName] then
      stableUpvalues[upvalueIndex] = { name = upvalueName, value = upvalueValue }
    end
  end
  local function assertStableQueueClosure()
    for upvalueIndex, expected in pairs(stableUpvalues) do
      local upvalueName, upvalueValue = debug.getupvalue(heartbeatTamperReason, upvalueIndex)
      assert(upvalueName == expected.name and upvalueValue == expected.value)
    end
  end

  local reportId = heartbeatTamperReason('append', {
    detectionType = 'AntiTriggerClientEvent',
    reason = 'honeypot',
    createdHeartbeatTick = 5,
    configRevision = 9,
  })
  assert(reportId == '1')
  assertStableQueueClosure()
  assert(heartbeatTamperReason(true) == 1)
  local publicView = pendingDetectionReports[1]
  assert(publicView.detectionType == 'AntiTriggerClientEvent')

  -- Mutate both public aliases coherently. The private capsule must still restore the original
  -- report and the heartbeat witness must not be downgraded to a candidate-only type.
  publicView.detectionType = 'Teleport'
  publicView.reason = 'candidate'
  publicView.witness = '1,9,Teleport,candidate'
  pendingDetectionReportSet['1'] = publicView
  pendingDetectionReports.hidden = {}
  pendingDetectionReportSet.fake = {}
  assert(heartbeatTamperReason(true) == 1)
  assert(#pendingDetectionReports == 1)
  assert(pendingDetectionReports[1].detectionType == 'AntiTriggerClientEvent')
  assert(pendingDetectionReports[1].reason == 'honeypot')
  assert(pendingDetectionReports[1].witness == '1,9,AntiTriggerClientEvent,honeypot')
  assert(pendingDetectionReports.hidden == nil)
  assert(pendingDetectionReportSet['1'] == pendingDetectionReports[1])
  assert(pendingDetectionReportSet.fake == nil)
  assert(heartbeatTamperReason('witness', 7) == '1,9,AntiTriggerClientEvent,honeypot')
  assert(findings[1] == 'wails-private-state-leak:detection-report-queue')

  -- ACK/removal must not reset the private monotonic sequence. A second report gets id 2 even
  -- though no active canonical record remains from id 1.
  authoritativeServerEvent = false
  assert(heartbeatTamperReason('remove', { token = sessionToken, reportId = '1' }) == false)
  assert(heartbeatTamperReason(true) == 1)
  authoritativeServerEvent = true
  assert(heartbeatTamperReason('remove', { token = sessionToken, reportId = '1' }) == true)
  assertStableQueueClosure()
  assert(heartbeatTamperReason(true) == 0)
  local secondId = heartbeatTamperReason('append', {
    detectionType = 'NoClip',
    reason = 'candidate',
    createdHeartbeatTick = 7,
    configRevision = 9,
  })
  assert(secondId == '2')
  assertStableQueueClosure()
  assert(heartbeatTamperReason(true) == 1)

  -- A coherent max-value write used to pass the mirrored scalar check and silently disable every
  -- future enqueue. It must now create an authenticated hard-tamper finding instead.
  for upvalueIndex = 1, 40 do
    local upvalueName = debug.getupvalue(heartbeatTamperReason, upvalueIndex)
    if upvalueName == 'canonicalSequence' or upvalueName == 'canonicalSequenceMirror' then
      debug.setupvalue(heartbeatTamperReason, upvalueIndex, 1000000000000)
    end
  end
  local findingsBeforeSequencePoison = #findings
  assert(heartbeatTamperReason('append', {
    detectionType = 'AntiTriggerClientEvent',
    reason = 'sequence-poison',
    createdHeartbeatTick = 7,
    configRevision = 9,
  }) == nil)
  assert(#findings > findingsBeforeSequencePoison)
  assert(findings[#findings] == 'wails-private-state-leak:detection-report-sequence-exhausted')
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(detectionQueueVm, to_luastring(detectionQueueVector)),
  lua.LUA_OK,
  "detection queue poison vector must compile",
);
const detectionQueueStatus = lua.lua_pcall(detectionQueueVm, 0, 1, 0);
const detectionQueueError = detectionQueueStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(detectionQueueVm, -1));
assert.equal(detectionQueueStatus, lua.LUA_OK, `detection queue poison vector must run: ${detectionQueueError}`);
assert.equal(lua.lua_toboolean(detectionQueueVm, -1), true);
lua.lua_close(detectionQueueVm);

// The mandatory boot-window honeypot is a private one-slot capsule. Clearing an old compatibility
// field cannot erase it, repeated triggers stay bounded, and changing only one accounting scalar
// is detected even when that mutation makes the public "pending" result false.
const preReadyLatchBlock = blockBetween(
  client,
  "local setPreReadyMandatoryReport, takePreReadyMandatoryReport = (function()",
  "local waitForGameplayDetection, commitGameplayDetection = (function() LPH_ATTRIBUTES(PRESET(FAST))",
);
const preReadyLatchVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(preReadyLatchVm);
const preReadyLatchVector = `
  local authoritativeServerEvent = true
  local function isAuthoritativeServerEvent() return authoritativeServerEvent end
  local Trusted = {
    type = type,
    pcall = pcall,
    string = { sub = string.sub },
    coroutine = { running = coroutine.running },
    WailsCoroutines = {},
  }
  Trusted.WailsCoroutines[coroutine.running()] = true
  ${preReadyLatchBlock}

  local pending, reason, intact = takePreReadyMandatoryReport()
  assert(pending == false and reason == nil and intact == true)
  assert(setPreReadyMandatoryReport('first-honeypot') == true)
  for index = 1, 100 do
    assert(setPreReadyMandatoryReport('replacement-' .. tostring(index)) == true)
  end
  pending, reason, intact = takePreReadyMandatoryReport()
  assert(pending == true and reason == 'first-honeypot' and intact == true)

  assert(setPreReadyMandatoryReport('poisoned-window') == true)
  authoritativeServerEvent = false
  pending, reason, intact = takePreReadyMandatoryReport()
  assert(pending == true and reason == nil and intact == false)
  authoritativeServerEvent = true
  local issuedValue = nil
  local consumedIndex = nil
  for upvalueIndex = 1, 20 do
    local upvalueName, upvalueValue = debug.getupvalue(takePreReadyMandatoryReport, upvalueIndex)
    if upvalueName == 'issued' then issuedValue = upvalueValue end
    if upvalueName == 'consumed' then consumedIndex = upvalueIndex end
  end
  assert(type(issuedValue) == 'number' and type(consumedIndex) == 'number')
  debug.setupvalue(takePreReadyMandatoryReport, consumedIndex, issuedValue)
  pending, reason, intact = takePreReadyMandatoryReport()
  assert(pending == false and reason == nil and intact == false)
  for upvalueIndex = 1, 20 do
    local upvalueName, upvalueValue = debug.getupvalue(setPreReadyMandatoryReport, upvalueIndex)
    if upvalueName == nil then break end
    assert(upvalueValue ~= takePreReadyMandatoryReport)
  end
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(preReadyLatchVm, to_luastring(preReadyLatchVector)),
  lua.LUA_OK,
  "pre-ready mandatory report latch vector must compile",
);
const preReadyLatchStatus = lua.lua_pcall(preReadyLatchVm, 0, 1, 0);
const preReadyLatchError = preReadyLatchStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(preReadyLatchVm, -1));
assert.equal(preReadyLatchStatus, lua.LUA_OK,
  `pre-ready mandatory report latch vector must run: ${preReadyLatchError}`);
assert.equal(lua.lua_toboolean(preReadyLatchVm, -1), true);
lua.lua_close(preReadyLatchVm);

// The periodic legacy-local watchdog is only defense in depth. A same-VM attacker used to swap
// the live enabled/report target, perform an action, and restore it before the next 1.25-second
// pass. Execute the exact production wrappers and prove that each call repairs both a poisoned
// authority replica and the live target before consulting either function.
// The native-slot sweep is spread over four sub-ticks so a several-hundred-entry walk stops
// landing in a single frame. Splitting a security sweep is only acceptable if coverage is
// provably unchanged, so run the real cursor/budget algorithm in a Lua VM and assert that one
// full period visits every entry - including the sizes where the count does not divide evenly.
// The three high-frequency security blocks run under PRESET(FAST). JIT keeps them inside the VM and
// only relaxes its bytecode passes - none of them may ever become VM(NONE), which would
// lift them out of the VM entirely.
// `[\s\S]{0,80}?` tolerates the temporary DEBUG-THREADPRINT line. Tighten back to \s*\n\s* when
// that instrumentation is stripped.
// The `[\s\S]{0,N}?` gaps tolerate the temporary DEBUG-THREADPRINT and DEBUG-PROFILERSCOPE lines,
// which bracket the loop body on both sides of the wait.
// The integrity sweep is sliced across four sub-ticks like the native-slot sweep, so it waits for a
// quarter of WATCHDOG_SWEEP_PERIOD_MS and walks a quarter of each index-addressable list. A full pass
// still completes once per WATCHDOG_SWEEP_PERIOD_MS, which is what the exact partition asserted
// below guarantees (scripts/test-watchdog-cadence.mjs pins the period against the server's pulse
// stall window).
// Since 2026-10-02 the tick count is INTEGRITY_WINDOW_STEPS per 2s window (thirty-two 250ms ticks per
// period); test-watchdog-cadence.mjs pins the derivation.
assert.match(client, /local INTEGRITY_PHASES = INTEGRITY_WINDOW_STEPS\s*\n\s*\* Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ NATIVE_SLOT_GUARD_INTERVAL_MS\)\s*\n\s*local integrityInterval = Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ INTEGRITY_PHASES\)/);
assert.match(client, /threadRuntime\.create\(function\(\) LPH_ATTRIBUTES\(PRESET\(FAST\)\)[\s\S]{0,3200}?while true do[\s\S]{0,120}?\n\s*Trusted\.Citizen\.Wait\(integrityWait\)[\s\S]{0,480}?\n\s*local watchdogContextOk/);
// The two public-native walks delete entries while iterating, so they must stay on the original
// cadence rather than resume from a cursor that a removed key would invalidate.
// The two public-native walks are sliced by a key SNAPSHOT, not by a carried cursor. The second
// removes entries as it goes, and resuming a `next` cursor on a removed key is how a sweep starts
// silently skipping the rest of its own baseline - so the keys are recorded once on phase 0 and
// indexed by phase after that, because an array index cannot be invalidated by a later deletion.
assert.match(client, /if phase == 0 then\s*\n\s*publicBaselineKeyCount = 0\s*\n\s*for name in (?:Trusted\.next|sweepNext|tickNext), publicNativeBaseline do/);
assert.match(client, /for name in (?:Trusted\.next|sweepNext|tickNext), publicNativeBacking do/);
assert.match(client, /local baselineCount = publicBaselineKeyCount\s+local baselineFirst = baselineCount <= 0 and 1 or Trusted\.math\.floor\(baselineCount \* phase \/ INTEGRITY_PHASES\) \+ 1\s+local baselineLast = baselineCount <= 0 and 0 or Trusted\.math\.floor\(baselineCount \* \(phase \+ 1\) \/ INTEGRITY_PHASES\)/);
assert.match(client, /local backingCount = publicBackingKeyCount\s+local backingFirst = backingCount <= 0 and 1 or Trusted\.math\.floor\(backingCount \* phase \/ INTEGRITY_PHASES\) \+ 1\s+local backingLast = backingCount <= 0 and 0 or Trusted\.math\.floor\(backingCount \* \(phase \+ 1\) \/ INTEGRITY_PHASES\)/);

// ---------------------------------------------------------------------------
// The public-native walks, sliced by key snapshot, in a real Lua VM.
//
// This is the property the comment claims and the reason a cursor was refused: the second walk
// removes entries while it runs, so a `next` cursor resumed on a removed key silently abandons the
// rest of the baseline. An array index cannot be invalidated that way - but only if phase 0 is the
// sole writer and the phases partition the recorded count, which is what is checked here, with
// deletions happening mid-period exactly as they do in production.
// ---------------------------------------------------------------------------
{
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  const vector = `
    local INTEGRITY_PHASES = ${shippedWatchdogTicks.integrity}
    local function integritySlice(count, phase)
      if count <= 0 then return 1, 0 end
      return math.floor(count * phase / INTEGRITY_PHASES) + 1,
             math.floor(count * (phase + 1) / INTEGRITY_PHASES)
    end

    for _, size in ipairs({ 0, 1, 2, 3, 4, 5, 7, 16, 63, 122, 272, 519 }) do
      local backing = {}
      for i = 1, size do backing['native' .. i] = i end

      local keys, count = {}, 0
      local visits = {}
      -- Whatever is deleted, it is deleted DURING the period, after the snapshot was taken.
      local deleteAt = size > 4 and math.floor(size / 3) or 0

      for phase = 0, INTEGRITY_PHASES - 1 do
        if phase == 0 then
          count = 0
          for name in next, backing do count = count + 1; keys[count] = name end
        end
        local first, last = integritySlice(count, phase)
        for index = first, last do
          local name = keys[index]
          visits[name] = (visits[name] or 0) + 1
          -- Production removes an entry from the very table being walked, mid-period.
          if deleteAt > 0 and index == deleteAt then
            backing['native' .. size] = nil
          end
        end
      end

      -- Every key recorded by the snapshot is visited exactly once per completed period. That is
      -- the whole contract: the same coverage as the single unsliced walk, spread over four ticks.
      assert(count == size, 'snapshot recorded ' .. count .. ' of ' .. size)
      local seen = 0
      for index = 1, count do
        local name = keys[index]
        assert(visits[name] == 1,
          'size ' .. size .. ': ' .. name .. ' visited ' .. tostring(visits[name]) .. ' times')
        seen = seen + 1
      end
      assert(seen == size, 'size ' .. size .. ': covered ' .. seen)

      -- And no phase may exceed its share, or one sub-tick is still carrying the whole burst.
      local widest = 0
      for phase = 0, INTEGRITY_PHASES - 1 do
        local first, last = integritySlice(size, phase)
        local width = last - first + 1
        if width > widest then widest = width end
      end
      assert(widest <= math.ceil(size / INTEGRITY_PHASES),
        'size ' .. size .. ': widest slice ' .. widest .. ' is not a quarter')
    end
    return true
  `;
  assert.equal(
    lauxlib.luaL_loadstring(vm, to_luastring(vector)),
    lua.LUA_OK,
    "public-native walk slicing vector must compile",
  );
  assert.equal(lua.lua_pcall(vm, 0, 1, 0), lua.LUA_OK, "public-native walk slicing vector must run");
  assert.equal(lua.lua_toboolean(vm, -1), true);
  lua.lua_close(vm);
  console.log("public-native walk slicing (real Lua VM): PASS (12 sizes, deletions mid-period)");
}
// Only phase 0 may write the snapshots; a later phase rebuilding them mid-period would let a name
// be visited twice and another not at all.
assert.doesNotMatch(client, /publicBaselineKeys\[[^\]]+\] = name[\s\S]{0,200}?publicBaselineKeyCount = 0/);
// A name dropped from the baseline between snapshot and processing is absence, not tampering.
assert.match(client, /local expected = name ~= nil and (?:Trusted\.rawget|sweepRawget|tickRawget)\(publicNativeBaseline, name\) or nil/);
assert.match(client, /if expected ~= nil and (?:Trusted\.rawget|sweepRawget|tickRawget)\(publicNativeBacking, name\) ~= expected then/);
// The sliced loops must be index-addressed, so a list that changes length cannot leave a gap the
// way a carried `next` cursor would.
assert.match(client, /local dynamicCount = #PROTECTED_DYNAMIC_FUNCTION_NAMES\s+local dynamicFirst = dynamicCount <= 0 and 1 or Trusted\.math\.floor\(dynamicCount \* phase \/ INTEGRITY_PHASES\) \+ 1\s+local dynamicLast = dynamicCount <= 0 and 0 or Trusted\.math\.floor\(dynamicCount \* \(phase \+ 1\) \/ INTEGRITY_PHASES\)/);
assert.match(client, /local globalCount = #protectedGlobalFunctions\s+local globalFirst = globalCount <= 0 and 1 or Trusted\.math\.floor\(globalCount \* phase \/ INTEGRITY_PHASES\) \+ 1\s+local globalLast = globalCount <= 0 and 0 or Trusted\.math\.floor\(globalCount \* \(phase \+ 1\) \/ INTEGRITY_PHASES\)/);
assert.match(client, /local freezeCount = #DEEP_FREEZE_TABLE_NAMES\s+local freezeFirst = freezeCount <= 0 and 1 or Trusted\.math\.floor\(freezeCount \* phase \/ INTEGRITY_PHASES\) \+ 1\s+local freezeLast = freezeCount <= 0 and 0 or Trusted\.math\.floor\(freezeCount \* \(phase \+ 1\) \/ INTEGRITY_PHASES\)/);
assert.match(client, /local SWEEP_PHASES = SWEEP_WINDOW_STEPS\s*\n\s*\* Trusted\.math\.floor\(Trusted\.WATCHDOG_SWEEP_PERIOD_MS \/ NATIVE_SLOT_GUARD_INTERVAL_MS\)/);
assert.match(client, /(?:Trusted\.next|sweepNext|tickNext)\(wrappedNativeWrappers, sweepCursor\)/);
// The gate no longer returns: the sections it used to skip measured 0.028ms, 0.018ms, 0.110ms and
// 0.021ms against a record audit at 2.937ms, so only the audit was ever worth gating. It is sliced
// instead, and the cheap sections now run every sub-tick - four times as often, not less. The cache
// trim and tamper flush stay per-period so the outbound report cadence is unchanged.
assert.match(client, /local fullPeriod = sweepPhase >= SWEEP_PHASES\s*\n\s*if fullPeriod then sweepPhase = 0 end/);
assert.match(client, /if fullPeriod then\s*\n\s*if Trusted\.PROFILER_SCOPES then Trusted\.profilerScopeBegin\('nativeExec:caches'\)[\s\S]{0,260}?flushTamperReport\(\)/);
assert.doesNotMatch(client, /if sweepPhase < SWEEP_PHASES then return end/);
const sweepVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(sweepVm);
const sweepVector = `
  local function coversEveryEntry(entryCount)
    local slots = {}
    for index = 1, entryCount do slots['slot' .. index] = index end
    local SWEEP_PHASES = ${shippedWatchdogTicks.sweep}
    local budget = math.floor(entryCount / SWEEP_PHASES) + 1
    local cursor, seen = nil, {}
    for _ = 1, SWEEP_PHASES do
      local swept = 0
      while swept < budget do
        local name = next(slots, cursor)
        if name == nil then cursor = nil break end
        cursor = name
        seen[name] = (seen[name] or 0) + 1
        swept = swept + 1
      end
    end
    local visited = 0
    for name in pairs(slots) do
      if not seen[name] then return false, 'missed ' .. name end
      visited = visited + 1
    end
    return visited == entryCount
  end
  for _, size in ipairs({ 0, 1, 3, 4, 5, 92, 272, 401, 1000 }) do
    local ok, why = coversEveryEntry(size)
    if not ok then return false, tostring(size) .. ': ' .. tostring(why) end
  end
  return true, 'ok'
`;
assert.equal(
  lauxlib.luaL_loadstring(sweepVm, to_luastring(sweepVector)),
  lua.LUA_OK,
  "sliced native-slot sweep vector must compile",
);
assert.equal(lua.lua_pcall(sweepVm, 0, 2, 0), lua.LUA_OK, "sliced sweep vector must run");
assert.equal(
  lua.lua_toboolean(sweepVm, -2),
  true,
  `one sweep period must visit every slot: ${to_jsstring(lua.lua_tostring(sweepVm, -1))}`,
);
lua.lua_close(sweepVm);

// The protected-event record audit is sliced across the same four sub-ticks. Two properties have to
// hold for that to be a spread rather than a weakening: one period must still visit every record
// exactly once, and the cross-check - which deletes any scheduler/mirror handler no record accounts
// for - must never run against a partially filled accumulator.
const auditVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(auditVm);
const auditVector = `
  -- The shipped schedule: SWEEP_PHASES ticks per period, the record pass on the first AUDIT_SLICES, the
  -- cross-check on the rest against the set the last record tick froze. Nothing here is about
  -- speed - it is about the two things the split could break.
  local SWEEP_PHASES = ${shippedWatchdogTicks.sweep}
  local AUDIT_SLICES = math.floor(SWEEP_PHASES / 2)
  --
  --   Coverage: every record still audited exactly once per completed pass, and a pass still fits
  --   inside one period, or this is slower rather than merely spread.
  --
  --   Safety: the cross-check deletes scheduler and mirror handlers that no record accounts for,
  --   so it must never see a set that is incomplete OR stale. A ledger resize between the freeze
  --   and either cross-check half has to skip the cross-check rather than run on what it has.
  --
  -- Returns: completed passes, cross-checks that ran on an incomplete set, cross-checks that ran
  -- on a stale set, records covered other than exactly once, cross-check keys covered other than
  -- exactly once, and the longest run of ticks without a completed pass.
  local function runPeriod(recordCount, resizeAt, ticks)
    local auditCount, auditExpected = 0, nil
    local auditPending, auditPendingCount = nil, 0
    local frozenKeyCount = 0
    local seen, crossSeen = {}, {}
    local passes, incompleteCross, staleCross, badCoverage, badCross, sinceComplete, worstGap =
      0, 0, 0, 0, 0, 0, 0
    local liveCount = recordCount
    local sweepPhase, fullPeriod = 0, false

    for tick = 1, ticks do
      if resizeAt and tick == resizeAt then liveCount = liveCount + 3 end
      local protectedCount = liveCount
      sweepPhase = sweepPhase + 1
      fullPeriod = sweepPhase >= SWEEP_PHASES
      if fullPeriod then sweepPhase = 0 end
      local auditPhase = fullPeriod and (SWEEP_PHASES - 1) or (sweepPhase - 1)
      sinceComplete = sinceComplete + 1

      if auditPhase == 0 then
        auditExpected = {}
        auditCount = protectedCount
        seen = {}
      elseif auditExpected ~= nil and auditCount ~= protectedCount then
        auditExpected = nil
      end

      if auditPhase < AUDIT_SLICES and auditExpected ~= nil then
        local first = math.floor(protectedCount * auditPhase / AUDIT_SLICES) + 1
        local last = math.floor(protectedCount * (auditPhase + 1) / AUDIT_SLICES)
        for index = first, last do
          seen[index] = (seen[index] or 0) + 1
          auditExpected[index] = true
        end
      end

      if auditPhase == AUDIT_SLICES - 1 and auditExpected ~= nil and auditCount == protectedCount then
        -- Freeze. Everything the cross-check will act on is fixed right here.
        auditPending = auditExpected
        auditPendingCount = auditCount
        frozenKeyCount = 0
        for _ in pairs(auditPending) do frozenKeyCount = frozenKeyCount + 1 end
        crossSeen = {}
        passes = passes + 1
        if frozenKeyCount ~= protectedCount then incompleteCross = incompleteCross + 1 end
        for index = 1, protectedCount do
          if seen[index] ~= 1 then badCoverage = badCoverage + 1 end
        end
        if sinceComplete > worstGap then worstGap = sinceComplete end
        sinceComplete = 0
      end
      if auditPhase == AUDIT_SLICES - 1 then auditExpected = nil end

      -- What the cross-check would do with no staleness guard at all, next to what it does
      -- with one. The difference is the number of times the guard stopped a slice from
      -- deleting against a set the ledger has moved out from under.
      local wouldRun = auditPhase >= AUDIT_SLICES and auditPending ~= nil
      local crossCheckUsable = wouldRun and auditPendingCount == protectedCount
      if wouldRun and not crossCheckUsable then staleCross = staleCross + 1 end
      if crossCheckUsable then
        local slice = auditPhase - AUDIT_SLICES
        local first = math.floor(frozenKeyCount * slice / AUDIT_SLICES) + 1
        local last = math.floor(frozenKeyCount * (slice + 1) / AUDIT_SLICES)
        for index = first, last do crossSeen[index] = (crossSeen[index] or 0) + 1 end
        if auditPhase == SWEEP_PHASES - 1 then
          for index = 1, frozenKeyCount do
            if crossSeen[index] ~= 1 then badCross = badCross + 1 end
          end
        end
      end
      if auditPhase == SWEEP_PHASES - 1 then auditPending = nil end
    end
    return passes, incompleteCross, staleCross, badCoverage, badCross, worstGap
  end

  for _, size in ipairs({ 0, 1, 3, 4, 5, 27, 92, 271, 512 }) do
    local passes, incomplete, stale, bad, badCross, gap = runPeriod(size, nil, SWEEP_PHASES * 3)
    if incomplete ~= 0 then return false, 'cross-check on a partial set at size ' .. size end
    -- Nothing resizes here, so the guard must never be reached.
    if stale ~= 0 then return false, 'guard fired without a resize at size ' .. size end
    if bad ~= 0 then return false, bad .. ' records not audited exactly once at size ' .. size end
    if badCross ~= 0 then
      return false, badCross .. ' cross-check keys not visited exactly once at size ' .. size
    end
    if passes < 3 then return false, 'only ' .. passes .. ' passes completed at size ' .. size end
    -- A full pass must still fit inside one period, otherwise this is slower, not merely spread.
    if gap > SWEEP_PHASES then
      return false, 'a pass took ' .. gap .. ' sub-ticks at size ' .. size
    end
  end

  -- A ledger that changes size must restart the pass rather than mix two generations, and must
  -- never let a cross-check half run against the set frozen before the change.
  local guardFirings = 0
  for at = 1, SWEEP_PHASES * 2 do
    local passes, incomplete, stale, bad, badCross = runPeriod(27, at, SWEEP_PHASES * 4)
    if incomplete ~= 0 then return false, 'partial cross-check after resize at tick ' .. at end
    -- The opposite direction: a resize that lands between the freeze and a cross-check half
    -- MUST reach the guard. If it never did, this whole scenario is unreachable and the
    -- assertions above are vacuous.
    guardFirings = guardFirings + stale
    if bad ~= 0 then return false, bad .. ' records not audited exactly once after resize at ' .. at end
    if badCross ~= 0 then return false, badCross .. ' cross-check keys off after resize at ' .. at end
    if passes < 2 then return false, 'resize at ' .. at .. ' left only ' .. passes .. ' passes' end
  end
  -- The other direction, and the one that makes every assertion above non-vacuous: a resize
  -- landing between the freeze and a cross-check half MUST reach the guard. If it never does,
  -- the stale-set scenario is unreachable and nothing here tested it.
  if guardFirings == 0 then
    return false, 'the staleness guard never fired, so nothing above tested it'
  end
  return true, 'ok'
`;
assert.equal(
  lauxlib.luaL_loadstring(auditVm, to_luastring(auditVector)),
  lua.LUA_OK,
  "sliced record-audit vector must compile",
);
assert.equal(lua.lua_pcall(auditVm, 0, 2, 0), lua.LUA_OK, "sliced record-audit vector must run");
assert.equal(
  lua.lua_toboolean(auditVm, -2),
  true,
  `sliced record audit must cover a full period and never cross-check a partial set: ${to_jsstring(lua.lua_tostring(auditVm, -1))}`,
);
lua.lua_close(auditVm);

// integritySlice partitions 1..count across the four sub-ticks. It has to be an exact partition:
// a gap means the sweep silently stops watching some native names, and an overlap means it is
// simply doing the work twice. Derived from the phase rather than a carried cursor precisely so a
// list whose length changes cannot open a hole.
const sliceVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(sliceVm);
const sliceVector = `
  local INTEGRITY_PHASES = ${shippedWatchdogTicks.integrity}
  local function integritySlice(count, phase)
    if count <= 0 then return 1, 0 end
    local first = math.floor(count * phase / INTEGRITY_PHASES) + 1
    local last = math.floor(count * (phase + 1) / INTEGRITY_PHASES)
    return first, last
  end
  for _, count in ipairs({ 0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 17, 63, 64, 65, 122, 271, 272, 273, 512 }) do
    local seen = {}
    for phase = 0, INTEGRITY_PHASES - 1 do
      local first, last = integritySlice(count, phase)
      for index = first, last do seen[index] = (seen[index] or 0) + 1 end
    end
    for index = 1, count do
      if seen[index] ~= 1 then
        return false, 'count ' .. count .. ': index ' .. index .. ' visited ' .. tostring(seen[index])
      end
    end
    for index in pairs(seen) do
      if index < 1 or index > count then
        return false, 'count ' .. count .. ': out-of-range index ' .. index
      end
    end
  end
  return true, 'ok'
`;
assert.equal(
  lauxlib.luaL_loadstring(sliceVm, to_luastring(sliceVector)),
  lua.LUA_OK,
  "integrity slice vector must compile",
);
assert.equal(lua.lua_pcall(sliceVm, 0, 2, 0), lua.LUA_OK, "integrity slice vector must run");
assert.equal(
  lua.lua_toboolean(sliceVm, -2),
  true,
  `integrity slices must partition every list exactly: ${to_jsstring(lua.lua_tostring(sliceVm, -1))}`,
);
lua.lua_close(sliceVm);

const inlineLegacyAuthorityVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(inlineLegacyAuthorityVm);
const inlineLegacyAuthorityVector = `
  -- Luraph consumes the LPH_ macros at compile time; the extracted block still contains the call,
  -- so the harness needs the same passthrough shims an unobfuscated build defines.
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
  local findings = {}
  local scriptErrors = {}
  local function reportTamper(context, key)
    findings[#findings + 1] = context .. ':' .. tostring(key)
  end
  local function reportScriptError(context, value)
    scriptErrors[#scriptErrors + 1] = context .. ':' .. tostring(value)
  end
  local privateInternalApis = {}
  local trustedDebugReferenceBaseline = {}
  local nativeSnapshot = {}
  local threadRuntime = {}
  local securityThreadPulses = { gameplayWorkers = {
    nativeInvariant = { pulse = 0, committed = 0 },
    vanity = { pulse = 0, committed = 0 },
    legacyLocalGuard = { pulse = 0, committed = 0 },
    executorSampler = { pulse = 0, committed = 0 },
    legacyMain = { pulse = 0, committed = 0 },
    aimBot = { pulse = 0, committed = 0 },
    luaMenu = { pulse = 0, committed = 0 },
    noClipV1V15 = { pulse = 0, committed = 0 },
    noClipLegacy = { pulse = 0, committed = 0 },
    antiPlayerCrasher = { pulse = 0, committed = 0 },
    resourceLiveness = { pulse = 0, committed = 0 },
    freeCam = { pulse = 0, committed = 0 },
    internalCheat = { pulse = 0, committed = 0 },
  }, gameplayThread = 0 }
  local Trusted = {
    type = type,
    tostring = tostring,
    rawget = rawget,
    rawset = rawset,
    pcall = pcall,
    next = next,
    math = math,
    debug = { getinfo = debug.getinfo },
    coroutine = { running = coroutine.running },
    error = error,
    Citizen = { Wait = function() end },
    threadPrint = function() end,
    -- Temporary DEBUG-PROFILERSCOPE helpers the fence calls around the worker body.
    profilerScopeBegin = function() end,
    profilerScopeEnd = function() end,
  }
  ${gameplayCycleAuthorityBlock}

  local enabledCalls = 0
  local function originalEnabled(name)
    enabledCalls = enabledCalls + 1
    return name == 'Teleport'
  end
  local isDetectionEnabled = originalEnabled
  ${legacyEnabledAuthorityBlock}

  local banCalls = 0
  local function originalBan(name, reason)
    banCalls = banCalls + 1
    return name == 'Teleport' and reason == 'candidate'
  end
  local trustedBanPlayer = originalBan
  ${legacyReportAuthorityBlock}

  local suite = {
    states = {},
    menuTextures = {},
    vmenuTextures = {},
    afkTasks = {},
    standardWeaponNames = {},
    standardWeaponDamages = {},
    weaponComponentNames = {},
    extraPickupNames = {},
  }
  local nativeCalls = 0
  local function native(name) nativeCalls = nativeCalls + 1; return name end
  local function hasGrant() return false end
  local function confirm() return false end
  local function resetRuntimeState() end
  local function syncLegacyPolicyRevision() return false end
  local function pedGenerationState() return 1, false, true end
  local function teleportContinuityState() return false, nil, nil, nil, nil, true end
  local function spoofedBulletChallengeState() return 0, 0, 0, true end
  local spoofedBulletChallengeMutation = function() end
  local function weaponInventoryBaselineLatch() return false, true end
  local strikeLedgerMutation = function() end
  local function strikeLedger() return true, true end
  local allowedWeaponsMutation = function() end
  local function allowedWeaponsAuthority() return false, true end
  local function allowedWeaponsBatch() return true, true end
  local textureBaselineMutation = function() end
  local function textureBaselineAuthority() return false, true end
  local function normalizedWeaponHash(value) return value end
  local function buildWeaponCatalog() return {} end
  local function stateBagPayloadExceedsBounds() return false end
  local function hasAuthorizedLegacyDevtoolsBrowser() return false end
  local function togglePickupForPlayer() end
  local function deleteVehicle() end
  local function markEntityAsMission() end
  local function removeWeaponFromPed() end
  local function clearLastWeaponDamage() end
  local function setWeaponDamageModifier() end
  local function detachAndDeleteEntity() end
  ${legacyLocalGuardTableBlock}
  ${legacyExtendedCallerFenceBlock}

  local function poisonUpvalue(fn, wantedName, replacement)
    for upvalueIndex = 1, 30 do
      local upvalueName = debug.getupvalue(fn, upvalueIndex)
      if upvalueName == wantedName then
        debug.setupvalue(fn, upvalueIndex, replacement)
        return true
      end
      if upvalueName == nil then break end
    end
    return false
  end
  local function registerWorker(name, fn)
    local runningThread = coroutine.running()
    assert(threadRuntime.registerGameplayWorkerOwner('declare', name, nil, fn) == true)
    assert(threadRuntime.registerGameplayWorkerOwner('bind', name, runningThread, fn) == true)
  end

  -- Production declares the complete fixed roster synchronously before any scheduled callback can
  -- resume. Mirror that ordering here so the canonical quorum, rather than a partial test roster,
  -- is what every worker commit evaluates.
  local function enabledWorker()
    if waitForGameplayDetection('legacyMain', 1) ~= true then return false end
    local result = enabled('Teleport')
    commitGameplayDetection('legacyMain', true)
    return result
  end
  local function reportWorker()
    if waitForGameplayDetection('luaMenu', 1) ~= true then return false end
    local result = report('Teleport', 'candidate')
    commitGameplayDetection('luaMenu', true)
    return result
  end
  local function directEnabledWorker()
    if waitForGameplayDetection('nativeInvariant', 1) ~= true then return false end
    local result = isDetectionEnabled('Teleport')
    commitGameplayDetection('nativeInvariant', true)
    return result
  end
  local function directBanWorker()
    if waitForGameplayDetection('noClipV1V15', 1) ~= true then return false end
    local result = trustedBanPlayer('Teleport', 'candidate')
    commitGameplayDetection('noClipV1V15', true)
    return result
  end
  local function nativeWorker()
    if waitForGameplayDetection('resourceLiveness', 1) ~= true then return nil end
    local result = native('PlayerPedId')
    commitGameplayDetection('resourceLiveness', true)
    return result
  end
  local originalWaitBoundary = waitForGameplayDetection
  local originalEnabledWrapper = enabled
  local function twoCellWorker()
    waitForGameplayDetection('aimBot', 1)
    local result = enabled('Teleport')
    commitGameplayDetection('aimBot', true)
    return result
  end
  local function passiveWorker(name)
    return function()
      waitForGameplayDetection(name, 1)
      commitGameplayDetection(name, true)
    end
  end
  registerWorker('nativeInvariant', directEnabledWorker)
  registerWorker('vanity', passiveWorker('vanity'))
  registerWorker('legacyLocalGuard', passiveWorker('legacyLocalGuard'))
  registerWorker('executorSampler', passiveWorker('executorSampler'))
  registerWorker('legacyMain', enabledWorker)
  registerWorker('aimBot', twoCellWorker)
  registerWorker('luaMenu', reportWorker)
  registerWorker('noClipV1V15', directBanWorker)
  registerWorker('noClipLegacy', passiveWorker('noClipLegacy'))
  registerWorker('antiPlayerCrasher', passiveWorker('antiPlayerCrasher'))
  registerWorker('resourceLiveness', nativeWorker)
  registerWorker('freeCam', passiveWorker('freeCam'))
  registerWorker('internalCheat', passiveWorker('internalCheat'))

  assert(enabled('Teleport') == true and enabledCalls == 1)
  assert(poisonUpvalue(enabled, 'authorityA', function() return false end))
  assert(enabled('Teleport') == true and enabledCalls == 2)
  assert(findings[#findings] == 'wails-private-state-leak:enabled-inline-authority')
  assert(poisonUpvalue(enabled, 'isDetectionEnabled', function() return false end))
  assert(enabled('Teleport') == true and enabledCalls == 3)
  assert(isDetectionEnabled == originalEnabled)
  assert(findings[#findings] == 'wails-private-state-leak:enabled-inline-local')

  assert(report('Teleport', 'candidate') == true and banCalls == 1)
  assert(poisonUpvalue(report, 'authorityA', function() return false end))
  assert(report('Teleport', 'candidate') == true and banCalls == 2)
  assert(findings[#findings] == 'wails-private-state-leak:report-inline-authority')
  assert(poisonUpvalue(report, 'trustedBanPlayer', function() return false end))
  assert(report('Teleport', 'candidate') == true and banCalls == 3)
  assert(trustedBanPlayer == originalBan)
  assert(findings[#findings] == 'wails-private-state-leak:report-inline-local')

  -- Thread identity is the authority of the cycle fence: a fence entry from any coroutine other
  -- than the one bound to that worker is rejected and named. The former same-coroutine
  -- caller-identity comparison is deliberately gone - debug.getinfo(2) cannot see past a
  -- virtualizing obfuscator's dispatch frame, so on a real build it could only ever fail closed and
  -- reject every legitimate worker (Luraph v15, 2026-08-29).
  local foreignThreadWaitOk = true
  local foreignThread = coroutine.create(function()
    foreignThreadWaitOk = pcall(waitForGameplayDetection, 'legacyMain', 1)
  end)
  local foreignResumeOk = coroutine.resume(foreignThread)
  assert(foreignResumeOk == true)
  assert(foreignThreadWaitOk == false)
  assert(findings[#findings] == 'wails-private-state-leak:gameplay-cycle-witness:legacyMain')

  -- Replacing the public compatibility mirror with a one-worker subset cannot shrink the private
  -- thirteen-worker quorum. One genuine worker republishes its own entry but cannot advance
  -- aggregate liveness until every canonical worker has completed a cycle.
  local aggregateBeforeRosterSwap = securityThreadPulses.gameplayThread
  securityThreadPulses.gameplayWorkers = { legacyMain = { pulse = 999, committed = 0 } }
  assert(enabledWorker() == true)
  assert(securityThreadPulses.gameplayThread == aggregateBeforeRosterSwap)
  assert(securityThreadPulses.gameplayWorkers.legacyMain.pulse ~= 999)

  -- Poison the cells held by real worker-shaped callers. The post-yield fence sees the swapped cell
  -- before the worker reaches the call (the TOCTOU path a periodic watchdog cannot observe), names
  -- it, and fails the crossing. Detect, never repair (owner decision 2026-10-01): the swap is still
  -- there afterwards, and the finding is what ends the session. Each case restores the cell itself
  -- so the next one starts clean.
  local function cellOf(fn, wantedName)
    for upvalueIndex = 1, 30 do
      local upvalueName, upvalueValue = debug.getupvalue(fn, upvalueIndex)
      if upvalueName == wantedName then return upvalueValue end
      if upvalueName == nil then break end
    end
    error('missing cell ' .. wantedName)
  end
  local fenceFailures = 0
  local function expectDetected(worker, cellName, forged, expectedFinding)
    local original = cellOf(worker, cellName)
    assert(poisonUpvalue(worker, cellName, forged))
    local findingsBefore = #findings
    assert(pcall(worker) == false, cellName .. ': the crossing must fail')
    local named = false
    for index = findingsBefore + 1, #findings do
      if findings[index] == 'wails-private-state-leak:' .. expectedFinding then named = true end
    end
    assert(named, cellName .. ': expected finding ' .. expectedFinding)
    assert(cellOf(worker, cellName) == forged, cellName .. ': detect, never repair')
    fenceFailures = fenceFailures + 1
    assert(poisonUpvalue(worker, cellName, original))
  end
  expectDetected(enabledWorker, 'enabled', function() return false end, 'legacy-caller-local:enabled')
  assert(enabledWorker() == true)
  expectDetected(reportWorker, 'report', function() return false end, 'legacy-caller-local:report')
  assert(reportWorker() == true)
  -- The separate native-invariant/AimBot/NoClip workers call these two lower-level cells directly;
  -- the fence compares them as well.
  expectDetected(directEnabledWorker, 'isDetectionEnabled', function() return false end, 'enabled-inline-local')
  assert(directEnabledWorker() == true)
  expectDetected(directBanWorker, 'trustedBanPlayer', function() return false end, 'report-inline-local')
  assert(directBanWorker() == true)
  expectDetected(nativeWorker, 'native', function() return 0 end, 'legacy-caller-local:native')
  assert(nativeWorker() == 'PlayerPedId')

  -- Skip the post-yield boundary itself and swap the decision wrapper for one call. The wrapper
  -- around the genuine wait still runs the genuine fence while its own cell is the forged one, so
  -- the swap is named before the body ever runs.
  local function selfRestoringWait(...)
    local result = originalWaitBoundary(...)
    waitForGameplayDetection = originalWaitBoundary
    enabled = function(...)
      enabled = originalEnabledWrapper
      return false
    end
    return result
  end
  expectDetected(twoCellWorker, 'waitForGameplayDetection', selfRestoringWait,
    'legacy-caller-local:waitForGameplayDetection')
  assert(waitForGameplayDetection == originalWaitBoundary)
  assert(enabled == originalEnabledWrapper)
  assert(enabled('Teleport') == true)

  -- Direct, replayed and cross-worker commits cannot manufacture liveness without a matching
  -- ticket from the predeclared callback/coroutine.
  -- (The mirror was replaced above; an entry is only republished by its own worker's commit.)
  local function vanityMirrorPulse()
    local entry = securityThreadPulses.gameplayWorkers.vanity
    return entry and entry.pulse
  end
  local vanityPulse = vanityMirrorPulse()
  local directCommitOk = pcall(commitGameplayDetection, 'vanity', true)
  assert(directCommitOk == false)
  assert(vanityMirrorPulse() == vanityPulse)
  local replayCommitOk = pcall(commitGameplayDetection, 'resourceLiveness', true)
  assert(replayCommitOk == false)
  -- The only script errors are the failed fence crossings above, one per poisoned cell.
  assert(#scriptErrors == fenceFailures, #scriptErrors .. ' vs ' .. fenceFailures)
  for _, label in ipairs(scriptErrors) do
    assert(label:find('legacy-authority-fence:', 1, true) == 1, label)
  end
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(inlineLegacyAuthorityVm, to_luastring(inlineLegacyAuthorityVector)),
  lua.LUA_OK,
  "inline legacy authority vector must compile",
);
const inlineLegacyAuthorityStatus = lua.lua_pcall(inlineLegacyAuthorityVm, 0, 1, 0);
const inlineLegacyAuthorityError = inlineLegacyAuthorityStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(inlineLegacyAuthorityVm, -1));
assert.equal(
  inlineLegacyAuthorityStatus,
  lua.LUA_OK,
  `inline legacy authority vector must run: ${inlineLegacyAuthorityError}`,
);
assert.equal(lua.lua_toboolean(inlineLegacyAuthorityVm, -1), true);
lua.lua_close(inlineLegacyAuthorityVm);

// Run the exact InfiniteAmmo sample-state block with deliberately slow shots across the 32-bit
// game-timer wrap. Normal decreasing ammo stays clean; three unchanged samples can no longer evade
// the detector merely by spacing shots more than 500ms apart.
const ammoEvidenceVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(ammoEvidenceVm);
const ammoEvidenceVector = `
  local ammoHeld = false
  local Trusted = { tostring = tostring, installedAmmoHeld = function() return ammoHeld end }
  local suite = { states = {
    weaponAmmo = {}, lastShotAt = 0, lastShotPed = 0,
    lastShotWeapon = 0, lastShotAmmo = -1, lastShotClip = -1,
  } }
  local reports = {}
  local function enabled(name) return name == 'InfiniteAmmo' end
  local function report(name, reason) reports[#reports + 1] = name .. ':' .. reason end
  local weapon, ped, validAmmoSample = 17, 42, true
  local function sample(shotAt, ammo, clip)
    ${legacyAmmoEvidenceBlock}
  end

  sample(4294967000, 12, 6)
  sample(300, 11, 5)
  sample(900, 10, 4)
  assert(#reports == 0)

  suite.states.weaponAmmo = {}
  sample(4294967000, 12, 6)
  sample(300, 12, 6)
  sample(900, 12, 6)
  assert(#reports == 1)
  assert(string.find(reports[1], 'infinite ammo (V', 1, true) ~= nil)

  -- Infinite ammo a managed script switched on for this ped and weapon is not evidence.
  reports = {}
  ammoHeld = true
  suite.states.weaponAmmo = {}
  sample(4294967000, 12, 6)
  sample(300, 12, 6)
  sample(900, 12, 6)
  sample(1500, 12, 6)
  assert(#reports == 0)
  return true
`;
assert.equal(
  lauxlib.luaL_loadstring(ammoEvidenceVm, to_luastring(ammoEvidenceVector)),
  lua.LUA_OK,
  "slow InfiniteAmmo vector must compile",
);
const ammoEvidenceStatus = lua.lua_pcall(ammoEvidenceVm, 0, 1, 0);
const ammoEvidenceError = ammoEvidenceStatus === lua.LUA_OK
  ? ""
  : to_jsstring(lua.lua_tostring(ammoEvidenceVm, -1));
assert.equal(ammoEvidenceStatus, lua.LUA_OK, `slow InfiniteAmmo vector must run: ${ammoEvidenceError}`);
assert.equal(lua.lua_toboolean(ammoEvidenceVm, -1), true);
lua.lua_close(ammoEvidenceVm);

// Execute the exact production hook capability gate with stock Cfx's intentionally restricted
// debug surface. Missing gethook/sethook must be neutral and must not create a tamper latch.
const stockCfxDebugVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(stockCfxDebugVm);
const stockCfxDebugVector = `
  local findings = {}
  local reportTamper = function(context, key)
    findings[#findings + 1] = context .. ":" .. key
  end
  local Trusted = {
    type = type,
    pcall = pcall,
    debug = {
      gethook = nil,
      sethook = nil,
    },
  }
  ${clearCurrentDebugHookBlock}
  return clearCurrentDebugHook("stock-cfx"), #findings
`;
assert.equal(
  lauxlib.luaL_loadstring(stockCfxDebugVm, to_luastring(stockCfxDebugVector)),
  lua.LUA_OK,
  "stock-Cfx restricted-debug vector must compile",
);
assert.equal(
  lua.lua_pcall(stockCfxDebugVm, 0, 2, 0),
  lua.LUA_OK,
  "stock-Cfx restricted-debug vector must run",
);
assert.equal(lua.lua_toboolean(stockCfxDebugVm, -2), true);
assert.equal(lua.lua_tointeger(stockCfxDebugVm, -1), 0);
lua.lua_close(stockCfxDebugVm);

// Execute the exact server classifier: allowlisted post-baseline mutation is hard evidence, while
// unknown/runtime/cross-check metadata remains reconnect-only by default.
const tamperClassifierVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(tamperClassifierVm);
const tamperClassifierVector = `
  local WailsSessionSecurityPrivate = {}
  ${clientTamperPolicyBlock}
  local hard, evidence =
    WailsSessionSecurityPrivate.classifyClientTamperSummary("global-environment-slot:_G")
  local soft = WailsSessionSecurityPrivate.classifyClientTamperSummary(
    "native-cross-check-confirmed:GetEntityHealth"
  )
  local debugIdentity =
    WailsSessionSecurityPrivate.classifyClientTamperSummary("debug-private-reference:identity")
  local debugMetadata =
    WailsSessionSecurityPrivate.classifyClientTamperSummary("debug-private-reference:getinfo-semantics")
  local unknown = WailsSessionSecurityPrivate.classifyClientTamperSummary("future-runtime-code:value")
  return hard, evidence, soft, debugIdentity, debugMetadata, unknown
`;
assert.equal(
  lauxlib.luaL_loadstring(tamperClassifierVm, to_luastring(tamperClassifierVector)),
  lua.LUA_OK,
  "client-tamper classifier vector must compile",
);
assert.equal(
  lua.lua_pcall(tamperClassifierVm, 0, 6, 0),
  lua.LUA_OK,
  "client-tamper classifier vector must run",
);
assert.equal(lua.lua_toboolean(tamperClassifierVm, -6), true);
assert.equal(to_jsstring(lua.lua_tostring(tamperClassifierVm, -5)), "global-environment-slot:_G");
assert.equal(lua.lua_toboolean(tamperClassifierVm, -4), false);
assert.equal(lua.lua_toboolean(tamperClassifierVm, -3), true);
assert.equal(lua.lua_toboolean(tamperClassifierVm, -2), false);
assert.equal(lua.lua_toboolean(tamperClassifierVm, -1), false);
lua.lua_close(tamperClassifierVm);

// The legacy port has one shared, reviewable catalog. Keep every UI item unique and defaulted.
// Implemented entries must retain a resource reference so a later Panel-only rename cannot
// silently de-arm a client/server check. Explicit placeholders stay visible for a future rewrite
// but must have no old runtime implementation.
const detectionGroupsBlock = blockBetween(
  sharedTypes,
  "export const DETECTION_GROUPS = [",
  "export const BETA_DETECTION_TYPES",
);
const legacyDetectionItems = [...detectionGroupsBlock.matchAll(/items:\s*\[([\s\S]*?)\]/g)]
  .flatMap((match) => [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]));
// 143 since AntiNoClipDescent was removed (2026-10-02), 144 with AntiChangeOutfit (2026-10-05),
// 146 with AntiHeadingNoClip and AntiNoGround (2026-10-07), 139 after seven switches were folded into
// NoClip (AntiFrozenNoClip, AntiMovementStateAbuse, AntiSlowNoClip, AntiHeadingNoClip, AntiNoGround) and
// AntiFreeCam (AntiFreeCamInput, AntiFreeCamLookAway) the same day, 140 with AntiResourceHijack (2026-10-08),
// 141 with AntiVehicleExplode (2026-10-08), 142 with AntiLoadInjection (2026-12-02), 143 with SilentAimV2.
assert.equal(legacyDetectionItems.length, 143, "legacy/current detection catalog unexpectedly changed");
assert.equal(new Set(legacyDetectionItems).size, legacyDetectionItems.length, "duplicate detection catalog item");
const defaultDetectionBlock = blockBetween(
  sharedTypes,
  "export const DEFAULT_LICENSE_CONFIGURATION",
  "/** Non-detection server settings",
);
assert.match(defaultDetectionBlock, /NoClip:\s*false,/);
assert.match(defaultDetectionBlock, /AntiSoloSession:\s*false,/);
assert.match(defaultDetectionBlock, /AntiVehicleModifications:\s*false,/);
assert.match(databaseSchema, /\\"NoClip\\":false/);
assert.match(databaseSchema, /\\"AntiSoloSession\\":false/);
assert.match(antiSoloSessionMigration, /ALTER TABLE "licenses"/);
assert.match(antiSoloSessionMigration, /UPDATE "licenses"/);
assert.doesNotMatch(antiSoloSessionMigration, /"License"/);
assert.match(antiSoloSessionMigration, /jsonb_set\([\s\S]*'\{AntiSoloSession\}'[\s\S]*'false'::jsonb/);
assert.match(antiSoloSessionMigration, /"policyRevision" = "policyRevision" \+ 1/);
assert.match(antiSoloSessionMigration, /"updatedAt" = CURRENT_TIMESTAMP/);
assert.match(disableNoClipMigration, /jsonb_set\([\s\S]*'\{NoClip\}'[\s\S]*'false'::jsonb/);
assert.match(disableNoClipMigration, /"policyRevision" = "policyRevision" \+ 1/);
assert.match(disableNoClipMigration, /"updatedAt" = CURRENT_TIMESTAMP/);
// Catalog keys the current resource has no lane for: they stay so fleet resources that still ship the lane
// keep receiving them (Rule No. 4), and the resource must not quietly grow a reference back.
const catalogKeysWithoutResourceLane = new Set(["AntiNativeSpoof"]);
// A second script runtime in the Wails manifest (V8) is ticked every frame even when idle: about 32 us a
// frame, 4.5 ms/s at 140 FPS, on every client of every license.
assert.match(manifest, /client_scripts \{\s*'stuff\/client\/client\.lua',?\s*\}/, "Wails must ship client.lua as its only client script");
for (const item of legacyDetectionItems) {
  const escaped = item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(
    defaultDetectionBlock,
    new RegExp(`(?:^|\\n)\\s*(?:${escaped}|"${escaped}"):\\s*(?:true|false),`, "m"),
    `missing default for detection catalog item: ${item}`,
  );
  const hasRuntimeReference = client.includes(`'${item}'`) || client.includes(`"${item}"`)
    || server.includes(`'${item}'`) || server.includes(`"${item}"`);
  if (catalogKeysWithoutResourceLane.has(item)) {
    assert.equal(hasRuntimeReference, false, `the resource references ${item} again, which has no lane here since 2026-10-22`);
  } else {
    assert.equal(hasRuntimeReference, true, `missing client/server implementation reference for detection catalog item: ${item}`);
  }
  assert.ok(configurationPage.includes(`"${item}"`), `missing editable Panel control for detection: ${item}`);
}
for (const category of ["Player", "Weapons", "Vehicles", "Peds", "Objects", "Explosions", "Attacks", "Executors", "Settings"]) {
  assert.ok(configurationPage.includes(`value: "${category}"`), `missing configuration tab: ${category}`);
}
const legacyPolicyDefaultBlock = blockBetween(
  legacyPolicyTypes,
  "export const DEFAULT_LEGACY_DETECTION_POLICY",
  "export const LEGACY_POLICY_GROUPS",
);
for (const match of legacyPolicyDefaultBlock.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]+):/gm)) {
  if (match[1] === "IgnoredExecutionPatterns") continue;
  assert.ok(configurationPage.includes(`"${match[1]}"`), `missing editable Panel legacy policy field: ${match[1]}`);
}
const nonConfigurableProtectionKeys = [
  "AntiCheatTamper",
  "AntiVanity",
  "AntiUnisolatedInjection",
  "AntiTriggerServerEvent",
  "AntiTriggerClientEvent",
  "AntiSpoofer",
];
const configurationSectionsBlock = blockBetween(
  configurationPage,
  "const CONFIGURATION_SECTIONS",
  "const CONFIGURATION_CATEGORY_ICONS",
);
function configurationSectionDetections(category, title) {
  const section = configurationSectionsBlock.match(
    new RegExp(`category: "${category}",\\s*title: "${title}",[\\s\\S]*?detections: \\[([\\s\\S]*?)\\]`),
  );
  assert.ok(section, `missing configuration section: ${category} > ${title}`);
  return section[1];
}
// Since d59532a6 the switches are grouped by topic, not by how they work.
assert.match(
  configurationSectionDetections("Player", "Appearance & Session"),
  /"AntiSoloSession"/,
  "Anti-Solo Session belongs to Player > Appearance & Session",
);
assert.match(
  configurationSectionDetections("Executors", "Executors Detections"),
  /"AntiInputBox"/,
  "Anti-Input Box belongs to Executors > Executors Detections",
);
assert.match(configurationPage, /AntiSoloSession:\s*"Anti-Solo Session"/);
assert.match(
  configurationSectionDetections("Vehicles", "Vehicle Cheats"),
  /"AntiVehicleModifications", "AntiTeleportInVehicle",/,
  "Anti-Vehicle Modifications must lead Vehicles > Vehicle Cheats, next to Anti-Teleport in Vehicle",
);
assert.match(configurationPage, /AntiVehicleModifications:\s*"Anti-Vehicle Modifications"/);
for (const protectionKey of nonConfigurableProtectionKeys) {
  assert.doesNotMatch(defaultDetectionBlock, new RegExp(`${protectionKey}:`));
  assert.doesNotMatch(detectionGroupsBlock, new RegExp(`"${protectionKey}"`));
  assert.doesNotMatch(configurationSectionsBlock, new RegExp(`"${protectionKey}"`));
}
assert.doesNotMatch(sharedTypes, /DisableBypassesForAdmins/);
assert.doesNotMatch(configurationPage, /DisableBypassesForAdmins/);
assert.doesNotMatch(sharedTypes, /SecurityCoverageAcknowledgedFingerprint/);
assert.doesNotMatch(configurationPage, /SecurityCoverageAcknowledgedFingerprint|Installer coverage needs review/);
assert.doesNotMatch(server, /coverage-unacknowledged|isSharedCoverageAcknowledgedForCriticalEvents/);
assert.match(
  nodeTransport,
  /ROLLING_RUNTIME_SETTING_KEYS[\s\S]*'DisableBypassesForAdmins'[\s\S]*typeof value\.DisableBypassesForAdmins === 'boolean'/,
);
assert.doesNotMatch(nodeTransport, /SecurityCoverageAcknowledgedFingerprint/);
assert.match(
  server,
  /elseif key == 'DisableBypassesForAdmins' then[\s\S]*if type\(value\) ~= 'boolean' then return nil end/,
);
assert.match(
  legacyEnabledAuthorityBlock,
  /local enabled = \(function\(authorityA, authorityB, authorityC, authorityD, authorityE\)[\s\S]*return candidate\(name\)/,
);
assert.match(server, /local function enabled\(name\)[\s\S]*authConfigurationReady[\s\S]*detectionConfig\[name\] == true/);
assert.doesNotMatch(client, /LegacyDetectionSuite/);
assert.doesNotMatch(server, /LegacyDetectionSuite|MASTER_TOGGLE/);
assert.doesNotMatch(sharedTypes, /LegacyDetectionSuite/);
assert.doesNotMatch(configurationPage, /LegacyDetectionSuite/);
assert.doesNotMatch(configurationSectionsBlock, /IgnoredExecutionPatterns/);
assert.doesNotMatch(legacyPolicyTypes, /LegacyDetectionSuite/);
assert.match(client, /key ~= 'AntiCheatTamper'[\s\S]*key ~= 'AntiVanity'[\s\S]*key ~= 'AntiSpoofer'/);
assert.match(client, /waitForGameplayDetection\('vanity', trustedSessionState\.sessionAdmittedAt == 0 and 1000 or 5000\)[\s\S]*trustedBanPlayer\('AntiVanity', 'Player tried to use vanity \(V\d+\)'\)/);
assert.doesNotMatch(client, /enabled\('AntiVanity'\)/);
assert.match(server, /key ~= 'AntiCheatTamper'[\s\S]*key ~= 'AntiVanity'[\s\S]*key ~= 'AntiSpoofer'/);
assert.doesNotMatch(client, /clean\.AntiVanity\s*=/);
assert.doesNotMatch(server, /cleanConfig\.AntiVanity\s*=/);
assert.match(
  server,
  /alwaysOnClientReportTypes = \{[\s\S]*AntiVanity = true,[\s\S]*AntiTriggerClientEvent = true,/,
);
assert.match(
  server,
  /function WailsSessionSecurityPrivate\.isAlwaysOnClientReport\(detectionType\)[\s\S]*alwaysOnClientReportTypes\[detectionType\] == true/,
);
assert.equal(
  (server.match(/local alwaysOnReport = WailsSessionSecurityPrivate\.isAlwaysOnClientReport\(detectionType\)/g) ?? []).length,
  2,
  "both report lanes must share the AntiVanity/AntiTriggerClientEvent always-on policy",
);
assert.match(server, /not alwaysOnReport and reportConfig\[detectionType\] ~= true/);

// The predecessor NoClip family is additive: the existing V1-V15 worker remains first and the
// separately toggle-gated legacy worker follows it. It must never replace or wrap the current block.
const currentNoClipWorker = noclipStartIndex;
const legacyNoClipWorker = client.indexOf(";(function()\n    local legacyNc = {");
assert.ok(currentNoClipWorker >= 0, "current V1-V15 NoClip worker missing");
assert.ok(legacyNoClipWorker > currentNoClipWorker, "legacy NoClip worker must follow current V1-V15");
assert.match(client.slice(legacyNoClipWorker), /return isDetectionEnabled\('NoClip'\)/);

// These predecessor names are intentionally not optional gameplay toggles: their stronger rewrite
// replacements are mandatory trust-boundary controls. AntiDeleteVehicles is excluded because its
// only predecessor handler was commented out and therefore never an active detection.
assert.match(client, /local function validateNativeCallStack\(/); // AntiUnisolatedInjection
assert.match(client, /isAuthoritativeServerEvent = function\(/); // AntiTriggerServerEvent
assert.match(server, /local function guardInternalEvent\(/); // AntiTriggerClientEvent/server internals
assert.match(ingressHandlers, /clientMatchCount >= 2/); // AntiSpoofer client-fingerprint corroboration
assert.match(server, /BLOCKED BAN EVASION/); // AntiSpoofer enforcement

// ---------------------------------------------------------------------------
// Seeded model allowlists and the memoized policy hash sets.
//
// The seed exists because an owner enabling an allowlist should not have to enumerate another
// script's props by hand; the memoization exists because the previous lookup hashed every entry on
// every call, and shipping 212 default blacklisted objects would have made that hundreds of native
// calls per entity creation.
// ---------------------------------------------------------------------------
const policyHashSetSource = blockBetween(
  server,
  "local policyHashSetCache = { policy = nil, resourceGeneration = nil, sets = {} }",
  "local function ban(src, detectionType, reason)",
);
// The seed is resource-side on purpose: two of its sets exceed the 512-entry wire cap on their own,
// so they could never travel inside an authenticated policy snapshot.
const seedSource = blockBetween(
  server,
  "local RESOURCE_MODEL_ALLOWLIST_SEED = {",
  "local policyHashSetCache",
);
const seedSets = [...seedSource.matchAll(/\['([\w\-.]+)'\] = \{([\s\S]*?)\n            \},/g)]
  .map(([, resource, body]) => [resource, (body.match(/'[^']+'/g) ?? []).length]);
assert.ok(seedSets.length >= 10, "expected the ported per-resource seed sets");
assert.ok(
  seedSets.some(([, count]) => count > 512),
  "if no seed set exceeded the wire cap this data could have lived in the policy instead",
);
assert.ok(
  seedSets.every(([resource]) => resource !== "WaveAdmin"),
  "WaveShield's own admin resource must not be seeded into a Wails allowlist",
);
// Only allowlists may be seeded. Seeding a blacklist would let the mere presence of a third-party
// resource widen what Wails bans, which is the opposite of the trust direction here.
assert.deepEqual(
  [...seedSource.matchAll(/^        (\w+) = \{/gm)].map((match) => match[1]).sort(),
  ["WhiteListedObjects", "WhiteListedParticles", "WhiteListedPeds"],
  "only allowlists may carry a resource seed",
);

const policyHashVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(policyHashVm);
const policyHashVector = `
local hashCalls = 0
local resourceStates = { ox_inventory = 'started', rcore_casino = 'stopped' }

function GetHashKey(name)
    hashCalls = hashCalls + 1
    -- A deliberately signed result for one model, so the unsigned normalisation is exercised.
    if name == 'signed_model' then return -2000000000 end
    local hash = 0
    for index = 1, #name do hash = (hash * 31 + string.byte(name, index)) % 4294967296 end
    return hash
end

function GetResourceState(name)
    return resourceStates[name] or 'missing'
end

local RESOURCE_MODEL_ALLOWLIST_SEED = {
    WhiteListedObjects = {
        ['default'] = { 'always_seeded' },
        ['ox_inventory'] = { 'started_seeded' },
        ['rcore_casino'] = { 'stopped_seeded' },
    },
}

local WailsSessionSecurityPrivate = {
    legacyDetectionPolicy = {
        WhiteListedObjects = { 'owner_model', 'signed_model' },
        BlackListedObjects = { 'crasher_prop' },
    },
    startedResourceGeneration = 0,
}

${policyHashSetSource}

local function hashOf(name) return GetHashKey(name) % 4294967296 end

-- An owner entry matches and reports its own name back for the ban reason.
local ownerHit, ownerName = policyHashContains('WhiteListedObjects', hashOf('owner_model'))
assert(ownerHit == true and ownerName == 'owner_model')

-- A negative candidate is the same model: FiveM hands out signed hashes in places.
assert(policyHashContains('WhiteListedObjects', -2000000000) == true)
assert(policyHashContains('WhiteListedObjects', -2000000000 + 4294967296) == true)

-- 'default' is always merged; a started resource is merged; a stopped one is not.
assert(policyHashContains('WhiteListedObjects', hashOf('always_seeded')) == true)
assert(policyHashContains('WhiteListedObjects', hashOf('started_seeded')) == true)
assert(policyHashContains('WhiteListedObjects', hashOf('stopped_seeded')) == false)

-- A blacklist has no seed, so only the owner's own entries can ever match it.
assert(policyHashContains('BlackListedObjects', hashOf('crasher_prop')) == true)
assert(policyHashContains('BlackListedObjects', hashOf('always_seeded')) == false)

-- Memoized: repeating those lookups must not hash any policy entry again.
local callsAfterBuild = hashCalls
for _ = 1, 25 do
    policyHashContains('WhiteListedObjects', hashOf('owner_model'))
    policyHashContains('BlackListedObjects', hashOf('crasher_prop'))
end
assert(hashCalls == callsAfterBuild + 50, 'only the test helper may hash on a warm lookup')

-- A resource starting invalidates the cache, and the newly started set is merged.
resourceStates.rcore_casino = 'started'
assert(policyHashContains('WhiteListedObjects', hashOf('stopped_seeded')) == false)
WailsSessionSecurityPrivate.startedResourceGeneration = 1
assert(policyHashContains('WhiteListedObjects', hashOf('stopped_seeded')) == true)

-- Replacing the policy table invalidates it too, even with no revision number involved.
WailsSessionSecurityPrivate.legacyDetectionPolicy = {
    WhiteListedObjects = { 'replacement_model' },
    BlackListedObjects = {},
}
assert(policyHashContains('WhiteListedObjects', hashOf('owner_model')) == false)
assert(policyHashContains('WhiteListedObjects', hashOf('replacement_model')) == true)
assert(policyHashContains('BlackListedObjects', hashOf('crasher_prop')) == false)

-- A numeric entry is a raw hash, not a name to hash. Both panel generations tell owners they can
-- paste hashes, and server-side collection can only produce hashes, so hashing the digits a second
-- time would silently match nothing.
WailsSessionSecurityPrivate.legacyDetectionPolicy = {
    WhiteListedObjects = { '970598228', 3126094117, '-1000000000', 'named_model' },
}
WailsSessionSecurityPrivate.startedResourceGeneration = 2
assert(policyHashContains('WhiteListedObjects', 970598228) == true)
assert(policyHashContains('WhiteListedObjects', 3126094117) == true)
-- Signed input and signed stored entry describe the same model from either direction.
assert(policyHashContains('WhiteListedObjects', -1000000000) == true)
assert(policyHashContains('WhiteListedObjects', -1000000000 + 4294967296) == true)
-- A non-numeric entry is still hashed as a name.
assert(policyHashContains('WhiteListedObjects', hashOf('named_model')) == true)
-- And the digits themselves must NOT also be treated as a name.
assert(policyHashContains('WhiteListedObjects', hashOf('970598228')) == false)
-- Out-of-range numbers are neither a hash nor a name.
WailsSessionSecurityPrivate.legacyDetectionPolicy = { WhiteListedObjects = { '99999999999', '1.5' } }
WailsSessionSecurityPrivate.startedResourceGeneration = 3
assert(policyHashContains('WhiteListedObjects', 99999999999) == false)

-- A missing or malformed list is simply empty, never an error.
WailsSessionSecurityPrivate.legacyDetectionPolicy = { WhiteListedObjects = {} }
WailsSessionSecurityPrivate.startedResourceGeneration = 4
assert(policyHashContains('WhiteListedPeds', hashOf('anything')) == false)
assert(policyHashContains('WhiteListedObjects', nil) == false)
assert(policyHashContains('WhiteListedObjects', 'not-a-number') == false)
return 'ok'
`;
assert.equal(
  lauxlib.luaL_loadstring(policyHashVm, to_luastring(policyHashVector)),
  lua.LUA_OK,
  "policy hash set vector must compile",
);
assert.equal(
  lua.lua_pcall(policyHashVm, 0, 1, 0),
  lua.LUA_OK,
  "policy hash set vector must run",
);
assert.equal(to_jsstring(lua.lua_tostring(policyHashVm, -1)), "ok");
lua.lua_close(policyHashVm);

// The curated crasher props have to actually ship, and have to stay inside the same cap that
// validateLegacyDetectionPolicy enforces on the resource side.
const legacyPolicyDefaults = read("Panel/packages/types/src/legacy-detection-policy.ts");
const listCap = Number(server.match(/type\(value\) ~= 'table' or #value > (\d+)/)?.[1]);
assert.ok(Number.isFinite(listCap) && listCap > 0, "missing the resource-side list cap");
for (const [key, minimum] of [["BlackListedObjects", 200], ["BlackListedVehicles", 100]]) {
  const listBody = legacyPolicyDefaults.match(new RegExp(`${key}: \\[([\\s\\S]*?)\\],\\n`));
  const entries = listBody ? listBody[1].match(/"[^"]+"/g) ?? [] : [];
  assert.ok(
    entries.length >= minimum,
    `${key} must ship a usable default: an empty list cannot even be enabled`,
  );
  assert.ok(
    entries.length <= listCap,
    `${key} default (${entries.length}) exceeds the ${listCap}-entry cap the resource enforces`,
  );
}

// ---------------------------------------------------------------------------
// Metatable identity findings have to be evidence, not an unanswerable question.
//
// Fifteen objects in the client carry a deliberately poisoned __metatable and are then verified by
// comparing debug.getmetatable(obj) against a privately held reference. That only works while
// debug.getmetatable ignores __metatable - and the chunk never checked whether the runtime it was
// dropped into actually does. In a runtime that honours it, all fifteen mismatch at once, on a
// clean client, every sweep, and every one of them is durable-ban evidence server-side. The
// reported ban was exactly that: `global-environment-metatable:identity` (the first of the fifteen
// the sweep reaches) with twelve findings latched behind it.
//
// This runs the SHIPPED probe and the SHIPPED repairProtectedMetatable, not a paraphrase of them,
// against both kinds of runtime. The load-bearing pair is case 2 against case 3: a real swap must
// still be reported, and a runtime that cannot answer the question must not accuse anybody.
{
  const probeBlock = blockBetween(
    client,
    "Trusted.metatableIntrospectionTrusted = false",
    "\nlocal function readClientTimer()",
  );
  const repairBlock = blockBetween(
    client,
    "local function repairProtectedMetatable(",
    "\nthreadRuntime.create(function() LPH_ATTRIBUTES(PRESET(FAST))\n    local INTEGRITY_WINDOW_STEPS = 8",
  );
  // Both sit inside their integrity window step since 2026-10-02 (step 0 and step 3), hence the
  // deeper indent; the wails block ends at that step's closing `end`.
  const globalRepairBlock = blockBetween(
    client,
    "            if sweepGlobalMetatable then",
    "\n            if not sweepSame(sweepRawget(globalEnvironment, '_G')",
  );
  const wailsRepairBlock = blockBetween(
    client,
    "            local mtOk, currentWailsMetatable",
    "\n        end",
  );

  // All three identity sites must take their mismatch branch only on an ANSWERED comparison.
  // Losing that on one site is silent: it starts banning clean clients again while the other two
  // stay quiet, which is how this reached production in the first place.
  for (const [site, pattern] of [
    ["repairProtectedMetatable", /if mtOk and Trusted\.metatableIntrospectionTrusted and currentMetatable ~= expectedMetatable then/],
    ["global-environment", /if globalMtOk and Trusted\.metatableIntrospectionTrusted\s*\n\s*and currentGlobalMetatable ~= sweepGlobalMetatable\s*\n\s*then/],
    ["wails-metatable", /if mtOk and Trusted\.metatableIntrospectionTrusted and currentWailsMetatable ~= wailsMetatable then/],
  ]) {
    assert.match(client, pattern, `${site} must only branch on an answerable identity comparison`);
  }
  // The `not mtOk or ...` shape is what folded an unanswerable question into a ban AND skipped the
  // field walk behind it. Neither may come back at any of the three sites.
  assert.doesNotMatch(
    client,
    /if not mtOk or current(Metatable|WailsMetatable) ~=/,
    "an unreadable metatable must not re-enter the mismatch branch",
  );
  assert.doesNotMatch(
    client,
    /if not globalMtOk or currentGlobalMetatable ~=/,
    "an unreadable _G metatable must not re-enter the mismatch branch",
  );

  const vector = `
local realGetmetatable = debug.getmetatable
local reported = {}
local reportTamper = function(context, key) reported[#reported + 1] = context .. ':' .. key end
local Trusted = {
  type = type, pcall = pcall, next = next, tostring = tostring,
  rawget = rawget, rawset = rawset, print = function() end,
  keyText = function(key) return tostring(key) end,
  debug = { getmetatable = realGetmetatable, setmetatable = debug.setmetatable },
}

-- A runtime whose debug.getmetatable honours __metatable. Every protected object then reads back
-- as its own poison value instead of its metatable, on a completely clean client.
local function opaqueGetmetatable(object)
  local mt = realGetmetatable(object)
  if type(mt) == 'table' then
    local declared = rawget(mt, '__metatable')
    if declared ~= nil then return declared end
  end
  return mt
end

local function brokenGetmetatable() error('primitive unavailable') end

local function runCase(site, probeImpl, checkImpl, tamper)
  reported = {}
  Trusted.debug.getmetatable = probeImpl
${probeBlock.replace(/^/gm, "  ")}
  local probeTrusted = Trusted.metatableIntrospectionTrusted
  local reads = 0
  Trusted.debug.getmetatable = function(object)
    reads = reads + 1
    return checkImpl(object)
  end
${repairBlock.replace(/^/gm, "  ")}
  local trustedIndex = function() end
  local expectedMetatable = { __metatable = false, __index = trustedIndex }
  local fields = { __metatable = false, __index = trustedIndex }
  local object = {}
  debug.setmetatable(object, expectedMetatable)
  if tamper == 'swap' then
    debug.setmetatable(object, { __metatable = false, __index = function() end })
  elseif tamper == 'field' then
    expectedMetatable.__index = function() end
  end
  if site == 'helper' then
    repairProtectedMetatable(object, expectedMetatable, fields, 'ctx')
  elseif site == 'global' then
    local globalEnvironment = object
    local sweepGlobalMetatable = expectedMetatable
    local sweepMetatableSnapshots = { globalFields = fields }
    local sweepNext, sweepRawget, sweepRawset, sweepTostring = next, rawget, rawset, tostring
    local sweepKeyText = function(key) return tostring(key) end
${globalRepairBlock}
  else
    local trustedWailsTable = object
    local wailsMetatable, trustedWailsMetatableFields = expectedMetatable, fields
    local sweepNext, sweepRawget, sweepRawset, sweepTostring = next, rawget, rawset, tostring
${wailsRepairBlock}
  end
  return site .. '|probe=' .. tostring(probeTrusted)
    .. '|found=' .. table.concat(reported, ',')
    .. '|index-repaired=' .. tostring(expectedMetatable.__index == trustedIndex)
    .. '|reads=' .. reads
end

local results = {}
for _, site in ipairs({ 'helper', 'global', 'wails' }) do
  results[#results + 1] = runCase(site, realGetmetatable, realGetmetatable, 'none')
  results[#results + 1] = runCase(site, realGetmetatable, realGetmetatable, 'swap')
  results[#results + 1] = runCase(site, opaqueGetmetatable, opaqueGetmetatable, 'none')
  results[#results + 1] = runCase(site, opaqueGetmetatable, opaqueGetmetatable, 'field')
  results[#results + 1] = runCase(site, realGetmetatable, brokenGetmetatable, 'field')
end
return table.concat(results, '\\n')
`;

  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  assert.equal(
    lauxlib.luaL_loadstring(vm, to_luastring(vector)),
    lua.LUA_OK,
    "metatable identity gate vector must compile",
  );
  assert.equal(
    lua.lua_pcall(vm, 0, 1, 0),
    lua.LUA_OK,
    `metatable identity gate vector must run: ${to_jsstring(lua.lua_tostring(vm, -1))}`,
  );
  const lines = to_jsstring(lua.lua_tostring(vm, -1)).split("\n");
  lua.lua_close(vm);

  const sites = [
    ["helper", "ctx:identity", "ctx:field:__index"],
    ["global", "global-environment-metatable:identity", "global-environment-metatable:__index"],
    ["wails", "wails-metatable:identity", "wails-metatable-field:__index"],
  ];
  assert.deepEqual(lines, sites.flatMap(([site, identityFinding, fieldFinding]) => [
    // 1. Transparent runtime, nothing touched: silent.
    `${site}|probe=true|found=|index-repaired=true|reads=1`,
    // 2. Transparent runtime, metatable genuinely swapped: still reported. The change must not have
    //    bought quiet by giving up the detection where it actually works.
    `${site}|probe=true|found=${identityFinding}|index-repaired=true|reads=1`,
    // 3. The false ban: a runtime that cannot see past __metatable makes every protected object
    //    look swapped. Nobody is accused.
    `${site}|probe=false|found=|index-repaired=true|reads=0`,
    // 4. The one that matters most. Same blind runtime, but __index really was replaced - the field
    //    walk reads through the private reference, never touches __metatable, and still catches and
    //    repairs it. Before this, the identity mismatch returned early and took this walk with it,
    //    so on FiveM the field checks had never run at all.
    `${site}|probe=false|found=${fieldFinding}|index-repaired=true|reads=0`,
    // 5. Read failure, real tampering behind it: an unavailable primitive is not evidence of a
    //    swap, but it must not suppress the field walk either.
    `${site}|probe=true|found=${fieldFinding}|index-repaired=true|reads=1`,
  ]));
}

// Server Wails metatable watchdog. FiveM's debug.getmetatable IS getmetatable and returns the
// __metatable lock string, so an identity check there "restored" every second forever (log spam,
// no protection). The boot probe must disable the comparison on such a blind runtime, and must
// still detect and repair a real swap on a runtime that can answer.
{
  const serverSource = fs.readFileSync(path.join(HERE, "..", "Wails/stuff/server/server.lua"), "utf8");
  const start = serverSource.indexOf("local trustedServerWailsTable = Wails");
  const end = serverSource.indexOf("local function readPlayerState(playerId)");
  assert.ok(start > 0 && end > start, "server Wails metatable block must be locatable");
  const block = serverSource.slice(start, end);
  const run = (blind, swap) => {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    const harness = `
      local logs = {}
      function logDev(m) logs[#logs + 1] = m end
      trustedRawget, trustedRawset, trustedPcall = rawget, rawset, pcall
      Wails = {}
      local readTrustedPlayerState = function() end
      local thread
      function CreateThread(fn) thread = coroutine.create(fn) end
      function Wait() coroutine.yield() end
      if ${blind} then debug.getmetatable = getmetatable end
      ${block}
      for _ = 1, 3 do assert(coroutine.resume(thread)) end
      if ${swap} then debug.setmetatable(trustedServerWailsTable, { __metatable = 'fake' }) end
      assert(coroutine.resume(thread))
      local restored = 0
      for _, m in ipairs(logs) do if m == 'restored server Wails metatable' then restored = restored + 1 end end
      return restored .. '|' .. tostring(debug.getmetatable(trustedServerWailsTable) == serverWailsMetatable)
    `;
    const fail = () => to_jsstring(lua.lua_tostring(L, -1));
    if (lauxlib.luaL_loadstring(L, to_luastring(harness)) !== lua.LUA_OK) assert.fail(fail());
    if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) assert.fail(fail());
    return to_jsstring(lua.lua_tostring(L, -1));
  };
  assert.equal(run(true, false), "0|false", "blind runtime (FiveM) must not restore every tick");
  assert.equal(run(false, false), "0|true", "honest runtime, untouched metatable: nothing to restore");
  assert.equal(run(false, true), "1|true", "honest runtime must detect and repair a real metatable swap");
}

console.log("Wails security regression contracts: PASS");
