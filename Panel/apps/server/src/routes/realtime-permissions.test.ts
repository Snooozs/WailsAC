import type { Server } from "node:http";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  generateTurnCredentialsMock,
  getLicenseForPermissionMock,
  getOwnedLicenseMock,
  licenseFindUniqueMock,
  matchesLivePlayerTargetMock,
  publishDownstreamEventMock,
  publishDownstreamEventRequiredMock,
  redisDelMock,
  redisExpireMock,
  redisGetMock,
  redisSetMock,
  resolveLivePlayerTargetMock,
} = vi.hoisted(() => ({
  generateTurnCredentialsMock: vi.fn(),
  getLicenseForPermissionMock: vi.fn(),
  getOwnedLicenseMock: vi.fn(),
  licenseFindUniqueMock: vi.fn(),
  matchesLivePlayerTargetMock: vi.fn(),
  publishDownstreamEventMock: vi.fn(),
  publishDownstreamEventRequiredMock: vi.fn(),
  redisDelMock: vi.fn(),
  redisExpireMock: vi.fn(),
  redisGetMock: vi.fn(),
  redisSetMock: vi.fn(),
  resolveLivePlayerTargetMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({
  db: {
    license: {
      findUnique: licenseFindUniqueMock,
    },
  },
  Prisma: {},
}));
vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return {
      del: redisDelMock,
      expire: redisExpireMock,
      get: redisGetMock,
      set: redisSetMock,
    };
  }),
}));
vi.mock("../lib/license-access.js", () => ({
  getLicenseForPermission: getLicenseForPermissionMock,
  getOwnedLicense: getOwnedLicenseMock,
  isLicenseAdminTier: vi.fn(() => false),
}));
vi.mock("../lib/turn-credentials.js", () => ({
  generateTurnCredentials: generateTurnCredentialsMock,
}));
vi.mock("../lib/live-player-target.js", () => ({
  matchesLivePlayerTarget: matchesLivePlayerTargetMock,
  resolveLivePlayerTarget: resolveLivePlayerTargetMock,
}));
vi.mock("../realtime/hub.js", () => ({
  publishDownstreamEvent: publishDownstreamEventMock,
  publishDownstreamEventRequired: publishDownstreamEventRequiredMock,
}));

import { livePlayersRouter } from "./live-players.js";
import { webrtcRouter } from "./webrtc.js";
import { adminRouter } from "./admin.js";

const RESOURCE_BOOT_ID = "b".repeat(64);
let httpServer: Server | null = null;

