import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { db, type Prisma } from "@wails/database";
import {
  MAIL_FOLDERS,
  MAIL_LIMITS,
  type MailFolder,
  type MailList,
  type MailListItem,
  type MailMessageDetail,
  type MailOverview,
  type MailRecipientSuggestion,
  type MailThread,
} from "@wails/types";
import { isDeliverableUserEmail, parseAddressList } from "../lib/mail/addresses.js";
import { mailConfig, supportMailbox, syncedMailboxes } from "../lib/mail/config.js";
import { syncAllMailboxes } from "../lib/mail/imap-sync.js";
import { queueMail, retryMail } from "../lib/mail/queue.js";
import { renderManualMail } from "../lib/mail/templates.js";

/** The admin mailbox. Mounted behind requireAdmin (index.ts). */
export const adminMailRouter = Router({ caseSensitive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAIL_LIMITS.attachmentBytes, files: MAIL_LIMITS.attachments, fields: 20, fieldSize: 256 * 1024 },
});

function acceptUpload(req: Request, res: Response, next: NextFunction) {
  upload.array("files", MAIL_LIMITS.attachments)(req, res, (error: unknown) => {
    if (!error) return next();
    const code = (error as { code?: unknown }).code;
    if (code === "LIMIT_FILE_SIZE" || code === "LIMIT_FILE_COUNT") return res.status(413).json({ error: "attachments_too_large" });
    return res.status(400).json({ error: "invalid_upload" });
  });
}

const listSelect = {
  id: true,
  direction: true,
  status: true,
  kind: true,
  mailbox: true,
  threadId: true,
  category: true,
  fromAddress: true,
  fromName: true,
  toAddresses: true,
  subject: true,
  snippet: true,
  createdAt: true,
  sentAt: true,
  receivedAt: true,
  readAt: true,
  archivedAt: true,
  isSpam: true,
  userId: true,
  sentByName: true,
  lastError: true,
  _count: { select: { attachments: true } },
} satisfies Prisma.MailMessageSelect;

type ListRow = Prisma.MailMessageGetPayload<{ select: typeof listSelect }>;

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toListItem(row: ListRow, users: Map<string, string>): MailListItem {
  return {
    id: row.id,
    direction: row.direction,
    status: row.status,
    kind: row.kind,
    mailbox: row.mailbox,
    threadId: row.threadId,
    category: row.category,
    fromAddress: row.fromAddress,
    fromName: row.fromName,
    toAddresses: row.toAddresses,
    subject: row.subject,
    snippet: row.snippet,
    createdAt: row.createdAt.toISOString(),
    sentAt: iso(row.sentAt),
    receivedAt: iso(row.receivedAt),
    readAt: iso(row.readAt),
    archivedAt: iso(row.archivedAt),
    isSpam: row.isSpam,
    attachmentCount: row._count.attachments,
    user: row.userId && users.has(row.userId) ? { id: row.userId, username: users.get(row.userId)! } : null,
    sentByName: row.sentByName,
    lastError: row.lastError,
  };
}

async function usernames(rows: Array<{ userId: string | null }>): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])))];
  if (ids.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, username: true } });
  return new Map(users.map((user) => [user.id, user.username]));
}

export function folderWhere(folder: MailFolder): Prisma.MailMessageWhereInput {
  switch (folder) {
    case "inbox":
      return { direction: "INBOUND", kind: "RECEIVED", isSpam: false, archivedAt: null };
    case "sent":
      return { direction: "OUTBOUND", kind: "MANUAL", archivedAt: null };
    case "system":
      return { direction: "OUTBOUND", kind: "SYSTEM", archivedAt: null };
    case "failed":
      return { direction: "OUTBOUND", status: { in: ["FAILED", "BOUNCED"] }, archivedAt: null };
    case "spam":
      return { direction: "INBOUND", isSpam: true, archivedAt: null };
    case "reports":
      return { direction: "INBOUND", kind: { in: ["REPORT", "BOUNCE"] }, archivedAt: null };
    case "archived":
      return { archivedAt: { not: null } };
    default:
      return {};
  }
}

function parseFolder(value: unknown): MailFolder {
  return typeof value === "string" && (MAIL_FOLDERS as readonly string[]).includes(value) ? (value as MailFolder) : "inbox";
}

function searchWhere(value: unknown): Prisma.MailMessageWhereInput {
  if (typeof value !== "string") return {};
  const query = value.trim().slice(0, MAIL_LIMITS.searchLength);
  if (!query) return {};
  return {
    OR: [
      { subject: { contains: query, mode: "insensitive" } },
      { fromAddress: { contains: query, mode: "insensitive" } },
      { fromName: { contains: query, mode: "insensitive" } },
      { snippet: { contains: query, mode: "insensitive" } },
      { toAddresses: { has: query.toLowerCase() } },
    ],
  };
}

