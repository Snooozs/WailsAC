import { randomUUID } from "node:crypto";
import { db, type Prisma } from "@wails/database";
import { enqueueGlobalDiscordLog } from "../discord-webhooks.js";
import { mailConfig, type MailboxRole } from "./config.js";
import { sendThroughMailbox } from "./transport.js";

/** Outbound mail is a row first and a delivery second: a crash, a restart or an unreachable mail
 * server never loses a mail, it only delays it. */

// Delay before the next attempt, indexed by the number of attempts made so far. After the last
// entry the mail is given up and marked FAILED.
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000];
export const MAX_SEND_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
// An auth failure is a configuration problem. Retrying it every minute only feeds Fail2ban on the
// mail server, which then locks the panel out of every mailbox.
const AUTH_FAILURE_PAUSE_MS = 30 * 60_000;
// A SENDING row older than this belonged to a process that died mid-delivery.
const STALE_SENDING_MS = 10 * 60_000;
// The mail server's IP is new; a steady pace keeps receiving servers from treating a reminder
// wave (all trials end on the same day) as a spam burst. Manual mail is never held back.
export const SYSTEM_MAILS_PER_MINUTE = 20;
const BATCH = 10;

export function retryDelayMs(attemptsSoFar: number): number | null {
  return RETRY_DELAYS_MS[attemptsSoFar - 1] ?? null;
}

export function newMailId(): string {
  return randomUUID().replace(/-/g, "");
}

export function snippetOf(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, 280);
}

export type QueueMailInput = {
  kind: "MANUAL" | "SYSTEM";
  from: MailboxRole;
  to: string[];
  cc?: string[];
  replyTo?: string | null;
  subject: string;
  text: string;
  html: string;
  category?: string | null;
  userId?: string | null;
  licenseId?: string | null;
  sentById?: string | null;
  sentByName?: string | null;
  dedupeKey?: string | null;
  headers?: Record<string, string>;
  inReplyTo?: string | null;
  references?: string[];
  threadId?: string | null;
  attachments?: Array<{ filename: string; contentType: string; content: Buffer }>;
};

/** Returns null when a mail with the same dedupe key exists already. */
export async function queueMail(input: QueueMailInput): Promise<{ id: string } | null> {
  const config = mailConfig();
  const mailbox = config.mailboxes[input.from];
  const address = mailbox?.address ?? `${input.from}@${config.domain}`;
  const id = newMailId();
  try {
    await db.mailMessage.create({
      data: {
        id,
        direction: "OUTBOUND",
        status: "QUEUED",
        kind: input.kind,
        mailbox: address,
        messageId: `<${id}@${config.domain}>`,
        inReplyTo: input.inReplyTo ?? null,
        references: input.references ?? [],
        threadId: input.threadId ?? id,
        category: input.category ?? null,
        fromAddress: address,
        fromName: input.kind === "MANUAL" ? `${config.brandName} Support` : config.brandName,
        toAddresses: input.to,
        ccAddresses: input.cc ?? [],
        replyTo: input.replyTo ?? null,
        subject: input.subject,
        textBody: input.text,
        htmlBody: input.html,
        snippet: snippetOf(input.text),
        headers: (input.headers ?? {}) as Prisma.InputJsonValue,
        userId: input.userId ?? null,
        licenseId: input.licenseId ?? null,
        sentById: input.sentById ?? null,
        sentByName: input.sentByName ?? null,
        dedupeKey: input.dedupeKey ?? null,
        nextAttemptAt: new Date(),
        attachments: input.attachments?.length
          ? {
              create: input.attachments.map((attachment) => ({
                filename: attachment.filename,
                contentType: attachment.contentType,
                size: attachment.content.length,
                content: new Uint8Array(attachment.content),
              })),
            }
          : undefined,
      },
    });
  } catch (error) {
    if ((error as { code?: unknown }).code === "P2002") return null;
    throw error;
  }
  wakeOutboundQueue();
  return { id };
}

let authPausedUntil = new Map<string, number>();
let wake: (() => void) | null = null;

function wakeOutboundQueue(): void {
  wake?.();
}

async function recoverStaleSending(now: Date): Promise<void> {
  await db.mailMessage.updateMany({
    where: { direction: "OUTBOUND", status: "SENDING", updatedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } },
    data: { status: "QUEUED", nextAttemptAt: now },
  });
}

async function systemMailsSentLastMinute(now: Date): Promise<number> {
  return db.mailMessage.count({
    where: { direction: "OUTBOUND", kind: "SYSTEM", sentAt: { gte: new Date(now.getTime() - 60_000) } },
  });
}

function outboundCard(title: string, message: { id: string; toAddresses: string[]; subject: string; sentByName: string | null; fromAddress: string }, extra: { color: number; error?: string }) {
  const config = mailConfig();
  enqueueGlobalDiscordLog("mailOutbound", {
    title,
    color: extra.color,
    fields: [
      { name: "From", value: message.fromAddress, inline: true },
      { name: "To", value: message.toAddresses.join(", "), inline: true },
      ...(message.sentByName ? [{ name: "By", value: message.sentByName, inline: true }] : []),
      { name: "Subject", value: message.subject.slice(0, 200), inline: true },
    ],
    ...(extra.error ? { quote: extra.error.slice(0, 400) } : {}),
    links: [{ label: "Open in panel", url: `${config.webUrl}/dashboard/admin/mail?id=${message.id}` }],
  });
}

