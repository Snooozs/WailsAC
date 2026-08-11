import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEGACY_CONFIG_MATRIX, LEGACY_SPECIAL_PATH_MATRIX } from "./legacy-detection-matrix.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sharedTypes = fs.readFileSync(path.join(root, "Panel/packages/types/src/index.ts"), "utf8");
const legacyPolicy = fs.readFileSync(path.join(root, "Panel/packages/types/src/legacy-detection-policy.ts"), "utf8");
const settings = fs.readFileSync(path.join(root, "Panel/apps/server/src/lib/license-configuration.ts"), "utf8");
const client = fs.readFileSync(path.join(root, "Wails/stuff/client/client.lua"), "utf8");
const server = fs.readFileSync(path.join(root, "Wails/stuff/server/server.lua"), "utf8");

const entries = Object.entries(LEGACY_CONFIG_MATRIX);
assert.equal(entries.length, 152, "legacy Panel config inventory must remain exhaustive");
assert.equal(new Set(entries.map(([key]) => key)).size, entries.length, "duplicate legacy config key");

for (const [oldKey, mapping] of entries) {
  assert.ok(mapping.status && mapping.kind && mapping.target, `incomplete mapping for ${oldKey}`);
  if (mapping.kind === "detection") {
    assert.ok(sharedTypes.includes(`${mapping.target}:`) || sharedTypes.includes(`"${mapping.target}":`), `missing detection default for ${oldKey}`);
    assert.ok(client.includes(`'${mapping.target}'`) || server.includes(`'${mapping.target}'`) || client.includes(`"${mapping.target}"`) || server.includes(`"${mapping.target}"`), `missing implementation reference for ${oldKey}`);
  } else if (mapping.kind === "policy") {
    assert.ok(legacyPolicy.includes(`${mapping.target}:`), `missing legacy policy field for ${oldKey}`);
  } else if (mapping.kind === "setting") {
    assert.ok(settings.includes(`${mapping.target}:`) || sharedTypes.includes(`${mapping.target}:`), `missing retained setting for ${oldKey}`);
  }
}

assert.equal(new Set(LEGACY_SPECIAL_PATH_MATRIX.map((entry) => entry.old)).size, LEGACY_SPECIAL_PATH_MATRIX.length);
assert.ok(client.includes("Citizen.Bongs executor marker"));
assert.ok(server.includes("Legacy malicious disconnect reason"));
assert.ok(server.includes("Legacy chat crash/XSS payload"));
assert.ok(server.includes("WS_wails_requestPhoneExplosionEvent"));
assert.ok(server.includes("WS_wails_ragdollRequestEvent"));
assert.ok(server.includes("SetExclusiveDriver"));
assert.match(legacyPolicy, /legacyDetectionPolicyCompatibilityErrors/);
assert.match(server, /legacyDetectionPolicyCompatible/);
assert.match(client, /legacyDetectionPolicyCompatible/);
assert.match(server, /policyHashContains\('WhiteListedVehicles', model\)/);
assert.match(server, /policyHashContains\('BlackListedPeds', model\)/);
assert.match(server, /policyHashContains\('BlackListedObjects', model\)/);
assert.match(server, /policyNumber\('ProjectilesLimitIn5Seconds'\)/);
assert.match(server, /policyNumber\('ExplosionWindowMs'\)/);
assert.ok(client.indexOf("-- The predecessor NoClip family remains a separate worker") > client.indexOf("Player tried to use noclip (V15 / Susano)"));
assert.match(client, /if eventName ~= 'CEventGunShot' then return end/);
assert.doesNotMatch(client, /eventName ~= 'CEventGunShot' and eventName ~= 'CEventNetworkEntityDamage'/);
assert.match(client, /state\.vehiclePoolBaselineReady/);
assert.match(client, /yawDelta = Trusted\.math\.abs/);
assert.match(client, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V15 \/ Susano\)'\)/);
assert.doesNotMatch(client, /currentNoClipStrike\('V15'/);
const noClipWorkers = client.slice(client.indexOf("---------------------Anti Noclip"));
assert.doesNotMatch(noClipWorkers, /SetEntityCoords/);
assert.doesNotMatch(noClipWorkers, /print\("detected"\)/);
assert.match(server, /return state\.count > limit, state\.count/);
assert.match(server, /stageDisconnectedBan/);
assert.match(server, /GrantPlayerAction/);
assert.match(server, /Server confirmed repeated .*on-foot displacement/);
assert.match(server, /'weapon-mismatch',\s*3,\s*2500/s);
assert.match(server, /four damaging events without a health\/armour decrease/);
assert.match(server, /pushActiveActionGrants/);

// Boundary contract: a configured rate is the number of events allowed inside the window; only
// the next event exceeds it. This mirrors the production `state.count > limit` comparison above.
const rateWindow = { startedAt: 0, count: 0 };
const exceedsConfiguredRate = (limit) => ++rateWindow.count > limit;
for (let index = 0; index < 5; index += 1) {
  assert.equal(exceedsConfiguredRate(5), false, `event ${index + 1} must remain within the limit`);
}
assert.equal(exceedsConfiguredRate(5), true, "limit + 1 must exceed the rate window");

console.log("Legacy detection Alt->Neu coverage matrix: PASS");
