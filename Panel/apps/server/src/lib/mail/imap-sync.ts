import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { db } from "@wails/database";
import { enqueueGlobalDiscordLog } from "../discord-webhooks.js";
import { normalizeAddress } from "./addresses.js";
import { classifyInbound, type InboundClass, type InboundFacts } from "./classify.js";
import { mailConfig, syncedMailboxes, type MailboxConfig, type MailConfig } from "./config.js";
import { newMailId, snippetOf } from "./queue.js";

/** One-way copy of the panel's mailboxes into Postgres. The mail server stays the original: the
 * copy opens every folder read-only and never moves, flags or deletes anything there. */

const FOLDERS = ["INBOX", "Junk"];
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const MAX_ATTACHMENTS_TOTAL = 25 * 1024 * 1024;
const MAX_TEXT_CHARS = 200_000;
const MAX_HTML_CHARS = 2_000_000;
const MAX_PER_FOLDER_RUN = 50;
// A backlog (first sync, or after an outage) is imported quietly: only fresh mail pings Discord.
const PING_MAX_AGE_MS = 6 * 60 * 60_000;
const MAX_PINGS_PER_RUN = 10;
const AUTH_FAILURE_PAUSE_MS = 30 * 60_000;

const authPausedUntil = new Map<string, number>();
let pingsThisRun = 0;
let skippedPings = 0;

function addresses(value: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: string[] = [];
  for (const entry of list) {
    for (const address of entry.value) {
      const normalized = normalizeAddress(address.address);
      if (normalized && !out.includes(normalized)) out.push(normalized);
    }
  }
  return out.slice(0, 100);
}

function firstAddress(value: AddressObject | AddressObject[] | undefined): { address: string | null; name: string | null } {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const first = list[0]?.value[0];
  return { address: normalizeAddress(first?.address) ?? null, name: first?.name?.trim().slice(0, 255) || null };
}

function rawHeaders(parsed: ParsedMail): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { key, line } of parsed.headerLines) {
    const name = key.toLowerCase();
    if (out[name] !== undefined) continue;
    const colon = line.indexOf(":");
    out[name] = (colon >= 0 ? line.slice(colon + 1) : line).replace(/\r?\n[ \t]+/g, " ").trim().slice(0, 2000);
  }
  return out;
}

function angle(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const id = trimmed.startsWith("<") ? trimmed : `<${trimmed}>`;
  return id.length <= 998 ? id : null;
}

function referencesOf(parsed: ParsedMail): string[] {
  const list = Array.isArray(parsed.references) ? parsed.references : parsed.references ? parsed.references.split(/\s+/) : [];
  return list.map((reference) => angle(reference)).filter((reference): reference is string => reference !== null).slice(-30);
}

function factsOf(parsed: ParsedMail, folder: string): InboundFacts {
  const contentType = parsed.headers.get("content-type") as { value?: string; params?: Record<string, string> } | undefined;
  return {
    from: firstAddress(parsed.from).address,
    to: [...addresses(parsed.to), ...addresses(parsed.cc)],
    subject: parsed.subject ?? "",
    contentType: (contentType?.value ?? "text/plain").toLowerCase(),
    reportType: contentType?.params?.["report-type"] ?? null,
    headers: rawHeaders(parsed),
    attachments: parsed.attachments.map((attachment) => ({
      filename: attachment.filename ?? null,
      contentType: attachment.contentType,
      content: attachment.content,
    })),
    folder,
  };
}

export async function parseInbound(source: Buffer, folder: string): Promise<{ parsed: ParsedMail; facts: InboundFacts; classified: InboundClass }> {
  // keepDeliveryStatus: without it mailparser folds a bounce's message/delivery-status part into
  // the text, bounceOf() finds no recipients and no bounce ever marks its original BOUNCED.
  const parsed = await simpleParser(source, {
    skipTextToHtml: true,
    skipImageLinks: true,
    keepDeliveryStatus: true,
    maxHtmlLengthToParse: MAX_HTML_CHARS,
  });
  const facts = factsOf(parsed, folder);
  return { parsed, facts, classified: classifyInbound(facts) };
}

