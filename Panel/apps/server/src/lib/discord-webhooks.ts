import type { RequestHandler } from "express";
import { db, type Prisma } from "@wails/database";
import type { LicenseSettings } from "@wails/types";

import { withLicenseSettingsDefaults } from "./license-configuration.js";

type DiscordField = {
  name: string;
  value: string;
  inline?: boolean;
};

export type DiscordLogMessage = {
  title: string;
  description?: string;
  color?: number;
  fields?: DiscordField[];
  timestamp?: string;
};

export type GlobalDiscordWebhook =
  | "tickets"
  | "chat"
  | "players"
  | "bans"
  | "unbans"
  | "publicBans"
  | "antiCrack"
  | "server"
  | "admin";

const GLOBAL_WEBHOOK_ENV: Record<GlobalDiscordWebhook, string> = {
  tickets: "DISCORD_WEBHOOK_TICKETS",
  chat: "DISCORD_WEBHOOK_CHAT",
  players: "DISCORD_WEBHOOK_PLAYERS",
  bans: "DISCORD_WEBHOOK_BANS",
  unbans: "DISCORD_WEBHOOK_UNBANS",
  publicBans: "DISCORD_WEBHOOK_PUBLIC_BANS",
  antiCrack: "DISCORD_WEBHOOK_ANTI_CRACK",
  server: "DISCORD_WEBHOOK_SERVER",
  admin: "DISCORD_WEBHOOK_ADMIN",
};

const ALLOWED_DISCORD_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "canary.discord.com",
  "ptb.discord.com",
]);

const DISCORD_WEBHOOK_PATH = /^\/api(?:\/v\d+)?\/webhooks\/\d{15,25}\/[A-Za-z0-9._-]{20,}$/;
const WEBHOOK_SETTING_KEYS = new Set([
  "MainWebhook",
  "EntitiesWebhook",
  "ExplosionsWebhook",
  "WeaponsWebhook",
  "UnbansWebhook",
  "ConnectionsWebhook",
  "CommunityLogsWebhook",
]);
const MAX_QUEUE_SIZE = 10_000;
const MAX_ATTEMPTS = 3;
const LICENSE_CACHE_TTL_MS = 30_000;
const PANEL_URL = (process.env.WEB_URL ?? "https://wailsac.eu").replace(/\/$/, "");

type WebhookJob = {
  url: string;
  payload: {
    content: string;
    username: string;
    allowed_mentions: { parse: Array<"everyone"> };
    embeds: Array<{
      title: string;
      description?: string;
      color: number;
      fields?: DiscordField[];
      timestamp: string;
      footer: { text: string };
    }>;
  };
};

type LicenseWebhookContext = {
  id: string;
  serverName: string;
  serverIp: string | null;
  settings: LicenseSettings;
};

const webhookQueue: WebhookJob[] = [];
const warnedInvalidSources = new Set<string>();
const licenseCache = new Map<string, { expiresAt: number; value: LicenseWebhookContext }>();
const serverOnlineState = new Map<string, boolean>();
const serverHealthState = new Map<string, string>();
const pendingBanListHealthFailures = new Map<string, string>();
let queueDrain: Promise<void> | null = null;

export function isDiscordWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:"
      && !url.username
      && !url.password
      && !url.port
      && ALLOWED_DISCORD_HOSTS.has(url.hostname.toLowerCase())
      && DISCORD_WEBHOOK_PATH.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function isLicenseWebhookSetting(key: string): boolean {
  return WEBHOOK_SETTING_KEYS.has(key);
}

export function invalidateLicenseWebhookCache(licenseId: string): void {
  licenseCache.delete(licenseId);
}

function cleanText(value: unknown, fallback = "—"): string {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value).replace(/\u0000/g, "").replace(/```/g, "`\u200b``");
}

