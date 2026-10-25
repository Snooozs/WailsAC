#!/usr/bin/env node
// Gameplay slot grid (Owner-Freigabe nach Regel Nr. 2, 2026-10-25).
//
// legacyMain, noClipV1V15 and noClipLegacy ran at the same period with independent jitter, so their
// cycles landed in the same frame for minutes at a time. They now wake on a fixed grid (1.5 s, ten slots
// 150 ms apart) with one slot each, jitter only inside the slot, and legacyMain's 25 sections run in six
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
    "legacyWeaponScan", "noClipLegacyLate", "legacyWeaponHits", "legacySession", "legacyVehicle"].map((name) => [name, slot(name)]),
);
const order = ["legacyMovement", "noClipV1V15", "legacyPed", "noClipLegacy", "legacyWeaponScan", "noClipLegacyLate", "legacyWeaponHits", "legacySession", "legacyVehicle"];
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
// The thresholds in the three workers are sized for their 1.5 s cycle (Owner-Freigabe nach Regel Nr. 2, 2026-10-25):
// per-sample distances are speeds times 1.5 s, the gated checks run every second cycle, and the cycle-count
// gates sit at least one slow frame (50 ms) inside a 1.45-1.55 s interval. The slot grid may not leave it.
assert.ok(S.periodMs + 2 * S.jitterMs <= 1575, "slowest sample interval must stay within the 1.575 s bound");
assert.ok(S.periodMs - 2 * S.jitterMs >= 1425, "fastest sample interval must stay within the 1.425 s bound");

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
local names = { 'legacyMovement', 'noClipV1V15', 'legacyPed', 'noClipLegacy', 'legacyWeaponScan', 'noClipLegacyLate', 'legacyWeaponHits', 'legacySession', 'legacyVehicle' }
-- legacyMain: six slices on one clock; noClipV1V15 on its own clock; noClipLegacy: two halves on its own clock.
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
  elseif pick == 'noClipLegacy' then
    pending.noClipLegacyLate = quantize(now + nc.within(slots.noClipLegacyLate - slots.noClipLegacy))
  else
    pending.noClipLegacy = quantize(now + nc.cycle())
  end
  ${scenario.brokenAt === undefined ? "" : "if now >= brokenAt and not timerBroken then timerBroken = true end"}
