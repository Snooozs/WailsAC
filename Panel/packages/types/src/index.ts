import { DEFAULT_LEGACY_DETECTION_POLICY, disableLegacyDetectionsWithEmptyLists } from "./legacy-detection-policy.ts";

export type IdentifierType = "STEAM" | "DISCORD" | "LICENSE" | "LICENSE2" | "FIVEM" | "HWID" | "IP" | "XBL" | "LIVE" | "OTHER";

export type Identifier = {
  type: IdentifierType;
  value: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
  seenCount?: number;
  isCurrent?: boolean;
};

export type LicenseType = "TRIAL" | "BASIC" | "PRO" | "BUSINESS" | "ENTERPRISE" | "LIFETIME";

export type License = {
  id: string;
  licenseKey: string;
  serverName: string;
  serverIp: string | null;
  bannerUrl: string | null;
  appealDiscordUrl: string | null;
  licenseType: LicenseType;
  expiresAt: string | null; // null = never expires (LIFETIME)
  isBanned: boolean;
  banReason: string | null;
  gameplayProofEnabled: boolean;
  policyRevision: number;
  createdAt: string;
  /** Whether the requesting user is a Wails platform admin (`User.isAdmin`), not merely an admin
   * of this license. Only the single-license endpoint fills this in; list responses leave it
   * undefined, so treat a missing value as "not an admin". It gates the staff-only settings in the
   * dashboard - the server enforces the same rule independently on write. */
  viewerIsPlatformAdmin?: boolean;
  /** Whether the requesting user owns this license. Same single-license endpoint only. The owner
   * (and platform staff) manage Discord webhooks, bypass groups and event ignore lists; the server
   * enforces that on write, this only decides what the dashboard offers. */
  viewerIsOwner?: boolean;
};

export type RedemptionKey = {
  id: string;
  code: string;
  licenseType: LicenseType;
  durationDays: number | null;
  // Fixed end of the license it grants (bot trial keys); wins over durationDays.
  licenseExpiresAt: string | null;
  // End of the window in which the code can still be redeemed.
  redeemBy: string | null;
  redeemedAt: string | null;
  redeemedByUsername: string | null;
  createdAt: string;
};

export type InstallerSecurityCoverageTotals = {
  total: number;
  instrumented: number;
  ignored: number;
  escrow: number;
  unsupported: number;
  failed: number;
  dynamic: number;
};

export type InstallerSecurityCoverageResource = {
  name: string;
  status: "instrumented" | "ignored" | "escrow" | "unsupported" | "uninstalled" | "failed";
  sourceHash: string;
  dynamicOutgoing: number;
  dynamicHandlers: number;
  truncated: boolean;
  events: string[];
  criticalEvents: string[];
  requiresAcknowledgement: boolean;
};

export type InstallerSecurityCoverage = {
  version: 1;
  fingerprint: string;
  totals: InstallerSecurityCoverageTotals;
  truncated: boolean;
  requiresAcknowledgement: boolean;
  resources: InstallerSecurityCoverageResource[];
};

export type ServerInfo = {
  licenseId: string;
  isOnline: boolean;
  playerCount: number;
  maxSlots: number;
  version: string;
  lastActiveAt: string;
  securityCoverage: InstallerSecurityCoverage | null;
};

export type Player = {
  id: string;
  licenseId: string;
  playerName: string;
  playerLicense: string;
  identifiers: Identifier[];
  firstJoin: string;
  lastJoin: string;
  playTimeMinutes: number;
  isBanned: boolean;
};

export type LivePlayerStatus = "ON_FOOT" | "IN_VEHICLE" | "SWIMMING" | "DEAD";

/** A currently-connected player's live in-game state, pushed by the FiveM server every few
 *  seconds — ephemeral (Redis, not Postgres), never persisted history. See `Player` above for
 *  the separate historical roster record. */
export type LivePlayerState = {
  id: number; // FXServer server-side player id — stable for the connection's lifetime only,
  // not a persistent identity (use `license` to cross-link to the historical Player record).
  license: string;
  // Server-issued per-connection generation. Every downstream action must bind this together
  // with `id` and `license`, otherwise a delayed command can hit a different player after FiveM
  // reuses the numeric source id.
  connectionEpoch: number;
  // Per-resource-start nonce. connectionEpoch restarts with the resource, so the complete
  // downstream identity is (id, license, connectionEpoch, resourceBootId).
  resourceBootId: string;
  name: string;
  ping: number;
  /** Actual FiveM client render FPS, supplied through authenticated display-only telemetry. */
  fps?: number;
  health: number; // normalized 0-100
  armor: number;
  heading: number;
  position: { x: number; y: number; z: number };
  status: LivePlayerStatus;
  // Server-authoritative OneSync reads (see Wails/stuff/server/server.lua's readPlayerState) —
  // all optional since the underlying native can be unavailable and Lua's json.encode omits nil
  // fields entirely rather than sending null.
  speed?: number; // m/s
  weapon?: string; // raw weapon hash, not a human-readable name
  ammo?: number;
  vehicle?: { model?: string; speed?: number; health?: number }; // absent when not in a vehicle
};

export type LivePlayerBanSummary = {
  reason: string;
  bannedAt: string;
  active: boolean;
  /** ISO 3166-1 alpha-2 country of the server that issued the ban, null when it cannot be told. Never
   * the server's name or address. */
  country: string | null;
};

/** A staff note about the player. A note from another server carries only that server's country. */
export type LivePlayerNote = {
  id: string;
  text: string;
  updatedAt: string;
  /** Written on this server; only these can be edited or removed from here. */
  own: boolean;
  /** Panel username of the author, for this server's own note only. */
  author: string | null;
  country: string | null;
};

/** Small, privacy-bounded profile shown from a live Multistream tile. Cross-license entries expose
 * only their general detection category as `reason`, never another customer's free-text notes. */
export type LivePlayerStats = {
  globalBanCount: number;
  playTimeSeconds: number;
  /** The newest LIVE_PLAYER_BAN_LIST_LIMIT bans; `globalBanCount` still counts all of them. */
  recentBans: LivePlayerBanSummary[];
  notes: LivePlayerNote[];
  canEditNote: boolean;
};

export type Ban = {
  id: string;
  licenseId: string;
  playerId: string;
  playerName: string;
  // null when the requesting viewer isn't a license owner / MANAGE_ADMINS member - see
  // serializeBan in apps/server/src/serialize.ts. detectionType (the category) is always visible;
  // this free-text field can contain detailed technical detection values or another operator's
  // private staff notes, so it's admin-tier-gated everywhere it's ever returned or pushed.
  reason: string | null;
  detectionType: string;
  evidenceUrl: string | null;
  ruleVersion: string | null;
  evidenceHash: string | null;
  appealDiscordUrl: string | null;
  bannedAt: string;
  expiresAt: string | null;
  bannedBy: string;
  revokedAt: string | null;
  revokedBy: string | null;
  identifiers: Identifier[];
};

// Shared between apps/ingress-api (storage + write) and apps/server (customer-facing read proxy)
// so the capture-id format and the set of files a capture may contain can only ever drift by
// editing this one place — previously each app hardcoded its own copy, and a change to one
// without the other would 404 valid files or silently accept invalid ones.
export const EVIDENCE_CAPTURE_ID_REGEX = /^\d+-\d+-\d+$/;
export const EVIDENCE_FILE_NAMES = ["clip.webm", "screenshot.webp", "manifest.json"] as const;
export type EvidenceFileName = (typeof EVIDENCE_FILE_NAMES)[number];
export const EVIDENCE_CONTENT_TYPES: Record<EvidenceFileName, string> = {
  "clip.webm": "video/webm",
  "screenshot.webp": "image/webp",
  "manifest.json": "application/json; charset=utf-8",
};

export type ServerLogSeverity = "info" | "warning" | "detection" | "critical";

export type ServerLog = {
  id: string;
  licenseId: string;
  severity: ServerLogSeverity;
  category: string;
  // For detection/critical severity, replaced with a placeholder for non-admin-tier viewers -
  // see serializeLog in apps/server/src/serialize.ts. info/warning are never redacted.
  message: string;
  playerName: string | null;
  createdAt: string;
};

