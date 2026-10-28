import { describe, expect, it } from "vitest";

import { isDeliverableUserEmail, normalizeAddress, parseAddressList } from "./addresses.js";
import { authSummaryOf, classifyInbound, parseDeliveryStatus, type InboundFacts } from "./classify.js";
import { readMailConfig } from "./config.js";
import { retryDelayMs, MAX_SEND_ATTEMPTS } from "./queue.js";
import { berlinParts, expiryStage, previousBerlinWeek, withoutMassEvents } from "./scheduler.js";
import { escapeHtml, renderManualMail, renderTemplate } from "./templates.js";
import { classifySendError } from "./transport.js";
import { unsubscribeToken, unsubscribeUrl, verifyUnsubscribeToken } from "./unsubscribe.js";

const DAY = 86_400_000;
const URLS = { web: "https://wailsac.eu", discord: "https://discord.gg/wails" };

describe("addresses", () => {
  it("normalizes ordinary mailboxes and rejects anything stranger", () => {
    expect(normalizeAddress("  Max.Mustermann@Example.COM ")).toBe("max.mustermann@example.com");
    for (const bad of ["no-at-sign", "a@b", "a@@b.de", "a b@c.de", "\"quoted\"@x.de", "a@[1.2.3.4]", ".a@b.de", "a..b@c.de", "x@y.de\r\nBcc: z@q.de", 5, null]) {
      expect(normalizeAddress(bad)).toBeNull();
    }
  });

  it("parses lists, drops duplicates and rejects the whole list on one bad entry", () => {
    expect(parseAddressList("a@x.de, B@x.de; a@x.de\n", 5)).toEqual(["a@x.de", "b@x.de"]);
    expect(parseAddressList(["a@x.de", "broken"], 5)).toBeNull();
    expect(parseAddressList("a@x.de,b@x.de,c@x.de", 2)).toBeNull();
    expect(parseAddressList(undefined, 5)).toEqual([]);
  });

  it("never mails Discord placeholders or unverified addresses automatically", () => {
    expect(isDeliverableUserEmail("123456@discord.invalid", true)).toBe(false);
    expect(isDeliverableUserEmail("real@example.com", false)).toBe(false);
    expect(isDeliverableUserEmail("real@example.com", true)).toBe(true);
  });
});

describe("config", () => {
  it("uses only mailboxes that have a password and refuses a short unsubscribe secret", () => {
    const config = readMailConfig({ MAIL_NOREPLY_PASSWORD: "x", EMAIL_UNSUBSCRIBE_SECRET: "short" } as NodeJS.ProcessEnv);
    expect(Object.keys(config.mailboxes)).toEqual(["noreply"]);
    expect(config.mailboxes.noreply?.address).toBe("noreply@wailsac.eu");
    expect(config.unsubscribeSecret).toBeNull();
    expect(config.host).toBe("mail.wailsac.eu");
    expect(config.smtpPort).toBe(465);
    expect(readMailConfig({ MAIL_AUTOMATIC: "off" } as NodeJS.ProcessEnv).automatic).toBe(false);
  });
});

describe("unsubscribe tokens", () => {
  const secret = "s".repeat(40);

  it("round-trips and binds the category", () => {
    const token = unsubscribeToken(secret, "user1", "serverAlerts");
    expect(verifyUnsubscribeToken(secret, token)).toEqual({ userId: "user1", category: "serverAlerts" });
    const swapped = token.replace("serverAlerts", "weeklyDigest");
    expect(verifyUnsubscribeToken(secret, swapped)).toBeNull();
    expect(verifyUnsubscribeToken(secret, token.replace("user1", "user2"))).toBeNull();
    expect(verifyUnsubscribeToken("t".repeat(40), token)).toBeNull();
    expect(verifyUnsubscribeToken(secret, `${token}x`)).toBeNull();
    expect(verifyUnsubscribeToken(secret, undefined)).toBeNull();
  });

  it("builds a URL on the API", () => {
    expect(unsubscribeUrl("https://api.wailsac.eu", secret, "u", "licenseReminders")).toMatch(/^https:\/\/api\.wailsac\.eu\/email\/unsubscribe\?t=u\.licenseReminders\./);
  });
});

