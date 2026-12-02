import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lua, lauxlib, lualib, to_luastring, to_jsstring } from "fengari";
import {
  LEGACY_CONFIG_MATRIX,
  LEGACY_PANEL_V2_DEFAULT_KEYS,
  LEGACY_RUNTIME_SUPPLEMENTAL_KEYS,
  LEGACY_SPECIAL_PATH_MATRIX,
} from "./legacy-detection-matrix.mjs";
import { slotPoll } from "./gameplay-slots-helper.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Every source goes through one normaliser. Several assertions below match multi-line string
// literals that carry a newline escape, and on a CRLF working copy (git autocrlf on Windows) those
// silently become -1 lookups that fail as if the resource itself had regressed.
const read = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8").replace(/\r\n?/g, "\n");
const sharedTypes = read("Panel/packages/types/src/index.ts");
const legacyPolicy = read("Panel/packages/types/src/legacy-detection-policy.ts");
const settings = read("Panel/apps/server/src/lib/license-configuration.ts");
const client = read("Wails/stuff/client/client.lua");
const server = read("Wails/stuff/server/server.lua");
const sharedLua = read("Wails/stuff/shared/shared.lua");
const sharedJs = read("Wails/stuff/shared/shared.js");

function blockBetween(source, start, end) {
  const startIndex = source.indexOf(start);
  assert.notEqual(startIndex, -1, `missing block start: ${start}`);
  const endIndex = source.indexOf(end, startIndex + start.length);
  assert.notEqual(endIndex, -1, `missing block end after ${start}: ${end}`);
  return source.slice(startIndex, endIndex);
}

// Read from the source rather than restated here. These numbers only mean anything relative to one
// another and to the scan cadence, and a second copy in the test is exactly how a pinned
// relationship quietly turns into two magic numbers that drift apart.
const weaponBaselineLimits = (() => {
  const block = /local weaponBaselineLimits = \{([\s\S]*?)\n    \}/.exec(client);
  assert.ok(block, "weaponBaselineLimits must stay greppable in client.lua");
  const values = {};
  for (const [, key, value] of block[1].matchAll(/^\s*(\w+) = (\d+),/gm)) {
    values[key] = Number(value);
  }
  for (const key of ["scanIntervalMs", "admitGraceMs", "deadlineMs", "confirmSamples", "confirmWindowMs", "evictionMisses", "reportRepeatMs"]) {
    assert.equal(typeof values[key], "number", `weaponBaselineLimits.${key} must exist`);
  }
  return values;
})();

// The scan is paced by legacyMain's cycle, not by a clock of its own: it runs on the first cycle at
// or after scanIntervalMs, so the real period is a whole number of cycles. Every relationship below
// is stated against that real period, derived from the source, never against the constant itself.
const weaponScanCadence = (() => {
  assert.match(client, /waitForGameplayDetection\('legacyMain', slotClock\.cycle\(\)\)/, "legacyMain's cycle wait must stay greppable in client.lua");
  const { minMs: cycleMinMs, maxMs: cycleMaxMs } = slotPoll(client);
  // Fewest and most cycles that can pass before a scan is due (cycle length varies between min and max).
  const fewestCycles = Math.ceil(weaponBaselineLimits.scanIntervalMs / cycleMaxMs);
  const mostCycles = Math.ceil(weaponBaselineLimits.scanIntervalMs / cycleMinMs);
  return {
    cycleMinMs,
    cycleMaxMs,
    fewestCycles,
    mostCycles,
    bestPeriodMs: fewestCycles * cycleMinMs,
    worstPeriodMs: mostCycles * cycleMaxMs,
  };
})();
// A constant that lands between two whole numbers of cycles flips between them at random (the
// third wait is 2850-3150ms, so 3000 scans after three cycles half the time and four the rest).
assert.equal(
  weaponScanCadence.fewestCycles,
  weaponScanCadence.mostCycles,
  "scanIntervalMs must sit clear of a multiple of legacyMain's cycle, or the scan cadence flips between two lengths",
);
assert.match(
  client,
  /state\.weaponInventoryNextCheckAt = \(detectionNow \+ weaponBaselineLimits\.scanIntervalMs\) % 4294967296/,
  "the scan must be paced by weaponBaselineLimits.scanIntervalMs, not by a literal",
);
assert.doesNotMatch(
  client,
  /weaponInventoryNextCheckAt = \(detectionNow \+ \d+\)/,
  "a literal scan interval is a second magic number beside weaponBaselineLimits.scanIntervalMs",
);

