import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, queueMailMock } = vi.hoisted(() => ({
  dbMock: {
    user: { findUnique: vi.fn() },
    mailSuppression: { findUnique: vi.fn() },
  },
  queueMailMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("./queue.js", () => ({ queueMail: queueMailMock }));

import { readMailConfig, resetMailConfigForTests } from "./config.js";
import { queueUserMail } from "./notices.js";
import { verifyUnsubscribeToken } from "./unsubscribe.js";

const SECRET = "u".repeat(40);
const user = (overrides: Record<string, unknown> = {}) => ({
  id: "user1",
  email: "Owner@Example.com",
  emailVerified: true,
  isBanned: false,
  emailPreference: null,
  ...overrides,
});
const expiry = {
  userId: "user1",
  template: "license_expiry" as const,
  data: { serverName: "S", licenseId: "l", licenseType: "TRIAL", expiresAt: "2026-12-31T22:59:59.000Z", stage: "7d" as const },
  dedupeKey: "k",
};

function configure(env: Record<string, string>) {
  resetMailConfigForTests(readMailConfig({ MAIL_NOREPLY_PASSWORD: "p", MAIL_SUPPORT_PASSWORD: "q", EMAIL_UNSUBSCRIBE_SECRET: SECRET, ...env } as NodeJS.ProcessEnv));
}

beforeEach(() => {
  vi.clearAllMocks();
  configure({});
  dbMock.user.findUnique.mockResolvedValue(user());
  dbMock.mailSuppression.findUnique.mockResolvedValue(null);
  queueMailMock.mockResolvedValue({ id: "m1" });
});

describe("queueUserMail", () => {
  it("queues an optional mail with a one-click unsubscribe header bound to the user and category", async () => {
    expect(await queueUserMail(expiry)).toBe("queued");
    const input = queueMailMock.mock.calls[0]![0];
    expect(input).toMatchObject({ kind: "SYSTEM", from: "noreply", to: ["owner@example.com"], replyTo: "support@wailsac.eu", dedupeKey: "k", category: "license_expiry" });
    expect(input.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const token = /t=([^>]+)>/.exec(input.headers["List-Unsubscribe"])![1]!;
    expect(verifyUnsubscribeToken(SECRET, decodeURIComponent(token))).toEqual({ userId: "user1", category: "licenseReminders" });
  });

  it("reports a duplicate when the dedupe key exists already", async () => {
    queueMailMock.mockResolvedValue(null);
    expect(await queueUserMail(expiry)).toBe("duplicate");
  });

  it("sends security notices without an unsubscribe link", async () => {
    await queueUserMail({ userId: "user1", template: "two_factor_changed", data: { enabled: true, at: new Date(0).toISOString() }, dedupeKey: "k2" });
    expect(queueMailMock.mock.calls[0]![0].headers["List-Unsubscribe"]).toBeUndefined();
  });

  it.each([
    ["no noreply mailbox", () => configure({ MAIL_NOREPLY_PASSWORD: "" })],
    ["automatic mail switched off", () => configure({ MAIL_AUTOMATIC: "off" })],
    ["no unsubscribe secret for an optional mail", () => configure({ EMAIL_UNSUBSCRIBE_SECRET: "" })],
    ["a Discord placeholder address", () => dbMock.user.findUnique.mockResolvedValue(user({ email: "1@discord.invalid" }))],
    ["an unverified address", () => dbMock.user.findUnique.mockResolvedValue(user({ emailVerified: false }))],
    ["a banned account", () => dbMock.user.findUnique.mockResolvedValue(user({ isBanned: true }))],
    ["an opt-out", () => dbMock.user.findUnique.mockResolvedValue(user({ emailPreference: { licenseReminders: false, serverAlerts: true, weeklyDigest: false, locale: "en" } }))],
    ["a bounced address", () => dbMock.mailSuppression.findUnique.mockResolvedValue({ address: "owner@example.com" })],
  ])("skips it for %s", async (_label, arrange) => {
    arrange();
    expect(await queueUserMail(expiry)).toBe("skipped");
    expect(queueMailMock).not.toHaveBeenCalled();
  });

  it("keeps the weekly summary off until it is turned on", async () => {
    const digest = { userId: "user1", template: "weekly_digest" as const, data: { from: "2026-10-19T00:00:00Z", to: "2026-10-25T00:00:00Z", servers: [] }, dedupeKey: "d" };
    expect(await queueUserMail(digest)).toBe("skipped");
    dbMock.user.findUnique.mockResolvedValue(user({ emailPreference: { licenseReminders: true, serverAlerts: true, weeklyDigest: true, locale: "de" } }));
    expect(await queueUserMail(digest)).toBe("queued");
    expect(queueMailMock.mock.calls[0]![0].subject).toContain("Wails-Woche");
  });
});