async function deliverOne(id: string, now: Date): Promise<"sent" | "retry" | "failed" | "skipped"> {
  const claimed = await db.mailMessage.updateMany({
    where: { id, status: "QUEUED" },
    data: { status: "SENDING", attempts: { increment: 1 } },
  });
  if (claimed.count === 0) return "skipped";
  const message = await db.mailMessage.findUnique({ where: { id }, include: { attachments: true } });
  if (!message) return "skipped";

  const config = mailConfig();
  const mailbox = Object.values(config.mailboxes).find((entry) => entry?.address === message.mailbox);
  const pausedUntil = authPausedUntil.get(message.mailbox) ?? 0;

  let result: Awaited<ReturnType<typeof sendThroughMailbox>>;
  if (!mailbox) {
    result = { ok: false, permanent: false, authFailed: false, error: `mailbox ${message.mailbox} is not configured` };
  } else if (pausedUntil > now.getTime()) {
    // Not an attempt: give the claim back without counting it.
    await db.mailMessage.update({
      where: { id },
      data: { status: "QUEUED", attempts: { decrement: 1 }, nextAttemptAt: new Date(pausedUntil) },
    });
    return "retry";
  } else {
    const headers = message.headers && typeof message.headers === "object" && !Array.isArray(message.headers)
      ? Object.fromEntries(Object.entries(message.headers as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {};
    result = await sendThroughMailbox(config, mailbox, {
      from: { name: message.fromName ?? config.brandName, address: message.fromAddress },
      to: message.toAddresses,
      cc: message.ccAddresses,
      replyTo: message.replyTo,
      subject: message.subject,
      text: message.textBody,
      html: message.htmlBody,
      messageId: message.messageId ?? `<${message.id}@${config.domain}>`,
      inReplyTo: message.inReplyTo,
      references: message.references,
      headers,
      attachments: message.attachments.map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType,
        content: Buffer.from(attachment.content),
        ...(attachment.contentId ? { cid: attachment.contentId } : {}),
      })),
    });
  }

  if (result.ok) {
    await db.mailMessage.update({
      where: { id },
      data: { status: "SENT", sentAt: new Date(), lastError: null, nextAttemptAt: null },
    });
    if (message.kind === "MANUAL") outboundCard("Email sent", message, { color: 0x16a34a });
    return "sent";
  }

  if (result.authFailed && mailbox) {
    authPausedUntil.set(mailbox.address, now.getTime() + AUTH_FAILURE_PAUSE_MS);
    console.error(`[mail] SMTP login for ${mailbox.address} failed; pausing that mailbox for 30 minutes`);
  }
  const attempts = message.attempts;
  const delay = result.permanent ? null : retryDelayMs(attempts);
  if (delay === null) {
    await db.mailMessage.update({
      where: { id },
      data: { status: "FAILED", lastError: result.error, nextAttemptAt: null },
    });
    outboundCard("Email failed", message, { color: 0xdc2626, error: result.error });
    return "failed";
  }
  await db.mailMessage.update({
    where: { id },
    data: {
      status: "QUEUED",
      lastError: result.error,
      nextAttemptAt: new Date(now.getTime() + Math.max(delay, result.authFailed ? AUTH_FAILURE_PAUSE_MS : 0)),
    },
  });
  return "retry";
}

export async function processOutboundQueue(now = new Date()): Promise<void> {
  await recoverStaleSending(now);
  const due = await db.mailMessage.findMany({
    where: { direction: "OUTBOUND", status: "QUEUED", nextAttemptAt: { lte: now } },
    // MailKind declares MANUAL before SYSTEM, so a support reply never waits behind a reminder wave.
    orderBy: [{ kind: "asc" }, { nextAttemptAt: "asc" }],
    take: BATCH,
    select: { id: true, kind: true },
  });
  if (due.length === 0) return;
  let systemBudget = SYSTEM_MAILS_PER_MINUTE - (await systemMailsSentLastMinute(now));
  for (const entry of due) {
    if (entry.kind === "SYSTEM") {
      if (systemBudget <= 0) continue;
      systemBudget -= 1;
    }
    await deliverOne(entry.id, new Date());
  }
}

/** Puts a FAILED or BOUNCED mail back into the queue as a fresh delivery. */
export async function retryMail(id: string): Promise<boolean> {
  const updated = await db.mailMessage.updateMany({
    where: { id, direction: "OUTBOUND", status: { in: ["FAILED", "BOUNCED"] } },
    data: { status: "QUEUED", attempts: 0, nextAttemptAt: new Date(), lastError: null },
  });
  if (updated.count > 0) wakeOutboundQueue();
  return updated.count > 0;
}

export function startOutboundWorker(intervalMs = 5_000): () => void {
  let running = false;
  let timer: NodeJS.Timeout | null = null;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await processOutboundQueue();
    } catch (error) {
      console.error("[mail] outbound queue run failed", error);
    } finally {
      running = false;
    }
  };
  wake = () => void tick();
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  void tick();
  return () => {
    if (timer) clearInterval(timer);
    wake = null;
  };
}

/** Tests only. */
export function resetQueueStateForTests(): void {
  authPausedUntil = new Map();
  wake = null;
}