const entries = Object.entries(LEGACY_CONFIG_MATRIX);
assert.equal(LEGACY_PANEL_V2_DEFAULT_KEYS.length, 152, "frozen legacy Panel inventory changed");
assert.equal(new Set(LEGACY_PANEL_V2_DEFAULT_KEYS).size, 152, "duplicate legacy Panel key");
const expectedMatrixKeys = new Set([...LEGACY_PANEL_V2_DEFAULT_KEYS, ...LEGACY_RUNTIME_SUPPLEMENTAL_KEYS]);
assert.equal(expectedMatrixKeys.size, 161, "legacy Panel/runtime inventory overlaps unexpectedly");
assert.deepEqual(
  entries.map(([key]) => key).sort(),
  [...expectedMatrixKeys].sort(),
  "migration matrix must include every frozen Panel key and every runtime supplemental key",
);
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
assert.match(client, /trustedBanPlayer\('AntiVanity', 'Player tried to use vanity \(V\d+\)'\)/);
assert.match(server, /'SuspiciousDropReason',\s*'Player tried to disconnect with suspicious reason \(V\d+\): '/);
assert.match(server, /ban\(sender, 'ChatCrashPayload', 'Player tried to send chat crash payload \(V\d+\)'\)/);
assert.match(server, /RegisterNetEvent\('3dme:shareDisplay'\)/);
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
assert.ok(client.indexOf(";(function()\n    local legacyNc = {") > client.indexOf("Player tried to use noclip (V15 / Susano)"));
assert.match(client, /eventName == 'CEventGunShotBulletImpact'/);
assert.match(client, /if eventName ~= 'CEventGunShot' then return end/);
assert.match(client, /internalAddEventHandler\('CEventGunShot'/);
assert.match(client, /internalAddEventHandler\('CEventGunShotBulletImpact'/);
assert.match(client, /internalAddEventHandler\('CEventShockingExplosion'/);
assert.match(client, /internalAddEventHandler\('CEventShockingFire'/);
assert.match(client, /deleteOwnedDestroyedVehicle\(vehicle\)/);
assert.match(client, /native\('GetInvokingResource', nil\) ~= nil/);
assert.match(client, /\(now - state\.lastShotTime\) % 4294967296 >= 50/);
assert.match(client, /trajectoryDeviation > 3\.0/);
assert.match(client, /screenDeviation > 210/);
assert.match(client, /recentSuspicious >= 3/);
assert.match(client, /shot\.mouseVelocity or 0\) > 100/);

// The bullet-existence corroborator is sampled at fire time, never in the impact branch: after a
// frame the projectile has always left the 5m radius, so an impact-branch answer would be noise.
assert.match(client, /privatePinnedNative\('IsBulletInArea'\)/);
// Ordering against the branch marker, not against shotData: the impact branch sits EARLIER in the
// file, so a "probe before shotData" check would still pass with the probe moved into it.
assert.ok(
  client.indexOf("privatePinnedNative('IsBulletInArea')")
    > client.indexOf("if eventName ~= 'CEventGunShot' then return end"),
  "IsBulletInArea must be probed inside the CEventGunShot branch, i.e. at fire time"
);
assert.match(client, /bulletNearby = bulletNearby,/);
// Fail-safe direction, and the single line most likely to rot in a refactor: only an explicitly
// sampled false escalates. A nil probe (native missing, pcall failed) must still earn the three
// strikes - rewriting this as `not shot.bulletNearby` turns a MISSING signal into instant bans.
assert.match(client, /if shot\.bulletNearby == false then/);
assert.ok(
  !/if not shot\.bulletNearby then/.test(client),
  "an unsampled bullet probe must never escalate"
);
assert.ok(
  client.includes("Player tried to use silent aim (V52)")
    && client.includes("'SilentAim', 'silent-aim-dot', 3, 30000"),
  "the escalation must sit alongside the strike path, not replace it"
);
assert.match(client, /state\.vehiclePoolBaselineReady/);
assert.match(client, /yawDelta = Trusted\.math\.abs/);
// The window is derived, not chosen: see the two-stage confirmation guard in
// test-wails-security.mjs. 5000ms could not confirm at the slow end of aimBot's own jitter.
assert.match(client, /'AimBot', 'aimbot-steady-fov', 5, 8000/);
for (const weaponNative of [
  "GetWeaponComponentDamageModifier", "GetWeaponComponentAccuracyModifier",
  "GetWeaponComponentRangeDamageModifier", "GetWeaponComponentRangeModifier",
  "GetWeaponDamageModifier", "GetPlayerWeaponDamageModifier", "GetPlayerWeaponDefenseModifier",
  "GetPlayerWeaponDefenseModifier_2", "GetPlayerMeleeWeaponDefenseModifier",
  "GetPlayerMeleeWeaponDamageModifier",
]) {
  assert.ok(client.includes(`'${weaponNative}'`), `missing WaveShield weapon modifier native ${weaponNative}`);
}
assert.match(client, /WEAPON_PISTOL = 26\.0/);
assert.match(client, /damageModifier > 1\.1/);
assert.match(client, /accuracyModifier > 1\.2/);
assert.match(client, /rangeDamageModifier > 1\.0/);
assert.match(client, /rangeModifier > 1\.0/);
// The weapon state contradictions #1, #2, #3, #4, #5, #7 and #8 carry these codes.
for (const spoofCode of [96, 168, 97, 98, 99, 95, 169]) {
  assert.ok(
    client.includes(`Player tried to use weapon spawner (V${spoofCode})`),
    `missing weapon spoof contradiction code V${spoofCode}`,
  );
}
assert.match(client, /sampleElapsed > 25 and sampleElapsed <= 15000/);
assert.match(client, /if infiniteCount >= 3 then/);
assert.match(client, /report\('InfiniteAmmo', 'Player tried to use infinite ammo \(V\d+\): /);
assert.match(client, /report\('AntiNoReload', 'Player tried to use no reload \(V\d+\): /);
assert.match(client, /enabled\('AntiInfiniteStamina'\) and not hasGrant\('stamina'\)/);
assert.match(client, /native\('IsPedSprinting', false, ped\)/);
assert.match(client, /local stamina = native\('GetPlayerSprintStaminaRemaining', 0, playerId\)/);
assert.match(client, /state\.stamina = stamina >= 99\.5 and \(state\.stamina \+ 1\) or 0/);
assert.match(client, /state\.stamina >= 6 then report\('AntiInfiniteStamina'/);
for (const strikeKey of [
  "ammo-total:", "health-refill", "vehicle-teleport", "vehicle-plate", "voice-range",
]) {
  assert.doesNotMatch(
    client,
    new RegExp(`else\\s+resetStrike\\('${strikeKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    `${strikeKey} strikes must survive clean samples inside their active window`,
  );
}
assert.match(client, /native\('GetEntityScript', nil, vehicle\)/);
assert.match(client, /script == '_cfx_internal' or not resourceKnown/);
assert.match(client, /state\.ownedVehicles\[vehicle\] = detectionNow/);
assert.doesNotMatch(client, /authorizedIsolatedVehicles/);
assert.doesNotMatch(client, /Trusted\.ConsumeInstalledEntityObservation\(model\)/);
assert.match(client, /native\('IsVehiclePreviouslyOwnedByPlayer'/);
assert.match(client, /currentSpeed > speedLimit/);
assert.match(client, /maxSpeed \+ tolerance \/ 3\.6/);
assert.match(client, /or \(maxSpeed \* 1\.5\)/);
assert.match(client, /local tooQuick = acceleration > 15\.0/);
// The installed-texture authorization was never fed (client observations authorise nothing since
// 2026-08-14) and is removed; nothing a client resource claims may exempt a menu texture.
assert.doesNotMatch(client, /IsInstalledTextureAllowed|UpdateInstalledTextureAuthorization|installedAllowedTextures/);
assert.match(client, /allowedWeaponsAuthority\(\s*'contains', state, candidate\.normalized/);
assert.match(client, /textureBaselineAuthority\(\s*'contains', suite\.states, texture/);
assert.doesNotMatch(client, /suite\.states\.allowedWeapons\[|suite\.states\.textureBaseline\[/);
assert.match(client, /'PICKUP_' \.\. suite\.standardWeaponNames\[index\]/);
assert.match(client, /togglePickupForPlayer\(playerId, state\.pickupHashes\[index\], false\)/);
assert.match(client, /privatePinnedNative\('ToggleUsePickupsForPlayer'\)\(playerId, pickupHash, enabledForPlayer == true\)/);
assert.doesNotMatch(client, /native\('ToggleUsePickupsForPlayer'/);
assert.doesNotMatch(client, /Trusted\.pcall\(privatePinnedNative\('ToggleUsePickupsForPlayer'\)/);
assert.match(client, /report\('AntiVehiclePlateChanger', 'Player tried to change vehicle plate \(V\d+\)'\)/);
assert.match(server, /exactBlacklistedAnimation or broadAnimationRange/);
assert.match(server, /attachBone == 24 or attachBone == 28/);
assert.match(
  server,
  /detection = 'AntiRequestControl'[\s\S]*convar = 'sv_filterRequestControl'[\s\S]*enabledValue = '4'/,
);
assert.match(server, /activeFor\(sender, 'AntiRequestControl'\)/);
assert.doesNotMatch(server, /bypassed\(\s*(?:src|sender|target)\s*\)/);
assert.match(server, /type\(pedEntities\) ~= 'table' or #pedEntities ~= 1 then return end/);
assert.match(
  server,
  /NetworkGetEntityOwner\(entity\) ~= sender then[\s\S]*entityType ~= 1 and entityType ~= 2 then return end[\s\S]*exceedsRate\(sender, 'request-control'[\s\S]*if exceeded then[\s\S]*CancelEvent\(\)/,
);
assert.match(server, /consumeInstalledEntityIntent\(sender, 'explosion', explosionType\)/);
assert.match(server, /mode == 'weapon-modifier'/);
assert.match(server, /mode == 'voice-range'/);
assert.match(server, /SetVehicleHandlingFloat = \{ detection = 'AntiVehicleModifications'/);
assert.match(sharedLua, /installEntityIntentHook\('AddExplosion'/);

// A server-side observation is per player, so its throttle must be keyed per player. Keyed by
// native alone, the ordinary framework pattern of looping over GetPlayers() and calling the same
// native for each of them collapsed into one observation, and every player after the first got no
// authorised-action window for an operation their own server performed - a false-positive ban.
assert.match(
  sharedLua,
  /local observationKey = action \.\. '\\0' \.\. nativeName\r?\n\s*if isServer then\r?\n\s*observationKey = observationKey \.\. '\\0' \.\. originalTostring\(tonumber\(target\) or target\)/,
  "server-side observation throttle must be keyed per target player",
);
assert.match(sharedLua, /weaponHash = weaponHash, value = value/);
// Detail = the native's first argument (the texture dict, the voice distance), through the shared
// argument pickers since 2026-10-02.
// The texture request has its own hook: only the stock menu dictionaries, each at most every 30 s.
assert.match(sharedLua, /originalExports\.Wails:ObserveInstalledAction\('RequestStreamedTextureDict', name, nil\)/);
assert.doesNotMatch(sharedLua, /installHook\('RequestStreamedTextureDict'/);
assert.match(sharedLua, /installHook\(nativeName, 'voice', nil, hookArgument\.first\)/);
assert.match(sharedLua, /first = function\(value\) return value end,\s*\n\s*second = function\(_, value\) return value end,\s*\n\s*third = function\(_, _, value\) return value end,\s*\n\s*fourth = function\(_, _, _, value\) return value end,\s*\n\s*fifth = function\(_, _, _, _, value\) return value end,\s*\n\s*yes = function\(\) return true end,\s*\n\s*no = function\(\) return false end,/);
assert.match(sharedJs, /wrapEntityIntent\("AddExplosion"/);
assert.match(sharedJs, /\(weaponHash, value\) => \(\{ weaponHash, value \}\)/);
assert.match(sharedLua, /RenderScriptCams'.*toggle = render, ease = ease, easeTime = easeTime/s);
assert.match(sharedJs, /RenderScriptCams".*toggle: render, ease, easeTime/s);
assert.match(server, /local toggle = type\(detail\) == 'table' and detail\.toggle or detail/);
assert.doesNotMatch(client, /trustedSessionState\.lastInstalledCamEaseAt/);
assert.doesNotMatch(client, /trustedSessionState\.lastInstalledTeleportAt/);
assert.match(server, /if populationType <= 4 then[\s\S]*if disableNpcPopulation then CancelEvent\(\) end[\s\S]*return/);
assert.match(
  server,
  /if populationType == 5 then[\s\S]*handleReleasedVehicleCreation\(entity, sender, spawnVehicleAiActive\)[\s\S]*hasPedAiV2Evidence\(entity, sender\)[\s\S]*exceedsRate\(sender, 'entity:ai-ped-marked', 6, 1000\)/,
);
// WaveShield judges three things on a released vehicle, not one. The blacklist is the reason this
// lane has to exist at all: spawning a vehicle and immediately marking it as no longer needed is
// the standard way to walk a blacklisted model past a check that only sees types 6/7.
assert.match(
  server,
  /local function handleReleasedVehicleCreation[\s\S]*hasReleasedPlayerOwnedVehicle\(vehicle, sender\)[\s\S]*policyHashContains\('BlackListedVehicles', model\)[\s\S]*ban\(sender, 'VehicleBlacklist'[\s\S]*releasedVehicleLimits\.creationThrowMps[\s\S]*ban\(sender, 'AntiThrowVehicles'[\s\S]*hasStagedVehicleSpawnEvidence\(vehicle, sender\)/,
);
assert.match(
  server,
  /if not playerScriptFamilyActive then return end[\s\S]*local model = GetEntityModel\(entity\)[\s\S]*consumeInstalledEntityIntent\(\s*sender, entityType, model\s*\)/,
);
assert.doesNotMatch(
  server,
  /local function hasReleasedPlayerOwnedVehicle[\s\S]*GetVehicleType[\s\S]*local function readAntiThrowVehicleSpeed/,
);
// The seven net game events WaveShield blocks outright. Four of them have no Lua handler in Wails
// at all, so without this table there is simply no coverage for them.
for (const [detection, eventName] of [
  ["AntiRagdollExploit", "RAGDOLL_REQUEST_EVENT"],
  ["AntiPickupSpawn", "NETWORK_GIVE_PICKUP_REWARDS_EVENT"],
  ["AntiPickupSpawn", "GIVE_PICKUP_REWARDS_EVENT"],
  ["AntiNetEventAbuse", "PLAYER_TAUNT_EVENT"],
  ["AntiNetEventAbuse", "NETWORK_PLAY_AIRDEFENSE_FIRE_EVENT"],
  ["AntiNetEventAbuse", "BLOCK_WEAPON_SELECTION"],
  ["AntiNetEventAbuse", "NETWORK_SPECIAL_FIRE_EQUIPPED_WEAPON"],
]) {
  assert.match(
    server,
    new RegExp(`detection = '${detection}',[^\n]*name = '${eventName}'`),
    `${eventName} must stay bound to the ${detection} switch`,
  );
}
const stateBagStart = client.indexOf("local addStateBagChangeHandler = privatePinnedNative('AddStateBagChangeHandler')");
assert.ok(stateBagStart >= 0, "missing protected lib:progressProps statebag handler");
const stateBagEnd = client.indexOf("threadRuntime.create(function()", stateBagStart);
const stateBagHandler = client.slice(stateBagStart, stateBagEnd);
const stateBagBoundsStart = client.indexOf("local function stateBagPayloadExceedsBounds(root)");
const stateBagBounds = client.slice(stateBagBoundsStart, stateBagStart);
assert.match(stateBagHandler, /'lib:progressProps'/);
assert.match(stateBagHandler, /replicated ~= true/);
assert.match(stateBagHandler, /stateBagPayloadExceedsBounds\(value\)/);
assert.match(stateBagBounds, /entryCount > 10/);
assert.match(stateBagBounds, /totalNodes > 64/);
assert.match(stateBagBounds, /frame\.depth >= 4/);
assert.match(stateBagBounds, /totalStringBytes > 8192/);
assert.doesNotMatch(stateBagHandler, /#value <= 10/);
assert.match(stateBagHandler, /sourcePlayer ~= native\('PlayerId', -2\)/);
assert.match(stateBagHandler, /report\(\s*'StateBagCrashPayload'/s);
assert.doesNotMatch(stateBagHandler, /\bQuitGame\s*\(|while\s+true\s+do/);
const playerCrasherStart = client.indexOf("local function isRappelVehicle(vehicle)");
const playerCrasherWorkerStart = client.indexOf("threadRuntime.create(function()", playerCrasherStart + 80);
const playerCrasherEnd = client.indexOf("threadRuntime.create(function()", playerCrasherWorkerStart + 40);
assert.ok(playerCrasherStart >= 0 && playerCrasherEnd > playerCrasherStart, "missing AntiPlayerCrasher worker");
const playerCrasherBlock = client.slice(playerCrasherStart, playerCrasherEnd);
assert.match(playerCrasherBlock, /enabled\('AntiPlayerCrasher'\)/);
assert.match(playerCrasherBlock, /GetIsTaskActive', false, ped, 67/);
assert.match(playerCrasherBlock, /GetVehicleClass', -1, vehicle\) == 15/);
assert.match(playerCrasherBlock, /'blimp2'/);
assert.match(playerCrasherBlock, /invalidSamples < 3/);
assert.match(playerCrasherBlock, /ClearPedTasksImmediately/);
assert.match(playerCrasherBlock, /report\(\s*'AntiPlayerCrasher'/s);
assert.ok(
  playerCrasherBlock.lastIndexOf("clearInvalidRappelTask(ped)")
    < playerCrasherBlock.search(/report\(\n\s+'AntiPlayerCrasher'/),
  "AntiPlayerCrasher must clear the invalid task before entering the ban pipeline",
);
assert.match(client, /trustedBanPlayer\('NoClip', 'Player tried to use noclip \(V15 \/ Susano\)'\)/);
assert.doesNotMatch(client, /currentNoClipStrike\('V15'/);
const noClipWorkers = client.slice(client.indexOf("threadRuntime.create(function()\n    local state = {"));
// The one allowed call is the V13/V14 flag reset (owner-authorised 2026-10-08): it puts a flagged ped back on
// its last grounded position on flags one and two. Nothing else in the NoClip workers may move a ped.
assert.equal(noClipWorkers.match(/SetEntityCoords/g)?.length ?? 0, 1);
assert.match(noClipWorkers, /privatePinnedNative\('SetEntityCoords'\)\(ped, state\.safeCoords\.x, state\.safeCoords\.y, state\.safeCoords\.z, false, false, false, false\)/);
assert.doesNotMatch(noClipWorkers, /print\("detected"\)/);
assert.doesNotMatch(noClipWorkers, /height-speed-mismatch/);
const magnetoOwnedStart = client.indexOf("if isPlayerOrScriptVehicle and owner == playerId and not previouslyOwned then");
const magnetoOwnedEnd = client.indexOf("if isolatedOn and firstObservedVehicle", magnetoOwnedStart);
assert.ok(magnetoOwnedStart >= 0 && magnetoOwnedEnd > magnetoOwnedStart, "missing owned-vehicle Magneto boundary");
assert.doesNotMatch(client.slice(magnetoOwnedStart, magnetoOwnedEnd), /deleteVehicle\(vehicle\)/);
// Magneto airborne: one strike per pass (not per pooled vehicle), and a car lying on its roof
// after a crash is never evidence - both were false bans.
const magnetoPoolStart = client.indexOf("local airborneStreaks = {}");
const magnetoPoolEnd = client.indexOf("state.magnetoAirborneStreaks = airborneStreaks", magnetoPoolStart);
assert.ok(magnetoPoolStart >= 0 && magnetoPoolEnd > magnetoPoolStart, "missing Magneto airborne pool boundary");
const magnetoPoolLoop = client.slice(magnetoPoolStart, magnetoPoolEnd);
assert.doesNotMatch(magnetoPoolLoop, /'magneto-airborne'/, "Magneto airborne must not strike per vehicle");
assert.doesNotMatch(magnetoPoolLoop, /IsEntityUpsidedown/, "an inverted car is not Magneto evidence");
assert.match(
  client.slice(magnetoPoolEnd, magnetoPoolEnd + 800),
  /if magnetoHeld then\s+confirm\(\s+'Magneto', 'magneto-airborne', 3, 9000,/,
);
// Magneto attach-to-ped: the vehicle the ped rides is tied to it by the game (a motorcycle in a wheelie
// reports the ped), which banned honest riders. The ridden vehicle (current, and the one the sampler saw
// the ped in, because GetVehiclePedIsIn reads 0 while entering/leaving) is skipped; any other vehicle
// attached to the ped still counts.
assert.match(
  magnetoPoolLoop,
  /local ownVehicle = native\('GetVehiclePedIsIn', 0, ped, false\)\s+local sampledVehicle = state\.lastVehicle\s+for _, vehicle in Trusted\.ipairs\(vehicles\)/,
  "Magneto must read the ridden vehicle once per pass, before the pool loop",
);
assert.match(
  magnetoPoolLoop,
  /if magnetoOn and vehicle ~= ownVehicle and vehicle ~= sampledVehicle\s+and native\('GetEntityAttachedTo', 0, vehicle\) == ped\s+then\s+confirm\(\s+'Magneto', 'magneto', 3, 9000,/,
  "Magneto attach-to-ped must skip the ridden vehicle and keep the 3-in-12s strike",
);
assert.match(server, /return state\.count >= limit, state\.count/);
assert.match(server, /stageDisconnectedBan/);
assert.match(server, /GrantPlayerAction/);
assert.match(server, /ban\(src, 'Teleport', 'Player tried to teleport \(V\d+\)'\)/);
assert.match(server, /'weapon-mismatch',\s*3,\s*2500/s);
assert.match(server, /'Anti-Invincible V2',\s*'Player tried to use invincible \(V\d+\)'/);
assert.match(server, /pushActiveActionGrants/);
for (const disabledByDefault of [
  "GiveWeapon", "InfiniteAmmo", "AimBot", "ExplosiveBullets", "SpawnVehicle", "SpawnPed",
  "SpawnObject", "SpawnExplosion", "InvisibleExplosion", "SpawnParticle", "AttachedParticle",
  "SilentAim", "AntiLuaMenu", "AntiInfiniteStamina", "AntiWeaponSpawner",
  "AntiWeaponComponentModifier", "AntiWeaponDamagesModifier", "AntiNoReload", "AntiPickupSpawn",
  "AntiRequestControl", "AntiSpawnIsolatedVehicles", "AntiAttachVehicles", "AntiVehicleModifications",
  "AntiVoiceExploits", "ChatCrashPayload", "StateBagCrashPayload",
  "AntiPlayerCrasher",
  "AntiSoloSession",
]) {
  assert.match(
    sharedTypes,
    new RegExp(`(?:^|\\n)\\s*(?:"${disabledByDefault}"|${disabledByDefault}): false,`),
    `${disabledByDefault} must remain disabled until controlled FXServer validation`,
  );
}

// WaveShield's boundary treats the configured count as the triggering event, not as an extra
// free operation. This mirrors the production `state.count >= limit` comparison above.
const rateWindow = { startedAt: 0, count: 0 };
const exceedsConfiguredRate = (limit) => ++rateWindow.count >= limit;
for (let index = 0; index < 4; index += 1) {
  assert.equal(exceedsConfiguredRate(5), false, `event ${index + 1} must remain within the limit`);
}
assert.equal(exceedsConfiguredRate(5), true, "the configured limit must trigger the rate window");


// --- Batch of vehicle/weapon/animation detections ported from the predecessor project ---
// Every one of them is gated on its own panel toggle and ships disabled by default.
for (const toggle of [
  "AntiVehicleRepair",
  "AntiVehicleGodmode",
  "AntiVehicleFuel",
  "AntiVehicleParachute",
  "AntiBulletproofTires",
  "AntiRainbowVehicle",
  "AntiAmmoGive",
  "ForcedAnimationBlock",
]) {
  assert.ok(
    client.includes("enabled('" + toggle + "')"),
    toggle + " must be gated on its own policy toggle in the client",
  );
  assert.match(
    sharedTypes,
    new RegExp("^  " + toggle + ": false,$", "m"),
    toggle + " must ship disabled by default",
  );
}

// AntiRainbowVehicle judges only the driver who network-owns the car. The colour replicates to
// every occupant, so without the gate a passenger was kicked for the driver's cycle; without the
// ownership check a driver was kicked for a cheater who took control of the car to cycle it.
{
  const rainbowAt = client.indexOf("local rainbowJudged = enabled('AntiRainbowVehicle')");
  assert.notEqual(rainbowAt, -1, "AntiRainbowVehicle must be gated through rainbowJudged");
  const rainbowGate = client.slice(rainbowAt, client.indexOf("then", rainbowAt));
  assert.match(rainbowGate, /\band driver\b/, "AntiRainbowVehicle must only judge the driver");
  assert.match(
    rainbowGate,
    /native\('NetworkGetEntityOwner', -2, vehicle\) == native\('PlayerId', -1\)/,
    "AntiRainbowVehicle must only judge the vehicle's network owner",
  );
  const rainbowReset = client.slice(rainbowAt, client.indexOf("elseif", rainbowAt));
  for (const field of ["lastVehicleColour = nil", "vehicleColourChanges = 0", "vehicleColourWindowAt = detectionNow"]) {
    assert.ok(
      rainbowReset.includes("state." + field),
      "AntiRainbowVehicle must drop its " + field.split(" ")[0] + " while not judged",
    );
  }
  assert.equal(
    (client.match(/report\('AntiRainbowVehicle'/g) || []).length,
    1,
    "AntiRainbowVehicle must have exactly one report site, behind the gate",
  );
  assert.ok(
    client.indexOf("report('AntiRainbowVehicle'") > rainbowAt,
    "the AntiRainbowVehicle report must sit behind the driver/owner gate",
  );
}

// ForcedAnimationBlock is mitigation, never enforcement. Which client started an animation is not
// observable from Lua, so a player carrying a blacklisted clip is as likely to be the victim of a
// forced animation as its author. The predecessor banned on this and would have banned the victim.
assert.ok(
  !/report\(\s*'ForcedAnimationBlock'/.test(client)
    && !/confirm\(\s*\n?\s*'ForcedAnimationBlock'/.test(client),
  "ForcedAnimationBlock must never report or confirm - it clears the task and logs",
);
assert.match(client, /native\('ClearPedTasks', nil, ped\)/);
// It is also disarmed by an empty list, like every other list-dependent toggle.
assert.match(server, /ForcedAnimationBlock = 'BlackListedAnimations',/);

// An additive policy key must exist in both Lua validators and in the server's safe rollout
// fallback. Missing the client copy makes every current init envelope fail before the NUI
// transport starts. A previous Panel schema may omit an additive key; both sides normalize that
// omission to the disabled empty list while retaining exact rejection for every other drift.
//
// Read the set out of each validator rather than restating it: a key that gets added to one side
// and forgotten on the other is the failure this pins, and a second hardcoded copy here would be
// a third place to forget.
const additiveKeySet = (source, marker) => {
  const markerAt = source.indexOf(marker);
  assert.notEqual(markerAt, -1, `missing ${marker}`);
  const setAt = source.indexOf("local additiveKeys = {", markerAt);
  const setEnd = source.indexOf("}", setAt);
  assert.ok(setAt > markerAt && setEnd > setAt, `missing additiveKeys set after ${marker}`);
  return [...source.slice(setAt, setEnd).matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*=\s*true/g)]
    .map((match) => match[1])
    .sort();
};
const serverAdditiveKeys = additiveKeySet(
  server,
  "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)",
);
assert.deepEqual(
  additiveKeySet(client, "Trusted.sanitizeLegacyDetectionPolicy = function(policy)"),
  serverAdditiveKeys,
  "client and server must tolerate exactly the same absent additive policy keys",
);
assert.deepEqual(serverAdditiveKeys, ["AllowedPedModels", "BlackListedAnimations", "FreeCamWhitelist", "LuaMenuWhitelist", "VehicleSpeedToleranceKmh"]);
for (const key of serverAdditiveKeys) {
  if (key === "VehicleSpeedToleranceKmh") {
    for (const source of [server, client]) assert.match(source, /VehicleSpeedToleranceKmh = 'number'/);
    assert.match(server, /VehicleSpeedToleranceKmh = -1,/);
    continue;
  }
  assert.match(server, new RegExp(`${key} = 'stringList',`));
  assert.match(client, new RegExp(`${key} = 'stringList',`));
  // The disabled-rollout fallback has to carry it too, or a resource that is newer than its
  // ingress-api fails the exact key count instead of running with the mitigation off.
  assert.match(server, new RegExp(`${key} = \\{\\},`));
}
// Absence is normalized per key and the acceptance count follows the number actually absent.
// The earlier single-key form (`seen == expectedCount - 1`) silently rejected a snapshot that
// omitted two of them, which is exactly what a two-step Panel rollout produces.
for (const source of [server, client]) {
  assert.match(source, /if clean\[key\] == nil then\s+clean\[key\] = key == 'VehicleSpeedToleranceKmh' and -1 or \{\}/);
  assert.match(source, /seen == expectedCount - absentAdditiveKeys and clean or nil/);
}

const legacyValidatorSchemaKeys = (source, marker) => {
  const markerAt = source.indexOf(marker);
  assert.notEqual(markerAt, -1, `missing ${marker}`);
  const schemaAt = source.indexOf("local schema = {", markerAt);
  const schemaEnd = source.indexOf("\n    }", schemaAt);
  assert.ok(schemaAt > markerAt && schemaEnd > schemaAt, `missing schema block after ${marker}`);
  const keys = [...source.slice(schemaAt, schemaEnd).matchAll(/\b([A-Za-z][A-Za-z0-9_]*)\s*=\s*'(?:boolean|number|string|stringList|numberList)'/g)]
    .map((match) => match[1]);
  assert.equal(new Set(keys).size, keys.length, `${marker} contains a duplicate schema key`);
  return keys.sort();
};
assert.deepEqual(
  legacyValidatorSchemaKeys(client, "Trusted.sanitizeLegacyDetectionPolicy = function(policy)"),
  legacyValidatorSchemaKeys(server, "function WailsSessionSecurityPrivate.validateLegacyDetectionPolicy(policy)"),
  "client and server legacy-policy validators must recognize exactly the same fields",
);

// AntiVehicleGodmode may not ban on the client witness alone: the flag it reads is exactly what a
// hooked native can lie about. The server re-reads the occupied vehicle over OneSync first, and an
// uncorroborated report must acknowledge and return before it can reach reportAndBanPlayer.
const godmodeBranch = server.indexOf("if detectionType == 'AntiVehicleGodmode' then");
assert.ok(godmodeBranch > -1, "AntiVehicleGodmode needs a server corroboration branch");
const godmodeBody = server.slice(godmodeBranch, godmodeBranch + 2200);
assert.match(godmodeBody, /trustedPcall\(GetVehicleEngineHealth, vehicle\)/);
assert.match(godmodeBody, /if not corroborated then/);
assert.ok(
  godmodeBody.indexOf("acknowledgeDurableDetectionReport(src, reportId)")
    < godmodeBody.indexOf("corroborated by OneSync (engine"),
  "the uncorroborated path must return before the corroboration is recorded and the ban proceeds",
);
// The client half stays passive. The predecessor wrote SetVehicleEngineHealth twice a second to
// see whether the write stuck, which races every legitimate repair script and replicates.
// Matches a call, not a mention: the name legitimately appears in the installer native list
// and in the action-category map, and describing the rejected design in a comment is not a call.
assert.ok(
  !client.includes("native('SetVehicleEngineHealth'")
    && !client.includes("privatePinnedNative('SetVehicleEngineHealth')("),
  "the godmode probe must never write vehicle health - AGENTS.md forbids state-changing probes",
);

// The second AntiTeleportInVehicle signal must be a state, not a transient. legacyMain samples at
// 1900-2100ms and a normal entry animation regularly finishes between two samples, so keying on
// CTaskEnterVehicle (163) would have reported honest players for ordinary driving.
assert.ok(
  !/GetIsTaskActive', false, ped, 163/.test(client),
  "vehicle entry must not be judged from the transient enter-vehicle task at this cadence",
);
assert.match(client, /'AntiTeleportInVehicle', 'vehicle-entry-distance', 2, 15000,/);
// The resource catalog the server pushes must pass the client's own check, or every player is dropped
// with invalid-resource-catalog (live 2026-10-04: a started resource whose name is not [%w_.-]).
{
  const catalogStart = client.indexOf('AUTHORITATIVE_CLIENT_EVENTS.resourceCatalogUpdate, function');
  const catalogHandler = client.slice(catalogStart, client.indexOf("'invalid-resource-catalog'", catalogStart));
  assert.match(catalogHandler, /#name < 1 or #name > 128\s*or Trusted\.string\.find\(name, '%c'\)/);
  assert.ok(!/%w_/.test(catalogHandler), 'the client must not be stricter than the server catalog');
  const serverCatalog = server.slice(server.indexOf('function WailsSessionSecurityPrivate.buildStartedResourceCatalog()'));
  assert.match(serverCatalog.slice(0, 900), /#name >= 1 and #name <= 128 and not name:find\('%c'\)/);
}
// Invincibility a managed script holds excuses AntiInvincible (live false ban 2026-10-04, after the
// character creator closed). Only a provenance-checked call records it: the record sits behind the
// unmanaged refusal, and the lane skips per state, never by turning the whole detection off.
{
  const observe = client.slice(client.indexOf("registerInstalledActionExport, 'ObserveInstalledAction'"));
  assert.ok(
    observe.indexOf("if unmanaged == true and Trusted.ProvenanceCheckedObservationNatives[nativeName] == true then")
      < observe.indexOf("if Trusted.InstalledProtectionStates[nativeName] then"),
    "an injected invincibility call must never become a holder",
  );
  assert.match(client, /if heldInvincible then\s*resetStrike\('invincible-flag'\)\s*elseif native\('GetPlayerInvincible'/);
  assert.match(client, /if heldUndamageable then\s*resetStrike\('invincible-damageable'\)\s*elseif not native\('GetEntityCanBeDamaged'/);
  assert.match(client, /if holder\.resource == stoppedResource then\s*trustedSessionState\.installedProtectionHolders\[key\] = nil/);
}
// The duplicated entered-vehicle event lane judges the entry into a car, never a seat change inside
// it: a seat-change script raises the same events (live false ban 2026-10-04). The reseat check
// must return before the duplicate window is evaluated, and the on-foot sampler must clear it.
{
  const hijack = client.slice(
    client.indexOf("eventName == 'CEventNetworkPlayerEnteredVehicle'"),
    client.indexOf("'Player tried to teleport in vehicle (V45)'"),
  );
  assert.match(hijack, /local reseat = state\.lastVehicle == vehicle/);
  assert.ok(
    hijack.indexOf("if reseat then") < hijack.indexOf("% 4294967296 < 100 then"),
    "a seat change must be ruled out before the duplicate-event window",
  );
  assert.match(client, /state\.lastVehicle = 0\s+state\.vehicleHijackEntered = 0/);
}
assert.match(client, /local reachable = Trusted\.math\.max\(30\.0, elapsed \/ 1000\.0 \* 12\.0\)/);
// Falling and parachuting cover ground faster than any gait while the ped is still on foot.
assert.match(client, /local airborne = native\('GetPedParachuteState', 0, ped\) > 0/);

// Armour had no delta lane: AntiOverrideHealthStats only judged the absolute ceiling and
// AntiInfiniteRefill only tracked health, so a repeated 0 -> 100 refill sat inside both.
assert.match(client, /'AntiInfiniteRefill', 'armour-refill', 2, 8000,/);
assert.match(client, /'AntiInfiniteRefill', 'health-refill', 2, 8000,/);

// Bulletproof tyres: the predecessor returned out of its while loop for exempt vehicle classes,
// which terminated the detection thread for the rest of the session. This one folds into the
// existing sampler, so an exempt class must simply not match rather than end anything.
const tyreBranch = client.indexOf("enabled('AntiBulletproofTires')");
assert.ok(tyreBranch > -1);
const tyreBody = client.slice(tyreBranch, tyreBranch + 900);
assert.ok(!/\breturn\b/.test(tyreBody), "the tyre branch must not return out of the sampler");
for (const exemptClass of [10, 11, 13, 14, 15, 16, 19, 21]) {
  assert.ok(
    tyreBody.includes("class ~= " + exemptClass),
    "vehicle class " + exemptClass + " must stay exempt from the burstable-tyre check",
  );
}


// The on-foot speed ceiling sits at 9.5 m/s. A GTA sprint tops out near 7, so the previous 14.0
// left a band in which a moderate speed hack never registered at all.
assert.match(client, /local maxSpeed, action = 9\.5, 'Default'/);
// Falling and swimming keep their own envelopes; lowering the default must not touch them.
assert.match(client, /maxSpeed, action = 60\.0, 'Falling'/);
assert.match(client, /maxSpeed, action = 18\.0, 'Swimming'/);

// Threshold and window are one decision, not two numbers. The lane gates itself on its own timer
// inside a worker with its own poll, so two consecutive checks can be a full extra tick apart;
// both of those are read from the source below rather than restated as literals. A window that
// cannot span (threshold - 1) of those worst-case gaps makes the detection
// unreachable rather than stricter - the exact failure mode AGENTS.md records for antiPlayerCrasher.
const speedStrike = client.match(/'SpeedHack', 'speed-hack:' \.\. action, (\d+), (\d+),/);
assert.ok(speedStrike, "the SpeedHack confirm call must remain greppable");
{
  const threshold = Number(speedStrike[1]);
  const windowMs = Number(speedStrike[2]);
  // Both read from the source, never restated here. These used to be literals mirroring the
  // shipped values, which is the same drift trap the numbers themselves are: halving the poll or
  // the gate left the assertion passing against a cadence the client no longer runs at.
  assert.match(client, /waitForGameplayDetection\('legacyMain', slotClock\.cycle\(\)\)/, "legacyMain must keep a jittered slot poll");
  const speedGate = client.match(/state\.speedNextCheckAt = \(speedNow \+ (\d+)\)/);
  assert.ok(speedGate, "the SpeedHack lane must keep its own gate");
  const workerTickMaxMs = slotPoll(client).maxMs;
  const gateMs = Number(speedGate[1]);
  // A check happens on the first tick at or after the gate expires, so the worst case is the gate
  // plus a whole tick.
  const worstCaseGapMs = gateMs + workerTickMaxMs;
  assert.ok(
    windowMs > (threshold - 1) * worstCaseGapMs,
    `SpeedHack needs ${threshold} strikes but its ${windowMs}ms window cannot span ` +
      `${threshold - 1} gaps of up to ${worstCaseGapMs}ms - the detection would be unreachable`,
  );
}

// Damage without a preceding gunshot. The predecessor placed this last in an elseif chain with no
// damage-type filter, so it fired on every punch and every vehicle ram - a guaranteed mass false
// ban. Both exclusions are load-bearing and must stay ahead of the verdict.
const damageBranch = client.indexOf("if eventName == 'CEventNetworkEntityDamage' then");
assert.ok(damageBranch > -1, "the damage witness needs its own event branch");
{
  const body = client.slice(damageBranch, damageBranch + 12000);
  assert.match(body, /GetWeaponDamageType', 0, weaponHash\) ~= 3/);
  assert.match(body, /IsPedInAnyVehicle', false, ped, false\) == true/);
  assert.ok(
    body.indexOf("GetWeaponDamageType") < body.indexOf("'damage-without-shot'"),
    "melee and vehicle damage must be excluded before the verdict, not after it",
  );
  assert.match(body, /'AntiKill', 'damage-without-shot', 3, 20000,/);
  // It only ever judges damage this player dealt to somebody else.
  assert.match(body, /attacker ~= ped or victim == ped/);
}
// A client report needs a server-side grant scope or the weapon grant passed to confirm is inert.
assert.match(server, /AntiKill = \{ weapon = true \}/);


// --- False bans observed on a live server, 2026-09-01 ---
// Loading, respawn, character switch and cutscenes pass through states that these two lanes could
// not tell apart from cheat evidence. The remedy is the one the NoClip lane already documents:
// exclude the transition, do not weaken the predicate.
assert.match(client, /state\.transitionSettleUntil = \(native\('GetGameTimer', 0\) \+ 8000\) % 4294967296/);
assert.match(client, /native\('IsPlayerSwitchInProgress', false\) == true/);
assert.match(client, /native\('IsScreenFadedOut', false\) == true/);

// AntiNoRagdoll banned players during the spawn a framework performs with ragdoll disabled.
{
  const branch = client.indexOf("if not hasGrant('appearance') and not dead and not inVehicle");
  assert.ok(branch > -1, "the AntiNoRagdoll guard chain must stay greppable");
  const guards = client.slice(branch, client.indexOf("'no-ragdoll'", branch));
  assert.ok(
    guards.includes("not transitionSettling"),
    "AntiNoRagdoll must not evaluate during a spawn/respawn/switch transition",
  );
}

// AntiSpawnIsolatedVehicles had two blind spots by construction, and the fix for each has a
// different legitimate counterpart - which is why they are treated differently.
{
  const lane = blockBetween(
    client,
    "if isolatedOn and firstObservedVehicle",
    "if attachOn then",
  );
  // The original branch needs a non-empty script name to look up, so a vehicle created outside any
  // resource context fell through it entirely.
  assert.match(lane, /not \(Trusted\.type\(script\) == 'string' and script ~= ''\)/);
  // Invisible to the server and to every other player.
  assert.match(lane, /NetworkGetNetworkIdFromEntity/);
  // The no-owning-script path bans since 2026-09-24 (owner decision, unrun), but only for a vehicle
  // that first appears within reach of the player: a remote parked car migrating to us on
  // stream-in shows up at scope distance. The not-networked path never reports.
  assert.equal(
    (lane.match(/report\('AntiSpawnIsolatedVehicles'/g) ?? []).length,
    2,
    'the unknown-script path and the near-player no-script path report, nothing else',
  );
  const notNetworkedMarker = lane.indexOf("if netOk and Trusted.type(netId) == 'number' and netId == 0 then");
  const monitorMarker = lane.indexOf("if firstObservedVehicle and monitorOn");
  assert.ok(notNetworkedMarker > 0 && monitorMarker > notNetworkedMarker, 'isolated-vehicle path markers moved');
  const noScript = lane.slice(
    lane.indexOf("not (Trusted.type(script) == 'string' and script ~= '')"),
    notNetworkedMarker,
  );
  assert.match(noScript, /#\(pedCoords - vehicleCoords\) <= 15\.0[\s\S]*if spawnedAtPlayer then\s*report\('AntiSpawnIsolatedVehicles'/);
  // A vehicle a menu spawned AT this player migrates here before the first sample and has no
  // script on this machine either, so the victim reported it and was banned. The report names the
  // vehicle by netId and the server bans only the creator it recorded in entityCreating.
  assert.match(noScript, /\(V139\): %s \/ %s/);
  assert.equal(
    (server.match(/WailsSessionSecurityPrivate\.arbitrateEntityCreatorReport\(src, detectionType, reason(?:Text)?, function\(\)/g) ?? []).length,
    2,
    'both report carriers arbitrate netId reports against the recorded creator',
  );
  // The not-networked path must not delete either: dealership, garage and tuning previews are
  // exactly this shape, and an escrowed one leaves no entity intent to tell them apart. Deleting a
  // preview is visible damage to a paying customer, so that path observes only.
  const notNetworked = lane.slice(notNetworkedMarker, monitorMarker);
  assert.ok(
    !notNetworked.includes('deleteVehicle('),
    'the not-networked path must not delete - it cannot tell a preview from a spawn',
  );
  assert.match(notNetworked, /queueLiveStateDevLog/);
}

// AntiMonitorInjection: the Macho menus inject into txAdmin's monitor resource, which on FiveM never
// creates a vehicle or an object client-side (vehicle spawns use CreateVehicleServerSetter) and only
// the three wild-attack animals as peds. Every report names the entity by netId so the server can
// ban its recorded creator instead of a player the entity migrated to.
{
  const vehicleCheck = client.slice(client.indexOf("if firstObservedVehicle and monitorOn"));
  assert.match(vehicleCheck.slice(0, 1400), /firstObservedVehicle and monitorOn\s*and native\('GetEntityScript', nil, vehicle\) == 'monitor'/);
  // The four pool switches are read once per pass (nothing in the pass yields), not per vehicle.
  assert.match(client, /state\.collapseOn = enabled\('AntiVehicleExplode'\)\s*local magnetoOn, attachOn = enabled\('Magneto'\), enabled\('AntiAttachVehicles'\)\s*local isolatedOn, monitorOn = enabled\('AntiSpawnIsolatedVehicles'\), enabled\('AntiMonitorInjection'\)\s*if magnetoOn or attachOn or isolatedOn or monitorOn or state\.collapseOn then/);
  // AntiVehicleExplode client evidence (2026-10-08, owner-authorised): reports by netId only after a nearly
  // full vehicle reads zero in the next pass, with the local ped as the damager and a bullet weapon in
  // hand. It must never clear the damage record of any vehicle, which other resources read.
  assert.match(client, /previousHealth >= 800 and health <= 0[\s\S]{0,420}'HasEntityBeenDamagedByEntity'[\s\S]{0,200}'GetWeaponDamageType'[\s\S]{0,120}== 3[\s\S]{0,500}report\('AntiVehicleExplode'/);
  assert.doesNotMatch(client, /ClearEntityLastDamageEntity/);
  assert.match(client, /'HasEntityBeenDamagedByWeapon', 'HasEntityBeenDamagedByEntity'/);
  assert.match(client, /'Player tried to explode vehicle \(V136\): %d'/);
  const vehiclePass = blockBetween(client, "local magnetoOn, attachOn = enabled('Magneto')", "if monitorOn then");
  assert.equal(vehiclePass.split("enabled('").length - 1, 4, "no per-vehicle policy reads inside the pass");
  // txAdmin's own server-side spawns carry monitor on the client too: the client never deletes, the
  // server deletes only after confirming the reporter created the entity.
  assert.doesNotMatch(vehicleCheck.slice(0, 1400), /deleteVehicle|DeleteEntity/, 'the client never deletes a monitor-owned vehicle');
  assert.match(vehicleCheck.slice(0, 1400), /\(V140\): %s \/ %s/);
  const poolScan = client.slice(client.indexOf('if monitorOn then'));
  assert.match(poolScan.slice(0, 3000), /native\('GetEntityScript', nil, entity\) == 'monitor'/);
  // The set walk runs outside the VM; it must hand back exactly what the former inline walk built:
  // the whole pool as a set, and the handles missing from the previous set, in pool order.
  assert.match(poolScan.slice(0, 3000), /local current, fresh = Trusted\.poolNewEntities\(pool, known\)/);
  {
    const helper = blockBetween(client, "Trusted.poolNewEntities = function(pool, known) LPH_ATTRIBUTES(VM(NONE))", "\nend\n") + "\nend";
    const state = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(state);
    const source = `
      local Trusted = {}
      local LPH_ATTRIBUTES, VM, PRESET, ERROR_HANDLING = function() end, function() end, function() end, function() end
      ${helper}
      math.randomseed(7)
      for round = 1, 400 do
        local known = nil
        if round % 5 ~= 0 then
          known = {}
          for _ = 1, math.random(0, 40) do known[math.random(1, 60)] = true end
        end
        local pool = {}
        for index = 1, math.random(0, 50) do pool[index] = math.random(1, 60) end
        local current, fresh = Trusted.poolNewEntities(pool, known)
        local expectedCurrent, expectedFresh = {}, {}
        for index = 1, #pool do
          local entity = pool[index]
          expectedCurrent[entity] = true
          if known ~= nil and known[entity] ~= true then expectedFresh[#expectedFresh + 1] = entity end
        end
        for key in pairs(expectedCurrent) do assert(current[key] == true) end
        for key in pairs(current) do assert(expectedCurrent[key] == true) end
        assert(#fresh == #expectedFresh)
        for index = 1, #fresh do assert(fresh[index] == expectedFresh[index]) end
      end`;
    assert.equal(lauxlib.luaL_loadstring(state, to_luastring(source)), lua.LUA_OK, to_jsstring(lua.lua_tostring(state, -1) ?? to_luastring("")));
    const status = lua.lua_pcall(state, 0, 0, 0);
    assert.equal(status, lua.LUA_OK, status === lua.LUA_OK ? "" : to_jsstring(lua.lua_tostring(state, -1)));
    lua.lua_close(state);
  }
  assert.match(poolScan.slice(0, 3000), /Trusted\.TxAdminWildAttackModels\[model % 4294967296\]/);
  assert.doesNotMatch(poolScan.slice(0, 3000), /deleteVehicle|DeleteEntity/, 'the ped/object scan only reports');
  assert.match(client, /Trusted\.TxAdminWildAttackModels = \{ \[2825402133\] = true, \[2506301981\] = true, \[1682622302\] = true \}/);
}
// AntiCodeInjection: the export accepts only a started, instrumented caller and a native from the
// fixed list, is bounded per resource, and reports through the normal toggle-gated path.
{
  const exportBody = client.slice(client.indexOf("'ReportInstalledInjection', function(nativeName, eventName, finding)"));
  const body = exportBody.slice(0, 3200);
  assert.match(body, /Trusted\.InstalledInjectionNativeNames\[nativeName\] ~= true\s*or finding ~= nil and Trusted\.InstalledInjectionFindings\[finding\] == nil/);
  // A server-event report never comes from monitor (no event bridge there): no guard marker for it.
  assert.match(body, /if not Trusted\.admitInstalledInjectionReport\(invokingResource, not serverEvent\) then return false end/);
  assert.match(body, /report\('AntiCodeInjection'/);
  assert.match(body, /Trusted\.InstalledInjectionFindings\[finding or 'injected'\]/);
  const findings = client.slice(client.indexOf('Trusted.InstalledInjectionFindings = {'));
  const findingKinds = [...findings.slice(0, findings.indexOf('}')).matchAll(/(?:\['([\w-]+)'\]|(\w+)) = '/g)]
    .map((match) => match[1] || match[2]).sort();
  assert.deepEqual(findingKinds, ['forged-callsite', 'forged-file', 'forged-function', 'forged-line', 'injected']);
  for (const kind of findingKinds) {
    if (kind !== 'injected') assert.ok(sharedLua.includes(`'${kind}'`) || sharedLua.includes(`verdict = '${kind}'`),
      `shared.lua must be able to produce ${kind}`);
  }
  const admit = client.slice(client.indexOf('function Trusted.admitInstalledInjectionReport(invokingResource, allowGuard)'));
  // The guard marker is monitor's alone, and only where the caller asks for it.
  assert.match(admit.slice(0, 1400), /local guardMarker = allowGuard == true and marker == 'guard' and invokingResource == 'monitor'\s*if not markerOk or marker ~= '6' and not guardMarker then return false end/);
  assert.match(admit.slice(0, 1400), /resourceState ~= 'started' and resourceState ~= 'starting' then return false end/);
  assert.match(admit.slice(0, 1400), /return bucket\.count <= 8/);
  const outfitWitnessNatives = ['SetPedComponentVariation', 'SetPedPropIndex', 'ClearPedProp', 'ClearAllPedProps',
    'SetPedRandomComponentVariation', 'SetPedRandomProps', 'SetPedDefaultComponentVariation'];
  const ammoWitnessNatives = ['SetPedInfiniteAmmo', 'SetPedInfiniteAmmoClip'];
  // States a script holds for the client lanes (freeze, collision, player modifiers, armour, super jump,
  // tyres, fuel, colour, detach). Scripts call them in loops; an injected call only gets no holder and the
  // lane judges it as before. The enforcing injection guard keeps its list: FreezeEntityPosition,
  // SetEntityCollision and the two player damage modifiers stay with the observe-only dynamic guard.
  const stateHolderNatives = ['FreezeEntityPosition', 'SetEntityCollision', 'SetVehicleTyresCanBurst',
    'SetPlayerWeaponDamageModifier', 'SetPlayerMeleeWeaponDamageModifier', 'SetPlayerWeaponDefenseModifier',
    'SetPlayerWeaponDefenseModifier_2', 'SetPlayerMeleeWeaponDefenseModifier', 'SetPlayerMaxArmour',
    'SetPedArmour', 'AddArmourToPed', 'SetPedMaxHealth', 'SetEntityMaxHealth', 'SetSuperJumpThisFrame',
    'SetVehicleFuelLevel', 'SetVehicleCustomPrimaryColour', 'DetachEntity'];
  const sharedGuardStart = sharedLua.indexOf('local injectionGuardNatives = {');
  const sharedGuard = sharedLua.slice(sharedGuardStart, sharedLua.indexOf('\n    }\n', sharedGuardStart));
  const provenanceChecked = sharedLua.slice(sharedLua.indexOf('local provenanceCheckedNatives = {'));
  const provenanceList = provenanceChecked.slice(0, provenanceChecked.indexOf('}'));
  const clientProvenance = client.slice(client.indexOf('Trusted.ProvenanceCheckedObservationNatives = {'));
  const clientProvenanceList = clientProvenance.slice(0, clientProvenance.indexOf('}'));
  const listStart = client.indexOf('Trusted.InstalledInjectionNativeNames = {');
  const injectionList = client.slice(listStart, client.indexOf('}', listStart));
  const injectionNames = [...injectionList.matchAll(/(\w+) = true/g)].map((match) => match[1]);
  // shared.lua's guard list and client.lua's accepted names are the same set, bar the three events
  // (reported by the TriggerServerEvent/TriggerEvent wrappers) and SetPedMoveRateOverride (every frame,
  // reported from its throttled observation instead).
  const guardNames = [...sharedGuard.matchAll(/(\w+) = (?:0x[0-9A-Fa-f]+|false)/g)].map((match) => match[1]);
  assert.ok(guardNames.length > 90, 'guard list unexpectedly short');
  // The vehicle tuning natives are a second table that shared.lua merges into the guard only while
  // vehicleTuningGuardEnabled is true. It ships false: flipping it needs a livetest with a real tuning
  // shop (esx_lscustoms, qb-customs), because tuning natives run in bursts at every apply.
  const tuningStart = sharedLua.indexOf('local vehicleTuningGuardNatives = {');
  const tuningTable = sharedLua.slice(tuningStart, sharedLua.indexOf('\n    }\n', tuningStart));
  const tuningNames = [...tuningTable.matchAll(/(\w+) = false/g)].map((match) => match[1]);
  assert.equal(tuningNames.length, 14, 'vehicle tuning guard list changed');
  assert.match(sharedLua, /local vehicleTuningGuardEnabled = false\n/, 'the vehicle tuning guard ships dormant');
  assert.match(sharedLua, /if vehicleTuningGuardEnabled == true then\s*for nativeName in pairs\(vehicleTuningGuardNatives\) do injectionGuardNatives\[nativeName\] = false end\s*end/);
  for (const name of tuningNames) assert.ok(!guardNames.includes(name), `${name} must not be in the active guard list while dormant`);
  assert.deepEqual(
    injectionNames.filter((name) => !['TriggerServerEvent', 'TriggerLatentServerEvent', 'TriggerEvent', 'SetPedMoveRateOverride'].includes(name)).sort(),
    [...guardNames, ...tuningNames].sort(),
    'shared.lua guards exactly the natives client.lua accepts reports for (the dormant tuning table included)',
  );
  // Every native shared.lua hooks is guarded, unless scripts call it every frame.
  const perFrame = ['SetPedMoveRateOverride', 'SetVehicleEngineTorqueMultiplier', 'SetWeaponDamageModifierThisFrame',
    'UpdateOnscreenKeyboard', 'SetMouseCursorActiveThisFrame', 'ShowCursorThisFrame', 'DisableAllControlActions',
    'DisableControlAction', 'RequestScaleformMovie', 'RequestScaleformMovie_2', 'RequestStreamedTextureDict', 'DrawSprite',
    'CreateVehicleServerSetter',
    // Clothing natives run in bursts at every skin load. Their injected calls only lose the
    // AntiChangeOutfit witness; they are not reported as injection (AntiCodeInjection stays as it was).
    ...outfitWitnessNatives,
    // Spawn-time ammo switches of arena servers: an injected call only loses the InfiniteAmmo/AntiNoReload
    // hold (client.lua's installedAmmoHolders); it is not reported as injection.
    ...ammoWitnessNatives,
    ...stateHolderNatives,
    // Announced when a script calls it on another player's ped (client.lua's AnnounceInstalledIntent); the
    // own-ped form runs in loops in almost every script and is not an injection signal.
    'ClearPedTasks',
    // The recoil setter's native hash is not verified yet, so it is not in the injection guard list. An
    // injected call still gets no holder (provenance-checked on both sides) and AntiNoRecoil judges it.
    'SetWeaponRecoilShakeAmplitude'];
  const hookSource = sharedLua.slice(sharedLua.indexOf('local function installHook('), sharedGuardStart);
  const hooked = new Set();
  for (const match of hookSource.matchAll(/install(?:EntityIntent)?Hook\('(\w+)'/g)) hooked.add(match[1]);
  for (const list of hookSource.matchAll(/for _, nativeName in ipairs\(\{([^}]*)\}\) do\s*\n\s*(?:installHook|installEntityIntentHook|local original)/g)) {
    for (const match of list[1].matchAll(/'(\w+)'/g)) hooked.add(match[1]);
  }
  assert.ok(hooked.size > 80, 'hooked native scan unexpectedly short');
  for (const name of hooked) {
    if (perFrame.includes(name)) continue;
    assert.ok(guardNames.includes(name), `${name} is hooked but not provenance-guarded`);
  }
  for (const name of perFrame) assert.ok(!guardNames.includes(name), `${name} runs every frame and must stay out of the guard`);
  // Every provenance-checked observation is both refused by the client export and reportable.
  const sharedProvenanceNames = [...provenanceList.matchAll(/(\w+) = true/g)].map((match) => match[1]);
  assert.deepEqual(
    [...clientProvenanceList.matchAll(/(\w+) = true/g)].map((match) => match[1]).sort(),
    [...sharedProvenanceNames].sort(),
    'shared.lua and the client export must agree on the provenance-checked natives',
  );
  for (const name of sharedProvenanceNames) {
    // The recoil setter is a holder-only native like the ammo witnesses above: an injected call loses
    // the holder, and AntiNoRecoil still judges the weapon.
    // The torque multiplier and the texture request run every frame and stay out of the guard: an
    // injected call only loses its holder.
    if (outfitWitnessNatives.includes(name) || ammoWitnessNatives.includes(name) || stateHolderNatives.includes(name)
      || name === 'SetWeaponRecoilShakeAmplitude' || name === 'SetVehicleEngineTorqueMultiplier'
      || name === 'RequestStreamedTextureDict') continue;
    assert.ok(injectionNames.includes(name), `${name} must be reportable through ReportInstalledInjection`);
  }
  // The witness natives: the teleports behind the movement witness, the model swap behind the
  // appearance witness and the four heals behind the health witness.
  for (const name of ['SetEntityCoords', 'SetEntityCoordsNoOffset', 'SetPedCoordsKeepVehicle', 'StartPlayerTeleport',
    'SetPedIntoVehicle', 'TaskWarpPedIntoVehicle', 'SetPlayerModel', 'SetEntityHealth', 'ResurrectPed',
    'ReviveInjuredPed', 'NetworkResurrectLocalPlayer']) {
    assert.ok(sharedProvenanceNames.includes(name), `${name} must be provenance-checked`);
  }
  // Since 2026-10-02 the provenance part of observe() is its virtualized send half.
  const observeBody = sharedLua.slice(sharedLua.indexOf('local function sendObservation(action, nativeName, target, detail)'));
  const clientObserve = observeBody.slice(observeBody.indexOf('local unmanaged = nil'), observeBody.indexOf('local observe = function('));
  assert.ok(clientObserve.length > 0, "sendObservation's client half not found");
  // The pass-through half calls the send as a statement, never as a tail call: a tail call would
  // make provenance.check skip its callsite check on every observation.
  assert.match(sharedLua, /\n    sendObservation\(action, nativeName, target, detail\)\nend\n/);
  assert.doesNotMatch(sharedLua, /return sendObservation\(/);
  assert.match(clientObserve, /provenanceCheckedNatives\[nativeName\] == true and originalType\(clientCallerProvenance\) == 'function'/);
  assert.match(clientObserve, /unmanaged = callerOk and finding ~= nil or nil/);
  assert.match(clientObserve, /if unmanaged and nativeName == 'SetPedMoveRateOverride' then\s*pcall\(function\(\)\s*originalExports\.Wails:ReportInstalledInjection\(nativeName, nil, finding\)/);
  const observeExport = client.slice(client.indexOf("'ObserveInstalledAction', function(nativeName, detail, unmanaged)"));
  // Refused whether or not AntiCodeInjection is on: withholding an exemption bans nothing.
  assert.match(observeExport.slice(0, 3600), /if unmanaged == true and Trusted\.ProvenanceCheckedObservationNatives\[nativeName\] == true then\s*return false\s*end/);
  assert.doesNotMatch(observeExport.slice(0, 3600), /trustedIsEnabled\('AntiCodeInjection'\)/);
  // A movement witness carries the destination the native sent the player to, or there is none.
  assert.match(observeExport.slice(0, 4400), /if action == 'movement' then\s*if Trusted\.type\(detail\) ~= 'table' then return false end/);
  for (const hook of ["installHook('SetPedCoordsKeepVehicle', 'movement', playerPedTarget, coordinateDestination)",
    "installHook(nativeName, 'movement', playerPedTarget, vehicleDestination)",
    "installHook(nativeName, 'movement', movedPlayerTarget, coordinateDestination)",
    "installHook('StartPlayerTeleport', 'movement', playerTarget, coordinateDestination)"]) {
    assert.ok(sharedLua.includes(hook), `${hook} must report its destination`);
  }
}
{
  for (const exportName of ["'IsInstalledEventIgnored'", "'RegisterInstalledEventBridge'", "'ObserveInstalledAction'"]) {
    const exportBody = client.slice(client.indexOf(exportName)).slice(0, 3800);
    assert.match(exportBody, /if not markerOk or marker ~= '6' then return false end/, `${exportName} must require marker 6`);
    assert.doesNotMatch(exportBody.slice(0, exportBody.indexOf("marker ~= '6'") + 40), /'guard'/, `${exportName} must not accept the guard marker`);
  }
  // The old scheduler/Citizen tiers (off since 2026-09-22, reporting as unswitchable AntiCheatTamper)
  // are replaced by the global slot watch, which reports under AntiCodeInjection.
  assert.doesNotMatch(client, /ReportInstalledSchedulerTamper|InstalledSchedulerTamperNativeNames|installed-scheduler-hook/);
  assert.doesNotMatch(sharedLua, /SCHEDULER_HOOK_GUARD_ENABLED|CITIZEN_INTERNALS_GUARD_ENABLED|CITIZEN_WRAPPED_API_GUARD_ENABLED|ReportInstalledSchedulerTamper/);
  const hookExport = client.slice(client.indexOf("'ReportInstalledGlobalHook', function(slotName, finding)")).slice(0, 1400);
  assert.match(hookExport, /Trusted\.InstalledHookFindings\[finding\] == nil/);
  assert.match(hookExport, /if not Trusted\.admitInstalledInjectionReport\(invokingResource, true\) then return false end/);
  assert.match(hookExport, /'ReportInstalledGlobalHook', 'AntiCodeInjection'/);
  const probe = client.slice(client.indexOf("internalAddEventHandler('__cfx_internal:wails:installed-runtime-probe'")).slice(0, 1200);
  assert.match(probe, /if not markerOk or marker ~= '6' and not \(marker == 'guard' and invokingResource == 'monitor'\)/);
  assert.match(sharedLua, /'wails_shared_integration',\s*0\s*\)\s*if not markerOk or marker ~= '6' then return false end/,
    "shared.lua's cross-resource local-event trust must keep requiring marker 6");
  assert.match(sharedJs, /originalGetResourceMetadata\(invokingResource, "wails_shared_integration", 0\) !== "6"/,
    "shared.js's cross-resource local-event trust must keep requiring marker 6");
  assert.match(sharedJs, /const GUARD_MARKER = "guard";/);
  assert.match(server, /if not markerOk or marker ~= '6' then return false end\s*return true\s*end\s*\n\s*function WailsSessionSecurityPrivate\.isInstalledIntegrationResource/,
    "server-side installed-hook trust must keep requiring marker 6");
}
// monitor runs shared.lua in guard-only mode: nothing server-side, no event bridge, no observations.
assert.match(sharedLua, /local guardOnly = type\(currentResourceName\) == 'string' and currentResourceName:lower\(\) == 'monitor'\s*if isServer and guardOnly then return end/);
for (const wrapper of ['originalAddEventHandler', 'originalRegisterNetEvent', 'originalTriggerEvent', 'originalTriggerServerEvent', 'originalTriggerLatentServerEvent']) {
  const clientBranch = sharedLua.slice(sharedLua.indexOf('\nelse\n    local clientNetworkEvents = {}'));
  assert.match(clientBranch, new RegExp(`if not guardOnly and type\\(${wrapper}\\) == 'function' then`), `client ${wrapper} wrapper must skip monitor`);
}
assert.match(sharedLua, /local function installHook\(nativeName, action, predicate, detailResolver\)\s*if guardOnly then return end/);
assert.match(sharedLua, /local function installEntityIntentHook\(nativeName, modelResolver\)\s*if guardOnly then return end/);
// A blocked local trigger of a network event from the txAdmin monitor or from a resource that is
// not running is reported; txAdmin's own chat and freecam triggers and running senders are not.
{
  const foreign = client.slice(client.indexOf("'ReportInstalledForeignTrigger', function(eventName, senderResource)"));
  const body = foreign.slice(0, 3600);
  assert.match(body, /senderState == 'started' or senderState == 'starting' or senderState == 'stopping' then\s*return false/);
  assert.match(body, /Trusted\.string\.sub\(eventName, 1, 5\) == 'chat:' or Trusted\.string\.sub\(eventName, 1, 8\) == 'freecam:'/);
  assert.match(body, /if not Trusted\.admitInstalledInjectionReport\(invokingResource\) then return false end/);
  assert.match(body, /report\('AntiMonitorInjection'/);
  assert.match(body, /report\('AntiCodeInjection'/);
  // Since 2026-10-02 the report and drop sit in the virtualized half the pass-through handler calls
  // last in its condition chain, after the server and ignore checks.
  const blocked = sharedLua.slice(sharedLua.indexOf('local function foreignLocalDispatchBlocked(eventName)'));
  // txAdmin's own chat suggestions are the one sender/event pair let through (2026-12-02).
  assert.match(blocked.slice(0, 600), /localEventDispatchActive\[eventName\] ~= true\s*and not txAdminChatSuggestion\(eventName\)\s*then\s*reportForeignLocalTrigger\(eventName\)\s*return true\s*end\s*return false/);
  const chatAllow = sharedLua.slice(sharedLua.indexOf('local txAdminChatSuggestionEvents = {'), sharedLua.indexOf('local function foreignLocalDispatchBlocked(eventName)'));
  assert.match(chatAllow, /\['chat:addSuggestion'\] = true, \['chat:addSuggestions'\] = true, \['chat:removeSuggestion'\] = true,\s*\}/);
  assert.match(chatAllow, /return invokingOk and invokingResource == 'monitor'/);
  const guarded = sharedLua.slice(sharedLua.indexOf('local function guardedClientHandler(eventName, callback)'));
  // The blocked branch may log the drop (diagnostics only), but must still return without the callback.
  assert.match(guarded.slice(0, 1800), /if clientNetworkEvents\[eventName\] == true\s*and not authoritativeServerCallback\(\)\s*and not isIgnoredEvent\(eventName\)\s*and foreignLocalDispatchBlocked\(eventName\)\s*then\s*(?:dropDiagnostics\.report\([^\n]*\)\s*)?return\s*end\s*return callback\(\.\.\.\)/);
}

// AntiExecutorApi / AntiThreadInjection: shared.lua and the client agree on the executor API names,
// both exports validate every argument against fixed sets and admit only running instrumented
// callers, and Wails scans its own runtime under the same switch.
{
  const sharedNames = [...sharedLua.slice(sharedLua.indexOf("apiNames = {"), sharedLua.indexOf("},", sharedLua.indexOf("apiNames = {")))
    .matchAll(/'(\w+)'/g)].map((match) => match[1]).sort();
  const clientList = client.slice(client.indexOf("Trusted.ExecutorApiNames = {"));
  const clientNames = [...clientList.slice(0, clientList.indexOf("}")).matchAll(/(\w+) = true/g)].map((match) => match[1]).sort();
  assert.ok(sharedNames.length >= 10, "executor API list unexpectedly short");
  assert.deepEqual(sharedNames, clientNames, "shared.lua and client.lua must scan for the same executor API names");
  // Macho* names exist in no legitimate script. `ambani` is the table another executor puts in the
  // environment, a word a resource author could use as a namespace, so shared.lua only reports it when the
  // table also carries InjectResource.
  assert.deepEqual(sharedNames.filter((name) => !name.startsWith("Macho")), ["ambani"],
    "only executor-specific names; a generic name would ban legitimate scripts");
  assert.match(sharedLua, /if apiName ~= 'ambani'\s*or originalType\(value\) == 'table' and originalType\(originalRawget\(value, 'InjectResource'\)\) == 'function'\s*then\s*executorGuard\.report\(apiName, where\)/);
  const apiExport = client.slice(client.indexOf("'ReportInstalledExecutorApi', function(apiName, where)")).slice(0, 1400);
  assert.match(apiExport, /Trusted\.ExecutorApiNames\[apiName\] ~= true\s*or \(where ~= 'global' and where ~= 'env'\)/);
  assert.match(apiExport, /if not Trusted\.admitInstalledInjectionReport\(invokingResource, true\) then return false end/);
  assert.match(apiExport, /'AntiExecutorApi'/);
  const threadExport = client.slice(client.indexOf("'ReportInstalledThreadInjection', function(kind, finding)")).slice(0, 1400);
  assert.match(threadExport, /\(kind ~= 'CreateThread' and kind ~= 'SetTimeout'\)\s*or finding ~= nil and Trusted\.InstalledInjectionFindings\[finding\] == nil/);
  assert.match(threadExport, /if not Trusted\.admitInstalledInjectionReport\(invokingResource, true\) then return false end/);
  assert.match(threadExport, /'AntiThreadInjection'/);
  const ownScan = client.slice(client.indexOf("if enabled('AntiExecutorApi') then")).slice(0, 1400);
  assert.match(ownScan, /Trusted\.pcall\(Trusted\.rawget, globalEnvironment, apiName\)/);
  assert.match(ownScan, /\(now - state\.executorApiScanAt\) % 4294967296 >= 5000/);
  // The slot watch snapshots after every wrapper of this file, so Wails' own wrappers are the
  // baseline, and it covers print, Citizen, debug and the stdlib members plus the natives.
  const slotWatchBlock = sharedLua.slice(sharedLua.indexOf('local slotWatch = {'), sharedLua.indexOf('local wailsAliveHeartbeat'));
  assert.ok(sharedLua.indexOf('local slotWatch = {') > sharedLua.indexOf("executorGuard.createThread = executorGuard.wrap('CreateThread'"));
  assert.ok(sharedLua.indexOf('local slotWatch = {') > sharedLua.indexOf('Citizen.InvokeNative = guardedInvokeNative'));
  for (const slot of ["'print'", "'Citizen', 'debug', 'string', 'table', 'math', 'coroutine'", "'GetCurrentPedWeapon'", "'GetEntityHealth'"]) {
    assert.ok(slotWatchBlock.includes(slot), `slot watch must cover ${slot}`);
  }
  assert.match(slotWatchBlock, /for nativeName in pairs\(injectionGuardNatives\) do/);
  // Every 5s since 2026-10-02 (owner call under Rule 2), on its own tick of the five, apart from the
  // executor scan (tick % 5 == 0) and the guard-switch poll (tick % 5 == 1).
  assert.match(sharedLua, /if tick % 5 == 0 and installedGuardSwitches\.executorApi then\s*executorGuard\.scan\(executorGuard\.resourceGlobals, 'global'\)\s*end(?:\s*--[^\n]*)*\s*if tick % 5 == 2 then slotWatch\.check\(\) end/);
  assert.match(sharedLua, /if tick % 5 == 1 and wailsRuntimeExportsReady then/);
  // Fail-safe: the guards start on, and only a well-formed answer from Wails turns one off.
  assert.match(sharedLua, /local installedGuardSwitches = \{ codeInjection = true, threadInjection = true, executorApi = true \}/);
  assert.match(client, /registerInstalledActionExport, 'InstalledGuardState', function\(\)\s*return trustedIsEnabledBody\('AntiCodeInjection'\) == true,\s*trustedIsEnabledBody\('AntiThreadInjection'\) == true,\s*trustedIsEnabledBody\('AntiExecutorApi'\) == true/);
  assert.match(sharedLua, /originalCitizenWrappedApi\.SetTimeout = executorGuard\.citizenSetTimeout/);
  // Never CreateThreadNow: the Cfx scheduler dispatches every event through it.
  assert.doesNotMatch(sharedLua, /executorGuard\.wrap\('CreateThreadNow'/);
}

// AntiEventBlock: Wails sends itself a local gameEventTriggered with a fresh name and a private nonce
// through the pinned raw bridge, and judges it one legacyMain cycle later; three misses in a row
// report, any received probe clears the series.
{
  assert.match(client, /Trusted\.SignalEventCanary = Trusted\.PublicSurface\.deny/);
  assert.match(client, /Trusted\.SignalEventCanary = function\(name, nonce\)\s*local payload = trustedMsgpackPackArgs\(Trusted\.tostring\(name\), \{ Trusted\.tostring\(nonce\) \}\)\s*return trustedTriggerEventInternal\('gameEventTriggered', payload, payload:len\(\)\)/);
  assert.match(client, /internalAddEventHandler\('gameEventTriggered', function\(eventName, eventData\)\s*local canary = suite\.states\.eventCanary\s*if Trusted\.type\(canary\) == 'table' and canary\.nonce ~= nil and eventName == canary\.name\s*and Trusted\.type\(eventData\) == 'table' and eventData\[1\] == canary\.nonce\s*then\s*canary\.received = canary\.nonce\s*return\s*end\s*handleLegacyGameEvent\(eventName, eventData, nil\)/);
  const lane = client.slice(client.indexOf("if enabled('AntiEventBlock') then"));
  const body = lane.slice(0, 2600);
  assert.match(body, /if canary\.received == canary\.nonce then\s*resetStrike\('event-canary'\)\s*else\s*confirm\(\s*'AntiEventBlock', 'event-canary', 3, 90000,/);
  assert.match(body, /\(now - canary\.sentAt\) % 4294967296 >= 900/);
  assert.match(body, /canary\.nextAt = \(now \+ Trusted\.math\.random\(10000, 20000\)\) % 4294967296/);
  assert.match(body, /Trusted\.pcall\(Trusted\.SignalEventCanary, canary\.name, canary\.nonce\)/);
  assert.match(body, /elseif state\.eventCanary ~= nil then\s*state\.eventCanary = nil\s*resetStrike\('event-canary'\)/);
  // The canary lives in the existing legacyMain worker: a new gameplay worker would hold every
  // admission pulse behind its own cycle.
  const legacyMainStart = client.lastIndexOf("threadRuntime.create(function()", client.indexOf("if enabled('AntiEventBlock') then"));
  // The slice functions of legacyMain are declared inside the thread before its loop: the lane must sit between
  // the thread's start and its closing `end, 'legacyMain')`, with no other thread created in between.
  const legacyMainEnd = client.indexOf("end, 'legacyMain')", legacyMainStart);
  const canaryAt = client.indexOf("if enabled('AntiEventBlock') then");
  assert.ok(legacyMainEnd > canaryAt && canaryAt > legacyMainStart, "the canary must run inside legacyMain");
  assert.ok(!client.slice(legacyMainStart + 1, legacyMainEnd).includes("threadRuntime.create("), "legacyMain's thread is the one that holds the canary");
}
// AntiNativeHookSpoof: invariants a hook below Lua breaks (hexmenu installs both at load). Client:
// three contradicting samples in a row, any other sample (including a failed read) clears the
// series, never while dead. Server: a claim of exactly 0.0 against replicated movement for 5s.
{
  const lane = client.slice(client.indexOf("if enabled('AntiNativeHookSpoof') and not dead then"));
  const body = lane.slice(0, 4000);
  assert.match(body, /if speed == 0 and velocityOk[\s\S]{0,120}velocitySpeed > 5\.0[\s\S]{0,120}then\s*confirm\(\s*'AntiNativeHookSpoof', 'speed-hook', 3, 10000,[\s\S]{0,240}\)\s*else\s*resetStrike\('speed-hook'\)/);
  assert.match(body, /native\('HasPedGotWeapon', nil, ped, -1569615261, false\)\s*if hasUnarmed == false or hasUnarmed == 0 then\s*confirm\(\s*'AntiNativeHookSpoof', 'unarmed-hook', 3, 10000,[\s\S]{0,200}\)\s*else\s*resetStrike\('unarmed-hook'\)/);
  assert.match(body, /else\s*resetStrike\('speed-hook'\)\s*resetStrike\('unarmed-hook'\)\s*end/);
  const legacyMainStart = client.lastIndexOf("threadRuntime.create(function()", client.indexOf("if enabled('AntiNativeHookSpoof') and not dead then"));
  const legacyMainProbeEnd = client.indexOf("end, 'legacyMain')", legacyMainStart);
  const probeAt = client.indexOf("if enabled('AntiNativeHookSpoof') and not dead then");
  assert.ok(legacyMainProbeEnd > probeAt && probeAt > legacyMainStart, "the hook probe must run inside legacyMain");
  assert.ok(!client.slice(legacyMainStart + 1, legacyMainProbeEnd).includes("threadRuntime.create("), "legacyMain's thread is the one that holds the hook probe");
  assert.match(server, /or activeFor\(src, 'AntiReplicatedFastRun', now\)\s*or activeFor\(src, 'AntiNativeHookSpoof', now\)\)/);
  assert.match(server, /local pedZero = liveFresh and live\.speed == 0\s*and current\.status == 'ON_FOOT'/);
  assert.match(server, /observeTelemetryDivergence\(\s*src, 'hookedSpeed', pedZero or vehicleZero, now, limits\.spanMs\s*\)/);
  assert.match(server, /nativeHookSpoofLimits = \{ minServerSpeed = 3\.0, spanMs = 5000 \}/);
}
// Sprint, swim and move-rate multipliers are observed only above the default, at most once per 5s
// per native, under the stamina category (telemetry plus the fast-run witness, never a grant).
{
  for (const name of ['SetRunSprintMultiplierForPlayer', 'SetSwimMultiplierForPlayer', 'SetPedMoveRateOverride']) {
    assert.match(client, new RegExp(`${name} = 'stamina'`), `${name} must be an accepted client category`);
    assert.match(server, new RegExp(`${name} = 'stamina'`), `${name} must be an accepted server category`);
  }
  assert.match(sharedLua, /if not target or not value or value <= 1\.0 then return nil end/);
  assert.match(sharedLua, /if last and now >= last and now - last < 5000 then return nil end/);
}

// AntiTxAdminSpoof: the Macho menus inject TriggerEvent('txcl:setPlayerMode', 'noclip') into
// monitor. txAdmin only sends these from its server, so the lane admits local triggers on a network
// registration and lets exactly the server-provenance ones through.
{
  const lane = client.slice(client.indexOf('Trusted.TxAdminClientEvents = {'));
  const body = lane.slice(0, 2400);
  for (const eventName of ['txcl:setPlayerMode', 'txcl:heal', 'txcl:tpToCoords', 'txcl:tpToWaypoint', 'txcl:vehicle:fix']) {
    assert.ok(body.includes(`'${eventName}'`), `txAdmin spoof lane must cover ${eventName}`);
  }
  assert.match(body, /internalRegisterNetEvent\(eventName\)\s*internalAddEventHandler\(eventName, function\(detail\)/);
  assert.match(body, /Trusted\.rawget\(globalEnvironment, 'source'\) == 65535 and \(invoker == nil or invoker == false\) then\s*return\s*end/);
  assert.match(body, /report\('AntiTxAdminSpoof'/);
  assert.match(body, /end, false, true\)/, 'local triggers must be admitted on the network lane');
}
// Frozen-ped flight (formerly AntiFrozenNoClip, folded into the NoClip switch on 2026-10-07 by owner
// decision and reported as NoClip); frozen + moving on consecutive samples, with
// vehicle/attach/death/cutscene/switch excluded.
{
  // The check is built once before the worker loop (2026-10-25); the loop gates it on the NoClip switch.
  const fnStart = client.indexOf("        local function frozenFlightCheck()\n");
  const body = client.slice(fnStart, client.indexOf("        local function movementStateCheck()", fnStart));
  assert.ok(fnStart > 0 && body.length > 500, 'frozen flight check found');
  assert.match(
    client,
    /if isDetectionEnabled\('NoClip'\) then\n\s+if Trusted\.PROFILER_SCOPES then ncSection\('noclip:frozenFlight'\) end\n\s+local flightOk, flightError = Trusted\.pcall\(frozenFlightCheck\)/,
    'the frozen lane rides on the NoClip switch',
  );
  assert.match(body, /IsEntityPositionFrozen/);
  for (const skip of ['IsPedInAnyVehicle', 'IsEntityAttached', 'IsPedDeadOrDying', 'IsCutscenePlaying', 'IsPlayerSwitchInProgress']) {
    assert.ok(body.includes(`'${skip}'`), `frozen noclip must exclude ${skip}`);
  }
  assert.match(body, /trustedBanPlayer\('NoClip'/);
  assert.doesNotMatch(client, /isDetectionEnabled\('AntiFrozenNoClip'\)|trustedBanPlayer\('AntiFrozenNoClip'/, 'no switch or report type of its own');
  assert.match(client, /local FROZEN_FLIGHT_MIN_STEP = 3\.0\s*local FROZEN_FLIGHT_SAMPLES = 3/);
}
assert.doesNotMatch(server, /AntiFrozenNoClip/);
assert.doesNotMatch(sharedTypes, /AntiFrozenNoClip/);
// Movement-state ceilings (formerly AntiMovementStateAbuse, folded into NoClip on 2026-10-07): every
// "legitimate movement" state that excuses the NoClip lanes has a ceiling. Reported as NoClip; same
// ineligible set as the frozen lane.
{
  const fnStart = client.indexOf("        local function movementStateCheck() LPH_ATTRIBUTES(PRESET(FAST))\n");
  const body = client.slice(fnStart, client.indexOf("        local function outfitCheck()", fnStart));
  assert.ok(fnStart > 0 && body.length > 500, 'movement state check found');
  assert.match(
    client,
    /if isDetectionEnabled\('NoClip'\) then\n\s+if Trusted\.PROFILER_SCOPES then ncSection\('noclip:movementState'\) end\n\s+local stateOk, stateError = Trusted\.pcall\(movementStateCheck\)/,
    'the state lane rides on the NoClip switch',
  );
  for (const skip of ['IsPedInAnyVehicle', 'IsEntityAttached', 'IsPedDeadOrDying', 'IsCutscenePlaying', 'IsPlayerSwitchInProgress']) {
    assert.ok(body.includes(`'${skip}'`), `state abuse must exclude ${skip}`);
  }
  for (const state of ['IsPedJumping', 'IsPedFalling', 'IsPedRagdoll', 'IsPedClimbing', 'IsPedVaulting', 'IsPedGettingUp']) {
    assert.ok(body.includes(`'${state}'`), `state abuse must watch ${state}`);
  }
  assert.match(body, /trustedBanPlayer\('NoClip'/);
  assert.doesNotMatch(client, /isDetectionEnabled\('AntiMovementStateAbuse'\)|trustedBanPlayer\('AntiMovementStateAbuse'/, 'no switch or report type of its own');
  // A fall under a parachute is legitimate for far longer than any cap here; it is never tracked.
  assert.match(body, /fall = stateFlag\(legacyNcNative\('IsPedFalling', false, ped\)\) and not parachuting/);
  // A still ragdoll ("press X to ragdoll") is never evidence; only a travelling one counts.
  assert.match(body, /ragdoll = stateFlag\(legacyNcNative\('IsPedRagdoll', false, ped\)\)\s*and speed >= STATE_RAGDOLL_MIN_SPEED/);
  // Bunny-hopping must not be able to fill a jump run by chance: airborne with ~no vertical speed.
  assert.match(body, /jump = stateFlag\(legacyNcNative\('IsPedJumping', false, ped\)\)\s*and stateFlag\(legacyNcNative\('IsEntityInAir', false, ped\)\)[\s\S]{0,200}STATE_JUMP_MAX_VERTICAL/);
  const caps = client.slice(client.indexOf('local STATE_CAPS = {'), client.indexOf('local STATE_RUN_MAX_GAP_MS'));
  const entries = [...caps.matchAll(/(\w+) = \{ ms = (\d+), samples = (\d+) \}/g)];
  assert.deepEqual(entries.map((entry) => entry[1]).sort(), ['climb', 'fall', 'getup', 'jump', 'ragdoll', 'vault']);
  for (const [, name, ms, samples] of entries) {
    // One long worker stall must never look like a long state: several samples are always required. The jump run
    // is the one exception, three samples (Owner 2026-10-22, with the worker at ~2 s three samples already span
    // the 4 s cap); the gap that ends a run below keeps a stall from filling it.
    const minimumSamples = name === "jump" ? 3 : 4;
    assert.ok(Number(samples) >= minimumSamples, `${name} needs at least ${minimumSamples} consecutive samples`);
    assert.ok(Number(ms) >= 4000, `${name} cap must not drop below the 4s jump ceiling`);
  }
  // The gap that ends a run must exceed two polls of the worker's slowest cadence (its slot grid, see
  // test-gameplay-slots), or a single late tick would reset every run and the lane would silently never fire.
  const gap = Number(client.match(/local STATE_RUN_MAX_GAP_MS = (\d+)/)[1]);
  assert.ok(gap >= 2 * slotPoll(client).maxMs, 'run gap must exceed two slow polls');
}
assert.doesNotMatch(server, /AntiMovementStateAbuse/);
assert.doesNotMatch(sharedTypes, /AntiMovementStateAbuse/);
// Injected TriggerServerEvent: the export names the event only after bounding it.
{
  const exportBody = client.slice(client.indexOf("'ReportInstalledInjection', function(nativeName, eventName, finding)")).slice(0, 1800);
  assert.match(exportBody, /#eventName < 1 or #eventName > 96/);
  assert.match(sharedLua, /if originalType\(caller\) ~= 'table' and reportInjectedServerEvent then\s*reportInjectedServerEvent\('TriggerServerEvent', eventName\)/);
}
// Injected TriggerEvent (framework revive): every local trigger runs the full walk, after the
// Cfx export and owner-ignored pass-throughs, in instrumented resources and in txAdmin's monitor.
// Dropped only when Wails answers true, i.e. while AntiCodeInjection is on.
{
  const exportBody = client.slice(client.indexOf("'ReportInstalledInjection', function(nativeName, eventName, finding)")).slice(0, 3200);
  assert.match(exportBody, /local localEvent = nativeName == 'TriggerEvent'/);
  assert.match(exportBody, /\(serverEvent or localEvent\) and \(Trusted\.type\(eventName\) ~= 'string' or #eventName < 1 or #eventName > 96/);
  assert.match(exportBody, /if localEvent then\s*return report\('AntiCodeInjection'/);
  assert.match(sharedLua, /originalPcall\(clientCallerProvenance, 'TriggerEvent', true\)/);
  assert.match(sharedLua, /local blocked = reportOk and accepted == true/);
  // The pass-throughs read the switch before calling the guard (2026-10-02); the guard itself still
  // answers false while the switch is off, so the switch read changes nothing but the cost.
  assert.match(sharedLua, /local function injectedLocalTriggerBlocked\(eventName\)\s*if not wailsRuntimeExportsReady or not installedGuardSwitches\.codeInjection/);
  assert.match(sharedLua, /if record == false then return nil end\s*if \(record ~= true and record\.export\) or isIgnoredEvent\(eventName\) then\s*return originalTriggerEvent\(eventName, \.\.\.\)\s*end\s*if installedGuardSwitches\.codeInjection and injectedLocalTriggerBlocked\(eventName\) then\s*return nil\s*end/);
  assert.match(sharedLua, /if guardOnly and type\(originalTriggerEvent\) == 'function' then\s*TriggerEvent = function\(eventName, \.\.\.\)\s*if originalType\(eventName\) == 'string' and not isCfxLocalExportEvent\(eventName\)\s*and installedGuardSwitches\.codeInjection\s*and injectedLocalTriggerBlocked\(eventName\)/);
}

// A weapon handed over by injected code must not mint an attribution while AntiCodeInjection is on.
{
  const observe = client.slice(client.indexOf("'ObserveInstalledAction', function(nativeName, detail, unmanaged)")).slice(0, 2800);
  assert.match(observe, /unmanaged == true and Trusted\.ProvenanceCheckedObservationNatives\[nativeName\] == true then\s*return false/);
  assert.match(client, /Trusted\.ProvenanceCheckedObservationNatives = \{\s*GiveWeaponToPed = true, GiveDelayedWeaponToPed = true,/);
  assert.match(sharedLua, /originalExports\.Wails:ObserveInstalledAction\(nativeName, detail ~= nil and detail or target, unmanaged\)/);
}

// Invisible banned players sitting in a character creator. The only escape it had was the
// `appearance` action grant, which lasts 3000ms, while a creator screen lasts minutes - so the
// first sample survived and the second one ten seconds later enforced.
{
  const start = client.indexOf("local invisible = not native('IsEntityVisibleToScript'");
  assert.ok(start > -1, 'the Invisible lane must stay greppable');
  const lane = client.slice(start, start + 2200);
  // Same skip AntiFreeCam already uses, through the shared helper: holding NUI focus routes input to the
  // menu, so the player cannot move or look around while it is held (a focus that keeps the game's
  // input stops excusing it, see Trusted.foreignNuiFocusExcuses).
  assert.match(lane, /Trusted\.foreignNuiFocusExcuses\(\)/);
  assert.match(lane, /transitionSettling/);
  // Load-bearing, not tidiness: a strike set before the menu opened otherwise survives it, and
  // the first sample after closing the creator is the second strike. Without the reset the ban
  // just moves to the moment the player leaves the menu.
  assert.ok(
    lane.indexOf("resetStrike('invisible')") < lane.indexOf("confirm("),
    'the skip must clear the strike series, not merely skip the sample',
  );
  assert.ok(
    lane.includes("if menuFocused or transitionSettling or sceneHeld then"),
    'the skip has to gate the evaluation itself, not sit beside it',
  );
  // A scene that freezes the ped or takes the camera away holds a hidden ped too (character select and
  // spawn selector, which the NUI-focus skip does not reach). The AntiInvincible lane below keeps the same
  // two natives; behaviour is pinned in test-invisible-scene.mjs.
  assert.match(lane, /native\('IsEntityPositionFrozen', false, ped\)/);
  assert.match(lane, /native\('IsPlayerCamControlDisabled', false, playerId\)/);
}

// AntiLuaMenu texture list: `shared` is a generic dictionary honest scripts load after the join (two
// players banned for it in the same minute on a customer server, 2026-11-05). It stays out of the ban list;
// vMenu's own baseline keeps it, so a server running vMenu is unaffected either way.
{
  const listOf = (name) => {
    const start = client.indexOf(`        ${name} = {`);
    assert.ok(start > -1, `${name} must stay greppable`);
    return client.slice(start, client.indexOf("},", start));
  };
  const menuList = listOf("menuTextures");
  assert.doesNotMatch(menuList, /'shared'/, "shared must not be a ban texture");
  for (const texture of ["commonmenu", "commonmenutu", "mpleaderboard", "mpinventory", "mplobby", "__reaper18__", "kekhack_fivem_premium"]) {
    assert.match(menuList, new RegExp(`'${texture}'`), `${texture} stays a ban texture`);
  }
  assert.match(listOf("vmenuTextures"), /'shared'/, "the vMenu baseline keeps shared");
}

// AntiInvincible banned players in a character creator (live report 2026-10-03: "Player invincibility
// native stayed enabled", ~3s in). The creator holds the ped invincible for minutes; the `protection`
// grant lasts 3000ms. Same skip and the same strike reset as Invisible, for the same reasons.
{
  const start = client.indexOf("if enabled('AntiInvincible') and (state.protectionNextCheckAt == 0");
  assert.ok(start > -1, 'the AntiInvincible lane must stay greppable');
  const lane = client.slice(start, start + 3200);
  assert.match(lane, /Trusted\.foreignNuiFocusExcuses\(\)/);
  assert.ok(
    lane.includes("if invincibleMenuFocused or transitionSettling then"),
    'the skip has to gate the evaluation itself, not sit beside it',
  );
  const skipAt = lane.indexOf("if invincibleMenuFocused or transitionSettling then");
  assert.ok(
    skipAt > -1 && lane.indexOf("resetStrike('invincible-flag')", skipAt) < lane.indexOf("confirm('AntiInvincible'", skipAt)
      && lane.indexOf("resetStrike('invincible-damageable')", skipAt) < lane.indexOf("confirm('AntiInvincible'", skipAt),
    'the skip must clear both strike series, not merely skip the sample',
  );
  assert.ok(
    lane.indexOf("elseif invincibleStateValid then") > skipAt,
    'the original validity gate must stay behind the skip',
  );
}

// SpawnPed's released-ped lane banned a generic ambient pedestrian 29m from the player, the first one
// created after the 180s arrival window ended (live report 2026-10-03). A menu spawns at the
// spawner; ambient population does not. The distance gate must run before any grant or intent is
// touched, and an unreadable position is a missed judgement, never a ban.
{
  const handler = blockBetween(server, 'local function handleUnattributedReleasedPed', 'local function readAntiThrowVehicleSpeed');
  const nearAt = handler.indexOf('releasedPedNearSpawner');
  assert.ok(nearAt > -1, 'the released-ped lane must gate on the distance to the spawner');
  assert.ok(nearAt > handler.indexOf('pedArrivalGrace'), 'the arrival window stays the first gate');
  assert.ok(nearAt < handler.indexOf("hasActionGrant(sender, 'entity')"), 'the distance gate must run before a grant is read');
  assert.ok(nearAt < handler.indexOf('consumeInstalledEntityIntent'), 'a ped left alone must not consume an intent');
  assert.ok(nearAt < handler.indexOf("ban(sender, 'SpawnPed'"), 'the gate must come before the ban');
  assert.match(handler, /not nearOk or nearSpawner ~= true/);
  const radius = Number(/banRadius = ([\d.]+)/.exec(server)?.[1]);
  assert.ok(Number.isFinite(radius) && radius > 0 && radius <= 15, 'the ban radius must stay near a spawner, well under ambient distance');
}

// AntiPedModelChange banned players during character creation. SetPlayerModel is client-only, so
// the `appearance` grant is structurally unreachable and the client witness was the only escape -
// and a creator exhausts it by design, because a creator IS a flow of model changes.
{
  const budget = Number(/clientAppearanceWitnessBudget = (\d+)/.exec(server)?.[1]);
  assert.ok(Number.isInteger(budget), 'the appearance witness budget must stay greppable');
  assert.ok(
    budget >= 10,
    'a character creator pages through more models than this before the player even spawns',
  );
  // Server-authoritative escape, seeded unconditionally because the owner list ships empty. Costs
  // no coverage: freemode IS the normal player state, so arriving at it is not what this detection
  // looks for - a swap to an animal, an NPC or a prop is still adjudicated.
  const seed = blockBetween(server, 'function WailsSessionSecurityPrivate.isAllowedPedModel', 'local values =');
  for (const model of ['mp_m_freemode_01', 'mp_f_freemode_01']) {
    assert.ok(seed.includes(model), `${model} must be seeded into the allowed ped models`);
  }
  assert.ok(
    seed.indexOf('GetHashKey') > -1,
    'seeded model names must be resolved rather than hardcoded as hashes',
  );
}

// AntiWeaponSpawner banned a legitimately owned WEAPON_PISTOL. The cause was eviction, not
// detection: a momentarily unobserved weapon lost its baseline entry, and the restored weapon then
// had no installer attribution to fall back on, because that attribution only exists when an
// instrumented resource called GiveWeaponToPed on the client - not for a server-side or
// pre-existing loadout.
{
  const start = client.indexOf("local missStreak = state.weaponMissStreak");
  assert.ok(start > -1, "the weapon eviction hysteresis must exist");
  const body = client.slice(start, client.indexOf("allowedWeaponsBatch(", start));
  // Both guards sit on the removal path only.
  assert.match(body, /if not transitionSettling and not dead then/);
  assert.ok(
    body.indexOf("if not transitionSettling and not dead then") < body.indexOf("Trusted.weaponMissEvictions("),
    "eviction must be gated before a weapon is queued for removal",
  );
  // The counting itself is the outside-the-VM helper; a miss is counted before it is compared.
  const missHelper = blockBetween(client, "Trusted.weaponMissEvictions = function", "Trusted.ExportRegistrations = {}");
  assert.match(missHelper, /local misses = \(missStreak\[normalized\] or 0\) \+ 1\s*\n\s*missStreak\[normalized\] = misses\s*\n\s*if misses >= limit then/);
  // The threshold is a relationship to the scan cadence, not a free number: it has to
  // outlast the ordinary transients that make an owned weapon read as absent (asset streaming, a
  // holster or safe-zone script, a downed-but-not-dead revive state, which keeps IsPedDeadOrDying
  // false so the guard above never engages). Pinned as "several scans", which is what makes it
  // hysteresis rather than a one-sample flap.
  assert.match(body, /Trusted\.weaponMissEvictions\(\s*unownedWeapons, missStreak, weaponBaselineLimits\.evictionMisses\s*\)/);
  assert.ok(
    weaponBaselineLimits.evictionMisses >= 3,
    "fewer than three misses is inside the normal transient and evicts weapons that are still owned",
  );
  // The transients are measured in time, not in scans, so the count only protects as long as the scan
  // is not slower than the time it was chosen for. Four misses at the old ~2s period were 8s; slowing the
  // scan down must not shorten that, which is why the count is checked against the real (fastest) period.
  assert.ok(
    weaponBaselineLimits.evictionMisses * weaponScanCadence.bestPeriodMs >= 8000,
    "the misses needed to evict a weapon must still span at least the 8s of transient they were chosen for",
  );
}
// The window has to admit, not merely spare. Sparing only the report left a weapon that first
// appeared inside the window out of the baseline entirely, so the first scan after it expired
// reported the spawn loadout as unattributed - the same WEAPON_PISTOL join ban, eight seconds
// later. Two separate reasons to admit, and they are not interchangeable:
//
//   1. The join, which is the open latch. It must stay open across the whole transition - closing
//      it behind the loading screen captures an empty inventory as the baseline, which is what
//      produced the ban. So the mark is deferred until a scan sees a settled world.
//   2. A later reopen on an already-closed latch, which must prove a ped replacement. Every other
//      trigger of this window - death, cutscene, screen fade - is one native call away from an
//      executor, so a window armed only by those would hand a spawned weapon permanent
//      attribution for the price of dying on purpose.
assert.match(client, /elseif not inventoryBaselineReady\s*\n\s*or \(transitionSettling and state\.settleFromPedChange == true\)/);
assert.equal(client.split("weaponInventoryBaselineLatch('mark', state)").length - 1, 1);
assert.match(client, /if not transitionSettling then[\s\S]{0,2000}weaponInventoryBaselineLatch\('mark', state\)/);
// Nothing is adjudicated while the window is open, so nothing was prevented there either. The ammo
// of an unattributed weapon is taken for the duration and given back when the window closes. What
// this is for is the death-armed window: an executor arms that one for free, and what it spawns
// inside cannot be fired before the lane reports it.
//
// The spared set must stay exactly the judging branch's - local baseline or installed attribution.
// Divergence here disarms weapons the lane itself would have accepted, which is a silent failure:
// the player is not banned, their gun just stops working.
assert.match(
  client,
  /if transitionSettling and enabled\('AntiWeaponSpawner'\)[\s\S]{0,600}?allowedWeaponsAuthority\(\s*'contains', state, candidate\.normalized\s*\)[\s\S]{0,400}?not Trusted\.IsInstalledWeaponAllowed\(candidate\.normalized\)[\s\S]{0,600}?setWeaponAmmo\(ped, candidate\.hash, 0\)/,
);
assert.match(client, /if not transitionSettling then[\s\S]{0,900}setWeaponAmmo\(ped, entry\.hash, entry\.ammo\)/);
// SetPedAmmo is on the native-exec guarded list: through native()'s pcall the stack gate sees a
// source-less C frame and latches exec-direct-source on a clean client, the same trap the pickup
// toggle documents. The helper must call the pinned native directly.
assert.match(client, /privatePinnedNative\('SetPedAmmo'\)\(ped, weaponHash, ammo\)/);
assert.doesNotMatch(client, /native\('SetPedAmmo'/);
// Sticky for the life of the window: a fade re-arming an in-progress character switch must not
// downgrade it, and an expired window must not leave the flag standing for the next one.
assert.match(client, /if previousPed ~= ped then\s*\n\s*state\.settleFromPedChange = true\s*\n\s*elseif state\.transitionSettleUntil == 0 then\s*\n\s*state\.settleFromPedChange = false/);
assert.match(client, /state\.transitionSettleUntil = 0\s*\n\s*state\.settleFromPedChange = false/);
// The report path keeps skipping transitions; only the admitting path gained the window.
assert.match(client, /elseif enabled\('AntiWeaponSpawner'\) and not transitionSettling then/);

// An unattributed weapon is adjudicated across two scans, not one, and the single-sample version is
// specifically what must not come back. It could not have worked: the ban path removed the weapon,
// so the second look had nothing left to see. The first sighting therefore takes the ammo and the
// weapon stays on the ped; only the confirmed sighting removes it.
{
  const judging = blockBetween(
    client,
    "elseif enabled('AntiWeaponSpawner') and not transitionSettling then",
    "local missStreak = state.weaponMissStreak",
  );
  assert.match(
    judging,
    /confirm\(\s*\n\s*'AntiWeaponSpawner',\s*\n\s*strikeKey,\s*\n\s*weaponBaselineLimits\.confirmSamples,\s*\n\s*weaponBaselineLimits\.confirmWindowMs,\s*\n\s*'Player tried to use weapon spawner \(V94\): ' \.\. candidate\.name/,
  );
  assert.doesNotMatch(
    judging,
    /report\('AntiWeaponSpawner', 'Player tried to use weapon spawner \(V94\)/,
    "a direct report here is the single-sample ban; it must go through confirm()",
  );
  // Since 2026-11-12 (owner, rule 2) one sighting reports: the server's arbitration grace is the
  // second look, and the client never removes the weapon itself. Zero would never report.
  assert.ok(
    weaponBaselineLimits.confirmSamples >= 1,
    "at least one sighting has to report",
  );
  // The window has to span several scans. Too short and a single skipped sample silently
  // drops the suspicion; that is the failure mode with no symptom. "Several" is two periods per
  // required sample, taken at the slowest real period (cycles can run long), so one skipped scan
  // between two sightings still leaves the second one inside the window.
  assert.ok(
    weaponBaselineLimits.confirmWindowMs >= weaponBaselineLimits.confirmSamples * 2 * weaponScanCadence.worstPeriodMs,
    "the confirmation window must outlast several scan periods",
  );
  assert.ok(
    judging.includes("setWeaponAmmo(ped, candidate.hash, 0)"),
    "the first sighting must disarm the weapon",
  );
  // The confirmed report is a candidate. The server judges it and either resolves it with an
  // attribution or bans; the client used to remove the weapon itself as the last step before a ban it
  // executed alone. With a server verdict that removal would strip an honest player's weapon before
  // the verdict has even arrived, so it must not come back.
  assert.doesNotMatch(
    judging,
    /removeWeaponFromPed\(ped, candidate\.hash\)/,
    "the client must not remove a reported weapon; the server decides",
  );
  assert.match(judging, /if not awaitingVerdict and confirm\(/);
  assert.match(
    judging,
    /local awaitingVerdict = lastReportedAt ~= nil\s*\n\s*and \(detectionNow - lastReportedAt\) % 4294967296\s*\n\s*< weaponBaselineLimits\.reportRepeatMs/,
  );
  assert.match(judging, /reportedAt\[candidate\.normalized\] = detectionNow/);
  // Read from the server rather than restated: a client that repeats its report before the
  // server's grace has run out answers a slow verdict with a second report.
  const arbitrationGraceMs = Number(/weaponArbitration = \{[\s\S]*?graceMs = (\d+),/.exec(server)?.[1]);
  assert.ok(Number.isFinite(arbitrationGraceMs), "server.lua weaponArbitration.graceMs must stay greppable");
  assert.ok(
    weaponBaselineLimits.reportRepeatMs > arbitrationGraceMs,
    "the client's report repeat interval must outlast the server's arbitration grace",
  );
  // An attribution proves the ownership period it was issued in. It disappears when the attributing
  // resource restarts (IsInstalledWeaponAllowed drops owners whose resource is no longer started) or
  // when that resource calls RemoveAllPedWeapons - neither of which says the weapon stopped being
  // legitimate. Pinning it into the local baseline is what makes restarting an inventory script stop
  // being a mass ban; the miss-streak eviction is then what expires it.
  assert.match(
    judging,
    /Trusted\.IsInstalledWeaponAllowed\(candidate\.normalized\)\s*\n\s*then[\s\S]{0,1200}?allowedWeaponsAuthority\(\s*\n?\s*'allow', state, candidate\.normalized, allowedWeaponsMutation/,
  );
}

// An adjudicating branch that breaks out of the catalog walk leaves observedWeapons a partial
// picture (today only the blacklist does). Eviction and the one-shot latch both read it as
// "everything not in here is not owned", so
// acting on a partial walk evicts live entries and can freeze a truncated baseline. The failure is
// worst where the break is NOT followed by a kick: a refused report (bypass group, rate bucket, ban
// already in progress) still breaks, so a bypassed player carrying a blacklisted weapon lost the
// rest of their baseline on every scan. Every break in the walk must record the interruption.
{
  const walk = blockBetween(
    client,
    "local scanInterrupted = false",
    "local unownedWeapons, droppedSuspects = Trusted.weaponCatalogPartition(",
  );
  const breaks = walk.match(/^\s*break$/gm) ?? [];
  // One branch left that breaks: the blacklist. The inventory branch used to break after removing
  // the weapon it had just reported; it now reports and keeps scanning.
  assert.ok(breaks.length >= 1, "the catalog walk must still break out on adjudication");
  assert.equal(
    (walk.match(/scanInterrupted = true\s*\n\s*break/g) ?? []).length,
    breaks.length,
    "every break out of the catalog walk must mark the observation incomplete",
  );
  // Unowned weapons are only collected from a complete walk (the shared post-walk loop still clears
  // the miss streak of every observed weapon either way).
  assert.match(client, /elseif normalized ~= nil and not scanInterrupted then\s*\n\s*unownedCount = unownedCount \+ 1\s*\n\s*unowned\[unownedCount\] = normalized/);
  assert.match(client, /Trusted\.weaponCatalogPartition\(\s*state\.weaponCatalog, observedWeapons, missStreak, scanInterrupted,/);
  assert.match(client, /if baselineGateOpen and not scanInterrupted then/);
}

// Load-bearing, and the reason is not tidiness: a strike that outlives the weapon means the same
// weapon returning legitimately is adjudicated on its FIRST sighting, which reinstates the
// single-sample ban on exactly the drop-and-restore path that produced false bans.
{
  const collect = blockBetween(
    client,
    "local unownedWeapons, droppedSuspects = Trusted.weaponCatalogPartition(",
    "local evictableWeapons = {}",
  );
  const partition = blockBetween(client, "Trusted.weaponCatalogPartition = function", "Trusted.weaponMissEvictions = function");
  assert.match(partition, /suspectAmmo\[normalized\] = nil/);
  // The helper only drops the suspect ammo; the strike reset stays with the virtualized caller, once per dropped weapon.
  assert.doesNotMatch(partition, /resetStrike/);
  assert.match(collect, /for index = 1, #droppedSuspects do\s*\n\s*resetStrike\('weapon-unattributed:' \.\. Trusted\.tostring\(droppedSuspects\[index\]\)\)/);
}

// Regression from the batch this fix follows: the vehicle-entry witness referenced detectionNow,
// which is only declared further down the same function, so it resolved to a nil global and stored
// a nil timestamp on every on-foot sample. Every use of that local must follow its declaration.
{
  const declaration = client.indexOf("local detectionNow = sliceSnapshot.now");
  assert.ok(declaration > -1, "detectionNow must still be declared in the sampler (each later slice reads it from sliceReady)");
  const before = client.slice(0, declaration);
  const stray = before.split("\n").filter((line) =>
    line.includes("detectionNow") && !line.trim().startsWith("--"));
  assert.deepEqual(
    stray, [],
    "detectionNow is used before its declaration and would resolve to nil: " + stray.join(" | "),
  );
}


// AntiFreeCam banned players in an ESX death cam. The rendering-camera branch treated "a script
// camera is active" as freecam evidence, which every death cam, clothing shop, vehicle shop,
// housing preview and menu camera satisfies. The camera grant that was supposed to excuse them
// cannot fire for any of them: grants only come from a server-side ObserveInstalledAction, and all
// of those cameras are created client-side, so the branch was a deterministic ban rather than an
// occasional one.
{
  const branch = client.indexOf("elseif common and renderingCam ~= -1");
  assert.ok(branch > -1, "the rendering-camera branch must stay greppable");
  const body = client.slice(branch, client.indexOf("'freecam-rendering-camera'", branch));
  assert.ok(
    body.includes("not distanceIsLegit"),
    "an active script camera alone must not be freecam evidence - it has to be away from the ped",
  );
  // Join window (2026-10-08, owner-authorised): this one flag is not evaluated before admission or in the
  // first 30s after it. Both conditions must stay on this branch and nowhere else.
  assert.match(
    body,
    /and trustedSessionState\.sessionAdmittedAt ~= 0\s*\n\s*and \(freecamNow - trustedSessionState\.sessionAdmittedAt\) % 4294967296 >= 30000/,
    "the rendering-camera flag must sit out the join window (not admitted, or admitted under 30s ago)",
  );
}
// distanceIsLegit must stay fail-safe: an unreadable camera coordinate yields distance 0.0, which
// reads as legitimate. Inverting that default would turn a failed native read into a ban.
assert.match(client, /local distanceFromCam = camera and #\(camera - coords\) or 0\.0/);
// All three AntiFreeCam branches skip spawn, respawn, switch and fade transitions.
assert.match(client, /local common = not whitelistedCamera and not hasGrant\('camera'\) and not dead\s*\n\s*and not transitionSettling/);

console.log("Legacy detection Alt->Neu coverage matrix: PASS");
// AntiAimlessHits / AntiWallHits / AntiIllegalHits client witnesses. All three are strike series
// behind the weapon grant; the wall probe counts map collision only (flag 1) and needs every
// origin->target line blocked, and the unarmed-gunshot check is on foot and for this ped only.
{
  const branch = client.slice(client.indexOf("if eventName == 'CEventNetworkEntityDamage' then"));
  const body = branch.slice(0, 12000);
  assert.ok(body.indexOf("GetWeaponDamageType") < body.indexOf("'client-not-aiming'"), "aim witness only on bullet damage");
  assert.match(body, /native\('IsPlayerTargettingAnything', true, playerId\) ~= true/);
  assert.match(body, /confirm\(\s*'AntiAimlessHits', 'client-not-aiming', 3, 10000,[\s\S]{0,120}'weapon'\s*\)/);
  assert.match(body, /Trusted\.pcall\(probe, from\.x, from\.y, from\.z, to\.x, to\.y, to\.z, 1, ped, 7\)/);
  assert.match(body, /if not resultOk or not \(hit == true or hit == 1\) then blocked = false end/);
  assert.match(body, /confirm\(\s*'AntiWallHits', 'wall-hit', 3, 20000,[\s\S]{0,120}'weapon'\s*\)/);
  assert.match(client, /if weapon == -1569615261 and directShooter == ped and enabled\('AntiIllegalHits'\)\s*and native\('IsPedInAnyVehicle', true, ped, false\) ~= true\s*and native\('IsPedDoingDriveby', true, ped\) ~= true/);
  // Live false bans 2026-10-09 while shooting normally: a late gunshot event can read unarmed. Every
  // weapon read must agree (a failed read is no evidence), and a ped seen armed within 5s is never judged.
  assert.match(client, /and native\('IsPedDoingDriveby', true, ped\) ~= true\s*and native\('IsPedArmed', true, ped, 7\) ~= true\s*and heldOk and \(heldWeapon == -1569615261 or heldWeapon == 0\)\s*and not \(Trusted\.type\(armedSeenAt\) == 'number' and \(gunshotAt - armedSeenAt\) % 4294967296 <= 5000\)\s*then/);
  assert.match(client, /if weapon == 0 or weapon == -1569615261 then return end\s*Trusted\.ownArmedSeenAt = gunshotAt/,
    "every gunshot with a real weapon stamps the armed time");
  assert.match(client, /if weaponHash ~= 0 and weaponHash ~= -1569615261 then Trusted\.ownArmedSeenAt = readClientTimer\(\) end/,
    "the live-state sampler stamps the armed time once a second");
  assert.match(client, /local gunshotAt = native\('GetGameTimer', 0\)\s*Trusted\.ownShotAt = gunshotAt/,
    "every own gunshot stamps the shot time the NoClip heading check reads");
  assert.match(client, /'StartExpensiveSynchronousShapeTestLosProbe', 'GetShapeTestResult',/);
}
// AntiVehicleModifications vehicle sanitize. Only the server may order it, and only from
// reportAndBanPlayer after the admission gate: bypass groups, grant windows and installed
// persistent vehicle state (a legitimate nitro script) are decided before that point and must keep
// the vehicle untouched. The client handler only latches; the guarded setters run in the thread.
{
  const pipeline = server.slice(server.indexOf("local function reportAndBanPlayer("));
  const admissionGate = pipeline.indexOf("gameplay detection before admission ignored");
  const sanitizeCall = pipeline.indexOf("pcall(WailsSessionSecurityPrivate.sanitizeDetectedVehicle, src)");
  const kickOnly = pipeline.indexOf("kick-only detection: type=");
  assert.ok(admissionGate > 0 && sanitizeCall > admissionGate && kickOnly > sanitizeCall,
    "vehicle sanitize is sent after the admission gate and before the kick-only drop");
  assert.equal(server.split("'vehicle_sanitize'").length - 1, 1, "exactly one server sender of vehicle_sanitize");
  assert.equal(server.split("sanitizeDetectedVehicle").length - 1, 2, "sanitize is only reached from reportAndBanPlayer");
  const block = client.slice(client.indexOf("local S = { pending = false, vehicles = {}"), client.indexOf("do\n    local CL = {"));
  const handler = block.slice(block.indexOf("secureControlHandlers.vehicle_sanitize"), block.indexOf("function S.flag"));
  assert.doesNotMatch(handler, /privatePinnedNative|S\.read|S\.apply/, "the control handler never touches natives");
  for (const name of ["SetVehicleCheatPowerIncrease", "SetVehicleEngineTorqueMultiplier", "SetVehicleEnginePowerMultiplier",
    "ModifyVehicleTopSpeed", "SetVehicleGravityAmount", "SetVehicleMaxSpeed"]) {
    assert.match(block, new RegExp(`privatePinnedNative\\('${name}'\\)\\(vehicle, `), `${name} is a literal pinned call`);
    assert.match(client.slice(client.indexOf("local PROTECTED_DYNAMIC_FUNCTION_NAMES = {")), new RegExp(`'${name}'`));
  }
  assert.match(block, /S\.read\('GetPedInVehicleSeat', 0, vehicle, -1\) == ped/, "only the driver's vehicle is sanitized");
  assert.match(block, /tolerance and tolerance >= 0 and \(maxSpeed \+ tolerance \/ 3\.6\) or \(maxSpeed \* 1\.5\)/,
    "speed cap equals the detection's own top-speed limit");
  console.log("AntiVehicleModifications vehicle sanitize: PASS");
}
