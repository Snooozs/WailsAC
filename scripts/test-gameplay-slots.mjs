#!/usr/bin/env node
// Gameplay slot grid (Owner-Freigabe nach Regel Nr. 2, 2026-10-25).
//
// legacyMain, noClipV1V15 and noClipLegacy ran at the same period with independent jitter, so their
// cycles landed in the same frame for minutes at a time. They now wake on a fixed grid (1 s, ten slots
// 100 ms apart) with one slot each, jitter only inside the slot, and legacyMain's 25 sections run in six
// thematic slices on their own slots (the three workers stay separate threads, each with its own fence).
//
// Vectors:
//   1. the slot table (order, spacing, worst-case sample interval against the old poll bounds),
//   2. the shipped slot clock in a real Lua VM (no drift, no clumping after a stall, timer wrap,
//      timer failure), each also run against weakened copies that must fail,
//   3. the legacyMain slicing (every section exactly once, in the thematic slice, original order kept,
//      every later slice behind sliceReady and a resumeOnly crossing).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import { installDevShim } from "./lph-dev-shim.mjs";
installDevShim(lauxlib);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const toLf = (text) => text.split("\r\n").join("\n");
const client = toLf(fs.readFileSync(path.join(root, "Wails", "stuff", "client", "client.lua"), "utf8"));

const between = (from, to, label, start = 0) => {
  const first = client.indexOf(from, start);
  assert.ok(first >= 0, `missing: ${label}`);
  const last = client.indexOf(to, first + from.length);
  assert.ok(last > first, `missing end: ${label}`);
  return client.slice(first, last);
};

// ---------------------------------------------------------------------------------------------
// 1. The slot table.
const slotsText = between("Trusted.GAMEPLAY_SLOTS = {", "}\n", "slot table");
const slot = (name) => {
  const match = new RegExp(`${name} = (\\d+)`).exec(slotsText);
  assert.ok(match, `slot ${name}`);
  return Number(match[1]);
};
const S = Object.fromEntries(
  ["periodMs", "jitterMs", "lateToleranceMs", "legacyMovement", "noClipV1V15", "legacyPed", "noClipLegacy",
    "legacyWeaponScan", "legacyWeaponHits", "legacySession", "legacyVehicle"].map((name) => [name, slot(name)]),
);
const order = ["legacyMovement", "noClipV1V15", "legacyPed", "noClipLegacy", "legacyWeaponScan", "legacyWeaponHits", "legacySession", "legacyVehicle"];
for (let index = 1; index < order.length; index++) {
  assert.ok(S[order[index]] > S[order[index - 1]], `${order[index]} must come after ${order[index - 1]}`);
}
assert.ok(S[order[order.length - 1]] < S.periodMs, "last slot inside the period");
assert.equal(S.legacyMovement, 0, "legacyMain's first slice anchors the cycle");
const spacings = order.map((name, index) => {
  const next = index + 1 < order.length ? S[order[index + 1]] : S.periodMs + S[order[0]];
  return next - S[name];
});
const minSpacing = Math.min(...spacings);
assert.ok(minSpacing >= 2 * S.jitterMs + 50, `slots ${minSpacing} ms apart must clear both jitters (${2 * S.jitterMs}) by at least one slow frame (50 ms)`);
assert.ok(S.lateToleranceMs < minSpacing / 2, "late tolerance must stay below half a slot spacing");
// The thresholds in the three workers are the ones they had at their 1 s cycle (0.95-1.05 s for legacyMain and
// noClipV1V15, 0.85-1.15 s for noClipLegacy). The slot grid may not leave the widest of those envelopes.
assert.ok(S.periodMs + 2 * S.jitterMs <= 1150, "slowest sample interval must stay within the 1.15 s bound");
assert.ok(S.periodMs - 2 * S.jitterMs >= 850, "fastest sample interval must stay within the 0.85 s bound");

// ---------------------------------------------------------------------------------------------
// 2. The slot clock in a real Lua VM.
const clockText = between("Trusted.GAMEPLAY_SLOTS = {", "Trusted.PROFILER_SCOPES_BUILD", "slot clock");

