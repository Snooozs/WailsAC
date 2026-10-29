import { describe, expect, it } from "vitest";

import { parseInbound } from "./imap-sync.js";

function postfixBounce(originalMessageId: string): Buffer {
  return Buffer.from(
    [
      "From: MAILER-DAEMON@mail.wailsac.eu (Mail Delivery System)",
      "To: noreply@wailsac.eu",
      "Subject: Undelivered Mail Returned to Sender",
      "Message-ID: <20261029100000.ABC123@mail.wailsac.eu>",
      "Auto-Submitted: auto-replied",
      'Content-Type: multipart/report; report-type=delivery-status; boundary="B"',
      "",
      "--B",
      "Content-Type: text/plain; charset=us-ascii",
      "",
      "I'm sorry to have to inform you that your message could not be delivered.",
      "--B",
      "Content-Type: message/delivery-status",
      "",
      "Reporting-MTA: dns; mail.wailsac.eu",
      "",
      "Final-Recipient: rfc822; gone@example.org",
      "Original-Recipient: rfc822;gone@example.org",
      "Action: failed",
      "Status: 5.1.1",
      "Diagnostic-Code: smtp; 550 5.1.1 <gone@example.org>: Recipient address rejected",
      "",
      "--B",
      "Content-Type: text/rfc822-headers",
      "",
      `Message-ID: ${originalMessageId}`,
      "Subject: Your license ends in 7 days",
      "",
      "--B--",
      "",
    ].join("\r\n"),
  );
}

describe("parseInbound", () => {
  it("recognises a real Postfix bounce with its failed recipient and original", async () => {
    const { classified } = await parseInbound(postfixBounce("<0123456789abcdef0123456789abcdef@wailsac.eu>"), "INBOX");
    expect(classified.kind).toBe("BOUNCE");
    expect(classified.bounce).toMatchObject({
      originalMessageId: "<0123456789abcdef0123456789abcdef@wailsac.eu>",
      permanent: true,
      delayed: false,
      recipients: [{ address: "gone@example.org", action: "failed", status: "5.1.1" }],
    });
  });

  it("keeps an ordinary mail an ordinary mail", async () => {
    const source = Buffer.from(
      ["From: Max <max@example.com>", "To: support@wailsac.eu", "Subject: Help", "Message-ID: <m1@example.com>", "Content-Type: text/plain", "", "Hello"].join("\r\n"),
    );
    const { parsed, classified } = await parseInbound(source, "INBOX");
    expect(classified.kind).toBe("RECEIVED");
    expect(classified.bounce).toBeNull();
    expect(parsed.text?.trim()).toBe("Hello");
  });
});
