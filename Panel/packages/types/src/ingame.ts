// In-game admin panel. The Wails resource asks ingress-api for this data over its authenticated
// socket (`ingameQuery`); the Panel never talks to a player's game client directly.

/** Raw downstream hint: the admin list changed (or a fresh socket is ready), ask again. */
export const INGAME_REFRESH_PUSH_TYPE = "ingame:refresh";

/** Redis key apps/server keeps filled with short-lived TURN credentials for in-game streams. The
 * TURN secret itself stays in apps/server; ingress-api only hands out what is stored here. */
export const INGAME_TURN_KEY = "ingame:turn";
export const INGAME_TURN_TTL_SECONDS = 3600;
/** apps/server rewrites the key well before the stored credentials expire. */
export const INGAME_TURN_REFRESH_MS = 20 * 60_000;

export const INGAME_QUERY_KINDS = ["admins", "lookup", "history", "logs", "bans", "globe", "stats", "turn"] as const;
export type IngameQueryKind = (typeof INGAME_QUERY_KINDS)[number];

export const INGAME_MAX_ADMINS = 64;
export const INGAME_LOOKUP_QUERY_MIN = 2;
export const INGAME_LOOKUP_QUERY_MAX = 64;
export const INGAME_LOOKUP_LIMIT = 8;
export const INGAME_LOOKUP_IDENTIFIER_LIMIT = 24;
export const INGAME_HISTORY_LIMIT = 50;
export const INGAME_LOGS_LIMIT = 60;
export const INGAME_LOG_MESSAGE_MAX = 300;
export const INGAME_BANS_LIMIT = 50;
export const INGAME_BAN_REASON_MAX = 256;
export const INGAME_GLOBE_PLAYER_LIMIT = 400;
export const INGAME_STATS_DAYS = 30;

/** One person allowed to open the in-game panel. `bans` lets them ban and unban there, `reasons`
 * shows them ban reasons and detection log text (the Panel's admin tier). */
export type IngameAdmin = {
  discordId: string;
  name: string;
  /** User.image exactly as the Panel shows it, only when it is a Discord CDN avatar URL. */
  avatar: string | null;
  bans: boolean;
  reasons: boolean;
};

const INGAME_AVATAR_PATTERN =
  /^https:\/\/cdn\.discordapp\.com\/(?:avatars\/\d{15,21}\/[A-Za-z0-9_]{1,64}|embed\/avatars\/\d{1,2})\.(?:png|jpe?g|webp|gif)$/;

/** The in-game page may only load Discord's CDN (its CSP names that one host); anything else is dropped. */
export function ingameAvatar(value: unknown): string | null {
  return typeof value === "string" && value.length <= 200 && INGAME_AVATAR_PATTERN.test(value) ? value : null;
}

export type IngameLookupPlayer = {
  name: string;
  license: string;
  identifiers: { type: string; value: string }[];
  firstJoin: string;
  lastJoin: string;
  playTimeMinutes: number;
  bans: { detectionType: string; bannedAt: string; active: boolean }[];
  note: string | null;
};

export type IngameHistoryPlayer = {
  name: string;
  license: string;
  playTimeMinutes: number;
  firstJoin: string;
  lastJoin: string;
  banned: boolean;
};

export type IngameLog = {
  severity: string;
  category: string;
  message: string;
  playerName: string | null;
  at: string;
};

export type IngameBan = {
  id: string;
  playerName: string;
  playerLicense: string;
  detectionType: string;
  reason: string | null;
  bannedBy: string | null;
  bannedAt: string;
  expiresAt: string | null;
  evidence: boolean;
  identifiers: { type: string; value: string }[];
};

export type IngameGlobePlayer = {
  license: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
  vpn: boolean | null;
  joinedAt: number;
  recent: boolean;
  online: boolean;
  serverId?: number;
};

export type IngameStats = {
  knownPlayers: number;
  activeBans: number;
  bans24h: number;
  joins24h: number;
  /** One point per day, oldest first: the highest hourly player count of that day. */
  activity: { day: string; players: number; bans: number }[];
};

/** IP identifiers never leave the Panel for the in-game panel, whatever ShowIpAddress says: the menu
 * is shown on a game client, not behind a dashboard login. */
export function isIngameVisibleIdentifier(type: string): boolean {
  return type.toLowerCase() !== "ip";
}
