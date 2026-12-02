import { describe, expect, it } from "vitest";
import {
  CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS,
  UNTESTED_NEW_DETECTIONS,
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
  it("defaults the allowed countries to none (everyone may join) and never writes a bad code", () => {
    expect(defaultLicenseSettings().AllowedCountries).toEqual([]);
    expect(licenseSettingKeys.has("AllowedCountries")).toBe(true);
    expect(withLicenseSettingsDefaults({}).AllowedCountries).toEqual([]);
    expect(withLicenseSettingsDefaults({ AllowedCountries: ["us", "DE", "DE"] }).AllowedCountries).toEqual(["DE", "US"]);
    expect(withLicenseSettingsDefaults({ AllowedCountries: ["DEU", "1", ""] }).AllowedCountries).toEqual([]);
    expect(withLicenseSettingsDefaults({ AllowedCountries: "DE" as unknown as string[] }).AllowedCountries).toEqual([]);
  });
  it("defaults the blocked IPs to none (nobody is blocked) and never writes a bad address", () => {
    expect(defaultLicenseSettings().BlockedIPs).toEqual([]);
    expect(licenseSettingKeys.has("BlockedIPs")).toBe(true);
    expect(withLicenseSettingsDefaults({}).BlockedIPs).toEqual([]);
    expect(withLicenseSettingsDefaults({ BlockedIPs: ["203.0.113.9", " 10.0.0.2", "203.0.113.9"] }).BlockedIPs)
      .toEqual(["10.0.0.2", "203.0.113.9"]);
    expect(withLicenseSettingsDefaults({ BlockedIPs: ["256.0.0.1", "01.2.3.4", "1.2.3", "::1", "1.2.3.4/24", ""] }).BlockedIPs)
      .toEqual([]);
    expect(withLicenseSettingsDefaults({ BlockedIPs: "203.0.113.9" as unknown as string[] }).BlockedIPs).toEqual([]);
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

  it("starts a new license with everything on except the spawn trio and empty-list toggles", () => {
    const created = defaultLicenseConfiguration();
    for (const key of ["Invisible", "AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4"]) {
      expect(created[key], key).toBe(true);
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

  it("starts a new license with every Beta detection on but without the client-spawn-incompatible ones", () => {
    const created = defaultLicenseConfiguration();
    expect(CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS).toEqual(["SpawnVehicle", "SpawnObject", "SpawnPed"]);
    for (const key of CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS) {
      expect(key in created, key).toBe(true);
      expect(created[key], key).toBe(false);
    }
    expect(UNTESTED_NEW_DETECTIONS).toEqual(["AntiLoadInjection", "SilentAimV2"]);
    for (const key of UNVERIFIED_DETECTIONS) {
      expect(key in created, `${key} is a real key`).toBe(true);
      expect(created[key], key).toBe(!UNTESTED_NEW_DETECTIONS.includes(key));
    }
    expect(Object.entries(created).filter(([, on]) => !on).map(([key]) => key).sort()).toEqual([
      "AntiLoadInjection", "ForcedAnimationBlock", "ObjectWhitelist", "ParticleWhitelist", "PedBlacklist", "PedWhitelist",
      "SilentAimV2", "SpawnObject", "SpawnPed", "SpawnVehicle", "VehicleWhitelist",
    ]);
    // Beta reaches nobody who already has a license.
    expect(withLicenseConfigurationDefaults({})).toMatchObject(
      Object.fromEntries(UNVERIFIED_DETECTIONS.map((key) => [key, false])),
    );
    // Auto Clientloader and Anti ESP are settings, not detections, and stay off for a new license.
    expect(defaultLicenseSettings()).toMatchObject({ AutoClientLoader: false, AntiESP: false });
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
        IgnoredScripts: [" safe_resource ", 42, "x".repeat(200), "y".repeat(128)],
      })
    ).toMatchObject({
      BanDuration: 12,
      BanMessage: "Banned",
      AutoClientLoader: true,
      IgnoredScripts: ["safe_resource", "y".repeat(128)],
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
