import { describe, expect, it } from "vitest";
import {
  CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS,
  NEW_LICENSE_ENABLED_UNVERIFIED_DETECTIONS,
  UNVERIFIED_DETECTIONS,
  defaultLegacyDetectionPolicy,
  disableLegacyDetectionsWithEmptyLists,
  isLegacyDetectionPolicy,
  legacyDetectionPolicyCompatibilityIssues,
  legacyDetectionPolicyCompatibilityErrors,
  toRuntimeLicenseSettings,
} from "@wails/types";

import {
  defaultLicenseConfiguration,
  defaultLicenseSettings,
  licenseSettingKeys,
  withLicenseConfigurationDefaults,
  withLicenseSettingsDefaults,
} from "./license-configuration.js";

describe("license settings", () => {
  it("defaults the connection toast on, preserves explicit off and registers the setting", () => {
    expect(defaultLicenseSettings().WailsConnectionLogs).toBe(true);
    expect(licenseSettingKeys.has("WailsConnectionLogs")).toBe(true);
    expect(withLicenseSettingsDefaults({}).WailsConnectionLogs).toBe(true);
    expect(withLicenseSettingsDefaults({ WailsConnectionLogs: false }).WailsConnectionLogs).toBe(false);
    expect(withLicenseSettingsDefaults({ WailsConnectionLogs: "false" }).WailsConnectionLogs).toBe(true);
  });
  it("defaults the ban hologram on, preserves explicit off and registers the setting", () => {
    expect(defaultLicenseSettings().BanHologram).toBe(true);
    expect(licenseSettingKeys.has("BanHologram")).toBe(true);
    expect(withLicenseSettingsDefaults({}).BanHologram).toBe(true);
    expect(withLicenseSettingsDefaults({ BanHologram: false }).BanHologram).toBe(false);
    expect(withLicenseSettingsDefaults({ BanHologram: "false" as unknown as boolean }).BanHologram).toBe(true);
  });
  it("defaults Anti ESP off, preserves an explicit on and registers the setting", () => {
    expect(defaultLicenseSettings().AntiESP).toBe(false);
    expect(licenseSettingKeys.has("AntiESP")).toBe(true);
    expect(withLicenseSettingsDefaults({}).AntiESP).toBe(false);
    expect(withLicenseSettingsDefaults({ AntiESP: true }).AntiESP).toBe(true);
    expect(withLicenseSettingsDefaults({ AntiESP: "true" as unknown as boolean }).AntiESP).toBe(false);
  });
  it("keeps existing policy values when adding the optional detection settings", () => {
    const policy = defaultLegacyDetectionPolicy();
    const { LuaMenuWhitelist: _list, FreeCamWhitelist: _cameras, VehicleSpeedToleranceKmh: _speed, ...previous } = policy;
    previous.BlackListedVehicles = ["custom_vehicle"];
    expect(isLegacyDetectionPolicy(previous)).toBe(true);
    expect(withLicenseSettingsDefaults({ LegacyDetectionPolicy: previous as typeof policy }).LegacyDetectionPolicy)
      .toMatchObject({ BlackListedVehicles: ["custom_vehicle"], LuaMenuWhitelist: [], FreeCamWhitelist: [], VehicleSpeedToleranceKmh: -1 });
    expect(withLicenseSettingsDefaults({ LegacyDetectionPolicy: {
      ...policy, LuaMenuWhitelist: ["commonmenu"], VehicleSpeedToleranceKmh: 75,
    } }).LegacyDetectionPolicy).toMatchObject({ LuaMenuWhitelist: ["commonmenu"], VehicleSpeedToleranceKmh: 75 });
  });
  it("preserves valid Teleport thresholds and defaults older or malformed settings to two", () => {
    expect(defaultLicenseSettings().TeleportDetectionThreshold).toBe(2);
    expect(licenseSettingKeys.has("TeleportDetectionThreshold")).toBe(true);
    for (const threshold of [1, 2, 3, 4, 5]) {
      expect(withLicenseSettingsDefaults({ TeleportDetectionThreshold: threshold }).TeleportDetectionThreshold)
        .toBe(threshold);
    }
    for (const value of [0, 6, 1.5, "3", null, NaN]) {
      expect(withLicenseSettingsDefaults({ TeleportDetectionThreshold: value }).TeleportDetectionThreshold)
        .toBe(2);
    }
  });

  it("starts a new license with everything on except the owner's exclusions and empty-list toggles", () => {
    const created = defaultLicenseConfiguration();
    for (const key of ["Invisible", "AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4"]) {
      expect(created[key], key).toBe(false);
    }
    // A list toggle whose default list is empty would make the resource reject the whole policy.
    expect(legacyDetectionPolicyCompatibilityIssues(created, defaultLegacyDetectionPolicy())).toEqual([]);
    for (const key of ["VehicleWhitelist", "PedBlacklist", "PedWhitelist", "ObjectWhitelist", "ParticleWhitelist", "ForcedAnimationBlock"]) {
      expect(created[key], key).toBe(false);
    }
    expect(created).toMatchObject({
      Teleport: true, NoClip: true, AimBot: true,
      WeaponBlacklist: true, VehicleBlacklist: true, ObjectBlacklist: true, ExplosionBlacklist: true,
    });
    expect(created).not.toHaveProperty("AntiNoClipDescent");
  });

  it("starts a new license without the unverified detections and the client-spawn-incompatible ones", () => {
    // 17 false bans in three days on one new license, all unbanned by the owner (2026-10-03):
    // SpawnVehicle/SpawnObject/SpawnPed cancel and ban every client-created entity, which is how
    // ESX spawns garage and shop vehicles, and the unverified lanes had never run on a live server.
    const created = defaultLicenseConfiguration();
    for (const key of CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS) expect(created[key], key).toBe(false);
    expect(CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS).toEqual(["SpawnVehicle", "SpawnObject", "SpawnPed"]);
    for (const key of UNVERIFIED_DETECTIONS) {
      if (NEW_LICENSE_ENABLED_UNVERIFIED_DETECTIONS.includes(key)) continue;
      if (key in created) expect(created[key], key).toBe(false);
    }
    // The owner's exception (2026-10-08): the injection guards that caught the invited bypass testers
    // start on, still marked Beta. Each must be a real unverified key, or the exception matches nothing.
    expect(NEW_LICENSE_ENABLED_UNVERIFIED_DETECTIONS).toEqual([
      "AntiThreadInjection", "AntiCodeInjection", "AntiExecutorApi", "AntiMonitorInjection", "AntiTxAdminSpoof",
    ]);
    for (const key of NEW_LICENSE_ENABLED_UNVERIFIED_DETECTIONS) {
      expect(UNVERIFIED_DETECTIONS.includes(key), `${key} stays Beta`).toBe(true);
      expect(created[key], key).toBe(true);
    }
    // And they reach nobody who already has a license.
    expect(withLicenseConfigurationDefaults({})).toMatchObject({
      AntiThreadInjection: false, AntiCodeInjection: false, AntiExecutorApi: false,
      AntiMonitorInjection: false, AntiTxAdminSpoof: false,
    });
    // The three exist as keys, so the exclusion is real and not a typo that matches nothing.
    for (const key of CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS) expect(key in created, key).toBe(true);
    // Existing licenses are untouched: the defaults only reach new licenses and the dashboard reset.
    expect(withLicenseConfigurationDefaults({ SpawnVehicle: true, AntiVehicleHijack: true }))
      .toMatchObject({ SpawnVehicle: true, AntiVehicleHijack: true });
    // The proven verified lanes stay on by default.
    expect(created).toMatchObject({ Teleport: true, NoClip: true, AimBot: true, SpeedHack: true });
  });

  it("never switches a detection on for an existing license that is missing the key", () => {
    // Existing licenses fill missing keys from the all-off fallback, not from the new-license template.
    expect(withLicenseConfigurationDefaults({})).toMatchObject({
      Teleport: false, AntiSoloSession: false, AntiVehicleModifications: false, AntiVehicleHijack: false,
    });
    expect(withLicenseConfigurationDefaults({ AntiSoloSession: true, AntiVehicleModifications: true }))
      .toMatchObject({ AntiSoloSession: true, AntiVehicleModifications: true });
    expect(withLicenseConfigurationDefaults({ AntiNoClipDescent: true })).not.toHaveProperty("AntiNoClipDescent");
  });

  it("removes the three retired vehicle toggles without enabling their replacement", () => {
    const normalized = withLicenseConfigurationDefaults({
      AntiSpeedIncreaser: true, AntiSpeedModifier: true, AntiHandlingModifier: true,
      AntiTeleportInVehicle: true,
    });
    expect(normalized).not.toHaveProperty("AntiSpeedIncreaser");
    expect(normalized).not.toHaveProperty("AntiSpeedModifier");
    expect(normalized).not.toHaveProperty("AntiHandlingModifier");
    expect(normalized).toMatchObject({ AntiVehicleModifications: false, AntiTeleportInVehicle: true });
  });

  it("strips non-configurable self-protection keys from customer policy", () => {
    expect(defaultLicenseConfiguration()).not.toHaveProperty("AntiVanity");
    const normalized = withLicenseConfigurationDefaults({
      AntiVanity: false,
      AntiCheatTamper: false,
      AntiUnisolatedInjection: false,
      LegacyDetectionSuite: true,
    });
    expect(normalized).not.toHaveProperty("AntiVanity");
    expect(normalized).not.toHaveProperty("AntiCheatTamper");
    expect(normalized).not.toHaveProperty("AntiUnisolatedInjection");
    expect(normalized).not.toHaveProperty("LegacyDetectionSuite");
    expect(withLicenseSettingsDefaults({ DisableBypassesForAdmins: true }))
      .not.toHaveProperty("DisableBypassesForAdmins");
    expect(toRuntimeLicenseSettings({ DisableBypassesForAdmins: true }))
      .not.toHaveProperty("DisableBypassesForAdmins");
  });

  it("does not expose or accept the removed trust score setting", () => {
    expect(defaultLicenseSettings()).not.toHaveProperty("MaxThreatScore");
    expect(licenseSettingKeys.has("MaxThreatScore")).toBe(false);
    expect(
      withLicenseSettingsDefaults({
        MaxThreatScore: 100,
        AntiVPN: true,
      })
    ).toMatchObject({ AntiVPN: true });
    expect(
      withLicenseSettingsDefaults({
        MaxThreatScore: 100,
        AntiVPN: true,
      })
    ).not.toHaveProperty("MaxThreatScore");
  });

  it("only exposes validated non-secret settings to the FXServer runtime", () => {
    expect(
      toRuntimeLicenseSettings({
        BanDuration: 12.9,
        BanMessage: "  Banned  ",
        AutoClientLoader: true,
        MainWebhook: "https://discord.com/api/webhooks/123/secret",
        UnknownFutureSetting: true,
        IgnoredScripts: [" safe_resource ", 42, "x".repeat(200)],
      })
    ).toMatchObject({
      BanDuration: 12,
      BanMessage: "Banned",
      AutoClientLoader: true,
      IgnoredScripts: ["safe_resource", "x".repeat(128)],
    });
    expect(
      toRuntimeLicenseSettings({
        MainWebhook: "https://discord.com/api/webhooks/123/secret",
      })
    ).not.toHaveProperty("MainWebhook");
  });

  it("validates and persists every legacy list, limit and time window as one block", () => {
    const policy = defaultLegacyDetectionPolicy();
    policy.BlackListedPeds = ["a_m_m_skater_01"];
    policy.PedsLimitIn5Seconds = 7;
    policy.PedWindowMs = 4200;
    expect(isLegacyDetectionPolicy(policy)).toBe(true);
    expect(withLicenseSettingsDefaults({ LegacyDetectionPolicy: policy })).toMatchObject({
      LegacyDetectionPolicy: {
        BlackListedPeds: ["a_m_m_skater_01"],
        PedsLimitIn5Seconds: 7,
        PedWindowMs: 4200,
      },
    });

    expect(isLegacyDetectionPolicy({ ...policy, PedWindowMs: 0 })).toBe(false);
    expect(isLegacyDetectionPolicy({ ...policy, UnknownLegacyField: true })).toBe(false);
  });

  it("keeps disruptive legacy behavior off and rejects armed empty lists", () => {
    const policy = defaultLegacyDetectionPolicy();
    expect(policy).toMatchObject({
      DeleteVehicleOnDestroy: false,
      NoCarKill: false,
      CancelAllExplosions: false,
      CancelAllFires: false,
    });

    expect(
      legacyDetectionPolicyCompatibilityErrors(
        { VehicleWhitelist: true, PedBlacklist: true },
        policy
      )
    ).toEqual([
      "VehicleWhitelist_requires_WhiteListedVehicles",
      "PedBlacklist_requires_BlackListedPeds",
    ]);
    expect(
      legacyDetectionPolicyCompatibilityIssues(
        { VehicleWhitelist: true, PedBlacklist: true },
        policy
      )
    ).toEqual([
      { toggle: "VehicleWhitelist", listKey: "WhiteListedVehicles" },
      { toggle: "PedBlacklist", listKey: "BlackListedPeds" },
    ]);

    const repaired = disableLegacyDetectionsWithEmptyLists(
      {
        VehicleWhitelist: true,
        PedBlacklist: true,
        Teleport: true,
      },
      policy
    );
    expect(repaired.configuration).toMatchObject({
      VehicleWhitelist: false,
      PedBlacklist: false,
      Teleport: true,
    });
    expect(
      legacyDetectionPolicyCompatibilityErrors(repaired.configuration, policy)
    ).toEqual([]);
    expect(
      legacyDetectionPolicyCompatibilityErrors(
        { VehicleWhitelist: true },
        policy
      )
    ).toEqual(["VehicleWhitelist_requires_WhiteListedVehicles"]);

    policy.WhiteListedVehicles = ["sultan"];
    policy.BlackListedPeds = ["a_c_chimp"];
    expect(
      legacyDetectionPolicyCompatibilityErrors(
        { VehicleWhitelist: true, PedBlacklist: true },
        policy
      )
    ).toEqual([]);
  });
});
