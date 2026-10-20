import { BAN_SNAPSHOT_WIRE_LIMITS, fitsUtf8Bytes, truncateUtf8Bytes } from "@wails/types";

type SnapshotIdentifier = { type: string; value: string };

type SnapshotBanInput = {
  id: string;
  reason: string;
  detectionType: string;
  appealDiscordUrl: string | null;
  player: { playerLicense: string };
  identifiers: SnapshotIdentifier[];
  identifierAliases: SnapshotIdentifier[];
};

/** The resource rejects the whole ban list on one record outside its limits (validateBanSnapshot),
 * and a rejected ban list stops admissions. Aliases grow with every evasion attempt, so the list is
 * capped here, with the ban's own identifiers first and the freshest aliases after them. */
export function toBanSnapshotEntry(ban: SnapshotBanInput) {
  const merged = new Map<string, SnapshotIdentifier>();
  for (const identifier of [...ban.identifiers, ...ban.identifierAliases]) {
    if (merged.size >= BAN_SNAPSHOT_WIRE_LIMITS.identifiersPerBan) break;
    if (
      !identifier.type
      || !identifier.value
      || !fitsUtf8Bytes(identifier.type, BAN_SNAPSHOT_WIRE_LIMITS.identifierTypeBytes)
      || !fitsUtf8Bytes(identifier.value, BAN_SNAPSHOT_WIRE_LIMITS.identifierValueBytes)
    ) {
      continue;
    }
    const key = `${identifier.type}\u0000${identifier.value}`;
    if (!merged.has(key)) merged.set(key, { type: identifier.type, value: identifier.value });
  }
  return {
    id: ban.id,
    playerLicense: truncateUtf8Bytes(ban.player.playerLicense, BAN_SNAPSHOT_WIRE_LIMITS.playerLicenseBytes),
    identifiers: [...merged.values()],
    reason: ban.reason,
    detectionType: truncateUtf8Bytes(ban.detectionType, BAN_SNAPSHOT_WIRE_LIMITS.detectionTypeBytes),
    appealDiscordUrl: wireAppealUrl(ban.appealDiscordUrl),
  };
}

/** ingress.js aborts the socket on a ban acknowledgement carrying a longer URL. */
export function wireAppealUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return fitsUtf8Bytes(value, BAN_SNAPSHOT_WIRE_LIMITS.appealUrlBytes) ? value : null;
}
