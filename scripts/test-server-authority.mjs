#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring } from "fengari";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = fs.readFileSync(path.join(root, "Wails", "stuff", "server", "server.lua"), "utf8");
const client = fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8");
const ingressHandlers = fs.readFileSync(path.join(root, "Panel", "apps", "ingress-api", "src", "handlers.ts"), "utf8");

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

// A whitelist is only one parameter check. Aggregate abuse and attribution gates must execute
// before a listed model/event can reach the allowlist branch.
function assertOrdered(haystack, earlier, later) {
  const first = haystack.indexOf(earlier);
  const second = haystack.indexOf(later, first + 1);
  assert.ok(first >= 0 && second > first, `${earlier} must precede ${later}`);
}
assertOrdered(server, "aggregateRateExceeded(sender, 'projectile', 72)", "policyHashContains('WhiteListedProjectiles'");
assertOrdered(server, "aggregateRateExceeded(sender, 'particle', 90)", "policyHashContains('WhiteListedParticles'");
assertOrdered(server, "aggregateRateExceeded(sender, 'entity', 240)", "policyHashContains('WhiteListedVehicles'");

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

for (const aceObject of [
  "Wails.Bypass",
  "wails.integration.grace",
  "wails.integration.ban",
  "wails.integration.log",
]) {
  assert.ok(server.includes(`'${aceObject}'`), `missing ACE audit for ${aceObject}`);
}
assert.match(server, /builtin\.everyone has broad ACE/);
assert.match(server, /group\.admin has Wails\.Bypass/);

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

assert.match(ingressHandlers, /serverMatch \|\| clientMatchCount >= 2/);
assert.match(ingressHandlers, /banIdentifierAlias\.upsert/);

console.log("server authority, attribution, low-rate and ban-alias vectors: PASS");
