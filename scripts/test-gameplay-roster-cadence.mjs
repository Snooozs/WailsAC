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
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";

const WALKED = [
  "nativeInvariant", "vanity", "legacyLocalGuard", "executorSampler", "legacyMain",
  "aimBot", "luaMenu", "noClipV1V15", "noClipLegacy", "antiPlayerCrasher", "resourceLiveness", "freeCam", "internalCheat",
];
// Deliberately one short: antiPlayerCrasher is absent from the commit sweep in client.lua.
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

      const due = countdown <= 0 || advancedCount >= WALKED.length || mirrorsSwapped;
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
    aimBot: 40, freeCam: 16, internalCheat: 10, resourceLiveness: 12, legacyLocalGuard: 8, nativeInvariant: 5, vanity: 5,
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
  const after = gated({ corruptHint: ({ advanced, set }) => { for (const n of WALKED) advanced.add(n); set(WALKED.length); } });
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
const client = fs.readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const blockStart = client.indexOf("local waitForGameplayDetection, commitGameplayDetection = (LPH_JIT_MAX(function()");
const blockEnd = client.indexOf("-- No internal detection code needs the compatibility-facing Wait function any longer");
assert.ok(blockStart > 0 && blockEnd > blockStart);
const block = client.slice(blockStart, blockEnd);

const walked = [...block.matchAll(/captureProgress\('([A-Za-z0-9]+)'\)/g)].map((m) => m[1]);
const reset = [...block.matchAll(/commitProgress\('([A-Za-z0-9]+)'\)/g)].map((m) => m[1]);
assert.deepEqual(walked, WALKED, "the walked roster must stay these literal names, in order");
assert.deepEqual(reset, RESET, "the commit sweep must stay these literal names, in order");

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
  new RegExp(`local rosterScanDue = rosterScanCountdown <= 0\\s*\\n\\s*or advancedWorkerCount >= ${WALKED.length}\\s*\\n\\s*or Trusted\\.rawget\\(securityThreadPulses, 'gameplayWorkers'\\) ~= knownWorkerMirrors`),
  "the walk must be forced by the cadence, by the hint (at the full roster size), and by a swapped mirror table",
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

