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
// ~5s after admission (owner call 2026-10-02), 1s before it - the luaMenu rule for slow workers, so a
// join does not wait on this worker's first cycle.
assert.match(client, /waitForGameplayDetection\(\s*'nativeInvariant',\s*trustedSessionState\.sessionAdmittedAt == 0 and 1000 or Trusted\.math\.random\(4900, 5100\)\s*\)/);
// Both NoClip workers used to fall back to a 100ms poll until clientFullyInitialized flipped -
// 10x and 20x their steady-state rate, for the whole ~20s a join needs to reach the heartbeat-ready
// milestone, and in a window where the policy snapshot has not arrived so the body cannot act
// anyway. One cadence, always.
assert.match(
  client,
  /waitForGameplayDetection\(\s*'noClipV1V15',\s*Trusted\.math\.random\(950, 1050\)\s*\)/,
);
assert.match(
  client,
  /waitForGameplayDetection\(\s*'noClipLegacy',\s*Trusted\.math\.random\(850, 1150\)\s*\)/,
);
// The rule, not just the two instances: no worker may poll faster before the session is ready than
// after it. A bootstrap fast-path is invisible in steady state and only shows up as a join stutter.
assert.doesNotMatch(
  client,
  /waitForGameplayDetection\([\s\S]{0,120}?clientFullyInitialized and[\s\S]{0,80}?or \d+/,
  "a gameplay worker must not run a faster bootstrap cadence than its steady-state one",
);
assert.match(
  client,
  /commitGameplayDetection\('noClipV1V15',[\s\S]*if not noClipActive and not headingActive and not groundActive and clientFullyInitialized then Trusted\.Citizen\.Wait\(9000\) end/,
);
assert.doesNotMatch(client, /waitForNoClipActivation/);
assert.match(client, /gameplayWorkers = \{[\s\S]*resourceLiveness = \{ pulse = 0, committed = 0 \}/);
assert.match(client, /Trusted\.rawset\(threadRuntime, 'registerGameplayWorkerOwner', registerOwner\)/);
// Coroutine-anchored, not stack-anchored: debug.getinfo(2) reports the obfuscator's dispatch
// closure rather than the worker, so a caller-identity comparison here rejects every legitimate
// worker on a real build (Luraph v15, 2026-08-29). The owner slot must still hold a real function.
// The owner record holds the genuine worker function, handed over by the private scheduler at
// declare/bind; the fence itself only ever compares the running coroutine with it, and its own
// caller observation with itself across wait/commit.
assert.match(client, /local witnessAccepted = record ~= nil and runningThread ~= nil\s*\n\s*and record\.thread == runningThread/);
assert.match(client, /if record == nil or runningThread == nil or record\.thread ~= runningThread\s*\n\s*or record\.ticket <= 0 or record\.ticketCaller ~= caller/);
assert.doesNotMatch(client, /ownerCaller == caller|record\.caller == caller/);
assert.match(client, /gameplay-cycle-witness/);
assert.doesNotMatch(client, /local function verifyOrConsumeCycle\(/);
assert.match(client, /GameplayThreadPulseReader/);
assert.match(server, /nextMovementDelayMs = math\.random\(850, 1150\)/);
assert.match(server, /nextMovementDelayMs = math\.random\(850, 1150\)/g);

// Both NoClip implementations must stay additive and on the same independent gameplay switch.
assert.match(client, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V15 \/ Susano\)'\)/);
assert.match(client, /local function legacyNcEnabled\(\)[\s\S]*isDetectionEnabled\('NoClip'\)/);
assert.match(server, /'noclip-horizontal', 3, 10000/);
assert.match(server, /distance > 10 and movementRate > 12 and current\.speed < 1\.5/);
assert.match(server, /trustedPcall\(natives\.GetVehiclePedIsIn, ped, false\)/);
assert.match(server, /local inVehicle = vehicleEntity ~= 0 or anyVehicle/);
assert.match(server, /local noClipStableOnFoot =[^]*>= 3000/);
assert.match(server, /noClipActive and noClipStableOnFoot/);
assert.match(server, /trustedPcall\(natives\.GetEntityVelocity, ped\)/);
assert.match(server, /local descending = dz < -1\.5/);
assert.match(server, /local fallVelocityObserved = descending/);
assert.match(server, /local descentVelocityInconclusive = descending and not fallVelocityObserved/);
assert.match(server, /current\.speed < 1\.5 and dz > 1\.5/);
assert.match(server, /math\.min\(replicatedSpeed, 90\.0\) \* math\.min\(elapsed, 2\.0\) \+ 25\.0/);
assert.match(server, /distance > teleportAllowedDistance/);
assert.match(server, /local horizontalDistance = math\.sqrt\(dx \* dx \+ dy \* dy\)/);
assert.match(
  server,
  /local descentIsFallShaped = fallVelocityObserved\s*or \(descentVelocityInconclusive\s*and math\.abs\(dz\) >= horizontalDistance\)/,
  "the Teleport exemption for an inconclusive descent must require vertical dominance (a real fall drops at least as much as it moves sideways); a downward warp with a large horizontal component must NOT be waved through",
);
assert.match(
  server,
  /distance > teleportAllowedDistance\s*and not descentIsFallShaped/,
  "the Teleport candidate is gated on the vertical-dominance-aware descentIsFallShaped, not the raw descent flags (which stay untouched for the SpeedHack ceiling and noclip clear)",
);
assert.match(
  server,
  /current\.speed > \(\(fallVelocityObserved[^]*or descentVelocityInconclusive\) and 60 or 15\)/,
);

function movementFindings(sample) {
  if (sample.granted || sample.status !== "ON_FOOT" || sample.health <= 0 || !sample.sameGeneration) {
    return [];
  }
  const movementRate = sample.distance / Math.max(0.001, sample.elapsedSeconds);
  const findings = [];
  const replicatedSpeed = Math.max(Math.abs(sample.previousSpeed), Math.abs(sample.speed));
  const teleportAllowedDistance = Math.max(
    50,
    Math.min(replicatedSpeed, 90) * Math.min(sample.elapsedSeconds, 2) + 25,
  );
  const descentClass = classifyVerticalDescent(sample);
  // GetEntitySpeed can still lag GetEntityCoords during a fall/dive, so replicatedSpeed alone is
  // not trustworthy enough to bound the envelope - a confirmed fall is excluded outright. But an
  // inconclusive descent only earns the exemption when the displacement is vertical-dominated
  // (a real fall drops at least as much as it moves sideways). A downward warp with a large
  // horizontal component is NOT fall-shaped and stays a teleport candidate (F1 fix). distance
  // folds in dz, so horizontalDistance = sqrt(distance^2 - dz^2).
  const horizontalDistance = Math.sqrt(Math.max(0, sample.distance * sample.distance - sample.dz * sample.dz));
  const descentIsFallShaped = descentClass === "fall"
    || (descentClass === "inconclusive-descent" && Math.abs(sample.dz) >= horizontalDistance);
  if (sample.distance > teleportAllowedDistance && !descentIsFallShaped) {
    findings.push("teleport");
  }
  // The SpeedHack ceiling deliberately still keys on the raw descent class (any descent raises it
  // to 60), not descentIsFallShaped: narrowing it would drop the 60m/s ceiling on a forward glide.
  const speedCeiling = descentClass === "not-descending" ? 15 : 60;
  if (sample.speed > speedCeiling && movementRate > 12) findings.push("speed");
  const noClipEligible = sample.vehicleStateKnown === true && sample.stableOnFootMs >= 3000;
  if (noClipEligible && movementRate > 8 && sample.speed < 1.5 && sample.dz > 1.5) {
    findings.push("noclip");
  }
  if (noClipEligible && sample.distance > 10 && movementRate > 12
      && sample.speed < 1.5 && Math.abs(sample.dz) <= 1.5) {
    findings.push("noclip-horizontal");
  }
  return findings;
}

function classifyVerticalDescent({ dz, previousVerticalVelocity, verticalVelocity }) {
  const descending = dz < -1.5;
  const fallVelocityObserved = descending
    && (verticalVelocity < -1.5 || previousVerticalVelocity < -1.5);
  const descentVelocityInconclusive = descending && !fallVelocityObserved;
  if (fallVelocityObserved) return "fall";
  if (descentVelocityInconclusive) return "inconclusive-descent";
  return "not-descending";
}

const base = {
  elapsedSeconds: 1,
  granted: false,
  health: 200,
  sameGeneration: true,
  vehicleStateKnown: true,
  stableOnFootMs: 5000,
  status: "ON_FOOT",
  previousVerticalVelocity: 0,
  verticalVelocity: 0,
  previousSpeed: 0,
};
// Free fall keeps status ON_FOOT and covers roughly one sample-second of terminal velocity. The
// fixed 50m rule classified that as a teleport; the replicated-velocity envelope must not.
const freeFallSample = {
  ...base,
  distance: 55,
  dz: -55,
  speed: 55,
  previousSpeed: 52,
  verticalVelocity: -55,
  previousVerticalVelocity: -52,
};
assert.equal(
  movementFindings(freeFallSample).includes("teleport"),
  false,
  "a parachute/free-fall descent must not register as a teleport candidate",
);
// Reported live false ban: GetEntitySpeed lagged behind GetEntityCoords during a dive, so
// replicatedSpeed stayed near zero while the ped actually covered 64m in one sample. The envelope
// alone (floor 50m) could not absorb that; only the descent exclusion does.
assert.equal(
  movementFindings({
    ...base, distance: 64, dz: -64, speed: 0.5, previousSpeed: 0.3,
    verticalVelocity: -60, previousVerticalVelocity: -58,
  }).includes("teleport"),
  false,
  "a confirmed fall with lagging replicated speed must not register as a teleport candidate",
);
// Same lag, but with stale/unavailable vertical velocity - the inconclusive-descent path must
// exclude it too, not just a confirmed fall.
assert.equal(
  movementFindings({
    ...base, distance: 64, dz: -64, speed: 0.5, previousSpeed: 0.3,
    verticalVelocity: 0, previousVerticalVelocity: 0,
  }).includes("teleport"),
  false,
  "an inconclusive descent with lagging replicated speed must not register as a teleport candidate",
);
// F1 fix: a downward WARP - large horizontal displacement, ends only slightly lower, replicated
// speed ~0 (a warp produces no velocity) - is NOT vertical-dominated and must stay a teleport
// candidate. Before the fix any dz < -1.5 exempted it, making downward teleports invisible to
// every server movement lane.
assert.equal(
  movementFindings({
    ...base, distance: 500, dz: -2, speed: 0, previousSpeed: 0,
    verticalVelocity: 0, previousVerticalVelocity: 0,
  }).includes("teleport"),
  true,
  "a downward warp with a large horizontal component must register as a teleport candidate",
);
// A genuinely vertical inconclusive descent (drop dominates horizontal) stays exempt.
assert.equal(
  movementFindings({
    ...base, distance: 60, dz: -59, speed: 0.5, previousSpeed: 0.3,
    verticalVelocity: 0, previousVerticalVelocity: 0,
  }).includes("teleport"),
  false,
  "a vertical-dominated inconclusive descent must still be exempt from the teleport candidate",
);
// The same descent must not become a speed candidate either. Four consecutive samples confirm the
// SpeedHack lane, and a parachute jump produces them in under five seconds, so the missing falling
// exception was a live false ban rather than a theoretical one.
assert.equal(
  movementFindings(freeFallSample).includes("speed"),
  false,
  "a parachute/free-fall descent must not register as a speed candidate",
);
// Raised ceiling, not an exemption: gravity cannot carry an on-foot ped past the client detector's
// own 60m/s Falling limit, so a descent above it stays adjudicated.
assert.deepEqual(
  movementFindings({
    ...freeFallSample, distance: 70, dz: -70, speed: 70, previousSpeed: 70,
    verticalVelocity: -70, previousVerticalVelocity: -70,
  }),
  ["speed"],
  "a descent faster than terminal velocity must remain a speed candidate",
);
// A descent with stale replicated velocity is inconclusive, so it fails safe into the raised ceiling
// exactly like the vertical NoClip path does.
assert.equal(
  movementFindings({ ...freeFallSample, verticalVelocity: 0, previousVerticalVelocity: 0 })
    .includes("speed"),
  false,
  "an inconclusive descent must fail safe instead of banning as SpeedHack",
);
// A spoofed replicated speed cannot stretch the envelope without entering the SpeedHack lane.
assert.deepEqual(
  movementFindings({ ...base, distance: 100, dz: 0, speed: 90, previousSpeed: 90 }),
  ["speed"],
);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2 }), ["noclip-horizontal"]);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 2, speed: 0.2 }), ["noclip"]);
assert.deepEqual(
  movementFindings({ ...base, distance: 13, dz: -13, speed: 0.2, verticalVelocity: -12 }),
  [],
  "a server-observed downward fall must not become vertical NoClip",
);
assert.deepEqual(
  movementFindings({ ...base, distance: 13, dz: -13, speed: 0.2, verticalVelocity: 0 }),
  [],
  "a descent with stale replicated velocity must remain inconclusive instead of banning",
);
assert.equal(
  classifyVerticalDescent({ ...base, dz: -13, verticalVelocity: -12 }),
  "fall",
  "negative server velocity must classify a descent as a physical fall",
);
assert.equal(
  classifyVerticalDescent({ ...base, dz: -13, verticalVelocity: 0 }),
  "inconclusive-descent",
  "stale server velocity must fail safe instead of becoming ban evidence",
);
assert.equal(
  classifyVerticalDescent({ ...base, dz: 3, verticalVelocity: 0 }),
  "not-descending",
  "upward displacement must remain available to the vertical NoClip path",
);
assert.deepEqual(movementFindings({ ...base, distance: 20, dz: 0, speed: 20 }), ["speed"]);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, granted: true }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, sameGeneration: false }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, status: "IN_VEHICLE" }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, vehicleStateKnown: false }), []);
assert.deepEqual(movementFindings({ ...base, distance: 13, dz: 0, speed: 0.2, stableOnFootMs: 2999 }), []);
assert.deepEqual(
  movementFindings({ ...base, distance: 20, dz: 0, speed: 20, vehicleStateKnown: false }),
  ["speed"],
  "the vehicle replication guard must change only NoClip, not the existing SpeedHack rule",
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
// This ordering used to be the other way round, and that itself was an evasion: the aggregate
// guard is a work bound, not a verdict, so a player who first sent enough benign projectiles or
// particles to fill the bucket got every later event -- including a non-allowlisted one -- merely
// cancelled instead of judged. The allowlist verdict is a constant-time hash lookup, so running it
// first costs nothing even mid-flood. entityCreating keeps the old order on purpose: 240 creations
// in a minute is not benign traffic, and doing it with the per-family limiters on bans the player
// well before the bucket fills.
assertOrdered("policyHashContains('WhiteListedProjectiles'", "aggregateRateExceeded(sender, 'projectile', 72)");
assertOrdered("policyHashContains('WhiteListedParticles'", "aggregateRateExceeded(sender, 'particle', 90)");
assertOrdered("aggregateRateExceeded(sender, 'entity', 240)", "policyHashContains('WhiteListedVehicles'");

// Same shape in the two handlers that judge a payload signature rather than a list. A flood must
// not be able to disarm them either.
for (const [signature, guard] of [
  ["ban(sender, 'ExplosionBlacklist'", "aggregateRateExceeded(sender, 'explosion', 60)"],
  ["ban(sender, 'AntiKill'", "aggregateRateExceeded(sender, 'damage', 300)"],
  [
    "ban(sender, 'AntiRequestControl', ('Blacklisted synced scene",
    "aggregateRateExceeded(sender, 'control-request', 60)",
  ],
]) {
  assertOrdered(signature, guard);
}

function blockBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `missing block start: ${start}`);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `missing block end after ${start}: ${end}`);
  return source.slice(startIndex, endIndex);
}

