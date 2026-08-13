import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, hasActiveAccessibleLicenseMock, enqueueGlobalDiscordLogMock } = vi.hoisted(() => ({
  dbMock: {
    chatMessage: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
  },
  hasActiveAccessibleLicenseMock: vi.fn(),
  enqueueGlobalDiscordLogMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({ db: dbMock }));
vi.mock("../lib/license-access.js", () => ({
  hasActiveAccessibleLicense: hasActiveAccessibleLicenseMock,
}));
vi.mock("../lib/discord-webhooks.js", () => ({
  enqueueGlobalDiscordLog: enqueueGlobalDiscordLogMock,
}));

import { chatRouter } from "./chat.js";

let server: Server | null = null;

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(user: { id: string; isAdmin: boolean }): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      id: user.id,
      username: user.isAdmin ? "admin" : "customer",
      email: `${user.id}@example.test`,
      isAdmin: user.isAdmin,
    };
    next();
  });
  app.use(chatRouter);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

const message = {
  id: "message-1",
  authorId: "owner-1",
  author: { id: "owner-1", username: "owner", image: null },
  isStaff: false,
  content: "hello",
  createdAt: new Date("2026-08-01T00:00:00Z"),
};

describe("community chat message deletion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasActiveAccessibleLicenseMock.mockResolvedValue(true);
    dbMock.chatMessage.findUnique.mockResolvedValue(message);
    dbMock.chatMessage.delete.mockResolvedValue(message);
  });

  it("allows users to delete their own messages", async () => {
    const response = await fetch(`${await startServer({ id: "owner-1", isAdmin: false })}/chat/messages/message-1`, {
      method: "DELETE",
    });

    expect(response.status).toBe(204);
    expect(dbMock.chatMessage.delete).toHaveBeenCalledWith({ where: { id: "message-1" } });
  });

  it("does not allow users to delete somebody else's messages", async () => {
    const response = await fetch(`${await startServer({ id: "other-1", isAdmin: false })}/chat/messages/message-1`, {
      method: "DELETE",
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "forbidden" });
    expect(dbMock.chatMessage.delete).not.toHaveBeenCalled();
  });

  it("keeps admin moderation deletion working", async () => {
    const response = await fetch(`${await startServer({ id: "admin-1", isAdmin: true })}/chat/messages/message-1`, {
      method: "DELETE",
    });

    expect(response.status).toBe(204);
    expect(dbMock.chatMessage.delete).toHaveBeenCalledWith({ where: { id: "message-1" } });
  });
});

describe("community chat message listing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasActiveAccessibleLicenseMock.mockResolvedValue(true);
  });

  it("loads the latest 100 messages and returns them in chronological order", async () => {
    const newer = { ...message, id: "message-2", createdAt: new Date("2026-08-02T00:00:00Z") };
    const older = { ...message, id: "message-1", createdAt: new Date("2026-08-01T00:00:00Z") };
    dbMock.chatMessage.findMany.mockResolvedValue([newer, older]);

    const response = await fetch(`${await startServer({ id: "owner-1", isAdmin: false })}/chat/messages`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject([
      { id: "message-1", canDelete: true },
      { id: "message-2", canDelete: true },
    ]);
    expect(dbMock.chatMessage.findMany).toHaveBeenCalledWith({
      include: { author: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  });
});
