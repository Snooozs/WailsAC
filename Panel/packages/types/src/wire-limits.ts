/** Byte limits the FXServer resource enforces on Panel data (`#` in server.lua's validators).
 * Keep in step with WailsSessionSecurityPrivate.validateRuntimeSettings,
 * validateLegacyDetectionPolicy and validateBanSnapshot. */
export const RUNTIME_SETTING_WIRE_LIMITS = Object.freeze({
  banMessageBytes: 512,
  commandPrefixBytes: 16,
  scriptEntryBytes: 128,
  scriptEntries: 256,
});

export const LEGACY_POLICY_WIRE_LIMITS = Object.freeze({
  stringBytes: 256,
  listEntryBytes: 128,
  listEntries: 512,
});

export const BAN_SNAPSHOT_WIRE_LIMITS = Object.freeze({
  idBytes: 128,
  detectionTypeBytes: 64,
  playerLicenseBytes: 512,
  identifierTypeBytes: 32,
  identifierValueBytes: 512,
  identifiersPerBan: 128,
  appealUrlBytes: 2048,
});
