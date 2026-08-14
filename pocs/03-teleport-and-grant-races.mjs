import { assert, contract, pass, read } from "./_source.mjs";

const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

// Old world-origin exception: an outside -> origin -> target sequence invalidated continuity.
function oldOriginValid(coords) {
  return Math.hypot(coords.x, coords.y, coords.z) > 100;
}
const outside = { x: 1000, y: 1000, z: 30 };
const origin = { x: 0, y: 0, z: 30 };
const target = { x: -1000, y: -1000, z: 30 };
assert.equal(oldOriginValid(outside), true);
assert.equal(oldOriginValid(origin), false, "PoC: the origin hop disables the old comparison");
assert.equal(oldOriginValid(target), true);
assert.ok(distance(outside, target) > 2000);

// Old speed envelope trusted the same speed native an attacker could inflate. The hardened envelope
// caps both speed and elapsed time, so a 200m on-foot hop remains a candidate even with speed=200.
function oldEnvelope(delta, elapsedMs, observedSpeed) {
  return delta > Math.max(50, observedSpeed * (elapsedMs / 1000) + 20);
}
function hardenedEnvelope(delta, elapsedMs, observedSpeed, inVehicle = false) {
  const speedCap = inVehicle ? 120 : 30;
  const cappedSpeed = Math.min(Math.abs(observedSpeed), speedCap);
  return delta > Math.max(50, cappedSpeed * (Math.min(elapsedMs, 1500) / 1000) + 20);
}
assert.equal(oldEnvelope(200, 1000, 200), false, "PoC: spoofed speed enlarged the old envelope");
assert.equal(hardenedEnvelope(200, 1000, 200), true);

// Old sampler consumed a one-shot grant on a clean/baseline sample. The protected action could
// replicate one tick later with no grant remaining.
function oldGrantFlow(samples) {
  let uses = 1;
  return samples.map(() => {
    const granted = uses > 0;
    if (granted) uses -= 1;
    return granted;
  });
}
function hardenedGrantFlow(samples) {
  let uses = 1;
  return samples.map((candidate) => {
    const granted = candidate && uses > 0;
    if (granted) uses -= 1;
    return granted;
  });
}
assert.deepEqual(oldGrantFlow([false, true]), [true, false]);
assert.deepEqual(hardenedGrantFlow([false, true]), [false, true]);

// Two hits inside eight seconds must survive clean samples between them.
function twoHitsInWindow(samples, windowMs = 8000) {
  let startedAt = null;
  let count = 0;
  for (const sample of samples) {
    if (startedAt !== null && sample.at - startedAt > windowMs) {
      startedAt = null;
      count = 0;
    }
    if (sample.delta > 50) {
      if (startedAt === null) startedAt = sample.at;
      count += 1;
      if (count >= 2) return true;
    }
  }
  return false;
}
assert.equal(twoHitsInWindow([
  { at: 0, delta: 60 },
  { at: 1000, delta: 1 },
  { at: 7000, delta: 60 },
]), true);

contract(client, /local maximumTrustedSpeed = inVehicle and 120\.0 or 30\.0/);
contract(client, /local envelopeElapsedMs = Trusted\.math\.min\(elapsedMs, 1500\)/);
contract(server, /if detectionType == 'Teleport' then[\s\S]*awaiting server corroboration/);
contract(server, /client Teleport candidate via heartbeat \(awaiting server corroboration\)/);
contract(server, /local teleportCandidate = enabled\('Teleport'\) and distance > 50/);
contract(server, /local granted = movementCandidate[\s\S]*hasActionGrant\(src, 'movement'\)/);
assert.doesNotMatch(server, /serverMovementStrikes\[src\]\.teleport = nil/);
contract(server, /or x ~= x or y ~= y or z ~= z/);

pass("teleport origin/speed bypasses, report authority, grant race and 2-in-8s window");
