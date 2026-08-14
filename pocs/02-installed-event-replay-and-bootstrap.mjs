import { assert, contract, pass, read } from "./_source.mjs";

const sharedLua = read("Wails/stuff/shared/shared.lua");
const sharedJs = read("Wails/stuff/shared/shared.js");
const server = read("Wails/stuff/server/server.lua");

// Old behavior: the authorization result was cached by sender/event/tick. A second network packet
// in the same tick reused the first packet's decision without consuming another intent.
function oldTickCachedGate(state, sender, eventName, tick) {
  const cacheKey = `${sender}:${eventName}:${tick}`;
  if (state.cache.has(cacheKey)) return true;
  if (state.intents < 1) return false;
  state.intents -= 1;
  state.cache.add(cacheKey);
  return true;
}

const oldState = { intents: 1, cache: new Set() };
assert.equal(oldTickCachedGate(oldState, 12, "bank:withdraw", 900), true);
assert.equal(
  oldTickCachedGate(oldState, 12, "bank:withdraw", 900),
  true,
  "PoC: a second same-tick packet reused one consumed intent",
);

// Hardened behavior: the central dispatcher gates each real Cfx delivery exactly once.
function perDeliveryGate(state) {
  if (state.intents < 1) return false;
  state.intents -= 1;
  return true;
}

const hardenedState = { intents: 1 };
assert.equal(perDeliveryGate(hardenedState), true);
assert.equal(perDeliveryGate(hardenedState), false, "the replay needs its own intent and is blocked");

contract(
  sharedLua,
  /local function dispatchProtectedEvent\(eventName, \.\.\.\)[\s\S]*ConsumeInstalledServerEvent[\s\S]*if not allowed then return nil end/,
  "Lua must authorize in the one-per-delivery dispatcher",
);
contract(
  sharedLua,
  /originalCitizenCreateThreadNow\(function\(\)[\s\S]*callback\(originalTableUnpack/,
  "Lua sibling handlers must retain independent scheduler/yield behavior",
);
contract(
  sharedJs,
  /function dispatchProtectedEvent\(eventName, args\)[\s\S]*ConsumeInstalledServerEvent/,
  "JS must authorize in its central dispatcher",
);

// Old bootstrap behavior sent while the bridge was merely "pending". The hardened path queues
// pending calls and releases them only after an explicit true authorization result.
function oldBootstrap(state) {
  return state === "allowed" || state === "pending" ? "dispatched" : "blocked";
}
function hardenedBootstrap(state, queue) {
  if (state === "allowed") return "dispatched";
  if (state === "pending") {
    queue.push("event");
    return "queued";
  }
  return "blocked";
}

assert.equal(oldBootstrap("pending"), "dispatched", "PoC: pending was an unauthenticated lane");
const queue = [];
assert.equal(hardenedBootstrap("pending", queue), "queued");
assert.deepEqual(queue, ["event"]);
assert.equal(hardenedBootstrap("denied", queue), "blocked");

contract(sharedLua, /local pendingInstalledServerEventMax = 64/);
contract(sharedLua, /local pendingInstalledServerEventTtlMs = 10000/);
contract(sharedLua, /if allowed == true then[\s\S]*dispatchInstalledServerEvent/);
assert.doesNotMatch(
  sharedLua,
  /allowed == true or state == 'pending'[\s\S]*dispatchInstalledServerEvent/,
  "pending must never dispatch directly",
);
contract(
  server,
  /exports\('ConsumeInstalledServerEvent'[\s\S]*consumeInstalledServerEventIntent[\s\S]*if allowed then[\s\S]*allowAutoClientLoaderBootstrapEvent/,
  "server consumer must require an exact intent or the narrow loader bootstrap",
);

pass("installed event same-tick replay and pre-ready bootstrap");