end
-- result: per name "min,max,count,maxPhaseDev" plus the smallest cross-worker gap
local last, stats, minGap, lastWake = {}, {}, 1e18, nil
local slotOf = { legacyMovement = slots.legacyMovement, noClipV1V15 = slots.noClipV1V15, legacyPed = slots.legacyPed,
  noClipLegacy = slots.noClipLegacy, legacyWeaponScan = slots.legacyWeaponScan, noClipLegacyLate = slots.noClipLegacyLate,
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
// own pace again (one wake per period in the following ten seconds, plus slack for the first resync).
const longStall = { start: 5000, durationMs: 90000, measureLastMs: 20000, stallAt: 20000, stallMs: 30000 };
const burstLimit = Math.ceil(10000 / S.periodMs) + 2;
assert.ok(outcome(clockText, longStall, "long stall").burst <= burstLimit, "long stall: no catch-up burst");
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
    "clock.cycle = function() return Trusted.math.random(slots.periodMs - 50, slots.periodMs + 50) end\n    clock.within",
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
    assert.ok(outcome(mutated, longStall, label).burst <= burstLimit, label);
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
const loopAt = thread.indexOf("        while true do\n            waitForGameplayDetection('legacyMain', slotClock.cycle())");
assert.ok(loopAt > 0, "legacyMain loop found");
const functions = thread.slice(0, loopAt);
const loop = thread.slice(loopAt);
const SLICES = ["sliceMovement", "slicePed", "sliceWeaponScan", "sliceWeaponHits", "sliceSession", "sliceVehicle"];
const sliceStarts = SLICES.map((name) => {
  const at = functions.indexOf(`local function ${name}() LPH_ATTRIBUTES(PRESET(FAST))`);
  assert.ok(at > 0, `${name} is built once before the loop`);
  return at;
});
for (let index = 1; index < sliceStarts.length; index++) assert.ok(sliceStarts[index] > sliceStarts[index - 1], "slice functions in slot order");
assert.ok(!loop.includes("Trusted.pcall(function()"), "the loop builds no closure per cycle");
const original = [
  "setup", "movement", "speedHack", "freeCam", "invisible", "invincible", "health", "animation", "combatProofs",
  "spectateJumpStamina", "pedChecks", "pickups", "weaponScan", "weaponHeld", "weaponDamage", "hitbox", "executorApi",
  "nativeHookSpoof", "eventBlock", "soloSession", "vehicleMods", "inVehicle", "vehiclePool", "isolatedVehicle", "voice",
];
const sliceSections = sliceStarts.map((start, index) => {
  const end = index + 1 < sliceStarts.length ? sliceStarts[index + 1] : functions.length;
  return [...functions.slice(start, end).matchAll(/legacySection\('legacy:([A-Za-z]+)'\) end/g)].map((m) => m[1]);
});
assert.deepEqual(sliceSections, [
  ["setup", "movement", "speedHack", "freeCam"],
  ["invisible", "invincible", "health", "animation", "combatProofs", "spectateJumpStamina", "pedChecks"],
  ["pickups", "weaponScan"],
  ["weaponHeld", "weaponDamage", "hitbox"],
  ["executorApi", "nativeHookSpoof", "eventBlock", "soloSession", "voice"],
  ["vehicleMods", "inVehicle", "vehiclePool", "isolatedVehicle"],
], "thematic slices");
assert.deepEqual([...sliceSections.flat()].sort(), [...original].sort(), "every legacyMain section runs in exactly one slice");
const flat = sliceSections.flat().filter((name) => name !== "voice");
assert.deepEqual(flat, original.filter((name) => name !== "voice"), "section order unchanged apart from voice");

// The loop waits resumeOnly from the thread function itself, re-validates, then calls the prebuilt slice.
const loopWaits = [
  /slotClock\.cycle\(\)\)/,
  /slotClock\.within\(SLOTS\.legacyPed - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacyWeaponScan - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacyWeaponHits - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacySession - SLOTS\.legacyMovement\), true\)/,
  /slotClock\.within\(SLOTS\.legacyVehicle - SLOTS\.legacyMovement\), true\)/,
].map((re) => {
  const match = re.exec(loop);
  assert.ok(match, `slice wait missing: ${re}`);
  return match.index;
});
for (let index = 1; index < loopWaits.length; index++) assert.ok(loopWaits[index] > loopWaits[index - 1], "waits in slot order");
SLICES.forEach((name, index) => {
  const call = loop.indexOf(`Trusted.pcall(${name})`);
  assert.ok(call > loopWaits[index], `${name} is called after its wait`);
  if (index > 0) {
    // sliceReady reads the timer only for a slice that uses it, so the native call sequence stays that of the
    // per-slice GetGameTimer reads it replaced (scripts/trace-natives-diff.mjs shows the sequence is identical).
    const sliceBody = functions.slice(sliceStarts[index], index + 1 < sliceStarts.length ? sliceStarts[index + 1] : functions.length);
    const usesNow = sliceBody.includes("sliceSnapshot.now");
    const guard = `if sliceReady(${usesNow ? "true" : ""}) then`;
    const ready = loop.lastIndexOf(guard, call);
    assert.ok(ready > loopWaits[index] && ready < call, `${name} re-validates before it runs (${guard})`);
  }
});
assert.ok(
  !functions.slice(sliceStarts[0], sliceStarts[1]).includes("sliceSnapshot.now"),
  "the first slice reads its own time; sliceSnapshot.now exists only for the slices behind sliceReady",
);
assert.equal(loop.split("proceed = false").length - 1, 5, "each later slice aborts the rest of the cycle when the world changed");
assert.equal(loop.split("nextWeaponOwnershipContext, nextVehicleModificationContext, nextSoloSessionContext = nil, nil, nil").length - 1, 1, "next contexts reset once per cycle");