// Projectile carrier vs replicated weapon. Three guards carry this lane, and losing any one of them
// is a mass false ban rather than a missed detection - which is why they are pinned as relations
// and not just greppable strings.
{
  const lane = blockBetween(
    server,
    'if projectileOwnerActive and type(weaponHash) == ',
    'LogProjectileSpawnsToConsole',
  );
  // A jet firing missiles produces projectiles while the ped holds no weapon at all, so without
  // the vehicle guard every occupant fails this comparison on every single shot.
  assert.match(lane, /GetVehiclePedIsIn/);
  // Two natives, same pair readTrustedPlayerState has been reading server-side for a long time:
  // GetVehiclePedIsIn alone returns 0 during parts of an entry/exit animation.
  assert.match(lane, /IsPedInAnyVehicle/);
  // The unknown is the load-bearing half. A failed read is not evidence of being on foot, and
  // treating it as such is the difference between a missed detection and banning every pilot.
  assert.match(lane, /local onFootKnown = false/);
  assert.ok(
    !/inVehicle = vehicleOk and/.test(lane),
    'a failed vehicle read must not resolve to on-foot',
  );
  assert.ok(
    lane.indexOf('onFootKnown') < lane.indexOf('GetSelectedPedWeapon'),
    'the vehicle guard must be decided before the weapon comparison',
  );
  // Promoted to ban on owner request 2026-09-24 (not yet live-verified). The ban sits behind the
  // banStrikes gate, which the limits check below keeps above cancelStrikes.
  assert.match(
    lane,
    /if evidence >= projectileOwnerLimits\.banStrikes then\s*return ban\(sender, 'AntiSpoofedBullets', \('Projectile carrier/,
  );
  // Throwables switch the ped back to the previous weapon immediately after the throw, so the
  // replicated weapon at judgment time is routinely the next one rather than the thrower.
  assert.match(lane, /previousFresh/);
  assert.match(lane, /<= 750/);
  // A scripted throw is not evidence, same as the bullet lane.
  assert.match(lane, /hasActionGrant\(sender, 'weapon'\)/);
  // An unarmed ped already reads as WEAPON_UNARMED and mismatches any real carrier hash on its
  // own; a confirmed literal 0 read has no more excuse than that. This lane stays cancel-and-warn
  // only (asserted above), so widening what feeds it does not change its risk profile.
  assert.doesNotMatch(
    lane,
    /and selected ~= 0\b/,
    'a confirmed literal-0 weapon read must not be excluded from the projectile carrier check',
  );
  // Cancel before ban, and a ban must never be reachable on fewer samples than a cancel.
  const limits = /local projectileOwnerLimits = \{([\s\S]*?)\}/.exec(server);
  assert.ok(limits, 'projectileOwnerLimits must stay greppable');
  const values = {};
  for (const [, key, value] of limits[1].matchAll(/(\w+) = (\d+),/g)) values[key] = Number(value);
  assert.ok(
    values.banStrikes > values.cancelStrikes,
    'banning on fewer samples than cancelling inverts the escalation',
  );
  // Projectiles are far rarer than bullets; a bullet-sized window would expire between two
  // legitimate throws and the series could never complete.
  assert.ok(values.windowMs >= 10000, 'the window must span several throws');
}

// WeaponBlacklist enforced on the replicated weapon. The client lane lives in the client VM, so a
// silenced chunk carries any listed weapon untouched; this is the same owner-curated list enforced
// where a mod menu in another process cannot reach it.
{
  const lane = blockBetween(
    server,
    "if sampleMovement and activeFor(src, 'WeaponBlacklist', now) then",
    'Client/server ped cross-check',
  );
  assert.match(lane, /policyHashContains\('BlackListedWeapons', held\)/);
  // Replication can briefly report a weapon the player no longer holds, so one sample is not a
  // verdict - and a clean sample has to clear the series, or strikes accumulate across a session.
  assert.match(lane, /strikeState\([\s\S]{0,120}?weaponBlacklistStrikes, src, 'held', 3, 15000/);
  assert.match(lane, /weaponBlacklistStrikes\[src\]\['held'\] = nil/);
  // Promoted to ban on owner request 2026-09-24 (not yet live-verified), only once the strike
  // series above is confirmed.
  assert.match(lane, /if confirmed then\s*ban\(src, 'WeaponBlacklist'/);
  // Same list as the client lane, not a second copy that can drift.
  assert.doesNotMatch(lane, /BlackListedWeapons'\]\s*=|local blacklist = \{/);
}

console.log("detection evasion, jitter, whitelist and low-and-slow vectors: PASS");
