import { describe, expect, it } from "vitest";
import { toRuntimeLicenseSettings } from "@wails/types";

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
});
