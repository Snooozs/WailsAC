import type { EmailLocale } from "@wails/types";
import type { OptionalMailCategory } from "./unsubscribe.js";

/** Automatic mails. Every template renders a plain-text and an HTML part from the same blocks, so
 * the two never drift. All values are escaped here; templates never build HTML themselves.
 *
 * Customer-visible text: like the panel, these mails never explain how detection works. */

export type RenderedMail = { subject: string; text: string; html: string };

type Block =
  | { type: "p"; text: string }
  | { type: "facts"; rows: Array<[string, string]> }
  | { type: "list"; items: string[] }
  | { type: "quote"; text: string }
  | { type: "button"; label: string; url: string }
  | { type: "note"; text: string };

export type MailFooter = {
  /** Unsubscribe link for an optional category; absent for notices that always go out. */
  unsubscribeUrl?: string;
  settingsUrl: string;
};

const RED = "#dc2626";
const FONT = "Arial,Helvetica,sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Server names and other customer input go into subjects and headers: no line breaks, bounded. */
export function oneLine(value: string, max = 80): string {
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function safeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : "#";
  } catch {
    return "#";
  }
}

function renderHtml(subject: string, preheader: string, heading: string, blocks: Block[], footerLines: string[], locale: EmailLocale): string {
  const rows: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "p":
        rows.push(`<tr><td style="padding:12px 28px 0;font:15px/1.6 ${FONT};color:#27272a;">${escapeHtml(block.text)}</td></tr>`);
        break;
      case "note":
        rows.push(`<tr><td style="padding:12px 28px 0;font:13px/1.5 ${FONT};color:#71717a;">${escapeHtml(block.text)}</td></tr>`);
        break;
      case "quote":
        rows.push(
          `<tr><td style="padding:12px 28px 0;"><div style="border-left:3px solid ${RED};padding:8px 12px;background:#fafafa;font:14px/1.5 ${FONT};color:#3f3f46;white-space:pre-wrap;">${escapeHtml(block.text)}</div></td></tr>`,
        );
        break;
      case "list":
        rows.push(
          `<tr><td style="padding:12px 28px 0;font:15px/1.6 ${FONT};color:#27272a;"><ul style="margin:0;padding-left:20px;">${block.items
            .map((item) => `<li style="margin:4px 0;">${escapeHtml(item)}</li>`)
            .join("")}</ul></td></tr>`,
        );
        break;
      case "facts":
        rows.push(
          `<tr><td style="padding:12px 28px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e4e4e7;">${block.rows
            .map(
              ([label, value], index) =>
                `<tr><td style="padding:8px 12px;${index > 0 ? "border-top:1px solid #e4e4e7;" : ""}font:13px/1.4 ${FONT};color:#71717a;width:40%;">${escapeHtml(label)}</td><td style="padding:8px 12px;${index > 0 ? "border-top:1px solid #e4e4e7;" : ""}font:14px/1.4 ${FONT};color:#18181b;">${escapeHtml(value)}</td></tr>`,
            )
            .join("")}</table></td></tr>`,
        );
        break;
      case "button":
        rows.push(
          `<tr><td style="padding:20px 28px 0;"><a href="${escapeHtml(safeUrl(block.url))}" style="display:inline-block;background:${RED};color:#ffffff;text-decoration:none;padding:10px 18px;font:600 14px/1 ${FONT};">${escapeHtml(block.label)}</a></td></tr>`,
        );
        break;
    }
  }
  const footer = footerLines.map((line) => linkify(line)).join("<br>");
  return [
    `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>`,
    `<body style="margin:0;padding:0;background:#f4f4f5;">`,
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px;"><tr><td align="center">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-top:4px solid ${RED};">`,
    `<tr><td style="padding:24px 28px 8px;font:700 12px/1.4 ${FONT};letter-spacing:.12em;text-transform:uppercase;color:${RED};">Wails Anticheat</td></tr>`,
    `<tr><td style="padding:0 28px;font:700 20px/1.35 ${FONT};color:#18181b;">${escapeHtml(heading)}</td></tr>`,
    ...rows,
    `<tr><td style="padding:24px 28px 24px;"><div style="border-top:1px solid #e4e4e7;padding-top:16px;font:12px/1.6 ${FONT};color:#71717a;">${footer}</div></td></tr>`,
    `</table></td></tr></table></body></html>`,
  ].join("");
}

