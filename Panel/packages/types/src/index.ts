export type IdentifierType = "STEAM" | "DISCORD" | "LICENSE" | "HWID" | "IP" | "XBL" | "LIVE";

export type Identifier = {
  type: IdentifierType;
  value: string;
};

export type LicenseType = "TRIAL" | "BASIC" | "PRO" | "BUSINESS" | "ENTERPRISE" | "LIFETIME";

export type License = {
  id: string;
  licenseKey: string;
  serverName: string;
  serverIp: string | null;
  bannerUrl: string | null;
  licenseType: LicenseType;
  expiresAt: string | null; // null = never expires (LIFETIME)
  isBanned: boolean;
  banReason: string | null;
  createdAt: string;
};

export type RedemptionKey = {
  id: string;
  code: string;
  licenseType: LicenseType;
  durationDays: number | null;
  redeemedAt: string | null;
  redeemedByUsername: string | null;
  createdAt: string;
};

export type ServerInfo = {
  licenseId: string;
  isOnline: boolean;
  playerCount: number;
  maxSlots: number;
  version: string;
  lastActiveAt: string;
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
  name: string;
  ping: number;
  health: number; // normalized 0-100
  armor: number;
  heading: number;
  position: { x: number; y: number; z: number };
  status: LivePlayerStatus;
};

export type Ban = {
  id: string;
  licenseId: string;
  playerId: string;
  playerName: string;
  reason: string;
  detectionType: string;
  evidenceUrl: string | null;
  bannedAt: string;
  expiresAt: string | null;
  bannedBy: string;
  identifiers: Identifier[];
};

export type ServerLogSeverity = "info" | "warning" | "detection" | "critical";

export type ServerLog = {
  id: string;
  licenseId: string;
  severity: ServerLogSeverity;
  category: string;
  message: string;
  playerName: string | null;
  createdAt: string;
};

export type Member = {
  id: string;
  licenseId: string;
  displayName: string;
  discordId: string | null;
  permissions: string[];
  addedAt: string;
};

export type TicketStatus = "OPEN" | "IN_PROGRESS" | "CLOSED";

export type TicketMessage = {
  id: string;
  ticketId: string;
  authorName: string;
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

export type ChatMessage = {
  id: string;
  authorName: string;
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

export type ServerMetricPoint = {
  timestamp: string;
  playerCount: number;
  banCount: number;
};

/** Detection toggles for one server, keyed by detection name (e.g. "Teleport", "NoClip"). */
export type LicenseConfiguration = Record<string, boolean>;

// ---------------------------------------------------------------------------
// Ingress-API payloads (contract for the future FiveM client, Wails/)
// ---------------------------------------------------------------------------

export type IngressAuthRequest = {
  version: string;
};

export type IngressAuthResponse = {
  serverName: string;
  configuration: LicenseConfiguration;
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
  playTimeMinutes: number;
};

export type IngressBanReport = {
  playerLicense: string;
  playerName: string;
  identifiers: Identifier[];
  reason: string;
  detectionType: string;
  evidenceUrl?: string;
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
