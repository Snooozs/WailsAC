#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import luaparse from "luaparse";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sharedJsPath = path.join(repoRoot, "Wails", "stuff", "shared", "shared.js");
const sharedLuaPath = path.join(repoRoot, "Wails", "stuff", "shared", "shared.lua");
const sharedJs = fs.readFileSync(sharedJsPath, "utf8");
const sharedLua = fs.readFileSync(sharedLuaPath, "utf8");
const clientLua = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "client", "client.lua"), "utf8");
const serverLua = fs.readFileSync(path.join(repoRoot, "Wails", "stuff", "server", "server.lua"), "utf8");

luaparse.parse(sharedLua, { luaVersion: "5.3" });
assert.match(sharedLua, /SetVehicleFixed/);
assert.match(sharedLua, /ObserveInstalledAction/);
assert.doesNotMatch(sharedLua, /GrantPlayerAction/);
assert.doesNotMatch(sharedJs, /GrantPlayerAction/);

const legacyActionMappings = {
  movement: ["SetEntityCoords", "SetEntityCoordsNoOffset", "SetPedCoordsKeepVehicle", "SetPedIntoVehicle", "TaskWarpPedIntoVehicle", "StartPlayerTeleport"],
  appearance: ["SetPlayerModel", "SetEntityVisible", "SetVehicleNumberPlateText", "SetDefaultVehicleNumberPlateTextPattern"],
  protection: ["SetEntityHealth", "ResurrectPed", "NetworkResurrectLocalPlayer", "ReviveInjuredPed", "SetEntityProofs", "SetEntityCanBeDamaged", "SetPlayerInvincible", "SetEntityInvincible"],
  stamina: ["RestorePlayerStamina", "ResetPlayerStamina"],
  vehicle: ["SetVehicleFixed", "SetVehicleDeformationFixed", "SetVehicleEngineHealth", "SetVehicleBodyHealth", "SetVehiclePetrolTankHealth", "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier", "SetVehicleCheatPowerIncrease", "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount", "SetVehicleHandlingFloat"],
  weapon: ["AddAmmoToPed", "AddAmmoToPedByType", "AddPedAmmo", "RefillAmmoInstantly", "PedSkipNextReloading", "SetAmmoInClip", "SetPedAmmo", "SetPedAmmoByType", "GiveWeaponToPed", "RemoveAllPedWeapons", "RemoveWeaponFromPed", "SetWeaponDamageModifier", "SetWeaponDamageModifierThisFrame", "N_0x4757f00bc6323cfe", "CreateWeaponObject"],
  entity: ["CreateObject", "CreateObjectNoOffset", "CreateVehicle", "CreatePed", "CreatePedInsideVehicle", "ClonePed", "ClonePedEx", "NetworkRegisterEntityAsNetworked", "StartNetworkedParticleFxLoopedOnEntity", "StartNetworkedParticleFxLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedAtCoord", "StartNetworkedParticleFxNonLoopedOnEntity", "StartNetworkedParticleFxNonLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedOnPedBone"],
  camera: ["CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams", "DestroyCam", "DestroyAllCams", "RenderScriptCams", "NetworkSetInSpectatorMode", "NetworkSetInSpectatorModeExtended"],
  ui: ["DisplayOnscreenKeyboard", "DisplayOnscreenKeyboardWithLongerInitialString", "UpdateOnscreenKeyboard", "SetMouseCursorActiveThisFrame", "ShowCursorThisFrame", "DisableAllControlActions", "DisableControlAction", "RequestStreamedTextureDict", "DrawSprite", "CreateRuntimeTxd", "RequestScaleformMovie", "RequestScaleformMovie_2"],
  voice: ["MumbleSetTalkerProximity", "NetworkSetTalkerProximity", "MumbleSetAudioOutputDistance"],
};
for (const [action, nativeNames] of Object.entries(legacyActionMappings)) {
  for (const nativeName of nativeNames) {
    assert.ok(sharedJs.includes(`"${nativeName}"`), `shared.js missing legacy wrapper ${nativeName}`);
    assert.ok(sharedLua.includes(`'${nativeName}'`), `shared.lua missing legacy wrapper ${nativeName}`);
    assert.ok(
      new RegExp(`${nativeName}\\s*=\\s*'${action}'`).test(clientLua),
      `client installed-action policy missing ${nativeName} -> ${action}`,
    );
    assert.ok(
      new RegExp(`${nativeName}\\s*=\\s*'${action}'`).test(serverLua),
      `server installed-action policy missing ${nativeName} -> ${action}`,
    );
  }
}

