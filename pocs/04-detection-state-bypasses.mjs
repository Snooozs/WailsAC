import { assert, contract, pass, read } from "./_source.mjs";

const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");
const ingress = read("Wails/stuff/server/ingress.js");

// Native-invariant cadence PoC. With eleven round-robin rules at max jitter, a rule's third sample
// arrived after 30.8s and could never satisfy an 8-15s confirmation window.
const ruleCount = 11;
const maxTickMs = 1400;
const oldThirdObservationMs = ruleCount * maxTickMs * 2;
const hardenedThirdObservationMs = maxTickMs * 2;
assert.ok(oldThirdObservationMs > 15000);
assert.ok(hardenedThirdObservationMs < 8000);
contract(client, /for ruleIndex = 1, #rules do[\s\S]*local violation = evaluateRule\(rule, values, state\.history\)/);
contract(ingress, /native_invariant: Object\.freeze\(\{ maxBytes: 16 \* 1024, burst: 12 \}\)/);

// Report starvation PoC. The old global pending bit discarded an unrelated second finding; the
// bounded queue keeps distinct evidence while still rejecting an exact duplicate.
function oldReportQueue(findings) {
  const accepted = [];
  let pending = false;
  for (const finding of findings) {
    if (pending) continue;
    pending = true;
    accepted.push(finding);
  }
  return accepted;
}
function hardenedReportQueue(findings, limit = 8) {
  const accepted = [];
  for (const finding of findings) {
    if (accepted.includes(finding) || accepted.length >= limit) continue;
    accepted.push(finding);
  }
  return accepted;
}
assert.deepEqual(oldReportQueue(["Teleport", "AntiDevTools"]), ["Teleport"]);
assert.deepEqual(hardenedReportQueue(["Teleport", "AntiDevTools"]), ["Teleport", "AntiDevTools"]);

// AntiSpoofedBullets PoC: in the stable mismatch, current equals the server-selected weapon. The
// old condition rejected exactly this useful state. Freshness also used client-controlled damageTime.
function oldSpoofConfirmation(current, selected, payload) {
  return current !== selected && current !== payload;
}
function hardenedSpoofConfirmation(current, selected, payload) {
  return current === selected && payload !== selected;
}
assert.equal(oldSpoofConfirmation(100, 100, 200), false);
assert.equal(hardenedSpoofConfirmation(100, 100, 200), true);

function acceptsChallenge(lastChallengeId, challengeId) {
  return Number.isSafeInteger(challengeId) && challengeId > lastChallengeId;
}
assert.equal(acceptsChallenge(40, 41), true);
assert.equal(acceptsChallenge(41, 41), false, "replayed challenge is rejected");
contract(server, /local challengeId = \(spoofedBulletChallengeSequences\[sender\] or 0\) \+ 1/);
contract(client, /challengeId <= suite\.states\.spoofedBulletLastChallengeId/);
assert.doesNotMatch(
  client,
  /GetNetworkTime[\s\S]{0,300}damageTime/,
  "client-controlled damageTime must not gate corroboration",
);

// Sparse table PoC: Lua's # operator is not an entry-count bound for maps/sparse tables. Model the
// old array-only check versus an explicit bounded traversal.
const sparsePayload = { 1: "a", 1000: "b", nested: { exploit: true } };
function oldArrayLengthLike(value) {
  let length = 0;
  while (Object.hasOwn(value, String(length + 1))) length += 1;
  return length;
}
function boundedEntryCount(value) {
  return Object.keys(value).length;
}
assert.equal(oldArrayLengthLike(sparsePayload), 1);
assert.equal(boundedEntryCount(sparsePayload), 3);
contract(client, /local function stateBagPayloadExceedsBounds[\s\S]*totalNodes > 64[\s\S]*totalStringBytes > 8192/);

// Mutable proxy PoC: a raw property shadows __index in JavaScript just as a raw Lua key shadows a
// table metatable. The hardened detections no longer retain the mutable privateDetectionNative table.
const backing = { GetEntityCollisionDisabled: () => true };
const proxy = new Proxy({}, { get: (target, key) => Reflect.has(target, key) ? target[key] : backing[key] });
assert.equal(proxy.GetEntityCollisionDisabled(), true);
proxy.GetEntityCollisionDisabled = () => false;
assert.equal(proxy.GetEntityCollisionDisabled(), false, "PoC: raw shadow bypasses the old projection");
assert.doesNotMatch(client, /local privateDetectionNative\s*=/);
contract(client, /privatePinnedNative\('GetEntityCollisionDisabled'\)/);

// Pickup suppression must be reversible on toggle-off and resource stop.
contract(client, /elseif not enabled\('AntiPickupSpawn'\) then[\s\S]*togglePickupForPlayer\(playerId, state\.pickupHashes\[index\], true\)/);
contract(client, /onClientResourceStop[\s\S]*pickupSuppressionApplied[\s\S]*togglePickupForPlayer\(playerId, state\.pickupHashes\[index\], true\)/);

pass("invariant cadence, report queue, spoofed bullets, sparse state bags and mutable native state");