export type AuditEvent = {
  id: string;
  source: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  licenseId: string | null;
  targetType: string | null;
  targetId: string | null;
  statusCode: number | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: unknown;
  createdAt: string;
};

// "ALL" is only a wildcard inside this dashboard-permission union. It never grants an FXServer
// ACE such as Wails.Bypass and does not exempt the license owner or a Member from detections.
export type Permission =
  | "ALL"
  | "MANAGE_ADMINS"
  | "MANAGE_BANS"
  | "PLAYERS_LOOKUP"
  | "VIEW_LOGS"
  | "RUN_COMMANDS"
  | "CONFIGURATION"
  | "INGAME_PANEL";

export function hasPermission(permissions: Permission[], permission: Permission | "ANY"): boolean {
  if (permission === "ANY") return permissions.length > 0;
  // The in-game menu is its own grant: it moves, freezes and heals players in the game, which no
  // dashboard role implies, so ALL stays the dashboard wildcard and never opens it.
  if (permission === "INGAME_PANEL") return permissions.includes("INGAME_PANEL");
  return permissions.includes(permission) || permissions.includes("ALL");
}

export type Member = {
  id: string;
  licenseId: string;
  displayName: string;
  discordId: string | null;
  permissions: Permission[];
  addedAt: string;
};

export type TicketStatus = "OPEN" | "IN_PROGRESS" | "CLOSED";

export type TicketMessage = {
  id: string;
  ticketId: string;
  authorName: string;
  authorImage: string | null;
  isStaff: boolean;
  content: string;
  createdAt: string;
};

export type Ticket = {
  id: string;
  title: string;
  status: TicketStatus;
  authorName: string;
  createdAt: string;
  updatedAt: string;
  messages: TicketMessage[];
};

export type TicketTranscriptMessage = {
  authorName: string;
  isStaff: boolean;
  content: string;
  createdAt: string;
};

export type TicketTranscript = {
  id: string;
  originalTicketId: string;
  title: string;
  authorName: string;
  status: TicketStatus;
  messages: TicketTranscriptMessage[];
  deletedByName: string;
  deletedAt: string;
  ticketCreatedAt: string;
  ticketUpdatedAt: string;
};

export type ChatMessage = {
  id: string;
  authorId: string | null;
  authorName: string;
  authorImage: string | null;
  canDelete: boolean;
  isStaff: boolean;
  content: string;
  createdAt: string;
};

export type ApiKeyStatus = "ACTIVE" | "SUSPENDED" | "EXPIRED" | "CANCELLED";

export type ApiKey = {
  id: string;
  licenseId: string;
  name: string;
  accessKey: string;
  secretKeyMasked: string;
  status: ApiKeyStatus;
  dailyLimit: number;
  hourlyLimit: number | null;
  paidPlanExpiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
};

export type Version = {
  id: string;
  version: string;
  changelog: string;
  updatedAt: string;
  hasBundle: boolean;
  isActive: boolean;
  fileCount: number;
  totalSize: number;
};

export type ReleaseFile = {
  path: string;
  size: number;
};

const WAILS_VERSION_PATTERN = /^(?:v)?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

type ParsedWailsVersion = {
  core: [number, number, number];
  prerelease: string[] | null;
};

function parseWailsVersion(version: string): ParsedWailsVersion | null {
  const match = WAILS_VERSION_PATTERN.exec(version.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : null,
  };
}

/** Strict enough for release publishing, while still allowing normal prereleases such as
 * `0.2.0-beta.1`. A leading `v` is accepted for compatibility with older panel entries. */
export function isValidWailsVersion(version: string): boolean {
  return parseWailsVersion(version) !== null;
}

/** SemVer-style comparison used by the panel and the updater. Invalid legacy values sort below
 * valid versions and can therefore never accidentally replace a valid release. */
export function compareWailsVersions(a: string, b: string): number {
  const left = parseWailsVersion(a);
  const right = parseWailsVersion(b);
  if (!left && !right) return a.localeCompare(b, undefined, { numeric: true });
  if (!left) return -1;
  if (!right) return 1;

  for (let index = 0; index < left.core.length; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0) return difference;
  }
  if (!left.prerelease && !right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;

  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) return Number(leftPart) - Number(rightPart);
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return leftPart.localeCompare(rightPart);
  }
  return 0;
}

export function latestWailsVersion<T extends { version: string }>(versions: T[]): T | undefined {
  return versions.reduce<T | undefined>(
    (latest, candidate) => (!latest || compareWailsVersions(candidate.version, latest.version) > 0 ? candidate : latest),
    undefined
  );
}

/** Bumps the patch component for a one-click hotfix publish (Panel assigns the version, admin
 * never types one in) — drops any prerelease tag, since a hotfix is always a real release.
 * `null` for an unparseable input rather than guessing. */
export function nextWailsPatchVersion(version: string): string | null {
  const parsed = parseWailsVersion(version);
  if (!parsed) return null;
  const [major, minor, patch] = parsed.core;
  return `${major}.${minor}.${patch + 1}`;
}

// ---------------------------------------------------------------------------
// Auto-updater bundle (Batch 3 #7) — apps/server signs on upload (admin), apps/ingress-api
// serves it as-is over the authenticated WS (getUpdate), Wails/stuff/server/ingress.js (Part 3)
// verifies the signature before writing any file to disk.
// ---------------------------------------------------------------------------

export type UpdateBundleFile = { path: string; contentBase64: string };

export type UpdateBundle = {
  version: string;
  files: UpdateBundleFile[];
  signature: string;
};

export type Coupon = {
  id: string;
  code: string;
  discountType: "PERCENTAGE" | "FIXED";
  discountAmount: number;
  isActive: boolean;
  maxUses: number | null;
  usedCount: number;
  expiresAt: string | null;
  validLatestVersions: string[];
  createdAt: string;
};

export type User = {
  id: string;
  username: string;
  email: string;
  isAdmin: boolean;
  isBanned: boolean;
  totpEnabled: boolean;
  createdAt: string;
};

export type GlobalStats = {
  onlineServers: number;
  onlinePlayers: number;
  totalServers: number;
  totalBansToday: number;
};

/** Network-wide numbers on the dashboard home: every Wails server together, not only the
 * viewer's own. Aggregates only - nothing here identifies a customer, server or player. */
export type NetworkStats = {
  onlineServers: number;
  onlinePlayers: number;
  totalBans: number;
  totalBansToday: number;
};

export type ServerMetricPoint = {
  timestamp: string;
  playerCount: number;
  banCount: number;
};

export * from "./legacy-detection-policy.ts";
export * from "./lua-obfuscation.ts";
export * from "./utf8.ts";
export * from "./wire-limits.ts";
export * from "./globe.ts";
export * from "./ip-block.ts";
export * from "./admin-customers.ts";
export * from "./player-note.ts";
export * from "./ingame.ts";
export * from "./mail.ts";
import {
  toLegacyDetectionPolicy,
  type LegacyDetectionPolicy,
} from "./legacy-detection-policy.ts";
import { fitsUtf8Bytes, truncateUtf8Bytes } from "./utf8.ts";
import { RUNTIME_SETTING_WIRE_LIMITS } from "./wire-limits.ts";
import { ALLOWED_COUNTRIES_SETTING_MIN_VERSION, toAllowedCountries } from "./globe.ts";
import { BLOCKED_IPS_SETTING_MIN_VERSION, toBlockedIps } from "./ip-block.ts";

/** Detection toggles for one server, keyed by detection name (e.g. "Teleport", "NoClip"). */
export type LicenseConfiguration = Record<string, boolean>;

