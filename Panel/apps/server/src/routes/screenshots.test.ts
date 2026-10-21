import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SCREENSHOT_LEASE_PUSH_COOLDOWN_SECONDS,
  SCREENSHOT_LEASE_SECONDS,
  SCREENSHOT_MAX_AGE_MS,
  screenshotImageKey,
  screenshotIndexKey,
  screenshotLeaseCooldownKey,
} from "@wails/types";

const { getLicenseForPermissionMock, publishDownstreamEventRequiredMock, redisMock } = vi.hoisted(() => ({
  getLicenseForPermissionMock: vi.fn(),
  publishDownstreamEventRequiredMock: vi.fn(),
  redisMock: {
    hgetall: vi.fn(),
    hget: vi.fn(),
    getBuffer: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return redisMock;
  }),
}));
vi.mock("../lib/license-access.js", () => ({
  getLicenseForPermission: getLicenseForPermissionMock,
}));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEventRequired: publishDownstreamEventRequiredMock,
}));

import { screenshotsRouter } from "./screenshots.js";

const BOOT = "b".repeat(64);
const OTHER_BOOT = "c".repeat(64);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
let httpServer: Server | null = null;

function stamp(overrides: Record<string, unknown> = {}) {
  return { serverId: 7, connectionEpoch: 3, resourceBootId: BOOT, at: Date.now(), bytes: JPEG.length, ...overrides };
}

async function startServer(): Promise<string> {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { id: "member-1", username: "member", email: "member@example.test", isAdmin: false };
    next();
  });
  app.use(screenshotsRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => (error ? reject(error) : resolve()));
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (httpServer) {
    await new Promise<void>((resolve, reject) => {
      httpServer!.close((error) => (error ? reject(error) : resolve()));
    });
    httpServer = null;
  }
});

beforeEach(() => {
  vi.clearAllMocks();
  getLicenseForPermissionMock.mockResolvedValue({ id: "license-1", ownerId: "member-1", members: [] });
  redisMock.hgetall.mockResolvedValue({});
  redisMock.hget.mockResolvedValue(null);
  redisMock.getBuffer.mockResolvedValue(null);
  redisMock.set.mockResolvedValue("OK");
  redisMock.del.mockResolvedValue(1);
  publishDownstreamEventRequiredMock.mockResolvedValue(1);
});

describe("screenshot stamps", () => {
  it("needs the live-roster permission and answers 404 without it", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const base = await startServer();

    const response = await fetch(`${base}/licenses/license-1/screenshots`);

    expect(response.status).toBe(404);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith("license-1", expect.anything(), "PLAYERS_LOOKUP");
    expect(redisMock.hgetall).not.toHaveBeenCalled();
  });

  it("lists fresh stamps and drops expired and malformed ones", async () => {
    redisMock.hgetall.mockResolvedValue({
      "7": JSON.stringify(stamp()),
      "8": JSON.stringify(stamp({ serverId: 8, at: Date.now() - SCREENSHOT_MAX_AGE_MS - 5_000 })),
      "9": "not json",
      "10": JSON.stringify({ serverId: 10 }),
    });
    const base = await startServer();

    const response = await fetch(`${base}/licenses/license-1/screenshots`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = (await response.json()) as Array<{ serverId: number }>;
    expect(body.map((entry) => entry.serverId)).toEqual([7]);
    expect(redisMock.hgetall).toHaveBeenCalledWith(screenshotIndexKey("license-1"));
  });
});

