import type { LicenseConfiguration, LicenseSettings } from "@wails/types";

/**
 * Authoritative configuration written when a license is created. These values intentionally
 * match the defaults shown by the dashboard: stable detections start enabled, beta detections
 * start disabled. Returning a fresh object prevents callers from accidentally mutating the
 * shared template.
 */
const DEFAULTS: Readonly<LicenseConfiguration> = Object.freeze({
  Teleport: true,
  NoClip: true,
  SpeedHack: true,
  Invisible: true,
  GiveWeapon: true,
  InfiniteAmmo: true,
  AimBot: true,
  ExplosiveBullets: true,
  SpawnVehicle: true,
  SpawnPed: true,
  SpawnObject: true,
  SpawnExplosion: true,
  InvisibleExplosion: true,
  SpawnParticle: true,
  AttachedParticle: true,
  SilentAim: false,
  Magneto: false,
  "Anti-Invincible V2": false,
});

export function defaultLicenseConfiguration(): LicenseConfiguration {
  return { ...DEFAULTS };
}

export function withLicenseConfigurationDefaults(
  configuration: LicenseConfiguration
): LicenseConfiguration {
  return { ...DEFAULTS, ...configuration };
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
  EnableBans: true,
  DisableBypassesForAdmins: false,
  EnableScreenShots: true,
  EnableGameplayRecord: true,
  BanDuration: 0,
  BanIpAddress: false,
  BanMessage: "You have been banned from this server.",
  LogUnbansToDiscord: false,
  LogConnectionsToDiscord: false,
  LogConnectionsToConsole: true,
  LogOnConnect: true,
  LogOnDisconnect: true,
  MaxThreatScore: 100,
  AntiVPN: false,
  AntiXSSInjections: true,
  AntiConnectionDupe: true,
  RequireDiscord: false,
  RequireAlphanumericName: false,
  EnableAntiBackdoors: true,
  StopServerWhenDetected: false,
  CommandPrefix: "!",
  IgnoredScripts: [],
});

export function defaultLicenseSettings(): LicenseSettings {
  return { ...SETTINGS_DEFAULTS, IgnoredScripts: [] };
}

export function withLicenseSettingsDefaults(settings: LicenseSettings): LicenseSettings {
  return { ...SETTINGS_DEFAULTS, ...settings };
}

export const licenseSettingKeys = new Set(Object.keys(SETTINGS_DEFAULTS));