function runLua(source, label) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const loaded = lauxlib.luaL_loadstring(L, to_luastring(source));
  if (loaded !== 0) throw new Error(`${label}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
  const status = lua.lua_pcall(L, 0, 1, 0);
  const message = to_jsstring(lua.lua_tostring(L, -1) || to_luastring(""));
  lua.lua_close(L);
  return status === 0 ? { ok: true, value: message } : { ok: false, value: message };
}

const simulation = (clock, scenario) => `
local rngState = 12345
local function rng(a, b)
  rngState = (rngState * 1103515245 + 12345) % 2147483648
  return a + (rngState % (b - a + 1))
end
local now = ${scenario.start}
local timerBroken = false
local function readClientTimer() if timerBroken then return 0 end return now % 4294967296 end
local Trusted = { math = { random = rng } }
${clock}
local slots = Trusted.GAMEPLAY_SLOTS
local FRAME, EXEC = 7, 1
local names = { 'legacyMovement', 'noClipV1V15', 'legacyPed', 'noClipLegacy', 'legacyWeaponScan', 'legacyWeaponHits', 'legacySession', 'legacyVehicle' }
-- legacyMain: six slices on one clock; the two noClip workers on their own clocks.
local legacy = Trusted.newSlotClock(slots.legacyMovement)
local v1 = Trusted.newSlotClock(slots.noClipV1V15)
local nc = Trusted.newSlotClock(slots.noClipLegacy)
local wakes = {}   -- { name, time }
local pending = {} -- name -> time
local legacyStep = 0
local function quantize(t) return t + (FRAME - t % FRAME) % FRAME end
pending.legacyMovement = quantize(now + legacy.cycle())
pending.noClipV1V15 = quantize(now + v1.cycle())
pending.noClipLegacy = quantize(now + nc.cycle())
local endAt = now + ${scenario.durationMs}
local stallAt, stallDone, stallEnd = ${scenario.stallAt === undefined ? "nil" : scenario.stallAt}, false, nil
${scenario.brokenAt === undefined ? "" : `local brokenAt = ${scenario.brokenAt}`}
while true do
  local pick, pickAt
  for name, t in pairs(pending) do
    if pickAt == nil or t < pickAt or (t == pickAt and name < pick) then pick, pickAt = name, t end
  end
  if pickAt >= endAt then break end
  now = pickAt
  if stallAt ~= nil and not stallDone and now >= stallAt then
    stallDone = true
    now = now + ${scenario.stallMs || 0}
    stallEnd = now
    for name in pairs(pending) do if pending[name] < now then pending[name] = now end end
    pickAt = now
  end
  wakes[#wakes + 1] = { pick, now }
  now = now + EXEC
  pending[pick] = nil
  if pick == 'legacyMovement' then
    legacyStep = 0
    pending.legacyPed = quantize(now + legacy.within(slots.legacyPed - slots.legacyMovement))
  elseif pick == 'legacyPed' then
    pending.legacyWeaponScan = quantize(now + legacy.within(slots.legacyWeaponScan - slots.legacyMovement))
  elseif pick == 'legacyWeaponScan' then
    pending.legacyWeaponHits = quantize(now + legacy.within(slots.legacyWeaponHits - slots.legacyMovement))
  elseif pick == 'legacyWeaponHits' then
    pending.legacySession = quantize(now + legacy.within(slots.legacySession - slots.legacyMovement))
  elseif pick == 'legacySession' then
    pending.legacyVehicle = quantize(now + legacy.within(slots.legacyVehicle - slots.legacyMovement))
  elseif pick == 'legacyVehicle' then
    pending.legacyMovement = quantize(now + legacy.cycle())
  elseif pick == 'noClipV1V15' then
    pending.noClipV1V15 = quantize(now + v1.cycle())
  else
    pending.noClipLegacy = quantize(now + nc.cycle())
  end
  ${scenario.brokenAt === undefined ? "" : "if now >= brokenAt and not timerBroken then timerBroken = true end"}
end
-- result: per name "min,max,count,maxPhaseDev" plus the smallest cross-worker gap
local last, stats, minGap, lastWake = {}, {}, 1e18, nil
local slotOf = { legacyMovement = slots.legacyMovement, noClipV1V15 = slots.noClipV1V15, legacyPed = slots.legacyPed,
  noClipLegacy = slots.noClipLegacy, legacyWeaponScan = slots.legacyWeaponScan,
  legacyWeaponHits = slots.legacyWeaponHits, legacySession = slots.legacySession,
  legacyVehicle = slots.legacyVehicle }
local from = now - ${scenario.measureLastMs}
for _, wake in ipairs(wakes) do
  local name, t = wake[1], wake[2]
  if t >= from then
    local s = stats[name]
    if s == nil then s = { min = 1e18, max = 0, n = 0, dev = 0 }; stats[name] = s end
    if last[name] ~= nil then
      local interval = t - last[name]
      if interval < s.min then s.min = interval end
      if interval > s.max then s.max = interval end
    end
    local phase = (t - (slotOf[name] + (slots.phaseMs or 0))) % slots.periodMs
    if phase > slots.periodMs / 2 then phase = phase - slots.periodMs end
    if math.abs(phase) > s.dev then s.dev = math.abs(phase) end
    s.n = s.n + 1
    if lastWake ~= nil and t - lastWake > -1 and name ~= lastWake_name then
      if t - lastWake < minGap then minGap = t - lastWake end
    end
    lastWake = t; lastWake_name = name
  end
  last[wake[1]] = wake[2]
end
local parts = {}
for _, name in ipairs(names) do
  local s = stats[name] or { min = -1, max = -1, n = 0, dev = -1 }
  parts[#parts + 1] = string.format('%s=%d,%d,%d,%d', name, s.min, s.max, s.n, s.dev)
end
local burst = 0
if stallEnd ~= nil then
  local counts = {}
  for _, wake in ipairs(wakes) do
    if wake[2] >= stallEnd and wake[2] < stallEnd + 10000 then counts[wake[1]] = (counts[wake[1]] or 0) + 1 end
  end
  for _, c in pairs(counts) do if c > burst then burst = c end end
end
parts[#parts + 1] = 'burst=' .. tostring(burst)
parts[#parts + 1] = 'gap=' .. tostring(minGap)
return table.concat(parts, ';')
`;

const parse = (text) => {
  const out = {};
  for (const part of text.split(";")) {
    const [key, value] = part.split("=");
    if (key === "gap") out.gap = Number(value);
    else if (key === "burst") out.burst = Number(value);
    else {
      const [min, max, n, dev] = value.split(",").map(Number);
      out[key] = { min, max, n, dev };
    }
  }
  return out;
};

const FRAME = 7, EXEC = 1;
const checkSteady = (result, label) => {
  for (const name of order) {
    const r = result[name];
    assert.ok(r && r.n > 5, `${label}: ${name} must keep waking (${JSON.stringify(r)})`);
    const loose = 2 * S.jitterMs + 2 * (FRAME + EXEC) + 2;
    assert.ok(r.min >= S.periodMs - loose, `${label}: ${name} fastest interval ${r.min}`);
    assert.ok(r.max <= S.periodMs + loose, `${label}: ${name} slowest interval ${r.max}`);
    assert.ok(r.dev <= S.jitterMs + FRAME + EXEC + 2, `${label}: ${name} drifted ${r.dev} ms off its slot`);
  }
  assert.ok(result.gap >= 30, `${label}: two workers woke ${result.gap} ms apart`);
};

const outcome = (clock, scenario, label) => {
  const run = runLua(simulation(clock, scenario), label);
  assert.ok(run.ok, `${label}: ${run.value}`);
  return parse(run.value);
};

// Steady state over ten minutes: no drift, bounded intervals, never two workers in the same frame.
checkSteady(outcome(clockText, { start: 5000, durationMs: 600000, measureLastMs: 60000 }, "steady"), "steady");
// The timer wraps in the middle of the run: relative slots survive.
checkSteady(outcome(clockText, { start: 4294967296 - 300000, durationMs: 600000, measureLastMs: 60000 }, "wrap"), "wrap");
// A 3.5 s hitch lets every worker run late once; afterwards they spread out again.
checkSteady(outcome(clockText, {
  start: 5000, durationMs: 600000, measureLastMs: 60000, stallAt: 200000, stallMs: 3500,
}, "stall"), "stall");
// A 30 s freeze must not be paid back as a burst of catch-up cycles: after it, every worker runs at its
// own pace again (a 1 s period gives at most ten wakes in the following ten seconds).
const longStall = { start: 5000, durationMs: 90000, measureLastMs: 20000, stallAt: 20000, stallMs: 30000 };
assert.ok(outcome(clockText, longStall, "long stall").burst <= 12, "long stall: no catch-up burst");
// A dead timer must never wedge a worker: waits fall back to the plain period.
{
  const result = outcome(clockText, {
    start: 5000, durationMs: 120000, measureLastMs: 60000, brokenAt: 30000,
  }, "timer failure");
  for (const name of ["noClipV1V15", "noClipLegacy"]) {
    assert.ok(result[name].n > 10, `timer failure: ${name} kept running`);
    assert.ok(result[name].max <= S.periodMs + 2 * S.jitterMs + 2 * (FRAME + EXEC) + 2, `timer failure: ${name} stayed bounded`);
  }
}

// Weakened clocks must fail the same vectors.
const mutate = (from, to, label) => {
  assert.ok(clockText.includes(from), `mutation anchor missing: ${label}`);
  return clockText.replace(from, to);
};
const mutants = {
  "jitter accumulates (old random poll)": clockText.replace(
    /clock\.cycle = function\(\)[\s\S]*?\n    end\n    clock\.within/,
    "clock.cycle = function() return Trusted.math.random(1900, 2100) end\n    clock.within",
  ),
  "no resync after a stall": mutate("if late < HALF and late > slots.lateToleranceMs then due = alignedFrom(now) end", "", "resync"),
  "within ignores the slice offset": mutate("local ahead = (clock.due + extraMs - now) % WRAP", "local ahead = (clock.due - now) % WRAP", "offset"),
  "grid anchored at zero for every slot": mutate("(slotMs + slots.phaseMs - now)", "(0 + slots.phaseMs - now)", "anchor"),
  "no timer failure fallback and no delay clamp": mutate(
    "        if delay > slots.periodMs * 2 then return slots.periodMs end\n", "", "clamp",
  ).replace("        if now == 0 then\n            clock.due = nil\n            return slots.periodMs + jitter()\n        end\n", ""),
};
for (const [label, mutated] of Object.entries(mutants)) {
  let failed = false;
  try {
    checkSteady(outcome(mutated, { start: 5000, durationMs: 600000, measureLastMs: 60000 }, label), label);
    checkSteady(outcome(mutated, { start: 5000, durationMs: 600000, measureLastMs: 60000, stallAt: 200000, stallMs: 3500 }, label), label);
    assert.ok(outcome(mutated, longStall, label).burst <= 12, label);
    const broken = outcome(mutated, { start: 5000, durationMs: 120000, measureLastMs: 60000, brokenAt: 30000 }, label);
    for (const name of ["noClipV1V15", "noClipLegacy"]) {
      assert.ok(broken[name].n > 10 && broken[name].max <= S.periodMs + 2 * S.jitterMs + 2 * (FRAME + EXEC) + 2, label);
    }
  } catch {
    failed = true;
  }
  assert.ok(failed, `weakened clock must be rejected: ${label}`);
}

// ---------------------------------------------------------------------------------------------
// 3. The legacyMain slicing.
const thread = between("        local SLOTS = Trusted.GAMEPLAY_SLOTS", "            if not cycleOk or nextWeaponOwnershipContext == nil then", "legacyMain thread");
const sections = [...thread.matchAll(/legacySection\('legacy:([A-Za-z]+)'\)/g)].map((m) => m[1]).filter((name, index, all) => all.indexOf(name) === index);
const original = [
  "setup", "movement", "speedHack", "freeCam", "invisible", "invincible", "health", "animation", "combatProofs",
  "spectateJumpStamina", "pedChecks", "pickups", "weaponScan", "weaponHeld", "weaponDamage", "hitbox", "executorApi",
  "nativeHookSpoof", "eventBlock", "soloSession", "vehicleMods", "inVehicle", "vehiclePool", "isolatedVehicle", "voice",
];
assert.deepEqual([...sections].sort(), [...original].sort(), "every legacyMain section appears exactly once");
const occurrences = (name) => (thread.match(new RegExp(`legacySection\\('legacy:${name}'\\) end`, "g")) || []).length;
for (const name of original) assert.equal(occurrences(name), 1, `${name} runs in exactly one slice`);

const sliceMarkers = [
  /slotClock\.cycle\(\)\)/,
  /slotClock\.within\(SLOTS\.legacyPed - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacyWeaponScan - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacyWeaponHits - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacySession - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacyVehicle - SLOTS\.legacyMovement\), true\)/,
];
const cuts = sliceMarkers.map((re) => {
  const match = re.exec(thread);
  assert.ok(match, `slice wait missing: ${re}`);
  return match.index;
});
for (let index = 1; index < cuts.length; index++) assert.ok(cuts[index] > cuts[index - 1], "slices in slot order");
const sliceSections = cuts.map((start, index) => {
  const end = index + 1 < cuts.length ? cuts[index + 1] : thread.length;
  return [...thread.slice(start, end).matchAll(/legacySection\('legacy:([A-Za-z]+)'\) end/g)].map((m) => m[1]);
});
assert.deepEqual(sliceSections, [
  ["setup", "movement", "speedHack", "freeCam"],
  ["invisible", "invincible", "health", "animation", "combatProofs", "spectateJumpStamina", "pedChecks"],
  ["pickups", "weaponScan"],
  ["weaponHeld", "weaponDamage", "hitbox"],
  ["executorApi", "nativeHookSpoof", "eventBlock", "soloSession", "voice"],
  ["vehicleMods", "inVehicle", "vehiclePool", "isolatedVehicle"],
], "thematic slices");
// Original relative order is kept; only voice moved forward into the session slice.
const flat = sliceSections.flat().filter((name) => name !== "voice");
assert.deepEqual(flat, original.filter((name) => name !== "voice"), "section order unchanged apart from voice");

// Each later slice waits resumeOnly from the thread function, then re-validates the world.
for (let index = 1; index < cuts.length; index++) {
  const slice = thread.slice(cuts[index], index + 1 < cuts.length ? cuts[index + 1] : thread.length);
  assert.match(slice, /if sliceReady\(\) then/, `slice ${index + 1} re-validates before it runs`);
  assert.ok(
    slice.indexOf("if sliceReady() then") < slice.indexOf("Trusted.pcall(function()"),
    `slice ${index + 1}: sliceReady comes before the sampled body`,
  );
  assert.match(slice, /proceed = false/, `slice ${index + 1} aborts the rest of the cycle when the world changed`);
}
// The weapon prefetch moved with the weapon scan slice and keeps its resumeOnly crossings; the consumer
// (weaponScan) and the prefetch are in the same slice, the hits slice reads the held weapon fresh.
const weaponScanSlice = thread.slice(cuts[2], cuts[3]);
assert.ok(weaponScanSlice.includes("local weaponPrefetch = nil"), "prefetch lives in the weapon scan slice");
assert.ok(weaponScanSlice.indexOf("local weaponPrefetch = nil") < weaponScanSlice.indexOf("legacy:pickups"), "prefetch precedes the weapon sections");
assert.ok(!thread.slice(0, cuts[2]).includes("weaponPrefetchSlice, job"), "prefetch no longer runs at the cycle start");
assert.ok(!thread.slice(cuts[3]).includes("weaponPrefetch"), "the hits slice and later slices never touch the prefetch");
const weaponHitsSlice = thread.slice(cuts[3], cuts[4]);
assert.match(
  weaponHitsSlice,
  /local selectedWeapon = native\('GetSelectedPedWeapon', 0, ped\)\n\s+if Trusted\.PROFILER_SCOPES then legacySection\('legacy:weaponHeld'\) end/,
  "the hits slice reads the selected weapon itself, right before it judges it",
);
assert.ok(!weaponScanSlice.includes("selectedWeapon"), "the scan slice must not use the selected weapon");
// Slice 1 publishes exactly what the later slices read; a later slice never reads a name slice 1 did not publish.
const published = new Set(["state", "ped", "playerId", "dead", "previousPed", "transitionSettling", "nativeTrigger"]);
for (const name of published) {
  assert.ok(thread.includes(`sliceSnapshot.${name}`), `slice 1 publishes ${name}`);
}
for (const match of thread.matchAll(/sliceSnapshot\.([A-Za-z]+)/g)) {
  assert.ok(published.has(match[1]) || ["inVehicle", "vehicle"].includes(match[1]), `unexpected snapshot field ${match[1]}`);
}
// An early return in slice 1 (no ped, replaced ped) ends the cycle: the slice result gates everything after it.
assert.match(thread, /cycleOk, proceed = sliceOk, sliceOk and sliceResult == true/, "slice result gates the next slice");
// The three workers use the shared grid, not private random polls.
assert.match(client, /waitForGameplayDetection\('noClipV1V15', slotClock\.cycle\(\)\)/);
assert.match(client, /waitForGameplayDetection\('noClipLegacy', slotClock\.cycle\(\)\)/);
assert.match(client, /newSlotClock\(Trusted\.GAMEPLAY_SLOTS\.noClipV1V15\)/);
assert.match(client, /newSlotClock\(Trusted\.GAMEPLAY_SLOTS\.noClipLegacy\)/);
assert.match(client, /waitForGameplayDetection\('legacyMain', slotClock\.cycle\(\)\)/);
assert.doesNotMatch(client, /waitForGameplayDetection\('legacyMain', Trusted\.math\.random/);

console.log("gameplay slot grid: table, clock (steady/wrap/stall/timer failure + mutations), legacyMain slicing OK");