function clamp(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

function normalizeFields(fields: DiscordField[] | undefined): DiscordField[] | undefined {
  if (!fields?.length) return undefined;
  return fields.slice(0, 25).map((field) => ({
    name: clamp(cleanText(field.name), 256),
    value: clamp(cleanText(field.value), 1024),
    ...(field.inline !== undefined ? { inline: field.inline } : {}),
  }));
}

/** Only anti-crack pings the channel. Everything else - bans, unbans, connections, chat, tickets,
 * server and admin events - is routine traffic that nobody wants to be woken up for, and an
 * @everyone on every one of them trains people to mute the channel, which defeats the ping on the
 * one event that does matter. An empty `parse` list also suppresses mentions that happen to appear
 * inside a log message, so a crafted player name cannot ping the channel through a routine log. */
const MENTION_EVERYONE_GLOBAL_WEBHOOK: GlobalDiscordWebhook = "antiCrack";

function webhookPayload(
  message: DiscordLogMessage,
  mentionEveryone: boolean,
): WebhookJob["payload"] {
  const fields = normalizeFields(message.fields);
  return {
    content: mentionEveryone ? "@everyone" : "",
    username: "Wails Logs",
    allowed_mentions: { parse: mentionEveryone ? ["everyone"] : [] },
    embeds: [
      {
        title: clamp(cleanText(message.title), 256),
        ...(message.description ? { description: clamp(cleanText(message.description), 4096) } : {}),
        color: message.color ?? 0xdc2626,
        ...(fields ? { fields } : {}),
        timestamp: message.timestamp ?? new Date().toISOString(),
        footer: { text: "Wails Anticheat" },
      },
    ],
  };
}

function warnInvalidWebhook(source: string) {
  if (warnedInvalidSources.has(source)) return;
  warnedInvalidSources.add(source);
  console.warn(`[discord-webhook] ${source} is configured with an invalid Discord webhook URL`);
}

function enqueueUrl(
  url: string | null | undefined,
  source: string,
  message: DiscordLogMessage,
  mentionEveryone: boolean,
) {
  if (!url) return;
  if (!isDiscordWebhookUrl(url)) {
    warnInvalidWebhook(source);
    return;
  }
  if (webhookQueue.length >= MAX_QUEUE_SIZE) {
    console.error("[discord-webhook] queue full; dropping newest event");
    return;
  }
  webhookQueue.push({ url, payload: webhookPayload(message, mentionEveryone) });
  ensureQueueDrain();
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverWebhook(job: WebhookJob): Promise<void> {
  const target = new URL(job.url);
  target.searchParams.set("wait", "true");

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(target, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(job.payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return;

      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        const body = await response.json().catch(() => ({})) as { retry_after?: number };
        const retryMs = Math.min(60_000, Math.max(1_000, Math.ceil((body.retry_after ?? 1) * 1_000)));
        await delay(retryMs);
        continue;
      }
      if (response.status >= 500 && attempt < MAX_ATTEMPTS) {
        await delay(attempt * 1_000);
        continue;
      }
      console.error(`[discord-webhook] delivery failed with HTTP ${response.status}`);
      return;
    } catch (error) {
      if (attempt < MAX_ATTEMPTS) {
        await delay(attempt * 1_000);
        continue;
      }
      console.error("[discord-webhook] delivery failed", error instanceof Error ? error.message : "unknown error");
    }
  }
}

async function drainQueue() {
  while (webhookQueue.length > 0) {
    const job = webhookQueue.shift();
    if (job) await deliverWebhook(job);
  }
}

function ensureQueueDrain() {
  if (queueDrain) return;
  queueDrain = drainQueue().finally(() => {
    queueDrain = null;
    if (webhookQueue.length > 0) ensureQueueDrain();
  });
}

export async function flushDiscordWebhookQueue(): Promise<void> {
  while (queueDrain || webhookQueue.length > 0) {
    ensureQueueDrain();
    await queueDrain;
  }
}

export function enqueueGlobalDiscordLog(kind: GlobalDiscordWebhook, message: DiscordLogMessage) {
  const envName = GLOBAL_WEBHOOK_ENV[kind];
  enqueueUrl(process.env[envName], envName, message, kind === MENTION_EVERYONE_GLOBAL_WEBHOOK);
}

async function licenseContext(licenseId: string): Promise<LicenseWebhookContext | null> {
  const cached = licenseCache.get(licenseId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const license = await db.license.findUnique({
    where: { id: licenseId },
    select: { id: true, serverName: true, serverIp: true, settings: true },
  });
  if (!license) return null;
  const value = {
    id: license.id,
    serverName: license.serverName,
    serverIp: license.serverIp,
    settings: withLicenseSettingsDefaults((license.settings ?? {}) as LicenseSettings),
  };
  licenseCache.set(licenseId, { expiresAt: Date.now() + LICENSE_CACHE_TTL_MS, value });
  return value;
}

function licenseWebhook(
  context: LicenseWebhookContext,
  key: string,
  message: DiscordLogMessage,
  additionalGate = true,
) {
  if (context.settings.EnableDiscordLogs !== true || !additionalGate) return;
  const value = context.settings[key];
  if (typeof value !== "string" || !value) return;
  // No license-configurable sink pings the channel any more: the only webhook that did was
  // AntiCrackWebhook, and anti-crack is now staff-only.
  enqueueUrl(value, `license ${context.id} setting ${key}`, message, false);
}

function serverFields(context: LicenseWebhookContext): DiscordField[] {
  const fields: DiscordField[] = [
    { name: "Server", value: context.serverName, inline: true },
    { name: "License ID", value: context.id, inline: true },
  ];
  if (context.settings.ShowIpAddress === true) {
    fields.push({ name: "Server IP", value: cleanText(context.serverIp), inline: true });
  }
  return fields;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function identifierList(value: unknown): Array<{ type: string; value: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const item = record(entry);
    return typeof item?.type === "string" && typeof item.value === "string"
      ? [{ type: item.type, value: item.value }]
      : [];
  });
}

function identifiersText(
  identifiers: Array<{ type: string; value: string }>,
  showIpAddress: boolean,
): string {
  const visibleIdentifiers = showIpAddress
    ? identifiers
    : identifiers.filter((identifier) => identifier.type.toUpperCase() !== "IP");
  if (visibleIdentifiers.length === 0) return "—";
  return visibleIdentifiers
    .map((identifier) => `${identifier.type}: ${identifier.value}`)
    .join("\n");
}

function dateText(value: unknown, fallback: string): string {
  if (value instanceof Date) return value.toISOString();
  return cleanText(value, fallback);
}

function banDetails(value: unknown) {
  const ban = record(value);
  if (!ban) return null;
  const player = record(ban.player);
  return {
    id: cleanText(ban.id),
    playerId: cleanText(ban.playerId),
    playerName: cleanText(ban.playerName ?? player?.playerName),
    playerLicense: cleanText(player?.playerLicense),
    reason: cleanText(ban.reason),
    detectionType: cleanText(ban.detectionType),
    bannedBy: cleanText(ban.bannedBy),
    bannedAt: dateText(ban.bannedAt, new Date().toISOString()),
    expiresAt: dateText(ban.expiresAt, "Permanent"),
    evidenceUrl: cleanText(ban.evidenceUrl),
    evidenceHash: cleanText(ban.evidenceHash),
    ruleVersion: cleanText(ban.ruleVersion),
    identifiers: identifierList(ban.identifiers ?? player?.identifiers),
  };
}

function banMessage(
  context: LicenseWebhookContext,
  ban: NonNullable<ReturnType<typeof banDetails>>,
  title: string,
): DiscordLogMessage {
  return {
    title,
    color: 0xdc2626,
    fields: [
      ...serverFields(context),
      { name: "Player", value: ban.playerName, inline: true },
      { name: "Player ID", value: ban.playerId, inline: true },
      { name: "Primary license", value: ban.playerLicense, inline: false },
      { name: "Ban ID", value: ban.id, inline: false },
      { name: "Detection", value: ban.detectionType, inline: true },
      { name: "Banned by", value: ban.bannedBy, inline: true },
      { name: "Reason", value: ban.reason, inline: false },
      {
        name: "Identifiers",
        value: identifiersText(ban.identifiers, context.settings.ShowIpAddress === true),
        inline: false,
      },
      { name: "Rule version", value: ban.ruleVersion, inline: true },
      { name: "Expires", value: ban.expiresAt, inline: true },
      { name: "Evidence URL", value: ban.evidenceUrl, inline: false },
      { name: "Evidence hash", value: ban.evidenceHash, inline: false },
    ],
    timestamp: ban.bannedAt,
  };
}

async function dispatchBanCreated(licenseId: string, data: Record<string, unknown>) {
  const eventBan = record(data.ban);
  const banId = typeof eventBan?.id === "string" ? eventBan.id : null;
  const [context, persistedBan] = await Promise.all([
    licenseContext(licenseId),
    banId
      ? db.ban.findUnique({
          where: { id: banId },
          include: { player: true, identifiers: true },
        })
      : null,
  ]);
  const ban = banDetails(persistedBan ?? eventBan);
  if (!context || !ban) return;

  const internal = banMessage(context, ban, "Player banned");
  enqueueGlobalDiscordLog("bans", internal);
  licenseWebhook(context, "MainWebhook", internal);

  const publicMessage = banMessage(context, ban, "Public ban");
  enqueueGlobalDiscordLog("publicBans", publicMessage);
}

async function dispatchBanDeleted(licenseId: string, data: Record<string, unknown>) {
  if (typeof data.banId !== "string") return;
  const [context, ban] = await Promise.all([
    licenseContext(licenseId),
    db.ban.findUnique({
      where: { id: data.banId },
      include: { player: true, identifiers: true },
    }),
  ]);
  if (!context || !ban) return;

  const message: DiscordLogMessage = {
    title: "Player unbanned",
    color: 0x22c55e,
    fields: [
      ...serverFields(context),
      { name: "Player", value: ban.player.playerName, inline: true },
      { name: "Player ID", value: ban.playerId, inline: true },
      { name: "Ban ID", value: ban.id, inline: false },
      { name: "Original reason", value: ban.reason, inline: false },
      {
        name: "Identifiers",
        value: identifiersText(ban.identifiers, context.settings.ShowIpAddress === true),
        inline: false,
      },
      { name: "Revoked by", value: cleanText(ban.revokedBy), inline: true },
    ],
    timestamp: ban.revokedAt?.toISOString() ?? new Date().toISOString(),
  };
  enqueueGlobalDiscordLog("unbans", message);
  licenseWebhook(context, "UnbansWebhook", message, context.settings.LogUnbansToDiscord === true);
}

function logWebhookKey(category: string): string {
  const normalized = category.toLowerCase();
  if (/entity|vehicle|ped|object/.test(normalized)) return "EntitiesWebhook";
  if (/explosion/.test(normalized)) return "ExplosionsWebhook";
  if (/weapon|ammo|bullet/.test(normalized)) return "WeaponsWebhook";
  return "CommunityLogsWebhook";
}

async function dispatchServerLog(licenseId: string, data: Record<string, unknown>) {
  const log = record(data.log);
  const context = await licenseContext(licenseId);
  if (!context || !log) return;

  const message: DiscordLogMessage = {
    title: `Server log: ${cleanText(log.category)}`,
    color: log.severity === "critical" ? 0x7f1d1d : log.severity === "detection" ? 0xdc2626 : 0xf59e0b,
    fields: [
      ...serverFields(context),
      { name: "Severity", value: cleanText(log.severity), inline: true },
      { name: "Category", value: cleanText(log.category), inline: true },
      { name: "Player", value: cleanText(log.playerName), inline: true },
      { name: "Message", value: cleanText(log.message), inline: false },
    ],
    timestamp: cleanText(log.createdAt, new Date().toISOString()),
  };
  enqueueGlobalDiscordLog("server", message);
  licenseWebhook(context, logWebhookKey(cleanText(log.category, "")), message);
}

async function dispatchPlayerConnection(
  licenseId: string,
  action: "joined" | "left",
  value: Record<string, unknown>,
) {
  const playerLicense = typeof value.license === "string" ? value.license : null;
  if (!playerLicense) return;

  const contextPromise = licenseContext(licenseId);
  const findPlayer = () => db.player.findUnique({
      where: { licenseId_playerLicense: { licenseId, playerLicense } },
      include: { identifiers: true },
    });
  let player = await findPlayer();
  for (
    let attempt = 0;
    action === "joined" && attempt < 4 && (!player || player.identifiers.length === 0);
    attempt += 1
  ) {
    await delay(750);
    player = await findPlayer();
  }
  const context = await contextPromise;
  if (!context) return;

  const message: DiscordLogMessage = {
    title: action === "joined" ? "Player joined" : "Player left",
    color: action === "joined" ? 0x22c55e : 0x64748b,
    fields: [
      ...serverFields(context),
      { name: "Player", value: cleanText(value.name ?? player?.playerName), inline: true },
      { name: "Server player ID", value: cleanText(value.id), inline: true },
      { name: "Primary license", value: playerLicense, inline: false },
      {
        name: "Identifiers",
        value: identifiersText(
          player?.identifiers ?? [],
          context.settings.ShowIpAddress === true,
        ),
        inline: false,
      },
      { name: "Ping", value: cleanText(value.ping), inline: true },
      { name: "Health / Armor", value: `${cleanText(value.health)} / ${cleanText(value.armor)}`, inline: true },
      { name: "Status", value: cleanText(value.status), inline: true },
      {
        name: "Position",
        value: value.position ? JSON.stringify(value.position) : "—",
        inline: false,
      },
      { name: "Playtime", value: `${Math.floor((player?.playTimeSeconds ?? 0) / 60)} minutes`, inline: true },
    ],
  };
  enqueueGlobalDiscordLog("players", message);
  licenseWebhook(
    context,
    "ConnectionsWebhook",
    message,
    context.settings.LogConnectionsToDiscord === true,
  );
}

async function dispatchAntiCrack(licenseId: string, data: Record<string, unknown>) {
  const context = await licenseContext(licenseId);
  if (!context) return;
  const message: DiscordLogMessage = {
    title: "Anti-Crack trigger",
    color: 0x7f1d1d,
    fields: [
      ...serverFields(context),
      { name: "Action", value: cleanText(data.action), inline: true },
      { name: "Reason", value: cleanText(data.reason), inline: false },
      { name: "Detected at", value: cleanText(data.detectedAt), inline: false },
    ],
  };
  // Staff-only, on purpose. Anti-crack fires when a customer's own installation is found to be
  // tampered with, so the customer is the subject of the report, not its audience - and a
  // customer-configurable sink would also hand them the exact reason string their crack tripped.
  // The single destination is DISCORD_WEBHOOK_ANTI_CRACK from the environment.
  enqueueGlobalDiscordLog("antiCrack", message);
}

async function dispatchHeartbeat(licenseId: string, data: Record<string, unknown>) {
  const info = record(data.info);
  if (!info || typeof info.isOnline !== "boolean") return;
  if (serverOnlineState.get(licenseId) === info.isOnline) return;
  serverOnlineState.set(licenseId, info.isOnline);

  const context = await licenseContext(licenseId);
  if (!context) return;
  const message: DiscordLogMessage = {
    title: info.isOnline ? "Server online" : "Server offline",
    color: info.isOnline ? 0x22c55e : 0xdc2626,
    fields: [
      ...serverFields(context),
      { name: "Players", value: cleanText(info.playerCount), inline: true },
      { name: "Slots", value: cleanText(info.maxSlots), inline: true },
      { name: "Version", value: cleanText(info.version), inline: true },
    ],
  };
  enqueueGlobalDiscordLog("server", message);
  licenseWebhook(context, "CommunityLogsWebhook", message);
}

async function dispatchHealth(licenseId: string, data: Record<string, unknown>) {
  const checks = record(data.checks);
  if (!checks) return;
  const signature = JSON.stringify(checks);
  const failed = Object.entries(checks).filter(([, passed]) => passed !== true);
  if (failed.length === 0) {
    pendingBanListHealthFailures.delete(licenseId);
    serverHealthState.set(licenseId, signature);
    return;
  }

  // The resource sends its first health sample five seconds after boot, while the initial ban
  // snapshot is allowed a 12-second ingress round-trip and may additionally reconcile a durable
  // offline queue. A single `banListReady=false` sample is therefore an expected boot race, not a
  // failed server. Require the same isolated failure in two consecutive minute samples. Any
  // other failed check still alerts immediately, and a healthy sample clears the pending state.
  const isBanListStartupFailure = failed.length === 1 && failed[0]?.[0] === "banListReady";
  if (isBanListStartupFailure && serverHealthState.get(licenseId) !== signature) {
    if (pendingBanListHealthFailures.get(licenseId) !== signature) {
      pendingBanListHealthFailures.set(licenseId, signature);
      return;
    }
    pendingBanListHealthFailures.delete(licenseId);
  } else {
    pendingBanListHealthFailures.delete(licenseId);
  }

  if (serverHealthState.get(licenseId) === signature) return;
  serverHealthState.set(licenseId, signature);
  const context = await licenseContext(licenseId);
  if (!context) return;
  const message: DiscordLogMessage = {
    title: "Server health check failed",
    color: 0xdc2626,
    fields: [
      ...serverFields(context),
      { name: "Version", value: cleanText(data.version), inline: true },
      { name: "Failed checks", value: failed.map(([name]) => name).join("\n"), inline: false },
      { name: "All checks", value: JSON.stringify(checks, null, 2), inline: false },
    ],
    timestamp: cleanText(data.reportedAt, new Date().toISOString()),
  };
  enqueueGlobalDiscordLog("server", message);
  licenseWebhook(context, "CommunityLogsWebhook", message);
}

export async function observeLicenseDiscordEvent(
  licenseId: string,
  envelope: { type: string; data: unknown },
): Promise<void> {
  const data = record(envelope.data);
  if (!data) return;

  if (["ban:created", "ban:deleted", "player:joined", "player:left", "security:anti_crack"].includes(envelope.type)) {
    const ban = record(data.ban);
    const player = record(data.player);
    const targetId =
      (typeof data.banId === "string" && data.banId)
      || (typeof ban?.id === "string" && ban.id)
      || (typeof player?.license === "string" && player.license)
      || null;
    try {
      await db.auditEvent.create({
        data: {
          source: "INGRESS",
          action: envelope.type,
          licenseId,
          targetType: envelope.type.split(":")[0] ?? null,
          targetId,
          metadata: redactAuditValue(data) as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      // Audit durability must not suppress the existing realtime/Discord fan-out.
      console.error("[audit] failed to persist ingress event", error);
    }
  }

  switch (envelope.type) {
    case "ban:created":
      await dispatchBanCreated(licenseId, data);
      break;
    case "ban:deleted":
      await dispatchBanDeleted(licenseId, data);
      break;
    case "log:created":
      await dispatchServerLog(licenseId, data);
      break;
    case "player:joined":
      await dispatchPlayerConnection(licenseId, "joined", record(data.player) ?? {});
      break;
    case "player:left":
      await dispatchPlayerConnection(licenseId, "left", record(data.player) ?? {});
      break;
    case "security:anti_crack":
      await dispatchAntiCrack(licenseId, data);
      break;
    case "server:heartbeat":
      await dispatchHeartbeat(licenseId, data);
      break;
    case "server:health":
      await dispatchHealth(licenseId, data);
      break;
  }
}

function redactAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[depth-limited]";
  if (Array.isArray(value)) return value.slice(0, 100).map((entry) => redactAuditValue(entry, depth + 1));
  if (!value || typeof value !== "object") return value;

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    result[key] = /password|secret|token|webhook|licensekey|recovery|totp|authorization|code$/i.test(key)
      ? "[redacted]"
      : redactAuditValue(entry, depth + 1);
  }
  return result;
}

export const discordAuditMiddleware: RequestHandler = (req, res, next) => {
  const method = req.method.toUpperCase();
  const startedAt = Date.now();
  const skipDedicatedChannel = /^\/api\/(?:tickets|chat)(?:\/|$)/.test(req.originalUrl);

  res.on("finish", () => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(method) || !req.user) return;
    const body = redactAuditValue(req.body);
    const path = req.originalUrl.split("?")[0] ?? req.originalUrl;
    const licenseMatch = /\/licenses\/([^/]+)/.exec(path);
    let licenseId: string | null = null;
    if (licenseMatch?.[1]) {
      try {
        licenseId = decodeURIComponent(licenseMatch[1]);
      } catch {
        licenseId = licenseMatch[1];
      }
    }
    const pathParts = path.split("/").filter(Boolean);
    void db.auditEvent.create({
      data: {
        source: "PANEL",
        action: `${method} ${path}`,
        actorId: req.user.id,
        actorName: req.user.username,
        licenseId,
        targetType: pathParts[1] ?? null,
        targetId: pathParts[2] ?? null,
        statusCode: res.statusCode,
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent")?.slice(0, 1000) ?? null,
        metadata: {
          body: body as Prisma.InputJsonValue,
          query: redactAuditValue(req.query) as Prisma.InputJsonValue,
          durationMs: Date.now() - startedAt,
        },
      },
    }).catch((error) => {
      console.error("[audit] failed to persist panel action", error);
    });

    if (skipDedicatedChannel) return;
    enqueueGlobalDiscordLog("admin", {
      title: "Panel action",
      color: res.statusCode >= 400 ? 0xdc2626 : 0x3b82f6,
      fields: [
        { name: "Actor", value: req.user.username, inline: true },
        { name: "User ID", value: req.user.id, inline: true },
        { name: "Admin", value: req.user.isAdmin ? "Yes" : "No", inline: true },
        { name: "Request", value: `${method} ${req.originalUrl}`, inline: false },
        { name: "Status", value: String(res.statusCode), inline: true },
        { name: "IP", value: cleanText(req.ip), inline: true },
        { name: "User-Agent", value: cleanText(req.get("user-agent")), inline: false },
        { name: "Body", value: JSON.stringify(body, null, 2), inline: false },
        { name: "Duration", value: `${Date.now() - startedAt} ms`, inline: true },
      ],
    });
  });
  next();
};

export function ticketPanelUrl(ticketId: string): string {
  return `${PANEL_URL}/dashboard/admin/tickets?ticket=${encodeURIComponent(ticketId)}`;
}
