"use strict";

const INSTALLER_ARGUMENT = "--wails-install";
const MANAGED_BLOCK_START = "-- Wails shared integration (managed)";
const MANAGED_BLOCK_END = "-- /Wails shared integration";
const INSTALL_MARKER = "1";
const SHARED_LUA_PATH = "@Wails/stuff/shared/shared.lua";
const SHARED_JS_PATH = "@Wails/stuff/shared/shared.js";
const MAX_INSTALLER_INPUT_BYTES = 4 * 1024 * 1024;

function isInstallerChild() {
  return typeof process === "object"
    && process !== null
    && Array.isArray(process.argv)
    && process.argv.includes(INSTALLER_ARGUMENT);
}

function normalizeInstallerResourceName(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(value) ? value : null;
}

function removeManagedManifestEntries(source) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  let cleaned = source.replace(
    /(?:^|\r?\n)-- Wails shared integration \(managed\)\r?\n[\s\S]*?-- \/Wails shared integration(?:\r?\n|$)/g,
    newline,
  );
  const managedPath = /@Wails\/stuff\/(?:shared\/shared\.(?:lua|js)|include\.lua|wails\.(?:lua|js)|client\/include\.lua|server\/include\.lua)/i;
  cleaned = cleaned
    .split(/\r?\n/)
    .filter((line) => !managedPath.test(line) && !/^\s*wails_shared_integration\s+['"][^'"]*['"]\s*,?\s*$/i.test(line))
    .join(newline);
  cleaned = cleaned.replace(new RegExp(`${newline}{3,}`, "g"), `${newline}${newline}`);
  return { content: cleaned.replace(/^\s*(?:\r?\n)+/, ""), newline };
}

function buildManagedManifest(source, needsLua, needsJs) {
  const { content, newline } = removeManagedManifestEntries(source);
  if (!needsLua && !needsJs) return content;
  const lines = [
    MANAGED_BLOCK_START,
    `wails_shared_integration '${INSTALL_MARKER}'`,
  ];
  if (needsLua) lines.push(`shared_script '${SHARED_LUA_PATH}'`);
  if (needsJs) lines.push(`shared_script '${SHARED_JS_PATH}'`);
  lines.push(MANAGED_BLOCK_END, "");
  return `${lines.join(newline)}${content}`;
}

function replaceFileWithRollback(nodeFs, nodePath, manifestPath, content) {
  const tempPath = `${manifestPath}.wails-shared-stage-${process.pid}`;
  const backupPath = `${manifestPath}.wails-shared-backup-${process.pid}`;
  const mode = nodeFs.statSync(manifestPath).mode;
  nodeFs.writeFileSync(tempPath, content, { encoding: "utf8", mode });
  const readback = nodeFs.readFileSync(tempPath, "utf8");
  if (readback !== content) {
    nodeFs.rmSync(tempPath, { force: true });
    throw new Error("stage_readback_mismatch");
  }
  let originalMoved = false;
  try {
    nodeFs.renameSync(manifestPath, backupPath);
    originalMoved = true;
    nodeFs.renameSync(tempPath, manifestPath);
    if (nodeFs.readFileSync(manifestPath, "utf8") !== content) {
      throw new Error("activation_readback_mismatch");
    }
    nodeFs.rmSync(backupPath, { force: true });
  } catch (error) {
    nodeFs.rmSync(tempPath, { force: true });
    if (originalMoved) {
      nodeFs.rmSync(manifestPath, { force: true });
      nodeFs.renameSync(backupPath, manifestPath);
    }
    throw error;
  }
}