/** Footer lines are plain text with bare URLs; only those URLs become links. */
function linkify(line: string): string {
  const parts = line.split(/(https?:\/\/\S+)/);
  return parts
    .map((part, index) =>
      index % 2 === 1
        ? `<a href="${escapeHtml(safeUrl(part))}" style="color:#71717a;">${escapeHtml(part)}</a>`
        : escapeHtml(part),
    )
    .join("");
}

function renderText(heading: string, blocks: Block[], footerLines: string[]): string {
  const out: string[] = [heading, ""];
  for (const block of blocks) {
    switch (block.type) {
      case "p":
      case "note":
        out.push(block.text, "");
        break;
      case "quote":
        out.push(...block.text.split("\n").map((line) => `> ${line}`), "");
        break;
      case "list":
        out.push(...block.items.map((item) => `- ${item}`), "");
        break;
      case "facts":
        out.push(...block.rows.map(([label, value]) => `${label}: ${value}`), "");
        break;
      case "button":
        out.push(`${block.label}: ${block.url}`, "");
        break;
    }
  }
  out.push("--", "Wails Anticheat", ...footerLines);
  return out.join("\n");
}

function compose(
  locale: EmailLocale,
  subject: string,
  heading: string,
  blocks: Block[],
  footer: MailFooter,
  reason: "optional" | "always",
): RenderedMail {
  const t = STRINGS[locale];
  const footerLines =
    reason === "optional" && footer.unsubscribeUrl
      ? [t.footerOptional, `${t.unsubscribe}: ${footer.unsubscribeUrl}`, `${t.settings}: ${footer.settingsUrl}`]
      : [t.footerAlways, `${t.settings}: ${footer.settingsUrl}`];
  const preheader = blocks.find((block): block is Extract<Block, { type: "p" }> => block.type === "p")?.text ?? heading;
  return {
    subject: oneLine(subject, 160),
    text: renderText(heading, blocks, footerLines),
    html: renderHtml(subject, preheader, heading, blocks, footerLines, locale),
  };
}

const STRINGS = {
  en: {
    footerOptional: "You get this email because it is turned on in your Wails account.",
    footerAlways: "This is a notice about your Wails account and is always sent.",
    unsubscribe: "Stop these emails",
    settings: "Email settings",
    openPanel: "Open the panel",
    openServer: "Open the server",
    openDocs: "Read the docs",
    server: "Server",
    licenseType: "License",
    endsOn: "Ends on",
    endedOn: "Ended on",
    validUntil: "Valid until",
    noEnd: "No end date",
    lastSeen: "Last seen",
    rights: "Rights",
    noRights: "View only",
    time: "Time",
    keyName: "Key name",
    status: "Status",
    online: "Online",
    offline: "Offline",
    joins: "Player joins",
    uniquePlayers: "Different players",
    bans: "Bans",
    discord: "Discord",
  },
  de: {
    footerOptional: "Du bekommst diese E-Mail, weil sie in deinem Wails-Konto eingeschaltet ist.",
    footerAlways: "Das ist ein Hinweis zu deinem Wails-Konto und wird immer verschickt.",
    unsubscribe: "Diese E-Mails abbestellen",
    settings: "E-Mail-Einstellungen",
    openPanel: "Panel öffnen",
    openServer: "Server öffnen",
    openDocs: "Zur Anleitung",
    server: "Server",
    licenseType: "Lizenz",
    endsOn: "Endet am",
    endedOn: "Endete am",
    validUntil: "Gültig bis",
    noEnd: "Kein Enddatum",
    lastSeen: "Zuletzt gesehen",
    rights: "Rechte",
    noRights: "Nur ansehen",
    time: "Zeit",
    keyName: "Key-Name",
    status: "Status",
    online: "Online",
    offline: "Offline",
    joins: "Spieler-Joins",
    uniquePlayers: "Verschiedene Spieler",
    bans: "Bans",
    discord: "Discord",
  },
} as const;

const PERMISSION_LABELS: Record<EmailLocale, Record<string, string>> = {
  en: {
    ALL: "Full access",
    MANAGE_ADMINS: "Manage team",
    MANAGE_BANS: "Bans",
    PLAYERS_LOOKUP: "Player lookup",
    VIEW_LOGS: "Logs",
    RUN_COMMANDS: "Console commands",
    CONFIGURATION: "Configuration",
    INGAME_PANEL: "In-game panel",
  },
  de: {
    ALL: "Voller Zugriff",
    MANAGE_ADMINS: "Team verwalten",
    MANAGE_BANS: "Bans",
    PLAYERS_LOOKUP: "Spielersuche",
    VIEW_LOGS: "Logs",
    RUN_COMMANDS: "Konsolenbefehle",
    CONFIGURATION: "Konfiguration",
    INGAME_PANEL: "Ingame-Panel",
  },
};