export const DETECTION_GROUPS = [
  {
    title: "NUI (Legacy)",
    items: ["AntiDevTools"],
  },
  {
    title: "Main",
    items: [
      "Teleport",
      "NoClip",
      "SpeedHack",
      "Invisible",
      "AntiLuaMenu",
      "AntiFreeCam",
      "AntiInternalCheatV1",
      "AntiInternalCheatV3",
      "AntiInternalCheatV4",
      "AntiNoRagdoll",
      "AntiSpectate",
      "AntiSuperJump",
      "AntiInfiniteStamina",
      "AntiPedModelChange",
      "AntiChangeOutfit",
      "AntiNightVisions",
      "AntiAFKBypass",
      "AntiInputBox",
      "AntiSoloSession",
      "AntiInfiniteRefill",
      "AntiOverrideHealthStats",
      "AntiInvincible",
      "AntiNoCombatDamages",
      "AntiResourceStop",
      "AntiResourceInjection",
      "AntiResourceHijack",
      "AntiMonitorInjection",
      "AntiCodeInjection",
      "AntiExecutorApi",
      "AntiThreadInjection",
      "AntiLoadInjection",
      "AntiTxAdminSpoof",
      "AntiClearTasks",
      "AntiBurnPlayer",
      "AntiVoiceExploits",
    ],
  },
  {
    title: "Server-side checks",
    items: [
      "AntiReplicatedPlayerFlags",
      "AntiReplicatedFreeCam",
      "AntiLongRangeHits",
      "AntiRemoteExplosions",
      "AntiReplicatedVehicleGodmode",
      "AntiRemoteSpawn",
      "AntiRemoteKill",
      "AntiVehicleExplode",
      "AntiStateBagCrash",
      "AntiRemoteVehicleControl",
      "AntiVehicleTelekinesis",
      "AntiVehicleHijack",
      "RestoreHijackedVehicles",
      "AntiPedClipping",
      "AntiTaskSpam",
      "AntiSelfRevive",
      "AntiRemoteDetonation",
      "AntiFrameworkSpawnAbuse",
      "AntiBlinkTeleport",
      "AntiReplicatedFastRun",
      "AntiReplicatedInvisible",
      "AntiAttachToPlayer",
    ],
  },
  {
    title: "Anti-spoof",
    items: [
      "AntiTelemetrySpoof",
      "AntiSkipStateSpoof",
      "AntiVehicleStateSpoof",
      "AntiDeathStateSpoof",
      "AntiSwimStateSpoof",
      "AntiModelStateSpoof",
      "AntiAttachStateSpoof",
      "AntiNativeSpoof",
      "AntiWeaponSpoof",
      "AntiEventBlock",
      "AntiNativeHookSpoof",
    ],
  },
  {
    title: "Weapons",
    items: [
      "GiveWeapon",
      "InfiniteAmmo",
      "AimBot",
      "ExplosiveBullets",
      "AntiWeaponSpawner",
      "AntiRemoveWeapons",
      "AntiSpoofedBullets",
      "AntiKill",
      "AntiIllegalHits",
      "AntiAimlessHits",
      "AntiWallHits",
      "WeaponBlacklist",
      "AntiWeaponComponentModifier",
      "AntiWeaponDamagesModifier",
      "AntiAmmoCheating",
      "AntiAmmoGive",
      "AntiNoReload",
      "AntiSuperPunch",
      "AntiHitboxModifier",
      "AntiNoRecoil",
      "ProjectileWhitelist",
      "ProjectileLimiter",
    ],
  },
  {
    title: "Entities",
    items: [
      "SpawnVehicle",
      "SpawnPed",
      "SpawnObject",
      "AntiSpawnIsolatedVehicles",
      "VehicleBlacklist",
      "VehicleWhitelist",
      "VehicleLimiter",
      "AntiThrowVehicles",
      "AntiTeleportInVehicle",
      "AntiVehicleModifications",
      "AntiVehiclePlateChanger",
      "AntiVehicleRepair",
      "AntiVehicleGodmode",
      "AntiVehicleFuel",
      "AntiVehicleParachute",
      "AntiBulletproofTires",
      "AntiRainbowVehicle",
      "PedBlacklist",
      "PedWhitelist",
      "PedLimiter",
      "ObjectBlacklist",
      "ObjectWhitelist",
      "ObjectLimiter",
      "AntiPickupSpawn",
      "AntiNetEventAbuse",
      "AntiPedTaskHijack",
      "AntiForeignNetEvents",
      "AntiRequestControl",
      "AntiSoundExploits",
      "AntiRagdollExploit",
      "AntiBombVehicles",
    ],
  },
  {
    title: "Explosions / particles",
    items: [
      "SpawnExplosion",
      "InvisibleExplosion",
      "InaudibleExplosion",
      "ExplosionBlacklist",
      "ExplosionLimiter",
      "SpawnParticle",
      "ParticleWhitelist",
      "AttachedParticle",
      "ParticleScale",
    ],
  },
  {
    title: "Special / Beta",
    items: [
      "SilentAim", "SilentAimV2", "Magneto", "AntiAttachVehicles", "Anti-Invincible V2",
      "SpawnVehicleAI", "SpawnPedAI", "SuspiciousDropReason", "AntiPlayerCrasher", "ChatCrashPayload",
      "StateBagCrashPayload", "ForcedAnimationBlock",
    ],
  },
] as const;

export const BETA_DETECTION_TYPES = new Set<string>([
  "AntiDevTools",
  "SilentAim",
  "SilentAimV2",
  "Magneto",
  "AntiAttachVehicles",
  "Anti-Invincible V2",
  "AntiPlayerCrasher",
  "StateBagCrashPayload",
]);

export const DEFAULT_LICENSE_CONFIGURATION: Readonly<LicenseConfiguration> = Object.freeze({
  Teleport: false,
  // The legacy NoClip family still contains artifact-sensitive client contradictions. Keep it
  // disabled until the full movement/streaming/ragdoll FXServer matrix has passed.
  NoClip: false,
  SpeedHack: false,
  Invisible: false,
  GiveWeapon: false,
  InfiniteAmmo: false,
  AimBot: false,
  ExplosiveBullets: false,
  SpawnVehicle: false,
  SpawnPed: false,
  SpawnObject: false,
  SpawnExplosion: false,
  InvisibleExplosion: false,
  SpawnParticle: false,
  AttachedParticle: false,
  SilentAim: false,
  SilentAimV2: false,
  Magneto: false,
  "Anti-Invincible V2": false,
  AntiDevTools: false,
  AntiLuaMenu: false,
  AntiFreeCam: false,
  AntiInternalCheatV1: false,
  AntiInternalCheatV3: false,
  AntiInternalCheatV4: false,
  AntiNoRagdoll: false,
  AntiSpectate: false,
  AntiSuperJump: false,
  AntiInfiniteStamina: false,
  AntiPedModelChange: false,
  AntiChangeOutfit: false,
  AntiNightVisions: false,
  AntiAFKBypass: false,
  AntiInputBox: false,
  AntiSoloSession: false,
  AntiInfiniteRefill: false,
  AntiOverrideHealthStats: false,
  AntiInvincible: false,
  AntiNoCombatDamages: false,
  AntiResourceStop: false,
  AntiResourceInjection: false,
  AntiResourceHijack: false,
  AntiMonitorInjection: false,
  AntiCodeInjection: false,
  AntiRemoteSpawn: false,
  AntiRemoteKill: false,
  AntiVehicleExplode: false,
  AntiTxAdminSpoof: false,
  AntiStateBagCrash: false,
  AntiRemoteVehicleControl: false,
  AntiVehicleTelekinesis: false,
  AntiVehicleHijack: false,
  RestoreHijackedVehicles: false,
  AntiPedClipping: false,
  AntiTaskSpam: false,
  AntiSelfRevive: false,
  AntiRemoteDetonation: false,
  AntiFrameworkSpawnAbuse: false,
  AntiBlinkTeleport: false,
  AntiReplicatedFastRun: false,
  AntiReplicatedInvisible: false,
  AntiAttachToPlayer: false,
  AntiWeaponSpoof: false,
  AntiEventBlock: false,
  AntiNativeHookSpoof: false,
  AntiExecutorApi: false,
  AntiThreadInjection: false,
  AntiLoadInjection: false,
  AntiClearTasks: false,
  AntiBurnPlayer: false,
  AntiReplicatedPlayerFlags: false,
  AntiReplicatedFreeCam: false,
  AntiLongRangeHits: false,
  AntiRemoteExplosions: false,
  AntiReplicatedVehicleGodmode: false,
  AntiTelemetrySpoof: false,
  AntiSkipStateSpoof: false,
  AntiVehicleStateSpoof: false,
  AntiDeathStateSpoof: false,
  AntiSwimStateSpoof: false,
  AntiModelStateSpoof: false,
  AntiAttachStateSpoof: false,
  AntiNativeSpoof: false,
  AntiVoiceExploits: false,
  AntiWeaponSpawner: false,
  AntiRemoveWeapons: false,
  AntiSpoofedBullets: false,
  AntiKill: false,
  AntiIllegalHits: false,
  AntiAimlessHits: false,
  AntiWallHits: false,
  WeaponBlacklist: false,
  AntiWeaponComponentModifier: false,
  AntiWeaponDamagesModifier: false,
  AntiAmmoCheating: false,
  AntiNoReload: false,
  AntiSuperPunch: false,
  AntiHitboxModifier: false,
  AntiNoRecoil: false,
  ProjectileWhitelist: false,
  ProjectileLimiter: false,
  AntiSpawnIsolatedVehicles: false,
  VehicleBlacklist: false,
  VehicleWhitelist: false,
  VehicleLimiter: false,
  AntiThrowVehicles: false,
  AntiTeleportInVehicle: false,
  AntiVehicleModifications: false,
  AntiVehiclePlateChanger: false,
  AntiVehicleRepair: false,
  AntiVehicleGodmode: false,
  AntiVehicleFuel: false,
  AntiVehicleParachute: false,
  AntiBulletproofTires: false,
  AntiRainbowVehicle: false,
  AntiAmmoGive: false,
  ForcedAnimationBlock: false,
  PedBlacklist: false,
  PedWhitelist: false,
  PedLimiter: false,
  ObjectBlacklist: false,
  ObjectWhitelist: false,
  ObjectLimiter: false,
  AntiPickupSpawn: false,
  AntiNetEventAbuse: false,
  AntiPedTaskHijack: false,
  AntiForeignNetEvents: false,
  AntiRequestControl: false,
  AntiSoundExploits: false,
  AntiRagdollExploit: false,
  AntiBombVehicles: false,
  InaudibleExplosion: false,
  ExplosionBlacklist: false,
  ExplosionLimiter: false,
  ParticleWhitelist: false,
  ParticleScale: false,
  AntiAttachVehicles: false,
  SpawnVehicleAI: false,
  SpawnPedAI: false,
  SuspiciousDropReason: false,
  AntiPlayerCrasher: false,
  ChatCrashPayload: false,
  StateBagCrashPayload: false,
});

