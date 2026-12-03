#!/usr/bin/env node
// Luraph classes of the client's decision glue (owner decision 2026-10-21: PRESET(FAST) for the gate glue).
// The enable switch, the strike ledger and the weapon/texture authority run on every sample of every
// worker, so they use the lighter preset; none of them may become VM(NONE), because a stubbed gate
// would silence every detection at once.
//
// trustedIsEnabledBody and isDetectionEnabled are deliberately NOT in the list: the closure integrity
// watchdog reads their upvalues by name (captureStableUpvalues / restoreNamedUpvalue, baselines
// 'IsEnabled' and 'isDetectionEnabled'), and what debug.getupvalue returns for a closure depends on its
// Luraph class. Changing it needs a Luraph build to test against, not a Lua VM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const client = readFileSync(new URL("../Wails/stuff/client/client.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");

const fast = [
  "        return function(name) LPH_ATTRIBUTES(PRESET(FAST))\n            if authorityA == authorityB and authorityA == authorityC",
  "        local function decode(packed) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "        local function access(operation, state, key, now, windowMs, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "    local function resetStrike(key) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "            local function verifyContainers(state) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "            local function gateOperation(operation, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "            local function applyKey(operation, key, containersIntact, mirrorIdentityIntact) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "            local function access(operation, state, key, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "            local function accessBatch(operation, state, keys, providedCapability) LPH_ATTRIBUTES(PRESET(FAST))\n",
];
for (const text of fast) {
  assert.equal(client.split(text).length - 1, 1, `exactly one function must carry PRESET(FAST): ${text.split("\n")[0].trim()}`);
}

// Introspected by name: stay as they are.
assert.ok(client.includes("local trustedIsEnabledBody = function(detectionType)\n    if detectionConfig ~= trustedDetectionConfig then"));
assert.ok(client.includes("local isDetectionEnabled = function(detectionType)\n    securityThreadPulses.gameplayDecision"));
assert.ok(client.includes("label = 'IsEnabled',\n        fn = trustedIsEnabled,"));
assert.ok(client.includes("label = 'isDetectionEnabled',\n        fn = trustedIsDetectionEnabled,"));

// Nothing in the gate chain is VM(NONE).
for (const header of ["local enabled = (function(", "local strikeLedger, strikeLedgerMutation = (function()", "local allowedWeaponsAuthority, allowedWeaponsMutation,"]) {
  const start = client.indexOf(header);
  assert.ok(start >= 0, header);
  assert.ok(!client.slice(start, start + 6000).includes("VM(NONE)"), `${header} must not use VM(NONE)`);
}
// Where VM(NONE) is allowed at all (owner rule 2026-10-22, after Luraph support called VM(NONE) practically
// unobfuscated): only code that does heavy arithmetic, and code that compares stored originals with the
// current state or inspects its own closure (virtualizing those breaks them, AGENTS.md trap 3). Everything
// else uses PRESET(FAST). A new VM(NONE) function has to be added here on purpose, with that reason.
const server = readFileSync(new URL("../Wails/stuff/server/server.lua", import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const poly = ["polyBytesToLimbs", "polyLimbsToBytes16", "polyClampR", "r1, r2, r3, r4, r5, r6, r7, r8, r9, r10)", "polyLimbsGE", "polyLimbsSub", "poly1305Mac"];
const allowed = {
  client: {
    file: client,
    // closure inspection or upvalue-free stubs, reference comparison
    compare: ["local debugProbeOk, debugProbeFault", "bootstrapPcall(string.dump", "deny = function()", "denyLoader = function()", "Trusted.sameObject", "Trusted.keyText", "chunkEnvironmentGuard", "wrappedCallback"],
    // heavy arithmetic and loops
    math: ["validateSequence", "detectionConfigFingerprint", "return function(hex)", ...poly, "Trusted.poolNewEntities", "Trusted.weaponCatalogPartition", "Trusted.weaponMissEvictions", "Trusted.weaponComponentSliceEnd", "CL.hash", "CL.base64Decode"],
  },
  server: {
    file: server,
    compare: [],
    math: ["timerDelta", "timerElapsed", "timerReached", "normalizeWeaponHash", "return function(hex)", ...poly, "base64Encode"],
  },
};
for (const [name, entry] of Object.entries(allowed)) {
  const lines = entry.file.split("\n").filter((line) => line.includes("LPH_ATTRIBUTES(VM(NONE))"));
  const tokens = [...entry.compare, ...entry.math];
  for (const line of lines) {
    assert.ok(tokens.some((token) => line.includes(token)), `${name}: unexpected VM(NONE) function: ${line.trim().slice(0, 90)}`);
  }
  assert.equal(lines.length, tokens.length, `${name}: the VM(NONE) list and the file must match one to one`);
}
const sharedLua = readFileSync(new URL("../Wails/stuff/shared/shared.lua", import.meta.url), "utf8");
assert.ok(!sharedLua.includes("LPH_ATTRIBUTES(VM(NONE))"), "shared.lua has no VM(NONE) function");

// Owner rule 2026-10-22 ("so viel wie es geht"): the functions that carry measurable client and server
// cost run PRESET(FAST) instead of full virtualization (bench: client -12 %, server about -35 % of the
// weighted Lua cost). Cold code stays fully virtualized, it costs nothing. The closures that the upvalue
// audit reads by name (verifyTrustedPublicClosures) are left alone, see above.
const hotClient = [
  "function IC.sample() LPH_ATTRIBUTES(PRESET(FAST))\n",
  "function IC.blocked(now, ped) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "function FC.sample() LPH_ATTRIBUTES(PRESET(FAST))\n",
  "function OUTFIT.read(ped) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "local function weaponPrefetchSlice(job, count, hasFn, clipFn) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "local function readCapsule(capsule) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "local function groundBelow(ped) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "local privateWrapper = function(...) LPH_ATTRIBUTES(PRESET(FAST))\n",
  "local function togglePickupForPlayer(playerId, pickupHash, enabledForPlayer) LPH_ATTRIBUTES(PRESET(FAST))\n",
];
for (const head of hotClient) assert.equal(client.split(head).length - 1, 1, `client hot function must carry PRESET(FAST): ${head.trim()}`);
const hotServer = [
  "function serverLaneState.scanVehicleTelekinesis(now) LPH_ATTRIBUTES(PRESET(FAST))",
  "function serverLaneState.sampleBlink(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))",
  "function serverLaneState.scanVehicleHijack(now) LPH_ATTRIBUTES(PRESET(FAST))",
  "function serverLaneState.findPedLaunch(history) LPH_ATTRIBUTES(PRESET(FAST))",
  "local function judgeReplicatedPlayerState(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))",
  "local function sanitizeClientLiveState(data, src) LPH_ATTRIBUTES(PRESET(FAST))",
  "function WailsSessionSecurityPrivate.recordVictimHistory(src, ped, now) LPH_ATTRIBUTES(PRESET(FAST))",
  "function WailsSessionSecurityPrivate.observeTelemetryDivergence(src, kind, isDifferent, now, spanMs, subject) LPH_ATTRIBUTES(PRESET(FAST))",
  "function WailsSessionSecurityPrivate.observeHeldWeaponClaim(src, serverHeld, serverChangedAt, now) LPH_ATTRIBUTES(PRESET(FAST))",
];
for (const head of hotServer) assert.equal(server.split(head).length - 1, 1, `server hot function must carry PRESET(FAST): ${head}`);
const countFast = (text) => text.split("LPH_ATTRIBUTES(PRESET(FAST))").length - 1;
assert.ok(countFast(client) >= 73, `client keeps its PRESET(FAST) functions (${countFast(client)})`);
assert.ok(countFast(server) >= 65, `server keeps its PRESET(FAST) functions (${countFast(server)})`);
// Read by name through debug.getupvalue / captured as baselines: their class is not touched (needs a Luraph build).
for (const head of [
  "local trustedIsEnabledBody = function(detectionType)\n",
  "local isDetectionEnabled = function(detectionType)\n",
  "local trustedBanPlayerBody = function(detectionType, reason)\n",
  "local function secureSend(messageType, payload, priority, lane, receiptId, delivery)\n",
]) {
  assert.equal(client.split(head).length - 1, 1, `introspected closure keeps its class: ${head.trim()}`);
}
console.log("client decision glue Luraph classes: PASS (gate glue and hot client/server functions PRESET(FAST), the introspected closures untouched; VM(NONE) only in the arithmetic and compare allowlist)");
