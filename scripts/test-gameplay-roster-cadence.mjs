// Pins the relationship between the gameplay cycle's roster walk and its aggregate pulse.
//
// The eleven captureProgress calls in commitGameplayDetection used to run on every crossing. They
// compute one boolean - allAdvanced - which by construction can only become true as often as the
// SLOWEST worker ticks (luaMenu, every 8.5-11.5s) against roughly 35 crossings a second. The walk
// is now gated: it runs every fourth crossing, and unconditionally whenever an incrementally
// maintained hint says the aggregate might be ready.
//
// What must not change is the aggregate's timing. This file proves it does not, by running the
// gated state machine against the ungated one over a randomised schedule of worker crossings and
// asserting the aggregate advances on exactly the same crossings.
//
// It also pins the two properties that make the hint safe to have at all:
//   1. The aggregate is only ever advanced on a crossing where the walk actually ran.
//   2. A corrupted hint can delay the aggregate but can never advance it early or spuriously.
//
// And it pins the antiPlayerCrasher asymmetry as it exists today - eleven workers are walked, ten
// are reset by the commit sweep - so that a future change to that has to be deliberate.

import assert from "node:assert";
import fs from "node:fs";
import { readClientChunk, readServerChunk } from "./lua-chunk-paths.mjs";

const WALKED = [
  "nativeInvariant", "vanity", "legacyLocalGuard", "executorSampler", "legacyMain",
  "aimBot", "luaMenu", "noClipV1V15", "noClipLegacy", "antiPlayerCrasher", "resourceLiveness",
];
// Deliberately ten, not eleven: antiPlayerCrasher is absent from the commit sweep in client.lua.
const RESET = WALKED.filter((n) => n !== "antiPlayerCrasher");

function makeWorkers() {
  const w = new Map();
  for (const name of WALKED) w.set(name, { pulse: 0, committed: 0 });
  return w;
}

// The behaviour before the change: walk all eleven on every crossing.
function ungated() {
  const workers = makeWorkers();
  let aggregate = 0;
  return {
    aggregate: () => aggregate,
    commit(name) {
      workers.get(name).pulse += 1;
      let allAdvanced = true;
      for (const n of WALKED) {
        const s = workers.get(n);
        if (!(s.pulse > s.committed)) allAdvanced = false;
      }
      if (allAdvanced) {
        for (const n of RESET) {
          const s = workers.get(n);
          s.committed = s.pulse;
        }
        aggregate += 1;
        return true;
      }
      return false;
    },
  };
}

// The behaviour after the change: hint plus a gated walk.
function gated({ corruptHint } = {}) {
  const workers = makeWorkers();
  const advanced = new Set();
  let advancedCount = 0;
  let countdown = 0;
  let aggregate = 0;
  let walks = 0;
  let mirrorsSwapped = false;
  return {
    aggregate: () => aggregate,
    walks: () => walks,
    swapMirrors() { mirrorsSwapped = true; },
    commit(name) {
      workers.get(name).pulse += 1;
      if (!advanced.has(name)) {
        advanced.add(name);
        advancedCount += 1;
      }
      if (corruptHint) corruptHint({ advanced, set: (v) => { advancedCount = v; }, get: () => advancedCount });

      const due = countdown <= 0 || advancedCount >= 11 || mirrorsSwapped;
      mirrorsSwapped = false;
      countdown = due ? 3 : countdown - 1;

      // Starts false: a crossing that does not walk can never reach the aggregate commit.
      let allAdvanced = false;
      if (due) {
        walks += 1;
        allAdvanced = true;
        for (const n of WALKED) {
          const s = workers.get(n);
          const isAdv = s.pulse > s.committed;
          if (isAdv !== advanced.has(n)) {
            if (isAdv) { advanced.add(n); advancedCount += 1; }
            else { advanced.delete(n); advancedCount -= 1; }
          }
          if (!isAdv) allAdvanced = false;
        }
      }
      if (allAdvanced) {
        for (const n of RESET) {
          const s = workers.get(n);
          s.committed = s.pulse;
          if (advanced.has(n)) { advanced.delete(n); advancedCount -= 1; }
        }
        aggregate += 1;
        return true;
      }
      return false;
    },
  };
}