/** Detections that have not run on a live server yet. The configuration page shows them with a Beta badge. */
export const UNVERIFIED_DETECTIONS: readonly string[] = [
  "AntiReplicatedPlayerFlags", "AntiReplicatedFreeCam", "AntiLongRangeHits", "AntiRemoteExplosions",
  "AntiReplicatedVehicleGodmode", "AntiTelemetrySpoof", "AntiSkipStateSpoof", "AntiVehicleStateSpoof",
  "AntiDeathStateSpoof", "AntiSwimStateSpoof", "AntiModelStateSpoof", "AntiAttachStateSpoof",
  "AntiNativeSpoof", "AntiPedTaskHijack", "AntiForeignNetEvents", "AntiRemoteSpawn", "AntiRemoteKill",
  "AntiMonitorInjection", "AntiCodeInjection", "AntiTxAdminSpoof", "AntiStateBagCrash",
  "AntiRemoteVehicleControl", "AntiVehicleTelekinesis", "AntiVehicleHijack", "RestoreHijackedVehicles", "AntiPedClipping", "AntiTaskSpam", "AntiSelfRevive", "AntiRemoteDetonation", "AntiFrameworkSpawnAbuse",
  "AntiBlinkTeleport", "AntiReplicatedFastRun", "AntiReplicatedInvisible", "AntiAttachToPlayer", "AntiWeaponSpoof",
  "AntiEventBlock", "AntiExecutorApi", "AntiThreadInjection", "AntiNativeHookSpoof",
  "AntiIllegalHits", "AntiAimlessHits", "AntiWallHits",
  "AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4", "AntiChangeOutfit",
  "AntiResourceHijack", "AntiVehicleExplode", "AntiNoCombatDamages", "AntiNoRecoil", "AntiLoadInjection", "SilentAimV2",
];

/** Client-created entities never carry server provenance: an installed hook mints an entity intent
 * only for server-side creation (CreateVehicleServerSetter, txAdmin). A framework that spawns
 * vehicles, props or peds on the client (ESX.Game.SpawnVehicle, the default) is therefore cancelled
 * and banned by these three on every spawn. Live evidence 2026-10-03: five bans and a garage that did
 * not work on a client-spawn server. A server that spawns everything server-side can switch them on. */
export const CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS: readonly string[] = [
  "SpawnVehicle",
  "SpawnObject",
  "SpawnPed",
];

/** Beta detections that have not run on a test server yet: off for a new license too (Regel Nr. 2), until the
 * owner has tested them and removes them from this list. */
export const UNTESTED_NEW_DETECTIONS: readonly string[] = ["AntiLoadInjection", "SilentAimV2"];

/** Every other detection, Beta included, starts on for a new license (owner decision 2026-10-21). */
export const NEW_LICENSE_DISABLED_DETECTIONS: readonly string[] = [
  ...CLIENT_SPAWN_INCOMPATIBLE_DETECTIONS,
  ...UNTESTED_NEW_DETECTIONS,
];

/** Written once when a license is created (redeem, payment) and by the dashboard's reset. It is
 * never used to fill missing keys: existing licenses fall back to DEFAULT_LICENSE_CONFIGURATION,
 * which stays all-off, so changing this never switches anything on for a running customer. */
export const NEW_LICENSE_CONFIGURATION: Readonly<LicenseConfiguration> = Object.freeze(
  disableLegacyDetectionsWithEmptyLists(
    Object.fromEntries(
      Object.keys(DEFAULT_LICENSE_CONFIGURATION).map((key) => [key, !NEW_LICENSE_DISABLED_DETECTIONS.includes(key)]),
    ),
    DEFAULT_LEGACY_DETECTION_POLICY,
  ).configuration as LicenseConfiguration,
);

/** Non-detection server settings edited from the Configuration tab. These are deliberately
 * separate from LicenseConfiguration: the FiveM client accepts boolean detection toggles only,
 * while webhook URLs, limits, prefixes and lists must never enter that init payload. */
// BypassGroup[] joins this union because the stored settings blob carries the panel-managed
// exemption groups alongside the flat settings. It is the one structured value here; everything
// else stayed primitive on purpose, and this is the exception rather than an invitation.
export type LicenseSettingValue =
  | boolean | number | string | string[] | LegacyDetectionPolicy | BypassGroup[] | null;
export type LicenseSettings = Record<string, LicenseSettingValue>;

/** Settings that hold a customer Discord webhook URL. */
export const LICENSE_WEBHOOK_SETTING_KEYS = [
  "MainWebhook",
  "EntitiesWebhook",
  "ExplosionsWebhook",
  "WeaponsWebhook",
  "UnbansWebhook",
  "ConnectionsWebhook",
  "CommunityLogsWebhook",
] as const;

/** What a dashboard viewer without owner rights is shown in place of a stored webhook URL. */
export const WEBHOOK_MASKED_VALUE = "********";

/** Settings only the license owner and platform staff may read in full or change: the lists that
 * exempt players, scripts and events from detections, and everything that decides where a server's
 * logs and player data go. A delegated CONFIGURATION member sees and writes none of them. */
export const OWNER_ONLY_LICENSE_SETTING_KEYS = [
  "BypassGroups",
  "IgnoredScripts",
  "ClientLoaderBlacklist",
  ...LICENSE_WEBHOOK_SETTING_KEYS,
  "ShowIpAddress",
  "EnableDiscordLogs",
  "LogUnbansToDiscord",
  "LogConnectionsToDiscord",
  // Decides who may join at all, so a delegated CONFIGURATION member must not be able to lock the
  // owner's players out.
  "AllowedCountries",
  // Same reasoning as AllowedCountries, and the addresses are personal data.
  "BlockedIPs",
] as const;

/** Owner-only entries inside the LegacyDetectionPolicy object. */
export const OWNER_ONLY_LEGACY_POLICY_KEYS = ["IgnoredEvents", "IgnoredExecutionPatterns"] as const;