export function licenseTypeLabel(type: string, locale: EmailLocale): string {
  if (type === "TRIAL") return locale === "de" ? "Testlizenz" : "Trial";
  if (type === "LIFETIME") return "Lifetime";
  return type.charAt(0) + type.slice(1).toLowerCase();
}

export function formatMailDate(value: string | Date, locale: EmailLocale, withTime = true): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const formatted = new Intl.DateTimeFormat(locale === "de" ? "de-DE" : "en-GB", {
    timeZone: "Europe/Berlin",
    dateStyle: "long",
    ...(withTime ? { timeStyle: "short" as const } : {}),
  }).format(date);
  return withTime ? `${formatted} (Berlin)` : formatted;
}

function permissionList(permissions: string[], locale: EmailLocale): string {
  if (permissions.length === 0) return STRINGS[locale].noRights;
  return permissions.map((permission) => PERMISSION_LABELS[locale][permission] ?? permission).join(", ");
}

export type MailUrls = { web: string; discord: string };

export type TemplateData = {
  license_expiry: {
    serverName: string;
    licenseId: string;
    licenseType: string;
    expiresAt: string;
    stage: "7d" | "1d" | "ended";
  };
  license_redeemed: { licenseId: string; licenseType: string; expiresAt: string | null };
  server_offline: { serverName: string; licenseId: string; lastSeenAt: string; minutes: number };
  protection_paused: { serverName: string; licenseId: string; at: string; message: string };
  member_added: { serverName: string; actorName: string; permissions: string[] };
  member_updated: { serverName: string; actorName: string; permissions: string[] };
  member_removed: { serverName: string; actorName: string };
  team_changed: { serverName: string; licenseId: string; actorName: string; memberName: string; change: "added" | "updated" | "removed" };
  api_key_created: { name: string; serverName: string; at: string };
  two_factor_changed: { enabled: boolean; at: string };
  weekly_digest: {
    from: string;
    to: string;
    servers: Array<{
      name: string;
      online: boolean;
      joins: number;
      uniquePlayers: number;
      bans: number;
      expiresAt: string | null;
    }>;
  };
};

export type TemplateId = keyof TemplateData;

export const TEMPLATE_CATEGORY: Record<TemplateId, OptionalMailCategory | null> = {
  license_expiry: "licenseReminders",
  license_redeemed: null,
  server_offline: "serverAlerts",
  protection_paused: "serverAlerts",
  member_added: null,
  member_updated: null,
  member_removed: null,
  team_changed: null,
  api_key_created: null,
  two_factor_changed: null,
  weekly_digest: "weeklyDigest",
};

type Renderer<T> = (data: T, locale: EmailLocale, urls: MailUrls, footer: MailFooter) => RenderedMail;

