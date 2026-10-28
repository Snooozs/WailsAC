import { describe, expect, it } from "vitest";

import { counterparty, forwardSubject, mailSrcDoc, quoteForReply, replyRecipients, replySubject, statusBadge } from "./mail-format";

describe("mail-format", () => {
  it("prefixes a reply subject once", () => {
    expect(replySubject("Ticket")).toBe("Re: Ticket");
    expect(replySubject("Re: Ticket")).toBe("Re: Ticket");
    expect(replySubject("AW: Ticket")).toBe("AW: Ticket");
    expect(replySubject("")).toBe("Re: (no subject)");
    expect(forwardSubject("Fwd: x")).toBe("Fwd: x");
  });

  it("answers the sender of inbound mail and the recipients of outbound mail", () => {
    expect(replyRecipients({ direction: "INBOUND", replyTo: null, fromAddress: "a@x.de", toAddresses: ["support@wailsac.eu"] })).toBe("a@x.de");
    expect(replyRecipients({ direction: "INBOUND", replyTo: "b@x.de", fromAddress: "a@x.de", toAddresses: [] })).toBe("b@x.de");
    expect(replyRecipients({ direction: "OUTBOUND", replyTo: null, fromAddress: "support@wailsac.eu", toAddresses: ["a@x.de", "c@x.de"] })).toBe("a@x.de, c@x.de");
  });

  it("quotes the original text", () => {
    const text = quoteForReply({ fromName: "Max", fromAddress: "max@x.de", textBody: "Hi\n\nThanks", receivedAt: null, sentAt: null, createdAt: "" }, "Oct 28");
    expect(text).toBe("\n\nOn Oct 28, Max <max@x.de> wrote:\n> Hi\n>\n> Thanks");
  });

  it("blocks remote content in HTML mail before the mail's own markup", () => {
    const doc = mailSrcDoc('<html><head><meta http-equiv="refresh" content="0;url=https://evil.test"></head><body><img src="https://tracker.test/p.gif"></body></html>');
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<html>"));
    expect(doc).toContain("img-src data:");
    expect(doc).toContain("default-src 'none'");
  });

  it("labels states and the other side of a conversation", () => {
    expect(statusBadge({ direction: "OUTBOUND", status: "BOUNCED", kind: "SYSTEM", isSpam: false, category: null })?.label).toBe("Bounced");
    expect(statusBadge({ direction: "OUTBOUND", status: "SENT", kind: "MANUAL", isSpam: false, category: null })).toBeNull();
    expect(statusBadge({ direction: "INBOUND", status: "RECEIVED", kind: "RECEIVED", isSpam: true, category: null })?.label).toBe("Spam");
    expect(counterparty({ direction: "OUTBOUND", fromName: null, fromAddress: "x", toAddresses: ["a@x.de", "b@x.de", "c@x.de"] })).toBe("a@x.de +2");
    expect(counterparty({ direction: "INBOUND", fromName: "", fromAddress: "a@x.de", toAddresses: [] })).toBe("a@x.de");
  });
});