async function startServer(): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      id: "member-1",
      username: "member",
      email: "member@example.test",
      isAdmin: false,
    };
    next();
  });
  app.use(livePlayersRouter);
  app.use(webrtcRouter);
  app.use(adminRouter);
  await new Promise<void>((resolve, reject) => {
    httpServer = app.listen(0, "127.0.0.1", (error?: Error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  const address = httpServer!.address();
  if (!address || typeof address === "string") throw new Error("missing_test_address");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (!httpServer) return;
  await new Promise<void>((resolve, reject) => {
    httpServer!.close((error) => error ? reject(error) : resolve());
  });
  httpServer = null;
});

describe("live player and stream permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLicenseForPermissionMock.mockResolvedValue(null);
    getOwnedLicenseMock.mockResolvedValue({ id: "license-1" });
    licenseFindUniqueMock.mockResolvedValue({ id: "license-1" });
    matchesLivePlayerTargetMock.mockReturnValue(true);
    publishDownstreamEventRequiredMock.mockResolvedValue(1);
    redisDelMock.mockResolvedValue(1);
    redisExpireMock.mockResolvedValue(1);
    redisSetMock.mockResolvedValue("OK");
    resolveLivePlayerTargetMock.mockResolvedValue({
      playerId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
    });
    generateTurnCredentialsMock.mockReturnValue({
      iceServers: [{ urls: ["turn:turn.example.test"] }],
    });
  });

  it("requires PLAYERS_LOOKUP to read the live-player snapshot", async () => {
    const baseUrl = await startServer();
    const response = await fetch(`${baseUrl}/licenses/license-1/live-players`);

    expect(response.status).toBe(404);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "member-1" }),
      "PLAYERS_LOOKUP"
    );
  });

  it.each([
    "request-stream",
    "claim-heartbeat-liveness-probe",
    "offer",
    "ice-candidate",
    "stop-stream",
  ])("requires PLAYERS_LOOKUP for WebRTC %s", async (endpoint) => {
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/webrtc/${endpoint}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }
    );

    expect(response.status).toBe(404);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "member-1" }),
      "PLAYERS_LOOKUP"
    );
  });

  it("binds a live ban to license and connection epoch from the current snapshot", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/ban`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason: "manual review",
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(response.status).toBe(200);
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "player:ban",
      serverId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
      reason: "manual review",
    });
  });

  it("binds a live kick to the exact current connection without creating a ban", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/kick`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(response.status).toBe(200);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "member-1" }),
      "MANAGE_BANS"
    );
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "player:kick",
      serverId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
    });
  });

  it("sends a private player message through the exact current connection", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/message`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
          message: "Please open a support ticket.",
        }),
      }
    );

    expect(response.status).toBe(200);
    expect(getLicenseForPermissionMock).toHaveBeenCalledWith(
      "license-1",
      expect.objectContaining({ id: "member-1" }),
      "MANAGE_BANS"
    );
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "player:message",
      serverId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
      sender: "member",
      message: "Please open a support ticket.",
    });
  });

  it("rejects control characters in a private player message", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/message`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
          message: "line one\nline two",
        }),
      }
    );

    expect(response.status).toBe(400);
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });

  it("returns 503 instead of reporting a kick when no ingress socket accepts it", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    publishDownstreamEventRequiredMock.mockRejectedValueOnce(
      new Error("no_downstream_subscriber:license-1")
    );
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/kick`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "downstream_unavailable" });
  });

  it("returns 503 instead of a phantom live-ban success when no ingress subscriber accepts it", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    publishDownstreamEventRequiredMock.mockRejectedValueOnce(
      new Error("no_downstream_subscriber:license-1")
    );
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/ban`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason: "manual review",
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "downstream_unavailable" });
  });

  it("rejects zero-valued live connection identities before resolving or publishing", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const invalidServerId = await fetch(
      `${baseUrl}/licenses/license-1/live-players/0/ban`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason: "manual review",
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );
    const invalidEpoch = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/ban`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason: "manual review",
          playerLicense: "license:player",
          connectionEpoch: 0,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(invalidServerId.status).toBe(400);
    expect(invalidEpoch.status).toBe(400);
    expect(resolveLivePlayerTargetMock).not.toHaveBeenCalled();
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });

  it("rejects a stale live-player tuple before publishing", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    matchesLivePlayerTargetMock.mockReturnValue(false);
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/live-players/42/ban`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason: "manual review",
          playerLicense: "license:old",
          connectionEpoch: 6,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(response.status).toBe(409);
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });

  it("stores a server-resolved stream claim and reuses it for offer routing", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    const baseUrl = await startServer();
    const requestResponse = await fetch(
      `${baseUrl}/licenses/license-1/webrtc/request-stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playerId: 42,
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );
    expect(requestResponse.status).toBe(200);
    const requested = await requestResponse.json() as { streamId: string };
    expect(requested.streamId).toMatch(/^[0-9a-f-]{36}$/);
    expect(redisSetMock).toHaveBeenCalledWith(
      `webrtc:stream-target:license-1:${requested.streamId}`,
      JSON.stringify({
        playerId: 42,
        playerLicense: "license:player",
        connectionEpoch: 7,
        resourceBootId: RESOURCE_BOOT_ID,
      }),
      "EX",
      3_600
    );

    publishDownstreamEventRequiredMock.mockClear();
    redisGetMock.mockResolvedValue(JSON.stringify({
      playerId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
    }));
    const offerResponse = await fetch(
      `${baseUrl}/licenses/license-1/webrtc/offer`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          streamId: requested.streamId,
          offer: { type: "offer", sdp: "v=0" },
        }),
      }
    );
    expect(offerResponse.status).toBe(200);
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "webrtc:offer",
      playerId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
      streamId: requested.streamId,
      offer: { type: "offer", sdp: "v=0" },
    });
  });

  it("cleans up a stream claim and returns 503 when the ingress subscriber is absent", async () => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    publishDownstreamEventRequiredMock.mockRejectedValueOnce(
      new Error("no_downstream_subscriber:license-1")
    );
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/webrtc/request-stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playerId: 42,
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
        }),
      }
    );

    expect(response.status).toBe(503);
    const storedKey = redisSetMock.mock.calls.find(
      (call) => typeof call[0] === "string"
        && call[0].startsWith("webrtc:stream-target:license-1:")
    )?.[0];
    expect(storedKey).toEqual(expect.any(String));
    expect(redisDelMock).toHaveBeenCalledWith(storedKey);
  });

  it.each([
    [
      "offer",
      {
        streamId: "11111111-1111-4111-8111-111111111111",
        offer: { type: "offer", sdp: "v=0" },
      },
    ],
    [
      "ice-candidate",
      {
        streamId: "11111111-1111-4111-8111-111111111111",
        candidate: { candidate: "candidate:unit" },
      },
    ],
    [
      "stop-stream",
      { streamId: "11111111-1111-4111-8111-111111111111" },
    ],
  ])("returns 503 for WebRTC %s when downstream delivery is unavailable", async (endpoint, body) => {
    getLicenseForPermissionMock.mockResolvedValue({ id: "license-1" });
    redisGetMock.mockResolvedValue(JSON.stringify({
      playerId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
    }));
    publishDownstreamEventRequiredMock.mockRejectedValueOnce(
      new Error("no_downstream_subscriber:license-1")
    );
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/licenses/license-1/webrtc/${endpoint}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "downstream_unavailable" });
    if (endpoint === "stop-stream") {
      expect(redisDelMock).not.toHaveBeenCalled();
    }
  });

  it("binds native-watch to the current live-player identity before publishing", async () => {
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/admin/licenses/license-1/native-watch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serverId: 42,
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
          enabled: true,
        }),
      }
    );

    expect(response.status).toBe(200);
    expect(publishDownstreamEventRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "player:watchNatives",
      serverId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
      enabled: true,
    });
  });

  it("requires dashboard access before native-watch can inspect a customer server", async () => {
    getOwnedLicenseMock.mockResolvedValueOnce(null);
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/admin/licenses/license-1/native-watch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serverId: 42,
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
          enabled: true,
        }),
      }
    );

    expect(response.status).toBe(404);
    expect(publishDownstreamEventRequiredMock).not.toHaveBeenCalled();
  });

  it("returns 503 instead of claiming native-watch was dispatched without ingress", async () => {
    publishDownstreamEventRequiredMock.mockRejectedValueOnce(
      new Error("no_downstream_subscriber:license-1")
    );
    const baseUrl = await startServer();
    const response = await fetch(
      `${baseUrl}/admin/licenses/license-1/native-watch`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serverId: 42,
          playerLicense: "license:player",
          connectionEpoch: 7,
          resourceBootId: RESOURCE_BOOT_ID,
          enabled: true,
        }),
      }
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "downstream_unavailable" });
  });
});
