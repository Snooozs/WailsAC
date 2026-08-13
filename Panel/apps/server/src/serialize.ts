import type {
  Ban as DbBan,
  BanIdentifier as DbBanIdentifier,
  License as DbLicense,
  Member as DbMember,
  Player as DbPlayer,
  PlayerIdentifier as DbPlayerIdentifier,
  ServerInfo as DbServerInfo,
  ServerLog as DbServerLog,
  ServerMetrics as DbServerMetrics,
  Ticket as DbTicket,
  TicketMessage as DbTicketMessage,
  TicketTranscript as DbTicketTranscript,
  ChatMessage as DbChatMessage,
  APIKey as DbApiKey,
  Version as DbVersion,
  Coupon as DbCoupon,
  User as DbUser,
  RedemptionKey as DbRedemptionKey,
} from "@wails/database";
import type {
  Ban,
  License,
  Member,
  Player,
  ServerInfo,
  ServerLog,
  ServerMetricPoint,
  Ticket,
  TicketMessage,
  TicketTranscript,
  ChatMessage,
  ApiKey,
  Version,
  Coupon,
  User,
  RedemptionKey,
  InstallerSecurityCoverage,
} from "@wails/types";
import { computeDailyLimit } from "./lib/api-key-limits.js";
import { neutralizeHtmlMarkup } from "./lib/plain-text.js";

export function serializeLicense(
  license: DbLicense,
  options: { includeLicenseKey?: boolean } = {}
): License {
  return {
    id: license.id,
    // The runtime no longer authenticates with this legacy key. Keep it confined to the
    // dedicated platform-admin inventory instead of returning it to every invited member.
    licenseKey: options.includeLicenseKey ? license.licenseKey : "[redacted]",
    serverName: license.serverName,
    serverIp: license.serverIp,
    bannerUrl: license.bannerUrl,
    appealDiscordUrl: license.appealDiscordUrl,
    licenseType: license.licenseType,
    expiresAt: license.expiresAt?.toISOString() ?? null,
    isBanned: license.isBanned,
    banReason: license.banReason,
    gameplayProofEnabled: license.gameplayProofEnabled,
    policyRevision: license.policyRevision,
    createdAt: license.createdAt.toISOString(),
  };
}

export function serializeServerInfo(info: DbServerInfo): ServerInfo {
  return {
    licenseId: info.licenseId,
    isOnline: info.isOnline,
    playerCount: info.playerCount,
    maxSlots: info.maxSlots,
    version: info.version ?? "–",
    lastActiveAt: (info.lastActiveAt ?? info.updatedAt).toISOString(),
    securityCoverage: (info.securityCoverage as InstallerSecurityCoverage | null) ?? null,
  };
}

export function serializeServerMetric(metric: DbServerMetrics): ServerMetricPoint {
  return {
    timestamp: metric.timestamp.toISOString(),
    playerCount: metric.playerCount,
    banCount: metric.banCount,
  };
}

export function serializePlayer(
  player: DbPlayer & { identifiers: DbPlayerIdentifier[]; bans: Pick<DbBan, "id">[] }
): Player {
  return {
    id: player.id,
    licenseId: player.licenseId,
    playerName: player.playerName,
    playerLicense: player.playerLicense,
    identifiers: player.identifiers.map((i) => ({
      type: i.type,
      value: i.value,
      firstSeenAt: i.firstSeenAt.toISOString(),
      lastSeenAt: i.lastSeenAt.toISOString(),
      seenCount: i.seenCount,
      isCurrent: i.isCurrent,
    })),
    firstJoin: player.firstJoin.toISOString(),
    lastJoin: player.lastJoin.toISOString(),
    playTimeMinutes: Math.floor(player.playTimeSeconds / 60),
    isBanned: player.bans.length > 0,
  };
}