/** `License.banReason` written by the anti-crack paths (ingress-api `blacklistLicense`, which wraps
 * every reason, among them "ingress protocol violation: ..."). The customer is the subject of
 * such a report, so only staff may read why. */
export const ANTI_CRACK_BAN_REASON_PREFIXES = ["anti-crack:", "ingress protocol violation"] as const;
export const LICENSE_SUSPENDED_PUBLIC_REASON = "License suspended. Contact support.";

export function isAntiCrackBanReason(reason: string | null | undefined): boolean {
  if (typeof reason !== "string") return false;
  const normalized = reason.trimStart().toLowerCase();
  return ANTI_CRACK_BAN_REASON_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Validated, non-secret settings that the FXServer resource is allowed to receive. Webhook URLs
 * and Panel-only delivery flags deliberately stay out of this contract. Detection toggles remain
 * in `LicenseConfiguration`; this object only carries infrastructure and connection policy. */
/**
 * One panel-managed bypass group.
 *
 * This exists because the FXServer ACE it replaces could not be relied on. On the reporting
 * server, IsPrincipalAceAllowed answered `no` at runtime for `resource.Wails`/`command` - a grant
 * the resource itself had verified at boot, and without which it refuses to start at all. A grant
 * that is true at boot and false ten minutes later cannot carry an enforcement exemption, and no
 * amount of correctness inside Wails changes that.
 *
 * Membership is by exact identifier as FiveM reports it (`license:abc`, `discord:123`). An
 * optional list of ACE objects is still honoured for servers where that mechanism does work, but
 * nothing depends on it any more: leave it empty and the group is entirely panel-managed.
 *
 * Exemption is per detection on purpose. `allDetections` is the blunt instrument; a list lets an
 * admin exempt exactly NoClip for a session of map work without also turning off, say, aimbot
 * detection for the same person. Self-protection is never exemptible either way - tamper,
 * heartbeat, transport, policy integrity and anti-crack have no switch here and never will.
 */
export type BypassGroup = {
  /** Panel-only presentation choice: whether this entry was created as one player or as a named
   * group. Stored so the page reopens the way it was left, and stripped before the policy
   * snapshot - the resource treats both identically, so telling it which is which would be
   * noise on a wire that rejects anything it does not expect. */
  kind?: "player" | "group";
  /** Panel-only label. Never transported anywhere it could be mistaken for an identity. */
  name: string;
  /** Off keeps the group and its membership but exempts nobody - the reversible way to test. */
  enabled: boolean;
  /** Exact identifier strings, e.g. `license:abc123`. Matched case-insensitively. */
  identifiers: string[];
  /** Optional FXServer ACE objects; a player passing IsPlayerAceAllowed for one is a member. */
  aceObjects: string[];
  /** Detection types this group is exempt from when `allDetections` is false. */
  detections: string[];
  /** Exempt from every gameplay detection. Self-protection paths are unaffected. */
  allDetections: boolean;
};

/** Bounds for one license's bypass configuration. Generous enough for real staff lists, small
 * enough that a malformed or hostile settings blob cannot turn the policy snapshot into a
 * denial-of-service against the resource that has to parse it every heartbeat. `nameLength` and
 * `entryLength` are UTF-8 bytes, the unit server.lua counts in. */
export const BYPASS_GROUP_LIMITS = Object.freeze({
  groups: 32,
  identifiersPerGroup: 512,
  aceObjectsPerGroup: 16,
  detectionsPerGroup: 128,
  nameLength: 64,
  entryLength: 128,
});

export type RuntimeLicenseSettings = {
  EnableBans: boolean;
  /** Teleport strikes within the existing eight-second window. Absent means two. */
  TeleportDetectionThreshold?: number;
  WailsConnectionLogs?: boolean;
  /** Shows the floating "banned by Wails" hologram to nearby players when a ban lands. Absent means
   * shown, which is how every shipped resource behaves. Only ever sent as `false`, and only to
   * resources from BAN_HOLOGRAM_SETTING_MIN_VERSION on: no older resource recognizes the key, and
   * an unknown runtime key takes the whole auth response down (see the Vier-Stellen-Vertrag in
   * AGENTS.md). */
  BanHologram?: boolean;
  /** Beta, off by default. Hides other players from the local client while they are not in view.
   * Opposite polarity of BanHologram: only an explicit `true` goes on the wire, and only to
   * resources from ANTI_ESP_SETTING_MIN_VERSION on, so no older resource ever sees the key (an
   * unknown runtime key takes the whole auth response down, see the Vier-Stellen-Vertrag in
   * AGENTS.md). Absence reads as "off" to every version. */
  AntiESP?: boolean;
  BanDuration: number;
  BanIpAddress: boolean;
  BanMessage: string;
  LogConnectionsToConsole: boolean;
  LogOnConnect: boolean;
  LogOnDisconnect: boolean;
  AntiVPN: boolean;
  AntiXSSInjections: boolean;
  AntiConnectionDupe: boolean;
  /** Blocks the connection if the account's Steam identifier has an active VAC ban (checked via
   * Steam's public GetPlayerBans API from ingress-api, never from the distributed resource itself -
   * the Steam Web API key must not ship inside every customer's FXServer). No-op when the connecting
   * client has no `steam:` identifier at all (direct Rockstar launcher, Epic, etc.) - absence of
   * Steam is not evidence of anything.
   * Omitted entirely when false, same reasoning and mechanism as BypassGroups below: no
   * currently-installed resource recognizes this key at all (it shipped after every fleet
   * install), so sending `AntiSteamBan: false` to one would still close its protection gate with
   * malformed_authenticated_configuration. Absence reads as "disabled" to every version. */
  AntiSteamBan?: boolean;
  /** Blocks the connection if the `discord:` identifier's account-creation timestamp (decoded from
   * the Discord snowflake, pure arithmetic, no API call) is within the last 24h. A weak signal alone
   * - kept as a soft, tunable threshold rather than anything stronger. No-op with no `discord:`
   * identifier present.
   * Omitted entirely when false - see AntiSteamBan above, same reasoning. */
  AntiNewDiscordAccount?: boolean;
  RequireDiscord: boolean;
  RequireAlphanumericName: boolean;
  EnableAntiBackdoors: boolean;
  StopServerWhenDetected: boolean;
  AutoClientLoader: boolean;
  /** Staff diagnostics. Turns the resource's verbose console output on for this license. Only a
   * Wails platform admin may change it, not the license owner; it is deliberately part of the
   * authenticated policy snapshot rather than a convar, so it cannot be flipped from server.cfg. */
  DevMode: boolean;
  /** Whether the resource may pull and activate a newer signed bundle at boot. Off means the
   * server keeps the deployed build until someone updates it by hand. Platform-admin-only for the
   * same reason as DevMode: a customer must not be able to hold their server back from updates. */
  AutoUpdate: boolean;
  CommandPrefix: string;
  IgnoredScripts: string[];
  /** Resources the owner excluded from Auto Clientloader. Empty means every eligible resource is
   * converted; structural exclusions (monitor, the Cfx bootstrap chain, resources with their own
   * clientloader metadata) apply regardless and are not listed here. */
  ClientLoaderBlacklist: string[];
  /** Panel-managed gameplay-detection exemptions. Replaces the hardcoded Wails.Bypass ACE, which
   * could not be relied on - see BypassGroup. Empty means nobody is exempt. */
  /** Omitted entirely when empty, which is not cosmetic. validateRuntimeSettings in the resource
   * rejects unknown keys by discarding the WHOLE policy snapshot, so sending `BypassGroups: []`
   * to an installation that predates this field would put it on the
   * policy_schema_upgrade_required path - and with AutoUpdate off, a supported setting, it stays
   * there until someone updates by hand. An empty list and an absent key mean the same thing to
   * every reader, so absence is the safe way to say it. */
  BypassGroups?: BypassGroup[];
  /** Customer policy, off while empty: when set, only players whose connecting IP resolves to one of
   * these ISO 3166-1 alpha-2 countries may join. A player whose country cannot be determined is let
   * in, and a Bypass group exempts its members. Omitted entirely when empty and for resources older
   * than ALLOWED_COUNTRIES_SETTING_MIN_VERSION, for the same reason as BypassGroups: an unknown
   * runtime key takes the whole auth response down (see the Vier-Stellen-Vertrag in AGENTS.md). */
  AllowedCountries?: string[];
  /** Customer policy, off while empty: a player whose connecting IPv4 address is on this list cannot
   * join, and a Bypass group exempts its members. Omitted entirely when empty and for resources older
   * than BLOCKED_IPS_SETTING_MIN_VERSION, for the same reason as AllowedCountries: an unknown runtime
   * key takes the whole auth response down (see the Vier-Stellen-Vertrag in AGENTS.md). */
  BlockedIPs?: string[];
};

/** One indivisible, versioned runtime-policy snapshot. Partial updates are deliberately not part
 * of this contract: a reconnect, delayed Redis notification, or reconciliation request always
 * yields all three policy components from the same committed License row. */
export type LicensePolicySnapshot = {
  policyRevision: number;
  configuration: LicenseConfiguration;
  runtimeSettings: RuntimeLicenseSettings;
  gameplayProofEnabled: boolean;
  legacyDetectionPolicy: LegacyDetectionPolicy;
};

export const RUNTIME_LICENSE_SETTINGS_DEFAULTS: Readonly<RuntimeLicenseSettings> = Object.freeze({
  EnableBans: true,
  WailsConnectionLogs: true,
  BanDuration: 0,
  BanIpAddress: false,
  BanMessage: "You have been banned from this server.",
  LogConnectionsToConsole: true,
  LogOnConnect: true,
  LogOnDisconnect: true,
  AntiVPN: true,
  AntiXSSInjections: true,
  AntiConnectionDupe: true,
  RequireDiscord: false,
  RequireAlphanumericName: false,
  EnableAntiBackdoors: true,
  StopServerWhenDetected: false,
  AutoClientLoader: false,
  DevMode: false,
  AutoUpdate: true,
  CommandPrefix: "!",
  IgnoredScripts: [],
  ClientLoaderBlacklist: [],
});

/** Bounded, order-preserving normalisation of one license's bypass groups. Everything here is
 * clamped rather than rejected: this runs on the auth/hot-update path, and a single malformed
 * group must not cost a server its entire policy snapshot. A group that ends up with no members
 * or no exempted detection is kept - it is visible in the panel and exempts nobody, which is
 * exactly what an operator who half-filled a form should see. */
function toBypassGroups(value: unknown): BypassGroup[] {
  if (!Array.isArray(value)) return [];
  const strings = (input: unknown, max: number): string[] => {
    if (!Array.isArray(input)) return [];
    const seen = new Set<string>();
    for (const entry of input) {
      if (typeof entry !== "string") continue;
      const bounded = entry.trim();
      if (bounded && fitsUtf8Bytes(bounded, BYPASS_GROUP_LIMITS.entryLength)) seen.add(bounded);
      if (seen.size >= max) break;
    }
    return [...seen];
  };
  const groups: BypassGroup[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const group = entry as Record<string, unknown>;
    groups.push({
      name: typeof group.name === "string"
        ? truncateUtf8Bytes(group.name.trim(), BYPASS_GROUP_LIMITS.nameLength).trim() || "Unnamed group"
        : "Unnamed group",
      enabled: group.enabled === true,
      identifiers: strings(group.identifiers, BYPASS_GROUP_LIMITS.identifiersPerGroup),
      aceObjects: strings(group.aceObjects, BYPASS_GROUP_LIMITS.aceObjectsPerGroup),
      detections: strings(group.detections, BYPASS_GROUP_LIMITS.detectionsPerGroup),
      allDetections: group.allDetections === true,
    });
    if (groups.length >= BYPASS_GROUP_LIMITS.groups) break;
  }
  return groups;
}

/** Converts untrusted Prisma JSON into the bounded runtime contract. This is the only path used
 * by auth and hot updates, so adding a Panel setting never accidentally exposes a webhook URL or
 * another secret to the customer-controlled FXServer process. */
export function toRuntimeLicenseSettings(settings: unknown): RuntimeLicenseSettings {
  const input =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? settings as Record<string, unknown>
      : {};
  const result = { ...RUNTIME_LICENSE_SETTINGS_DEFAULTS } as Record<string, unknown>;
  if (Number.isInteger(input.TeleportDetectionThreshold)
    && Number(input.TeleportDetectionThreshold) >= 1
    && Number(input.TeleportDetectionThreshold) <= 5) {
    result.TeleportDetectionThreshold = input.TeleportDetectionThreshold;
  }
  // Ahead of the primitive loop below: that loop's Array branch coerces every element to a
  // string, which would flatten these objects into nothing.
  //
  // Deleted rather than set to [] when empty, so an older resource never sees a key it would
  // reject - see the field's own comment. Every reader treats absence as "no groups".
  const bypassGroups = toBypassGroups(input.BypassGroups);
  if (bypassGroups.length > 0) {
    result.BypassGroups = bypassGroups;
  } else {
    delete result.BypassGroups;
  }

  // Same reasoning and mechanism as BypassGroups above: no currently-installed resource
  // recognizes these two key names, so they are deleted rather than sent as `false` - every
  // reader, old or new, treats absence as disabled. Only set once a license actually enables one.
  if (input.AntiSteamBan === true) {
    result.AntiSteamBan = true;
  } else {
    delete result.AntiSteamBan;
  }
  if (input.AntiNewDiscordAccount === true) {
    result.AntiNewDiscordAccount = true;
  } else {
    delete result.AntiNewDiscordAccount;
  }
  // The opposite polarity of the two above: the feature is on unless switched off, so only the
  // explicit `false` goes on the wire and absence reads as "shown" to every version.
  if (input.BanHologram === false) {
    result.BanHologram = false;
  } else {
    delete result.BanHologram;
  }
  // Same polarity as AntiSteamBan: off unless a license enables it, so only `true` is sent.
  if (input.AntiESP === true) {
    result.AntiESP = true;
  } else {
    delete result.AntiESP;
  }
  // Like BypassGroups: an empty list is the same as an absent key to every reader, so absence is
  // the safe way to say it.
  const allowedCountries = toAllowedCountries(input.AllowedCountries);
  if (allowedCountries.length > 0) {
    result.AllowedCountries = allowedCountries;
  } else {
    delete result.AllowedCountries;
  }
  const blockedIps = toBlockedIps(input.BlockedIPs);
  if (blockedIps.length > 0) {
    result.BlockedIPs = blockedIps;
  } else {
    delete result.BlockedIPs;
  }

  for (const [key, defaultValue] of Object.entries(RUNTIME_LICENSE_SETTINGS_DEFAULTS)) {
    if (key === "BypassGroups") continue;
    const value = input[key];
    if (typeof defaultValue === "boolean") {
      if (typeof value === "boolean") result[key] = value;
      continue;
    }
    if (typeof defaultValue === "number") {
      if (typeof value === "number" && Number.isFinite(value)) {
        result[key] = Math.min(36_500, Math.max(0, Math.trunc(value)));
      }
      continue;
    }
    if (typeof defaultValue === "string") {
      if (typeof value !== "string") continue;
      const maxBytes = key === "BanMessage"
        ? RUNTIME_SETTING_WIRE_LIMITS.banMessageBytes
        : RUNTIME_SETTING_WIRE_LIMITS.commandPrefixBytes;
      const bounded = truncateUtf8Bytes(value.trim(), maxBytes).trim();
      if (bounded) result[key] = bounded;
      continue;
    }
    if (Array.isArray(defaultValue) && Array.isArray(value)) {
      result[key] = value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry && fitsUtf8Bytes(entry, RUNTIME_SETTING_WIRE_LIMITS.scriptEntryBytes))
        .slice(0, RUNTIME_SETTING_WIRE_LIMITS.scriptEntries);
    }
  }

  return result as RuntimeLicenseSettings;
}

