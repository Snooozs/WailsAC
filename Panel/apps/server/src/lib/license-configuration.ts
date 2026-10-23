import {
  DEFAULT_LICENSE_CONFIGURATION,
  NEW_LICENSE_CONFIGURATION,
  defaultLegacyDetectionPolicy,
  toAllowedCountries,
  toBlockedIps,
  toLegacyDetectionPolicy,
  RUNTIME_LICENSE_SETTINGS_DEFAULTS,
  type BypassGroup,
  type LicenseConfiguration,
  type LicenseSettings,
} from "@wails/types";

/**
 * Authoritative configuration written when a license is created: NEW_LICENSE_CONFIGURATION,
 * not the all-off fallback below that fills missing keys on existing licenses. Returning a fresh
 * object prevents callers from accidentally mutating the shared template.
 */
export function defaultLicenseConfiguration(): LicenseConfiguration {
  return { ...NEW_LICENSE_CONFIGURATION };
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
  EnableScreenShots: true,
  EnableGameplayRecord: true,
  LogUnbansToDiscord: false,
  LogConnectionsToDiscord: false,
  ...RUNTIME_LICENSE_SETTINGS_DEFAULTS,
  TeleportDetectionThreshold: 2,
  // Storage, not wire. RUNTIME_LICENSE_SETTINGS_DEFAULTS deliberately omits this so an empty
  // list never travels to a resource that predates the field - but this registry is what decides
  // whether the key may be written and read back at all, so it has to be here. Without it the
  // groups were dropped by the write allowlist and again by the read filter, and the page looked
  // like it had saved nothing.
  BypassGroups: [],
  // Same reasoning as BypassGroups above: RUNTIME_LICENSE_SETTINGS_DEFAULTS omits these two so
  // `toRuntimeLicenseSettings` never sends `false` to a resource that doesn't recognize the key
  // name at all, but the dashboard still needs to store and read the toggle back.
  AntiSteamBan: false,
  AntiNewDiscordAccount: false,
  // Storage only, for the same reason: RUNTIME_LICENSE_SETTINGS_DEFAULTS omits it so `true` (the
  // default) never travels to a resource that does not know the key.
  BanHologram: true,
  // Storage only, like AntiSteamBan above: off by default, and RUNTIME_LICENSE_SETTINGS_DEFAULTS
  // omits it so `false` never travels to a resource that does not know the key.
  AntiESP: false,
  // Storage only, like BypassGroups: an empty list never travels to a resource, and empty means
  // every country may join (Regel Nr. 4: never defaulted on).
  AllowedCountries: [],
  // Storage only, like AllowedCountries: an empty list never travels to a resource and blocks nobody.
  BlockedIPs: [],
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
    WailsConnectionLogs: typeof supportedSettings.WailsConnectionLogs === "boolean"
      ? supportedSettings.WailsConnectionLogs : true,
    BanHologram: typeof supportedSettings.BanHologram === "boolean"
      ? supportedSettings.BanHologram : true,
    AntiESP: supportedSettings.AntiESP === true,
    AllowedCountries: toAllowedCountries(supportedSettings.AllowedCountries),
    BlockedIPs: toBlockedIps(supportedSettings.BlockedIPs),
    TeleportDetectionThreshold: Number.isInteger(supportedSettings.TeleportDetectionThreshold)
      && Number(supportedSettings.TeleportDetectionThreshold) >= 1
      && Number(supportedSettings.TeleportDetectionThreshold) <= 5
      ? Number(supportedSettings.TeleportDetectionThreshold)
      : 2,
    IgnoredScripts: Array.isArray(supportedSettings.IgnoredScripts)
      ? supportedSettings.IgnoredScripts.filter((entry): entry is string => typeof entry === "string")
      : [],
    ClientLoaderBlacklist: Array.isArray(supportedSettings.ClientLoaderBlacklist)
      ? supportedSettings.ClientLoaderBlacklist.filter((entry): entry is string => typeof entry === "string")
      : [],
    // Structured, so it cannot ride the spread untouched: a malformed stored value has to become
    // the empty default here rather than reaching a resource that will reject the whole snapshot.
    BypassGroups: Array.isArray(supportedSettings.BypassGroups)
      ? supportedSettings.BypassGroups.filter(
          (entry): entry is BypassGroup => !!entry && typeof entry === "object" && !Array.isArray(entry),
        )
      : [],
    LegacyDetectionPolicy: toLegacyDetectionPolicy(supportedSettings),
  };
}

export const licenseSettingKeys = new Set(Object.keys(SETTINGS_DEFAULTS));