describe("templates", () => {
  const footer = { settingsUrl: "https://wailsac.eu/dashboard/account", unsubscribeUrl: "https://api.wailsac.eu/email/unsubscribe?t=abc" };

  it("escapes customer input in the HTML and keeps the subject on one line", () => {
    const mail = renderTemplate(
      "server_offline",
      { serverName: "<img src=x onerror=alert(1)>\r\nBcc: evil@x.de", licenseId: "lic1", lastSeenAt: new Date(0).toISOString(), minutes: 20 },
      "en",
      URLS,
      footer,
    );
    expect(mail.html).not.toContain("<img src=x");
    expect(mail.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toContain("20 minutes");
  });

  it("puts the unsubscribe link only into optional mail", () => {
    const optional = renderTemplate("license_expiry", { serverName: "S", licenseId: "l", licenseType: "TRIAL", expiresAt: new Date(DAY * 400).toISOString(), stage: "7d" }, "de", URLS, footer);
    expect(optional.text).toContain(footer.unsubscribeUrl);
    expect(optional.subject).toContain("endet bald");
    const always = renderTemplate("two_factor_changed", { enabled: false, at: new Date(0).toISOString() }, "en", URLS, { settingsUrl: footer.settingsUrl });
    expect(always.text).not.toContain("unsubscribe");
    expect(always.text).toContain("always sent");
  });

  it("renders every template in both languages", () => {
    const at = new Date(DAY * 400).toISOString();
    const cases = [
      ["license_expiry", { serverName: "S", licenseId: "l", licenseType: "BASIC", expiresAt: at, stage: "ended" }],
      ["license_redeemed", { licenseId: "l", licenseType: "LIFETIME", expiresAt: null }],
      ["server_offline", { serverName: "S", licenseId: "l", lastSeenAt: at, minutes: 16 }],
      ["protection_paused", { serverName: "S", licenseId: "l", at, message: "Protection paused: license server unreachable" }],
      ["member_added", { serverName: "S", actorName: "owner", permissions: ["ALL", "INGAME_PANEL"] }],
      ["member_updated", { serverName: "S", actorName: "owner", permissions: [] }],
      ["member_removed", { serverName: "S", actorName: "owner" }],
      ["team_changed", { serverName: "S", licenseId: "l", actorName: "staff", memberName: "m", change: "removed" }],
      ["api_key_created", { name: "k", serverName: "S", at }],
      ["two_factor_changed", { enabled: true, at }],
      ["weekly_digest", { from: at, to: at, servers: [{ name: "S", online: true, joins: 3, uniquePlayers: 2, bans: 1, expiresAt: null }] }],
    ] as const;
    for (const [id, data] of cases) {
      for (const locale of ["en", "de"] as const) {
        const mail = renderTemplate(id, data as never, locale, URLS, footer);
        expect(mail.subject.length).toBeGreaterThan(5);
        expect(mail.html).toMatch(/^<!doctype html>/);
        expect(mail.text.length).toBeGreaterThan(20);
      }
    }
  });

  it("turns a manual mail into paragraphs without interpreting it", () => {
    const { html } = renderManualMail("Hi <b>there</b>\n\nLine one\nLine two");
    expect(html).toContain("Hi &lt;b&gt;there&lt;/b&gt;");
    expect(html).toContain("Line one<br>Line two");
    expect(escapeHtml(`"'&`)).toBe("&quot;&#39;&amp;");
  });
});

describe("queue schedule", () => {
  it("backs off and then gives up", () => {
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(6)).toBe(6 * 60 * 60_000);
    expect(retryDelayMs(MAX_SEND_ATTEMPTS)).toBeNull();
  });

  it("treats a 5xx reply as final but a failed login as fixable", () => {
    expect(classifySendError({ responseCode: 550, code: "EENVELOPE", response: "550 rejected" })).toMatchObject({ permanent: true, authFailed: false });
    expect(classifySendError({ responseCode: 535, code: "EAUTH", response: "535 auth failed" })).toMatchObject({ permanent: false, authFailed: true });
    expect(classifySendError({ code: "ECONNECTION", message: "refused" })).toMatchObject({ permanent: false, authFailed: false });
  });
});

describe("scheduler helpers", () => {
  const now = new Date("2026-12-20T12:00:00Z");

  it("picks the reminder stage", () => {
    expect(expiryStage(new Date(now.getTime() + 8 * DAY), now)).toBeNull();
    expect(expiryStage(new Date(now.getTime() + 7 * DAY), now)).toBe("7d");
    expect(expiryStage(new Date(now.getTime() + DAY), now)).toBe("1d");
    expect(expiryStage(new Date(now.getTime() + 1000), now)).toBe("1d");
    expect(expiryStage(now, now)).toBe("ended");
    expect(expiryStage(new Date(now.getTime() - 2 * DAY), now)).toBe("ended");
    expect(expiryStage(new Date(now.getTime() - 4 * DAY), now)).toBeNull();
  });

  it("drops events that many servers share", () => {
    const base = now.getTime();
    const items = [0, 10_000, 20_000, 30_000, 40_000, 10 * 60_000].map((offset) => base + offset);
    expect(withoutMassEvents(items, (value) => value, 120_000, 5)).toEqual([base + 10 * 60_000]);
    expect(withoutMassEvents(items.slice(0, 4), (value) => value, 120_000, 5)).toHaveLength(4);
  });

  it("finds last week's Monday midnight in Berlin across the clock change", () => {
    // Monday 2026-10-26: the week before ends with the switch to winter time on Sunday 2026-10-25.
    const { from, to } = previousBerlinWeek(new Date("2026-10-26T09:00:00Z"));
    expect(from.toISOString()).toBe("2026-10-18T22:00:00.000Z");
    expect(to.toISOString()).toBe("2026-10-25T23:00:00.000Z");
    expect(berlinParts(new Date("2026-11-02T09:00:00Z"))).toMatchObject({ weekday: 1, hour: 10 });
  });
});