function inboundCard(message: { id: string; fromAddress: string; fromName: string | null; mailbox: string; subject: string; snippet: string; attachmentCount: number }, username: string | null, autoReply: boolean) {
  const config = mailConfig();
  enqueueGlobalDiscordLog("mailInbound", {
    title: autoReply ? "Auto-reply received" : "New email",
    color: autoReply ? 0x52525b : 0x3b82f6,
    fields: [
      { name: "From", value: message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress, inline: true },
      { name: "To", value: message.mailbox, inline: true },
      ...(username ? [{ name: "Customer", value: username, inline: true }] : []),
      { name: "Subject", value: message.subject.slice(0, 200) || "(no subject)", inline: true },
      ...(message.attachmentCount > 0 ? [{ name: "Attachments", value: String(message.attachmentCount), inline: true }] : []),
    ],
    ...(message.snippet ? { quote: message.snippet } : {}),
    links: [{ label: "Open in panel", url: `${config.webUrl}/dashboard/admin/mail?id=${message.id}` }],
  });
}

async function applyBounce(
  bounce: NonNullable<ReturnType<typeof classifyInbound>["bounce"]>,
): Promise<{ threadId: string | null }> {
  if (!bounce.originalMessageId) return { threadId: null };
  const original = await db.mailMessage.findFirst({
    where: { direction: "OUTBOUND", messageId: bounce.originalMessageId },
    select: { id: true, threadId: true, toAddresses: true, subject: true, sentByName: true, fromAddress: true, status: true },
  });
  if (!original) return { threadId: null };
  const failed = bounce.recipients.filter((recipient) => recipient.action === "failed");
  const detail = (failed[0] ?? bounce.recipients[0]);
  const reason = detail ? `${detail.address}: ${detail.status ?? ""} ${detail.diagnostic ?? ""}`.trim().slice(0, 1000) : "bounced";
  if (bounce.delayed) {
    await db.mailMessage.update({ where: { id: original.id }, data: { lastError: `delayed: ${reason}`.slice(0, 1000) } });
    return { threadId: original.threadId };
  }
  if (failed.length === 0) return { threadId: original.threadId };
  await db.mailMessage.update({ where: { id: original.id }, data: { status: "BOUNCED", lastError: reason } });
  if (bounce.permanent) {
    for (const recipient of failed) {
      if (!(recipient.status ?? "5").startsWith("5")) continue;
      await db.mailSuppression.upsert({
        where: { address: recipient.address },
        create: { address: recipient.address, reason: `${recipient.status ?? ""} ${recipient.diagnostic ?? ""}`.trim().slice(0, 1000) || "bounced" },
        update: {},
      });
    }
  }
  const config = mailConfig();
  enqueueGlobalDiscordLog("mailOutbound", {
    title: "Email bounced",
    color: 0xdc2626,
    fields: [
      { name: "From", value: original.fromAddress, inline: true },
      { name: "To", value: original.toAddresses.join(", "), inline: true },
      { name: "Subject", value: original.subject.slice(0, 200), inline: true },
    ],
    quote: reason.slice(0, 400),
    links: [{ label: "Open in panel", url: `${config.webUrl}/dashboard/admin/mail?id=${original.id}` }],
  });
  return { threadId: original.threadId };
}

