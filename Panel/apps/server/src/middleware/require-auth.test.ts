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
import { resetPermissionCaches } from "../lib/permission-cache.js";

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
    resetPermissionCaches();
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

  it("caches user security state across multiple requests and re-queries after invalidation", async () => {
    const url = `${await startServer()}/whoami`;
    const res1 = await fetch(url);
    expect(res1.status).toBe(200);
    const res2 = await fetch(url);
    expect(res2.status).toBe(200);

    // Only one DB query was made despite two requests
    expect(dbMock.user.findUnique).toHaveBeenCalledTimes(1);

    // After invalidation, a new DB query is made
    const { invalidateUserSecurity } = await import("../lib/permission-cache.js");
    invalidateUserSecurity("user-1");

    const res3 = await fetch(url);
    expect(res3.status).toBe(200);
    expect(dbMock.user.findUnique).toHaveBeenCalledTimes(2);
  });
});