const postfixBounce = (originalId: string): InboundFacts => ({
  from: "mailer-daemon@mail.wailsac.eu",
  to: ["noreply@wailsac.eu"],
  subject: "Undelivered Mail Returned to Sender",
  contentType: "multipart/report",
  reportType: "delivery-status",
  headers: { "auto-submitted": "auto-replied" },
  attachments: [
    {
      filename: null,
      contentType: "message/delivery-status",
      content: Buffer.from(
        "Reporting-MTA: dns; mail.wailsac.eu\r\nArrival-Date: Tue, 27 Oct 2026\r\n\r\nFinal-Recipient: rfc822; someone@t-online.de\r\nOriginal-Recipient: rfc822;someone@t-online.de\r\nAction: failed\r\nStatus: 5.0.0\r\nRemote-MTA: dns; mx00.t-online.de\r\nDiagnostic-Code: smtp; 554 IP=5.175.192.21 - A problem occurred.\r\n",
      ),
    },
    { filename: null, contentType: "text/rfc822-headers", content: Buffer.from(`From: Wails <noreply@wailsac.eu>\r\nMessage-ID:\r\n ${originalId}\r\nSubject: x\r\n`) },
  ],
  folder: "INBOX",
});

describe("inbound classification", () => {
  it("reads a Postfix bounce down to the original message", () => {
    const result = classifyInbound(postfixBounce("<abc@wailsac.eu>"));
    expect(result.kind).toBe("BOUNCE");
    expect(result.bounce).toMatchObject({ originalMessageId: "<abc@wailsac.eu>", permanent: true, delayed: false });
    expect(result.bounce!.recipients[0]).toMatchObject({ address: "someone@t-online.de", status: "5.0.0" });
    expect(result.isSpam).toBe(false);
  });

  it("recognizes a delay notice as not failed", () => {
    const { recipients } = parseDeliveryStatus("Final-Recipient: rfc822; a@b.de\nAction: delayed\nStatus: 4.4.1\n");
    expect(recipients).toEqual([{ address: "a@b.de", action: "delayed", status: "4.4.1", diagnostic: null }]);
  });

  it("files DMARC aggregate reports as reports", () => {
    const facts: InboundFacts = {
      from: "noreply-dmarc-support@google.com",
      to: ["dmarc@wailsac.eu"],
      subject: "Report domain: wailsac.eu Submitter: google.com Report-ID: 123",
      contentType: "multipart/mixed",
      reportType: null,
      headers: {},
      attachments: [{ filename: "google.com!wailsac.eu!1!2.zip", contentType: "application/zip", content: Buffer.from("PK") }],
      folder: "INBOX",
    };
    expect(classifyInbound(facts).kind).toBe("REPORT");
  });

  it("marks spam, auto-replies and reads the checks of the receiving server", () => {
    const facts: InboundFacts = {
      from: "a@example.com",
      to: ["support@wailsac.eu"],
      subject: "Out of office",
      contentType: "text/plain",
      reportType: null,
      headers: {
        "auto-submitted": "auto-replied",
        "x-spamd-result": "default: False [-3.60 / 15.00];",
        "authentication-results": "mail.wailsac.eu; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=a@example.com; dmarc=pass (policy=none)",
      },
      attachments: [],
      folder: "INBOX",
    };
    const result = classifyInbound(facts);
    expect(result).toMatchObject({ kind: "RECEIVED", autoReply: true, isSpam: false, spamScore: -3.6, authSummary: "spf=pass dkim=pass dmarc=pass" });
    expect(classifyInbound({ ...facts, folder: "Junk" }).isSpam).toBe(true);
    expect(classifyInbound({ ...facts, headers: { "x-spam": "Yes" } }).isSpam).toBe(true);
    expect(authSummaryOf({ ...facts, headers: {} })).toBeNull();
  });
});
