import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, queueMailMock, retryMailMock } = vi.hoisted(() => ({
  dbMock: {
    mailMessage: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
    mailAttachment: { findFirst: vi.fn() },
    mailboxSyncState: { findMany: vi.fn() },
    mailSuppression: { findMany: vi.fn() },
    user: { findMany: vi.fn(), findFirst: vi.fn() },
    auditEvent: { create: vi.fn() },
  },
  queueMailMock: vi.fn(),
  retryMailMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/mail/queue.js", () => ({ queueMail: queueMailMock, retryMail: retryMailMock }));
vi.mock("../lib/mail/imap-sync.js", () => ({ syncAllMailboxes: vi.fn(async () => undefined) }));

import { readMailConfig, resetMailConfigForTests } from "../lib/mail/config.js";
import { adminMailRouter } from "./admin-mail.js";

let httpServer: Server | null = null;

async function start(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: "admin-1", username: "staff", email: "staff@example.test", isAdmin: true };
    next();
  });
  app.use("/api", adminMailRouter);
  await new Promise<void>((resolve) => {
    httpServer = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return `http://127.0.0.1:${address.port}/api`;
}

afterEach(async () => {
  if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
  httpServer = null;
});

beforeEach(() => {
  vi.clearAllMocks();
  resetMailConfigForTests(readMailConfig({ MAIL_SUPPORT_PASSWORD: "s", MAIL_NOREPLY_PASSWORD: "n" } as NodeJS.ProcessEnv));
  dbMock.mailSuppression.findMany.mockResolvedValue([]);
  dbMock.user.findFirst.mockResolvedValue(null);
  dbMock.auditEvent.create.mockResolvedValue({});
  queueMailMock.mockResolvedValue({ id: "new1" });
});

function form(fields: Record<string, string>, files: Array<{ name: string; body: string; type?: string }> = []) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  for (const file of files) data.append("files", new Blob([file.body], { type: file.type ?? "text/plain" }), file.name);
  return data;
}

describe("POST /admin/mail/send", () => {
  it("queues a manual mail from support@ with its attachments", async () => {
    const base = await start();
    const response = await fetch(`${base}/admin/mail/send`, {
      method: "POST",
      body: form({ to: "Customer@Example.com, second@example.com", subject: "Hello\r\nBcc: x@y.de", text: "Hi" }, [{ name: "log.txt", body: "abc" }]),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "new1", suppressed: [] });
    const input = queueMailMock.mock.calls[0]![0];
    expect(input).toMatchObject({ kind: "MANUAL", from: "support", to: ["customer@example.com", "second@example.com"], sentById: "admin-1", sentByName: "staff" });
    expect(input.subject).toBe("Hello Bcc: x@y.de");
    expect(input.attachments).toHaveLength(1);
    expect(input.attachments[0].filename).toBe("log.txt");
    expect(input.attachments[0].content.toString()).toBe("abc");
  });

  it("threads a reply onto the original", async () => {
    dbMock.mailMessage.findUnique.mockResolvedValue({ threadId: "t1", messageId: "<orig@example.com>", references: ["<root@example.com>"] });
    const base = await start();
    const response = await fetch(`${base}/admin/mail/send`, { method: "POST", body: form({ to: "a@example.com", subject: "Re: x", text: "y", replyToId: "orig1" }) });
    expect(response.status).toBe(201);
    expect(queueMailMock.mock.calls[0]![0]).toMatchObject({
      threadId: "t1",
      inReplyTo: "<orig@example.com>",
      references: ["<root@example.com>", "<orig@example.com>"],
    });
  });

  it("rejects bad recipients and a missing mailbox", async () => {
    const base = await start();
    let response = await fetch(`${base}/admin/mail/send`, { method: "POST", body: form({ to: "not an address", subject: "x", text: "y" }) });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("invalid_recipients");
    resetMailConfigForTests(readMailConfig({} as NodeJS.ProcessEnv));
    response = await fetch(`${base}/admin/mail/send`, { method: "POST", body: form({ to: "a@example.com", subject: "x", text: "y" }) });
    expect(response.status).toBe(503);
    expect(queueMailMock).not.toHaveBeenCalled();
  });

  it("warns about addresses that bounced before", async () => {
    dbMock.mailSuppression.findMany.mockResolvedValue([{ address: "a@example.com" }]);
    const base = await start();
    const response = await fetch(`${base}/admin/mail/send`, { method: "POST", body: form({ to: "a@example.com", subject: "x", text: "y" }) });
    expect(((await response.json()) as { suppressed: string[] }).suppressed).toEqual(["a@example.com"]);
  });
});

describe("attachments", () => {
  it("are always a download, never rendered on the API origin", async () => {
    dbMock.mailAttachment.findFirst.mockResolvedValue({ filename: "evil.html", content: new Uint8Array(Buffer.from("<script>alert(1)</script>")) });
    const base = await start();
    const response = await fetch(`${base}/admin/mail/m1/attachments/a1`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-disposition")).toContain('attachment; filename="evil.html"');
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(dbMock.mailAttachment.findFirst).toHaveBeenCalledWith({ where: { id: "a1", messageId: "m1" } });
  });
});

describe("PATCH /admin/mail/:id", () => {
  it("only marks inbound mail as spam", async () => {
    dbMock.mailMessage.findUnique.mockResolvedValue({ id: "m1", direction: "OUTBOUND" });
    const base = await start();
    const response = await fetch(`${base}/admin/mail/m1`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ spam: true }) });
    expect(response.status).toBe(400);
    expect(dbMock.mailMessage.update).not.toHaveBeenCalled();
  });

  it("rejects unknown fields", async () => {
    const base = await start();
    const response = await fetch(`${base}/admin/mail/m1`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "SENT" }) });
    expect(response.status).toBe(400);
  });
});

describe("GET /admin/mail/:id", () => {
  it("marks inbound mail as read and logs the look once", async () => {
    const message = {
      id: "m1",
      direction: "INBOUND",
      status: "RECEIVED",
      kind: "RECEIVED",
      mailbox: "support@wailsac.eu",
      threadId: "m1",
      category: null,
      fromAddress: "a@example.com",
      fromName: null,
      toAddresses: ["support@wailsac.eu"],
      ccAddresses: [],
      replyTo: null,
      messageId: "<x@example.com>",
      subject: "Help",
      snippet: "Help",
      textBody: "Help",
      htmlBody: null,
      authSummary: null,
      spamScore: null,
      attempts: 0,
      nextAttemptAt: null,
      createdAt: new Date(0),
      sentAt: null,
      receivedAt: new Date(0),
      readAt: null,
      archivedAt: null,
      isSpam: false,
      userId: null,
      sentByName: null,
      lastError: null,
      attachments: [],
    };
    dbMock.mailMessage.findUnique.mockResolvedValue(message);
    dbMock.mailMessage.findMany.mockResolvedValue([]);
    dbMock.user.findMany.mockResolvedValue([]);
    const base = await start();
    const response = await fetch(`${base}/admin/mail/m1`);
    expect(response.status).toBe(200);
    expect(dbMock.mailMessage.update).toHaveBeenCalledWith({ where: { id: "m1" }, data: { readAt: expect.any(Date) } });
    await vi.waitFor(() => expect(dbMock.auditEvent.create).toHaveBeenCalledTimes(1));
    expect(dbMock.auditEvent.create.mock.calls[0]![0].data.action).toBe("VIEW /api/admin/mail/m1");
    await fetch(`${base}/admin/mail/m1?refresh=1`);
    expect(dbMock.auditEvent.create).toHaveBeenCalledTimes(1);
  });
});