const observations = [];
let fixedVehicle = null;
let now = 1000;
const runtime = {
  Date,
  Map,
  console: { log() {}, error() {} },
  exports: {
    Wails: {
      ObserveInstalledAction(nativeName, detail) {
        observations.push({ nativeName, detail });
        return true;
      },
    },
  },
  GetGameTimer: () => now,
  GetVehiclePedIsIn: () => 77,
  IsDuplicityVersion: () => false,
  PlayerId: () => 5,
  PlayerPedId: () => 12,
  CreateVehicle(model) { return model; },
  SetEntityCoords(entity) { return entity; },
  SetVehicleFixed(vehicle) { fixedVehicle = vehicle; return "fixed"; },
};
runtime.globalThis = runtime;
vm.runInNewContext(sharedJs, runtime, { filename: sharedJsPath, timeout: 5000 });
assert.equal(runtime.SetVehicleFixed(77), "fixed");
assert.equal(fixedVehicle, 77);
assert.deepEqual(observations.shift(), {
  nativeName: "SetVehicleFixed",
  detail: undefined,
});
now += 300;
runtime.SetVehicleFixed(88);
assert.equal(observations.length, 0, "non-local vehicles must not create a bypass observation");
runtime.SetEntityCoords(12, 1, 2, 3);
assert.equal(observations.shift().nativeName, "SetEntityCoords");
assert.equal(runtime.CreateVehicle("adder"), "adder");
assert.deepEqual(observations.shift(), { nativeName: "CreateVehicle", detail: "adder" });

const lateObservations = [];
const lateRuntime = {
  Date,
  Map,
  exports: {},
  GetGameTimer: () => 5000,
  GetVehiclePedIsIn: () => 31,
  IsDuplicityVersion: () => false,
  PlayerId: () => 2,
  PlayerPedId: () => 21,
  SetVehicleFixed: () => true,
};
lateRuntime.globalThis = lateRuntime;
vm.runInNewContext(sharedJs, lateRuntime, { filename: sharedJsPath, timeout: 5000 });
lateRuntime.exports.Wails = {
  ObserveInstalledAction(nativeName) { lateObservations.push(nativeName); return true; },
};
lateRuntime.SetVehicleFixed(31);
assert.deepEqual(lateObservations, ["SetVehicleFixed"], "hooks must survive Wails starting after the target resource");

const serverObservations = [];
const serverRuntime = {
  Date,
  Map,
  console: { log() {}, error() {} },
  exports: {
    Wails: {
      ObserveInstalledAction(nativeName, targetOrDetail) {
        serverObservations.push({ nativeName, targetOrDetail });
        return true;
      },
    },
  },
  GetPedInVehicleSeat: () => 91,
  GetPlayerName: (playerId) => playerId === 42 ? "Player" : null,
  IsDuplicityVersion: () => true,
  IsPedAPlayer: (ped) => ped === 91,
  NetworkGetEntityOwner: () => 42,
  CreateVehicle: (model) => model,
  SetVehicleFixed: () => true,
};
serverRuntime.globalThis = serverRuntime;
vm.runInNewContext(sharedJs, serverRuntime, { filename: sharedJsPath, timeout: 5000 });
serverRuntime.SetVehicleFixed(77);
assert.deepEqual(serverObservations.shift(), { nativeName: "SetVehicleFixed", targetOrDetail: 42 });
assert.equal(serverRuntime.CreateVehicle(12345), 12345);
assert.deepEqual(serverObservations.shift(), { nativeName: "CreateVehicle", targetOrDetail: 12345 });