/** Resources up to 0.3.71 reject a policy with more than this many detection keys, and they reject
 * it by failing auth outright (ingress.js, server.lua, client.lua); self-heal does not recover it.
 * Every key that took the catalog past it is listed below and only reaches resources from
 * WIDE_CONFIGURATION_MIN_VERSION on, which accept 1024. A new detection key goes into this list. */
export const LEGACY_CONFIGURATION_KEY_LIMIT = 128;
export const WIDE_CONFIGURATION_MIN_VERSION = "0.3.72";

/** First resource release whose ingress.js and server.lua accept `BanHologram`. Must be at least the
 * version this change is actually published as: set too low, a resource that predates the key gets it
 * on the wire and fails auth; set too high, the switch just has no effect until that version. */
export const BAN_HOLOGRAM_SETTING_MIN_VERSION = "0.4.26";

/** First resource release whose ingress.js, server.lua and client.lua accept `AntiESP`. Same rules
 * as BAN_HOLOGRAM_SETTING_MIN_VERSION: at least the version this change is actually published as,
 * and the resource goes out before the Panel (Regel Nr. 4 in AGENTS.md). */
export const ANTI_ESP_SETTING_MIN_VERSION = "0.4.27";
export const CONFIGURATION_KEYS_SINCE_WIDE_POLICY: readonly string[] = ["AntiNativeHookSpoof", "AntiVehicleTelekinesis", "AntiTaskSpam", "AntiSelfRevive", "AntiIllegalHits", "AntiAimlessHits", "AntiWallHits", "AntiVehicleHijack", "RestoreHijackedVehicles", "AntiPedClipping", "AntiInternalCheatV1", "AntiInternalCheatV3", "AntiInternalCheatV4", "AntiChangeOutfit", "AntiResourceHijack", "AntiVehicleExplode", "AntiLoadInjection", "SilentAimV2"];