// Natives the re-validation needs are resolved once, only from the pinned non-exec set.
const resolver = /for _, name in Trusted\.ipairs\(\{([^}]*)\}\) do\s+SR\[name\] = privatePinnedNative\(name\)\s+end/.exec(functions);
assert.ok(resolver, "slice natives are resolved once before the loop");
const resolved = [...resolver[1].matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1]);
assert.equal(resolved.length, new Set(resolved).size, "no duplicate in the resolver list");
const execStart = client.indexOf("local PROTECTED_EXEC_NATIVES = {");
const execBlock = client.slice(execStart, client.indexOf("\n    }", execStart));
assert.ok(execBlock.length > 200, "exec native table found");
for (const name of resolved) {
  assert.ok(functions.includes(`SR.${name}`), `${name} is used through SR`);
  assert.ok(!execBlock.includes(`'${name}'`), `${name} is not an exec native`);
}
for (const match of functions.matchAll(/SR\.([A-Za-z]+)/g)) assert.ok(resolved.includes(match[1]), `SR.${match[1]} is resolved`);

const weaponScanSlice = functions.slice(sliceStarts[2], sliceStarts[3]);
assert.ok(!weaponScanSlice.includes("selectedWeapon"), "the scan slice must not use the selected weapon");
assert.match(
  functions.slice(sliceStarts[3], sliceStarts[4]),
  /local selectedWeapon = native\('GetSelectedPedWeapon', 0, ped\)\n\s+if Trusted\.PROFILER_SCOPES then legacySection\('legacy:weaponHeld'\) end/,
  "the hits slice reads the selected weapon itself, right before it judges it",
);
assert.ok(loop.includes("weaponPrefetch = nil"), "the prefetch is reset in the weapon scan step of the loop");
assert.ok(!functions.slice(sliceStarts[3]).includes("weaponPrefetch"), "the hits slice and later slices never touch the prefetch");

// Slice 1 publishes exactly what the later slices read.
const published = new Set(["state", "ped", "playerId", "dead", "previousPed", "transitionSettling", "nativeTrigger", "inVehicle", "vehicle", "now"]);
for (const match of thread.matchAll(/sliceSnapshot\.([A-Za-z]+)/g)) {
  assert.ok(published.has(match[1]), `unexpected snapshot field ${match[1]}`);
}
for (const name of ["state", "ped", "playerId", "dead", "previousPed", "transitionSettling", "nativeTrigger"]) {
  assert.ok(functions.includes(`sliceSnapshot.${name}`), `slice 1 publishes ${name}`);
}
assert.match(thread, /cycleOk, proceed = sliceOk, sliceOk and sliceResult == true/, "slice result gates the next slice");
assert.match(client, /waitForGameplayDetection\('noClipV1V15', slotClock\.cycle\(\)\)/);
assert.match(client, /waitForGameplayDetection\('noClipLegacy', slotClock\.cycle\(\)\)/);
assert.match(client, /newSlotClock\(Trusted\.GAMEPLAY_SLOTS\.noClipV1V15\)/);
assert.match(client, /newSlotClock\(Trusted\.GAMEPLAY_SLOTS\.noClipLegacy\)/);
assert.match(client, /waitForGameplayDetection\('legacyMain', slotClock\.cycle\(\)\)/);
assert.doesNotMatch(client, /waitForGameplayDetection\('legacyMain', Trusted\.math\.random/);

console.log("gameplay slot grid: table, clock (steady/wrap/stall/timer failure + mutations), legacyMain slicing OK");