function schedule(seed, length) {
  // Deterministic LCG so a failure is reproducible.
  let x = seed >>> 0;
  const next = () => (x = (x * 1664525 + 1013904223) >>> 0) / 4294967296;
  // Rough real cadences: aimBot and resourceLiveness tick far more often than luaMenu.
  const weights = {
    aimBot: 40, resourceLiveness: 12, legacyLocalGuard: 8, nativeInvariant: 5, vanity: 5,
    legacyMain: 5, executorSampler: 5, noClipV1V15: 5, noClipLegacy: 5, antiPlayerCrasher: 5,
    luaMenu: 1,
  };
  const bag = [];
  for (const [name, weight] of Object.entries(weights)) {
    for (let i = 0; i < weight; i += 1) bag.push(name);
  }
  const out = [];
  for (let i = 0; i < length; i += 1) out.push(bag[Math.floor(next() * bag.length)]);
  return out;
}

// --- 1. The gated walk advances the aggregate on exactly the same crossings -------------------
let totalAggregates = 0;
for (let seed = 1; seed <= 200; seed += 1) {
  const plan = schedule(seed, 4000);
  const before = ungated();
  const after = gated();
  for (let i = 0; i < plan.length; i += 1) {
    const a = before.commit(plan[i]);
    const b = after.commit(plan[i]);
    assert.equal(
      b, a,
      `seed ${seed} crossing ${i} (${plan[i]}): aggregate advance disagreed (ungated=${a} gated=${b})`,
    );
  }
  assert.equal(after.aggregate(), before.aggregate());
  assert.ok(before.aggregate() > 0, `seed ${seed}: schedule never advanced the aggregate at all`);
  totalAggregates += before.aggregate();
}

// --- 2. The walk really does run far less often than it used to -------------------------------
{
  const plan = schedule(7, 20000);
  const after = gated();
  for (const name of plan) after.commit(name);
  const ratio = after.walks() / plan.length;
  assert.ok(
    ratio < 0.45,
    `expected the gated walk to run on well under half of crossings, got ${(ratio * 100).toFixed(1)}%`,
  );
  assert.ok(after.aggregate() > 0);
}

// --- 3. A corrupted hint can delay the aggregate but never advance it early --------------------
{
  // Force the hint to claim everything is advanced on every single crossing. The walk must still
  // be the thing that decides, so the aggregate timing has to stay identical to the ungated model.
  const plan = schedule(11, 4000);
  const before = ungated();
  const after = gated({ corruptHint: ({ advanced, set }) => { for (const n of WALKED) advanced.add(n); set(11); } });
  for (let i = 0; i < plan.length; i += 1) {
    const a = before.commit(plan[i]);
    const b = after.commit(plan[i]);
    assert.equal(b, a, `over-stated hint changed aggregate timing at crossing ${i}`);
  }
  assert.equal(after.aggregate(), before.aggregate());
}
{
  // Force the hint to claim nothing is advanced. The periodic walk must still find the truth, so
  // the aggregate may lag but must never stop and must never fire without a walk.
  const plan = schedule(13, 6000);
  const before = ungated();
  const after = gated({ corruptHint: ({ advanced, set }) => { advanced.clear(); set(0); } });
  for (const name of plan) { before.commit(name); after.commit(name); }
  assert.ok(after.aggregate() > 0, "an under-stated hint stalled the aggregate completely");
  assert.ok(
    after.aggregate() <= before.aggregate(),
    "an under-stated hint must never advance the aggregate more often than the walk would",
  );
}

