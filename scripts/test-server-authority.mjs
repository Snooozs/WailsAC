#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
import { legacyMainHarness } from "./legacy-main-harness.mjs";
installDevShim(lauxlib);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Source assertions below match on line boundaries. A Windows checkout with core.autocrlf=true
// delivers these files with CRLF, which would make every such match silently fail rather than
// report a real ordering problem, so normalise once here instead of per assertion.
const toLf = (text) => text.split("\r\n").join("\n");
const server = toLf(fs.readFileSync(path.join(root, "Wails", "stuff", "server", "server.lua"), "utf8"));
const client = toLf(fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8"));
const ingressHandlers = toLf(fs.readFileSync(path.join(root, "Panel", "apps", "ingress-api", "src", "handlers.ts"), "utf8"));

// The JS export wraps this JSON array in { players: ... }; Lua must not wrap it too.
const playerSyncSource = server.slice(server.indexOf("function Wails.SyncPlayerIdentifiers("),
  server.indexOf("WailsSessionSecurityPrivate.validateAdmissionIdentifiers = function(identifiers)"));
const playerSyncVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(playerSyncVm);
const playerSyncVector = `
  local forwarded, encodedPlayers
  local identifiers = { { type = 'LICENSE', value = 'license:test' } }
  local expectedJson = '[{"playerLicense":"license:test","playerName":"Test player","identifiers":[{"type":"LICENSE","value":"license:test"}]}]'
  Wails = { GetPlayerSecurityIdentifiers = function() return identifiers end }
  WailsSessionSecurityPrivate = { ensureConnectionEpoch = function() return 1 end }
  function GetPlayerName() return 'Test player' end
  function GetPlayerIdentifierByType() return 'license:test' end
  function CreateThread(fn) fn() end
  function logDev(message) error(message) end
  json = { encode = function(players)
    assert(#players == 1 and players.players == nil, 'the export needs a player array')
    assert(players[1].playerLicense == 'license:test' and players[1].playerName == 'Test player')
    assert(players[1].identifiers == identifiers, 'identifier data must survive serialization')
    encodedPlayers = true
    return expectedJson
  end }
  function ingress() return {
    wailsIsConnected = function() return true end,
    wailsSyncPlayers = function(_, payload, requestId)
      assert(requestId == 'sync-test')
      forwarded = payload
    end,
  } end
  function callIngress(fn, timeout, payload)
    assert(timeout == 10000)
    fn(payload, 'sync-test')
    return { ok = true }
  end
${playerSyncSource}
  Wails.SyncPlayerIdentifiers(1, false)
  assert(encodedPlayers and forwarded == expectedJson, 'the array must reach the JS export')
`;
assert.equal(lauxlib.luaL_loadstring(playerSyncVm, to_luastring(playerSyncVector)), 0);
const playerSyncStatus = lua.lua_pcall(playerSyncVm, 0, 0, 0);
assert.equal(playerSyncStatus, 0, `player identifier sync failed: ${lua.lua_tojsstring(playerSyncVm, -1)}`);

for (const contract of [
  /validateAdmissionIdentifiers/,
  /missing-license-identifier/,
  /contradictory-license-identifiers/,
  /Wails\.GetPlayerSecurityIdentifiers\(src\)/,
  /aggregateRateExceeded\(sender, 'projectile', 72\)/,
  /aggregateRateExceeded\(sender, 'explosion', 60\)/,
  /aggregateRateExceeded\(sender, 'particle', 90\)/,
  /aggregateRateExceeded\(sender, 'entity', 240\)/,
  /aggregateRateExceeded\(sender, 'damage', 300\)/,
  /aggregateRateExceeded\(sender, 'control-request', 60\)/,
  /aggregateRateExceeded\(sender, 'sound', 180\)/,
  /state\.total > 360/,
  /NetworkGetFirstEntityOwner\(entity\)/,
  /if firstOwner ~= sender then[\s\S]*CancelEvent\(\)[\s\S]*return/,
  /NetworkGetEntityOwner\(ped\)/,
  /owner == tonumber\(sender\)/,
  /GetPlayerRoutingBucket\(src\)/,
  /critical-player-state/,
  /resource\.rpcOutgoing\[rpcKey\] == true/,
  /installedRpcDestinationVerified/,
  /intent\.rpcName == rpcName/,
]) {
  assert.match(server, contract);
}

for (const contract of [
  /identifierAliases: \{ some:/,
  /clientMatchCount >= 2/,
]) {
  assert.match(ingressHandlers, contract);
}

assert.match(client, /native\('NetworkIsInTutorialSession', nil\)/);
assert.match(server, /AntiSoloSession = \{ tutorial = true \}/);
const soloResetMigration = fs.readFileSync(path.join(root, "Panel/packages/database/prisma/migrations/20260905130000_enable_tutorial_session_detection/migration.sql"), "utf8");
assert.match(soloResetMigration, /jsonb_set\([\s\S]*'\{AntiSoloSession\}', 'false'::jsonb/);
assert.match(soloResetMigration, /"policyRevision" = "policyRevision" \+ 1/);
assert.match(soloResetMigration, /IS DISTINCT FROM 'false'::jsonb/);

function assertOrdered(haystack, earlier, later) {
  const first = haystack.indexOf(earlier);
  const second = haystack.indexOf(later, first + 1);
  assert.ok(first >= 0 && second > first, `${earlier} must precede ${later}`);
}

// The long-window aggregate guard bounds work under a flood; it is not a verdict. Where it ran
// first, filling the bucket with entirely benign traffic bought immunity for the rest of the
// window: every later event, cheat payload included, was only cancelled and never judged. So a
// constant-time allowlist verdict now precedes the guard, and the guard precedes the stateful and
// native work it exists to bound.
assertOrdered(server, "policyHashContains('WhiteListedProjectiles'", "aggregateRateExceeded(sender, 'projectile', 72)");
assertOrdered(server, "policyHashContains('WhiteListedParticles'", "aggregateRateExceeded(sender, 'particle', 90)");
assertOrdered(server, "aggregateRateExceeded(sender, 'projectile', 72)", "exceedsRate(\n");

// entityCreating is deliberately the exception: its guard still runs before the model verdicts.
// Reaching 240 entity creations in one minute is not something benign traffic does, and doing it
// while the per-family limiters are active produces a ban of its own long before the bucket fills.
// What must hold here instead is that a rate-cancelled entity does not spend the one-shot spawn
// provenance belonging to the next legitimate creation, which is why it is resolved lazily.
assertOrdered(server, "aggregateRateExceeded(sender, 'entity', 240)", "policyHashContains('WhiteListedVehicles'");
assert.match(
  server,
  /local function resolveEntityProvenance\(\)[\s\S]*?if entityProvenanceState == nil then[\s\S]*?consumeInstalledEntityIntent\([\s\S]*?return entityProvenanceState/,
  "entity spawn provenance must be resolved at most once, on demand",
);
// With a lazy resolver the lexical position of the definition says nothing; what matters is that
// no call site can run before the guard. Assert that against the call sites, not the definition,
// and assert there is exactly one consumption in the handler so a future edit cannot reintroduce
// an eager second one next to it.
const entityCreatingSource = server.slice(
  server.indexOf("AddEventHandler('entityCreating'"),
  server.indexOf("AddEventHandler('startNetworkSyncedSceneEvent'"),
);
const entityGuardIndex = entityCreatingSource.indexOf("aggregateRateExceeded(sender, 'entity', 240)");
assert.ok(entityGuardIndex > 0, "missing entity aggregate guard");
const entityProvenanceCallSites = [...entityCreatingSource.matchAll(
  /(?<!function )\bhas(?:Entity|InstalledEntity)(?:Provenance|Intent)\(\)/g,
)].map((match) => match.index);
assert.ok(entityProvenanceCallSites.length >= 4, "expected every spawn lane to ask for provenance");
assert.ok(
  entityProvenanceCallSites.every((index) => index > entityGuardIndex),
  "a rate-cancelled entity must not spend the next legitimate spawn's one-shot provenance",
);
assert.equal(
  [...entityCreatingSource.matchAll(/consumeInstalledEntityIntent\(/g)].length,
  1,
  "the installed spawn intent must have exactly one consumption point in entityCreating",
);

// State-bag inventory: Wails pins writes for identity protection. The client read is a disabled-by-
// default crash-payload witness restricted to the local player's replicated bag; it never grants
// gameplay authority. The one server read is AntiStateBagCrash, which only judges the size of a
// client-written value, clears it and bans the writer: server gameplay logic still takes no
// authority from a state-bag value.
assert.match(client, /'SetStateBagValue'/);
assert.match(client, /AddStateBagChangeHandler/);
assert.match(client, /'lib:progressProps'/);
assert.match(client, /replicated ~= true/);
assert.match(client, /sourcePlayer ~= native\('PlayerId', -2\)/);
assert.equal((server.match(/AddStateBagChangeHandler/g) ?? []).length, 1, "exactly one server state-bag handler");
{
  const watchStart = server.indexOf("function serverLaneState.stateBagValueExceeds(");
  const syncStart = server.indexOf("function serverLaneState.syncStateBagWatch()", watchStart);
  assert.ok(watchStart >= 0 && syncStart > watchStart, "state-bag lane functions not found");
  const watch = server.slice(watchStart, server.indexOf("\n    end\n", syncStart) + 9);
  assert.match(watch, /pcall\(AddStateBagChangeHandler, nil, nil, function\(bagName, key, value\)/);
  assert.doesNotMatch(watch, /grantPlayerAction|recordInstalled|hasActionGrant|admittedAt/,
    "the state-bag lane must never grant or read authority from a bag value");
}
assert.doesNotMatch(server, /GlobalState\s*\[/);

// Wails.Bypass is deliberately absent from this list now. The resource no longer honours any
// ACE object of its own choosing for the gameplay exemption - membership comes from the
// authenticated policy snapshot - so warning an operator about a grant that does nothing would
// point them at the wrong lever. The integration ACEs below are unchanged and still audited.
for (const aceObject of [
  "wails.integration.grace",
  "wails.integration.ban",
  "wails.integration.log",
]) {
  assert.ok(server.includes(`'${aceObject}'`), `missing ACE audit for ${aceObject}`);
}
assert.match(server, /builtin\.everyone has broad ACE/);


// ---------------------------------------------------------------------------
// The panel-managed gameplay exemption, running the production helper.
//
// It replaced an FXServer ACE that could not be relied on: on a real server IsPrincipalAceAllowed
// answered no at runtime for resource.Wails/command, a grant this resource verifies at boot and
// refuses to start without. So the properties that matter are not "does the native work" any more,
// they are about scope - an exemption that is wider than the operator configured is the failure
// mode worth testing for.
// ---------------------------------------------------------------------------
// From the list-set helper on: hasGameplayBypass compares group lists through it.
const bypassSource = server.slice(
  server.indexOf("WailsSessionSecurityPrivate.bypassListSets = {"),
  server.indexOf("function WailsSessionSecurityPrivate.resolveBoundPlayerTarget"),
);
assert.ok(bypassSource.length > 0, "missing gameplay bypass helper");
const bypassVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(bypassVm);
const nonExemptibleBlock = server.slice(server.indexOf("nonExemptibleDetections = {"));
const nonExemptibleTypes = [
  ...nonExemptibleBlock.slice(0, nonExemptibleBlock.indexOf("},")).matchAll(/(\w+) = true,/g),
].map((match) => match[1]);
assert.ok(
  nonExemptibleTypes.includes("AntiCheatTamper") && nonExemptibleTypes.length >= 4,
  "the non-exemptible list must still cover the self-protection detection types",
);
const bypassVector = `
  local identifiersBySrc = {
    [1] = { 'license:AAA', 'discord:111' },
    [2] = { 'license:bbb' },
    [3] = { 'license:ccc' },
  }
  local aceGrants = { ['3|staff.ace'] = true }
  local function GetPlayerName(src) return identifiersBySrc[src] and ('player' .. src) or nil end
  local function GetPlayerIdentifiers(src) return identifiersBySrc[src] or {} end
  local function trustedPcall(...) return pcall(...) end
  local Wails = { RuntimeSettings = {} }
  local WailsSessionSecurityPrivate = {
    isPlayerAceAllowed = function(src, object) return aceGrants[tostring(src) .. '|' .. object] == true end,
    nonExemptibleDetections = { ${nonExemptibleTypes.map((type) => `${type} = true`).join(", ")} },
    connectionEpochs = { [1] = 11, [2] = 12, [3] = 13 },
  }
${bypassSource}

  local has = WailsSessionSecurityPrivate.hasGameplayBypass

  -- No groups at all: nobody is exempt. The empty default must never be permissive.
  assert(has(1, 'NoClip') == false, 'an empty policy must exempt nobody')
  assert(has(1) == false)

  Wails.RuntimeSettings.BypassGroups = {
    {
      name = 'Staff', enabled = true, allDetections = false,
      identifiers = { 'license:aaa' }, aceObjects = {}, detections = { 'NoClip' },
    },
  }
  -- Identifier matching is case-insensitive: FiveM's casing is not something an operator pasting
  -- a license into a form should have to get right.
  assert(has(1, 'NoClip') == true, 'a listed identifier must be exempt from its listed detection')
  -- ...and scoped. This is the whole point of per-detection groups: a NoClip exemption must not
  -- silence an aimbot report for the same person.
  assert(has(1, 'AimBot') == false, 'a scoped group must not exempt an unlisted detection')
  assert(has(2, 'NoClip') == false, 'an unlisted player must not be exempt')
  -- The scopeless question used by the connection policy and the moderation notifier.
  assert(has(1) == true and has(2) == false)

  -- Disabled keeps the membership and exempts nobody, so a group can be parked while testing.
  Wails.RuntimeSettings.BypassGroups[1].enabled = false
  assert(has(1, 'NoClip') == false, 'a disabled group must exempt nobody')
  Wails.RuntimeSettings.BypassGroups[1].enabled = true

  -- allDetections is the blunt instrument and must cover a detection no list mentions.
  Wails.RuntimeSettings.BypassGroups[1].allDetections = true
  assert(has(1, 'AimBot') == true, 'allDetections must cover an unlisted detection')
  Wails.RuntimeSettings.BypassGroups[1].allDetections = false

  -- A group with no scope at all exempts nothing, including the scopeless question. Otherwise a
  -- half-filled form in the panel would silently exempt someone from everything.
  Wails.RuntimeSettings.BypassGroups = {
    { name = 'Empty', enabled = true, allDetections = false,
      identifiers = { 'license:aaa' }, aceObjects = {}, detections = {} },
  }
  assert(has(1, 'NoClip') == false and has(1) == false, 'a scopeless group must exempt nothing')

  -- The optional ACE objects still work for servers where that mechanism is healthy, and only for
  -- the player the grant actually names.
  Wails.RuntimeSettings.BypassGroups = {
    { name = 'AceBacked', enabled = true, allDetections = true,
      identifiers = {}, aceObjects = { 'staff.ace' }, detections = {} },
  }
  assert(has(3, 'NoClip') == true, 'a granted ace object must still work')
  assert(has(2, 'NoClip') == false, 'an ace object must not exempt everyone')

  -- A malformed group must not take the rest of the list down with it.
  Wails.RuntimeSettings.BypassGroups = {
    'not a table',
    { name = 'Good', enabled = true, allDetections = true,
      identifiers = { 'license:bbb' }, aceObjects = {}, detections = {} },
  }
  assert(has(2, 'NoClip') == true, 'one malformed group must not disable the others')


  -- Self-protection is not exemptible, and allDetections must not quietly mean more than its
  -- label says. The Panel's picker does not offer these types, so the everything switch was the
  -- only way to reach them - and the diagnostic duly reported AntiCheatTamper as exempt for a
  -- player the server would in fact have banned. A diagnostic that disagrees with enforcement is
  -- worse than none, and a helper that answers yes for any string is a trap for the next caller.
  Wails.RuntimeSettings.BypassGroups = {
    { name = 'Everything', enabled = true, allDetections = true,
      identifiers = { 'license:aaa' }, aceObjects = {}, detections = {} },
  }
  assert(has(1, 'NoClip') == true, 'allDetections must still cover a gameplay detection')
  for protectedType in pairs(WailsSessionSecurityPrivate.nonExemptibleDetections) do
    assert(has(1, protectedType) == false, 'allDetections must not exempt ' .. protectedType)
  end

  -- Nor may naming one explicitly get around it.
  Wails.RuntimeSettings.BypassGroups = {
    { name = 'Explicit', enabled = true, allDetections = false,
      identifiers = { 'license:aaa' }, aceObjects = {}, detections = { 'AntiCheatTamper' } },
  }
  assert(has(1, 'AntiCheatTamper') == false, 'naming a protected type must not exempt it')

  -- Identifiers are read once per connection epoch. A reused server ID gets a new epoch and must
  -- be judged on its own identifiers, never on the previous player's cached set.
  Wails.RuntimeSettings.BypassGroups = {
    { name = 'Staff', enabled = true, allDetections = true,
      identifiers = { 'license:bbb' }, aceObjects = {}, detections = {} },
  }
  assert(has(2, 'NoClip') == true)
  identifiersBySrc[2] = { 'license:zzz' }
  WailsSessionSecurityPrivate.connectionEpochs[2] = 99
  assert(has(2, 'NoClip') == false, 'a new connection must not inherit the old identifier set')
  -- Without an epoch (playerConnecting's temporary handle) nothing is cached.
  identifiersBySrc[70000] = { 'license:bbb' }
  assert(has(70000, 'NoClip') == true)
  identifiersBySrc[70000] = { 'license:zzz' }
  assert(has(70000, 'NoClip') == false, 'a temporary handle must be read fresh every time')
  WailsSessionSecurityPrivate.connectionEpochs[70000] = 5
  identifiersBySrc[70000] = { 'license:bbb' }
  assert(has(70000, 'NoClip') == true)
  identifiersBySrc[70000] = { 'license:zzz' }
  assert(has(70000, 'NoClip') == false, 'a handle above 65535 must never be cached even with an epoch')
  return true
`;
assert(server.includes("WailsSessionSecurityPrivate.connectionEpochs[src] = nil\n    WailsSessionSecurityPrivate.bypassIdentifierSets[src] = nil"),
  "playerDropped must clear the identifier set together with the connection epoch");
assert.equal(
  lauxlib.luaL_loadstring(bypassVm, to_luastring(bypassVector)),
  lua.LUA_OK,
  "panel bypass vector must compile",
);
assert.equal(lua.lua_pcall(bypassVm, 0, 1, 0), lua.LUA_OK, "panel bypass vector must run");
assert.equal(lua.lua_toboolean(bypassVm, -1), true);
lua.lua_close(bypassVm);
console.log("panel-managed bypass groups (real Lua VM): PASS");

const moderationNotifySource = server.slice(
  server.indexOf("function WailsSessionSecurityPrivate.notifyGameplayBypassHolders"),
  server.indexOf("local function newTransportWatchState(src)"),
);
assert.ok(moderationNotifySource.length > 0, "missing moderation notify helper");
const moderationNotifyVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(moderationNotifyVm);
const moderationNotifyVector = `
  local deliveries = {}
  WailsSessionSecurityPrivate = {
    hasGameplayBypass = function(src) return src == 1 or src == 3 end,
  }
  function GetPlayers() return { '1', '2', '3' } end
  function clampReasonBytes(value) return value end
  local function sendSecureControl(src, messageType, payload)
    deliveries[#deliveries + 1] = { src = src, messageType = messageType, payload = payload }
    return true
  end
${moderationNotifySource}
  local P = WailsSessionSecurityPrivate
  P.notifyGameplayBypassHolders('ban', 'Test\\nPlayer', 'AntiNoclip')
  assert(#deliveries == 2, 'only bypass holders may receive moderation overlays')
  assert(deliveries[1].src == 1 and deliveries[2].src == 3)
  assert(deliveries[1].messageType == 'ban_notify')
  assert(deliveries[1].payload.action == 'ban')
  assert(deliveries[1].payload.player == 'Test Player')
  assert(deliveries[1].payload.reason == 'AntiNoclip')
  assert(type(deliveries[1].payload.occurredAt) == 'number')
  P.notifyGameplayBypassHolders('invalid', 'Test', 'Reason')
  assert(#deliveries == 2, 'invalid actions must not be delivered')
`;
assert.equal(lauxlib.luaL_loadstring(moderationNotifyVm, to_luastring(moderationNotifyVector)), 0);
assert.equal(
  lua.lua_pcall(moderationNotifyVm, 0, 0, 0),
  0,
  `moderation notify ACE vector failed: ${lua.lua_tojsstring(moderationNotifyVm, -1)}`,
);
lua.lua_close(moderationNotifyVm);

function validateIdentifiers(identifiers) {
  if (!Array.isArray(identifiers) || identifiers.length < 1 || identifiers.length > 64) return false;
  let license = null;
  for (const identifier of identifiers) {
    if (!identifier || typeof identifier.type !== "string" || typeof identifier.value !== "string") return false;
    if (identifier.type === "LICENSE") {
      if (license && license !== identifier.value) return false;
      license = identifier.value;
    }
  }
  return license !== null;
}
assert.equal(validateIdentifiers([{ type: "LICENSE", value: "license:a" }]), true);
assert.equal(validateIdentifiers([{ type: "DISCORD", value: "discord:1" }]), false);
assert.equal(validateIdentifiers([
  { type: "LICENSE", value: "license:a" },
  { type: "LICENSE", value: "license:b" },
]), false);

function authorizeBusinessAction({ intent, permission, owner, targetOwner, distance }) {
  return intent === true && permission === true && owner === targetOwner && distance <= 5;
}
assert.equal(authorizeBusinessAction({
  intent: true,
  permission: false,
  owner: 12,
  targetOwner: 99,
  distance: 100,
}), false, "a confused-deputy callsite intent alone must not authorize a business action");

function consumeRpcIntent(intents, eventName, rpcName, destinationRegistered) {
  const intent = intents.find((candidate) => candidate.eventName === eventName
    && candidate.rpcName === rpcName && candidate.consumed !== true);
  if (!intent || !destinationRegistered) return false;
  intent.consumed = true;
  return true;
}
const rpcIntents = [{
  eventName: "esx:triggerServerCallback",
  rpcName: "inventory:get",
  consumed: false,
}];
assert.equal(consumeRpcIntent(rpcIntents, "esx:triggerServerCallback", "admin:giveMoney", true), false,
  "one framework transport intent must not authorize a different callback name");
assert.equal(consumeRpcIntent(rpcIntents, "esx:triggerServerCallback", "inventory:get", false), false,
  "an outgoing callback needs a separately inventoried server handler");
assert.equal(consumeRpcIntent(rpcIntents, "esx:triggerServerCallback", "inventory:get", true), true);
assert.equal(consumeRpcIntent(rpcIntents, "esx:triggerServerCallback", "inventory:get", true), false,
  "a framework callback intent must be one-shot");

// The bounded client movement witness runs against its real source in a Lua VM: a client-side
// observation may buy at most one Teleport suppression, and only inside its TTL, budget,
// connection epoch and live installer marker, and only for a jump that lands where the observed
// native sent the player (horizontally; teleport scripts search for the ground).
const witnessSource = server.slice(
  server.indexOf("function WailsSessionSecurityPrivate.movementWitnessDestination(detail)"),
  server.indexOf("function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)"),
);
assert.ok(witnessSource.includes("consumeClientMovementWitness"));
// Preserve the logger's real declaration order: a global no-op hides Lua forward-reference bugs.
const loggerStatements = [...server.matchAll(/^(?:local (?:function )?)?logPlayerDev\b[^\n]*$/gm)];
assert.ok(loggerStatements.length > 0);
const witnessStart = server.indexOf(witnessSource);
const loggerBeforeWitness = loggerStatements.filter((entry) => entry.index < witnessStart).map((entry) => entry[0]).join("\n");
const loggerAfterWitness = loggerStatements.filter((entry) => entry.index >= witnessStart).map((entry) => entry[0]).join("\n");
const witnessVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(witnessVm);
const witnessVector = `
  local now = 0
  local sessionTokens, sent = { [1] = 'session' }, {}
  local position, vehicle, networkId = { x = 100.0, y = 200.0, z = 30.0 }, 81, 51
  local trustedPcall = pcall
  function GetGameTimer() return now end
  function GetPlayerPed() return 11 end
  function GetVehiclePedIsIn(ped) assert(ped == 11); return vehicle end
  function NetworkGetNetworkIdFromEntity(entity) return entity == 11 and 61 or networkId end
  function GetEntityCoords(entity) assert(entity == vehicle); return position end
  function TriggerClientEvent(...) sent[#sent + 1] = { ... } end
  function logDev() end
  function pushPlayerDevLog() end
${loggerBeforeWitness}
  WailsSessionSecurityPrivate = {
    clientMovementWitnesses = {}, clientMovementWitnessTtlMs = 5000,
    clientMovementWitnessBudget = 4, clientMovementWitnessWindowMs = 60000,
    clientMovementWitnessRadius = 12.0, clientMovementWitnessDestinations = 8,
    connectionEpochs = { [1] = 7 }, timerModulus = 4294967296,
    timerElapsed = function(a, b) return (a - b) % 4294967296 end,
    timerReached = function(a, b) return (a - b) % 4294967296 < 2147483648 end,
    isInstalledIntegrationResource = function(name) return name == 'esx' end,
  }
${witnessSource}
${loggerAfterWitness}
  local P = WailsSessionSecurityPrivate
  local here, there = { x = 100.0, y = 200.0, z = 30.0 }, { x = 500.0, y = 200.0, z = 30.0 }
  assert(P.recordClientMovementWitness(1, 'esx') == false, 'no destination, no witness')
  assert(P.recordClientMovementWitness(1, 'esx', { x = 0 / 0, y = 1, z = 1 }) == false, 'NaN is no destination')
  assert(P.recordClientMovementWitness(1, 'esx', here) == true)
  assert(P.clientMovementWitnessRecent(1, 5000, here) == true, 'recent covers its destination')
  assert(P.clientMovementWitnessRecent(1, 5000, there) == false, 'recent never covers another place')
  assert(P.clientMovementWitnessRecent(1, 5000, nil) == false)
  assert(P.consumeClientMovementWitness(1, there) == false, 'a jump elsewhere is not covered')
  assert(P.consumeClientMovementWitness(1, { x = 105.0, y = 204.0, z = 900.0 }) == true,
    'the announced spot is covered whatever the height')
  assert(P.consumeClientMovementWitness(1, here) == false, 'witness must be single use')
  P.recordClientMovementWitness(1, 'esx', here)
  now = now + 5001
  assert(P.consumeClientMovementWitness(1, here) == false, 'witness must expire with its ttl')
  now = now + 1
  for index = 2, 4 do
    P.recordClientMovementWitness(1, 'esx', here)
    assert(P.consumeClientMovementWitness(1, here) == true, 'witness ' .. index .. ' is inside the budget')
  end
  P.recordClientMovementWitness(1, 'esx', here)
  assert(P.consumeClientMovementWitness(1, here) == false, 'an exhausted budget must fail closed')
  now = now + 60001
  P.recordClientMovementWitness(1, 'esx', here)
  assert(P.consumeClientMovementWitness(1, here) == true, 'the budget window must roll over')
  P.recordClientMovementWitness(1, 'evil', here)
  assert(P.consumeClientMovementWitness(1, here) == false, 'a non-installed resource must fail closed')
  P.recordClientMovementWitness(1, 'esx', here)
  P.connectionEpochs[1] = 8
  assert(P.consumeClientMovementWitness(1, here) == false, 'a reconnect must invalidate the witness')
  assert(P.recordClientMovementWitness(2, 'esx', here) == false, 'an unknown player must be rejected')
  assert(P.consumeClientMovementWitness(2, here) == false)
  assert(P.movementWitnessDestination({ x = 1, z = 3 }) == nil, 'missing coordinate fails closed')
  assert(P.pushMovementRebase(1, here), 'authoritative destination is delivered')
  assert(P.pushMovementRebase(1, there), 'consecutive teleports are delivered independently')
  assert(sent[1][1] == 'wails:movement-rebase' and sent[1][2] == 1 and sent[1][3] == 'session')
  assert(sent[1][4] + 1 == sent[2][4] and sent[1][5] == 61 and sent[1][6] == 100 and sent[2][6] == 500)
  assert(not P.pushMovementRebase(2, here) and not P.pushMovementRebase(1, {}), 'require session and position')

  local function claim(native, who)
    return P.recordClientMovementWitness(1, who or 'esx', { x = 100, y = 200, z = 30, vehicleNetId = 51 }, native)
  end
  local function vehicleReport(code, lane)
    return P.consumeVehicleReportWitness(1, lane or 'AntiTeleportInVehicle', 'reason (' .. code .. ')')
  end
  assert(claim('TaskWarpPedIntoVehicle'))
  assert(not vehicleReport('V125') and not vehicleReport('V126'), 'entry witness is not a generic report window')
  assert(not vehicleReport('V66', 'SpeedHack'), 'a vehicle arrival does not explain speed')
  networkId = 52
  assert(not vehicleReport('V66'), 'same position in a different vehicle is rejected')
  networkId, position = 51, there
  assert(not vehicleReport('V66'), 'same vehicle parked far from the witness is rejected')
  position = here
  assert(P.consumeClientMovementWitness(1, here), 'OneSync movement can use the same event independently')
  assert(vehicleReport('V66') and not vehicleReport('V66'), 'vehicle report is independently single use')
  assert(claim('SetEntityCoordsNoOffset') and vehicleReport('V125'), 'warping the occupied vehicle covers V125')
  assert(claim('SetPedIntoVehicle', 'evil') and not vehicleReport('V66'), 'wrong resource is rejected')
  assert(claim('SetPedIntoVehicle'))
  now = now + 5000
  assert(not vehicleReport('V66'), 'expires at the witness TTL')
  assert(claim('SetPedIntoVehicle'))
  P.connectionEpochs[1] = 9
  assert(not vehicleReport('V66'), 'a previous connection is rejected')
  for _ = 1, 4 do assert(claim('SetPedIntoVehicle') and vehicleReport('V66')) end
  assert(claim('SetPedIntoVehicle') and not vehicleReport('V66'), 'vehicle report budget is bounded')
  now = now + 60000
  assert(claim('SetPedIntoVehicle') and vehicleReport('V66'), 'the vehicle report budget refills after its window')

  P.connectionEpochs[1] = 21
  assert(claim('TaskWarpPedIntoVehicle'))
  assert(not P.consumeVehicleReportWitness(1, 'SpeedHack', 'Player tried to use speedhack (V68)'),
    'a teleport witness never excuses V68')
  assert(not vehicleReport('V68'), 'V68 is no vehicle arrival report')
  assert(vehicleReport('V66'), 'refusing V68 leaves the entry witness unspent')
  assert(claim('SetEntityCoordsNoOffset') and vehicleReport('V125'))
  assert(P.consumeClientMovementWitness(1, here), 'a spent vehicle report leaves the OneSync witness usable')

  P.connectionEpochs[1] = 22
  for _ = 1, 3 do assert(claim('SetPedIntoVehicle') and vehicleReport('V66')) end
  now = now + 59000
  assert(claim('SetPedIntoVehicle'))
  now = now + 2000
  assert(vehicleReport('V66'), 'a fresh witness recorded late in the window survives the window rollover')
  assert(P.consumeClientMovementWitness(1, here), 'the OneSync lane window rolls over on its own')
  assert(claim('SetPedIntoVehicle') and vehicleReport('V66'), 'the OneSync rollover does not refill vehicle reports early')
  assert(claim('SetPedIntoVehicle') and vehicleReport('V66'))
  assert(claim('SetPedIntoVehicle') and vehicleReport('V66'))
  assert(claim('SetPedIntoVehicle') and not vehicleReport('V66'), 'the vehicle window counts from its own start')
`;
assert.equal(lauxlib.luaL_loadstring(witnessVm, to_luastring(witnessVector)), 0);
assert.equal(
  lua.lua_pcall(witnessVm, 0, 0, 0),
  0,
  `client movement witness vector failed: ${lua.lua_tojsstring(witnessVm, -1)}`,
);
for (const [label, original, mutated] of [
  ["vehicle ID ignored", "destination.vehicleNetId == netId", "true"],
  ["vehicle witness reused", "destination.vehicleReportUsed = true", ""],
  ["vehicle witness expires late", "P.timerElapsed(now, destination.at) < P.clientMovementWitnessTtlMs", "true"],
  ["vehicle report budget ignored", "if spent >= P.clientMovementWitnessBudget then return false end", ""],
  ["vehicle report budget never refills", "        spent = 0\n    end\n    if spent >= P.clientMovementWitnessBudget", "    end\n    if spent >= P.clientMovementWitnessBudget"],
  ["vehicle report window never starts", "if spent == 0 then state.vehicleWindowStartedAt = now end", ""],
  ["V68 matches the vehicle witness", "if detectionType ~= 'AntiTeleportInVehicle' then return false end", ""],
]) {
  assert.ok(witnessVector.includes(original), `movement witness mutation anchor missing: ${label}`);
  const vm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(vm);
  assert.equal(lauxlib.luaL_loadstring(vm, to_luastring(witnessVector.replace(original, mutated))), 0);
  assert.notEqual(lua.lua_pcall(vm, 0, 0, 0), 0, `movement witness mutation survived: ${label}`);
  lua.lua_close(vm);
}

// The client weapon witness. It is deliberately weaker than the two above - it issues a persistent
// attribution rather than suppressing one adjudication - so what the vector pins is the shape that
// keeps it from being worse than that: the exact native, a bounded claim, a rolling budget, and an
// epoch that a reconnect invalidates.
//
// Keyed on the native, not on its category: AddAmmoToPed and friends share `weapon` and are called
// continuously by ordinary framework code, so a category-wide mint would be a standing supply.
// Read the guarded native set out of the source rather than restating it: the silent failure is a
// native JOINING this branch, not leaving it. Both entries must actually hand a weapon over -
// GiveDelayedWeaponToPed has the same first two parameters and meaning as GiveWeaponToPed, and
// framework spawn loadouts use it just as often, so omitting it made those unattributable.
{
  const marker = 'WailsSessionSecurityPrivate.recordClientWeaponWitness(src, originResource, detail)';
  const at = server.indexOf(marker);
  assert.ok(at > -1, 'the weapon witness call must stay greppable');
  const before = server.slice(0, at);
  const branchStart = before.lastIndexOf('elseif nativeName ==');
  assert.ok(branchStart > -1, 'the weapon witness branch must stay greppable');
  const condition = before.slice(branchStart, before.indexOf(' then', branchStart));
  const natives = [...condition.matchAll(/'([A-Za-z0-9_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(
    natives.slice().sort(),
    ['GiveDelayedWeaponToPed', 'GiveWeaponToPed'],
    'only natives that hand a weapon over may mint an attribution; the wider `weapon` category'
      + ' (AddAmmoToPed, SetPedAmmo, RefillAmmoInstantly) is called continuously by ordinary'
      + ' framework code and would be a standing supply',
  );
  for (const nativeName of natives) {
    assert.match(
      server,
      new RegExp(nativeName + " = 'weapon'"),
      nativeName + ' must also be declared in installedActionNativeCategories',
    );
  }
}
// The budget is a relationship, not a free number, and it is bounded on both sides. Per the comment
// above it was never what stood between a determined attacker and an attribution, so sizing it below
// the honest worst case only produced false bans: at six, a full framework loadout plus a sidearm
// already exhausted it and every weapon past the sixth was adjudicated as unattributed. The ceiling
// is the `installed` rate bucket every one of these messages passes through first - a budget above
// that would be unreachable and therefore meaningless.
{
  const budget = Number(/clientWeaponWitnessBudget = (\d+)\b/.exec(server)?.[1]);
  const windowMs = Number(/clientWeaponWitnessWindowMs = (\d+)\b/.exec(server)?.[1]);
  const bucket = /installed = \{ burst = (\d+), window = (\d+) \}/.exec(server);
  assert.ok(Number.isInteger(budget) && Number.isInteger(windowMs), "weapon witness budget must stay greppable");
  assert.ok(bucket, "the installed rate bucket must stay greppable");
  assert.equal(windowMs, 60000);
  assert.ok(budget >= 12, "a full framework loadout must fit inside the budget");
  const bucketOverWindow = (Number(bucket[1]) * windowMs) / Number(bucket[2]);
  assert.ok(budget < bucketOverWindow, "the rate bucket, not this budget, is the spam ceiling");
}
const weaponWitnessSource = server.slice(
  server.indexOf("function WailsSessionSecurityPrivate.recordClientWeaponWitness(target, originResource, detail)"),
  server.indexOf("function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)"),
);
assert.ok(weaponWitnessSource.length > 0, "the weapon witness must stay greppable");
// The vector below supplies these on its fixture table, which means a missing declaration in the
// real source would run green here and throw "attempt to index a nil value" on a live server. That
// exact miss already happened once. Assert the production declarations directly.
for (const field of ['clientWeaponWitnesses', 'announcedWeaponAttributionResources']) {
  assert.match(
    server,
    new RegExp(`WailsSessionSecurityPrivate\.${field} = \{\}`),
    `${field} must be declared in server.lua, not only on the test fixture`,
  );
}
// Strict mode is the switch that closes the client attribution path. Resolved once and cached: a
// per-call ACE read is not dependable (see AGENTS.md) and a switch that flips mid-session would
// start banning honest loadouts. It must also refuse before the budget is touched.
assert.match(server, /WailsSessionSecurityPrivate\.strictWeaponAttributionResolved = nil/);
assert.match(
  weaponWitnessSource,
  /if WailsSessionSecurityPrivate\.strictWeaponAttribution\(\) then[\s\S]{0,400}?return false/,
);
assert.ok(
  weaponWitnessSource.indexOf('strictWeaponAttribution()') < weaponWitnessSource.indexOf('state.spent'),
  'strict mode must refuse before any budget state is read or written',
);
const weaponVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(weaponVm);
const weaponVector = `
  local now = 0
  function GetGameTimer() return now end
  function logPlayerDev() end
  function GetPlayerName(id) return 'player' .. tostring(id) end
  local pushed = {}
  local panelLogs = {}
  local strictMode = false
  WailsSessionSecurityPrivate = {
    clientWeaponWitnesses = {}, clientWeaponWitnessBudget = 6, clientWeaponWitnessWindowMs = 60000,
    announcedWeaponAttributionResources = {},
    strictWeaponAttribution = function() return strictMode end,
    emitPanelLog = function(severity, category, message)
      panelLogs[#panelLogs + 1] = { severity = severity, category = category, message = message }
      return true
    end,
    connectionEpochs = { [1] = 7 }, timerModulus = 4294967296,
    timerElapsed = function(a, b) return (a - b) % 4294967296 end,
    pushInstalledWeaponUpdate = function(target, nativeName, detail, resource)
      pushed[#pushed + 1] = { target = target, nativeName = nativeName, detail = detail, resource = resource }
      return true
    end,
  }
${weaponWitnessSource}
  local P = WailsSessionSecurityPrivate
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON_PISTOL') == true)
  assert(#pushed == 1 and pushed[1].nativeName == 'GiveWeaponToPed', 'a weapon observation must issue the attribution')
  assert(pushed[1].detail == 'WEAPON_PISTOL' and pushed[1].resource == 'qb-weapons')
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 453432689) == true, 'a raw hash is a valid claim')
  -- A malformed claim must be refused before it reaches the client, and must not spend budget.
  local spentBefore = P.clientWeaponWitnesses[1].spent
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', {}) == false, 'a table is not a weapon')
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 0/0) == false, 'NaN is not a weapon')
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 1.5) == false, 'a fractional hash is not a weapon')
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 4294967296) == false, 'an out-of-range hash is refused')
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', string.rep('a', 97)) == false, 'an unbounded name is refused')
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON\\nPISTOL') == false, 'framing bytes are refused')
  assert(P.clientWeaponWitnesses[1].spent == spentBefore, 'a refused claim must not spend budget')
  for index = 3, 6 do
    assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON_' .. index) == true, 'claim ' .. index .. ' is inside the budget')
  end
  local pushedAtBudget = #pushed
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON_RPG') == false, 'an exhausted budget must fail closed')
  assert(#pushed == pushedAtBudget, 'a refused claim must not reach the client')
  now = now + 60001
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON_RPG') == true, 'the budget window must roll over')
  P.connectionEpochs[1] = 8
  assert(P.clientWeaponWitnesses[1].connectionEpoch == 7)
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON_PISTOL') == true)
  assert(P.clientWeaponWitnesses[1].spent == 1, 'a reconnect must start a fresh budget')
  assert(P.recordClientWeaponWitness(2, 'qb-weapons', 'WEAPON_PISTOL') == false, 'an unknown player must be rejected')
  -- Operator visibility: one line per resource per boot, not per weapon. At this budget per player
  -- a per-weapon line would be a flood, and a flood is what makes an abusing resource invisible.
  local announcements = 0
  for _, entry in ipairs(panelLogs) do
    if entry.severity == 'info' and entry.message:find('qb-weapons', 1, true) then
      announcements = announcements + 1
    end
  end
  assert(announcements == 1, 'a resource must be announced exactly once, got ' .. tostring(announcements))
  assert(P.recordClientWeaponWitness(1, 'ox_inventory', 'WEAPON_BAT') == true)
  local second = 0
  for _, entry in ipairs(panelLogs) do
    if entry.message:find('ox_inventory', 1, true) then second = second + 1 end
  end
  assert(second == 1, 'each resource gets its own announcement')
  local warnings = 0
  for _, entry in ipairs(panelLogs) do
    if entry.severity == 'warning' then warnings = warnings + 1 end
  end
  assert(warnings == 1, 'budget exhaustion must warn exactly once per window, got ' .. tostring(warnings))
  -- Strict mode is what actually closes the client attribution path: a forged observation must not
  -- mint anything, and it must be refused before any budget state is touched, so a flood cannot
  -- even be used to probe the budget.
  strictMode = true
  local pushedBeforeStrict = #pushed
  P.clientWeaponWitnesses[1] = nil
  assert(P.recordClientWeaponWitness(1, 'qb-weapons', 'WEAPON_CARBINERIFLE') == false,
    'strict mode must refuse the client attribution')
  assert(#pushed == pushedBeforeStrict, 'a refused claim must not reach the client')
  assert(P.clientWeaponWitnesses[1] == nil, 'strict mode must refuse before any budget state exists')
  strictMode = false
`;
assert.equal(lauxlib.luaL_loadstring(weaponVm, to_luastring(weaponVector)), 0);
assert.equal(
  lua.lua_pcall(weaponVm, 0, 0, 0),
  0,
  `client weapon witness vector failed: ${lua.lua_tojsstring(weaponVm, -1)}`,
);

assert.match(ingressHandlers, /serverMatch \|\| clientMatchCount >= 2/);
assert.match(ingressHandlers, /banIdentifierAlias\.upsert/);

// The signature consumes exactly three fresh, validated, sorted string identifiers.
const liveStateSource = server.slice(server.indexOf("local function sanitizeClientLiveState(data, src)"),
  server.indexOf("\nlocal PLAYER_LIVE_STATE_DEVLOG = {"));
const directSignature = "state.identifierSignature = identifiers[1].value .. '|' .. identifiers[2].value\n"
  + "                .. '|' .. identifiers[3].value";
assert.ok(liveStateSource.includes(directSignature));
const previousLiveState = liveStateSource.replace("sanitizeClientLiveState", "previousSanitizeClientLiveState")
  .replace(directSignature, "local signatureParts = {}\n"
    + "            for index = 1, #identifiers do signatureParts[index] = identifiers[index].value end\n"
    + "            state.identifierSignature = table.concat(signatureParts, '|')");
const liveStateVector = `
  local standardTable = table
  local concatCalls, comparisons = 0, 0
  local table = {
    sort = function(values, compare)
      return standardTable.sort(values, function(a, b)
        comparisons = comparisons + 1
        return compare(a, b)
      end)
    end,
    concat = function(...) concatCalls = concatCalls + 1; return standardTable.concat(...) end,
  }
  ${liveStateSource}
  ${previousLiveState}
  local function equal(a, b)
    if type(a) ~= type(b) then return false end
    if type(a) ~= 'table' then return a == b end
    for k, v in pairs(a) do if not equal(v, b[k]) then return false end end
    for k in pairs(b) do if a[k] == nil then return false end end
    return true
  end
  local cases = 0
  local function check(data, expectedSignature, rejected)
    concatCalls, comparisons = 0, 0
    local previous = previousSanitizeClientLiveState(data)
    local oldConcat, oldComparisons = concatCalls, comparisons
    concatCalls, comparisons = 0, 0
    local current = sanitizeClientLiveState(data)
    assert(equal(previous, current), 'all sanitized fields must remain identical')
    assert(concatCalls == 0 and comparisons == oldComparisons, 'sorting remains unchanged')
    assert(oldConcat == (expectedSignature and 1 or 0), 'remove only the signature concat call')
    if rejected then assert(current == nil) else
      assert(current.identifierSignature == expectedSignature)
      if expectedSignature then
        assert(#current.extraIdentifiers == 3 and current.extraIdentifiers ~= data.extraIdentifiers)
        for _, entry in ipairs(current.extraIdentifiers) do
          for _, input in ipairs(data.extraIdentifiers) do assert(entry ~= input, 'retain fresh identifier records') end
        end
      else assert(current.extraIdentifiers == nil) end
    end
    cases = cases + 1
  end
  local ids = {}
  for _, prefix in ipairs({ 'fid:', 'sid:', 'sid2:' }) do
    for _, digit in ipairs({ '0', 'f' }) do
      ids[#ids + 1] = { type = prefix == 'fid:' and 'HWID' or 'OTHER', value = prefix .. string.rep(digit, 64) }
    end
  end
  for a = 1, #ids do for b = 1, #ids do for c = 1, #ids do
    if a ~= b and a ~= c and b ~= c then
      local sorted = { ids[a].value, ids[b].value, ids[c].value }
      standardTable.sort(sorted)
      check({ fps = 144.9, speed = 12.5, weapon = 'WEAPON_PISTOL', ammo = 9.8,
        vehicle = { model = 'adder', speed = 10, health = 997.5 },
        extraIdentifiers = { ids[a], ids[b], ids[c] } }, standardTable.concat(sorted, '|'))
    end
  end end end
  check({}, nil)
  check({ extraIdentifiers = {} }, nil)
  check({ extraIdentifiers = { ids[1] } }, nil)
  check({ extraIdentifiers = { ids[1], ids[2] } }, nil)
  check({ extraIdentifiers = { ids[1], ids[2], ids[3], ids[4] } }, nil)
  check({ extraIdentifiers = { ids[1], ids[1], ids[2] } }, nil, true)
  for _, invalid in ipairs({ false, 42, {}, { type = 'HWID', value = 'fid:' },
      { type = 'OTHER', value = ids[1].value }, { type = 'HWID', value = 'fid:' .. string.rep('G', 64) } }) do
    check({ extraIdentifiers = { ids[3], invalid, ids[4] } }, nil, true)
  end
  check(false, nil, true)
  assert(cases == 133)
`;
const liveStateVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(liveStateVm);
assert.equal(lauxlib.luaL_loadstring(liveStateVm, to_luastring(liveStateVector)), 0);
assert.equal(lua.lua_pcall(liveStateVm, 0, 0, 0), 0,
  `live-state signature equivalence failed: ${lua.lua_tojsstring(liveStateVm, -1)}`);
lua.lua_close(liveStateVm);
console.log("Live-state signatures: PASS (133 cases; one temporary table, loop and concat call removed)");

// Execute the production witness, ACK ledger and both admitted report carriers together.
const healthBlock = (start, end) => {
  const from = server.indexOf(start);
  const to = server.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `missing health-refill source boundary: ${start}`);
  return server.slice(from, to);
};
const healthWitnessSource = healthBlock(
  "function WailsSessionSecurityPrivate.recordClientHealthRefillWitness(", "WailsSessionSecurityPrivate.clientWeaponWitnesses = {}");
const healthAckSource = healthBlock("local function normalizeDetectionReportId(",
  "WailsSessionSecurityPrivate.disconnectClientSession = function(");
const healthHeartbeatSource = healthBlock("local function handleHeartbeatDetectionReportWitness(",
  "local function describeHeartbeatPacketValue(value)");
const healthSecureSource = healthBlock("local function isClientDetectionReady(",
  "local secureMessageHandlers = {");
const healthObservationSource = healthBlock("RegisterNetEvent('wails:installedActionObservation')",
  "WailsSessionSecurityPrivate.isInstalledEventProtectionReady = function(src)");
const healthTimerSource = healthBlock("function WailsSessionSecurityPrivate.timerDelta(",
  "function WailsSessionSecurityPrivate.ensureConnectionEpoch(");
const reportActionWindowSource = healthBlock("function WailsSessionSecurityPrivate.hasClientReportActionWindow(",
  "WailsSessionSecurityPrivate.allowedPedModelCache = { policy = nil, set = {} }");
const reportActionCategories = healthBlock("    clientReportActionCategories = {", "    installedActionNativeCategories = {");
const healthCategories = healthBlock("    installedActionNativeCategories = {", "    installedIntentNativeKinds = {");
const healthConstants = ["clientHealthRefillWitnessTtlMs", "clientHealthRefillWitnessBudget",
  "clientHealthRefillWitnessWindowMs", "maxReceivedDetectionReportIds", "timerModulus", "timerHalfRange"]
  .map((key) => {
    const entry = server.match(new RegExp(`^    ${key} = ([0-9]+),$`, "m"));
    assert.ok(entry, `missing ${key}`);
    return `${key} = ${entry[1]},`;
  }).join("\n");
for (const carrier of [healthHeartbeatSource, healthSecureSource]) {
  for (const gate of ["resolveDetectionConfig(", "clientReadyIssued", "reportConfig[detectionType] ~= true",
    "hasGameplayBypass(src, detectionType)", "hasClientReportActionWindow(src, detectionType, reason)"]) {
    assertOrdered(carrier, gate, "suppressInstalledHealthRefillReport(");
  }
}
assertOrdered(healthObservationSource, "matchesCurrentPublicSession(", "recordClientHealthRefillWitness(");
assertOrdered(healthObservationSource, "isInstalledIntegrationResource(originResource)", "recordClientHealthRefillWitness(");
const healthOuterSecure = healthBlock("AddEventHandler(Wails.internalEvent('wails:transport:v2:message'),",
  "RegisterServerEvent('wails:bootstrapCompromised')");
for (const gate of ["guardInternalEvent(", "meta.sessionId ~= state.transportSessionId",
  "meta.epoch ~= state.transportSessionEpoch", "state.connectionEpoch ~= WailsSessionSecurityPrivate.connectionEpochs[src]"]) {
  assertOrdered(healthOuterSecure, gate, "handler(src, body, meta)");
}
const healthOuterHeartbeat = healthBlock("AddEventHandler('machmaldieseseinedingoderso',",
  "AddEventHandler(Wails.internalEvent('wails:transport:v2:violation'),");
assertOrdered(healthOuterHeartbeat, "matchesCurrentPublicSession(", "handleHeartbeatDetectionReportWitness(src, reportWitness)");
assertOrdered(healthOuterHeartbeat, "if not expectedTag or expectedTag ~= tag then",
  "handleHeartbeatDetectionReportWitness(src, reportWitness)");
const healthDrop = healthBlock("AddEventHandler('playerDropped', function()",
  "function WailsSessionSecurityPrivate.reviveRecentVictims(");
const healthCleanup = healthBlock("    local function clearPlayerState(src)", "    local function strikeState(");
const healthDropLines = ["WailsSessionSecurityPrivate.clientHealthRefillWitnesses[src] = nil",
  "receivedDetectionReportIds[src] = nil"].map((line) => {
  assert.ok(healthDrop.includes(line), `missing disconnect cleanup: ${line}`);
  return line;
}).join("\n");
assert.ok(healthCleanup.includes("WailsSessionSecurityPrivate.clientHealthRefillWitnesses[src] = nil"));
const healthVector = `
  local now, installed, allowed, sessionValid, bypass, grant, missingPolicy
  local acks, bans, faults, suppressCalls, observed
  local receivedDetectionReportIds, sessionTokens, crossChannelLiveness, detectionConfig
  local WailsSessionSecurityPrivate = { ${healthConstants} ${healthCategories} }
  local P = WailsSessionSecurityPrivate
  function GetGameTimer() return now end
  function logPlayerDev() end
  function allowRequest() return allowed end
  function TriggerClientEvent(event, src, token, id)
    assert(event == 'wails:detection-report:ack' and token == sessionTokens[src])
    acks[#acks + 1] = { src = src, id = id }
  end
  function reportAndBanPlayer(src, kind, reason, flag, callback)
    assert(flag == false and type(callback) == 'function')
    bans[#bans + 1] = { src = src, kind = kind, reason = reason }
  end
  P.isInstalledIntegrationResource = function(resource) return installed[resource] == true end
  P.matchesCurrentPublicSession = function(src, token, id, epoch)
    return sessionValid and src == 1 and token == 'token' and id == 'transport' and epoch == 7
  end
  P.resolveDetectionConfig = function() if not missingPolicy then return detectionConfig end end
  P.hasGameplayBypass = function() return bypass end
  P.hasClientReportActionWindow = function() return grant end
  P.isAlwaysOnClientReport = function() return false end
  P.boundedPublicDiagnostic = function(value) return value end
  P.disconnectClientSession = function(src, why) faults[#faults + 1] = why; return false end
  P.recordClientMovementWitness = function() end
  P.recordClientAppearanceWitness = function() end
  P.recordClientWeaponWitness = function() end
  -- AntiSelfRevive's gate lives ahead of the extracted region (test-server-lanes.mjs runs it).
  P.reviveWitnesses = {}
  P.noteRevivePathWitnessed = function() end
  -- Defined ahead of the extracted region; it returns false for every type but AntiWeaponSpawner,
  -- and this vector only reports health types (test-weapon-arbitration.mjs runs the real one).
  P.arbitrateWeaponInventoryReport = function(_, kind) assert(kind ~= 'AntiWeaponSpawner'); return false end
  P.arbitrateEntityCreatorReport = function(_, kind) assert(kind ~= 'AntiSpawnIsolatedVehicles' and kind ~= 'AntiMonitorInjection'); return false end
  P.arbitrateVehicleCollapseReport = function(_, kind) assert(kind ~= 'AntiVehicleExplode'); return false end
  P.arbitrateForeignAttachReport = function(_, kind) assert(kind ~= 'Magneto' and kind ~= 'AntiAttachVehicles'); return false end
  function RegisterNetEvent() end
  function AddEventHandler(name, callback) assert(name == 'wails:installedActionObservation'); observed = callback end
  ${healthTimerSource}
  ${healthWitnessSource}
  ${healthAckSource}
  ${healthHeartbeatSource}
  ${healthSecureSource}
  ${healthObservationSource}
  local suppress = P.suppressInstalledHealthRefillReport
  P.suppressInstalledHealthRefillReport = function(...)
    suppressCalls = suppressCalls + 1
    return suppress(...)
  end
  local function reset()
    now, installed, allowed, sessionValid = 0, { framework = true }, true, true
    bypass, grant, missingPolicy = false, false, false
    acks, bans, faults, suppressCalls = {}, {}, {}, 0
    P.clientHealthRefillWitnesses, P.connectionEpochs = {}, { [1] = 7, [2] = 8 }
    P.detectionConfigRevision = 2
    receivedDetectionReportIds, sessionTokens = {}, { [1] = 'token', [2] = 'other' }
    crossChannelLiveness = { [1] = { clientReadyIssued = true } }
    detectionConfig = { AntiInfiniteRefill = true, GodMode = true }
    source = 1
  end
  local function record(native)
    if native == nil then native = 'SetEntityHealth' end
    return P.recordClientHealthRefillWitness(1, 'framework', native)
  end
  local function spent() return P.clientHealthRefillWitnesses[1].spent end
  local function reason(delta) return 'Player tried to use infinite refill (V80): ' .. (delta or '40') end
  local function deliver(carrier, id, text, revision, kind)
    id, text, revision, kind = id or '1', text or reason(), revision or 1, kind or 'AntiInfiniteRefill'
    if carrier == 'secure' then
      return handleSecureDetectionReport(1, { reportId = id, detectionType = kind,
        reason = text, configRevision = revision })
    end
    return handleHeartbeatDetectionReportWitness(1, id .. ',' .. revision .. ',' .. kind .. ',' .. text:gsub(' ', '?'))
  end
  assert(P.clientHealthRefillWitnessTtlMs == 8000 and P.clientHealthRefillWitnessBudget == 6
    and P.clientHealthRefillWitnessWindowMs == 60000 and P.maxReceivedDetectionReportIds == 64)
  for _, native in ipairs({ 'SetEntityHealth', 'ResurrectPed', 'ReviveInjuredPed', 'NetworkResurrectLocalPlayer' }) do
    reset(); observed('framework', native, false, 'token', 'transport', 7)
    assert(spent() == 0 and P.consumeClientHealthRefillWitness(1) and spent() == 1)
    assert(not P.consumeClientHealthRefillWitness(1), 'single observation must be single-use')
  end
  for _, native in ipairs({ false, 42, {}, '', 'SetPedArmour', 'AddArmourToPed', 'SetEntityInvincible',
      'SetPlayerInvincible', 'SetEntityProofs', 'SetEntityCanBeDamaged', 'SetPedMaxHealth' }) do
    reset(); assert(not record(native)); observed('framework', native, {}, 'token', 'transport', 7)
    assert(P.clientHealthRefillWitnesses[1] == nil and not P.consumeClientHealthRefillWitness(1))
  end
  reset(); assert(not P.recordClientHealthRefillWitness(1, 'framework', nil))
  assert(not P.recordClientHealthRefillWitness(3, 'framework', 'SetEntityHealth'))
  for _, invalid in ipairs({ 'session', 'rate', 'resource', 'token', 'transport', 'epoch' }) do
    reset(); sessionValid = invalid ~= 'session'; allowed = invalid ~= 'rate'
    if invalid == 'resource' then installed.framework = false end
    observed('framework', 'SetEntityHealth', {}, invalid == 'token' and 'bad' or 'token',
      invalid == 'transport' and 'bad' or 'transport', invalid == 'epoch' and 8 or 7)
    assert(P.clientHealthRefillWitnesses[1] == nil, invalid .. ' must fail before recording')
  end
  for _, resource in ipairs({ false, 23, {}, '', 'uninstalled' }) do
    reset(); observed(resource, 'SetEntityHealth', {}, 'token', 'transport', 7)
    assert(P.clientHealthRefillWitnesses[1] == nil)
  end
  reset(); observed(nil, 'SetEntityHealth', {}, 'token', 'transport', 7)
  assert(P.clientHealthRefillWitnesses[1] == nil)
  for _, delay in ipairs({ 7999, 8000, 8001 }) do
    for _, start in ipairs({ 0, 4294963296, -4000 }) do
      reset(); now = start; assert(record()); now = (start + delay) % P.timerModulus
      assert(P.consumeClientHealthRefillWitness(1) == (delay < 8000), 'TTL including wrap')
      assert(not P.consumeClientHealthRefillWitness(1))
    end
  end
  reset(); assert(record()); local same = P.clientHealthRefillWitnesses[1]
  for i = 1, 20 do now = i * 100; assert(record()); assert(P.clientHealthRefillWitnesses[1] == same) end
  now = 9000; assert(P.consumeClientHealthRefillWitness(1) and spent() == 1)
  assert(not P.consumeClientHealthRefillWitness(1), 'refresh must not stack')
  for _, boundary in ipairs({ 59999, 60000 }) do
    reset()
    for i = 1, 6 do assert(record() and P.consumeClientHealthRefillWitness(1)) end
    assert(spent() == 6); assert(record()); assert(not P.consumeClientHealthRefillWitness(1))
    now = boundary; assert(record())
    assert(P.consumeClientHealthRefillWitness(1) == (boundary == 60000), 'budget reset boundary')
  end
  reset(); for i = 1, 6 do assert(record() and P.consumeClientHealthRefillWitness(1)) end
  now = 59999; assert(record()); now = 60000
  assert(P.consumeClientHealthRefillWitness(1) and spent() == 1, 'consumer must reset elapsed window too')
  reset(); assert(record()); installed.framework = false
  assert(not P.consumeClientHealthRefillWitness(1)); installed.framework = true
  assert(not P.consumeClientHealthRefillWitness(1), 'resource restart cannot resurrect spent/invalidated witness')
  reset(); assert(record()); P.connectionEpochs[1] = 9
  assert(not P.consumeClientHealthRefillWitness(1)); assert(record())
  assert(P.consumeClientHealthRefillWitness(1) and spent() == 1)
  reset(); assert(record()); assert(not P.consumeClientHealthRefillWitness(2)); P.connectionEpochs[1] = nil
  assert(not P.consumeClientHealthRefillWitness(1))
  for _, delta in ipairs({ '40', '41', '200' }) do
    for _, sanitized in ipairs({ false, true }) do
      reset(); assert(record()); local text = reason(delta); if sanitized then text = text:gsub(' ', '?') end
      assert(suppress(1, 'AntiInfiniteRefill', text, '1', 1) and #acks == 1 and spent() == 1)
      assert(receivedDetectionReportIds[1].healthRefillReports['1'].canonicalReason == 'health-refill:' .. delta)
    end
  end
  for _, text in ipairs({ false, 12, {}, '', reason('39'), reason('201'), reason('40.0'), reason('-40'),
      reason('+40'), reason('1e2'), reason() .. ' ', 'prefix ' .. reason(),
      'Player?tried to use infinite refill (V80): 40', 'Player tried to use infinite refill (V81)',
      string.rep('a', 129) }) do
    reset(); assert(record()); assert(not suppress(1, 'AntiInfiniteRefill', text, '1', 1))
    assert(#acks == 0 and spent() == 0 and P.consumeClientHealthRefillWitness(1))
  end
  for _, invalid in ipairs({ { false, 1 }, { '', 1 }, { 'a', 1 }, { string.rep('1', 21), 1 },
      { '1', false }, { '1', '1' }, { '1', 0 }, { '1', 1.5 }, { '1', 1000000000001 } }) do
    reset(); assert(record()); assert(not suppress(1, 'AntiInfiniteRefill', reason(), invalid[1], invalid[2]))
    assert(#acks == 0 and spent() == 0)
  end
  reset(); assert(record()); assert(not suppress(1, 'GodMode', reason(), '1', 1))
  assert(not suppress(1, 'AntiInfiniteRefill', nil, '1', 1)); assert(spent() == 0)
  for _, first in ipairs({ 'secure', 'heartbeat' }) do
    local second = first == 'secure' and 'heartbeat' or 'secure'
    reset(); assert(record()); deliver(first); assert(#bans == 0 and #acks == 1 and spent() == 1)
    assert(record()); now = 9000; deliver(second)
    assert(#bans == 0 and #acks == 2 and spent() == 1, 'cross-carrier replay needs no live witness')
    for _, mismatch in ipairs({ 'reason', 'revision', 'kind' }) do
      reset(); assert(record()); deliver(first); assert(record())
      deliver(second, '1', mismatch == 'reason' and reason('41') or reason(),
        mismatch == 'revision' and 2 or 1, mismatch == 'kind' and 'GodMode' or 'AntiInfiniteRefill')
      assert(#bans == 1 and #acks == 1 and spent() == 1, 'ACK ID must bind reason, revision and type')
      assert(P.consumeClientHealthRefillWitness(1), 'mismatch must not consume another witness')
    end
    for _, exemption in ipairs({ 'grant', 'bypass' }) do
      reset(); grant, bypass = exemption == 'grant', exemption == 'bypass'; deliver(first)
      assert(#acks == 1 and suppressCalls == 0 and P.clientHealthRefillWitnesses[1] == nil)
      grant, bypass, now = false, false, 9000; deliver(second)
      assert(#acks == 2 and #bans == 0 and receivedDetectionReportIds[1].healthRefillReports['1'],
        'server grant/bypass ACK remains bound after grant expires')
    end
    reset(); markReceivedDetectionReportId(1, '1'); assert(record()); deliver(first)
    assert(#bans == 1 and #acks == 0 and spent() == 0, 'foreign ACK ID cannot silence health report')
    for _, text in ipairs({ reason(), 'Player tried to use infinite refill (V81)' }) do
      reset(); if text ~= reason() then assert(record()) end
      deliver(first, '1', text); assert(#bans == 1 and #acks == 0)
      if text ~= reason() then assert(spent() == 0) end
    end
    for _, gate in ipairs({ 'ready', 'policy', 'missing', 'future' }) do
      reset(); assert(record())
      if gate == 'ready' then crossChannelLiveness[1].clientReadyIssued = false end
      if gate == 'policy' then detectionConfig.AntiInfiniteRefill = false end
      if gate == 'missing' then missingPolicy = true end
      deliver(first, '1', reason(), gate == 'future' and 3 or 1)
      assert(suppressCalls == 0 and spent() == 0 and #acks == 0 and #bans == 0, gate .. ' must precede exception')
    end
    for _, gate in ipairs({ 'ready', 'policy', 'missing' }) do
      reset(); assert(record()); deliver(first); suppressCalls = 0
      if gate == 'ready' then crossChannelLiveness[1].clientReadyIssued = false end
      if gate == 'policy' then detectionConfig.AntiInfiniteRefill = false end
      if gate == 'missing' then missingPolicy = true end
      deliver(second)
      assert(suppressCalls == 0 and spent() == 1 and #acks == 1 and #bans == 0,
        'previous health ACK must not bypass fresh readiness/policy checks')
    end
  end
  reset(); assert(record()); allowed = false; deliver('secure')
  assert(suppressCalls == 0 and spent() == 0 and #acks == 0 and #bans == 0)
  reset(); assert(record()); deliver('secure')
  for i = 1, 5 do
    local ok = deliver('heartbeat'); assert(ok == (i < 5))
    assert(#faults == (i == 5 and 1 or 0) and spent() == 1 and #acks == i + 1)
  end
  assert(faults[1]:find('acknowledgement stalled', 1, true))
  reset(); markReceivedDetectionReportId(1, '1')
  for i = 1, 5 do
    assert(deliver('heartbeat', '1', 'ordinary', 1, 'GodMode') == (i < 5))
  end
  assert(#faults == 1 and #acks == 5 and #bans == 0, 'non-health ACK stall remains unchanged')
  reset(); assert(record()); deliver('secure')
  for i = 2, 65 do markReceivedDetectionReportId(1, tostring(i)) end
  local ledger = receivedDetectionReportIds[1]
  assert(#ledger.order == 64 and ledger.ids['1'] == nil and ledger.healthRefillReports['1'] == nil
    and ledger.ackWitnessCounts['1'] == nil and ledger.ids['2'] and ledger.ids['65'])
  deliver('heartbeat'); assert(#bans == 1 and #acks == 1, 'evicted IDs no longer authorize replay')
  reset(); assert(record()); deliver('secure'); assert(record()); local src = 1
  ${healthDropLines}
  assert(receivedDetectionReportIds[1] == nil and not P.consumeClientHealthRefillWitness(1))
  assert(record())
  ${healthCleanup.match(/WailsSessionSecurityPrivate\.clientHealthRefillWitnesses\[src\] = nil/)[0]}
  assert(not P.consumeClientHealthRefillWitness(1))

  ${reportActionWindowSource}
  P.clientReportActionCategories = ({ ${reportActionCategories} }).clientReportActionCategories
  for _, carrier in ipairs({ 'secure', 'heartbeat' }) do
    for _, action in ipairs({ 'none', 'movement', 'vehicle', 'tutorial' }) do
      reset(); detectionConfig.AntiSoloSession = true
      P.hasInstalledPersistentDetection = function() return false end
      P.clientReportActionWindows = { [1] = { [action] = { connectionEpoch = 7, expiresAt = 3000 } } }
      deliver(carrier, '1', 'Player tried to use solo session (V118)', 1, 'AntiSoloSession')
      assert(#bans == (action == 'tutorial' and 0 or 1), 'only the tutorial grant suppresses Solo Session')
    end
    reset(); detectionConfig.AntiSoloSession = true; bypass = true
    P.hasInstalledPersistentDetection = function() return false end; P.clientReportActionWindows = {}
    deliver(carrier, '1', 'Player tried to use solo session (V118)', 1, 'AntiSoloSession')
    assert(#bans == 0 and #acks == 1, 'Solo Session respects Panel bypass')
    reset(); detectionConfig.AntiSoloSession = true
    P.hasInstalledPersistentDetection = function(_, name) return name == 'AntiSoloSession' end
    deliver(carrier, '1', 'Player tried to use solo session (V118)', 1, 'AntiSoloSession')
    assert(#bans == 0 and #acks == 1, 'Solo Session respects installed tutorial state')
  end
  for _, carrier in ipairs({ 'secure', 'heartbeat' }) do
    for _, case in ipairs({
      { name = 'absent', suppress = false },
      { name = 'persistent', persistent = true, suppress = true },
      { name = 'short vehicle grant', expiresAt = 3000, epoch = 7, suppress = true },
      { name = 'expired vehicle grant', expiresAt = 0, epoch = 7, suppress = false },
      { name = 'old connection grant', expiresAt = 3000, epoch = 6, suppress = false },
    }) do
      reset()
      P.hasInstalledPersistentDetection = function() return case.persistent == true end
      P.clientReportActionWindows = { [1] = {} }
      if case.expiresAt ~= nil then
        P.clientReportActionWindows[1].vehicle = { connectionEpoch = case.epoch, expiresAt = case.expiresAt }
      end
      detectionConfig.AntiVehicleModifications = true
      deliver(carrier, '1', 'Vehicle modification: Top Speed', 1, 'AntiVehicleModifications')
      assert(#bans == (case.suppress and 0 or 1) and #acks == (case.suppress and 1 or 0) and #faults == 0,
        'vehicle modification installer scope: ' .. carrier .. '/' .. case.name)
      P.clientReportActionWindows[1].vehicle = { connectionEpoch = 7, expiresAt = 3000 }
      assert(P.hasClientReportActionWindow(1, 'AntiVehicleRepair'), 'other installer exceptions must remain')
      reset(); bypass = true; detectionConfig.AntiVehicleModifications = true
      P.hasInstalledPersistentDetection = function() return false end
      P.clientReportActionWindows = {}
      deliver(carrier, '1', 'Vehicle modification: Top Speed', 1, 'AntiVehicleModifications')
      assert(#bans == 0 and #acks == 1 and #faults == 0, 'explicit Panel bypass must remain')
    end
  end
`;
const healthVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(healthVm);
assert.equal(lauxlib.luaL_loadstring(healthVm, to_luastring(healthVector)), 0,
  `health-refill vector failed to compile: ${lua.lua_tojsstring(healthVm, -1)}`);
const healthStatus = lua.lua_pcall(healthVm, 0, 0, 0);
const healthError = healthStatus ? lua.lua_tojsstring(healthVm, -1) : "";
const healthErrorLine = Number(healthError.match(/\]:(\d+):/)?.[1]);
assert.equal(healthStatus, 0,
  `health-refill installer/ACK regression: ${healthError}\n${healthVector.split("\n").slice(healthErrorLine - 2, healthErrorLine + 1).join("\n")}`);
lua.lua_close(healthVm);
for (const [label, original, mutation] of [
  ["TTL boundary", "state.expiresAt = (now + WailsSessionSecurityPrivate.clientHealthRefillWitnessTtlMs)",
    "state.expiresAt = (now + WailsSessionSecurityPrivate.clientHealthRefillWitnessTtlMs + 1)"],
  ["budget boundary", "if state.spent >= WailsSessionSecurityPrivate.clientHealthRefillWitnessBudget then",
    "if state.spent > WailsSessionSecurityPrivate.clientHealthRefillWitnessBudget then"],
  ["reason binding", "previous.canonicalReason ~= canonicalReason or ", ""],
  ["health-only type", "detectionType ~= 'AntiInfiniteRefill' or ", ""],
]) {
  assert.equal(healthVector.split(original).length, 2, `mutation target must be unique: ${label}`);
  const mutationVm = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(mutationVm);
  assert.equal(lauxlib.luaL_loadstring(mutationVm, to_luastring(healthVector.replace(original, mutation))), 0);
  assert.notEqual(lua.lua_pcall(mutationVm, 0, 0, 0), 0, `health-refill vector missed mutation: ${label}`);
  lua.lua_close(mutationVm);
}
console.log("Health-refill installer witnesses: PASS (real observers, TTL/budget, both carriers, ACK binding/eviction/cleanup)");

const vehicleSource = (start, end, from = 0) => {
  const first = client.indexOf(start, from);
  const last = client.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, `missing vehicle source: ${start}`);
  return client.slice(first, last);
};
const { header: vehiclePrefix, tail: vehicleSuffix } = legacyMainHarness(client);
const vehicleBody = vehicleSource("                    do\n                        local vehicleDetectionEnabled = enabled('AntiVehicleModifications')",
  "                    if inVehicle then");
const vehicleNative = vehicleSource("    local native = function(name, fallback, ...) LPH_ATTRIBUTES(PRESET(FAST))",
  "    local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer)");
const vehicleGate = vehicleSource("                    local inVehicle = ",
  "                    local vehicleSpeed =", client.indexOf("        local sliceSnapshot = {}"));
const soloBody = vehicleSource("                    if enabled('AntiSoloSession') then",
  "\n\n                    if Trusted.PROFILER_SCOPES then legacySection('legacy:voice') end");
assert.doesNotMatch(soloBody, /print\(|confirm\(|RoutingBucket|TriggerServerEvent|hasGrant\(/);
const soloVector = `
local input, worker, detectionConfigRevision, now = {}, nil, 1, 0
local reports, reads, commits = 0, 0, {}
local Trusted = { type = type, math = math, pcall = pcall }
function Trusted.installedTutorialHeld(at) assert(at == now); return input.held == true end
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local protectedDynamicFunctions = {
  GetGameTimer = function() return now end,
  NetworkIsInTutorialSession = function()
    reads = reads + 1
    if input.fault then error('native failure') end
    return input.detected
  end,
}
local function enabled(name) assert(name == 'AntiSoloSession'); return input.enabled ~= false end
local function report(name, reason)
  assert(name == 'AntiSoloSession' and reason == 'Player tried to use solo session (V118)')
  reports = reports + 1
  return input.accepted ~= false
end
local threadRuntime = { create = function(fn) worker = coroutine.create(fn) end }
local function waitForGameplayDetection(name, delay)
  assert(name == 'legacyMain' and delay >= 1900 and delay <= 2100); coroutine.yield()
end
local function commitGameplayDetection(name, ok) commits[#commits + 1] = ok end
local suite = { states = {} } -- no weapon catalog, so the worker's weapon prefetch stays off here
local function privatePinnedNative() end
${vehicleNative}
${vehiclePrefix}
  local ped = input.ped or 1
  if input.early then return end
  ${soloBody}
  if input.workerFault then error('worker failure') end
${vehicleSuffix}
assert(coroutine.resume(worker))
local function step(values, elapsed)
  input = values or {}; now = (now + (elapsed or 5000)) % 4294967296
  detectionConfigRevision = input.revision or 1
  local before = reports; local ok, err = coroutine.resume(worker); assert(ok, err)
  return reports - before
end
local function fresh() step({enabled = false}); reports, reads = 0, 0 end
for _, positive in ipairs({true, 1}) do
  fresh(); assert(step({detected = positive}) == 1)
  assert(step({detected = positive}) == 0, 'one report per continuous tutorial session')
  assert(step({detected = positive == true and 1 or true}) == 0, 'representation changes are not a new session')
  assert(step({detected = false}) == 0); assert(step({detected = positive}) == 1)
  assert(step({detected = 0}) == 0); assert(step({detected = positive}) == 1)
  fresh(); assert(step({detected = positive, accepted = false}) == 1)
  assert(step({detected = positive}) == 1, 'rejected reports must retry')
  assert(step({detected = positive}) == 0)
end
fresh(); step({detected = false})
for i = 1, 4 do assert(step({detected = true}, 1000) == 0) end
assert(reads == 1); assert(step({detected = true}, 1000) == 1); assert(reads == 2)
for _, invalid in ipairs({ {}, {fault = true}, {detected = 'true'}, {detected = {}}, {detected = 2} }) do
  fresh(); assert(step(invalid) == 0); assert(step({detected = true}) == 1)
  assert(step(invalid) == 0); assert(step({detected = true}) == 0, 'invalid reads must not rearm an accepted report')
end
for _, reset in ipairs({ {enabled = false}, {early = true}, {workerFault = true} }) do
  fresh(); assert(step({detected = true}) == 1); step(reset)
  assert(step({detected = true}) == 1, 'interrupted worker must not retain a stale latch')
end
fresh(); step({detected = true}); assert(step({detected = true, revision = 2}) == 1)
fresh(); step({detected = true}); assert(step({detected = true, ped = 2}) == 1)
fresh(); now = 4294966296; step({detected = false}, 1)
assert(step({detected = true}, 4999) == 0); assert(step({detected = true}, 1) == 1)
fresh(); step({detected = true, enabled = false}); assert(reads == 0)
assert(step({detected = true}) == 1, 'enabling during an active session must detect it')
fresh(); assert(step({detected = true, held = true}) == 0, 'a session an integrated resource holds is not judged')
assert(step({detected = true, held = true}) == 0)
assert(step({detected = true}) == 1, 'once the hold ends the still-active session is judged')
`;
const soloVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(soloVm);
assert.equal(lauxlib.luaL_loadstring(soloVm, to_luastring(soloVector)), 0, lua.lua_tojsstring(soloVm, -1));
assert.equal(lua.lua_pcall(soloVm, 0, 0, 0), 0, lua.lua_tojsstring(soloVm, -1));
lua.lua_close(soloVm);
console.log("Tutorial session: PASS (native booleans, timing, edge/retry, context resets, both report carriers)");
const vehicleVector = `
local input, worker, reports, commits, detectionConfigRevision = {}, nil, {}, {}, 1
local trustedSessionState = { legacyDetectionPolicy = {} }
local nativeWatchExpectedEnabled, calls, logs = false, {}, {}
local Trusted = { type = type, math = math, string = string, table = table, pcall = pcall, tostring = tostring,
  installedVehiclePowerHeld = function(vehicle, now)
    assert(vehicle == input.vehicle)
    return input.scriptPower == true
  end }
local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
local function queueLiveStateDevLog(severity, message)
  if input.logError then error('diagnostic sink failed') end
  assert(severity == 'dev' and #message <= 512)
  logs[#logs + 1] = message
end
local threadRuntime = { create = function(fn) worker = coroutine.create(fn) end }
local function waitForGameplayDetection(name, delay)
  assert(name == 'legacyMain' and delay >= 1900 and delay <= 2100)
  coroutine.yield()
end
local function commitGameplayDetection(name, ok) commits[#commits + 1] = ok end
local function enabled(name) assert(name == 'AntiVehicleModifications'); return input.enabled end
local function report(name, reason)
  assert(name == 'AntiVehicleModifications')
  reports[#reports + 1] = reason:find('(V123)', 1, true) and 'Top Speed' or 'Acceleration'
  return input.accepted ~= false
end
-- Same contract as the shipped confirm: strikes count inside a window that opens at the first strike, a
-- report resets them. Acceleration is the only caller here.
local strikes = {}
local function confirm(name, key, threshold, windowMs, reason, grant)
  assert(name == 'AntiVehicleModifications' and key == 'vehicle-modifier-acceleration'
    and threshold == 3 and windowMs == 9000 and grant == 'vehicle')
  local entry = strikes[key]
  if not entry or (input.now - entry.at) % 4294967296 > windowMs then
    entry = { at = input.now, count = 0 }
    strikes[key] = entry
  end
  entry.count = entry.count + 1
  if entry.count < threshold then return false end
  if report(name, reason) then strikes[key] = nil; return true end
  return false
end
local fields = { IsPedInAnyVehicle = 'inVehicle', GetVehiclePedIsIn = 'vehicle',
  IsVehicleRocketBoostActive = 'boost', GetEntityModel = 'model', GetEntityPitch = 'pitch',
  GetPedInVehicleSeat = 'driver', IsEntityDead = 'dead', IsThisModelACar = 'car', IsThisModelABike = 'bike',
  IsVehicleOnAllWheels = 'wheels', HasEntityCollidedWithAnything = 'collision', GetEntitySpeed = 'speed',
  GetVehicleModelEstimatedMaxSpeed = 'max', GetGameTimer = 'now' }
local protectedDynamicFunctions = {}
local suite = { states = {} } -- no weapon catalog, so the worker's weapon prefetch stays off here
local function privatePinnedNative() end
${vehicleNative}
${vehiclePrefix}
  local ped = input.ped
  if input.early then return end
  ${vehicleGate}
  ${vehicleBody}
  if input.throw then error('worker fault') end
${vehicleSuffix}
local defaults = { ped = 1, vehicle = 10, driver = 1, model = 101, pitch = 0.0, boost = false,
  dead = false, car = true, bike = false, wheels = true, collision = false, speed = 20.0, max = 60.0,
  now = 0, enabled = true, inVehicle = true }
local clock = 0
local function step(values)
  input = {}; for k, v in pairs(defaults) do input[k] = v end
  clock = clock + 1000; input.now = clock
  for k, v in pairs(values or {}) do input[k] = v end
  detectionConfigRevision = input.revision or 1
  nativeWatchExpectedEnabled = input.watch == true
  trustedSessionState.legacyDetectionPolicy.VehicleSpeedToleranceKmh = input.tolerance
  calls, logs = {}, {}
  for name, field in pairs(fields) do
    protectedDynamicFunctions[name] = nil
    if input.missing ~= name then
      protectedDynamicFunctions[name] = function(...)
        local arguments = { name, tostring(select('#', ...)) }
        for i = 1, select('#', ...) do arguments[#arguments + 1] = tostring(select(i, ...)) end
        calls[#calls + 1] = table.concat(arguments, ':')
        if name == 'GetVehicleModelEstimatedMaxSpeed' then assert((...) == input.model) end
        if input.failure == name then error('native failed: ' .. name) end
        if input.nilResult == name then return nil end
        return input[field]
      end
    end
  end
  local before = #reports
  local ok, err = coroutine.resume(worker); assert(ok, err)
  return #reports - before, reports[#reports]
end
local function fresh()
  step({ enabled = false }); reports = {}; strikes = {}
end
-- Acceleration is confirmed: one baseline sample, then samples that each gain 'jump' m/s in one second.
local function ramp(extra, from, jump, hits)
  fresh()
  local values, counts, why = {}, {}, nil
  for k, v in pairs(extra or {}) do values[k] = v end
  values.speed = from
  step(values)
  for i = 1, hits do
    values.speed = from + i * jump
    local n, reason = step(values)
    counts[i] = n
    if n > 0 then why = reason end
  end
  return counts, why
end
assert(coroutine.resume(worker))
fresh(); assert(step({speed = 90.0}) == 0); assert(step({speed = 90.0}) == 0)
local count, why = step({speed = 90.01}); assert(count == 1 and why == 'Top Speed')
for _, tolerance in ipairs({0, 36, 180, 500}) do
  local limit = 60 + tolerance / 3.6
  fresh(); step({speed = limit, tolerance = tolerance})
  assert(step({speed = limit, tolerance = tolerance}) == 0, 'exact configured limit is allowed')
  count, why = step({speed = limit + 0.01, tolerance = tolerance})
  assert(count == 1 and why == 'Top Speed', 'exceeding configured km/h margin must report')
end
fresh(); step({speed = 90, tolerance = -1}); assert(step({speed = 90, tolerance = -1}) == 0)
assert(step({speed = 90.01, tolerance = -1}) == 1, 'default retains original margin')
local counts, accelWhy = ramp({tolerance = 500}, 20, 16, 3)
assert(counts[1] == 0 and counts[2] == 0 and counts[3] == 1 and accelWhy == 'Acceleration',
  'speed tolerance must not disable acceleration checks, and acceleration needs three samples')
counts = ramp(nil, 20, 15.0, 3)
assert(counts[1] == 0 and counts[2] == 0 and counts[3] == 0, 'exactly 15 m/s2 is allowed')
counts, accelWhy = ramp(nil, 20, 15.01, 3)
assert(counts[1] == 0 and counts[2] == 0 and counts[3] == 1 and accelWhy == 'Acceleration',
  'just above 15 m/s2 counts, the third sample reports')
counts = ramp(nil, 20, 16, 2)
assert(counts[1] == 0 and counts[2] == 0, 'two accelerating samples never report')
-- The strikes live in a 9 s window that opens at the first one: hits spread wider restart the count.
fresh(); step({speed = 20}); assert(step({speed = 36}) == 0)
for _ = 1, 9 do assert(step({speed = 36}) == 0) end
assert(step({speed = 52}) == 0 and step({speed = 68}) == 0, 'hits more than 9 s apart restart the series')
assert(step({speed = 84}) == 1, 'and the restarted series still reports on its third hit')
-- A report resets the series.
counts = ramp(nil, 10, 16, 3)
assert(counts[3] == 1)
assert(step({speed = 74}) == 0 and step({speed = 90}) == 0, 'a report starts a fresh series')
fresh(); step({speed = 100, boost = true}); assert(step({speed = 100}) == 0)
assert(step({speed = 100}) == 0, 'rocket coast preserves top-speed exemption')
assert(step({speed = 116}) == 0 and step({speed = 132}) == 0, 'acceleration needs three samples while coasting too')
count, why = step({speed = 148}); assert(count == 1 and why == 'Acceleration')
step({speed = 80}); count, why = step({speed = 100}); assert(count == 1 and why == 'Top Speed')
-- Power an integrated script set on this vehicle is treated like the rocket boost: not judged while it
-- is held, the coast keeps the top-speed exemption, and the limit applies again after the vehicle slowed.
fresh(); step({speed = 100, scriptPower = true})
assert(step({speed = 140, scriptPower = true}) == 0 and step({speed = 180, scriptPower = true}) == 0
  and step({speed = 220, scriptPower = true}) == 0, 'a held script power state is never judged')
assert(step({speed = 220}) == 0 and step({speed = 220}) == 0, 'the coast after it keeps the exemption')
step({speed = 80}); count, why = step({speed = 100})
assert(count == 1 and why == 'Top Speed', 'once the vehicle slowed, the limit applies again')
for _, watch in ipairs({false, true}) do
  for _, inVehicle in ipairs({true, 1}) do
    for _, wheels in ipairs({true, 1}) do
      fresh()
      assert(step({watch = watch, inVehicle = inVehicle, wheels = wheels, car = 1, speed = 100}) == 0)
      assert(step({watch = watch, inVehicle = inVehicle, wheels = wheels, car = 1, speed = 100}) == 1,
        'positive native integers must reach the vehicle report')
      fresh()
      step({watch = watch, inVehicle = inVehicle, wheels = wheels, car = false, bike = 1, speed = 20})
      assert(step({watch = watch, inVehicle = inVehicle, wheels = wheels, car = false, bike = 1, speed = 36}) == 0)
      assert(step({watch = watch, inVehicle = inVehicle, wheels = wheels, car = false, bike = 1, speed = 52}) == 0)
      assert(step({watch = watch, inVehicle = inVehicle, wheels = wheels, car = false, bike = 1, speed = 68}) == 1,
        'positive native integers must reach the acceleration report')
    end
  end
  fresh(); step({watch = watch, speed = 100, boost = 1})
  assert(step({watch = watch, speed = 100}) == 0)
  assert(step({watch = watch, speed = 100}) == 0, 'integer rocket boost must preserve the coast exemption')
  assert(step({watch = watch, speed = 116}) == 0 and step({watch = watch, speed = 132}) == 0)
  assert(step({watch = watch, speed = 148}) == 1, 'rocket coast still checks acceleration')
end
for _, invalid in ipairs({ {driver = 2}, {dead = true}, {car = false}, {wheels = false},
  {collision = true}, {pitch = 5.0}, {pitch = -5.0}, {vehicle = 0}, {inVehicle = false},
  {nilResult = 'IsPedInAnyVehicle'}, {failure = 'IsPedInAnyVehicle'}, {missing = 'IsPedInAnyVehicle'},
  {nilResult = 'IsVehicleOnAllWheels'}, {failure = 'IsVehicleOnAllWheels'}, {missing = 'IsVehicleOnAllWheels'},
  {enabled = false}, {early = true},
  {speed = 0/0}, {speed = math.huge}, {speed = -1}, {max = 0/0}, {max = math.huge}, {now = 0/0},
  {failure = 'GetEntitySpeed'}, {failure = 'GetVehicleModelEstimatedMaxSpeed'}, {failure = 'GetGameTimer'},
  {failure = 'IsVehicleRocketBoostActive'}, {failure = 'GetEntityPitch'} }) do
  fresh(); step({speed = 10}); assert(step(invalid) == 0)
  assert(step({speed = 100}) == 0, 'invalid sample must break speed baseline')
end
fresh(); step({speed = 10}); assert(step({speed = 20, throw = true}) == 0)
assert(commits[#commits] == false); assert(step({speed = 100}) == 0, 'later worker fault clears private baseline')
for _, changed in ipairs({ {vehicle = 11, speed = 100}, {ped = 2, driver = 2, speed = 100},
  {revision = 2, speed = 100} }) do
  fresh(); step({speed = 10}); assert(step(changed) == 0, 'entity/policy continuity')
end
fresh(); step({speed = 10, now = 10000}); assert(step({speed = 100, now = 14000}) == 0)
fresh(); step({speed = 10, now = 10000}); assert(step({speed = 100, now = 10000}) == 0)
fresh(); step({speed = 10, now = 10000}); assert(step({speed = 100, now = 9999}) == 0)
fresh(); step({speed = 10, now = 4294966796})
assert(step({speed = 30, now = 500}) == 0 and step({speed = 50, now = 1500}) == 0)
assert(step({speed = 70, now = 2500}) == 1, 'a wrapped timer still counts acceleration')
fresh(); step({car = false, bike = true})
assert(step({car = false, bike = true, speed = 36}) == 0 and step({car = false, bike = true, speed = 52}) == 0)
assert(step({car = false, bike = true, speed = 68}) == 1)
fresh(); step({max = 0})
assert(step({max = 0, speed = 36}) == 0 and step({max = 0, speed = 52}) == 0)
count, why = step({max = 0, speed = 68}); assert(count == 1 and why == 'Acceleration')
fresh(); step({speed = 10, now = 10000})
assert(step({speed = 25.0, now = 10950}) == 0 and step({speed = 40.0, now = 11900}) == 0)
assert(step({speed = 55.0, now = 12850}) == 1, '950 ms apart is above the limit')
fresh(); step({speed = 10, now = 10000})
assert(step({speed = 25.0, now = 11050}) == 0 and step({speed = 40.0, now = 12100}) == 0)
assert(step({speed = 55.0, now = 13150}) == 0, '1050 ms apart is below the limit')

-- Independent transcription of the owner's sample (acceleration confirmed three times in 9 s since 2026-11-05), compared over ordinary native results.
local lastVehicle, lastSpeed, lastTime, boostVehicle = 0, 0.0, 0, 0
local referenceStrike
local function reference(s)
  local result
  if s.vehicle ~= boostVehicle then boostVehicle = 0 end
  if s.vehicle ~= 0 and s.boost then
    boostVehicle, lastVehicle = s.vehicle, 0
  elseif s.vehicle ~= 0 and s.driver == s.ped and not s.dead and (s.car or s.bike)
    and s.wheels and not s.collision and math.abs(s.pitch) < 5.0 then
    local elapsed = (s.now - lastTime) / 1000.0
    if s.max > 0.0 and s.speed <= s.max * 1.5 then boostVehicle = 0 end
    if s.vehicle == lastVehicle and elapsed > 0.0 and elapsed < 4.0 then
      local acceleration = (s.speed - lastSpeed) / elapsed
      local tooFast = boostVehicle ~= s.vehicle and s.max > 0.0 and s.speed > s.max * 1.5
      if tooFast then
        result = 'Top Speed'
      elseif acceleration > 15.0 then
        if not referenceStrike or (s.now - referenceStrike.at) % 4294967296 > 9000 then
          referenceStrike = { at = s.now, count = 0 }
        end
        referenceStrike.count = referenceStrike.count + 1
        if referenceStrike.count >= 3 then referenceStrike = nil; result = 'Acceleration' end
      end
    end
    lastVehicle, lastSpeed, lastTime = s.vehicle, s.speed, s.now
  else lastVehicle = 0 end
  return result
end
fresh(); local seed = 1234
local function choose(max) seed = (seed * 16807.0) % 2147483647; return seed % max end
for i = 1, 1200 do
  local values = { vehicle = choose(5) == 0 and 0 or 10 + choose(2), speed = choose(130) + 0.1,
    max = choose(3) == 0 and 0.0 or 60.0, boost = choose(8) == 0, driver = choose(8) == 0 and 2 or 1,
    dead = choose(12) == 0, wheels = choose(8) ~= 0, collision = choose(8) == 0, pitch = choose(7) * 1.0 }
  local n, actual = step(values); local expected = reference(input)
  assert(n == (expected and 1 or 0) and (not expected or actual == expected), 'owner sample mismatch ' .. i)
end

local probeSamples = {
  {speed = 20}, {speed = 100}, {speed = 100, accepted = false},
  {boost = true}, {boost = false}, {car = false, bike = true},
  {driver = 2}, {dead = true}, {wheels = false}, {collision = true}, {pitch = 5.0},
  {nilResult = 'IsVehicleRocketBoostActive'}, {nilResult = 'IsEntityDead'},
  {nilResult = 'HasEntityCollidedWithAnything'}, {nilResult = 'GetVehicleModelEstimatedMaxSpeed'},
  {missing = 'IsVehicleRocketBoostActive'}, {failure = 'IsVehicleRocketBoostActive'},
  {failure = 'GetEntitySpeed'}, {speed = 100}, {speed = 100},
  {vehicle = 0, inVehicle = false}, {enabled = false},
}
local withoutProbe = {}
for _, watch in ipairs({false, true}) do
  fresh()
  for i, sample in ipairs(probeSamples) do
    local values = { watch = watch, now = i * 1000 }
    for k, v in pairs(sample) do values[k] = v end
    local n, why = step(values)
    assert(commits[#commits], 'diagnostics must not fail the worker')
    local outcome = table.concat(calls, '|') .. '/' .. n .. '/' .. tostring(n > 0 and why)
    if watch then
      assert(outcome == withoutProbe[i], 'probe changed native calls or report at sample ' .. i)
      assert(#logs > 0)
    else
      withoutProbe[i] = outcome
      assert(#logs == 0, 'disabled diagnostics must not emit')
    end
    if sample.vehicle == 0 or sample.enabled == false then
      for _, call in ipairs(calls) do
        assert(call:match('^IsPedInAnyVehicle:') or call:match('^GetVehiclePedIsIn:'),
          'disabled/vehicle-zero must not add diagnostic measurements beyond the shared gate')
      end
    end
  end
end
for _, case in ipairs({
  { {}, 'boolean:false' },
  { {nilResult = 'IsVehicleRocketBoostActive'}, 'nil' },
  { {missing = 'IsVehicleRocketBoostActive'}, 'missing' },
  { {failure = 'IsVehicleRocketBoostActive'}, 'error' },
}) do
  case[1].watch = true; step(case[1])
  assert(table.concat(logs, ' '):find('IsVehicleRocketBoostActive=' .. case[2], 1, true))
end
fresh(); step({watch = true, speed = 10, logError = true})
assert(commits[#commits], 'failed diagnostic queue must not invalidate baseline')
assert(step({watch = true, speed = 100}) == 1)
assert(table.concat(logs, ' '):find('report=boolean:true', 1, true))
assert(step({watch = true, speed = 100, accepted = false}) == 1)
assert(table.concat(logs, ' '):find('report=boolean:false', 1, true))
step({watch = true, vehicle = 0, inVehicle = false})
assert(table.concat(logs, ' '):find('enabled=true inVehicle=false vehicle=0', 1, true))
`;
const vehicleVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(vehicleVm);
assert.equal(lauxlib.luaL_loadstring(vehicleVm, to_luastring(vehicleVector)), 0, lua.lua_tojsstring(vehicleVm, -1));
assert.equal(lua.lua_pcall(vehicleVm, 0, 0, 0), 0, lua.lua_tojsstring(vehicleVm, -1));
lua.lua_close(vehicleVm);
for (const native of ["ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier", "SetVehicleCheatPowerIncrease",
  "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount", "SetVehicleHandlingFloat"]) {
  assert.match(server, new RegExp(`${native} = \\{ detection = 'AntiVehicleModifications', [^\\n]+scope = 'vehicle'`));
}
assert.doesNotMatch(healthObservationSource, /AntiVehicleModifications|AntiSoloSession|recordInstalledPersistentState\(/);
const vehicleInstallerVector = `
local networkId, live = 100, true
local WailsSessionSecurityPrivate = {
  ${healthBlock("    installedPersistentNativeRules = {", "    maxConcurrentEvidenceCaptures =")}
  ${reportActionCategories}
  installedPersistentStates = {}, connectionEpochs = { [1] = 1 }, clientReportActionWindows = {},
}
local P = WailsSessionSecurityPrivate
P.ensureConnectionEpoch = function(id) return P.connectionEpochs[id] end
P.isInstalledIntegrationResource = function(resource) return live and resource == 'tuning' end
function GetResourceState() return live and 'started' or 'stopped' end
function GetPlayerPed() return 11 end
function GetVehiclePedIsIn() return 21 end
function NetworkGetNetworkIdFromEntity() return networkId end
${healthBlock("function WailsSessionSecurityPrivate.evaluateInstalledPersistentState(",
  "function WailsSessionSecurityPrivate.hasClientReportActionWindow(")}
${reportActionWindowSource}
for _, name in ipairs({ 'ModifyVehicleTopSpeed', 'SetVehicleEnginePowerMultiplier', 'SetVehicleCheatPowerIncrease',
  'SetVehicleEngineTorqueMultiplier', 'SetVehicleGravityAmount', 'SetVehicleHandlingFloat' }) do
  P.installedPersistentStates = {}; P.connectionEpochs[1] = 1; live = true; networkId = 100
  assert(P.recordInstalledPersistentState(1, name, {entityNetId = 100, value = 30}, 'tuning'))
  assert(P.hasInstalledPersistentDetection(1, 'AntiVehicleModifications'))
  assert(P.hasClientReportActionWindow(1, 'AntiVehicleModifications'), 'matching installed vehicle state must suppress')
  assert(not P.hasInstalledPersistentDetection(1, 'AntiVehicleGodmode'))
  networkId = 101; assert(not P.hasInstalledPersistentDetection(1, 'AntiVehicleModifications'))
  assert(not P.hasClientReportActionWindow(1, 'AntiVehicleModifications'), 'another vehicle must not be exempt')
  networkId = 100; P.connectionEpochs[1] = 2
  assert(not P.hasInstalledPersistentDetection(1, 'AntiVehicleModifications'))
  assert(not P.hasClientReportActionWindow(1, 'AntiVehicleModifications'), 'another connection must not be exempt')
  P.connectionEpochs[1] = 1; live = false
  assert(not P.hasInstalledPersistentDetection(1, 'AntiVehicleModifications'))
  assert(not P.hasClientReportActionWindow(1, 'AntiVehicleModifications'), 'stopped resource must not grant an exemption')
  live = true; assert(not P.hasInstalledPersistentDetection(1, 'AntiVehicleModifications'))
  assert(not P.recordInstalledPersistentState(1, name, {entityNetId = 0, value = 30}, 'tuning'))
  assert(P.recordInstalledPersistentState(1, name, {entityNetId = 100, value = 30}, 'tuning'))
  if name ~= 'SetVehicleHandlingFloat' then
    assert(P.recordInstalledPersistentState(1, name,
      {entityNetId = 100, value = name == 'SetVehicleGravityAmount' and 9.8 or 1.0}, 'tuning'))
    assert(not P.hasInstalledPersistentDetection(1, 'AntiVehicleModifications'), 'restored native must revoke exception')
    assert(not P.hasClientReportActionWindow(1, 'AntiVehicleModifications'), 'revoked native state must not suppress')
  end
end
P.installedPersistentStates = {}; P.connectionEpochs[1] = 1; live = true
assert(P.recordInstalledPersistentState(1, 'NetworkStartSoloTutorialSession', true, 'tuning'))
assert(P.hasClientReportActionWindow(1, 'AntiSoloSession'))
assert(not P.hasClientReportActionWindow(1, 'AntiVehicleModifications'))
assert(P.recordInstalledPersistentState(1, 'NetworkEndTutorialSession', false, 'tuning'))
assert(not P.hasClientReportActionWindow(1, 'AntiSoloSession'), 'tutorial end revokes the installed state')
assert(P.recordInstalledPersistentState(1, 'NetworkStartSoloTutorialSession', true, 'tuning'))
P.connectionEpochs[1] = 2; assert(not P.hasClientReportActionWindow(1, 'AntiSoloSession'))
P.connectionEpochs[1] = 1; live = false; assert(not P.hasClientReportActionWindow(1, 'AntiSoloSession'))
`;
const vehicleInstallerVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(vehicleInstallerVm);
assert.equal(lauxlib.luaL_loadstring(vehicleInstallerVm, to_luastring(vehicleInstallerVector)), 0,
  lua.lua_tojsstring(vehicleInstallerVm, -1));
assert.equal(lua.lua_pcall(vehicleInstallerVm, 0, 0, 0), 0, lua.lua_tojsstring(vehicleInstallerVm, -1));
lua.lua_close(vehicleInstallerVm);
console.log("Vehicle modifications: PASS (worker context, boundaries/boost/faults, 1200 owner-reference samples, probe call/report parity and sink faults, installer scope)");

console.log("server authority, attribution, low-rate and ban-alias vectors: PASS");