describe("screenshot image", () => {
  const url = (base: string, query = `epoch=3&boot=${BOOT}&v=1`) => `${base}/licenses/license-1/live-players/7/screenshot?${query}`;

  it("serves the stored JPEG for exactly the connection that was asked for", async () => {
    redisMock.hget.mockResolvedValue(JSON.stringify(stamp()));
    redisMock.getBuffer.mockResolvedValue(JPEG);
    const base = await startServer();

    const response = await fetch(url(base));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, max-age=120");
    expect(Buffer.from(await response.arrayBuffer()).equals(JPEG)).toBe(true);
    expect(redisMock.hget).toHaveBeenCalledWith(screenshotIndexKey("license-1"), "7");
    expect(redisMock.getBuffer).toHaveBeenCalledWith(
      screenshotImageKey("license-1", { serverId: 7, connectionEpoch: 3, resourceBootId: BOOT })
    );
  });

  it.each([
    ["a different epoch", `epoch=4&boot=${BOOT}`],
    ["a different boot", `epoch=3&boot=${OTHER_BOOT}`],
  ])("never serves the picture of another connection (%s)", async (_label, query) => {
    redisMock.hget.mockResolvedValue(JSON.stringify(stamp()));
    redisMock.getBuffer.mockResolvedValue(JPEG);
    const base = await startServer();

    const response = await fetch(url(base, query));

    expect(response.status).toBe(404);
    expect(redisMock.getBuffer).not.toHaveBeenCalled();
  });

  it("answers 404 for an expired stamp, a missing stamp and a missing image", async () => {
    const base = await startServer();

    redisMock.hget.mockResolvedValue(JSON.stringify(stamp({ at: Date.now() - SCREENSHOT_MAX_AGE_MS - 1_000 })));
    expect((await fetch(url(base))).status).toBe(404);

    redisMock.hget.mockResolvedValue(null);
    expect((await fetch(url(base))).status).toBe(404);

    redisMock.hget.mockResolvedValue(JSON.stringify(stamp()));
    redisMock.getBuffer.mockResolvedValue(null);
    expect((await fetch(url(base))).status).toBe(404);
  });

  it("rejects a malformed query or server id before touching Redis", async () => {
    const base = await startServer();

    expect((await fetch(url(base, "epoch=abc&boot=x"))).status).toBe(400);
    expect((await fetch(url(base, `epoch=3&boot=${BOOT}&other=1`))).status).toBe(400);
    expect((await fetch(`${base}/licenses/license-1/live-players/0/screenshot?epoch=3&boot=${BOOT}`)).status).toBe(400);
    expect(redisMock.hget).not.toHaveBeenCalled();
  });

  it("needs the live-roster permission", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const base = await startServer();

    expect((await fetch(url(base))).status).toBe(404);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith("license-1", expect.anything(), "PLAYERS_LOOKUP");
    expect(redisMock.hget).not.toHaveBeenCalled();
  });
});

describe("screenshot lease", () => {
  it("pushes the lease to the license's server and reports it", async () => {
    const base = await startServer();

    const response = await fetch(`${base}/licenses/license-1/screenshots/lease`, { method: "POST" });

    expect(await response.json()).toEqual({ ok: true, pushed: true });
    expect(redisMock.set).toHaveBeenCalledWith(
      screenshotLeaseCooldownKey("license-1"),
      "1",
      "EX",
      SCREENSHOT_LEASE_PUSH_COOLDOWN_SECONDS,
      "NX"
    );
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "screenshot:lease",
      seconds: SCREENSHOT_LEASE_SECONDS,
    });
  });

  it("sends at most one push per cooldown however many browsers renew", async () => {
    redisMock.set.mockResolvedValue(null);
    const base = await startServer();

    const response = await fetch(`${base}/licenses/license-1/screenshots/lease`, { method: "POST" });

    expect(await response.json()).toEqual({ ok: true, pushed: false });
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });

  it("answers 200 and releases the cooldown when the server is offline, so the next renewal retries", async () => {
    publishDownstreamEventRequiredMock.mockRejectedValue(new Error("no_downstream_subscriber"));
    const base = await startServer();

    const response = await fetch(`${base}/licenses/license-1/screenshots/lease`, { method: "POST" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, pushed: false });
    expect(redisMock.del).toHaveBeenCalledWith(screenshotLeaseCooldownKey("license-1"));
  });

  it("needs the live-roster permission", async () => {
    getLicenseForPermissionMock.mockResolvedValue(null);
    const base = await startServer();

    const response = await fetch(`${base}/licenses/license-1/screenshots/lease`, { method: "POST" });

    expect(response.status).toBe(404);
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });
});
