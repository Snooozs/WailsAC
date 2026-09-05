#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Source assertions below match on line boundaries. A Windows checkout with core.autocrlf=true
// delivers these files with CRLF, which would make every such match silently fail rather than
// report a real ordering problem, so normalise once here instead of per assertion.
const toLf = (text) => text.split("\r\n").join("\n");
const server = toLf(fs.readFileSync(path.join(root, "Wails", "stuff", "server", "server.lua"), "utf8"));
const client = toLf(fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8"));
const ingressHandlers = toLf(fs.readFileSync(path.join(root, "Panel", "apps", "ingress-api", "src", "handlers.ts"), "utf8"));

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

// The Panel deliberately keeps the AntiSoloSession option for a future replacement, but the
// current resource must not run the removed routing-bucket worker or expose its ban path.
assert.doesNotMatch(server, /AntiSoloSession/);
assert.doesNotMatch(client, /AntiSoloSession/);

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

// State-bag inventory: Wails pins writes for identity protection. The sole read is a disabled-by-
// default crash-payload witness restricted to the local player's replicated bag; it never grants
// gameplay authority. Server gameplay logic still consumes no state-bag value.
assert.match(client, /'SetStateBagValue'/);
assert.match(client, /AddStateBagChangeHandler/);
assert.match(client, /'lib:progressProps'/);
assert.match(client, /replicated ~= true/);
assert.match(client, /sourcePlayer ~= native\('PlayerId', -2\)/);
assert.doesNotMatch(server, /AddStateBagChangeHandler/);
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
const bypassSource = server.slice(
  server.indexOf("function WailsSessionSecurityPrivate.hasGameplayBypass(src, detectionType)"),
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
  return true
`;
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
  server.indexOf("--- Creates the per-player watchdog state"),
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
// connection epoch and live installer marker.
const witnessSource = server.slice(
  server.indexOf("function WailsSessionSecurityPrivate.recordClientMovementWitness(target, originResource)"),
  server.indexOf("function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)"),
);
assert.ok(witnessSource.includes("consumeClientMovementWitness"));
const witnessVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(witnessVm);
const witnessVector = `
  local now = 0
  function GetGameTimer() return now end
  -- consumeClientMovementWitness names its refusal reason on the dev channel now; the vector
  -- only cares about the decision, so a sink is enough.
  function logPlayerDev() end
  WailsSessionSecurityPrivate = {
    clientMovementWitnesses = {}, clientMovementWitnessTtlMs = 5000,
    clientMovementWitnessBudget = 4, clientMovementWitnessWindowMs = 60000,
    connectionEpochs = { [1] = 7 }, timerModulus = 4294967296,
    timerElapsed = function(a, b) return (a - b) % 4294967296 end,
    timerReached = function(a, b) return (a - b) % 4294967296 < 2147483648 end,
    isInstalledIntegrationResource = function(name) return name == 'esx' end,
  }
${witnessSource}
  local P = WailsSessionSecurityPrivate
  assert(P.recordClientMovementWitness(1, 'esx') == true)
  assert(P.consumeClientMovementWitness(1) == true, 'fresh witness consumable')
  assert(P.consumeClientMovementWitness(1) == false, 'witness must be single use')
  P.recordClientMovementWitness(1, 'esx')
  now = now + 5001
  assert(P.consumeClientMovementWitness(1) == false, 'witness must expire with its ttl')
  now = now + 1
  for index = 2, 4 do
    P.recordClientMovementWitness(1, 'esx')
    assert(P.consumeClientMovementWitness(1) == true, 'witness ' .. index .. ' is inside the budget')
  end
  P.recordClientMovementWitness(1, 'esx')
  assert(P.consumeClientMovementWitness(1) == false, 'an exhausted budget must fail closed')
  now = now + 60001
  P.recordClientMovementWitness(1, 'esx')
  assert(P.consumeClientMovementWitness(1) == true, 'the budget window must roll over')
  P.recordClientMovementWitness(1, 'evil')
  assert(P.consumeClientMovementWitness(1) == false, 'a non-installed resource must fail closed')
  P.recordClientMovementWitness(1, 'esx')
  P.connectionEpochs[1] = 8
  assert(P.consumeClientMovementWitness(1) == false, 'a reconnect must invalidate the witness')
  assert(P.recordClientMovementWitness(2, 'esx') == false, 'an unknown player must be rejected')
  assert(P.consumeClientMovementWitness(2) == false)
`;
assert.equal(lauxlib.luaL_loadstring(witnessVm, to_luastring(witnessVector)), 0);
assert.equal(
  lua.lua_pcall(witnessVm, 0, 0, 0),
  0,
  `client movement witness vector failed: ${lua.lua_tojsstring(witnessVm, -1)}`,
);

// The client weapon witness. It is deliberately weaker than the two above - it issues a persistent
// attribution rather than suppressing one adjudication - so what the vector pins is the shape that
// keeps it from being worse than that: the exact native, a bounded claim, a rolling budget, and an
// epoch that a reconnect invalidates.
//
// Keyed on the native, not on its category: AddAmmoToPed and friends share `weapon` and are called
// continuously by ordinary framework code, so a category-wide mint would be a standing supply.
assert.match(
  server,
  /elseif nativeName == 'GiveWeaponToPed' then\s*\n(?:\s*--[^\n]*\n)*\s*WailsSessionSecurityPrivate\.recordClientWeaponWitness\(src, originResource, detail\)/,
);
assert.match(server, /WailsSessionSecurityPrivate\.clientWeaponWitnessBudget = 6\b/);
assert.match(server, /WailsSessionSecurityPrivate\.clientWeaponWitnessWindowMs = 60000\b/);
const weaponWitnessSource = server.slice(
  server.indexOf("function WailsSessionSecurityPrivate.recordClientWeaponWitness(target, originResource, detail)"),
  server.indexOf("function WailsSessionSecurityPrivate.isAlwaysOnClientReport(detectionType)"),
);
assert.ok(weaponWitnessSource.length > 0, "the weapon witness must stay greppable");
const weaponVm = lauxlib.luaL_newstate();
lualib.luaL_openlibs(weaponVm);
const weaponVector = `
  local now = 0
  function GetGameTimer() return now end
  function logPlayerDev() end
  local pushed = {}
  WailsSessionSecurityPrivate = {
    clientWeaponWitnesses = {}, clientWeaponWitnessBudget = 6, clientWeaponWitnessWindowMs = 60000,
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
const liveStateSource = server.slice(server.indexOf("local function sanitizeClientLiveState(data)"),
  server.indexOf("\n-- Client telemetry payload values are display-only"));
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

console.log("server authority, attribution, low-rate and ban-alias vectors: PASS");
