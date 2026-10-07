// Client-local exemptions the installer vouches for, none of them sent to the server or a grant:
//  * AntiVehiclePlateChanger: a plate an integrated resource sets on the occupied vehicle, plus a
//    settle window after entering a vehicle (a server-set plate reaches the client late).
//  * InfiniteAmmo / AntiNoReload: infinite ammo or clip a managed script switched on for the ped.
//  * AntiInfiniteStamina: stamina a managed script keeps restoring.
// Static pins: the installer mirrors, the recorders' trust conditions, the head-of-export branches and
// the lanes' use of them. Nothing here is a live FXServer result.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n?/g, "\n");
const client = read("../Wails/stuff/client/client.lua");
const sharedLua = read("../Wails/stuff/shared/shared.lua");
const sharedJs = read("../Wails/stuff/shared/shared.js");

const mirrors = (name) => {
  assert.match(sharedLua, new RegExp(`local provenanceCheckedNatives = \\{[^}]*\\b${name} = true`), `${name}: provenance-checked in shared.lua`);
  assert.match(client, new RegExp(`Trusted\\.ProvenanceCheckedObservationNatives = \\{[^}]*\\b${name} = true`), `${name}: provenance-checked on the client`);
  assert.match(sharedJs, new RegExp(`const clientObservedNatives = new Set\\(\\[[^\\]]*"${name}"`), `${name}: observed by shared.js on the client`);
};

// ---- Shared trust check and stamp helper ----
const trustStart = client.indexOf("function Trusted.managedObservationResource(unmanaged)");
assert.ok(trustStart > 0, "trust check not found");
const trustBody = client.slice(trustStart, client.indexOf("\n    end\n", trustStart));
assert.match(trustBody, /or unmanaged == true/, "an unmanaged call vouches for nothing");
assert.match(trustBody, /marker ~= '6'/, "only integrated resources vouch");
assert.match(trustBody, /invokingResource == 'Wails'/, "Wails itself never vouches");
assert.match(
  client,
  /function Trusted\.recentStamp\(stampedAt, now, windowMs\)\n\s*return stampedAt ~= nil and \(now - stampedAt\) % 4294967296 < windowMs/,
  "stamps are wrap-safe",
);

