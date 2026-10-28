import { normalizeAddress } from "./addresses.js";

/** Sorting of inbound mail. Pure functions over the parts of a parsed message the decision needs,
 * so tests can build them by hand. */

export type InboundFacts = {
  from: string | null;
  to: string[];
  subject: string;
  /** Lower-case top-level type, e.g. "multipart/report". */
  contentType: string;
  reportType: string | null;
  /** Lower-case header name -> raw value of its first occurrence. */
  headers: Record<string, string>;
  attachments: Array<{ filename: string | null; contentType: string; content: Buffer }>;
  folder: string;
};

export type BounceRecipient = { address: string; action: string; status: string | null; diagnostic: string | null };

export type BounceInfo = {
  recipients: BounceRecipient[];
  originalMessageId: string | null;
  /** At least one recipient failed with a 5.x.x status. */
  permanent: boolean;
  /** Only "still trying" notices, nothing failed yet. */
  delayed: boolean;
};

export type InboundClass = {
  kind: "RECEIVED" | "REPORT" | "BOUNCE";
  autoReply: boolean;
  isSpam: boolean;
  spamScore: number | null;
  authSummary: string | null;
  bounce: BounceInfo | null;
};

const REPORT_ATTACHMENT = /\.(?:xml|xml\.gz|gz|zip)$/i;
const REPORT_TYPES = new Set(["application/gzip", "application/x-gzip", "application/zip", "application/x-zip-compressed", "application/xml", "text/xml", "application/tlsrpt+gzip", "application/tlsrpt+json"]);

function header(facts: InboundFacts, name: string): string {
  return facts.headers[name] ?? "";
}

export function isReport(facts: InboundFacts): boolean {
  const toReportAddress = facts.to.some((address) => /^(?:dmarc|tlsrpt|tls-reports?)@/i.test(address));
  const reportSubject = /^\s*report domain:/i.test(facts.subject) || /\breport-id\b/i.test(facts.subject);
  const reportAttachment = facts.attachments.some(
    (attachment) => REPORT_TYPES.has(attachment.contentType.toLowerCase()) || (attachment.filename !== null && REPORT_ATTACHMENT.test(attachment.filename)),
  );
  if (header(facts, "tls-report-domain") || header(facts, "tls-report-submitter")) return true;
  return reportAttachment && (toReportAddress || reportSubject);
}

/** Fields of a message/delivery-status body: one block for the message, one per recipient. */
export function parseDeliveryStatus(text: string): { recipients: BounceRecipient[] } {
  const recipients: BounceRecipient[] = [];
  const unfolded = text.replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  for (const block of unfolded.split(/\n\s*\n/)) {
    const fields = new Map<string, string>();
    for (const line of block.split("\n")) {
      const match = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
      if (match) fields.set(match[1]!.toLowerCase(), match[2]!.trim());
    }
    const recipientField = fields.get("final-recipient") ?? fields.get("original-recipient");
    if (!recipientField) continue;
    const address = normalizeAddress(recipientField.replace(/^rfc822;\s*/i, ""));
    if (!address) continue;
    recipients.push({
      address,
      action: (fields.get("action") ?? "failed").toLowerCase(),
      status: fields.get("status") ?? null,
      diagnostic: fields.get("diagnostic-code")?.replace(/^smtp;\s*/i, "").slice(0, 500) ?? null,
    });
  }
  return { recipients };
}

export function originalMessageIdOf(facts: InboundFacts): string | null {
  for (const attachment of facts.attachments) {
    const type = attachment.contentType.toLowerCase();
    if (type !== "text/rfc822-headers" && type !== "message/rfc822" && type !== "message/rfc822-headers") continue;
    const headerPart = attachment.content.toString("utf8").replace(/\r\n/g, "\n").split(/\n\n/)[0] ?? "";
    const match = /^message-id:\s*(<[^>\s]+>)/im.exec(headerPart.replace(/\n[ \t]+/g, " "));
    if (match) return match[1]!;
  }
  return null;
}

export function bounceOf(facts: InboundFacts): BounceInfo | null {
  const dsn = facts.contentType === "multipart/report" && (facts.reportType ?? "").toLowerCase() === "delivery-status";
  const statusPart = facts.attachments.find((attachment) => {
    const type = attachment.contentType.toLowerCase();
    return type === "message/delivery-status" || type === "message/global-delivery-status";
  });
  if (!dsn && !statusPart) return null;
  const { recipients } = statusPart ? parseDeliveryStatus(statusPart.content.toString("utf8")) : { recipients: [] };
  const failed = recipients.filter((recipient) => recipient.action === "failed");
  return {
    recipients,
    originalMessageId: originalMessageIdOf(facts),
    permanent: failed.some((recipient) => (recipient.status ?? "5").startsWith("5")),
    delayed: recipients.length > 0 && failed.length === 0 && recipients.every((recipient) => recipient.action === "delayed"),
  };
}

export function isAutoReply(facts: InboundFacts): boolean {
  const autoSubmitted = header(facts, "auto-submitted").trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  if (header(facts, "x-autoreply") || header(facts, "x-autorespond")) return true;
  return /^(?:auto_reply|auto-reply)$/i.test(header(facts, "precedence").trim());
}

/** rspamd: "default: False [-3.60 / 15.00];" */
export function spamScoreOf(facts: InboundFacts): number | null {
  const match = /\[\s*(-?\d+(?:\.\d+)?)\s*\/\s*-?\d+(?:\.\d+)?\s*\]/.exec(header(facts, "x-spamd-result"));
  return match ? Number(match[1]) : null;
}

export function isSpam(facts: InboundFacts): boolean {
  if (/^(?:junk|spam)$/i.test(facts.folder)) return true;
  if (/^yes\b/i.test(header(facts, "x-spam").trim())) return true;
  if (/^yes\b/i.test(header(facts, "x-spam-flag").trim())) return true;
  return /^default:\s*true\b/i.test(header(facts, "x-spamd-result").trim());
}

/** "spf=pass dkim=pass dmarc=pass" from the receiving server's Authentication-Results. */
export function authSummaryOf(facts: InboundFacts): string | null {
  const results = header(facts, "authentication-results");
  if (!results) return null;
  const parts: string[] = [];
  for (const method of ["spf", "dkim", "dmarc"]) {
    const match = new RegExp(`\\b${method}=([a-z]+)`, "i").exec(results);
    if (match) parts.push(`${method}=${match[1]!.toLowerCase()}`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

export function classifyInbound(facts: InboundFacts): InboundClass {
  const bounce = bounceOf(facts);
  const kind = bounce ? "BOUNCE" : isReport(facts) ? "REPORT" : "RECEIVED";
  return {
    kind,
    autoReply: isAutoReply(facts),
    isSpam: kind === "RECEIVED" && isSpam(facts),
    spamScore: spamScoreOf(facts),
    authSummary: authSummaryOf(facts),
    bounce,
  };
}
