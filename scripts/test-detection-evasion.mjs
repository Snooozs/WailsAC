#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8");
const server = fs.readFileSync(path.join(root, "Wails", "stuff", "server", "server.lua"), "utf8");

// Sampling is deliberately bounded, not frame-wide. This frustrates a fixed restore cadence while
// keeping the established confirmation windows and ignore conditions unchanged.
assert.match(client, /waitForGameplayDetection\('nativeInvariant', Trusted\.math\.random\(1100, 1400\)\)/);
assert.match(
  client,
  /waitForGameplayDetection\(\s*'noClipV1V15',\s*clientFullyInitialized and Trusted\.math\.random\(850, 1150\) or 100\s*\)/,
);
assert.match(
  client,
  /waitForGameplayDetection\(\s*'noClipLegacy',\s*clientFullyInitialized and Trusted\.math\.random\(1700, 2300\) or 100\s*\)/,
);
assert.match(
  client,
  /commitGameplayDetection\('noClipV1V15',[\s\S]*if not noClipActive and clientFullyInitialized then Trusted\.Citizen\.Wait\(9000\) end/,
);
assert.doesNotMatch(client, /waitForNoClipActivation/);
assert.match(client, /gameplayWorkers = \{[\s\S]*resourceLiveness = \{ pulse = 0, committed = 0 \}/);
assert.match(client, /Trusted\.rawset\(threadRuntime, 'registerGameplayWorkerOwner', registerOwner\)/);
assert.match(client, /local function makeOwnerValidator\(readerA, readerB, readerC, readerD, readerE\)[\s\S]*ownerThread == runningThread and ownerCaller == caller/);
assert.match(client, /local waitOwnerValidator = makeOwnerValidator\([\s\S]*local commitOwnerValidator = makeOwnerValidator\(/);
assert.match(client, /gameplay-cycle-owner-reference/);
assert.doesNotMatch(client, /local function verifyOrConsumeCycle\(/);
assert.match(client, /GameplayThreadPulseReader/);
assert.match(server, /nextMovementDelayMs = math\.random\(850, 1150\)/);
assert.match(server, /nextMovementDelayMs = math\.random\(850, 1150\)/g);

// Both NoClip implementations must stay additive and on the same independent gameplay switch.
assert.match(client, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V15 \/ Susano\)'\)/);
assert.match(client, /local function legacyNcEnabled\(\)[\s\S]*isDetectionEnabled\('NoClip'\)/);
assert.match(server, /'noclip-horizontal', 3, 10000/);
assert.match(server, /distance > 10 and movementRate > 12 and current\.speed < 1\.5/);
const movementMirrorStart = server.indexOf("if sampleMovement and (enabled('Teleport')");
const movementMirrorEnd = server.indexOf("local function foreignPlayerPed", movementMirrorStart);
assert.ok(movementMirrorStart >= 0 && movementMirrorEnd > movementMirrorStart);
const movementMirror = server.slice(movementMirrorStart, movementMirrorEnd);
assert.doesNotMatch(movementMirror, /ban\(src, 'NoClip'/);
assert.match(movementMirror, /diagnostic only/);
assert.match(movementMirror, /stableOnFootMs < 3000/);
assert.match(movementMirror, /previous\.routingBucket ~= current\.routingBucket/);

function movementFindings(sample) {
  if (sample.granted
      || sample.status !== "ON_FOOT"
      || sample.vehicleStateKnown !== true
      || sample.health <= 0
      || !sample.sameGeneration
      || !sample.sameRoutingBucket
      || sample.stableOnFootMs < 3000) {
    return [];
  }
  const movementRate = sample.distance / Math.max(0.001, sample.elapsedSeconds);
  const findings = [];
  if (sample.distance > 50) findings.push("teleport");
  if (sample.speed > 15 && movementRate > 12) findings.push("speed");
  if (movementRate > 8 && sample.speed < 1.5 && Math.abs(sample.dz) > 1.5) findings.push("noclip");
  if (sample.distance > 10 && movementRate > 12 && sample.speed < 1.5 && Math.abs(sample.dz) <= 1.5) {
    findings.push("noclip-horizontal");
  }
  return findings;
}

const base = {
  elapsedSeconds: 1,
  granted: false,
  health: 200,
  sameGeneration: true,
  sameRoutingBucket: true,
  stableOnFootMs: 5000,
  vehicleStateKnown: true,
  status: "ON_FOOT",
};
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2 }), ["noclip-horizontal"]);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 2, speed: 0.2 }), ["noclip"]);
assert.deepEqual(movementFindings({ ...base, distance: 20, dz: 0, speed: 20 }), ["speed"]);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, granted: true }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, sameGeneration: false }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, status: "IN_VEHICLE" }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, status: "UNKNOWN" }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, vehicleStateKnown: false }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, sameRoutingBucket: false }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, stableOnFootMs: 2999 }), []);