adminMailRouter.get("/admin/mail", async (req, res) => {
  const folder = parseFolder(req.query.folder);
  const cursor = typeof req.query.cursor === "string" && /^[A-Za-z0-9]{1,40}$/.test(req.query.cursor) ? req.query.cursor : null;
  const rows = await db.mailMessage.findMany({
    where: { AND: [folderWhere(folder), searchWhere(req.query.q)] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAIL_LIMITS.pageSize + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: listSelect,
  });
  const page = rows.slice(0, MAIL_LIMITS.pageSize);
  const users = await usernames(page);
  const body: MailList = {
    messages: page.map((row) => toListItem(row, users)),
    nextCursor: rows.length > MAIL_LIMITS.pageSize ? page[page.length - 1]!.id : null,
  };
  res.set("Cache-Control", "no-store");
  res.json(body);
});

adminMailRouter.get("/admin/mail/overview", async (_req, res) => {
  const config = mailConfig();
  const counts = await Promise.all(MAIL_FOLDERS.map((folder) => db.mailMessage.count({ where: folderWhere(folder) })));
  const unread = await db.mailMessage.count({ where: { ...folderWhere("inbox"), readAt: null } });
  const states = await db.mailboxSyncState.findMany({ orderBy: [{ mailbox: "asc" }, { folder: "asc" }] });
  const body: MailOverview = {
    configured: {
      send: Boolean(config.mailboxes.noreply),
      support: Boolean(supportMailbox(config)),
      sync: syncedMailboxes(config).length > 0,
      automatic: config.automatic && Boolean(config.mailboxes.noreply),
    },
    sendAddress: supportMailbox(config)?.address ?? null,
    counts: { unread, ...(Object.fromEntries(MAIL_FOLDERS.map((folder, index) => [folder, counts[index]!])) as Record<MailFolder, number>) },
    mailboxes: states.map((state) => ({
      mailbox: state.mailbox,
      folder: state.folder,
      lastSyncAt: iso(state.lastSyncAt),
      lastError: state.lastError,
    })),
  };
  res.set("Cache-Control", "no-store");
  res.json(body);
});

adminMailRouter.get("/admin/mail/recipients", async (req, res) => {
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 64) : "";
  if (query.length < 2) return res.json([]);
  const users = await db.user.findMany({
    where: { OR: [{ username: { contains: query, mode: "insensitive" } }, { email: { contains: query, mode: "insensitive" } }] },
    select: { id: true, username: true, email: true, emailVerified: true },
    take: 20,
  });
  const body: MailRecipientSuggestion[] = users
    .filter((user) => isDeliverableUserEmail(user.email, true))
    .slice(0, 8)
    .map((user) => ({ userId: user.id, username: user.username, email: user.email.toLowerCase() }));
  res.set("Cache-Control", "no-store");
  res.json(body);
});

adminMailRouter.post("/admin/mail/sync", async (_req, res) => {
  const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 45_000).unref());
  const result = await Promise.race([syncAllMailboxes().then(() => "done" as const), timeout]);
  res.json({ ok: true, finished: result === "done" });
});

adminMailRouter.get("/admin/mail/:id", async (req, res) => {
  const message = await db.mailMessage.findUnique({
    where: { id: req.params.id },
    include: { attachments: { select: { id: true, filename: true, contentType: true, size: true, inline: true } } },
  });
  if (!message) return res.status(404).json({ error: "not_found" });

  if (message.direction === "INBOUND" && !message.readAt) {
    message.readAt = new Date();
    await db.mailMessage.update({ where: { id: message.id }, data: { readAt: message.readAt } });
  }
  const threadRows = await db.mailMessage.findMany({
    where: { threadId: message.threadId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 100,
    select: listSelect,
  });
  const users = await usernames([...threadRows, message]);
  const item = toListItem({ ...message, _count: { attachments: message.attachments.length } }, users);
  const detail: MailMessageDetail = {
    ...item,
    ccAddresses: message.ccAddresses,
    replyTo: message.replyTo,
    messageId: message.messageId,
    textBody: message.textBody,
    htmlBody: message.htmlBody,
    authSummary: message.authSummary,
    spamScore: message.spamScore,
    attempts: message.attempts,
    nextAttemptAt: iso(message.nextAttemptAt),
    attachments: message.attachments,
  };
  const body: MailThread = { message: detail, thread: threadRows.map((row) => toListItem(row, users)) };

  // Mail carries customers' personal data, so opening one leaves a trace like a customer profile does.
  if (req.query.refresh !== "1") {
    void db.auditEvent
      .create({
        data: {
          source: "PANEL",
          action: `VIEW /api/admin/mail/${message.id}`,
          actorId: req.user!.id,
          actorName: req.user!.username,
          targetType: "mail",
          targetId: message.id,
          statusCode: 200,
          ipAddress: req.ip ?? null,
          userAgent: req.get("user-agent")?.slice(0, 1000) ?? null,
        },
      })
      .catch((error) => console.error("[audit] failed to persist mail view", error));
  }
  res.set("Cache-Control", "no-store");
  res.json(body);
});

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]+/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