// --- 3b. A swapped mirror table forces the walk on the very next crossing ----------------------
{
  // The shrink attack the walk exists to undo: replace the public gameplayWorkers mirror with a
  // one-worker subset. Waiting for the cadence would leave that subset standing for up to four
  // crossings, so the identity check has to bring the walk forward immediately - on the crossing
  // right after the swap, not the one after that.
  const after = gated();
  // Settle into the middle of a cadence window so the next crossing would NOT otherwise walk.
  after.commit("aimBot"); // walks (countdown starts at 0)
  const walksBeforeIdle = after.walks();
  after.commit("aimBot"); // must not walk
  assert.equal(
    after.walks(), walksBeforeIdle,
    "sanity: a crossing inside the cadence window must not walk, or this case proves nothing",
  );

  after.swapMirrors();
  const walksBeforeSwap = after.walks();
  after.commit("aimBot");
  assert.equal(
    after.walks(), walksBeforeSwap + 1,
    "a swapped mirror table must force the roster walk on the next crossing, not on the next period",
  );

  // And the force must be one-shot: it re-arms the cadence rather than pinning the walk on.
  const walksAfterForced = after.walks();
  after.commit("aimBot");
  assert.equal(
    after.walks(), walksAfterForced,
    "the forced walk must reset the cadence, not leave the walk running on every crossing",
  );
}

// --- 4. Source pins: the roster stays literal, and the two lists keep their sizes --------------
const client = readClientChunk();
const blockStart = client.indexOf("local waitForGameplayDetection, commitGameplayDetection = (LPH_JIT_MAX(function()");
const blockEnd = client.indexOf("-- No internal detection code needs the compatibility-facing Wait function any longer");
assert.ok(blockStart > 0 && blockEnd > blockStart);
const block = client.slice(blockStart, blockEnd);

const walked = [...block.matchAll(/captureProgress\('([A-Za-z0-9]+)'\)/g)].map((m) => m[1]);
const reset = [...block.matchAll(/commitProgress\('([A-Za-z0-9]+)'\)/g)].map((m) => m[1]);
assert.deepEqual(walked, WALKED, "the walked roster must stay these eleven literal names, in order");
assert.deepEqual(reset, RESET, "the commit sweep must stay these ten literal names, in order");

// The anti-shrink property: the roster is spelled out as literal calls, never driven from a table
// an attacker could replace with a one-worker subset.
assert.doesNotMatch(
  block,
  /for\s+[A-Za-z_]+\s*(?:,\s*[A-Za-z_]+\s*)?in\s+[A-Za-z_.]*(?:pairs|ipairs|next)[\s\S]{0,80}captureProgress/,
  "the roster walk must not become table-driven - that is the shrinkable form it exists to avoid",
);

// The hint must never be the thing that fires the aggregate.
assert.match(
  block,
  /local allAdvanced = false/,
  "allAdvanced must start false so a crossing without a walk cannot commit the aggregate",
);
assert.match(block, /if rosterScanDue then\s*\n\s*allAdvanced = true/);
assert.match(
  block,
  /local rosterScanDue = rosterScanCountdown <= 0\s*\n\s*or advancedWorkerCount >= 11\s*\n\s*or Trusted\.rawget\(securityThreadPulses, 'gameplayWorkers'\) ~= knownWorkerMirrors/,
  "the walk must be forced by the cadence, by the hint, and by a swapped mirror table",
);

// Swapping the public gameplayWorkers mirror for a one-worker subset is the concrete shrink attack
// the walk undoes, and undoing it one crossing later is not good enough. The identity check has to
// force the walk on the spot, and the identity it compares against has to be re-read AFTER the walk
// (readProgress rebuilds that table when it finds a non-table, so the pre-walk value is the wrong
// one to remember).
assert.match(
  block,
  /knownWorkerMirrors = Trusted\.rawget\(securityThreadPulses, 'gameplayWorkers'\)\s*\n\s*end/,
  "the remembered mirror identity must be refreshed at the end of a completed walk",
);
{
  const forcedStart = block.indexOf("local rosterScanDue = rosterScanCountdown <= 0");
  const forcedEnd = block.indexOf("knownWorkerMirrors = Trusted.rawget", forcedStart);
  assert.ok(forcedEnd > forcedStart, "mirror identity must be refreshed after the gate that reads it");
  const between = block.slice(forcedStart, forcedEnd);
  assert.ok(
    !/knownWorkerMirrors\s*=/.test(between),
    "nothing may refresh the remembered mirror identity before the walk has actually run",
  );
}

console.log(
  `gameplay roster walk cadence vs aggregate timing: PASS `
  + `(200 schedules, ${totalAggregates} aggregate advances, hint corruption both directions)`,
);
