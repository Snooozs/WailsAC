import type { LicenseConfiguration } from "@wails/types";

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