async function runInstaller(input) {
  const [{ default: nodeFs }, { default: nodePath }] = await Promise.all([
    import("node:fs"),
    import("node:path"),
  ]);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_input");
  if (input.mode !== "install" && input.mode !== "uninstall") throw new Error("invalid_mode");
  const uninstall = input.mode === "uninstall";
  const ignored = Array.isArray(input.ignoredResources) ? input.ignoredResources : [];
  if (ignored.length > 256) throw new Error("ignored_resources_too_large");
  const ignoredResources = new Set();
  for (const value of ignored) {
    const name = normalizeInstallerResourceName(value);
    if (!name) throw new Error("invalid_ignored_resource");
    ignoredResources.add(name.toLowerCase());
  }
  if (!Array.isArray(input.resources) || input.resources.length > 2048) {
    throw new Error("invalid_resource_inventory");
  }

  const summary = { installed: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0, errors: [] };
  for (const resource of input.resources) {
    try {
      if (!resource || typeof resource !== "object" || Array.isArray(resource)) throw new Error("invalid_resource");
      const name = normalizeInstallerResourceName(resource.name);
      if (!name || name === "Wails" || name === "_cfx_internal") {
        summary.skipped += 1;
        continue;
      }
      if (typeof resource.path !== "string" || resource.path.length < 1 || resource.path.length > 2048) {
        throw new Error("invalid_resource_path");
      }
      if (resource.manifest !== "fxmanifest.lua" && resource.manifest !== "__resource.lua") {
        throw new Error("invalid_manifest_name");
      }
      const resourcePath = nodeFs.realpathSync(resource.path);
      const manifestPath = nodePath.resolve(resourcePath, resource.manifest);
      const relativeManifest = nodePath.relative(resourcePath, manifestPath);
      if (relativeManifest.startsWith("..") || nodePath.isAbsolute(relativeManifest)) throw new Error("manifest_path_escape");
      if (!nodeFs.existsSync(manifestPath)) {
        summary.skipped += 1;
        continue;
      }
      if (nodeFs.existsSync(nodePath.join(resourcePath, ".fxap"))) {
        summary.skipped += 1;
        continue;
      }
      const original = nodeFs.readFileSync(manifestPath, "utf8");
      const ignoredResource = resource.ignore === true || ignoredResources.has(name.toLowerCase());
      const needsLua = !uninstall && !ignoredResource && resource.hasLua === true;
      const needsJs = !uninstall && !ignoredResource && resource.hasJs === true;
      const next = buildManagedManifest(original, needsLua, needsJs);
      if (next === original) {
        summary.unchanged += 1;
        continue;
      }
      const hadManagedEntry = /@Wails\/stuff\//i.test(original) || /wails_shared_integration/i.test(original);
      replaceFileWithRollback(nodeFs, nodePath, manifestPath, next);
      if (ignoredResource || (!needsLua && !needsJs)) summary.removed += 1;
      else if (hadManagedEntry) summary.updated += 1;
      else summary.installed += 1;
    } catch (error) {
      if (summary.errors.length < 64) {
        summary.errors.push({
          resource: normalizeInstallerResourceName(resource && resource.name) || "unknown",
          error: error && typeof error.message === "string" ? error.message.slice(0, 160) : "installer_error",
        });
      }
    }
  }
  return summary;
}

function runInstallerChild() {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
    if (Buffer.byteLength(input, "utf8") > MAX_INSTALLER_INPUT_BYTES) {
      process.stderr.write("installer_input_too_large");
      process.exit(2);
    }
  });
  process.stdin.on("end", async () => {
    try {
      const result = await runInstaller(JSON.parse(input));
      process.stdout.write(JSON.stringify(result));
    } catch (error) {
      process.stderr.write(error && typeof error.message === "string" ? error.message : "installer_failed");
      process.exitCode = 1;
    }
  });
  process.stdin.resume();
}

