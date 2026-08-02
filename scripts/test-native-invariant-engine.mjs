#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const client = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "client", "client.lua"), "utf8");
const server = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "server", "server.lua"), "utf8");

for (const kind of ["equality", "implication", "exclusive", "range", "sequence", "cross-check"]) {
  assert.match(client, new RegExp(`rule\\.kind == '${kind.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
}
for (const rule of [
  "vehicle-handle-exists",
  "vehicle-state-equality",
  "vehicle-onfoot-exclusive",
  "underwater-water-implication",
  "speed-velocity-equality",
  "coordinate-delta-sequence",
  "health-range",
  "fatal-death-implication",
  "ped-player-climbing-implication",
  "armed-selected-weapon-implication",
  "server-speed-cross-check",
]) {
  assert.ok(client.includes(`name = '${rule}'`), `client invariant catalog missing ${rule}`);
  assert.ok(server.includes(`['${rule}'] = true`), `server invariant allowlist missing ${rule}`);
}

assert.match(client, /classification = 'telemetry-only'/);
assert.match(client, /secureSend\('native_invariant'/);
assert.doesNotMatch(client.match(/-- Native invariant engine[\s\S]*?-- Legacy gameplay detection suite/)?.[0] ?? "", /BanPlayer|reportTamper/);
assert.match(client, /entityGeneration = entityGeneration/);
assert.match(client, /connectionGeneration = connectionGeneration/);
assert.match(client, /policyRevision = detectionConfigRevision/);
assert.match(client, /nextRule = nextRule % #rules \+ 1/);
assert.match(client, /Trusted\.Citizen\.Wait\(Trusted\.math\.random\(1100, 1400\)\)/);
assert.match(client, /catalogNative\('IsPedArmed', '\(ped,7\)', 'boolean'/);
assert.match(client, /catalogNative\('GetSelectedPedWeapon', '\(ped\)', 'hash'/);
assert.match(client, /armed = pinned\('IsPedArmed', ctx\.ped, 7\) == true/);
assert.match(client, /selectedWeaponPresent = finiteNumber\(selectedWeapon\) and selectedWeapon ~= 0/);
const invariantBlock = client.match(/-- Native invariant engine[\s\S]*?-- Legacy gameplay detection suite/)?.[0] ?? "";
assert.doesNotMatch(invariantBlock, /RemoveAllPedWeapons|SetEntityCoords/);
assert.match(client, /legacyNcStrike\('fall-config-bypass', 3, 10000,/);
assert.match(server, /nativeinvariant = \{ burst = 12, window = 60000 \}/);
assert.match(server, /Native-invariant findings are client telemetry, not ban proof/);
assert.match(server, /serverPed=%s owner=%s bucket=%s/);

function evaluate(rule, values, history) {
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  switch (rule.kind) {
    case "equality":
      if (finite(values[rule.left]) && finite(values[rule.right]) && rule.epsilon != null) {
        return Math.abs(values[rule.left] - values[rule.right]) > rule.epsilon;
      }
      return values[rule.left] !== values[rule.right];
    case "implication": return values[rule.left] === true && values[rule.right] !== true;
    case "exclusive": return values[rule.left] === true && values[rule.right] === true;
    case "range": return !finite(values[rule.value])
      || values[rule.value] < rule.minimum || values[rule.value] > rule.maximum;
    case "sequence": return rule.sequence(values, history) === true;
    case "cross-check":
      if (values[rule.server] == null) return false;
      if (finite(values[rule.client]) && finite(values[rule.server])) {
        return Math.abs(values[rule.client] - values[rule.server]) > (rule.epsilon ?? 0);
      }
      return values[rule.client] !== values[rule.server];
    default: return false;
  }
}

assert.equal(evaluate({ kind: "implication", left: "ped", right: "player" }, { ped: true, player: false }), true);
assert.equal(evaluate({ kind: "implication", left: "ped", right: "player" }, { ped: true, player: true }), false);
assert.equal(evaluate(
  { kind: "implication", left: "armed", right: "selectedWeaponPresent" },
  { armed: true, selectedWeaponPresent: false },
), true);
assert.equal(evaluate(
  { kind: "implication", left: "armed", right: "selectedWeaponPresent" },
  { armed: true, selectedWeaponPresent: true },
), false);
assert.equal(evaluate({ kind: "exclusive", left: "vehicle", right: "foot" }, { vehicle: true, foot: true }), true);
assert.equal(evaluate({ kind: "range", value: "health", minimum: 0, maximum: 10_000 }, { health: Number.NaN }), true);
assert.equal(evaluate({ kind: "equality", left: "speed", right: "velocity", epsilon: 2 }, { speed: 20, velocity: 1 }), true);
assert.equal(evaluate({ kind: "equality", left: "speed", right: "velocity", epsilon: 2 }, { speed: 20, velocity: 19.5 }), false);

// An isolated fake is observable; a fully consistent fake remains client-indistinguishable until
// an independent server value is available. This is the deliberate trust-boundary behavior.
const crossCheck = { kind: "cross-check", client: "client", server: "server", epsilon: 3 };
assert.equal(evaluate(crossCheck, { client: 250, server: 3 }), true);
assert.equal(evaluate(crossCheck, { client: 250, server: undefined }), false);

console.log("native invariant catalog/evaluator attack vectors: PASS");
