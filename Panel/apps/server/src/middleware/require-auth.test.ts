import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, dbMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  dbMock: { user: { findUnique: vi.fn() } },
}));

vi.mock("../auth.js", () => ({ auth: { api: { getSession: getSessionMock } } }));
vi.mock("@wails/database", () => ({ db: dbMock }));

import { requireAuth } from "./require-auth.js";

let server: Server | null = null;

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
  server = null;
});

async function startServer(): Promise<string> {
  const app = express();
  app.use(requireAuth);
  app.get("/whoami", (req, res) => res.json(req.user));
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", (error?: Error) => error ? reject(error) : resolve());
    server.once("error", reject);
  });
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("missing listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("authoritative session security flags", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionMock.mockResolvedValue({ user: { id: "user-1", isAdmin: true } });
    dbMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      username: "user",
      email: "user@example.test",
      isAdmin: false,
      isBanned: false,
    });
  });

  it("uses the current database role instead of a stale session role", async () => {
    const response = await fetch(`${await startServer()}/whoami`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ isAdmin: false });
  });

  it("rejects a currently banned user even with an existing session", async () => {
    dbMock.user.findUnique.mockResolvedValue({
      id: "user-1",
      username: "user",
      email: "user@example.test",
      isAdmin: false,
      isBanned: true,
    });
    const response = await fetch(`${await startServer()}/whoami`);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "account_banned" });
  });
});
