import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getLicenseForPermissionMock, dbMock } = vi.hoisted(() => ({
  getLicenseForPermissionMock: vi.fn(),
  dbMock: { player: { findMany: vi.fn(), findUnique: vi.fn() } },
}));

vi.mock("../lib/license-access.js", () => ({
  getLicenseForPermission: getLicenseForPermissionMock,
}));
vi.mock("@wails/database", () => ({ db: dbMock }));

import {
  PLAYER_LIST_DEFAULT_LIMIT,
  PLAYER_LIST_MAX_LIMIT,
  playerListLimit,
  playersRouter,
} from "./players.js";

let httpServer: Server | null = null;

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => (error ? reject(error) : resolve()));
  });
  httpServer = null;
});

async function startServer(): Promise<string> {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: "owner-1", username: "owner", email: "owner@example.test", isAdmin: false };
    next();
  });
  app.use(playersRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
    httpServer.once("error", reject);
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing test listener");
  return `http://127.0.0.1:${address.port}`;
}

describe("player history list", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    dbMock.player.findMany.mockResolvedValue([]);
  });

  it("never loads the whole history of a license", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/licenses/license-1/players`);

    expect(response.status).toBe(200);
    expect(dbMock.player.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: PLAYER_LIST_DEFAULT_LIMIT,
      orderBy: { lastJoin: "desc" },
    }));
  });

  it("applies the limit together with a search", async () => {
    const baseUrl = await startServer();
    await fetch(`${baseUrl}/licenses/license-1/players?search=steam%3A1&limit=50`);

    expect(dbMock.player.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 50,
      where: expect.objectContaining({ licenseId: "license-1", OR: expect.any(Array) }),
    }));
  });

  it("clamps and sanitises the requested limit", () => {
    expect(playerListLimit(undefined)).toBe(PLAYER_LIST_DEFAULT_LIMIT);
    expect(playerListLimit("0")).toBe(PLAYER_LIST_DEFAULT_LIMIT);
    expect(playerListLimit("-5")).toBe(PLAYER_LIST_DEFAULT_LIMIT);
    expect(playerListLimit("abc")).toBe(PLAYER_LIST_DEFAULT_LIMIT);
    expect(playerListLimit("1e9")).toBe(PLAYER_LIST_DEFAULT_LIMIT);
    expect(playerListLimit(["5", "6"])).toBe(PLAYER_LIST_DEFAULT_LIMIT);
    expect(playerListLimit("25")).toBe(25);
    expect(playerListLimit("999999")).toBe(PLAYER_LIST_MAX_LIMIT);
  });

  it("still answers 404 without the permission", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/licenses/license-1/players`);

    expect(response.status).toBe(404);
    expect(dbMock.player.findMany).not.toHaveBeenCalled();
  });
});
