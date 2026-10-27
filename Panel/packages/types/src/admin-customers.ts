import type { License, ServerInfo } from "./index.ts";

/** Admin "Find customer": one search over accounts, Discord IDs, servers and IPs, plus a full profile. */

export const ADMIN_CUSTOMER_FILTERS = ["all", "online", "withserver", "expiring", "suspended", "noserver"] as const;
export type AdminCustomerFilter = (typeof ADMIN_CUSTOMER_FILTERS)[number];

export const ADMIN_CUSTOMER_EXPIRING_DAYS = 14;
export const ADMIN_CUSTOMER_QUERY_MAX_LENGTH = 100;
export const ADMIN_CUSTOMER_DEFAULT_LIMIT = 40;
export const ADMIN_CUSTOMER_MAX_LIMIT = 100;

export const ADMIN_CUSTOMER_MATCH_FIELDS = [
  "Discord ID",
  "Username",
  "Email",
  "Server name",
  "License key",
  "Server IP",
  "Customer IP",
] as const;
export type AdminCustomerMatchField = (typeof ADMIN_CUSTOMER_MATCH_FIELDS)[number];

export type AdminCustomerSummary = {
  id: string;
  username: string;
  email: string;
  image: string | null;
  discordId: string | null;
  isAdmin: boolean;
  isBanned: boolean;
  serverCount: number;
  suspendedServerCount: number;
  /** Which field the search text hit; null when no search text was given. */
  matchedBy: { field: AdminCustomerMatchField; value: string } | null;
};

export type AdminCustomerList = {
  customers: AdminCustomerSummary[];
  /** Customers matching search and filter, before the result limit is applied. */
  total: number;
  /** Always global, independent of search and filter. */
  stats: {
    customers: number;
    servers: number;
    serversOnline: number;
    /** Accounts that are suspended or own at least one suspended server. */
    suspended: number;
  };
};

export type AdminCustomerDiscordStatus = "ok" | "not_configured" | "guild_not_configured" | "not_in_guild" | "unavailable";

export type AdminCustomerDiscordRole = { id: string; name: string; color: string | null };
export type AdminCustomerDiscordBadge = { key: string; label: string };

export type AdminCustomerDiscord = {
  id: string;
  /** Read from the ID itself (a snowflake), so it needs no Discord request. */
  createdAt: string | null;
  /** `ok` means the bot found the member on our Discord; everything else explains why fields are empty. */
  status: AdminCustomerDiscordStatus;
  displayName: string | null;
  username: string | null;
  avatarUrl: string | null;
  bannerUrl: string | null;
  accentColor: string | null;
  badges: AdminCustomerDiscordBadge[];
  joinedGuildAt: string | null;
  boostingSince: string | null;
  roles: AdminCustomerDiscordRole[];
};

export type AdminCustomerServer = License & {
  serverInfo: ServerInfo | null;
  playerCount: number;
  banCount: number;
};

export type AdminCustomerActivity = {
  id: string;
  at: string;
  actor: string | null;
  text: string;
  /** HTTP status of the panel action; null for events without one. */
  status: number | null;
};

export type AdminCustomerDetail = {
  user: {
    id: string;
    username: string;
    email: string;
    image: string | null;
    isAdmin: boolean;
    isBanned: boolean;
    twoFactorEnabled: boolean;
    createdAt: string;
  };
  /** Null when the account has no linked Discord account. */
  discord: AdminCustomerDiscord | null;
  sessions: {
    open: number;
    lastLoginAt: string | null;
    lastLoginIp: string | null;
    /** ISO 3166 alpha-2 code from the offline IP table, or null for private or unknown addresses. */
    lastLoginCountry: string | null;
  };
  redeemedKeys: number;
  servers: AdminCustomerServer[];
  activity: AdminCustomerActivity[];
};

const DISCORD_EPOCH_MS = 1_420_070_400_000;
const DISCORD_ID_PATTERN = /^\d{17,20}$/;

export function isDiscordId(value: string): boolean {
  return DISCORD_ID_PATTERN.test(value);
}

/** A Discord ID is a snowflake: the creation time of the account sits in its upper bits. */
export function discordSnowflakeTime(id: string): number | null {
  if (!isDiscordId(id)) return null;
  return Number(BigInt(id) >> BigInt(22)) + DISCORD_EPOCH_MS;
}

/** Discord reports colours as a 24-bit integer; 0 means "no colour". */
export function discordColorHex(color: number | null | undefined): string | null {
  if (typeof color !== "number" || !Number.isInteger(color) || color <= 0 || color > 0xffffff) return null;
  return `#${color.toString(16).padStart(6, "0")}`;
}

/** Documented `public_flags` bits that Discord shows as profile badges. */
const DISCORD_PUBLIC_FLAG_BADGES: { bit: number; key: string; label: string }[] = [
  { bit: 1 << 0, key: "staff", label: "Discord Staff" },
  { bit: 1 << 1, key: "partner", label: "Partnered Server Owner" },
  { bit: 1 << 2, key: "hypesquad", label: "HypeSquad Events" },
  { bit: 1 << 3, key: "bug_hunter", label: "Bug Hunter" },
  { bit: 1 << 6, key: "hypesquad_bravery", label: "HypeSquad Bravery" },
  { bit: 1 << 7, key: "hypesquad_brilliance", label: "HypeSquad Brilliance" },
  { bit: 1 << 8, key: "hypesquad_balance", label: "HypeSquad Balance" },
  { bit: 1 << 9, key: "early_supporter", label: "Early Supporter" },
  { bit: 1 << 14, key: "bug_hunter_gold", label: "Bug Hunter Level 2" },
  { bit: 1 << 17, key: "early_verified_developer", label: "Early Verified Bot Developer" },
  { bit: 1 << 18, key: "certified_moderator", label: "Moderator Programs Alumni" },
  { bit: 1 << 22, key: "active_developer", label: "Active Developer" },
];

export function discordBadgesFromFlags(flags: number | null | undefined): AdminCustomerDiscordBadge[] {
  if (typeof flags !== "number" || !Number.isInteger(flags) || flags <= 0) return [];
  return DISCORD_PUBLIC_FLAG_BADGES.filter(({ bit }) => (flags & bit) !== 0).map(({ key, label }) => ({ key, label }));
}