/**
 * `canSeeReason` is required, not optional, so every call site has to make an explicit decision
 * (see isLicenseAdminTier/isLicenseAdmin in lib/license-access.ts) rather than silently defaulting
 * to exposing free-text reason detail (detection internals, or another operator's private staff
 * notes) to every license member. `detectionType` (the category) is never gated.
 */
export function serializeBan(
  ban: DbBan & { player: DbPlayer; identifiers: DbBanIdentifier[] },
  canSeeReason: boolean
): Ban {
  return {
    id: ban.id,
    licenseId: ban.licenseId,
    playerId: ban.playerId,
    playerName: ban.player.playerName,
    reason: canSeeReason ? ban.reason : null,
    detectionType: ban.detectionType,
    evidenceUrl: ban.revokedAt ? null : ban.evidenceUrl,
    ruleVersion: ban.ruleVersion,
    evidenceHash: ban.evidenceHash,
    appealDiscordUrl: ban.appealDiscordUrl,
    bannedAt: ban.bannedAt.toISOString(),
    expiresAt: ban.expiresAt?.toISOString() ?? null,
    bannedBy: ban.bannedBy,
    revokedAt: ban.revokedAt?.toISOString() ?? null,
    revokedBy: ban.revokedBy,
    identifiers: ban.identifiers.map((i) => ({ type: i.type, value: i.value })),
  };
}

// detection/critical severity log messages can carry the same kind of detailed technical
// detection values as a gated ban reason (see serializeBan) - info/warning are routine
// operational messages (e.g. remote console command echoes) and are never redacted.
const REDACTED_LOG_SEVERITIES = new Set<DbServerLog["severity"]>(["detection", "critical"]);
const REDACTED_LOG_MESSAGE = "Details nur für Panel-Admins sichtbar";

export function serializeLog(log: DbServerLog, canSeeDetail: boolean): ServerLog {
  const redact = !canSeeDetail && REDACTED_LOG_SEVERITIES.has(log.severity);
  return {
    id: log.id,
    licenseId: log.licenseId,
    severity: log.severity,
    category: log.category,
    message: redact ? REDACTED_LOG_MESSAGE : log.message,
    playerName: log.playerName,
    createdAt: log.createdAt.toISOString(),
  };
}

export function serializeMember(member: DbMember): Member {
  return {
    id: member.id,
    licenseId: member.licenseId,
    displayName: member.displayName,
    discordId: member.discordId,
    permissions: member.permissions,
    addedAt: member.addedAt.toISOString(),
  };
}

export function serializeTicket(
  ticket: DbTicket & {
    author: DbUser;
    messages: (DbTicketMessage & { author: DbUser })[];
  }
): Ticket {
  return {
    id: ticket.id,
    title: neutralizeHtmlMarkup(ticket.title),
    status: ticket.status,
    authorName: ticket.author.username,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    messages: ticket.messages.map(serializeTicketMessage),
  };
}

export function serializeTicketMessage(
  message: DbTicketMessage & { author: DbUser }
): TicketMessage {
  return {
    id: message.id,
    ticketId: message.ticketId,
    authorName: message.author.username,
    // OAuth avatar URLs embed the Discord snowflake. Ticket participants only need a visual
    // fallback, not the other participant's external account identifier.
    authorImage: null,
    isStaff: message.isStaff,
    content: neutralizeHtmlMarkup(message.content),
    createdAt: message.createdAt.toISOString(),
  };
}

export function serializeTicketTranscript(transcript: DbTicketTranscript): TicketTranscript {
  const messages = Array.isArray(transcript.messages)
    ? (transcript.messages as TicketTranscript["messages"]).map((message) => ({
        ...message,
        content: neutralizeHtmlMarkup(message.content),
      }))
    : [];
  return {
    id: transcript.id,
    originalTicketId: transcript.originalTicketId,
    title: neutralizeHtmlMarkup(transcript.title),
    authorName: transcript.authorName,
    status: transcript.status,
    messages,
    deletedByName: transcript.deletedByName,
    deletedAt: transcript.deletedAt.toISOString(),
    ticketCreatedAt: transcript.ticketCreatedAt.toISOString(),
    ticketUpdatedAt: transcript.ticketUpdatedAt.toISOString(),
  };
}