assert.match(serverLua, /installedActionDurationMs\s*=\s*3000/);
assert.match(serverLua, /exports\('ObserveInstalledAction'/);
assert.match(serverLua, /installedActionNativeCategories\[nativeName\]/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, entityType, model\)/);
assert.match(serverLua, /consumeInstalledEntityIntent\(sender, 'particle', data\.effectHash\)/);

function runInstaller(resources, ignoredResources = [], mode = "install") {
  const child = spawnSync(process.execPath, [sharedJsPath, "--wails-install"], {
    cwd: repoRoot,
    encoding: "utf8",
    input: JSON.stringify({ mode, resources, ignoredResources }),
    maxBuffer: 1024 * 1024,
  });
  assert.equal(child.status, 0, `installer child failed:\n${child.stdout}\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wails-shared-installer-"));
try {
  const mixedPath = path.join(fixtureRoot, "mixed");
  const ignoredPath = path.join(fixtureRoot, "ignored");
  const escrowPath = path.join(fixtureRoot, "escrow");
  fs.mkdirSync(mixedPath);
  fs.mkdirSync(ignoredPath);
  fs.mkdirSync(escrowPath);
  fs.writeFileSync(path.join(mixedPath, "fxmanifest.lua"), "fx_version 'cerulean'\r\nclient_script 'client.lua'\r\nserver_script 'server.js'\r\n");
  fs.writeFileSync(path.join(ignoredPath, "fxmanifest.lua"), "shared_script '@Wails/stuff/include.lua'\nclient_script 'client.lua'\n");
  fs.writeFileSync(path.join(escrowPath, "fxmanifest.lua"), "client_script 'client.lua'\n");
  fs.writeFileSync(path.join(escrowPath, ".fxap"), "protected");

  const resources = [
    { name: "mixed", path: mixedPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: true, ignore: false },
    { name: "ignored", path: ignoredPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false },
    { name: "escrow", path: escrowPath, manifest: "fxmanifest.lua", hasLua: true, hasJs: false, ignore: false },
  ];
  const first = runInstaller(resources, ["ignored"]);
  assert.equal(first.installed, 1);
  assert.equal(first.removed, 1);
  assert.equal(first.skipped, 1);
  assert.deepEqual(first.errors, []);
  const mixedManifest = fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8");
  assert.match(mixedManifest, /wails_shared_integration '1'/);
  assert.match(mixedManifest, /@Wails\/stuff\/shared\/shared\.lua/);
  assert.match(mixedManifest, /@Wails\/stuff\/shared\/shared\.js/);
  assert.ok(mixedManifest.includes("\r\n"), "installer must preserve CRLF manifests");
  assert.doesNotMatch(fs.readFileSync(path.join(ignoredPath, "fxmanifest.lua"), "utf8"), /@Wails\/stuff\//);

  const second = runInstaller(resources, ["ignored"]);
  assert.equal(second.unchanged, 2);
  assert.equal(second.skipped, 1);
  assert.equal((fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8").match(/wails_shared_integration/g) || []).length, 1);

  const uninstalled = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(uninstalled.removed, 1);
  assert.equal(uninstalled.unchanged, 1);
  assert.equal(uninstalled.skipped, 1);
  assert.deepEqual(uninstalled.errors, []);
  assert.doesNotMatch(fs.readFileSync(path.join(mixedPath, "fxmanifest.lua"), "utf8"), /@Wails\/stuff\//);

  const secondUninstall = runInstaller(resources, ["ignored"], "uninstall");
  assert.equal(secondUninstall.unchanged, 2);
  assert.equal(secondUninstall.skipped, 1);
  assert.deepEqual(secondUninstall.errors, []);
} finally {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

console.log("shared integration/child installer tests: PASS");
