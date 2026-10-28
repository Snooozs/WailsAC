import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: { user: { findUnique: vi.fn() }, emailPreference: { upsert: vi.fn() } },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import { readMailConfig, resetMailConfigForTests } from "../lib/mail/config.js";
import { unsubscribeToken } from "../lib/mail/unsubscribe.js";
import { emailUnsubscribeRouter } from "./email-unsubscribe.js";

const SECRET = "k".repeat(48);
let httpServer: Server | null = null;

async function start(): Promise<string> {
  const app = express();
  app.use(emailUnsubscribeRouter);
  await new Promise<void>((resolve) => {
    httpServer = app.listen(0, "127.0.0.1", () => resolve());
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
  httpServer = null;
});

beforeEach(() => {
  vi.clearAllMocks();
  resetMailConfigForTests(readMailConfig({ EMAIL_UNSUBSCRIBE_SECRET: SECRET } as NodeJS.ProcessEnv));
  dbMock.user.findUnique.mockResolvedValue({ id: "user1" });
  dbMock.emailPreference.upsert.mockResolvedValue({});
});

describe("/email/unsubscribe", () => {
  it("only shows a button on GET, so a link scanner changes nothing", async () => {
    const base = await start();
    const token = unsubscribeToken(SECRET, "user1", "serverAlerts");
    const response = await fetch(`${base}/email/unsubscribe?t=${encodeURIComponent(token)}`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<form method=\"post\"");
    expect(response.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(dbMock.emailPreference.upsert).not.toHaveBeenCalled();
  });

  it("turns the category off on the one-click POST", async () => {
    const base = await start();
    const token = unsubscribeToken(SECRET, "user1", "weeklyDigest");
    const response = await fetch(`${base}/email/unsubscribe?t=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(response.status).toBe(200);
    expect(dbMock.emailPreference.upsert).toHaveBeenCalledWith({
      where: { userId: "user1" },
      create: { userId: "user1", weeklyDigest: false },
      update: { weeklyDigest: false },
    });
  });

  it("rejects a forged or foreign token", async () => {
    const base = await start();
    const forged = unsubscribeToken("x".repeat(48), "user1", "serverAlerts");
    const response = await fetch(`${base}/email/unsubscribe?t=${encodeURIComponent(forged)}`, { method: "POST" });
    expect(response.status).toBe(400);
    expect(dbMock.emailPreference.upsert).not.toHaveBeenCalled();
  });
});
