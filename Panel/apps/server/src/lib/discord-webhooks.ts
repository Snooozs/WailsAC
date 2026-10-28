import type { RequestHandler } from "express";
import { getInternalEvidenceToken } from "@wails/crypto";
import { db, type Prisma } from "@wails/database";
import {
  EVIDENCE_CAPTURE_ID_REGEX,
  LICENSE_WEBHOOK_SETTING_KEYS,
  type LicenseSettings,
} from "@wails/types";

import { withLicenseSettingsDefaults } from "./license-configuration.js";
import { serverCountry, serverCountryPhrase } from "./server-country.js";

type DiscordField = {
  name: string;
  value: string;
  inline?: boolean;
  /** Render the value in a code block (JSON bodies, check lists). */
  code?: boolean;
};

/**
 * One log message. Rendered as a Discord "components v2" card: an accent-colored container with
 * the Wails logo, the title as heading, short summary lines, compact fields, an optional quote,
 * evidence media, a spoiler block, a hint and link buttons.
 */
export type DiscordLogMessage = {
  title: string;
  description?: string;
  color?: number;
  fields?: DiscordField[];
  timestamp?: string;
  /** Smaller heading for high-volume events (joins, leaves). */
  compact?: boolean;
  /** Lines right under the title. Trusted markdown: callers escape user input with `md()`. */
  summary?: string[];
  /** Free text shown as a block quote, e.g. a ban reason. Escaped here. */
  quote?: string;
  /** Collapsed behind a spoiler as a code block, e.g. identifiers. */
  spoiler?: { label: string; body: string };
  hint?: string;
  links?: Array<{ label: string; url: string }>;
  /** Small trailing line, joined with " · ". Trusted markdown. */
  footer?: string[];
  /** Clip and screenshot fetched from ingress at delivery time and attached to the message. */
  evidence?: { licenseId: string; captureId: string; screenshotOnly?: boolean };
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
  | "admin"
  | "mailInbound"
  | "mailOutbound";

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
  mailInbound: "DISCORD_WEBHOOK_MAIL_INBOUND",
  mailOutbound: "DISCORD_WEBHOOK_MAIL_OUTBOUND",
};

const ALLOWED_DISCORD_HOSTS = new Set([
  "discord.com",
  "discordapp.com",
  "canary.discord.com",
  "ptb.discord.com",
]);

const DISCORD_WEBHOOK_PATH = /^\/api(?:\/v\d+)?\/webhooks\/\d{15,25}\/[A-Za-z0-9._-]{20,}$/;
const WEBHOOK_SETTING_KEYS = new Set<string>(LICENSE_WEBHOOK_SETTING_KEYS);
const MAX_QUEUE_SIZE = 10_000;
const MAX_ATTEMPTS = 3;
const LICENSE_CACHE_TTL_MS = 30_000;
const PANEL_URL = (process.env.WEB_URL ?? "https://wailsac.eu").replace(/\/$/, "");
const INGRESS_URL = (process.env.INGRESS_URL ?? "http://localhost:3002").replace(/\/$/, "");
// Discord fetches these itself, so they must be public even when WEB_URL points at a dev host.
const BRAND_LOGO_URL = "https://wailsac.eu/brand/wails-logo.png";
const AUTOMATIC_BANNER = "Wails Anticheat";
// routes/bans.ts stamps panel bans with this type; everything else came from the anticheat.
const MANUAL_DETECTION = "Manuell";

// Discord: 4000 characters across all text components of a components-v2 message, 10 MiB of
// attachments on a server without boosts. Evidence clips are capped at 1 MiB by ingress.
const MAX_MESSAGE_TEXT = 3_900;
const MAX_EVIDENCE_FILE_BYTES = 8 * 1024 * 1024;
const IS_COMPONENTS_V2 = 1 << 15;
const EVIDENCE_FILES = [
  { name: "clip.webm", type: "video/webm", description: "Evidence clip" },
  { name: "screenshot.webp", type: "image/webp", description: "First frame of the clip" },
] as const;

const COLORS = {
  ban: 0xe11d48,
  staffBan: 0xf97316,
  unban: 0x16a34a,
  join: 0x10b981,
  leave: 0x52525b,
  online: 0x16a34a,
  offline: 0xdc2626,
  warning: 0xeab308,
  critical: 0x7f1d1d,
} as const;