/** Canonical serializer shared by Panel writes and ingress reads. Prisma's `Int` is JSON-safe,
 * but retain explicit runtime guards so a rolling deployment or malformed test fixture cannot
 * silently emit revision zero and make a newer client policy appear current. */
export function toLicensePolicySnapshot(license: {
  policyRevision: number;
  configuration: unknown;
  settings: unknown;
  gameplayProofEnabled: boolean;
}, clientVersion?: string): LicensePolicySnapshot {
  if (!Number.isSafeInteger(license.policyRevision) || license.policyRevision < 1) {
    throw new TypeError("invalid_policy_revision");
  }
  if (typeof license.gameplayProofEnabled !== "boolean") {
    throw new TypeError("invalid_gameplay_proof_policy");
  }
  if (
    !license.configuration
    || typeof license.configuration !== "object"
    || Array.isArray(license.configuration)
    || Object.values(license.configuration).some((value) => typeof value !== "boolean")
  ) {
    throw new TypeError("invalid_license_configuration");
  }

  const storedConfiguration = license.configuration as LicenseConfiguration;
  const configuration = Object.fromEntries(
    Object.entries(storedConfiguration).filter(([key]) =>
      Object.prototype.hasOwnProperty.call(DEFAULT_LICENSE_CONFIGURATION, key)
    )
  ) as LicenseConfiguration;
  if (!clientVersion || compareWailsVersions(clientVersion, WIDE_CONFIGURATION_MIN_VERSION) < 0) {
    for (const key of CONFIGURATION_KEYS_SINCE_WIDE_POLICY) {
      delete (configuration as Record<string, boolean>)[key];
    }
  }

  const runtimeSettings = toRuntimeLicenseSettings(license.settings);
  // Older resources reject unknown runtime keys before Lua receives the policy. The version
  // comes from the authenticated connection, not potentially stale ServerInfo telemetry.
  if (!clientVersion || compareWailsVersions(clientVersion, "0.2.47") < 0) {
    delete runtimeSettings.TeleportDetectionThreshold;
  }
  if (!clientVersion || compareWailsVersions(clientVersion, BAN_HOLOGRAM_SETTING_MIN_VERSION) < 0) {
    delete runtimeSettings.BanHologram;
  }
  if (!clientVersion || compareWailsVersions(clientVersion, ANTI_ESP_SETTING_MIN_VERSION) < 0) {
    delete runtimeSettings.AntiESP;
  }
  if (!clientVersion || compareWailsVersions(clientVersion, ALLOWED_COUNTRIES_SETTING_MIN_VERSION) < 0) {
    delete runtimeSettings.AllowedCountries;
  }
  if (!clientVersion || compareWailsVersions(clientVersion, BLOCKED_IPS_SETTING_MIN_VERSION) < 0) {
    delete runtimeSettings.BlockedIPs;
  }
  const legacyDetectionPolicy = toLegacyDetectionPolicy(license.settings);
  if (!clientVersion || compareWailsVersions(clientVersion, "0.2.49") < 0) {
    delete runtimeSettings.WailsConnectionLogs;
    delete (legacyDetectionPolicy as Partial<LegacyDetectionPolicy>).FreeCamWhitelist;
  }
  if (!clientVersion || compareWailsVersions(clientVersion, "0.2.48") < 0) {
    delete (legacyDetectionPolicy as Partial<LegacyDetectionPolicy>).LuaMenuWhitelist;
    delete (legacyDetectionPolicy as Partial<LegacyDetectionPolicy>).VehicleSpeedToleranceKmh;
  }

  // The resource rejects a snapshot whose list-dependent toggle is on with an empty list.
  const repaired = disableLegacyDetectionsWithEmptyLists(configuration, legacyDetectionPolicy);

  return {
    policyRevision: license.policyRevision,
    configuration: repaired.configuration as LicenseConfiguration,
    runtimeSettings,
    gameplayProofEnabled: license.gameplayProofEnabled,
    legacyDetectionPolicy,
  };
}

// ---------------------------------------------------------------------------
// Ingress-API payloads (contract for the future FiveM client, Wails/)
// ---------------------------------------------------------------------------

export type IngressAuthRequest = {
  version: string;
};

export type IngressAuthResponse = {
  serverName: string;
  configuration: LicenseConfiguration;
  runtimeSettings: RuntimeLicenseSettings;
  gameplayProofEnabled: boolean;
  legacyDetectionPolicy: LegacyDetectionPolicy;
  policyRevision: number;
  latestVersion: string;
};

export type IngressHeartbeatRequest = {
  isOnline: boolean;
  playerCount: number;
  maxSlots: number;
  version: string;
};

export type IngressPlayerUpsert = {
  playerLicense: string;
  playerName: string;
  identifiers: Identifier[];
  /** @deprecated Accepted only for rolling compatibility; playtime is derived from sessions. */
  playTimeMinutes?: number;
};

export type IngressBanReport = {
  playerLicense: string;
  playerName: string;
  identifiers: Identifier[];
  banIdentifiers?: Identifier[];
  reason: string;
  detectionType: string;
  evidenceUrl?: string;
  ruleVersion?: string;
  evidenceHash?: string;
  expiresAtUnix?: number;
};

export type IngressLogEntry = {
  severity: ServerLogSeverity;
  category: string;
  message: string;
  playerName?: string;
};

export type IngressPlayerStateBatch = {
  players: LivePlayerState[];
};

/** `healthReport` ingress message — the FiveM anticheat's own version + an OPEN map of named
 *  self-check results (e.g. invoker/anti-tamper checks, see Wails/CLAUDE.md). `checks` is
 *  intentionally untyped beyond string->boolean: the client extends it over time, this contract
 *  never hardcodes specific check names. See apps/ingress-api/src/handlers.ts's
 *  handleHealthReport. */
export type ServerHealthReport = {
  version: string;
  checks: Record<string, boolean>;
  securityCoverage?: InstallerSecurityCoverage | null;
};

/** Per-license health snapshot for a future admin aggregate ("how many servers on latest
 *  version / passed all checks") — `onLatest`/`allPassed` are computed Panel-side (not stored),
 *  from `version`/`checks` compared against the latest uploaded Version and an all-true scan of
 *  `checks` respectively. Not wired up to any route/UI yet. */
export type ServerHealthStatus = {
  licenseId: string;
  version: string;
  checks: Record<string, boolean>;
  onLatest: boolean;
  allPassed: boolean;
};

/** One client-reported native value change (or a server/client OneSync cross-check mismatch) from
 *  the Wails-staff-only native value watcher diagnostic — see apps/server/src/routes/admin.ts's
 *  native-watch toggle (admin-only, not a licensee-facing feature) and
 *  apps/ingress-api/src/handlers.ts's handleNativeWatch. `mismatch: true` flags a disagreement
 *  between the client's self-reported value and the server's own OneSync-read truth (a real
 *  anti-cheat signal — a lying/hooked native — but this feature only logs it, never bans). */
