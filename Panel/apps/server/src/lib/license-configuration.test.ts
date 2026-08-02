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
  defaultLicenseSettings,
  licenseSettingKeys,
  withLicenseSettingsDefaults,
} from "./license-configuration.js";

describe("license settings", () => {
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
        MainWebhook: "https://discord.com/api/webhooks/123/secret",
        UnknownFutureSetting: true,
        IgnoredScripts: [" safe_resource ", 42, "x".repeat(200)],
      })
    ).toMatchObject({
      BanDuration: 12,
      BanMessage: "Banned",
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
        { LegacyDetectionSuite: true, VehicleWhitelist: true, PedBlacklist: true },
        policy
      )
    ).toEqual([
      "VehicleWhitelist_requires_WhiteListedVehicles",
      "PedBlacklist_requires_BlackListedPeds",
    ]);
    expect(
      legacyDetectionPolicyCompatibilityIssues(
        { LegacyDetectionSuite: true, VehicleWhitelist: true, PedBlacklist: true },
        policy
      )
    ).toEqual([
      { toggle: "VehicleWhitelist", listKey: "WhiteListedVehicles" },
      { toggle: "PedBlacklist", listKey: "BlackListedPeds" },
    ]);

    const repaired = disableLegacyDetectionsWithEmptyLists(
      {
        LegacyDetectionSuite: true,
        VehicleWhitelist: true,
        PedBlacklist: true,
        Teleport: true,
      },
      policy
    );
    expect(repaired.configuration).toMatchObject({
      LegacyDetectionSuite: true,
      VehicleWhitelist: false,
      PedBlacklist: false,
      Teleport: true,
    });
    expect(
      legacyDetectionPolicyCompatibilityErrors(repaired.configuration, policy)
    ).toEqual([]);
    expect(
      legacyDetectionPolicyCompatibilityErrors(
        { LegacyDetectionSuite: false, VehicleWhitelist: true },
        policy
      )
    ).toEqual([]);

    policy.WhiteListedVehicles = ["sultan"];
    policy.BlackListedPeds = ["a_c_chimp"];
    expect(
      legacyDetectionPolicyCompatibilityErrors(
        { LegacyDetectionSuite: true, VehicleWhitelist: true, PedBlacklist: true },
        policy
      )
    ).toEqual([]);
  });
});
