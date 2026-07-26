import { describe, expect, it } from "vitest";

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
});
