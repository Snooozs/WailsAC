/** Panel mail: the admin mailbox (/dashboard/admin/mail) and the customer's email preferences. */

export const MAIL_FOLDERS = ["inbox", "sent", "system", "failed", "spam", "reports", "archived", "all"] as const;
export type MailFolder = (typeof MAIL_FOLDERS)[number];

export type MailDirectionValue = "INBOUND" | "OUTBOUND";
export type MailStatusValue = "RECEIVED" | "QUEUED" | "SENDING" | "SENT" | "FAILED" | "BOUNCED";
export type MailKindValue = "RECEIVED" | "REPORT" | "BOUNCE" | "MANUAL" | "SYSTEM";

export const MAIL_LIMITS = {
  recipients: 20,
  subject: 200,
  body: 50_000,
  attachments: 10,
  attachmentBytes: 10 * 1024 * 1024,
  searchLength: 100,
  pageSize: 50,
} as const;

export const EMAIL_LOCALES = ["en", "de"] as const;
export type EmailLocale = (typeof EMAIL_LOCALES)[number];

export type MailListItem = {
  id: string;
  direction: MailDirectionValue;
  status: MailStatusValue;
  kind: MailKindValue;
  mailbox: string;
  threadId: string;
  category: string | null;
  fromAddress: string;
  fromName: string | null;
  toAddresses: string[];
  subject: string;
  snippet: string;
  createdAt: string;
  sentAt: string | null;
  receivedAt: string | null;
  readAt: string | null;
  archivedAt: string | null;
  isSpam: boolean;
  attachmentCount: number;
  /** Panel account behind the customer address (sender of inbound, recipient of outbound mail). */
  user: { id: string; username: string } | null;
  sentByName: string | null;
  lastError: string | null;
};

export type MailList = {
  messages: MailListItem[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
};

export type MailAttachmentInfo = {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  inline: boolean;
};

export type MailMessageDetail = MailListItem & {
  ccAddresses: string[];
  replyTo: string | null;
  messageId: string | null;
  textBody: string | null;
  /** Inline images are already rewritten to data: URLs, remote content is left for the viewer to block. */
  htmlBody: string | null;
  authSummary: string | null;
  spamScore: number | null;
  attempts: number;
  nextAttemptAt: string | null;
  attachments: MailAttachmentInfo[];
};

export type MailThread = {
  message: MailMessageDetail;
  /** Every message of the conversation, oldest first, the opened one included. */
  thread: MailListItem[];
};

export type MailOverview = {
  configured: { send: boolean; support: boolean; sync: boolean; automatic: boolean };
  /** The address manual mails go out from. */
  sendAddress: string | null;
  counts: { unread: number } & Record<MailFolder, number>;
  mailboxes: { mailbox: string; folder: string; lastSyncAt: string | null; lastError: string | null }[];
};

export type MailRecipientSuggestion = { userId: string; username: string; email: string };

export type EmailPreferences = {
  email: string;
  /** False when the account has no usable address (Discord gave none or it was never verified). */
  deliverable: boolean;
  /** Set when the address bounced and the panel stopped mailing it. */
  suppressed: boolean;
  licenseReminders: boolean;
  serverAlerts: boolean;
  weeklyDigest: boolean;
  locale: EmailLocale;
};

export type EmailPreferencesUpdate = Partial<Pick<EmailPreferences, "licenseReminders" | "serverAlerts" | "weeklyDigest" | "locale">>;