export type NativeWatchChange = {
  native: string;
  from?: boolean | number | string | null;
  to: boolean | number | string;
  mismatch?: boolean;
  mismatchDurationMs?: number;
};

// ---------------------------------------------------------------------------
// Realtime event envelope (license:{id}:events channel, apps/ingress-api + apps/server)
// ---------------------------------------------------------------------------

/**
 * FiveM -> browser leg of WebRTC signaling. `answer`/`candidate` are typed `unknown` here
 * rather than as the precise DOM types (RTCSessionDescriptionInit/RTCIceCandidateInit) — this
 * package has no "DOM" in its consuming apps' tsconfig `lib` (apps/ingress-api, apps/server run
 * Node-only), and this file is type-checked as part of each consumer's program, not compiled
 * standalone. The web consumer (apps/web/lib/webrtc/use-stream-viewer.ts) narrows to the precise
 * DOM types where it actually calls setRemoteDescription/addIceCandidate.
 */
export type WebrtcSignalEvent =
  | { type: "webrtc:answer"; data: { streamId: string; answer: unknown } }
  | { type: "webrtc:ice_candidate"; data: { streamId: string; candidate: unknown } }
  | { type: "webrtc:stream_started"; data: { streamId: string } }
  | { type: "webrtc:stream_stopped"; data: { streamId: string; reason?: string } }
  | { type: "webrtc:stream_error"; data: { streamId: string; error: string } }
  | {
      type: "webrtc:heartbeat_liveness_probe_request";
      data: {
        playerId: number;
        playerLicense: string;
        connectionEpoch: number;
        resourceBootId: string;
        probeId: string;
      };
    };

/** Every message published on `license:{id}:events` — the unified envelope is always
 *  `{ type, data }`, see publishLicenseEvent in apps/ingress-api/src/realtime.ts and
 *  apps/server/src/realtime/hub.ts. */
export type LicenseEvent =
  | { type: "ban:created"; data: { ban: Ban } }
  | { type: "ban:deleted"; data: { banId: string } }
  | { type: "log:created"; data: { log: ServerLog } }
  | { type: "players:live"; data: { players: LivePlayerState[] } }
  | WebrtcSignalEvent;

// This workspace package intentionally runs straight from TypeScript under Node 24 (see the
// ingress/server Dockerfiles). Unlike tsc, Node's native TS loader does not remap a `.js`
// specifier back to a sibling `.ts` source file, so the runtime extension must be explicit.
export * from "./downstream-delivery.ts";

// --- Event route approvals -------------------------------------------------------------------
// The installer's static catalog only sees event names written as string literals. Names composed
// at runtime, and anything reached through require/load, stay invisible and force that resource
// into bounded compatibility adjudication. These routes travel in their own message rather than in
// LicensePolicySnapshot: the resource validates runtimeSettings fail-closed on unknown keys AND on
// key count, so an additive policy field would make every already-deployed resource reject the
// whole snapshot and close its protection gate.

export type EventRouteDirection = "OUTGOING" | "HANDLER" | "RPC_OUTGOING" | "RPC_HANDLER";

export const EVENT_ROUTE_DIRECTIONS: readonly EventRouteDirection[] = Object.freeze([
  "OUTGOING",
  "HANDLER",
  "RPC_OUTGOING",
  "RPC_HANDLER",
]);

/** One route the shared instrumentation saw a resource actually use. Evidence, never authority:
 * the hook runs inside that resource's own VM, so a compromised resource can propose a route.
 * Only an owner decision promotes one. */
export type ProposedEventRoute = {
  resource: string;
  runtime: "lua" | "js";
  direction: EventRouteDirection;
  eventName: string;
  /** Outgoing routes carry their callsite; handlers have none and send an empty string / 0. */
  sourceFile: string;
  sourceLine: number;
};

export type ApprovedEventRoute = ProposedEventRoute;

/** Answer to getEventRoutes. `revision` is License.eventRoutesRevision - separate from
 * policyRevision, and monotonic for the same reason: a stale answer must never reopen a route the
 * owner has since revoked. */
export type EventRoutesSnapshot = {
  revision: number;
  approved: ApprovedEventRoute[];
  /** Resources the owner switched to strict callsite enforcement, one at a time on purpose. */
  strictResources: string[];
};

export const EVENT_ROUTE_PROPOSAL_MAX_BATCH = 64;
export const EVENT_ROUTE_APPROVED_MAX = 4096;
export const EVENT_ROUTE_EVENT_NAME_MAX = 160;
export const EVENT_ROUTE_RESOURCE_NAME_MAX = 128;
export const EVENT_ROUTE_SOURCE_FILE_MAX = 256;


/**
 * Player screenshots (2026-10-21). While a staff browser has the Players page open, the Panel renews
 * a short lease; the resource then has each connected player's client capture one small JPEG every
 * SCREENSHOT_INTERVAL_MS and uploads it. Nothing is captured without a lease.
 */
export const SCREENSHOT_INTERVAL_MS = 10_000;
export const SCREENSHOT_LEASE_SECONDS = 45;
/** How long the latest screenshot of a connection stays fetchable. */
export const SCREENSHOT_MAX_AGE_MS = 90_000;
/** Largest JPEG a client may send, in bytes. The resource, ingress and Panel all enforce it. */
export const SCREENSHOT_MAX_JPEG_BYTES = 40 * 1024;
/** First resource release that understands the screenshot lease and sends screenshots. The Panel
 * only renews a lease for a server at or above it, because a resource without the push type would
 * just ignore it. The release that carries the resource side has to be this version or later
 * (Regel Nr. 4: resource first, Panel second). */
export const SCREENSHOT_MIN_VERSION = "0.4.51";

/** One fetchable screenshot, named by the connection it belongs to rather than by a player identifier. */
export type ScreenshotStamp = {
  serverId: number;
  connectionEpoch: number;
  resourceBootId: string;
  /** Unix milliseconds the Panel stored it. */
  at: number;
  bytes: number;
};

export function screenshotKey(stamp: Pick<ScreenshotStamp, "serverId" | "connectionEpoch" | "resourceBootId">): string {
  return `${stamp.serverId}:${stamp.connectionEpoch}:${stamp.resourceBootId}`;
}

export function supportsScreenshots(resourceVersion: string | null | undefined): boolean {
  return Boolean(resourceVersion) && compareWailsVersions(resourceVersion as string, SCREENSHOT_MIN_VERSION) >= 0;
}

export function supportsAllowedCountries(resourceVersion: string | null | undefined): boolean {
  return Boolean(resourceVersion)
    && compareWailsVersions(resourceVersion as string, ALLOWED_COUNTRIES_SETTING_MIN_VERSION) >= 0;
}

/** Base64 characters that can carry SCREENSHOT_MAX_JPEG_BYTES (every three bytes become four). */
export const SCREENSHOT_MAX_BASE64_CHARS = Math.ceil(SCREENSHOT_MAX_JPEG_BYTES / 3) * 4;
/** Redis lifetime of a stored screenshot; a little over SCREENSHOT_MAX_AGE_MS so a late read still finds it. */
export const SCREENSHOT_REDIS_TTL_SECONDS = 120;
/** One lease push per license per window, however many staff browsers renew at once. */
export const SCREENSHOT_LEASE_PUSH_COOLDOWN_SECONDS = 10;

// apps/server reads what apps/ingress-api writes; the two share no runtime code, so both build the
// Redis keys through these two functions instead of repeating the template.
/** Hash of every connection's latest stamp, field = server id. */
export function screenshotIndexKey(licenseId: string): string {
  return `license:${licenseId}:screenshots`;
}

/** The JPEG bytes of one connection's latest screenshot. Naming the connection in the key means a
 * reused FiveM server id can never be served the previous player's picture. */
export function screenshotImageKey(licenseId: string, stamp: Pick<ScreenshotStamp, "serverId" | "connectionEpoch" | "resourceBootId">): string {
  return `license:${licenseId}:screenshot:${screenshotKey(stamp)}`;
}

export function screenshotLeaseCooldownKey(licenseId: string): string {
  return `license:${licenseId}:screenshot-lease-push`;
}
