import { describe, expect, it } from "vitest";
import {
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

  it("keeps new detections disabled by default and accepts their explicit toggles", () => {
    expect(defaultLicenseConfiguration()).toMatchObject({
      AntiSoloSession: false,
      AntiVehicleModifications: false,
    });
    expect(withLicenseConfigurationDefaults({ AntiSoloSession: true, AntiVehicleModifications: true }))
      .toMatchObject({ AntiSoloSession: true, AntiVehicleModifications: true });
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