// ---- Plate ----
mirrors("SetVehicleNumberPlateText");
assert.match(sharedLua, /installHook\('SetVehicleNumberPlateText', 'appearance', vehicleTarget\)/, "hook stays on the occupied vehicle only");
const recorderStart = client.indexOf("function Trusted.recordInstalledPlateAction(unmanaged)");
assert.ok(recorderStart > 0, "plate recorder not found");
const recorder = client.slice(recorderStart, client.indexOf("\n    end\n", recorderStart));
assert.match(recorder, /or unmanaged == true\s*then\s*return false/, "an unmanaged call must not stamp a witness");
assert.match(recorder, /marker ~= '6'/, "only integrated resources stamp a witness");
assert.match(recorder, /invokingResource == 'Wails'/, "Wails itself never stamps");
assert.doesNotMatch(recorder, /internalTriggerServerEvent|grantPlayerAction|actionGrants/, "the plate witness stays local");
const exportStart = client.indexOf("'ObserveInstalledAction', function(nativeName, detail, unmanaged)");
assert.match(
  client.slice(exportStart, exportStart + 900),
  /nativeName == 'SetVehicleNumberPlateText' then\s*return Trusted\.recordInstalledPlateAction\(unmanaged\)/,
);
const laneStart = client.indexOf("if enabled('AntiVehiclePlateChanger') then");
const lane = client.slice(laneStart, client.indexOf("state.lastVehicle = vehicle", laneStart));
assert.match(lane, /Trusted\.recentStamp\(plateWitnessAt, plateNow, 5000\)/, "the witness expires after five seconds");
assert.match(lane, /Trusted\.recentStamp\(state\.plateSettleAt, plateNow, 8000\)/, "the first seconds in a vehicle are a settle window");
assert.match(
  lane,
  /vehicle ~= previousVehicle or not state\.lastVehiclePlate then\s*state\.plateSettleAt = plateNow/,
  "entering a vehicle restarts the settle window",
);
assert.match(lane, /Trusted\.UninstrumentedClientCode\(plateNow\) == true/, "an uninstrumented client resource pauses the lane");
assert.match(lane, /if not plateExplained then\s*report\('AntiVehiclePlateChanger'/);
assert.match(lane, /state\.lastVehiclePlate = plate/, "the baseline keeps following the plate");

// ---- Infinite ammo / clip ----
for (const name of ["SetPedInfiniteAmmo", "SetPedInfiniteAmmoClip"]) mirrors(name);
assert.match(sharedLua, /installHook\('SetPedInfiniteAmmo', 'weapon', playerPedTarget, ammoState\)/);
assert.match(sharedLua, /installHook\('SetPedInfiniteAmmoClip', 'weapon', playerPedTarget, ammoState\)/);
assert.match(sharedJs, /wrap\(name, "weapon", playerPedTarget, \(_ped, toggle, weapon\) => \(\{ on: toggle === true/);
const ammoRecorder = client.slice(
  client.indexOf("function Trusted.recordInstalledAmmoState("),
  client.indexOf("function Trusted.installedAmmoHeld("),
);
assert.match(ammoRecorder, /Trusted\.managedObservationResource\(unmanaged\)/, "the ammo recorder uses the shared trust check");
assert.doesNotMatch(ammoRecorder, /internalTriggerServerEvent|grantPlayerAction|actionGrants/, "the ammo hold stays local");
assert.match(ammoRecorder, /ped = protectedDynamicFunctions\.PlayerPedId\(\)/, "a hold is bound to the ped it was set on");
assert.match(ammoRecorder, /holders\[key\] = nil/, "switching it off clears the hold");
assert.match(
  client,
  /holder\.ped == ped and \(holder\.scope == 'clip' or holder\.scope == wanted\)/,
  "a hold counts for that ped and weapon only",
);
assert.match(
  client,
  /for key, holder in Trusted\.pairs\(trustedSessionState\.installedAmmoHolders\) do\s*if holder\.resource == stoppedResource/,
  "a stopped resource releases its holds",
);
assert.match(
  client,
  /nativeName == 'SetPedInfiniteAmmo' or nativeName == 'SetPedInfiniteAmmoClip' then\s*return Trusted\.recordInstalledAmmoState\(nativeName, detail, unmanaged\)/,
);
assert.match(
  client,
  /enabled\('InfiniteAmmo'\) and ammo > 0 and ammo >= previous\.ammo\s*and not Trusted\.installedAmmoHeld\(ped, weapon, false\)/,
);
assert.match(
  client,
  /enabled\('AntiNoReload'\) and clip >= 0\s*and clip == previous\.clip and ammo ~= previous\.ammo\s*and not Trusted\.installedAmmoHeld\(ped, weapon, true\)/,
);

// ---- Stamina ----
for (const name of ["RestorePlayerStamina", "ResetPlayerStamina"]) mirrors(name);
const staminaStart = client.indexOf("function Trusted.recordInstalledStaminaAction(unmanaged)");
const staminaRecorder = client.slice(staminaStart, client.indexOf("\n    end\n", staminaStart));
assert.match(staminaRecorder, /Trusted\.managedObservationResource\(unmanaged\) == nil then return false end/);
assert.doesNotMatch(staminaRecorder, /internalTriggerServerEvent|grantPlayerAction|actionGrants/, "the stamina witness stays local");
assert.match(
  client,
  /nativeName == 'RestorePlayerStamina' or nativeName == 'ResetPlayerStamina' then\s*return Trusted\.recordInstalledStaminaAction\(unmanaged\)/,
);
assert.match(
  client,
  /enabled\('AntiInfiniteStamina'\) and not hasGrant\('stamina'\)\s*and not Trusted\.recentStamp\(trustedSessionState\.installedStaminaActionAt, detectionNow, 5000\)/,
);

console.log("Plate, infinite ammo and stamina witnesses: PASS");