async function storeInbound(
  mailbox: MailboxConfig,
  folder: string,
  uidValidity: bigint,
  uid: number,
  source: Buffer | null,
  internalDate: Date | null,
  size: number,
): Promise<void> {
  if (!source) {
    // Too large to copy: keep a stub so the mailbox shows that something arrived.
    const id = newMailId();
    await db.mailMessage
      .create({
        data: {
          id,
          direction: "INBOUND",
          status: "RECEIVED",
          kind: "RECEIVED",
          mailbox: mailbox.address,
          folder,
          imapUidValidity: uidValidity,
          imapUid: uid,
          threadId: id,
          fromAddress: "unknown",
          toAddresses: [mailbox.address],
          subject: `(message of ${Math.round(size / 1024 / 1024)} MB not copied, read it in the mailbox)`,
          snippet: "",
          receivedAt: internalDate ?? new Date(),
        },
      })
      .catch((error) => {
        if ((error as { code?: unknown }).code !== "P2002") throw error;
      });
    return;
  }

  const { parsed, classified } = await parseInbound(source, folder);
  const messageId = angle(parsed.messageId);

  if (messageId) {
    // The same message delivered to two of the panel's mailboxes (a Cc) is shown once.
    const duplicate = await db.mailMessage.findFirst({ where: { direction: "INBOUND", messageId }, select: { id: true } });
    if (duplicate) return;
  }

  const references = referencesOf(parsed);
  const inReplyTo = angle(parsed.inReplyTo);
  const related = [...new Set([...(inReplyTo ? [inReplyTo] : []), ...references])];
  let threadId: string | null = null;
  if (classified.bounce) threadId = (await applyBounce(classified.bounce)).threadId;
  if (!threadId && related.length > 0) {
    const parent = await db.mailMessage.findFirst({
      where: { messageId: { in: related } },
      orderBy: { createdAt: "asc" },
      select: { threadId: true },
    });
    threadId = parent?.threadId ?? null;
  }

  const sender = firstAddress(parsed.from);
  const fromAddress = sender.address ?? "unknown";
  const user = sender.address
    ? await db.user.findFirst({ where: { email: { equals: sender.address, mode: "insensitive" } }, select: { id: true, username: true } })
    : null;

  let total = 0;
  const attachments = parsed.attachments
    .filter((attachment) => {
      if (attachment.content.length > MAX_ATTACHMENT_BYTES || total + attachment.content.length > MAX_ATTACHMENTS_TOTAL) return false;
      total += attachment.content.length;
      return true;
    })
    .map((attachment, index) => ({
      filename: (attachment.filename?.replace(/[\u0000-\u001f\u007f/\\]+/g, "_").slice(0, 255)) || `attachment-${index + 1}`,
      contentType: attachment.contentType.slice(0, 255),
      size: attachment.content.length,
      contentId: attachment.cid?.slice(0, 255) ?? null,
      inline: Boolean(attachment.related),
      content: new Uint8Array(attachment.content),
    }));

  const text = (parsed.text ?? "").slice(0, MAX_TEXT_CHARS);
  const html = typeof parsed.html === "string" && parsed.html.length <= MAX_HTML_CHARS ? parsed.html : null;
  const id = newMailId();
  const subject = (parsed.subject ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 998);
  const snippet = snippetOf(text || (html ? html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ") : ""));
  try {
    await db.mailMessage.create({
      data: {
        id,
        direction: "INBOUND",
        status: "RECEIVED",
        kind: classified.kind,
        mailbox: mailbox.address,
        folder,
        imapUidValidity: uidValidity,
        imapUid: uid,
        messageId,
        inReplyTo,
        references,
        threadId: threadId ?? id,
        category: classified.autoReply ? "auto_reply" : null,
        fromAddress,
        fromName: sender.name,
        toAddresses: addresses(parsed.to).length > 0 ? addresses(parsed.to) : [mailbox.address],
        ccAddresses: addresses(parsed.cc),
        replyTo: firstAddress(parsed.replyTo).address,
        subject,
        textBody: text || null,
        htmlBody: html,
        snippet,
        isSpam: classified.isSpam,
        spamScore: classified.spamScore,
        authSummary: classified.authSummary,
        userId: user?.id ?? null,
        receivedAt: parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : internalDate ?? new Date(),
        // Reports and bounces are machine mail: nobody has to read them.
        readAt: classified.kind === "RECEIVED" ? null : new Date(),
        attachments: attachments.length > 0 ? { create: attachments } : undefined,
      },
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === "P2002") return;
    throw error;
  }

  const arrived = internalDate ?? new Date();
  if (classified.kind === "RECEIVED" && !classified.isSpam && Date.now() - arrived.getTime() < PING_MAX_AGE_MS) {
    if (pingsThisRun < MAX_PINGS_PER_RUN) {
      pingsThisRun += 1;
      inboundCard({ id, fromAddress, fromName: sender.name, mailbox: mailbox.address, subject, snippet, attachmentCount: attachments.length }, user?.username ?? null, classified.autoReply);
    } else {
      skippedPings += 1;
    }
  }
}

async function recordState(id: string, data: { mailbox: string; folder: string; uidValidity?: bigint; lastUid?: number; lastError: string | null }) {
  await db.mailboxSyncState.upsert({
    where: { id },
    create: { id, mailbox: data.mailbox, folder: data.folder, uidValidity: data.uidValidity ?? null, lastUid: data.lastUid ?? 0, lastSyncAt: new Date(), lastError: data.lastError },
    update: {
      ...(data.uidValidity !== undefined ? { uidValidity: data.uidValidity } : {}),
      ...(data.lastUid !== undefined ? { lastUid: data.lastUid } : {}),
      lastSyncAt: new Date(),
      lastError: data.lastError,
    },
  });
}

async function syncFolder(client: ImapFlow, mailbox: MailboxConfig, path: string): Promise<void> {
  const stateId = `${mailbox.address}|${path}`;
  const lock = await client.getMailboxLock(path, { readOnly: true });
  try {
    const box = client.mailbox;
    if (!box) return;
    const state = await db.mailboxSyncState.findUnique({ where: { id: stateId } });
    // A changed UIDVALIDITY renumbers the folder. Starting over is safe: the Message-ID check in
    // storeInbound skips what was copied before.
    let lastUid = state && state.uidValidity === box.uidValidity ? state.lastUid : 0;
    if (box.exists === 0 || box.uidNext - 1 <= lastUid) {
      await recordState(stateId, { mailbox: mailbox.address, folder: path, uidValidity: box.uidValidity, lastUid, lastError: null });
      return;
    }
    const listed = await client.fetchAll(`${lastUid + 1}:*`, { uid: true, size: true, internalDate: true }, { uid: true });
    const pending = listed.filter((entry) => entry.uid > lastUid).sort((a, b) => a.uid - b.uid).slice(0, MAX_PER_FOLDER_RUN);
    for (const entry of pending) {
      const tooLarge = (entry.size ?? 0) > MAX_SOURCE_BYTES;
      const fetched = tooLarge ? null : await client.fetchOne(String(entry.uid), { uid: true, source: true }, { uid: true });
      const internalDate = entry.internalDate ? new Date(entry.internalDate) : null;
      await storeInbound(mailbox, path, box.uidValidity, entry.uid, fetched ? fetched.source ?? null : null, internalDate, entry.size ?? 0);
      lastUid = entry.uid;
      await recordState(stateId, { mailbox: mailbox.address, folder: path, uidValidity: box.uidValidity, lastUid, lastError: null });
    }
  } finally {
    lock.release();
  }
}

export async function syncMailbox(config: MailConfig, mailbox: MailboxConfig): Promise<void> {
  if ((authPausedUntil.get(mailbox.address) ?? 0) > Date.now()) return;
  const client = new ImapFlow({
    host: config.host,
    port: config.imapPort,
    secure: true,
    auth: { user: mailbox.address, pass: mailbox.password },
    tls: { servername: config.host, minVersion: "TLSv1.2" },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 120_000,
  });
  client.on("error", (error: unknown) => console.warn(`[mail] IMAP connection for ${mailbox.address} failed`, error));
  try {
    await client.connect();
  } catch (error) {
    const authFailed = (error as { authenticationFailed?: unknown }).authenticationFailed === true;
    if (authFailed) {
      authPausedUntil.set(mailbox.address, Date.now() + AUTH_FAILURE_PAUSE_MS);
      console.error(`[mail] IMAP login for ${mailbox.address} failed; pausing that mailbox for 30 minutes`);
    }
    const message = authFailed ? "login failed (check the mailbox password)" : String((error as Error)?.message ?? error);
    await recordState(`${mailbox.address}|INBOX`, { mailbox: mailbox.address, folder: "INBOX", lastError: message.slice(0, 1000) });
    return;
  }
  try {
    const listed = await client.list();
    const folders = listed
      .filter((entry) => FOLDERS.includes(entry.path) || entry.specialUse === "\\Junk")
      .map((entry) => entry.path);
    for (const folder of folders) {
      try {
        await syncFolder(client, mailbox, folder);
      } catch (error) {
        console.warn(`[mail] could not copy ${mailbox.address}/${folder}`, error);
        await recordState(`${mailbox.address}|${folder}`, { mailbox: mailbox.address, folder, lastError: String((error as Error)?.message ?? error).slice(0, 1000) });
      }
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

let running: Promise<void> | null = null;

export function syncAllMailboxes(): Promise<void> {
  running ??= (async () => {
    pingsThisRun = 0;
    skippedPings = 0;
    const config = mailConfig();
    try {
      for (const mailbox of syncedMailboxes(config)) {
        try {
          await syncMailbox(config, mailbox);
        } catch (error) {
          console.error(`[mail] sync of ${mailbox.address} failed`, error);
        }
      }
      if (skippedPings > 0) {
        enqueueGlobalDiscordLog("mailInbound", {
          title: `${skippedPings} more new emails`,
          color: 0x3b82f6,
          links: [{ label: "Open the mailbox", url: `${config.webUrl}/dashboard/admin/mail` }],
        });
      }
    } finally {
      running = null;
    }
  })();
  return running;
}

export function startInboundSync(intervalMs = 60_000): () => void {
  const timer = setInterval(() => void syncAllMailboxes(), intervalMs);
  timer.unref();
  void syncAllMailboxes();
  return () => clearInterval(timer);
}
