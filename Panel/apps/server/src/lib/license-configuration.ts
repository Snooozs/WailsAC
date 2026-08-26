import {
  DEFAULT_LICENSE_CONFIGURATION,
  defaultLegacyDetectionPolicy,
  isLegacyDetectionPolicy,
  RUNTIME_LICENSE_SETTINGS_DEFAULTS,
  type LicenseConfiguration,
  type LicenseSettings,
} from "@wails/types";

/**
 * Authoritative configuration written when a license is created. These values intentionally
 * match the defaults shown by the dashboard: stable detections start enabled, beta detections
 * start disabled. Returning a fresh object prevents callers from accidentally mutating the
 * shared template.
 */
export function defaultLicenseConfiguration(): LicenseConfiguration {
  return { ...DEFAULT_LICENSE_CONFIGURATION };
}

export function withLicenseConfigurationDefaults(
  configuration: LicenseConfiguration
): LicenseConfiguration {
  const supportedConfiguration = Object.fromEntries(
    Object.entries(configuration).filter(([key]) =>
      Object.prototype.hasOwnProperty.call(DEFAULT_LICENSE_CONFIGURATION, key)
    )
  ) as LicenseConfiguration;
  return {
    ...DEFAULT_LICENSE_CONFIGURATION,
    ...supportedConfiguration,
  };
}

const SETTINGS_DEFAULTS: Readonly<LicenseSettings> = Object.freeze({
  EnableDiscordLogs: false,
  ShowIpAddress: true,
  MainWebhook: "",
  EntitiesWebhook: "",
  ExplosionsWebhook: "",
  WeaponsWebhook: "",
  UnbansWebhook: "",
  ConnectionsWebhook: "",
  CommunityLogsWebhook: "",
  AntiCrackWebhook: "",
  EnableScreenShots: true,
  EnableGameplayRecord: true,
  LogUnbansToDiscord: false,
  LogConnectionsToDiscord: false,
  ...RUNTIME_LICENSE_SETTINGS_DEFAULTS,
  LegacyDetectionPolicy: defaultLegacyDetectionPolicy(),
});

export function defaultLicenseSettings(): LicenseSettings {
  return {
    ...SETTINGS_DEFAULTS,
    IgnoredScripts: [],
    ClientLoaderBlacklist: [],
    LegacyDetectionPolicy: defaultLegacyDetectionPolicy(),
  };
}

export function withLicenseSettingsDefaults(settings: LicenseSettings): LicenseSettings {
  // Do not re-expose legacy or removed JSON keys while a database is still waiting for its
  // cleanup migration. The same default registry drives the write allowlist below.
  const supportedSettings = Object.fromEntries(
    Object.entries(settings).filter(([key]) =>
      Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, key)
    )
  ) as LicenseSettings;
  return {
    ...SETTINGS_DEFAULTS,
    ...supportedSettings,
    IgnoredScripts: Array.isArray(supportedSettings.IgnoredScripts)
      ? [...supportedSettings.IgnoredScripts]
      : [],
    ClientLoaderBlacklist: Array.isArray(supportedSettings.ClientLoaderBlacklist)
      ? [...supportedSettings.ClientLoaderBlacklist]
      : [],
    LegacyDetectionPolicy: isLegacyDetectionPolicy(supportedSettings.LegacyDetectionPolicy)
      ? supportedSettings.LegacyDetectionPolicy
      : defaultLegacyDetectionPolicy(),
  };
}

export const licenseSettingKeys = new Set(Object.keys(SETTINGS_DEFAULTS));
