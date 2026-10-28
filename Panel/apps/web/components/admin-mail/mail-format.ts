import type { MailListItem, MailMessageDetail } from "@/lib/types";

/** Pure helpers of the admin mailbox, kept apart from the components so they can be tested. */

export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  return /^(?:re|aw|antw):/i.test(trimmed) ? trimmed : `Re: ${trimmed || "(no subject)"}`;
}

export function forwardSubject(subject: string): string {
  const trimmed = subject.trim();
  return /^(?:fwd?|wg):/i.test(trimmed) ? trimmed : `Fwd: ${trimmed || "(no subject)"}`;
}

/** Who a reply goes to: the sender of an inbound mail (its Reply-To first), the recipients of an outbound one. */
export function replyRecipients(message: Pick<MailMessageDetail, "direction" | "replyTo" | "fromAddress" | "toAddresses">): string {
  if (message.direction === "INBOUND") return message.replyTo ?? message.fromAddress;
  return message.toAddresses.join(", ");
}

export function sentAt(item: Pick<MailListItem, "receivedAt" | "sentAt" | "createdAt">): string {
  return item.receivedAt ?? item.sentAt ?? item.createdAt;
}

export function quoteForReply(message: Pick<MailMessageDetail, "fromName" | "fromAddress" | "textBody" | "receivedAt" | "sentAt" | "createdAt">, when: string): string {
  const sender = message.fromName ? `${message.fromName} <${message.fromAddress}>` : message.fromAddress;
  const body = (message.textBody ?? "").replace(/\r\n?/g, "\n").trimEnd();
  const quoted = body
    .split("\n")
    .slice(0, 400)
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  return `\n\nOn ${when}, ${sender} wrote:\n${quoted}`;
}

/** The other side of a conversation, as shown in the list. */
export function counterparty(item: Pick<MailListItem, "direction" | "fromName" | "fromAddress" | "toAddresses">): string {
  if (item.direction === "INBOUND") return item.fromName || item.fromAddress;
  const [first, ...rest] = item.toAddresses;
  return rest.length > 0 ? `${first} +${rest.length}` : first ?? "—";
}

export type StatusBadge = { label: string; tone: "muted" | "warning" | "danger" | "success" };

export function statusBadge(item: Pick<MailListItem, "direction" | "status" | "kind" | "isSpam" | "category">): StatusBadge | null {
  if (item.direction === "INBOUND") {
    if (item.isSpam) return { label: "Spam", tone: "warning" };
    if (item.kind === "BOUNCE") return { label: "Bounce", tone: "danger" };
    if (item.kind === "REPORT") return { label: "Report", tone: "muted" };
    if (item.category === "auto_reply") return { label: "Auto-reply", tone: "muted" };
    return null;
  }
  switch (item.status) {
    case "QUEUED":
      return { label: "Queued", tone: "muted" };
    case "SENDING":
      return { label: "Sending", tone: "muted" };
    case "FAILED":
      return { label: "Failed", tone: "danger" };
    case "BOUNCED":
      return { label: "Bounced", tone: "danger" };
    default:
      return null;
  }
}

const TEMPLATE_LABELS: Record<string, string> = {
  license_expiry: "License reminder",
  license_redeemed: "License redeemed",
  server_offline: "Server offline",
  protection_paused: "Protection problem",
  member_added: "Team: added",
  member_updated: "Team: rights changed",
  member_removed: "Team: removed",
  team_changed: "Team change",
  api_key_created: "API key created",
  two_factor_changed: "2FA changed",
  weekly_digest: "Weekly summary",
};

export function templateLabel(category: string | null): string | null {
  return category ? TEMPLATE_LABELS[category] ?? null : null;
}

/** HTML mail runs in a sandboxed frame without scripts. On top of the panel's own policy, which the
 * frame inherits, only inline images load: remote ones would tell the sender the mail was opened. */
export function mailSrcDoc(html: string): string {
  const guard =
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">` +
    `<base target="_blank">`;
  return `${guard}${html}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