export function serializeChatMessage(
  message: DbChatMessage & { author: DbUser },
  options: { includeModerationFields?: boolean; viewerUserId?: string } = {}
): ChatMessage {
  return {
    id: message.id,
    authorId: options.includeModerationFields ? message.authorId : null,
    authorName: !options.includeModerationFields && message.isStaff
      ? "Wails Staff"
      : message.author.username,
    authorImage: message.author.image,
    // Ownership is resolved server-side so ordinary users can delete their own messages without
    // exposing internal author IDs for every community-chat participant.
    canDelete: Boolean(
      options.includeModerationFields ||
      (options.viewerUserId && options.viewerUserId === message.authorId)
    ),
    isStaff: message.isStaff,
    content: neutralizeHtmlMarkup(message.content),
    createdAt: message.createdAt.toISOString(),
  };
}

export function serializeApiKey(key: DbApiKey & { license: Pick<DbLicense, "expiresAt" | "createdAt"> }): ApiKey {
  const hasActivePaidPlan = key.paidPlanExpiresAt && key.paidPlanExpiresAt.getTime() > Date.now();
  return {
    id: key.id,
    licenseId: key.licenseId,
    name: key.name,
    accessKey: key.accessKey,
    secretKeyMasked: `wsk_${"•".repeat(24)}`,
    status: key.status,
    dailyLimit: computeDailyLimit(key.license),
    hourlyLimit: hasActivePaidPlan ? key.paidHourlyLimit : null,
    paidPlanExpiresAt: hasActivePaidPlan ? key.paidPlanExpiresAt!.toISOString() : null,
    createdAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
  };
}

type VersionWithOptionalBundle = DbVersion & {
  bundle?: { id?: string; files?: unknown } | null;
};

export function serializeVersion(version: VersionWithOptionalBundle): Version {
  const files = Array.isArray(version.bundle?.files)
    ? (version.bundle.files as Array<{ contentBase64?: unknown }>)
    : [];
  return {
    id: version.id,
    version: version.version,
    changelog: version.changelog,
    updatedAt: version.updatedAt.toISOString(),
    hasBundle: Boolean(version.bundle),
    isActive: version.isActive,
    fileCount: files.length,
    totalSize: files.reduce((total, file) => {
      if (typeof file.contentBase64 !== "string") return total;
      return total + Buffer.byteLength(file.contentBase64, "base64");
    }, 0),
  };
}

export function serializeCoupon(coupon: DbCoupon): Coupon {
  return {
    id: coupon.id,
    code: coupon.code,
    discountType: coupon.discountType,
    discountAmount: coupon.discountAmount,
    isActive: coupon.isActive,
    maxUses: coupon.maxUses,
    usedCount: coupon.usedCount,
    expiresAt: coupon.expiresAt?.toISOString() ?? null,
    validLatestVersions: coupon.validLatestVersions,
    createdAt: coupon.createdAt.toISOString(),
  };
}

export function serializeRedemptionKey(key: DbRedemptionKey & { redeemedByUser: Pick<DbUser, "username"> | null }): RedemptionKey {
  return {
    id: key.id,
    code: key.code,
    licenseType: key.licenseType,
    durationDays: key.durationDays,
    redeemedAt: key.redeemedAt?.toISOString() ?? null,
    redeemedByUsername: key.redeemedByUser?.username ?? null,
    createdAt: key.createdAt.toISOString(),
  };
}

export function serializeUser(user: DbUser): User {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    isAdmin: user.isAdmin,
    isBanned: user.isBanned,
    totpEnabled: user.twoFactorEnabled,
    createdAt: user.createdAt.toISOString(),
  };
}