const RENDERERS: { [K in TemplateId]: Renderer<TemplateData[K]> } = {
  license_expiry(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const server = oneLine(data.serverName);
    const date = formatMailDate(data.expiresAt, locale);
    const type = licenseTypeLabel(data.licenseType, locale);
    const de = locale === "de";
    const ended = data.stage === "ended";
    const subject = ended
      ? de ? `Deine Wails-Lizenz für ${server} ist abgelaufen` : `Your Wails license for ${server} has ended`
      : data.stage === "1d"
        ? de ? `Deine Wails-Lizenz für ${server} endet in den nächsten 24 Stunden` : `Your Wails license for ${server} ends within 24 hours`
        : de ? `Deine Wails-Lizenz für ${server} endet bald` : `Your Wails license for ${server} ends soon`;
    const blocks: Block[] = ended
      ? [
          {
            type: "p",
            text: de
              ? `Deine Lizenz (${type}) für ${server} ist abgelaufen. Wails schützt den Server nicht mehr, und solange Wails noch gestartet wird, kann niemand joinen.`
              : `Your ${type} license for ${server} has ended. Wails no longer protects the server, and while Wails is still started, players can't join.`,
          },
          {
            type: "p",
            text: de
              ? "Nimm \"ensure Wails\" aus deiner server.cfg, wenn du Wails nicht weiter nutzt. Wenn das ein Fehler ist, öffne ein Ticket auf unserem Discord."
              : "Remove \"ensure Wails\" from your server.cfg if you don't use Wails any more. If this is a mistake, open a ticket on our Discord.",
          },
        ]
      : [
          {
            type: "p",
            text: de
              ? `Deine Lizenz (${type}) für ${server} endet am ${date}.`
              : `Your ${type} license for ${server} ends on ${date}.`,
          },
          {
            type: "p",
            text: de
              ? "Danach schützt Wails den Server nicht mehr: neue Spieler können nicht mehr joinen und Spieler, die online sind, werden getrennt. Wenn du nicht weitermachen willst, nimm vorher \"ensure Wails\" aus deiner server.cfg."
              : "After that, Wails stops protecting the server: new players can no longer join and players who are online get disconnected. If you don't plan to continue, remove \"ensure Wails\" from your server.cfg before then.",
          },
          {
            type: "p",
            text: de
              ? "Lizenzen kann man gerade nicht kaufen. Auf unserem Discord erfährst du zuerst, wenn sich das ändert, und dort hilft dir der Support per Ticket."
              : "Licenses aren't for sale right now. Our Discord is where you hear first when that changes, and where support helps you through a ticket.",
          },
        ];
    blocks.push(
      { type: "facts", rows: [[t.server, server], [t.licenseType, type], [ended ? t.endedOn : t.endsOn, date]] },
      { type: "button", label: t.openServer, url: `${urls.web}/dashboard/server/${encodeURIComponent(data.licenseId)}` },
      { type: "note", text: `${t.discord}: ${urls.discord}` },
    );
    return compose(locale, subject, subject, blocks, footer, "optional");
  },

  license_redeemed(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const type = licenseTypeLabel(data.licenseType, locale);
    const subject = de ? "Deine Wails-Lizenz ist aktiv" : "Your Wails license is active";
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `Du hast einen Code eingelöst und eine neue Lizenz bekommen (${type}).`
            : `You redeemed a code and got a new license (${type}).`,
        },
        { type: "facts", rows: [[t.licenseType, type], [t.validUntil, data.expiresAt ? formatMailDate(data.expiresAt, locale, false) : t.noEnd]] },
        { type: "p", text: de ? "So geht es weiter:" : "What to do next:" },
        {
          type: "list",
          items: de
            ? [
                "Öffne den Server im Panel und trag die IP-Adresse deines Servers ein.",
                "Lade Wails herunter und richte es so ein, wie es in der Anleitung steht.",
                "Starte den Server neu. Im Panel steht er danach als online.",
              ]
            : [
                "Open the server in the panel and enter your server's IP address.",
                "Download Wails and set it up as the docs describe.",
                "Restart the server. The panel then shows it as online.",
              ],
        },
        { type: "button", label: t.openServer, url: `${urls.web}/dashboard/server/${encodeURIComponent(data.licenseId)}` },
        { type: "note", text: `${t.openDocs}: ${urls.web}/docs` },
      ],
      footer,
      "always",
    );
  },

  server_offline(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const server = oneLine(data.serverName);
    const subject = de ? `${server} ist seit ${data.minutes} Minuten offline` : `${server} has been offline for ${data.minutes} minutes`;
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `Wails hat zuletzt am ${formatMailDate(data.lastSeenAt, locale)} von ${server} gehört.`
            : `Wails last heard from ${server} on ${formatMailDate(data.lastSeenAt, locale)}.`,
        },
        {
          type: "p",
          text: de
            ? "Wenn du den Server nicht absichtlich gestoppt hast, schau in die FXServer-Konsole und prüf, ob Wails mit dem Server startet."
            : "If you didn't stop the server on purpose, check the FXServer console and make sure Wails starts with the server.",
        },
        { type: "facts", rows: [[t.server, server], [t.lastSeen, formatMailDate(data.lastSeenAt, locale)]] },
        { type: "button", label: t.openServer, url: `${urls.web}/dashboard/server/${encodeURIComponent(data.licenseId)}` },
        { type: "note", text: de ? "Wir schicken das höchstens einmal am Tag pro Server." : "We send this at most once a day per server." },
      ],
      footer,
      "optional",
    );
  },

  protection_paused(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const server = oneLine(data.serverName);
    const subject = de ? `Wails meldet ein Problem auf ${server}` : `Wails reports a problem on ${server}`;
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `Wails hat am ${formatMailDate(data.at, locale)} ein Problem mit dem Schutz auf ${server} gemeldet:`
            : `Wails reported a problem with the protection on ${server} on ${formatMailDate(data.at, locale)}:`,
        },
        { type: "quote", text: data.message.slice(0, 500) },
        {
          type: "p",
          text: de
            ? "In der Konsole des Servers im Panel siehst du, wie es weiterging. Wenn es nicht von selbst verschwindet, öffne ein Ticket auf unserem Discord."
            : "The server's console in the panel shows what happened next. If it doesn't clear up by itself, open a ticket on our Discord.",
        },
        { type: "button", label: t.openServer, url: `${urls.web}/dashboard/server/${encodeURIComponent(data.licenseId)}/console` },
        { type: "note", text: de ? "Wir schicken das höchstens einmal am Tag pro Server." : "We send this at most once a day per server." },
      ],
      footer,
      "optional",
    );
  },

  member_added(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const server = oneLine(data.serverName);
    const subject = de ? `Du hast Zugriff auf ${server} bekommen` : `You were given access to ${server}`;
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `${oneLine(data.actorName, 40)} hat dich im Wails-Panel zum Team von ${server} hinzugefügt.`
            : `${oneLine(data.actorName, 40)} added you to the team of ${server} in the Wails panel.`,
        },
        { type: "facts", rows: [[t.server, server], [t.rights, permissionList(data.permissions, locale)]] },
        { type: "button", label: t.openPanel, url: `${urls.web}/dashboard` },
        {
          type: "note",
          text: de
            ? "Wenn du diesen Server nicht kennst, wende dich an den Besitzer oder öffne ein Ticket auf unserem Discord."
            : "If you don't know this server, contact its owner or open a ticket on our Discord.",
        },
      ],
      footer,
      "always",
    );
  },

  member_updated(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const server = oneLine(data.serverName);
    const subject = de ? `Deine Rechte auf ${server} wurden geändert` : `Your rights on ${server} changed`;
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `${oneLine(data.actorName, 40)} hat deine Rechte auf ${server} geändert.`
            : `${oneLine(data.actorName, 40)} changed your rights on ${server}.`,
        },
        { type: "facts", rows: [[t.server, server], [t.rights, permissionList(data.permissions, locale)]] },
        { type: "button", label: t.openPanel, url: `${urls.web}/dashboard` },
      ],
      footer,
      "always",
    );
  },

  member_removed(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const server = oneLine(data.serverName);
    const subject = de ? `Dein Zugriff auf ${server} wurde entfernt` : `Your access to ${server} was removed`;
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `${oneLine(data.actorName, 40)} hat dich aus dem Team von ${server} entfernt. Im Panel siehst du den Server nicht mehr.`
            : `${oneLine(data.actorName, 40)} removed you from the team of ${server}. The server no longer shows up in your panel.`,
        },
        { type: "facts", rows: [[t.server, server]] },
      ],
      footer,
      "always",
    );
  },

  team_changed(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const server = oneLine(data.serverName);
    const member = oneLine(data.memberName, 60);
    const actor = oneLine(data.actorName, 40);
    const subject = de ? `Team-Änderung auf ${server}` : `Team change on ${server}`;
    const what = {
      added: de ? `${actor} (Wails-Team) hat ${member} zum Team hinzugefügt.` : `${actor} (Wails staff) added ${member} to the team.`,
      updated: de ? `${actor} (Wails-Team) hat die Rechte von ${member} geändert.` : `${actor} (Wails staff) changed the rights of ${member}.`,
      removed: de ? `${actor} (Wails-Team) hat ${member} aus dem Team entfernt.` : `${actor} (Wails staff) removed ${member} from the team.`,
    }[data.change];
    return compose(
      locale,
      subject,
      subject,
      [
        { type: "p", text: what },
        { type: "facts", rows: [[t.server, server]] },
        { type: "button", label: t.openServer, url: `${urls.web}/dashboard/server/${encodeURIComponent(data.licenseId)}/admins` },
      ],
      footer,
      "always",
    );
  },

  api_key_created(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const name = oneLine(data.name, 60);
    const subject = de ? `Neuer API-Key "${name}"` : `New API key "${name}"`;
    return compose(
      locale,
      subject,
      subject,
      [
        {
          type: "p",
          text: de
            ? `Für ${oneLine(data.serverName)} wurde ein neuer API-Key angelegt.`
            : `A new API key was created for ${oneLine(data.serverName)}.`,
        },
        { type: "facts", rows: [[t.keyName, name], [t.server, oneLine(data.serverName)], [t.time, formatMailDate(data.at, locale)]] },
        {
          type: "p",
          text: de
            ? "Warst du das nicht, lösch den Key sofort im Panel und öffne ein Ticket auf unserem Discord."
            : "If this wasn't you, delete the key in the panel right away and open a ticket on our Discord.",
        },
        { type: "button", label: t.openPanel, url: `${urls.web}/dashboard/api-keys` },
      ],
      footer,
      "always",
    );
  },

  two_factor_changed(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const subject = data.enabled
      ? de ? "Zwei-Faktor-Authentifizierung ist an" : "Two-factor authentication is on"
      : de ? "Zwei-Faktor-Authentifizierung wurde ausgeschaltet" : "Two-factor authentication was turned off";
    const blocks: Block[] = data.enabled
      ? [
          {
            type: "p",
            text: de
              ? `Für dein Wails-Konto wurde am ${formatMailDate(data.at, locale)} die Zwei-Faktor-Authentifizierung eingeschaltet. Heb deine Backup-Codes gut auf.`
              : `Two-factor authentication was turned on for your Wails account on ${formatMailDate(data.at, locale)}. Keep your backup codes somewhere safe.`,
          },
        ]
      : [
          {
            type: "p",
            text: de
              ? `Für dein Wails-Konto wurde am ${formatMailDate(data.at, locale)} die Zwei-Faktor-Authentifizierung ausgeschaltet.`
              : `Two-factor authentication was turned off for your Wails account on ${formatMailDate(data.at, locale)}.`,
          },
          {
            type: "p",
            text: de
              ? "Warst du das nicht, schalte sie in deinen Kontoeinstellungen wieder ein und öffne ein Ticket auf unserem Discord."
              : "If this wasn't you, turn it back on in your account settings and open a ticket on our Discord.",
          },
        ];
    blocks.push({ type: "button", label: t.settings, url: `${urls.web}/dashboard/account` });
    return compose(locale, subject, subject, blocks, footer, "always");
  },

  weekly_digest(data, locale, urls, footer) {
    const t = STRINGS[locale];
    const de = locale === "de";
    const range = `${formatMailDate(data.from, locale, false)} – ${formatMailDate(data.to, locale, false)}`;
    const subject = de ? `Deine Wails-Woche (${range})` : `Your Wails week (${range})`;
    const blocks: Block[] = [
      {
        type: "p",
        text: de
          ? `So lief die Woche auf ${data.servers.length === 1 ? "deinem Server" : "deinen Servern"}.`
          : `Here is how the week went on your ${data.servers.length === 1 ? "server" : "servers"}.`,
      },
    ];
    for (const server of data.servers) {
      blocks.push({
        type: "facts",
        rows: [
          [t.server, oneLine(server.name)],
          [t.status, server.online ? t.online : t.offline],
          [t.joins, String(server.joins)],
          [t.uniquePlayers, String(server.uniquePlayers)],
          [t.bans, String(server.bans)],
          [t.licenseType, server.expiresAt ? `${t.endsOn} ${formatMailDate(server.expiresAt, locale, false)}` : t.noEnd],
        ],
      });
    }
    blocks.push({ type: "button", label: t.openPanel, url: `${urls.web}/dashboard` });
    return compose(locale, subject, subject, blocks, footer, "optional");
  },
};

export function renderTemplate<K extends TemplateId>(
  id: K,
  data: TemplateData[K],
  locale: EmailLocale,
  urls: MailUrls,
  footer: MailFooter,
): RenderedMail {
  return (RENDERERS[id] as Renderer<TemplateData[K]>)(data, locale, urls, footer);
}

/** A mail written in the panel: the admin's text as is, in a plain layout without buttons. */
export function renderManualMail(text: string): { text: string; html: string } {
  const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const html = paragraphs
    .map(
      (paragraph) =>
        `<p style="margin:0 0 14px;font:15px/1.6 ${FONT};color:#18181b;">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
  return {
    text,
    html: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:16px;background:#ffffff;">${html}</body></html>`,
  };
}