type WebhookJob = {
  url: string;
  message: DiscordLogMessage;
  mentionEveryone: boolean;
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
  return String(value).replace(/\u0000/g, "").replace(/```/g, "`​``");
}

function clamp(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

/** Escapes Discord markdown in user-controlled text (player names, reasons), so a crafted name
 * cannot inject a heading, a masked link or a fake button label into a log message. */
function md(value: unknown, fallback = "—"): string {
  return cleanText(value, fallback).replace(/[\\*_~`|>#[\]()<@:-]/g, "\\$&").replace(/\s+/g, " ").trim();
}

/** Text that goes inside a code block. `cleanText` already defuses ```; a spoiler around the block
 * additionally must not be closed early by `||` inside it. */
function codeText(value: unknown): string {
  return cleanText(value, "").replace(/\|\|/g, "|​|");
}

function discordTime(value: unknown, style: "R" | "f" = "R"): string | null {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;
}

function humanizeDetection(value: string): string {
  if (value === MANUAL_DETECTION) return "Manual";
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function playtime(seconds: number): string {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

function positionText(value: unknown): string | null {
  const position = record(value);
  if (!position) return null;
  const coords = [position.x, position.y, position.z].map(Number);
  return coords.every(Number.isFinite) ? coords.map((n) => Math.round(n)).join(", ") : null;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

type TextPart = { body: string; wrap: (body: string) => string; min: number };

/** Builds the components-v2 payload. Text is assembled as parts first so the total can be kept
 * under Discord's per-message limit by shortening the longest bodies, never by cutting a wrapper
 * (an unclosed code block or spoiler would swallow the rest of the message). */
export function renderDiscordPayload(
  message: DiscordLogMessage,
  mentionEveryone: boolean,
  attachedEvidence: ReadonlyArray<(typeof EVIDENCE_FILES)[number]> = [],
) {
  const heading = message.compact ? "###" : "##";
  const header: TextPart = {
    body: [md(message.title), ...(message.summary ?? [])].join("\n"),
    wrap: (body) => {
      const [title = "", ...rest] = body.split("\n");
      return [`${heading} ${title}`, ...rest].join("\n");
    },
    min: 60,
  };

  const fields = (message.fields ?? []).slice(0, 25);
  const inline = fields.filter((field) => field.inline && !field.code);
  const block = fields.filter((field) => !field.inline || field.code);
  const parts: Array<{ slot: "description" | "inline" | "field" | "quote" | "spoiler" | "hint"; part: TextPart }> = [];

  if (message.description) {
    parts.push({ slot: "description", part: { body: cleanText(message.description), wrap: (b) => b, min: 80 } });
  }
  if (inline.length) {
    parts.push({
      slot: "inline",
      part: {
        body: inline.map((field) => `**${md(field.name)}** ${md(field.value)}`).join("　·　"),
        wrap: (b) => b,
        min: 80,
      },
    });
  }
  for (const field of block) {
    const name = md(field.name);
    parts.push({
      slot: "field",
      part: field.code
        ? { body: codeText(field.value), wrap: (b) => `**${name}**\n\`\`\`\n${b}\n\`\`\``, min: 40 }
        : { body: cleanText(field.value), wrap: (b) => `**${name}**\n${b}`, min: 40 },
    });
  }
  if (message.quote) {
    parts.push({
      slot: "quote",
      part: {
        body: cleanText(message.quote).replace(/\s+/g, " ").trim(),
        wrap: (b) => `> ${md(b)}`,
        min: 60,
      },
    });
  }
  if (message.spoiler) {
    const label = md(message.spoiler.label);
    parts.push({
      slot: "spoiler",
      part: { body: codeText(message.spoiler.body), wrap: (b) => `-# ${label}\n||\`\`\`yaml\n${b}\n\`\`\`||`, min: 40 },
    });
  }
  if (message.hint) parts.push({ slot: "hint", part: { body: message.hint, wrap: (b) => `-# ${b}`, min: 40 } });

  const time = discordTime(message.timestamp ?? new Date().toISOString(), "f");
  const footer: TextPart = {
    body: ["Wails Anticheat", ...(message.footer ?? []), ...(time ? [time] : [])].join(" · "),
    wrap: (b) => `-# ${b}`,
    min: 40,
  };

  const all = [header, ...parts.map((entry) => entry.part), footer];
  const total = () => all.reduce((sum, part) => sum + part.wrap(part.body).length, mentionEveryone ? 10 : 0);
  for (let guard = 0; total() > MAX_MESSAGE_TEXT && guard < 50; guard += 1) {
    const longest = all.reduce((a, b) => (b.body.length - b.min > a.body.length - a.min ? b : a));
    if (longest.body.length <= longest.min) break;
    longest.body = clamp(longest.body, Math.max(longest.min, longest.body.length - (total() - MAX_MESSAGE_TEXT) - 1));
  }

  const text = (part: TextPart) => ({ type: 10, content: part.wrap(part.body) });
  const container: unknown[] = [
    {
      type: 9,
      components: [text(header)],
      accessory: { type: 11, media: { url: BRAND_LOGO_URL } },
    },
  ];
  const beforeMedia = parts.filter((entry) => entry.slot !== "spoiler" && entry.slot !== "hint");
  const afterMedia = parts.filter((entry) => entry.slot === "spoiler" || entry.slot === "hint");
  if (beforeMedia.length) container.push({ type: 14, spacing: 1, divider: true });
  for (const entry of beforeMedia) container.push(text(entry.part));
  if (attachedEvidence.length) {
    container.push({
      type: 12,
      items: attachedEvidence.map((file) => ({ media: { url: `attachment://${file.name}` }, description: file.description })),
    });
  }
  for (const entry of afterMedia) container.push(text(entry.part));
  const links = (message.links ?? []).filter((entry) => isHttpsUrl(entry.url)).slice(0, 5);
  if (links.length) {
    container.push({
      type: 1,
      components: links.map((entry) => ({ type: 2, style: 5, label: clamp(entry.label, 80), url: entry.url })),
    });
  }
  container.push(text(footer));

  return {
    username: "Wails Anticheat",
    avatar_url: BRAND_LOGO_URL,
    flags: IS_COMPONENTS_V2,
    allowed_mentions: { parse: mentionEveryone ? ["everyone"] : [] },
    components: [
      ...(mentionEveryone ? [{ type: 10, content: "@everyone" }] : []),
      { type: 17, accent_color: message.color ?? COLORS.ban, components: container },
    ],
    ...(attachedEvidence.length
      ? { attachments: attachedEvidence.map((file, id) => ({ id, filename: file.name })) }
      : {}),
  };
}

/** Only anti-crack pings the channel. Everything else - bans, unbans, connections, chat, tickets,
 * server and admin events - is routine traffic that nobody wants to be woken up for, and an
 * @everyone on every one of them trains people to mute the channel, which defeats the ping on the
 * one event that does matter. An empty `parse` list also suppresses mentions that happen to appear
 * inside a log message, so a crafted player name cannot ping the channel through a routine log. */
const MENTION_EVERYONE_GLOBAL_WEBHOOK: GlobalDiscordWebhook = "antiCrack";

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
  webhookQueue.push({ url, message, mentionEveryone });
  ensureQueueDrain();
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Fetched per delivery instead of at enqueue time, so the queue never holds video bytes. A file
 * that is missing or too large is left out; the message still goes out without it. */
async function fetchEvidenceFiles(evidence: NonNullable<DiscordLogMessage["evidence"]>) {
  const token = getInternalEvidenceToken();
  if (!token) return [];
  const files: Array<{ file: (typeof EVIDENCE_FILES)[number]; data: Uint8Array }> = [];
  for (const file of EVIDENCE_FILES) {
    if (evidence.screenshotOnly && file.name !== "screenshot.webp") continue;
    try {
      const response = await fetch(
        `${INGRESS_URL}/evidence/${encodeURIComponent(evidence.licenseId)}/${encodeURIComponent(evidence.captureId)}/${file.name}`,
        { headers: { "x-wails-evidence-token": token }, signal: AbortSignal.timeout(10_000) },
      );
      if (!response.ok) continue;
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength > 0 && data.byteLength <= MAX_EVIDENCE_FILE_BYTES) files.push({ file, data });
    } catch {
      // Evidence is a convenience in the channel; the ban record and the panel keep it.
    }
  }
  return files;
}

async function deliverWebhook(job: WebhookJob): Promise<void> {
  const target = new URL(job.url);
  target.searchParams.set("wait", "true");
  target.searchParams.set("with_components", "true");

  const evidence = job.message.evidence ? await fetchEvidenceFiles(job.message.evidence) : [];
  const payload = renderDiscordPayload(job.message, job.mentionEveryone, evidence.map((entry) => entry.file));
  const request = (): RequestInit => {
    if (!evidence.length) {
      return { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
    }
    // Rebuilt per attempt: a consumed multipart body cannot be sent twice.
    const form = new FormData();
    form.append("payload_json", JSON.stringify(payload));
    evidence.forEach(({ file, data }, id) => form.append(`files[${id}]`, new Blob([data], { type: file.type }), file.name));
    return { body: form };
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(target, {
        method: "POST",
        redirect: "error",
        ...request(),
        signal: AbortSignal.timeout(evidence.length ? 30_000 : 10_000),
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

/** License ID always, the server IP only with ShowIpAddress. */
function serverFooter(context: LicenseWebhookContext): string[] {
  return [
    `License ${md(context.id)}`,
    ...(context.settings.ShowIpAddress === true && context.serverIp ? [`Server ${md(context.serverIp)}`] : []),
  ];
}

function panelLink(context: LicenseWebhookContext, page = "") {
  return `${PANEL_URL}/dashboard/server/${encodeURIComponent(context.id)}${page}`;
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
  primaryLicense?: string | null,
): string {
  const lines = identifiers
    .filter((identifier) => showIpAddress || identifier.type.toUpperCase() !== "IP")
    .map((identifier) => identifier.value.includes(":")
      ? identifier.value
      : `${identifier.type.toLowerCase()}:${identifier.value}`);
  if (primaryLicense && !lines.includes(primaryLicense)) lines.unshift(primaryLicense);
  return lines.length ? lines.join("\n") : "none";
}

function banDetails(value: unknown) {
  const ban = record(value);
  if (!ban) return null;
  const player = record(ban.player);
  const optional = (entry: unknown) => (typeof entry === "string" && entry ? entry : null);
  const date = (entry: unknown) => (entry instanceof Date ? entry.toISOString() : optional(entry));
  return {
    id: cleanText(ban.id),
    playerId: cleanText(ban.playerId),
    playerName: cleanText(ban.playerName ?? player?.playerName),
    playerLicense: optional(player?.playerLicense),
    reason: cleanText(ban.reason),
    detectionType: cleanText(ban.detectionType),
    bannedBy: cleanText(ban.bannedBy, AUTOMATIC_BANNER),
    bannedAt: date(ban.bannedAt) ?? new Date().toISOString(),
    expiresAt: date(ban.expiresAt),
    evidenceUrl: optional(ban.evidenceUrl),
    evidenceHash: optional(ban.evidenceHash),
    ruleVersion: optional(ban.ruleVersion),
    identifiers: identifierList(ban.identifiers ?? player?.identifiers),
  };
}

type BanDetails = NonNullable<ReturnType<typeof banDetails>>;

function discordUserId(identifiers: BanDetails["identifiers"]): string | undefined {
  for (const identifier of identifiers) {
    const match = /^(?:discord:)?(\d{15,25})$/.exec(identifier.value);
    if (match && (identifier.type.toUpperCase() === "DISCORD" || identifier.value.startsWith("discord:"))) return match[1];
  }
  return undefined;
}

/** "Permanent", or the ban length rounded to whole days (hours below a day). */
function banDuration(bannedAt: string, expiresAt: string | null): string {
  if (!expiresAt) return "Permanent";
  const ms = new Date(expiresAt).getTime() - new Date(bannedAt).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return md(expiresAt);
  const hours = Math.max(1, Math.round(ms / 3_600_000));
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** Owner decision 2026-10-03: the public ban channel shows the player name, the player's Discord,
 * the server's country (never its name), when and for how long, the detection category, the
 * screenshot and the time. Automatic bans only. Nothing else: no reason (detection internals),
 * no server name, no other identifiers, no clip. */
function publicBanMessage(context: LicenseWebhookContext, ban: BanDetails, country: string | null): DiscordLogMessage {
  const evidence = evidenceRef(context.id, ban.evidenceUrl);
  const discordId = discordUserId(ban.identifiers);
  const banned = discordTime(ban.bannedAt) ?? md(ban.bannedAt);
  const server = serverCountryPhrase(country);
  return {
    title: ban.playerName,
    summary: [
      ...(discordId ? [`Discord <@${discordId}>`] : []),
      `**Banned**${server ? ` on ${server}` : ""} ${banned}`,
      `**Duration:** ${banDuration(ban.bannedAt, ban.expiresAt)}`,
    ],
    color: COLORS.ban,
    fields: [{ name: "Detection", value: humanizeDetection(ban.detectionType), inline: true }],
    ...(evidence ? { evidence: { ...evidence, screenshotOnly: true } } : {}),
    timestamp: ban.bannedAt,
  };
}

/** The evidence URL is the panel's authenticated proxy; only its capture ID is needed to fetch the
 * files from ingress. Anything that does not match this license exactly attaches nothing. */
function evidenceRef(licenseId: string, evidenceUrl: string | null) {
  if (!evidenceUrl) return undefined;
  let pathname: string;
  try {
    pathname = new URL(evidenceUrl).pathname;
  } catch {
    return undefined;
  }
  const match = /^\/api\/licenses\/([^/]+)\/evidence\/([^/]+)$/.exec(pathname);
  if (!match || decodeURIComponent(match[1]!) !== licenseId) return undefined;
  const captureId = decodeURIComponent(match[2]!);
  return EVIDENCE_CAPTURE_ID_REGEX.test(captureId) ? { licenseId, captureId } : undefined;
}

function banMessage(context: LicenseWebhookContext, ban: BanDetails): DiscordLogMessage {
  const automatic = ban.detectionType !== MANUAL_DETECTION;
  const bannedLine = `**Banned** on **${md(context.serverName)}** ${discordTime(ban.bannedAt) ?? md(ban.bannedAt)}`
    + (automatic ? "" : ` by **${md(ban.bannedBy)}**`);
  // A timed ban gets its expiry as a live Discord timestamp in the summary; field values are
  // escaped plain text and could not carry one.
  const expiresLine = ban.expiresAt ? `Expires ${discordTime(ban.expiresAt) ?? md(ban.expiresAt)}` : null;
  return {
    title: ban.playerName,
    color: automatic ? COLORS.ban : COLORS.staffBan,
    summary: expiresLine ? [bannedLine, expiresLine] : [bannedLine],
    fields: [
      { name: "Detection", value: humanizeDetection(ban.detectionType), inline: true },
      ...(expiresLine ? [] : [{ name: "Expires", value: "Permanent", inline: true }]),
      { name: "By", value: ban.bannedBy, inline: true },
    ],
    quote: ban.reason,
    evidence: evidenceRef(context.id, ban.evidenceUrl),
    spoiler: {
      label: "Identifiers",
      body: identifiersText(ban.identifiers, context.settings.ShowIpAddress === true, ban.playerLicense),
    },
    ...(automatic
      ? { hint: "Nothing to do, the player is already off your server. Looks wrong? Review it and unban in one click." }
      : {}),
    links: [
      { label: "Review & unban", url: panelLink(context, "/bans") },
      ...(ban.evidenceUrl ? [{ label: "Watch clip", url: ban.evidenceUrl }] : []),
      { label: "Player history", url: panelLink(context, "/players") },
    ],
    footer: [
      `Ban ${md(ban.id)}`,
      `Player ${md(ban.playerId)}`,
      ...(ban.ruleVersion ? [`Rule ${md(ban.ruleVersion)}`] : []),
      ...(ban.evidenceHash ? [`sha256 ${md(ban.evidenceHash.slice(0, 12))}…`] : []),
      ...serverFooter(context),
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

  // Clip and screenshot go to the server owner's own channel and the staff channel, never to the
  // public ban channel. They are uploaded to Discord, so that copy outlives an unban.
  const internal = banMessage(context, ban);
  enqueueGlobalDiscordLog("bans", internal);
  licenseWebhook(context, "MainWebhook", internal);

  // Owner decision 2026-10-03: staff bans are a server's own business and stay out of the public feed.
  if (process.env[GLOBAL_WEBHOOK_ENV.publicBans] && ban.detectionType !== MANUAL_DETECTION) {
    const country = await serverCountry(context.serverIp).catch(() => null);
    enqueueGlobalDiscordLog("publicBans", publicBanMessage(context, ban, country));
  }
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

  const revokedAt = ban.revokedAt?.toISOString() ?? new Date().toISOString();
  const message: DiscordLogMessage = {
    title: ban.player.playerName,
    color: COLORS.unban,
    summary: [
      `**Unbanned** on **${md(context.serverName)}** ${discordTime(revokedAt)}${ban.revokedBy ? ` by **${md(ban.revokedBy)}**` : ""}`,
      `Was banned for **${md(humanizeDetection(ban.detectionType))}** ${discordTime(ban.bannedAt) ?? ""}`.trim(),
    ],
    quote: ban.reason,
    spoiler: {
      label: "Identifiers",
      body: identifiersText(ban.identifiers, context.settings.ShowIpAddress === true, ban.player.playerLicense),
    },
    links: [{ label: "Open bans", url: panelLink(context, "/bans") }],
    footer: [`Ban ${md(ban.id)}`, `Player ${md(ban.playerId)}`, ...serverFooter(context)],
    timestamp: revokedAt,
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

  const severity = cleanText(log.severity);
  const createdAt = cleanText(log.createdAt, new Date().toISOString());
  const message: DiscordLogMessage = {
    title: cleanText(log.category),
    compact: true,
    color: severity === "critical" ? COLORS.critical : severity === "detection" ? COLORS.ban : COLORS.warning,
    summary: [
      `**${md(severity.charAt(0).toUpperCase() + severity.slice(1))}** on **${md(context.serverName)}** ${discordTime(createdAt) ?? ""}`.trim(),
      ...(log.playerName ? [`-# Player **${md(log.playerName)}**`] : []),
    ],
    quote: cleanText(log.message),
    links: [{ label: "Open logs", url: panelLink(context, "/logs") }],
    footer: serverFooter(context),
    timestamp: createdAt,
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

  const context = await licenseContext(licenseId);
  if (!context) return;
  // The message below is built from a player row with every identifier, and a joining player's row
  // can take up to three seconds to appear. Nothing is sent without a destination, so a server with
  // neither the global players channel nor a connections webhook of its own skips the lookups.
  const globalSink = Boolean(process.env[GLOBAL_WEBHOOK_ENV.players]);
  const licenseSink = context.settings.EnableDiscordLogs === true
    && context.settings.LogConnectionsToDiscord === true
    && typeof context.settings.ConnectionsWebhook === "string"
    && context.settings.ConnectionsWebhook !== "";
  if (!globalSink && !licenseSink) return;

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

  const details = [
    `ID **${md(value.id)}**`,
    ...(value.ping !== undefined ? [`**${md(value.ping)} ms**`] : []),
    `${playtime(player?.playTimeSeconds ?? 0)} played`,
  ];
  const state = [
    `Health ${md(value.health)} / Armor ${md(value.armor)}`,
    md(value.status),
    ...(positionText(value.position) ? [`Position ${positionText(value.position)}`] : []),
  ];
  const message: DiscordLogMessage = {
    title: cleanText(value.name ?? player?.playerName),
    compact: true,
    color: action === "joined" ? COLORS.join : COLORS.leave,
    summary: [
      `${action === "joined" ? "Joined" : "Left"} **${md(context.serverName)}** ${discordTime(new Date())}`,
      `-# ${details.join(" · ")}`,
      `-# ${state.join(" · ")}`,
    ],
    spoiler: {
      label: "Identifiers",
      body: identifiersText(player?.identifiers ?? [], context.settings.ShowIpAddress === true, playerLicense),
    },
    footer: serverFooter(context),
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
    color: COLORS.critical,
    summary: [`On **${md(context.serverName)}** ${discordTime(data.detectedAt) ?? md(data.detectedAt)}`],
    fields: [{ name: "Action", value: cleanText(data.action), inline: true }],
    quote: cleanText(data.reason),
    footer: serverFooter(context),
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
  const players = `**${md(info.playerCount)} / ${md(info.maxSlots)}** players`;
  const message: DiscordLogMessage = info.isOnline
    ? {
        title: context.serverName,
        compact: true,
        color: COLORS.online,
        summary: [`**Online** and protected ${discordTime(new Date())}`, `-# ${players} · version **${md(info.version)}**`],
        footer: serverFooter(context),
      }
    : {
        title: context.serverName,
        color: COLORS.offline,
        summary: [`**Offline**, lost the connection to Wails ${discordTime(new Date())}`, `Last seen with ${players}.`],
        hint: "Players can't join while the anticheat is offline. Usually a restart, check your server console if it stays offline.",
        links: [{ label: "Open dashboard", url: panelLink(context) }],
        footer: serverFooter(context),
      };
  enqueueGlobalDiscordLog("server", message);
  licenseWebhook(context, "CommunityLogsWebhook", message);
}

async function dispatchHealth(licenseId: string, data: Record<string, unknown>) {
  const checks = record(data.checks);
  if (!checks) return;
  const signature = JSON.stringify(checks);
  if (serverHealthState.get(licenseId) === signature) return;
  serverHealthState.set(licenseId, signature);
  const entries = Object.entries(checks);
  const failed = entries.filter(([, passed]) => passed !== true);
  if (failed.length === 0) return;
  const context = await licenseContext(licenseId);
  if (!context) return;
  const message: DiscordLogMessage = {
    title: "Server health check failed",
    color: COLORS.warning,
    summary: [
      `**${failed.length} of ${entries.length}** self-checks failed on **${md(context.serverName)}**, version **${md(data.version)}**`,
    ],
    fields: [
      { name: "Failed checks", value: failed.map(([name]) => `✗ ${name}`).join("\n"), code: true },
      { name: "All checks", value: JSON.stringify(checks, null, 2), code: true },
    ],
    links: [{ label: "Open dashboard", url: panelLink(context) }],
    footer: serverFooter(context),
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

// A heartbeat, not an action: an open Players page renews its screenshot lease every few seconds, which
// would otherwise fill the audit ledger and the admin Discord channel with one row per renewal.
const UNAUDITED_PANEL_ROUTES = /^\/api\/licenses\/[^/]+\/screenshots\/lease$/;

// Mail bodies stay out of the ledger and the admin channel: who wrote to whom and about what is
// enough to audit, and the text itself is already stored with the message.
const MAIL_CONTENT_ROUTES = /^\/api\/admin\/mail(?:\/|$)/;
const MAIL_AUDIT_FIELDS = ["to", "cc", "subject", "replyToId", "read", "archived", "spam"] as const;

function mailAuditBody(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const source = body as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const key of MAIL_AUDIT_FIELDS) if (source[key] !== undefined) kept[key] = source[key];
  if (typeof source.text === "string") kept.textLength = source.text.length;
  return kept;
}

export const discordAuditMiddleware: RequestHandler = (req, res, next) => {
  const method = req.method.toUpperCase();
  const startedAt = Date.now();
  if (UNAUDITED_PANEL_ROUTES.test(req.originalUrl.split("?")[0] ?? "")) return next();
  const skipDedicatedChannel = /^\/api\/(?:tickets|chat)(?:\/|$)/.test(req.originalUrl);

  res.on("finish", () => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(method) || !req.user) return;
    const path = req.originalUrl.split("?")[0] ?? req.originalUrl;
    const body = redactAuditValue(MAIL_CONTENT_ROUTES.test(path) ? mailAuditBody(req.body) : req.body);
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
      title: `${method} ${req.originalUrl}`,
      color: res.statusCode >= 400 ? COLORS.offline : 0x3b82f6,
      summary: [
        `**${md(req.user.username)}**${req.user.isAdmin ? " (admin)" : ""} · **${res.statusCode}** · ${Date.now() - startedAt} ms`,
      ],
      fields: [
        { name: "User ID", value: req.user.id, inline: true },
        { name: "IP", value: cleanText(req.ip), inline: true },
        { name: "User-Agent", value: cleanText(req.get("user-agent")), inline: false },
        { name: "Body", value: JSON.stringify(body, null, 2), code: true },
      ],
    });
  });
  next();
};