adminMailRouter.get("/admin/mail/:id/attachments/:attachmentId", async (req, res) => {
  const attachment = await db.mailAttachment.findFirst({
    where: { id: req.params.attachmentId, messageId: req.params.id },
  });
  if (!attachment) return res.status(404).json({ error: "not_found" });
  // Always a download, never rendered: a mailed HTML or SVG file must not run on the API origin.
  res.set({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": contentDisposition(attachment.filename),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "no-store",
  });
  res.send(Buffer.from(attachment.content));
});

const sendFields = z.object({
  to: z.string().max(4000),
  cc: z.string().max(4000).optional(),
  subject: z.string().trim().min(1).max(MAIL_LIMITS.subject),
  text: z.string().min(1).max(MAIL_LIMITS.body),
  replyToId: z.string().regex(/^[A-Za-z0-9]{1,40}$/).optional(),
});

adminMailRouter.post("/admin/mail/send", acceptUpload, async (req, res) => {
  const config = mailConfig();
  const from = config.mailboxes.support ? "support" : config.mailboxes.postmaster ? "postmaster" : null;
  if (!from) return res.status(503).json({ error: "mail_not_configured" });

  const parsed = sendFields.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const to = parseAddressList(parsed.data.to, MAIL_LIMITS.recipients);
  const cc = parseAddressList(parsed.data.cc ?? "", MAIL_LIMITS.recipients);
  if (!to || to.length === 0) return res.status(400).json({ error: "invalid_recipients" });
  if (!cc) return res.status(400).json({ error: "invalid_cc" });
  if (to.length + cc.length > MAIL_LIMITS.recipients) return res.status(400).json({ error: "too_many_recipients" });

  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > MAIL_LIMITS.attachmentBytes) return res.status(413).json({ error: "attachments_too_large" });

  let thread: { threadId: string; inReplyTo: string | null; references: string[] } | null = null;
  if (parsed.data.replyToId) {
    const original = await db.mailMessage.findUnique({
      where: { id: parsed.data.replyToId },
      select: { threadId: true, messageId: true, references: true },
    });
    if (!original) return res.status(404).json({ error: "reply_target_not_found" });
    thread = {
      threadId: original.threadId,
      inReplyTo: original.messageId,
      references: [...original.references, ...(original.messageId ? [original.messageId] : [])].slice(-30),
    };
  }

  const recipientUser = to.length === 1
    ? await db.user.findFirst({ where: { email: { equals: to[0]!, mode: "insensitive" } }, select: { id: true } })
    : null;
  const suppressed = (await db.mailSuppression.findMany({ where: { address: { in: [...to, ...cc] } }, select: { address: true } }))
    .map((entry) => entry.address);

  const rendered = renderManualMail(parsed.data.text);
  const queued = await queueMail({
    kind: "MANUAL",
    from,
    to,
    cc,
    subject: parsed.data.subject.replace(/[\r\n]+/g, " "),
    text: rendered.text,
    html: rendered.html,
    userId: recipientUser?.id ?? null,
    sentById: req.user!.id,
    sentByName: req.user!.username,
    ...(thread ? { threadId: thread.threadId, inReplyTo: thread.inReplyTo, references: thread.references } : {}),
    attachments: files.map((file) => ({
      filename: file.originalname.replace(/[\u0000-\u001f\u007f/\\]+/g, "_").slice(0, 255) || "attachment",
      contentType: /^[\w.+-]+\/[\w.+-]+$/.test(file.mimetype) ? file.mimetype : "application/octet-stream",
      content: file.buffer,
    })),
  });
  res.status(201).json({ id: queued!.id, suppressed });
});

const patchSchema = z.object({ read: z.boolean().optional(), archived: z.boolean().optional(), spam: z.boolean().optional() }).strict();

adminMailRouter.patch("/admin/mail/:id", async (req, res) => {
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) return res.status(400).json({ error: "invalid_body" });
  const message = await db.mailMessage.findUnique({ where: { id: req.params.id }, select: { id: true, direction: true } });
  if (!message) return res.status(404).json({ error: "not_found" });
  const data: Prisma.MailMessageUpdateInput = {};
  if (parsed.data.read !== undefined) data.readAt = parsed.data.read ? new Date() : null;
  if (parsed.data.archived !== undefined) data.archivedAt = parsed.data.archived ? new Date() : null;
  if (parsed.data.spam !== undefined) {
    if (message.direction !== "INBOUND") return res.status(400).json({ error: "not_inbound" });
    data.isSpam = parsed.data.spam;
  }
  await db.mailMessage.update({ where: { id: message.id }, data });
  res.status(204).end();
});

adminMailRouter.post("/admin/mail/:id/retry", async (req, res) => {
  const ok = await retryMail(req.params.id);
  if (!ok) return res.status(409).json({ error: "not_retryable" });
  res.status(204).end();
});

/** Removes the panel's copy. The original stays in the mailbox on the mail server. */
adminMailRouter.delete("/admin/mail/:id", async (req, res) => {
  const deleted = await db.mailMessage.deleteMany({ where: { id: req.params.id, status: { not: "SENDING" } } });
  if (deleted.count === 0) return res.status(404).json({ error: "not_found" });
  res.status(204).end();
});