function directlyEnforcedMovementFindings(sample) {
  return movementFindings(sample).filter((finding) => finding === "teleport" || finding === "speed");
}
assert.deepEqual(
  directlyEnforcedMovementFindings({ ...base, distance: 13, dz: 0, speed: 0.2 }),
  [],
  "horizontal replication mismatch is diagnostics, not standalone ban evidence",
);
assert.deepEqual(
  directlyEnforcedMovementFindings({ ...base, distance: 13, dz: 2, speed: 0.2 }),
  [],
  "vertical replication mismatch is diagnostics, not standalone ban evidence",
);

function confirmedAfter(samples, finding, threshold) {
  let series = 0;
  for (const sample of samples) {
    if (movementFindings(sample).includes(finding)) series += 1;
    else series = 0;
    if (series >= threshold) return true;
  }
  return false;
}
function teleportConfirmedWithinWindow(samples, threshold = 2, windowMs = 8000) {
  let startedAt = null;
  let count = 0;
  for (const sample of samples) {
    if (sample.at - (startedAt ?? sample.at) > windowMs) {
      startedAt = null;
      count = 0;
    }
    if (movementFindings(sample).includes("teleport")) {
      if (startedAt === null) startedAt = sample.at;
      count += 1;
      if (count >= threshold) return true;
    }
  }
  return false;
}
const teleportHit = { ...base, distance: 60, dz: 0, speed: 0.2 };
assert.equal(teleportConfirmedWithinWindow([
  { ...teleportHit, at: 0 },
  { ...base, distance: 1, dz: 0, speed: 1, at: 1000 },
  { ...teleportHit, at: 7000 },
]), true, "a clean sample between two >50m hits must not erase the first strike inside 8s");
function finiteTrustedPosition(sample) {
  return sample != null
    && [sample.x, sample.y, sample.z].every((value) => Number.isFinite(value));
}
assert.equal(finiteTrustedPosition({ x: Number.NaN, y: 0, z: 0 }), false);
assert.equal(finiteTrustedPosition({ x: Number.POSITIVE_INFINITY, y: 0, z: 0 }), false);
assert.equal(finiteTrustedPosition({ x: 200, y: 0, z: 0 }), true);
const horizontalToggle = { ...base, distance: 13, dz: 0, speed: 0.2 };
assert.equal(confirmedAfter([horizontalToggle, horizontalToggle], "noclip-horizontal", 3), false);
assert.equal(confirmedAfter([horizontalToggle, horizontalToggle, horizontalToggle], "noclip-horizontal", 3), true);
assert.equal(confirmedAfter([
  horizontalToggle,
  { ...base, distance: 1, dz: 0, speed: 1 },
  horizontalToggle,
  horizontalToggle,
], "noclip-horizontal", 3), false, "a clean server sample resets this gameplay strike series");

// Model the production aggregate policy. A whitelisted value still consumes the aggregate budget;
// a model/event allowlist is a parameter filter, never ownership, distance or role authority.
function aggregateGuard(events) {
  const familyLimits = { projectile: 72, explosion: 60, particle: 90, entity: 240, damage: 300, control: 60, sound: 180 };
  const families = {};
  let total = 0;
  return events.map((family) => {
    total += 1;
    families[family] = (families[family] ?? 0) + 1;
    return total > 360 || families[family] > familyLimits[family];
  });
}
assert.equal(aggregateGuard(Array(72).fill("projectile")).at(-1), false);
assert.equal(aggregateGuard(Array(73).fill("projectile")).at(-1), true);
assert.equal(aggregateGuard([
  ...Array(60).fill("projectile"),
  ...Array(60).fill("explosion"),
  ...Array(60).fill("particle"),
  ...Array(60).fill("entity"),
  ...Array(60).fill("damage"),
  ...Array(61).fill("sound"),
]).at(-1), true, "distributed low-and-slow traffic must hit the cross-family total");

function authorizeWhitelistedOperation({ listed, payloadValid, permission, ownerMatches, distance }) {
  return listed && payloadValid && permission && ownerMatches && distance <= 5;
}
assert.equal(authorizeWhitelistedOperation({
  listed: true,
  payloadValid: true,
  permission: false,
  ownerMatches: false,
  distance: 500,
}), false);

function assertOrdered(earlier, later) {
  const first = server.indexOf(earlier);
  const second = server.indexOf(later, first + 1);
  assert.ok(first >= 0 && second > first, `${earlier} must precede ${later}`);
}
assertOrdered("aggregateRateExceeded(sender, 'projectile', 72)", "policyHashContains('WhiteListedProjectiles'");
assertOrdered("aggregateRateExceeded(sender, 'particle', 90)", "policyHashContains('WhiteListedParticles'");
assertOrdered("aggregateRateExceeded(sender, 'entity', 240)", "policyHashContains('WhiteListedVehicles'");

console.log("detection evasion, jitter, whitelist and low-and-slow vectors: PASS");
