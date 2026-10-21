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
console.log("client decision glue Luraph classes: PASS (9 functions PRESET(FAST), the two introspected closures untouched)");
