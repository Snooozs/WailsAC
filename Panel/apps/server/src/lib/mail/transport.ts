import nodemailer, { type Transporter } from "nodemailer";
import type { MailboxConfig, MailConfig } from "./config.js";

/** SMTP submission to the own mail server, one cached transport per mailbox. The mail server
 * relays onwards on its own; a recipient's server rejecting the mail later comes back as a bounce
 * into the sending mailbox (imap-sync.ts), never as an error here. */

const transports = new Map<string, Transporter>();

function transportFor(config: MailConfig, mailbox: MailboxConfig): Transporter {
  const key = `${config.host}:${config.smtpPort}:${mailbox.address}`;
  let transport = transports.get(key);
  if (!transport) {
    transport = nodemailer.createTransport({
      host: config.host,
      port: config.smtpPort,
      secure: config.smtpPort === 465,
      requireTLS: config.smtpPort !== 465,
      auth: { user: mailbox.address, pass: mailbox.password },
      tls: { servername: config.host, minVersion: "TLSv1.2" },
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 60_000,
    });
    transports.set(key, transport);
  }
  return transport;
}

export type OutboundMail = {
  from: { name: string; address: string };
  to: string[];
  cc: string[];
  replyTo: string | null;
  subject: string;
  text: string | null;
  html: string | null;
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  headers: Record<string, string>;
  attachments: Array<{ filename: string; contentType: string; content: Buffer; cid?: string }>;
};

export type SendResult =
  | { ok: true; response: string }
  | { ok: false; permanent: boolean; error: string; authFailed: boolean };

/** Errors that would fail the same way on every retry. An auth failure is not one of them: it is a
 * configuration problem, and once fixed the queued mail should still go out. */
export function classifySendError(error: unknown): { permanent: boolean; authFailed: boolean; message: string } {
  const value = error as { responseCode?: unknown; code?: unknown; message?: unknown; response?: unknown };
  const responseCode = typeof value?.responseCode === "number" ? value.responseCode : null;
  const code = typeof value?.code === "string" ? value.code : "";
  const text = typeof value?.response === "string" ? value.response : typeof value?.message === "string" ? value.message : String(error);
  const authFailed = code === "EAUTH" || responseCode === 535;
  const permanent = !authFailed && responseCode !== null && responseCode >= 500 && responseCode < 600;
  return { permanent, authFailed, message: `${code || responseCode || "error"}: ${text}`.slice(0, 1000) };
}

export async function sendThroughMailbox(config: MailConfig, mailbox: MailboxConfig, mail: OutboundMail): Promise<SendResult> {
  try {
    const info = await transportFor(config, mailbox).sendMail({
      from: mail.from,
      to: mail.to,
      cc: mail.cc.length > 0 ? mail.cc : undefined,
      replyTo: mail.replyTo ?? undefined,
      subject: mail.subject,
      text: mail.text ?? undefined,
      html: mail.html ?? undefined,
      messageId: mail.messageId,
      inReplyTo: mail.inReplyTo ?? undefined,
      references: mail.references.length > 0 ? mail.references : undefined,
      headers: mail.headers,
      attachments: mail.attachments.map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType,
        content: attachment.content,
        ...(attachment.cid ? { cid: attachment.cid } : {}),
      })),
      // The envelope sender is the mailbox itself, so bounces land where imap-sync.ts reads them.
      envelope: { from: mailbox.address, to: [...mail.to, ...mail.cc] },
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    return { ok: true, response: String(info.response ?? "").slice(0, 500) };
  } catch (error) {
    const classified = classifySendError(error);
    return { ok: false, permanent: classified.permanent, authFailed: classified.authFailed, error: classified.message };
  }
}

/** Tests only. */
export function resetTransportsForTests(): void {
  for (const transport of transports.values()) transport.close();
  transports.clear();
}