// Run the actual scan against its pre-inlining capture body; no checkout history is needed.
const scanStart = block.indexOf("            local rosterScanDue =");
const scanEnd = block.indexOf("            if allAdvanced then", scanStart);
assert.ok(scanStart >= 0 && scanEnd > scanStart);
const scan = block.slice(scanStart, scanEnd);
const gate = "            if rosterScanDue then\n                allAdvanced = true\n";
const captureStart = scan.indexOf("                local function captureProgress(name)");
const captureEnd = scan.indexOf("                captureProgress('nativeInvariant')", captureStart);
assert.ok(captureStart > 0 && captureEnd > captureStart);
assert.ok(scan.slice(0, captureStart).endsWith(gate), "allocate the capture closure only inside the scan gate");
assert.equal((block.match(/local function captureProgress\(/g) || []).length, 1);
assert.doesNotMatch(block, /gameplayRosterSlot/, "the slot helper and its per-worker call must stay removed");
const oldSlot = `
local function gameplayRosterSlot(name)
    local slot = gameplayRosterSnapshots[name]
    if slot == nil then
        slot = { pulse = 0, committed = 0 }
        gameplayRosterSnapshots[name] = slot
    end
    return slot
end
`;
const oldCapture = `
local function captureProgress(name)
    local currentPulse, currentCommitted, currentPresent,
        canonicalIntact, mirrorIntact = progressReader(name)
    if not currentPresent or currentPulse == nil then
        rosterComplete = false
        allAdvanced = false
        if advancedWorkers[name] then
            advancedWorkers[name] = nil
            advancedWorkerCount = advancedWorkerCount - 1
        end
        return
    end
    if canonicalIntact ~= true or mirrorIntact ~= true then progressDrift = true end
    local slot = gameplayRosterSlot(name)
    slot.pulse, slot.committed = currentPulse, currentCommitted
    local workerAdvanced = currentPulse > currentCommitted
    if workerAdvanced ~= (advancedWorkers[name] == true) then
        advancedWorkers[name] = workerAdvanced or nil
        advancedWorkerCount = advancedWorkerCount + (workerAdvanced and 1 or -1)
    end
    if not workerAdvanced then allAdvanced = false end
end
`;
const oldScan = scan.slice(0, captureStart - gate.length) + oldCapture + gate + scan.slice(captureEnd);
function scanRunner(source, helper = "") {
  return `function(state)
    local gameplayRosterSnapshots, advancedWorkers = state.slots, state.advanced
    local advancedWorkerCount, rosterScanCountdown = state.count, state.countdown
    local securityThreadPulses, knownWorkerMirrors = state.pulses, state.known
    local progressReader, reportTamper = state.reader, state.report
    ${helper}
    local function run()
        ${source}
        return allAdvanced, rosterComplete, progressDrift
    end
    local result = table.pack(pcall(run))
    state.count, state.countdown, state.known = advancedWorkerCount, rosterScanCountdown, knownWorkerMirrors
    return result
end`;
}
const vector = `
local Trusted = { rawget = rawget, type = type, error = function(message) error(message, 0) end }
local names = { ${WALKED.map((name) => `'${name}'`).join(", ")} }
local before, after = ${scanRunner(oldScan, oldSlot)}, ${scanRunner(scan)}
local function encode(value)
    if type(value) == 'table' then return 'table' end
    return type(value) .. ':' .. tostring(value)
end
local function exercise(runner, mode, kind, target)
    local initialMirror, replacementMirror = {}, {}
    local s = { slots = {}, initialSlots = {}, advanced = {}, count = 0,
        countdown = mode == 'period' and 0 or 2, pulses = { gameplayWorkers = initialMirror },
        known = initialMirror, trace = {}, reports = {}, round = 0 }
    if mode == 'swapped' then s.pulses.gameplayWorkers = {} end
    if mode == 'hint' then
        s.count = #names
        for _, name in ipairs(names) do s.advanced[name] = true end
    end
    for index, name in ipairs(names) do
        if index % 2 == 1 then s.slots[name] = { pulse = -1, committed = -2 } end
        s.initialSlots[name] = s.slots[name]
    end
    s.report = function(context, detail) s.reports[#s.reports + 1] = context .. ':' .. detail end
    s.reader = function(name)
        s.trace[#s.trace + 1] = name
        local index = #s.trace
        if mode == 'rebuilt' and index == 1 then s.pulses.gameplayWorkers = replacementMirror end
        local pulse, committed, present, canonical, mirror = 100 + index + s.round, index, true, true, true
        if index == target then
            if kind == 'not-advanced' then pulse = committed end
            if kind == 'false-present' then present = false end
            if kind == 'nil-present' then present = nil end
            if kind == 'nil-pulse' then pulse = nil end
            if kind == 'false-pulse' then pulse = false end
            if kind == 'nil-committed' then committed = nil end
            if kind == 'canonical-drift' then canonical = false end
            if kind == 'mirror-drift' then mirror = nil end
            if kind == 'error' then error('reader failed', 0) end
            if kind == 'error-nil' then error(nil, 0) end
            if kind == 'error-table' then error({}, 0) end
        end
        return pulse, committed, present, canonical, mirror, 'ignored extra result'
    end
    if mode == 'rebuilt' then s.countdown = 0 end
    local result = runner(s)
    local skipped = mode == 'skip'
    local throws = kind == 'false-pulse' or kind == 'nil-committed'
        or kind == 'error' or kind == 'error-nil' or kind == 'error-table'
    local missing = kind == 'false-present' or kind == 'nil-present' or kind == 'nil-pulse'
    local drift = kind == 'canonical-drift' or kind == 'mirror-drift'
    local readCount = skipped and 0 or (throws and target or #names)
    assert(#s.trace == readCount, mode .. '/' .. kind .. ': reader count')
    for index, name in ipairs(s.trace) do assert(name == names[index], 'literal reader order') end
    assert(s.countdown == (skipped and 1 or 3), 'scan cadence changed')
    if skipped then
        assert(result.n == 4 and result[1] and not result[2] and result[3] and not result[4])
        assert(s.count == 0 and #s.reports == 0)
        for _, name in ipairs(names) do assert(s.slots[name] == s.initialSlots[name]) end
    elseif missing then
        assert(result.n == 2 and not result[1] and result[2] == 'gameplay worker roster incomplete')
        assert(s.advanced[names[target]] == nil and s.count == #names - 1 and #s.reports == 1)
        assert(s.reports[1] == 'wails-private-state-leak:gameplay-roster')
    elseif not throws then
        assert(result.n == 4 and result[1] and result[2] == (kind ~= 'not-advanced')
            and result[3] and result[4] == drift)
        assert(s.count == (kind == 'not-advanced' and #names - 1 or #names), 'reconcile both directions of the hint')
        assert(#s.reports == (drift and 1 or 0))
        if drift then assert(s.reports[1] == 'wails-private-state-leak:gameplay-progress-mirror') end
        assert(s.known == s.pulses.gameplayWorkers, 'remember the post-reader mirror')
        for index, name in ipairs(names) do
            local slot = s.slots[name]
            assert(slot.pulse == (kind == 'not-advanced' and index == target and index or 100 + index))
            assert(slot.committed == index)
            if s.initialSlots[name] then assert(slot == s.initialSlots[name], 'retain reusable slot identity') end
        end
    else
        assert(result.n == 2 and not result[1] and #s.reports == 0)
    end
    local out = { tostring(result.n), tostring(s.count), tostring(s.countdown),
        tostring(s.known == s.pulses.gameplayWorkers), table.concat(s.trace, ','), table.concat(s.reports, ',') }
    for index = 1, result.n do
        local value = result[index]
        -- Native Lua arithmetic errors include different source lines in the old/new closures.
        if not result[1] and index == 2 and (kind == 'false-pulse' or kind == 'nil-committed') then
            assert(type(value) == 'string' and value:find('compare', 1, true)); value = 'comparison error'
        end
        out[#out + 1] = encode(value)
    end
    for _, name in ipairs(names) do
        local slot = s.slots[name]
        out[#out + 1] = encode(s.advanced[name]) .. '/' .. tostring(slot == s.initialSlots[name])
            .. '/' .. encode(slot and slot.pulse) .. '/' .. encode(slot and slot.committed)
    end
    if kind == 'healthy' and not skipped then
        local slots = {}; for _, name in ipairs(names) do slots[name] = s.slots[name] end
        s.trace, s.round, s.countdown = {}, 1000, 0
        local fresh = runner(s)
        assert(fresh[1] and fresh[2] and #s.trace == #names)
        for index, name in ipairs(names) do
            assert(s.trace[index] == name and s.slots[name] == slots[name]
                and s.slots[name].pulse == 1100 + index and s.slots[name].committed == index,
                'reused slots must contain the current scan, never a cached progress value')
        end
    end
    return table.concat(out, '|')
end
local cases = 0
for _, mode in ipairs({ 'skip', 'period', 'hint', 'swapped', 'rebuilt' }) do
    for _, kind in ipairs({ 'healthy', 'not-advanced', 'false-present', 'nil-present', 'nil-pulse',
        'false-pulse', 'nil-committed', 'canonical-drift', 'mirror-drift', 'error', 'error-nil', 'error-table' }) do
        for target = 1, #names do
            assert(exercise(after, mode, kind, target) == exercise(before, mode, kind, target),
                mode .. '/' .. kind .. '/' .. target .. ': scan equivalence')
            cases = cases + 1
        end
    end
end
return cases
`;
const state = lauxlib.luaL_newstate();
lualib.luaL_openlibs(state);
const compiled = lauxlib.luaL_loadstring(state, to_luastring(vector));
assert.equal(compiled, lua.LUA_OK, compiled === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
const ran = lua.lua_pcall(state, 0, 1, 0);
assert.equal(ran, lua.LUA_OK, ran === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
assert.equal(lua.lua_tointeger(state, -1), 5 * 12 * WALKED.length);
lua.lua_close(state);

console.log(
  `gameplay roster walk cadence vs aggregate timing: PASS `
  + `(200 schedules, ${totalAggregates} aggregate advances, hint corruption both directions; ${5 * 12 * WALKED.length} Lua scan cases)`,
);