function installRuntimeHooks() {
  if (typeof IsDuplicityVersion !== "function") return;
  const isServer = IsDuplicityVersion();
  const lastObservation = new Map();

  function observe(action, nativeName, target, detail) {
    const wailsExports = globalThis.exports && globalThis.exports.Wails;
    if (!wailsExports || typeof wailsExports.ObserveInstalledAction !== "function") return;
    const now = typeof GetGameTimer === "function" ? GetGameTimer() : Date.now();
    if (action !== "entity") {
      const previous = lastObservation.get(action) || 0;
      if (now >= previous && now - previous < 250) return;
      lastObservation.set(action, now);
    }
    if (isServer) {
      if (action === "entity") {
        try { wailsExports.ObserveInstalledAction(nativeName, detail); } catch (_) {}
        return;
      }
      const playerId = Number(target);
      if (!Number.isSafeInteger(playerId) || playerId <= 0
          || typeof GetPlayerName !== "function" || GetPlayerName(playerId) == null) return;
      try { wailsExports.ObserveInstalledAction(nativeName, playerId); } catch (_) {}
      return;
    }
    try { wailsExports.ObserveInstalledAction(nativeName, detail); } catch (_) {}
  }

  function playerPedTarget(entity) {
    if (isServer) {
      if (typeof IsPedAPlayer !== "function" || typeof NetworkGetEntityOwner !== "function"
          || !entity || !IsPedAPlayer(entity)) return null;
      return NetworkGetEntityOwner(entity);
    }
    return typeof PlayerPedId === "function" && entity === PlayerPedId();
  }

  function playerTarget(player) {
    if (isServer) {
      const target = Number(player);
      return Number.isSafeInteger(target) && target > 0 ? target : null;
    }
    return typeof PlayerId === "function" && player === PlayerId();
  }

  function vehicleTarget(vehicle) {
    if (isServer) {
      if (typeof NetworkGetEntityOwner === "function" && vehicle) {
        const owner = Number(NetworkGetEntityOwner(vehicle));
        if (Number.isSafeInteger(owner) && owner > 0) return owner;
      }
      if (typeof GetPedInVehicleSeat !== "function") return null;
      return playerPedTarget(GetPedInVehicleSeat(vehicle, -1));
    }
    if (typeof PlayerPedId !== "function" || typeof GetVehiclePedIsIn !== "function") return false;
    const ped = PlayerPedId();
    return vehicle !== 0 && vehicle === GetVehiclePedIsIn(ped, false);
  }

  function wrap(name, action, predicate) {
    const original = globalThis[name];
    if (typeof original !== "function") return;
    globalThis[name] = function (...args) {
      let matches = false;
      try { matches = predicate ? predicate(...args) : true; } catch (_) {}
      if (matches) observe(action, name, matches);
      return original(...args);
    };
  }

  function wrapEntityIntent(name, modelResolver) {
    const original = globalThis[name];
    if (typeof original !== "function") return;
    globalThis[name] = function (...args) {
      let model = null;
      try { model = modelResolver(...args); } catch (_) {}
      if (model !== null && model !== undefined) observe("entity", name, true, model);
      return original(...args);
    };
  }

  function entityModel(entity) {
    if (typeof GetEntityModel !== "function" || !entity) return null;
    return GetEntityModel(entity);
  }

  for (const name of ["SetEntityCoords", "SetEntityCoordsNoOffset", "SetPedCoordsKeepVehicle", "SetPedIntoVehicle", "TaskWarpPedIntoVehicle"]) {
    wrap(name, "movement", playerPedTarget);
  }
  wrap("StartPlayerTeleport", "movement", playerTarget);
  wrap("SetPlayerModel", "appearance", playerTarget);
  wrap("SetVehicleNumberPlateText", "appearance", vehicleTarget);
  if (!isServer) wrap("SetDefaultVehicleNumberPlateTextPattern", "appearance");
  wrap("SetEntityVisible", "appearance", playerPedTarget);
  for (const name of ["SetEntityHealth", "ResurrectPed", "ReviveInjuredPed", "SetEntityProofs", "SetEntityCanBeDamaged", "SetEntityInvincible"]) {
    wrap(name, "protection", playerPedTarget);
  }
  if (!isServer) wrap("NetworkResurrectLocalPlayer", "protection");
  wrap("SetPlayerInvincible", "protection", playerTarget);
  for (const name of ["RestorePlayerStamina", "ResetPlayerStamina"]) {
    wrap(name, "stamina", playerTarget);
  }
  for (const name of [
    "SetVehicleFixed", "SetVehicleDeformationFixed", "SetVehicleEngineHealth", "SetVehicleBodyHealth",
    "SetVehiclePetrolTankHealth", "ModifyVehicleTopSpeed", "SetVehicleEnginePowerMultiplier",
    "SetVehicleCheatPowerIncrease", "SetVehicleEngineTorqueMultiplier", "SetVehicleGravityAmount",
    "SetVehicleHandlingFloat",
  ]) wrap(name, "vehicle", vehicleTarget);
  for (const name of [
    "AddAmmoToPed", "AddAmmoToPedByType", "AddPedAmmo", "RefillAmmoInstantly",
    "PedSkipNextReloading", "SetAmmoInClip", "SetPedAmmo", "SetPedAmmoByType",
    "GiveWeaponToPed", "RemoveAllPedWeapons", "RemoveWeaponFromPed",
  ]) {
    wrap(name, "weapon", playerPedTarget);
  }
  for (const [name, resolver] of [
    ["CreateObject", (model) => model],
    ["CreateObjectNoOffset", (model) => model],
    ["CreateVehicle", (model) => model],
    ["CreatePed", (_pedType, model) => model],
    ["CreatePedInsideVehicle", (_vehicle, _pedType, model) => model],
    ["ClonePed", (ped) => entityModel(ped)],
    ["ClonePedEx", (ped) => entityModel(ped)],
  ]) wrapEntityIntent(name, resolver);
  if (!isServer) {
    for (const name of [
      "SetWeaponDamageModifier", "SetWeaponDamageModifierThisFrame", "N_0x4757f00bc6323cfe",
      "CreateWeaponObject",
    ]) wrap(name, "weapon");
    wrap("NetworkRegisterEntityAsNetworked", "entity");
    for (const name of [
      "StartNetworkedParticleFxLoopedOnEntity", "StartNetworkedParticleFxLoopedOnEntityBone",
      "StartNetworkedParticleFxNonLoopedAtCoord", "StartNetworkedParticleFxNonLoopedOnEntity",
      "StartNetworkedParticleFxNonLoopedOnEntityBone", "StartNetworkedParticleFxNonLoopedOnPedBone",
    ]) wrapEntityIntent(name, (effectName) => effectName);
    for (const name of [
      "CreateCam", "CreateCamera", "CreateCamWithParams", "CreateCameraWithParams", "DestroyCam",
      "DestroyAllCams", "RenderScriptCams",
    ]) wrap(name, "camera");
    for (const name of ["NetworkSetInSpectatorMode", "NetworkSetInSpectatorModeExtended"]) {
      wrap(name, "camera", (toggle) => toggle === true || toggle === 1);
    }
    for (const name of [
      "DisplayOnscreenKeyboard", "DisplayOnscreenKeyboardWithLongerInitialString", "UpdateOnscreenKeyboard",
      "SetMouseCursorActiveThisFrame", "ShowCursorThisFrame", "DisableAllControlActions",
      "DisableControlAction", "RequestStreamedTextureDict", "DrawSprite", "CreateRuntimeTxd",
      "RequestScaleformMovie", "RequestScaleformMovie_2",
    ]) wrap(name, "ui");
    for (const name of ["MumbleSetTalkerProximity", "NetworkSetTalkerProximity", "MumbleSetAudioOutputDistance"]) {
      wrap(name, "voice");
    }
  }
}

if (isInstallerChild()) runInstallerChild();
else installRuntimeHooks();
