import fs from "node:fs/promises";
import { symmetricEncrypt } from "better-auth/crypto";
import { db } from "@wails/database";

const inputPath = process.argv[2];
if (!inputPath) throw new Error("usage: node import-legacy-mysql.mjs <export.json>");

const payload = JSON.parse(await fs.readFile(inputPath, "utf8"));
if (payload.format !== 1) throw new Error("unsupported legacy export format");
if (!process.env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is missing");

const date = (value) => value ? new Date(value) : undefined;
function json(value, fallback = {}) {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}
function uniqueValue(candidate, used, maxLength) {
  const base = candidate.slice(0, maxLength);
  let value = base;
  let suffix = 1;
  while (used.has(value.toLowerCase())) {
    const tail = `-${suffix++}`;
    value = `${base.slice(0, maxLength - tail.length)}${tail}`;
  }
  used.add(value.toLowerCase());
  return value;
}
function usernameFor(user, used) {
  const source = user.username || user.name || `user-${user.id.slice(0, 8)}`;
  const cleaned = source.toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || `user-${user.id.slice(0, 8)}`;
  return uniqueValue(cleaned, used, 32);
}
function identifierType(type) {
  const normalized = String(type).toUpperCase();
  if (normalized === "STEAM") return "STEAM";
  if (normalized === "DISCORD") return "DISCORD";
  if (normalized === "FIVEM") return "FIVEM";
  if (normalized === "LICENSE") return "LICENSE";
  if (normalized === "LICENSE2") return "LICENSE2";
  if (["ROCKSTAR", "ROCKSTAR2"].includes(normalized)) return "OTHER";
  if (["HWID", "FINGERPRINT", "STORAGE", "TOKEN"].includes(normalized)) return "HWID";
  if (["XBOX", "XBL"].includes(normalized)) return "XBL";
  if (["MICROSOFT", "LIVE"].includes(normalized)) return "LIVE";
  if (normalized === "IP") return "IP";
  // Keep legacy and future identifier prefixes searchable instead of dropping their raw values.
  return "OTHER";
}
function parseIdentifier(value) {
  if (typeof value !== "string" || !value.includes(":")) return null;
  const type = identifierType(value.slice(0, value.indexOf(":")));
  return type ? { type, value } : null;
}
function detectionType(details) {
  const data = json(details, {});
  for (const key of ["detectionType", "type", "detection", "category"]) {
    if (typeof data[key] === "string" && data[key].trim()) return data[key].slice(0, 128);
  }
  return "LegacyBan";
}
async function createMany(tx, model, data) {
  if (data.length) await tx[model].createMany({ data });
}

const existing = await Promise.all([db.user.count(), db.license.count(), db.player.count()]);
if (existing.some((count) => count !== 0)) {
  throw new Error(`destination is not empty (users=${existing[0]}, licenses=${existing[1]}, players=${existing[2]})`);
}

const userIds = new Set(payload.users.map((user) => user.id));
const licenseIds = new Set(payload.licenses.map((license) => license.id));
const userIsAdmin = new Map(payload.users.map((user) => [user.id, Boolean(user.isAdmin)]));
const discordByUser = new Map(payload.accounts
  .filter((account) => account.providerId === "discord")
  .map((account) => [account.userId, account]));
const usedEmails = new Set();
const usedUsernames = new Set();
const normalizedUsers = payload.users.map((user) => {
  const discord = discordByUser.get(user.id);
  const emailCandidate = user.email || (discord ? `${discord.accountId}@discord.invalid` : `legacy-${user.id}@migrated.wailsac.eu`);
  const email = uniqueValue(emailCandidate.toLowerCase(), usedEmails, 255);
  const username = usernameFor(user, usedUsernames);
  return {
    id: user.id,
    username,
    email,
    emailVerified: Boolean(user.emailVerified),
    name: user.name || username,
    image: user.image || null,
    isAdmin: Boolean(user.isAdmin),
    isBanned: Boolean(user.isBanned),
    legacyKeyLookupHash: user.legacyKeyLookupHash,
    twoFactorEnabled: Boolean(user.totpEnabled && user.totpSecret),
    createdAt: date(user.createdAt),
    updatedAt: date(user.updatedAt),
  };
});
const normalizedUserById = new Map(normalizedUsers.map((user) => [user.id, user]));

const duplicateIpWinners = new Map();
for (const license of payload.licenses.filter((item) => item.serverIp)) {
  const current = duplicateIpWinners.get(license.serverIp);
  const score = [Boolean(license.serverInfo?.isOnline) ? 1 : 0, date(license.serverInfo?.lastActiveAt)?.getTime() ?? 0];
  const currentScore = current
    ? [Boolean(current.serverInfo?.isOnline) ? 1 : 0, date(current.serverInfo?.lastActiveAt)?.getTime() ?? 0]
    : [-1, -1];
  if (score[0] > currentScore[0] || (score[0] === currentScore[0] && score[1] > currentScore[1])) {
    duplicateIpWinners.set(license.serverIp, license);
  }
}
const normalizedLicenses = payload.licenses.map((license) => {
  const durationDays = Math.round((date(license.expiresAt).getTime() - date(license.createdAt).getTime()) / 86_400_000);
  const lifetime = durationDays > 3650;
  return {
    id: license.id,
    licenseKey: license.licenseKey,
    serverName: license.serverName || "My New Server",
    serverIp: license.serverIp && duplicateIpWinners.get(license.serverIp)?.id === license.id ? license.serverIp : null,
    bannerUrl: license.bannerUrl || null,
    licenseType: lifetime ? "LIFETIME" : "BASIC",
    expiresAt: lifetime ? null : date(license.expiresAt),
    isBanned: Boolean(license.isBanned),
    banReason: license.banReason || null,
    configuration: json(license.configuration, {}),
    ownerId: license.userId,
    createdAt: date(license.createdAt),
    updatedAt: date(license.updatedAt),
  };
});

const normalizedPlayers = payload.players.filter((player) => licenseIds.has(player.licenseId)).map((player) => ({
  id: player.id,
  licenseId: player.licenseId,
  playerName: player.playerName || "Unknown Player",
  playerLicense: player.playerLicense,
  firstJoin: date(player.firstJoin),
  lastJoin: date(player.lastJoin),
  playTimeSeconds: Number(player.playTime || 0) * 60,
}));
const playerIds = new Set(normalizedPlayers.map((player) => player.id));
const normalizedBans = payload.bans.filter((ban) => licenseIds.has(ban.licenseId) && playerIds.has(ban.playerId));
const identifiers = [];
const identifierKeys = new Set();
function addIdentifier(playerId, candidate) {
  if (!candidate) return;
  const key = `${playerId}\0${candidate.type}\0${candidate.value}`;
  if (identifierKeys.has(key)) return;
  identifierKeys.add(key);
  identifiers.push({ playerId, type: candidate.type, value: candidate.value });
}
for (const player of payload.players) {
  if (!playerIds.has(player.id)) continue;
  for (const value of [...json(player.identifiers, []), ...json(player.oldIdentifiers, [])]) {
    addIdentifier(player.id, parseIdentifier(value));
  }
}
for (const ban of normalizedBans) {
  for (const identifier of ban.identifiers || []) {
    const type = identifierType(identifier.type);
    addIdentifier(ban.playerId, type ? { type, value: identifier.value } : null);
  }
}
const banIdentifiers = normalizedBans.flatMap((ban) => {
  const explicit = (ban.identifiers || [])
    .map((identifier) => {
      const type = identifierType(identifier.type);
      return type ? { type, value: identifier.value } : null;
    })
    .filter(Boolean);
  const snapshot = explicit.length > 0
    ? explicit
    : identifiers.filter((identifier) => identifier.playerId === ban.playerId);
  const seen = new Set();
  return snapshot.filter((identifier) => {
    const key = `${identifier.type}\0${identifier.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((identifier, index) => ({
    id: `legacy-ban-identifier-${ban.id}-${index}`,
    banId: ban.id,
    type: identifier.type,
    value: identifier.value,
    capturedAt: date(ban.bannedAt),
  }));
});

await db.$transaction(async (tx) => {
  await createMany(tx, "user", normalizedUsers);
  await createMany(tx, "account", [
    ...payload.users.map((user) => ({
      id: `legacy-credential-${user.id}`,
      accountId: user.id,
      providerId: "credential",
      userId: user.id,
      password: user.keyHash,
      createdAt: date(user.createdAt),
      updatedAt: date(user.updatedAt),
    })),
    ...payload.accounts.filter((account) => account.providerId === "discord").map((account) => ({
      id: account.id,
      accountId: account.accountId,
      providerId: account.providerId,
      userId: account.userId,
      scope: account.scope || null,
      createdAt: date(account.createdAt),
      updatedAt: date(account.updatedAt),
    })),
  ]);

  const twoFactors = [];
  for (const user of payload.users.filter((item) => item.totpEnabled && item.totpSecret)) {
    twoFactors.push({
      id: `legacy-2fa-${user.id}`,
      userId: user.id,
      secret: await symmetricEncrypt({ key: process.env.BETTER_AUTH_SECRET, data: user.totpSecret }),
      backupCodes: await symmetricEncrypt({ key: process.env.BETTER_AUTH_SECRET, data: "[]" }),
      verified: true,
    });
  }
  await createMany(tx, "twoFactor", twoFactors);
  await createMany(tx, "license", normalizedLicenses);
  await createMany(tx, "member", payload.members.filter((member) => licenseIds.has(member.licenseId)).map((member) => ({
    id: member.id,
    licenseId: member.licenseId,
    userId: userIds.has(member.userId) ? member.userId : null,
    displayName: member.displayName || normalizedUserById.get(member.userId)?.username || "Member",
    permissions: json(member.permissions, []).filter((value) => typeof value === "string"),
    addedAt: date(member.createdAt),
  })));
  await createMany(tx, "player", normalizedPlayers);
  await createMany(tx, "playerIdentifier", identifiers);
  await createMany(tx, "ban", normalizedBans.map((ban) => ({
    id: ban.id,
    licenseId: ban.licenseId,
    playerId: ban.playerId,
    reason: ban.reason || "Legacy ban",
    detectionType: detectionType(ban.details),
    evidenceUrl: ban.evidenceUrl || null,
    bannedBy: ban.bannedBy || "Wails Anticheat",
    bannedAt: date(ban.bannedAt),
    expiresAt: date(ban.expiresAt) || null,
  })));
  await createMany(tx, "banIdentifier", banIdentifiers);
  await createMany(tx, "serverInfo", payload.serverInfos.filter((info) => licenseIds.has(info.licenseId)).map((info) => ({
    licenseId: info.licenseId,
    isOnline: Boolean(info.isOnline),
    playerCount: Number(info.playerCount || 0),
    maxSlots: Number(info.maxSlots || 32),
    version: info.version || null,
    lastActiveAt: date(info.lastActiveAt) || null,
    updatedAt: date(info.updatedAt),
  })));
  await createMany(tx, "serverMetrics", payload.serverMetrics.filter((metric) => licenseIds.has(metric.licenseId)).map((metric) => ({
    id: metric.id,
    licenseId: metric.licenseId,
    timestamp: date(metric.timestamp),
    playerCount: Number(metric.playerCount || 0),
    banCount: Number(metric.banCount || 0),
    createdAt: date(metric.createdAt),
  })));
  await createMany(tx, "globalStats", payload.globalStats.map((stat) => ({
    id: stat.id,
    timestamp: date(stat.timestamp),
    onlineServers: Number(stat.onlineServers || 0),
    onlinePlayers: Number(stat.onlinePlayers || 0),
    totalServers: Number(stat.totalServers || 0),
    totalBansToday: 0,
    createdAt: date(stat.createdAt),
  })));
  await createMany(tx, "serverLog", payload.serverLogs.filter((log) => licenseIds.has(log.licenseId)).map((log) => ({
    id: log.id,
    licenseId: log.licenseId,
    severity: log.serverType === "BAN_PLAYER" ? "detection" : "info",
    category: log.serverType || log.systemType || "legacy",
    message: JSON.stringify(json(log.details, {})),
    createdAt: date(log.createdAt),
  })));
  await createMany(tx, "version", payload.versions.map((version) => ({
    id: version.id,
    version: version.version,
    changelog: version.changelog || "",
    updatedAt: date(version.updatedAt),
  })));
  await createMany(tx, "chatMessage", payload.chatMessages.filter((message) => userIds.has(message.authorId)).map((message) => ({
    id: message.id,
    authorId: message.authorId,
    isStaff: userIsAdmin.get(message.authorId) || false,
    content: message.content,
    createdAt: date(message.createdAt),
  })));
  await createMany(tx, "ticket", payload.tickets.filter((ticket) => userIds.has(ticket.authorId)).map((ticket) => ({
    id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    authorId: ticket.authorId,
    createdAt: date(ticket.createdAt),
    updatedAt: date(ticket.updatedAt),
  })));
  await createMany(tx, "ticketMessage", payload.ticketMessages.filter((message) => userIds.has(message.authorId)).map((message) => ({
    id: message.id,
    ticketId: message.ticketId,
    authorId: message.authorId,
    isStaff: userIsAdmin.get(message.authorId) || false,
    content: message.content,
    createdAt: date(message.createdAt),
  })));
  await createMany(tx, "coupon", payload.discounts.map((discount) => ({
    id: discount.id,
    code: discount.code,
    discountType: discount.discountType === "PERCENTAGE" ? "PERCENTAGE" : "FIXED",
    discountAmount: discount.discountType === "PERCENTAGE"
      ? Number(discount.discountPercentage || discount.discountAmount || 0)
      : Number(discount.discountAmount || 0),
    isActive: Boolean(discount.isActive),
    maxUses: discount.maxUses ?? null,
    usedCount: Number(discount.usedCount || 0),
    expiresAt: date(discount.expiresAt) || null,
    createdAt: date(discount.createdAt),
  })));
}, { timeout: 120_000 });

console.log(JSON.stringify({
  users: await db.user.count(),
  accounts: await db.account.count(),
  twoFactors: await db.twoFactor.count(),
  licenses: await db.license.count(),
  licensesWithoutIp: await db.license.count({ where: { serverIp: null } }),
  players: await db.player.count(),
  identifiers: await db.playerIdentifier.count(),
  bans: await db.ban.count(),
  serverMetrics: await db.serverMetrics.count(),
  versions: await db.version.count(),
  skippedOrphanMembers: payload.members.filter((member) => !licenseIds.has(member.licenseId)).length,
  skippedOrphanPlayers: payload.players.filter((player) => !licenseIds.has(player.licenseId)).length,
  skippedOrphanBans: payload.bans.length - normalizedBans.length,
}));
await db.$disconnect();
