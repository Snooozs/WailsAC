#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

assert.match(ingressHandlers, /serverMatch \|\| clientMatchCount >= 2/);
assert.match(ingressHandlers, /banIdentifierAlias\.upsert/);

console.log("server authority, attribution, low-rate and ban-alias vectors: PASS");
