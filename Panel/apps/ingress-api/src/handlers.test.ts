import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { License } from "@wails/database";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Unit tests for the ingress-api WebSocket message handlers (src/handlers.ts).
 *
 * These lock in the security-relevant behaviour that was fixed in the 2026-07-15 review pass:
 *  - handleWebrtcClientEvent must never let the client-controlled `data` payload override the
 *    envelope's own `type`/`streamId` routing fields (that would let a "client" forge arbitrary
 *    dashboard events like `ban:deleted`/`log:created` over a channel meant only for WebRTC
 *    signaling relay).
 *  - Every handler rejects malformed payloads via zod *before* touching Redis/Postgres.
 *  - The trusted/display fields (fps/speed/weapon/ammo/vehicle) on handlePlayerState are
 *    accepted when well-typed and reject the whole batch when mistyped.
 *  - Anti-Crack (Batch 3 #8): isTamperError's tamper/non-tamper classification and the shared
 *    blacklistLicense helper (used by both handleBlacklist's client self-report and ws.ts's
 *    server-side triggers) do the right DB write. ws.ts's actual trigger wiring — malformed
 *    frame, session-token replay, IP mismatch — is WebSocket-upgrade/
 *    socket-integration territory and is intentionally not unit-tested here.
 *
 * Redis (ioredis) and the Prisma `db` client are mocked — this suite never touches a real
 * database or Redis instance. Rate limiting / WS connection caps / HTTP concerns are NOT covered
 * here; those live in ws.ts / auth.ts / express-rate-limit config, which is HTTP/socket
 * integration territory, out of scope for this handler-level unit suite.
 */

const { redisMock, dbMock, publishLicenseEventMock, execFileMock, globeStoreMock } = vi.hoisted(() => {
  return {
    globeStoreMock: {
      recordGlobeJoin: vi.fn(),
      recordPlayerGeo: vi.fn(),
    },
    redisMock: {
      set: vi.fn(),
      get: vi.fn(),
      del: vi.fn(),
      publish: vi.fn(),
      multi: vi.fn(),
    },
    dbMock: {
      serverInfo: { upsert: vi.fn() },
      player: { upsert: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
      playerIdentifier: {
        upsert: vi.fn(),
        updateMany: vi.fn(),
        findMany: vi.fn(),
        createMany: vi.fn(),
      },
      banIdentifierAlias: { upsert: vi.fn() },
      playerSession: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      ban: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
      serverLog: { create: vi.fn(), createManyAndReturn: vi.fn() },
      devLogBatch: { create: vi.fn() },
      license: { update: vi.fn(), findUnique: vi.fn() },
      version: { findMany: vi.fn(), findUnique: vi.fn() },
      user: { findUnique: vi.fn() },
      $transaction: vi.fn(),
    },
    publishLicenseEventMock: vi.fn(),
    execFileMock: vi.fn(),
  };
});

// `new Redis(...)` runs at module-load time in both handlers.ts and realtime.ts — mocking the
// constructor to always hand back the same plain object means every caller shares one set of
// spies, regardless of how many times `new Redis()` is invoked across the module graph.
vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return redisMock;
  }),
}));

vi.mock("@wails/database", () => ({
  db: dbMock,
}));

// Same specifier handlers.ts imports (`./realtime.js`) — vitest resolves mocks by specifier, not
// by file-on-disk, so this must match exactly.
vi.mock("./realtime.js", () => ({
  publishLicenseEvent: publishLicenseEventMock,
}));

vi.mock("node:child_process", () => ({
  execFile: execFileMock,
}));

// The Globe's Redis bookkeeping has its own suite (globe-store.test.ts); here only the calls matter.
vi.mock("./globe-store.js", () => ({
  recordGlobeJoin: globeStoreMock.recordGlobeJoin,
  recordPlayerGeo: globeStoreMock.recordPlayerGeo,
}));

// Static import (not top-level `await import`): Vitest hoists the vi.mock calls above all imports,
// so the mocks are registered before handlers.js's module-level `new Redis()` / realtime import
// runs. Top-level await would additionally trip `tsc --noEmit` (TS1309) under this package's
// CommonJS-resolved module setting.
import {
  handleHeartbeat,
  handleHealthReport,
  handlePlayers,
  handlePlayerState,
  handlePlayerScreenshot,
  clearPlayerScreenshots,
  handleBan,
  handleUnban,
  handleGetBans,
  handleGetUpdate,
  handleReportIntegrity,
  handleLogs,
  handleDevLogs,
  handleBlacklist,
  handleWebrtcClientEvent,
  handleHeartbeatWebrtcProbeRequest,
  handleLookupCountry,
  handleNativeWatch,
  livePlayersKey,
  blacklistLicense,
  isTamperError,
  handleEvidenceStart,
  handleEvidenceChunk,
  handleEvidenceFinalize,
  handleEvidenceUpload,
  createEvidenceScreenshotScheduler,
  evidenceScreenshotOffsetMs,
  setGameplayProofEnabled,
  MAX_PLAYER_IDENTIFIERS,
  resetIntegrityReferenceCache,
  resetLiveSnapshotCache,
} from "./handlers.js";
import { setGeoReadersForTests } from "./lib/geo.js";
import { canonicalBundleBytes, signBundle, verifyBundleSignature } from "@wails/crypto";
import { SCREENSHOT_MAX_JPEG_BYTES, SCREENSHOT_REDIS_TTL_SECONDS, screenshotImageKey, screenshotIndexKey, toRuntimeLicenseSettings } from "@wails/types";
import { createHash, generateKeyPairSync } from "node:crypto";

const fakeLicense = { id: "lic-1", appealDiscordUrl: "https://discord.gg/wails-test" } as unknown as License;
// The only anti-crack exemption. Like the old owner-role check it lives entirely server-side
// in License.settings and is settable by a platform admin alone, so a cracked client can
// neither see nor spoof it - but unlike the role check it has to be turned on deliberately
// for this one license, so a staff-owned production server is no longer unenforceable.
const devModeLicense = {
  id: "lic-1",
  appealDiscordUrl: "https://discord.gg/wails-test",
  settings: { DevMode: true },
} as unknown as License;
const RESOURCE_BOOT_ID = "b".repeat(64);

const banRecord = {
  id: "ban-1",
  licenseId: "lic-1",
  playerId: "player-1",
  reason: "cheating",
  detectionType: "speed",
  evidenceUrl: null,
  ruleVersion: "0.1.0",
  evidenceHash: "a".repeat(64),
  appealDiscordUrl: "https://discord.gg/wails-test",
  bannedBy: "Wails Anticheat",
  identifiers: [{ type: "STEAM", value: "steam:123" }],
  player: {
    playerLicense: "license:abc",
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  resetLiveSnapshotCache();
  setGameplayProofEnabled("lic-1", true);

  execFileMock.mockImplementation((...args: unknown[]) => {
    const commandArgs = args[1] as string[];
    const callback = args[args.length - 1] as (
      error: Error | null,
      stdout?: string,
      stderr?: string
    ) => void;
    const screenshotPath = commandArgs[commandArgs.length - 1];
    if (typeof screenshotPath !== "string") {
      callback(new Error("missing mocked ffmpeg screenshot path"));
      return;
    }
    void writeFile(screenshotPath, Buffer.from("mock-evidence-webp")).then(
      () => callback(null, "", ""),
      (error: Error) => callback(error)
    );
  });

  redisMock.set.mockResolvedValue("OK");
  redisMock.get.mockResolvedValue(null);
  redisMock.del.mockResolvedValue(1);
  redisMock.publish.mockResolvedValue(1);
  globeStoreMock.recordGlobeJoin.mockResolvedValue(undefined);
  globeStoreMock.recordPlayerGeo.mockResolvedValue(undefined);

  dbMock.serverInfo.upsert.mockResolvedValue({
    id: "info-1",
    licenseId: "lic-1",
    isOnline: true,
    playerCount: 1,
    maxSlots: 32,
    version: "1.0.0",
    lastActiveAt: new Date(),
  });
  dbMock.player.upsert.mockResolvedValue({
    id: "player-1",
    licenseId: "lic-1",
    playerName: "Test",
    playerLicense: "license:abc",
  });
  dbMock.player.findUnique.mockResolvedValue({ id: "player-1" });
  dbMock.player.update.mockResolvedValue({});
  dbMock.playerIdentifier.upsert.mockResolvedValue({});
  dbMock.playerIdentifier.updateMany.mockResolvedValue({ count: 0 });
  dbMock.playerIdentifier.findMany.mockResolvedValue([]);
  dbMock.playerIdentifier.createMany.mockResolvedValue({ count: 0 });
  dbMock.banIdentifierAlias.upsert.mockResolvedValue({});
  dbMock.playerSession.findFirst.mockResolvedValue(null);
  dbMock.playerSession.findMany.mockResolvedValue([]);
  dbMock.playerSession.create.mockResolvedValue({ id: "session-1" });
  dbMock.playerSession.updateMany.mockResolvedValue({ count: 1 });
  dbMock.ban.create.mockResolvedValue(banRecord);
  dbMock.ban.findMany.mockResolvedValue([]);
  dbMock.ban.findUnique.mockResolvedValue(null);
  dbMock.ban.updateMany.mockResolvedValue({ count: 1 });
  dbMock.serverLog.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: `log-${Math.random()}`,
    ...data,
  }));
  dbMock.serverLog.createManyAndReturn.mockImplementation(
    async ({ data }: { data: Array<Record<string, unknown>> }) => data.map((row) => ({
      id: `log-${Math.random()}`,
      ...row,
    }))
  );
  dbMock.$transaction.mockImplementation(async (input: unknown) => (
    typeof input === "function"
      ? (input as (tx: typeof dbMock) => Promise<unknown>)(dbMock)
      : Promise.all(input as Promise<unknown>[])
  ));
  dbMock.devLogBatch.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "devlogbatch-1",
    createdAt: new Date(),
    ...data,
  }));
  dbMock.license.update.mockResolvedValue({ id: "lic-1", isBanned: true, banReason: "Anti-Crack: test" });
  dbMock.license.findUnique.mockResolvedValue(undefined);
  dbMock.version.findMany.mockResolvedValue([]);
  dbMock.version.findUnique.mockResolvedValue(null);
  dbMock.user.findUnique.mockResolvedValue({ isAdmin: false });
});

describe("handleWebrtcClientEvent — envelope forgery (regression guard)", () => {
  it("rejects unknown nested fields and mismatched stream ids before realtime publication", async () => {
    // A malicious FiveM client tries to smuggle a forged `ban:deleted` event (and a forged
    // top-level `streamId`/`banId`) inside the one field it fully controls: `data`.
    const forgedPayload = {
      eventType: "answer",
      streamId: "s1",
      data: {
        type: "ban:deleted",
        streamId: "evil",
        banId: "x",
        answer: { type: "answer", sdp: "fake-sdp" },
      },
    };

    const result = await handleWebrtcClientEvent(fakeLicense, forgedPayload);

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("publishes a strict answer shape with its validated routing id", async () => {
    const result = await handleWebrtcClientEvent(fakeLicense, {
      eventType: "answer",
      streamId: "s1",
      data: {
        streamId: "s1",
        answer: { type: "answer", sdp: "fake-sdp" },
      },
    });

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledWith(
      "lic-1",
      "webrtc:answer",
      {
        streamId: "s1",
        answer: { type: "answer", sdp: "fake-sdp" },
      },
    );
  });
});

describe("handleHeartbeatWebrtcProbeRequest — server-owned WebRTC recovery", () => {
  it("publishes only a bounded server-issued probe request and rejects malformed payloads", async () => {
    const result = await handleHeartbeatWebrtcProbeRequest(fakeLicense, {
      playerId: 42,
      playerLicense: "license:probe",
      connectionEpoch: 7,
      resourceBootId: RESOURCE_BOOT_ID,
      probeId: "hb-42-1720000000000-123456",
    });

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledWith(
      "lic-1",
      "webrtc:heartbeat_liveness_probe_request",
      {
        playerId: 42,
        playerLicense: "license:probe",
        connectionEpoch: 7,
        resourceBootId: RESOURCE_BOOT_ID,
        probeId: "hb-42-1720000000000-123456",
      }
    );

    publishLicenseEventMock.mockClear();
    await expect(handleHeartbeatWebrtcProbeRequest(fakeLicense, { playerId: "42", probeId: "short" })).resolves.toEqual({
      ok: false,
      error: "invalid_body",
    });
    for (const invalidIdentity of [
      {
        playerId: 0,
        playerLicense: "license:probe",
        connectionEpoch: 7,
        resourceBootId: RESOURCE_BOOT_ID,
        probeId: "hb-42-1720000000000-123456",
      },
      {
        playerId: 42,
        playerLicense: "license:probe",
        connectionEpoch: 0,
        resourceBootId: RESOURCE_BOOT_ID,
        probeId: "hb-42-1720000000000-123456",
      },
    ]) {
      await expect(
        handleHeartbeatWebrtcProbeRequest(fakeLicense, invalidIdentity)
      ).resolves.toEqual({ ok: false, error: "invalid_body" });
    }
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });
});

describe("schema validation rejects malformed payloads before any DB/Redis call", () => {
  it("persists every identifier type received in a historical player sync", async () => {
    const identifiers = [
      { type: "STEAM", value: "steam:123" },
      { type: "DISCORD", value: "discord:456" },
      { type: "LICENSE", value: "license:abc" },
      { type: "LICENSE2", value: "license2:def" },
      { type: "FIVEM", value: "fivem:789" },
      { type: "HWID", value: "hwid:cfx-token-123" },
      { type: "IP", value: "ip:203.0.113.42" },
      { type: "XBL", value: "xbl:123" },
      { type: "LIVE", value: "live:456" },
      { type: "OTHER", value: "futureid:xyz" },
    ];

    const result = await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "license:abc", playerName: "Test Player", identifiers }],
    });

    expect(result).toEqual({ ok: true });
    expect(dbMock.player.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: {
        licenseId: "lic-1",
        playerName: "Test Player",
        playerLicense: "license:abc",
      },
    }));
    expect(dbMock.playerIdentifier.updateMany).toHaveBeenCalledWith({
      where: { playerId: "player-1", isCurrent: true },
      data: { isCurrent: false },
    });
    expect(dbMock.playerIdentifier.upsert).not.toHaveBeenCalled();
    expect(dbMock.playerIdentifier.createMany).toHaveBeenCalledTimes(1);
    const created = dbMock.playerIdentifier.createMany.mock.calls[0]?.[0] as {
      data: Array<{ playerId: string; type: string; value: string; isCurrent: boolean }>;
      skipDuplicates: boolean;
    };
    expect(created.skipDuplicates).toBe(true);
    expect(created.data.map(({ type, value }) => ({ type, value }))).toEqual(identifiers);
    expect(created.data.every((row) => row.playerId === "player-1" && row.isCurrent)).toBe(true);
  });

  it("bumps known identifiers in one update and creates only the unseen ones", async () => {
    dbMock.playerIdentifier.findMany.mockResolvedValueOnce([
      { type: "STEAM", value: "steam:123" },
      { type: "IP", value: "ip:203.0.113.42" },
    ]);

    const result = await handlePlayers(fakeLicense, {
      players: [{
        playerLicense: "license:abc",
        playerName: "Returning",
        identifiers: [
          { type: "STEAM", value: "steam:123" },
          { type: "IP", value: "ip:203.0.113.42" },
          { type: "HWID", value: "hwid:new-token" },
        ],
      }],
    });

    expect(result).toEqual({ ok: true });
    expect(dbMock.playerIdentifier.findMany).toHaveBeenCalledWith({
      where: {
        playerId: "player-1",
        OR: [
          { type: "STEAM", value: "steam:123" },
          { type: "IP", value: "ip:203.0.113.42" },
          { type: "HWID", value: "hwid:new-token" },
        ],
      },
      select: { type: true, value: true },
    });
    // Only identifiers that are not coming back lose the current flag; the returning ones keep it
    // and are bumped by the second update, so none of them is flipped off and on again.
    expect(dbMock.playerIdentifier.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        playerId: "player-1",
        isCurrent: true,
        NOT: {
          OR: [
            { type: "STEAM", value: "steam:123" },
            { type: "IP", value: "ip:203.0.113.42" },
          ],
        },
      },
      data: { isCurrent: false },
    });
    expect(dbMock.playerIdentifier.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        playerId: "player-1",
        OR: [
          { type: "STEAM", value: "steam:123" },
          { type: "IP", value: "ip:203.0.113.42" },
        ],
      },
      data: {
        lastSeenAt: expect.any(Date),
        seenCount: { increment: 1 },
        isCurrent: true,
      },
    });
    expect(dbMock.playerIdentifier.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ playerId: "player-1", type: "HWID", value: "hwid:new-token" })],
      skipDuplicates: true,
    });
    expect(dbMock.playerIdentifier.upsert).not.toHaveBeenCalled();
  });

  it("counts an identifier repeated inside one payload once", async () => {
    await handlePlayers(fakeLicense, {
      players: [{
        playerLicense: "license:abc",
        playerName: "Repeats",
        identifiers: [
          { type: "STEAM", value: "steam:123" },
          { type: "STEAM", value: "steam:123" },
          { type: "OTHER", value: "steam:123" },
        ],
      }],
    });

    const created = dbMock.playerIdentifier.createMany.mock.calls[0]?.[0] as {
      data: Array<{ type: string; value: string }>;
    };
    expect(created.data.map(({ type, value }) => `${type}/${value}`)).toEqual([
      "STEAM/steam:123",
      "OTHER/steam:123",
    ]);
  });

  it("keeps the identifier history to a fixed number of queries per player", async () => {
    const identifiers = Array.from({ length: MAX_PLAYER_IDENTIFIERS }, (_, index) => ({
      type: "OTHER",
      value: `identifier-${index}`,
    }));
    dbMock.playerIdentifier.findMany.mockResolvedValueOnce(identifiers.slice(0, 20));

    await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "license:abc", playerName: "Many tokens", identifiers }],
    });

    const identifierQueries =
      dbMock.playerIdentifier.findMany.mock.calls.length
      + dbMock.playerIdentifier.updateMany.mock.calls.length
      + dbMock.playerIdentifier.createMany.mock.calls.length
      + dbMock.playerIdentifier.upsert.mock.calls.length;
    expect(identifierQueries).toBe(4);
    expect(dbMock.playerIdentifier.upsert).not.toHaveBeenCalled();
  });

  it("returns an active-ban match for one server-provided Cfx identifier and attaches the new identity set", async () => {
    dbMock.ban.findMany.mockResolvedValueOnce([{
      id: "ban-old",
      playerId: "player-banned",
      detectionType: "NoClip",
      appealDiscordUrl: "https://discord.gg/appeal",
      identifiers: [{ value: "hwid:cfx-token-123" }],
      identifierAliases: [],
    }]);
    const identifiers = [
      { type: "LICENSE", value: "license:new-account" },
      { type: "HWID", value: "hwid:cfx-token-123" },
    ];

    const result = await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "license:new-account", playerName: "Reconnected", identifiers }],
    });

    expect(result).toEqual({
      ok: true,
      data: {
        banMatch: {
          banId: "ban-old",
          detectionType: "NoClip",
          appealDiscordUrl: "https://discord.gg/appeal",
        },
      },
    });
    expect(dbMock.playerIdentifier.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        playerId_type_value: {
          playerId: "player-banned",
          type: "LICENSE",
          value: "license:new-account",
        },
      },
      create: expect.objectContaining({
        playerId: "player-banned",
        type: "LICENSE",
        value: "license:new-account",
      }),
      update: expect.objectContaining({ seenCount: { increment: 1 } }),
    }));
    expect(dbMock.banIdentifierAlias.upsert).toHaveBeenCalledTimes(identifiers.length);
  });

  it("does not treat one client-controlled fingerprint as a ban-evasion match", async () => {
    dbMock.ban.findMany.mockResolvedValueOnce([{
      id: "ban-old",
      playerId: "player-banned",
      detectionType: "NoClip",
      appealDiscordUrl: null,
      identifiers: [{ value: `fid:${"a".repeat(64)}` }],
      identifierAliases: [],
    }]);
    const result = await handlePlayers(fakeLicense, {
      players: [{
        playerLicense: "license:new-account",
        playerName: "Possible collision",
        identifiers: [{ type: "HWID", value: `fid:${"a".repeat(64)}` }],
      }],
    });

    expect(result).toEqual({ ok: true });
    expect(dbMock.playerIdentifier.upsert).not.toHaveBeenCalled();
    expect(dbMock.playerIdentifier.createMany).toHaveBeenCalledTimes(1);
  });

  it("persists confirmed evasion aliases but excludes IP when BanIpAddress is disabled", async () => {
    dbMock.ban.findMany.mockResolvedValueOnce([{
      id: "ban-old",
      playerId: "player-banned",
      detectionType: "NoClip",
      appealDiscordUrl: null,
      identifiers: [{ value: "license:matched" }],
      identifierAliases: [],
    }]);
    const license = {
      ...fakeLicense,
      settings: { BanIpAddress: false },
    } as unknown as License;

    const result = await handlePlayers(license, {
      players: [{
        playerLicense: "license:matched",
        playerName: "Reconnected",
        identifiers: [
          { type: "LICENSE", value: "license:matched" },
          { type: "IP", value: "ip:203.0.113.50" },
        ],
      }],
    });

    expect(result).toMatchObject({ ok: true, data: { banMatch: { banId: "ban-old" } } });
    expect(dbMock.banIdentifierAlias.upsert).toHaveBeenCalledTimes(1);
    expect(dbMock.banIdentifierAlias.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ type: "LICENSE", value: "license:matched" }),
    }));
  });

  it("requires two supplementary client identifiers to match the same active ban", async () => {
    const fingerprint = `fid:${"a".repeat(64)}`;
    const storageId = `sid:${"b".repeat(64)}`;
    dbMock.ban.findMany.mockResolvedValueOnce([{
      id: "ban-old",
      playerId: "player-banned",
      detectionType: "NoClip",
      appealDiscordUrl: null,
      identifiers: [{ value: fingerprint }, { value: storageId }],
      identifierAliases: [],
    }]);
    const identifiers = [
      { type: "HWID", value: fingerprint },
      { type: "OTHER", value: storageId },
    ];

    const result = await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "license:new-account", playerName: "Spoofed", identifiers }],
    });

    expect(result).toMatchObject({
      ok: true,
      data: { banMatch: { banId: "ban-old", detectionType: "NoClip" } },
    });
    // The new account's own history goes through createMany; only the banned player's profile is
    // still widened one identifier at a time.
    expect(dbMock.playerIdentifier.createMany).toHaveBeenCalledTimes(1);
    expect(dbMock.playerIdentifier.upsert).toHaveBeenCalledTimes(identifiers.length);
    expect(dbMock.playerIdentifier.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { playerId_type_value: expect.objectContaining({ playerId: "player-banned" }) },
    }));
  });

  it("handleHeartbeat reads and publishes only the status columns, never the JSON blobs", async () => {
    const result = await handleHeartbeat(fakeLicense, {
      isOnline: true,
      playerCount: 3,
      maxSlots: 32,
      version: "1.0.0",
    });

    expect(result).toEqual({ ok: true });
    const call = dbMock.serverInfo.upsert.mock.calls[0]?.[0] as { select: Record<string, boolean> };
    expect(call.select).toEqual({
      licenseId: true,
      isOnline: true,
      playerCount: true,
      maxSlots: true,
      version: true,
      lastActiveAt: true,
      updatedAt: true,
    });
    expect(call.select).not.toHaveProperty("health");
    expect(call.select).not.toHaveProperty("securityCoverage");
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "server:heartbeat", {
      info: expect.objectContaining({ isOnline: true, playerCount: 1, maxSlots: 32, version: "1.0.0" }),
    });
  });

  it("handleHeartbeat rejects a non-boolean isOnline", async () => {
    const result = await handleHeartbeat(fakeLicense, {
      isOnline: "yes",
      playerCount: 1,
      maxSlots: 1,
      version: "1.0.0",
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.serverInfo.upsert).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handlePlayers rejects a player missing required fields", async () => {
    const result = await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "abc", identifiers: [] }],
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.player.upsert).not.toHaveBeenCalled();
  });

  it("handlePlayerState rejects an empty/incomplete player object", async () => {
    const result = await handlePlayerState(fakeLicense, { players: [{}] });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(redisMock.set).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handleBan rejects a payload missing reason", async () => {
    const result = await handleBan(fakeLicense, {
      playerLicense: "abc",
      playerName: "Test",
      identifiers: [],
      detectionType: "speed",
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.ban.create).not.toHaveBeenCalled();
  });

  it("handleLogs rejects an invalid severity enum value", async () => {
    const result = await handleLogs(fakeLicense, {
      logs: [{ severity: "debug", category: "test", message: "msg" }],
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it("handleDevLogs rejects a payload missing required envelope fields", async () => {
    const result = await handleDevLogs(fakeLicense, {
      encryptedKey: "abc",
      iv: "def",
      // ciphertext/authTag/severityCounts/entryCount missing
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.devLogBatch.create).not.toHaveBeenCalled();
  });

  it("handleDevLogs rejects a non-numeric severityCounts value", async () => {
    const result = await handleDevLogs(fakeLicense, {
      encryptedKey: "abc",
      iv: "def",
      ciphertext: "ghi",
      authTag: "jkl",
      severityCounts: { warn: "not-a-number" },
      entryCount: 1,
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.devLogBatch.create).not.toHaveBeenCalled();
  });

  it("handleBlacklist rejects an empty reason", async () => {
    const result = await handleBlacklist(fakeLicense, { reason: "" });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  it("handleHealthReport rejects a payload missing version", async () => {
    const result = await handleHealthReport(fakeLicense, { checks: { invokerIntact: true } });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.serverInfo.upsert).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handleHealthReport rejects a checks map with a non-boolean value", async () => {
    const result = await handleHealthReport(fakeLicense, {
      version: "1.0.0",
      checks: { invokerIntact: "yes" },
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.serverInfo.upsert).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handleWebrtcClientEvent rejects an eventType outside the client->relay enum", async () => {
    // "offer" is the browser->FiveM direction (a separate downstream channel); the FiveM client
    // may only ever report the five response/status variants.
    const result = await handleWebrtcClientEvent(fakeLicense, { eventType: "offer", streamId: "s1", data: {} });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handleHealthReport rejects unbounded installer coverage", async () => {
    const result = await handleHealthReport(fakeLicense, {
      version: "1.0.0",
      checks: {},
      securityCoverage: {
        version: 1,
        fingerprint: "a".repeat(64),
        totals: { total: 97, instrumented: 97, ignored: 0, escrow: 0, unsupported: 0, failed: 0, dynamic: 0 },
        truncated: false,
        requiresAcknowledgement: false,
        resources: Array.from({ length: 97 }, (_, index) => ({
          name: `resource-${index}`,
          status: "instrumented",
          sourceHash: "b".repeat(64),
          dynamicOutgoing: 0,
          dynamicHandlers: 0,
          truncated: false,
          events: [],
          criticalEvents: [],
          requiresAcknowledgement: false,
        })),
      },
    });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.serverInfo.upsert).not.toHaveBeenCalled();
  });

  it("enforces finite per-type collection and string bounds before doing work", async () => {
    // Derived from the shipped constant, not a literal. This bound is one number in three places -
    // here, server.lua's MAX_PLAYER_IDENTIFIERS, and the length validateAdmissionIdentifiers
    // admits - and having them drift apart is not a schema nitpick: a player over the wire limit
    // but under the admission limit joins fine and then fails every payload about themselves with
    // invalid_body, their ban included, which leaves them locally blocked by an overlay no
    // snapshot can clear and no panel unban can reach.
    const identifiersOfLength = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        type: "OTHER",
        value: `identifier-${index}`,
      }));
    const tooManyIdentifiers = identifiersOfLength(MAX_PLAYER_IDENTIFIERS + 1);


    expect(await handlePlayers(fakeLicense, {
      players: [{
        playerLicense: "license:bounded-player",
        playerName: "Bounded Player",
        identifiers: tooManyIdentifiers,
      }],
    })).toEqual({ ok: false, error: "invalid_body" });

    expect(await handleBan(fakeLicense, {
      playerLicense: "license:bounded-player",
      playerName: "Bounded Player",
      identifiers: tooManyIdentifiers,
      reason: "test",
      detectionType: "test",
    })).toEqual({ ok: false, error: "invalid_body" });

    expect(await handleLogs(fakeLicense, {
      logs: [{ severity: "info", category: "test", message: "x".repeat(2_049) }],
    })).toEqual({ ok: false, error: "invalid_body" });

    expect(await handleHealthReport(fakeLicense, {
      version: "1.0.0",
      checks: Object.fromEntries(
        Array.from({ length: 129 }, (_, index) => [`check-${index}`, true]),
      ),
    })).toEqual({ ok: false, error: "invalid_body" });

    expect(await handleDevLogs(fakeLicense, {
      encryptedKey: "YQ==",
      iv: "YQ==",
      ciphertext: "A".repeat(480_001),
      authTag: "YQ==",
      severityCounts: { info: 1 },
      entryCount: 1,
    })).toEqual({ ok: false, error: "invalid_body" });

    expect(dbMock.player.upsert).not.toHaveBeenCalled();
    expect(dbMock.ban.create).not.toHaveBeenCalled();
    expect(dbMock.$transaction).not.toHaveBeenCalled();
    expect(dbMock.serverInfo.upsert).not.toHaveBeenCalled();
    expect(dbMock.devLogBatch.create).not.toHaveBeenCalled();
  });
});

describe("BypassGroups on the wire", () => {
  // An empty group list must not put the key on the wire at all.
  //
  // validateRuntimeSettings in the resource rejects unknown keys by discarding the WHOLE policy
  // snapshot, which sends that installation down the policy_schema_upgrade_required path. With
  // AutoUpdate off - a supported setting, and the one the reporting server uses - it stays there
  // until somebody updates it by hand. So shipping this field would have broken every deployed
  // resource that predates it, for a value that says nothing.
  it("omits the key entirely when no groups are configured", () => {
    const wire = toRuntimeLicenseSettings({});
    expect(Object.prototype.hasOwnProperty.call(wire, "BypassGroups")).toBe(false);
  });

  it("omits it for a license whose groups were all removed", () => {
    const wire = toRuntimeLicenseSettings({ BypassGroups: [] });
    expect(Object.prototype.hasOwnProperty.call(wire, "BypassGroups")).toBe(false);
  });

  it("sends configured groups", () => {
    const wire = toRuntimeLicenseSettings({
      BypassGroups: [{
        name: "Staff",
        enabled: true,
        identifiers: ["license:abc"],
        aceObjects: [],
        detections: ["NoClip"],
        allDetections: false,
      }],
    });
    expect(wire.BypassGroups).toEqual([{
      name: "Staff",
      enabled: true,
      identifiers: ["license:abc"],
      aceObjects: [],
      detections: ["NoClip"],
      allDetections: false,
    }]);
  });

  it("clamps a hostile blob instead of rejecting the whole snapshot", () => {
    // This runs on the auth path, so one malformed group must not cost a server its policy.
    const wire = toRuntimeLicenseSettings({
      BypassGroups: [
        "not an object",
        { name: 42, enabled: "yes", identifiers: "nope", detections: [1, 2] },
      ],
    });
    expect(wire.BypassGroups).toHaveLength(1);
    expect(wire.BypassGroups?.[0]).toMatchObject({
      name: "Unnamed group",
      enabled: false,
      identifiers: [],
      detections: [],
      allDetections: false,
    });
  });
});

describe("MAX_PLAYER_IDENTIFIERS — the wire limit for one player's identifier list", () => {
  // This bound is one number in three places: here, WailsSessionSecurityPrivate
  // .MAX_PLAYER_IDENTIFIERS in server.lua, and the length validateAdmissionIdentifiers admits.
  // Letting them drift apart is not a schema nitpick. A player over the wire limit but under the
  // admission limit joins normally and then fails every payload about themselves with
  // invalid_body - their ban included - so the ban never reaches the panel while the resource
  // still enforces it locally through an overlay that only clears once an authoritative snapshot
  // contains the identifier. It never does, and no panel unban can reach it, because there is no
  // ban there to revoke. That is a permanent, invisible lockout, and it is what happened.
  //
  // So both sides of the boundary are checked, against the constant rather than a literal.
  const identifiersOfLength = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      type: "OTHER",
      value: `identifier-${index}`,
    }));

  it("accepts a list of exactly the limit", async () => {
    expect(await handlePlayers(fakeLicense, {
      players: [{
        playerLicense: "license:at-the-limit",
        playerName: "At The Limit",
        identifiers: identifiersOfLength(MAX_PLAYER_IDENTIFIERS),
      }],
    })).toEqual({ ok: true });
  });

  it("stays at least as permissive as what the resource admits", () => {
    // A real player carries up to 8 account identifiers, one hwid per reported hardware token,
    // and 3 client fingerprints. The token count varies per client, which is why the old 32 hit
    // only some players and looked intermittent.
    expect(MAX_PLAYER_IDENTIFIERS).toBeGreaterThanOrEqual(64);
  });
});

describe("Globe — location record and country lookup", () => {
  const identifiers = [
    { type: "LICENSE", value: "license:abc" },
    { type: "IP", value: "ip:203.0.113.9" },
  ];

  it("hands the roster's identifiers to the location record without waiting for it", async () => {
    let finish: (() => void) | undefined;
    globeStoreMock.recordPlayerGeo.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));

    const result = await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "license:abc", playerName: "Test", identifiers }],
    });

    expect(result).toEqual({ ok: true });
    expect(globeStoreMock.recordPlayerGeo).toHaveBeenCalledWith(redisMock, "lic-1", "license:abc", identifiers);
    finish?.();
  });

  it("does not let a failing location record fail the roster sync", async () => {
    globeStoreMock.recordPlayerGeo.mockRejectedValueOnce(new Error("redis down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await handlePlayers(fakeLicense, {
      players: [{ playerLicense: "license:abc", playerName: "Test", identifiers }],
    });
    await new Promise((resolve) => setImmediate(resolve));
    warn.mockRestore();

    expect(result).toEqual({ ok: true });
  });

  describe("handleLookupCountry", () => {
    const record = (country: string | null) => country === null
      ? null
      : { country_code: country, latitude: 50, longitude: 8 };
    beforeEach(() => {
      setGeoReadersForTests({
        v4: { get: (ip: string) => record(ip === "203.0.113.9" ? "DE" : null) } as never,
        v6: { get: (ip: string) => record(ip === "2001:db8::1" ? "FR" : null) } as never,
      });
    });
    afterEach(() => setGeoReadersForTests(undefined));

    it("answers with the country of a public address in any of the shapes a roster uses", async () => {
      for (const ip of ["203.0.113.9", "ip:203.0.113.9", "::ffff:203.0.113.9", "203.0.113.9:30120"]) {
        expect(await handleLookupCountry(fakeLicense, { ip })).toEqual({ ok: true, data: { country: "DE" } });
      }
      expect(await handleLookupCountry(fakeLicense, { ip: "2001:db8::1" })).toEqual({
        ok: true,
        data: { country: "FR" },
      });
    });

    it("answers null, never an error, for anything it cannot place, so the resource lets the player in", async () => {
      for (const ip of ["198.51.100.1", "not-an-ip", "999.1.1.1"]) {
        expect(await handleLookupCountry(fakeLicense, { ip })).toEqual({ ok: true, data: { country: null } });
      }
      setGeoReadersForTests(null);
      expect(await handleLookupCountry(fakeLicense, { ip: "203.0.113.9" })).toEqual({
        ok: true,
        data: { country: null },
      });
    });

    it("rejects a malformed body", async () => {
      expect(await handleLookupCountry(fakeLicense, {})).toEqual({ ok: false, error: "invalid_body" });
      expect(await handleLookupCountry(fakeLicense, { ip: "203.0.113.9", extra: 1 })).toEqual({
        ok: false,
        error: "invalid_body",
      });
    });
  });
});

describe("handlePlayerState — optional live-state fields (fps/speed/weapon/ammo/vehicle)", () => {
  const validPlayer = {
    id: 1,
    license: "license:abc123",
    name: "TestPlayer",
    connectionEpoch: 1,
    resourceBootId: RESOURCE_BOOT_ID,
    ping: 25,
    fps: 73,
    health: 200,
    armor: 50,
    heading: 123.4,
    position: { x: 100.5, y: -200.25, z: 30 },
    status: "IN_VEHICLE",
    speed: 42.5,
    weapon: "WEAPON_PISTOL",
    ammo: 12,
    vehicle: { model: "adder", speed: 42.5, health: 950 },
  };

  it("accepts a batch where the new trusted-state fields are present and well-typed", async () => {
    const result = await handlePlayerState(fakeLicense, { players: [validPlayer] });

    expect(result).toEqual({ ok: true });

    expect(redisMock.set).toHaveBeenCalledTimes(1);
    expect(redisMock.set).toHaveBeenCalledWith(
      livePlayersKey("lic-1"),
      JSON.stringify([validPlayer]),
      "EX",
      10
    );

    expect(publishLicenseEventMock).toHaveBeenCalledTimes(2);
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "players:live", {
      players: [validPlayer],
    });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:joined", {
      player: validPlayer,
    });
    expect(dbMock.playerSession.create).toHaveBeenCalledWith({
      data: { licenseId: "lic-1", playerId: "player-1" },
    });
  });

  it("starts the Globe join window for the connection the player joined with", async () => {
    await handlePlayerState(fakeLicense, { players: [validPlayer] });

    expect(globeStoreMock.recordGlobeJoin).toHaveBeenCalledTimes(1);
    expect(globeStoreMock.recordGlobeJoin).toHaveBeenCalledWith(
      redisMock,
      "lic-1",
      "license:abc123",
      "TestPlayer",
      { epoch: 1, bootId: RESOURCE_BOOT_ID },
    );
  });

  it("does not let a failing Globe record cost the roster update", async () => {
    globeStoreMock.recordGlobeJoin.mockRejectedValueOnce(new Error("redis down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const result = await handlePlayerState(fakeLicense, { players: [validPlayer] });
    warn.mockRestore();

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:joined", { player: validPlayer });
  });

  it("does not start a Globe window for a player who was already in the previous snapshot", async () => {
    redisMock.get.mockResolvedValueOnce(JSON.stringify([validPlayer]));

    await handlePlayerState(fakeLicense, { players: [validPlayer] });

    expect(globeStoreMock.recordGlobeJoin).not.toHaveBeenCalled();
  });

  it("does not emit a duplicate join when the player already existed in the previous live snapshot", async () => {
    redisMock.get.mockResolvedValueOnce(JSON.stringify([validPlayer]));

    const result = await handlePlayerState(fakeLicense, { players: [validPlayer] });

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledTimes(1);
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "players:live", {
      players: [validPlayer],
    });
    expect(dbMock.playerSession.create).not.toHaveBeenCalled();
  });

  it("emits player:left with the last trusted snapshot when a player disappears", async () => {
    redisMock.get.mockResolvedValueOnce(JSON.stringify([validPlayer]));
    dbMock.playerSession.findFirst.mockResolvedValueOnce({
      id: "session-1",
      joinedAt: new Date(Date.now() - 30_000),
    });

    const result = await handlePlayerState(fakeLicense, { players: [] });

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "players:live", {
      players: [],
    });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:left", {
      player: validPlayer,
    });
    expect(dbMock.playerSession.updateMany).toHaveBeenCalledWith({
      where: { id: "session-1", leftAt: null },
      data: {
        leftAt: expect.any(Date),
        durationSeconds: expect.any(Number),
        dropReason: "LEFT_SERVER",
      },
    });
    expect(dbMock.player.update).toHaveBeenCalledWith({
      where: { id: "player-1" },
      data: { playTimeSeconds: { increment: expect.any(Number) } },
    });
  });

  it("reuses the validated snapshot it wrote last tick instead of parsing it again", async () => {
    await handlePlayerState(fakeLicense, { players: [validPlayer] });
    const written = redisMock.set.mock.calls[0]?.[1] as string;
    vi.clearAllMocks();
    redisMock.set.mockResolvedValue("OK");
    redisMock.get.mockResolvedValueOnce(written);
    const parse = vi.spyOn(JSON, "parse");

    const result = await handlePlayerState(fakeLicense, { players: [] });
    const parsedSnapshot = parse.mock.calls.some(([text]) => text === written);
    parse.mockRestore();

    expect(result).toEqual({ ok: true });
    expect(parsedSnapshot).toBe(false);
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:left", { player: validPlayer });
  });

  it("falls back to full validation when Redis holds a snapshot this process did not write", async () => {
    await handlePlayerState(fakeLicense, { players: [validPlayer] });
    const other = { ...validPlayer, license: "license:other", id: 2 };
    vi.clearAllMocks();
    redisMock.set.mockResolvedValue("OK");
    redisMock.get.mockResolvedValueOnce(JSON.stringify([other]));

    const result = await handlePlayerState(fakeLicense, { players: [validPlayer] });

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:left", { player: other });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:joined", { player: validPlayer });
  });

  it("does not trust the cache once the Redis key has expired", async () => {
    await handlePlayerState(fakeLicense, { players: [validPlayer] });
    vi.clearAllMocks();
    redisMock.set.mockResolvedValue("OK");
    redisMock.get.mockResolvedValueOnce(null);

    await handlePlayerState(fakeLicense, { players: [validPlayer] });

    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:joined", { player: validPlayer });
  });

  it("rejects the whole batch when a trusted-state field has the wrong type (speed as string)", async () => {
    const invalidPlayer = { ...validPlayer, speed: "fast" };
    const result = await handlePlayerState(fakeLicense, { players: [invalidPlayer] });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(redisMock.set).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("rejects an impossible client FPS value", async () => {
    const result = await handlePlayerState(fakeLicense, {
      players: [{ ...validPlayer, fps: 1_001 }],
    });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(redisMock.set).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it.each([
    ["source id", { id: 0 }],
    ["connection epoch", { connectionEpoch: 0 }],
  ])("rejects a zero-valued %s", async (_label, override) => {
    const result = await handlePlayerState(fakeLicense, {
      players: [{ ...validPlayer, ...override }],
    });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(redisMock.set).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });
});

describe("success paths — published event shape", () => {
  it("handleBan publishes ban:created with the created ban and returns { banId }", async () => {
    const payload = {
      playerLicense: "license:abc",
      playerName: "Cheatzor",
      identifiers: [
        { type: "STEAM", value: "steam:123" },
        { type: "DISCORD", value: "discord:456" },
        { type: "LICENSE", value: "license:abc" },
        { type: "LICENSE2", value: "license2:def" },
        { type: "FIVEM", value: "fivem:789" },
        { type: "HWID", value: "hwid:token-123" },
        { type: "IP", value: "ip:203.0.113.42" },
        { type: "XBL", value: "xbl:123" },
        { type: "LIVE", value: "live:456" },
        { type: "OTHER", value: "futureid:xyz" },
      ],
      reason: "Speedhack detected",
      detectionType: "speed",
      ruleVersion: "0.1.0",
      evidenceHash: "a".repeat(64),
      expiresAtUnix: 1_800_000_000,
      banIdentifiers: [
        { type: "LICENSE", value: "license:abc" },
        { type: "HWID", value: "hwid:token-123" },
      ],
    };

    const result = await handleBan(fakeLicense, payload);

    expect(dbMock.player.upsert).toHaveBeenCalledTimes(1);
    expect(dbMock.player.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: {
        licenseId: "lic-1",
        playerName: "Cheatzor",
        playerLicense: "license:abc",
      },
    }));
    expect(dbMock.ban.create).toHaveBeenCalledTimes(1);
    expect(dbMock.playerIdentifier.upsert).toHaveBeenCalledTimes(payload.identifiers.length);
    expect(dbMock.playerIdentifier.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { playerId_type_value: { playerId: "player-1", type: "HWID", value: "hwid:token-123" } },
      create: expect.objectContaining({
        playerId: "player-1",
        type: "HWID",
        value: "hwid:token-123",
      }),
      update: expect.objectContaining({ seenCount: { increment: 1 } }),
    }));
    expect(dbMock.ban.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ruleVersion: "0.1.0",
          evidenceHash: "a".repeat(64),
          expiresAt: new Date(1_800_000_000 * 1000),
          appealDiscordUrl: "https://discord.gg/wails-test",
          identifiers: {
            create: payload.banIdentifiers,
          },
        }),
      })
    );
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "ban:created", { ban: banRecord });
    expect(result).toEqual({
      ok: true,
      data: { banId: "ban-1", appealDiscordUrl: "https://discord.gg/wails-test" },
    });
  });

  it("persists a resource-allocated Ban ID and acknowledges that exact immutable receipt", async () => {
    const banId = "123e4567-e89b-42d3-a456-426614174000";
    const payload = {
      banId,
      playerLicense: "license:abc",
      playerName: "Cheatzor",
      identifiers: [{ type: "LICENSE", value: "license:abc" }],
      reason: "Manual ban",
      detectionType: "Manuell",
    };
    const created = {
      ...banRecord,
      id: banId,
      reason: payload.reason,
      detectionType: payload.detectionType,
      appealDiscordUrl: fakeLicense.appealDiscordUrl,
    };
    dbMock.ban.create.mockResolvedValueOnce(created);

    const result = await handleBan(fakeLicense, payload);

    expect(dbMock.ban.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ id: banId }),
    }));
    expect(result).toEqual({
      ok: true,
      data: { banId, appealDiscordUrl: fakeLicense.appealDiscordUrl },
    });
  });

  it("returns the same Ban ID without duplicating a committed receipt replay", async () => {
    const banId = "123e4567-e89b-42d3-a456-426614174000";
    const payload = {
      banId,
      playerLicense: "license:abc",
      playerName: "Cheatzor",
      identifiers: [{ type: "LICENSE", value: "license:abc" }],
      reason: "Manual ban",
      detectionType: "Manuell",
    };
    dbMock.ban.findUnique.mockResolvedValueOnce({
      id: banId,
      licenseId: "lic-1",
      reason: payload.reason,
      detectionType: payload.detectionType,
      evidenceUrl: null,
      ruleVersion: null,
      evidenceHash: null,
      expiresAt: null,
      appealDiscordUrl: fakeLicense.appealDiscordUrl,
      player: { playerLicense: payload.playerLicense },
      identifiers: payload.identifiers,
    });

    const result = await handleBan(fakeLicense, payload);

    expect(result).toEqual({
      ok: true,
      data: { banId, appealDiscordUrl: fakeLicense.appealDiscordUrl },
    });
    expect(dbMock.player.upsert).not.toHaveBeenCalled();
    expect(dbMock.ban.create).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("soft-revokes an active Ban ID only inside the authenticated license", async () => {
    const banId = "123e4567-e89b-42d3-a456-426614174000";
    dbMock.ban.findUnique.mockResolvedValueOnce({
      id: banId,
      licenseId: "lic-1",
      revokedAt: null,
      evidenceUrl: null,
      player: { playerName: "Cheatzor" },
    });

    const result = await handleUnban(fakeLicense, { banId });

    expect(dbMock.ban.updateMany).toHaveBeenCalledWith({
      where: { id: banId, licenseId: "lic-1", revokedAt: null },
      data: { revokedAt: expect.any(Date), revokedBy: "Wails Console" },
    });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "ban:deleted", { banId });
    expect(result).toEqual({ ok: true, data: { banId, playerName: "Cheatzor" } });
  });

  it("does not reveal or revoke a Ban ID belonging to another license", async () => {
    const banId = "123e4567-e89b-42d3-a456-426614174000";
    dbMock.ban.findUnique.mockResolvedValueOnce({
      id: banId,
      licenseId: "lic-other",
      revokedAt: null,
      evidenceUrl: null,
      player: { playerName: "Other" },
    });

    expect(await handleUnban(fakeLicense, { banId })).toEqual({
      ok: false,
      error: "ban_not_found",
    });
    expect(dbMock.ban.updateMany).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handleLogs publishes one log:created event per log entry", async () => {
    const payload = {
      logs: [
        { severity: "info", category: "connect", message: "player joined" },
        { severity: "critical", category: "anticheat", message: "bootstrap compromised" },
      ],
    };

    const result = await handleLogs(fakeLicense, payload);

    expect(result).toEqual({ ok: true });
    expect(dbMock.serverLog.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(dbMock.serverLog.createManyAndReturn).toHaveBeenCalledWith({
      data: [
        { licenseId: "lic-1", severity: "info", category: "connect", message: "player joined" },
        { licenseId: "lic-1", severity: "critical", category: "anticheat", message: "bootstrap compromised" },
      ],
    });
    expect(dbMock.serverLog.create).not.toHaveBeenCalled();
    expect(dbMock.$transaction).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).toHaveBeenCalledTimes(2);
    expect(publishLicenseEventMock.mock.calls[0]?.[0]).toBe("lic-1");
    expect(publishLicenseEventMock.mock.calls[0]?.[1]).toBe("log:created");
    expect(publishLicenseEventMock.mock.calls[0]?.[2]).toMatchObject({
      log: { severity: "info", category: "connect" },
    });
    expect(publishLicenseEventMock.mock.calls[1]?.[1]).toBe("log:created");
    expect(publishLicenseEventMock.mock.calls[1]?.[2]).toMatchObject({
      log: { severity: "critical", category: "anticheat" },
    });
  });

  it("handleLogs accepts an empty batch without touching the database", async () => {
    expect(await handleLogs(fakeLicense, { logs: [] })).toEqual({ ok: true });
    expect(dbMock.serverLog.createManyAndReturn).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("handleDevLogs stores the envelope as-is and never publishes a realtime event (staff-only, never license-owner-visible)", async () => {
    const payload = {
      encryptedKey: "a".repeat(20),
      iv: "b".repeat(16),
      ciphertext: "c".repeat(40),
      authTag: "d".repeat(24),
      severityCounts: { info: 3, warn: 1 },
      entryCount: 4,
    };

    const result = await handleDevLogs(fakeLicense, payload);

    expect(result).toEqual({ ok: true });
    expect(dbMock.devLogBatch.create).toHaveBeenCalledTimes(1);
    expect(dbMock.devLogBatch.create).toHaveBeenCalledWith({
      data: { licenseId: "lic-1", ...payload },
    });
    // Unlike handleLogs, this must never reach the license owner's realtime Panel session.
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("creates the player relation for a player-scoped devlog batch", async () => {
    const payload = {
      encryptedKey: "a".repeat(20),
      iv: "b".repeat(16),
      ciphertext: "c".repeat(40),
      authTag: "d".repeat(24),
      severityCounts: { warn: 1 },
      entryCount: 1,
      scope: "PLAYER" as const,
      playerLicense: "license:abc",
      playerName: "Test Player",
    };

    const result = await handleDevLogs(fakeLicense, payload);

    expect(result).toEqual({ ok: true });
    expect(dbMock.player.upsert).toHaveBeenCalledWith({
      where: { licenseId_playerLicense: { licenseId: "lic-1", playerLicense: "license:abc" } },
      create: { licenseId: "lic-1", playerLicense: "license:abc", playerName: "Test Player" },
      update: { playerName: "Test Player", lastJoin: expect.any(Date) },
      select: { id: true },
    });
    expect(dbMock.devLogBatch.create).toHaveBeenCalledWith({
      data: {
        licenseId: "lic-1",
        encryptedKey: payload.encryptedKey,
        iv: payload.iv,
        ciphertext: payload.ciphertext,
        authTag: payload.authTag,
        severityCounts: payload.severityCounts,
        entryCount: payload.entryCount,
        scope: "PLAYER",
        playerId: "player-1",
      },
    });
  });
});

describe("handleHealthReport — success path", () => {
  it("upserts serverInfo with health+version and publishes server:health for a valid payload", async () => {
    const payload = { version: "1.4.2", checks: { invokerIntact: true, nativesFrozen: false } };

    const result = await handleHealthReport(fakeLicense, payload);

    expect(result).toEqual({ ok: true });
    expect(dbMock.serverInfo.upsert).toHaveBeenCalledTimes(1);
    expect(dbMock.serverInfo.upsert).toHaveBeenCalledWith({
      where: { licenseId: "lic-1" },
      create: {
        licenseId: "lic-1",
        version: "1.4.2",
        health: { invokerIntact: true, nativesFrozen: false },
        lastActiveAt: expect.any(Date),
      },
      update: {
        version: "1.4.2",
        health: { invokerIntact: true, nativesFrozen: false },
        lastActiveAt: expect.any(Date),
      },
    });

    expect(publishLicenseEventMock).toHaveBeenCalledTimes(1);
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "server:health", {
      version: "1.4.2",
      checks: { invokerIntact: true, nativesFrozen: false },
      reportedAt: expect.any(String),
    });
  });

  it("stores and publishes a bounded installer security inventory", async () => {
    const coverage = {
      version: 1 as const,
      fingerprint: "a".repeat(64),
      totals: { total: 1, instrumented: 0, ignored: 1, escrow: 0, unsupported: 0, failed: 0, dynamic: 1 },
      truncated: false,
      requiresAcknowledgement: true,
      resources: [{
        name: "legacy_inventory",
        status: "ignored" as const,
        sourceHash: "b".repeat(64),
        dynamicOutgoing: 1,
        dynamicHandlers: 0,
        truncated: false,
        events: ["inventory:take"],
        criticalEvents: ["inventory:take"],
        requiresAcknowledgement: true,
      }],
    };
    expect(await handleHealthReport(fakeLicense, {
      version: "1.4.2",
      checks: { installerCoverageComplete: false },
      securityCoverage: coverage,
    })).toEqual({ ok: true });
    expect(dbMock.serverInfo.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ securityCoverage: coverage }),
      update: expect.objectContaining({ securityCoverage: coverage }),
    }));
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "server:health", expect.objectContaining({
      securityCoverage: coverage,
    }));
  });

  it("accepts an empty checks map (open map, no required keys)", async () => {
    const result = await handleHealthReport(fakeLicense, { version: "1.4.2", checks: {} });
    expect(result).toEqual({ ok: true });
    expect(dbMock.serverInfo.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("handleGetBans", () => {
  it("maps ban records to the panel-facing shape", async () => {
    dbMock.ban.findMany.mockResolvedValue([
      {
        id: "ban-1",
        reason: "Speed exceeded max by 340%",
        detectionType: "SpeedHack",
        appealDiscordUrl: "https://discord.gg/wails-test",
        player: {
          playerLicense: "license:abc",
        },
        identifiers: [
          { type: "STEAM", value: "steam:123" },
          { type: "DISCORD", value: "discord:456" },
        ],
        identifierAliases: [
          { type: "LICENSE2", value: "license2:alias" },
        ],
      },
    ]);

    const result = await handleGetBans(fakeLicense);

    expect(dbMock.ban.findMany).toHaveBeenCalledWith({
      where: {
        licenseId: "lic-1",
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      },
      select: {
        id: true,
        reason: true,
        detectionType: true,
        appealDiscordUrl: true,
        player: { select: { playerLicense: true } },
        identifiers: { select: { type: true, value: true } },
        identifierAliases: { select: { type: true, value: true }, orderBy: { lastSeenAt: "desc" } },
      },
    });
    expect(result).toEqual({
      ok: true,
      data: [
        {
          id: "ban-1",
          playerLicense: "license:abc",
          identifiers: [
            { type: "STEAM", value: "steam:123" },
            { type: "DISCORD", value: "discord:456" },
            { type: "LICENSE2", value: "license2:alias" },
          ],
          reason: "Speed exceeded max by 340%",
          detectionType: "SpeedHack",
          appealDiscordUrl: "https://discord.gg/wails-test",
        },
      ],
    });
  });

  it("keeps a ban with evasion aliases inside what the resource validates", async () => {
    dbMock.ban.findMany.mockResolvedValue([
      {
        id: "ban-2",
        reason: "r",
        detectionType: "X".repeat(100),
        appealDiscordUrl: null,
        player: { playerLicense: "license:abc" },
        identifiers: [{ type: "STEAM", value: "steam:123" }],
        identifierAliases: Array.from({ length: 400 }, (_, index) => ({
          type: "OTHER",
          value: `hwid:${index}`,
        })),
      },
    ]);

    const result = await handleGetBans(fakeLicense);

    expect(result.ok).toBe(true);
    const [entry] = (result as { data: Array<{ identifiers: unknown[]; detectionType: string }> }).data;
    expect(entry!.identifiers).toHaveLength(128);
    expect(entry!.detectionType).toHaveLength(64);
  });
});

describe("Anti-Crack — isTamperError / blacklistLicense / handleBlacklist", () => {
  // ws.ts is the actual call site for these triggers (malformed frame,
  // session-token replay, IP mismatch) — that's WebSocket-upgrade/socket-integration territory,
  // not covered by this handler-level unit suite. These tests lock in the two building blocks
  // ws.ts depends on: the tamper/non-tamper error classification, and the shared blacklist write.

  it("does not permanently ban protocol/schema errors that can occur during a rolling deploy", () => {
    expect(isTamperError("unknown_message_type")).toBe(false);
    expect(isTamperError("invalid_body")).toBe(false);
  });

  it("blacklistLicense writes isBanned plus an Anti-Crack-prefixed banReason for the given license id", async () => {
    await blacklistLicense("lic-42", "malformed JSON frame on authenticated ingress socket");

    expect(dbMock.license.update).toHaveBeenCalledTimes(1);
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-42" },
      data: {
        isBanned: true,
        banReason: "Anti-Crack: malformed JSON frame on authenticated ingress socket",
      },
    });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-42", "security:anti_crack", {
      action: "BLACKLISTED",
      reason: "malformed JSON frame on authenticated ingress socket",
      detectedAt: expect.any(String),
    });
  });

  it("handleBlacklist (client self-report) still blacklists through the shared helper for a valid payload", async () => {
    const result = await handleBlacklist(fakeLicense, { reason: "self-detected tamper" });

    expect(result).toEqual({ ok: true, data: { antiCrackEnforced: true } });
    expect(dbMock.license.update).toHaveBeenCalledTimes(1);
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-1" },
      data: { isBanned: true, banReason: "Anti-Crack: self-detected tamper" },
    });
  });

  it("handleBlacklist still rejects a malformed payload without touching the DB (pre-existing behavior preserved)", async () => {
    const result = await handleBlacklist(fakeLicense, { reason: "" });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });
});

describe("Anti-Crack - resource integrity report", () => {
  const expectIntegrityVerdict = (
    result: Awaited<ReturnType<typeof handleReportIntegrity>>,
    integrityVerdict:
      | "VERIFIED"
      | "REFERENCE_MISSING"
      | "UPDATE_REQUIRED"
      | "BLACKLISTED"
      | "ADMIN_EXEMPTED",
    extra: Record<string, unknown> = {}
  ) => {
    expect(result).toEqual({
      ok: true,
      data: {
        verified: integrityVerdict === "VERIFIED",
        antiCrackEnforced: integrityVerdict === "BLACKLISTED",
        integrityVerdict,
        ...extra,
      },
    });
  };
  const contents = {
    "fxmanifest.lua": "manifest",
    "stuff/server/server.lua": "server",
    "stuff/server/ingress.js": "ingress",
  };
  const sha256 = (content: string) => createHash("sha256").update(content, "utf8").digest("hex");
  const files = Object.entries(contents).map(([path, content]) => ({ path, sha256: sha256(content) }));
  const legacyFiles = Object.entries(contents).map(([path, content]) => ({ path, content }));
  const bundleFiles = Object.entries(contents).map(([path, content]) => ({
    path,
    contentBase64: Buffer.from(content, "utf8").toString("base64"),
  }));
  const transportV2Contents = {
    ...contents,
    "stuff/client/client.lua": "client",
    "web/ui.html": "html",
    "web/ui.js": "ui",
  };
  const transportV2Files = Object.entries(transportV2Contents).map(([path, content]) => ({
    path,
    sha256: sha256(content),
  }));
  const transportV2BundleFiles = Object.entries(transportV2Contents).map(([path, content]) => ({
    path,
    contentBase64: Buffer.from(content, "utf8").toString("base64"),
  }));
  const autoClientLoaderContents = {
    ...transportV2Contents,
    "stuff/clientloader/clientloader.lua": "clientloader",
    "stuff/shared/shared.lua": "shared-lua",
    "stuff/shared/shared.js": "shared-js",
  };
  const autoClientLoaderFiles = Object.entries(autoClientLoaderContents).map(([path, content]) => ({
    path,
    sha256: sha256(content),
  }));
  const autoClientLoaderBundleFiles = Object.entries(autoClientLoaderContents).map(([path, content]) => ({
    path,
    contentBase64: Buffer.from(content, "utf8").toString("base64"),
  }));

  const release = (
    version: string,
    filesForBundle: Array<{ path: string; contentBase64: string }> | null,
    isActive = true,
    signature?: string
  ) => ({
    version,
    isActive,
    bundle: filesForBundle ? { files: filesForBundle, signature } : null,
  });

  beforeEach(() => {
    resetIntegrityReferenceCache();
  });

  // Mirrors the two reads handleReportIntegrity makes: release metadata for the whole history with
  // no bundle contents, then the one reference bundle by id.
  const setReleases = (rows: ReturnType<typeof release>[]) => {
    dbMock.version.findMany.mockResolvedValue(rows.map((row) => ({
      id: row.version,
      version: row.version,
      isActive: row.isActive,
      bundle: row.bundle ? { id: `bundle-${row.version}`, signature: row.bundle.signature } : null,
    })));
    dbMock.version.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      const row = rows.find((candidate) => candidate.version === where.id);
      return row ? { bundle: row.bundle } : null;
    });
  };

  it("closes the integrity gate when no active bundle reference exists", async () => {
    setReleases([release("0.1.1", null)]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files,
    });

    expectIntegrityVerdict(result, "REFERENCE_MISSING");
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  // A real client only ever reports a version that was actually shipped - one with no matching
  // Version row at all isn't "an old pre-bundle release" (the legitimate skip case above), it's
  // fabricated. Previously this hit the exact same "no reference data, skip" path as a real old
  // release, letting a cracked client permanently dodge the integrity check by just lying about
  // its version once. See handleReportIntegrity's comment for the fix.
  it("blacklists a completely unknown version instead of silently skipping", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "not-a-real-version",
      files,
    });

    expectIntegrityVerdict(result, "BLACKLISTED");
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-1" },
      data: {
        isBanned: true,
        banReason: 'Anti-Crack: integrity check failed: unknown version "not-a-real-version"',
      },
    });
  });

  it("warns instead of blacklisting an unknown version when the license runs in DevMode", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const result = await handleReportIntegrity(devModeLicense, {
      protocol: "sha256-v1",
      version: "not-a-real-version",
      files,
    });

    expectIntegrityVerdict(result, "ADMIN_EXEMPTED");
    expect(dbMock.license.update).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "security:anti_crack", {
      action: "ADMIN_EXEMPTED",
      reason: 'integrity check failed: unknown version "not-a-real-version"',
      detectedAt: expect.any(String),
    });
  });

  it("verifies an exact report against the stored bundle", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files,
    });

    expectIntegrityVerdict(result, "VERIFIED");
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  it("keeps accepting the pre-digest report during the backend-first rollout window", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const result = await handleReportIntegrity(fakeLicense, {
      version: "0.1.1",
      files: legacyFiles,
    });

    expectIntegrityVerdict(result, "VERIFIED");
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  it("rejects malformed digest reports before reading release data", async () => {
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files: [{ path: "fxmanifest.lua", sha256: "not-a-digest" }],
    });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.version.findMany).not.toHaveBeenCalled();
  });

  it("requires the latest active bundled release instead of trusting a known legacy bundle", async () => {
    setReleases([
      release("0.1.1", bundleFiles),
      release("0.2.0", transportV2BundleFiles),
    ]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files,
    });

    expectIntegrityVerdict(result, "UPDATE_REQUIRED", {
      requiredVersion: "0.2.0",
    });
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  it("verifies all six transport-v2 runtime files for version 0.2.0", async () => {
    setReleases([
      release("0.2.0", transportV2BundleFiles),
    ]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.2.0",
      files: transportV2Files,
    });

    expectIntegrityVerdict(result, "VERIFIED");
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  it("rejects a transport-v2 report that only contains the legacy three-file set", async () => {
    setReleases([
      release("0.2.0", transportV2BundleFiles),
    ]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.2.0",
      files,
    });

    expectIntegrityVerdict(result, "BLACKLISTED");
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-1" },
      data: {
        isBanned: true,
        banReason:
          "Anti-Crack: integrity check failed: stuff/client/client.lua, web/ui.html, web/ui.js",
      },
    });
  });

  it("requires the Auto Clientloader and shared runtime in 0.2.23 integrity reports", async () => {
    setReleases([
      release("0.2.23", autoClientLoaderBundleFiles),
    ]);

    const verified = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.2.23",
      files: autoClientLoaderFiles,
    });
    expectIntegrityVerdict(verified, "VERIFIED");

    const missingLoader = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.2.23",
      files: transportV2Files,
    });
    expectIntegrityVerdict(missingLoader, "BLACKLISTED");
    expect(dbMock.license.update).toHaveBeenLastCalledWith({
      where: { id: "lic-1" },
      data: {
        isBanned: true,
        banReason: "Anti-Crack: integrity check failed: stuff/clientloader/clientloader.lua, stuff/shared/shared.lua, stuff/shared/shared.js",
      },
    });
  });

  it("blacklists a byte mismatch and identifies the affected path", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const tampered = files.map((file) =>
      file.path === "stuff/server/ingress.js" ? { ...file, sha256: sha256("ingress!") } : file
    );
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files: tampered,
    });

    expectIntegrityVerdict(result, "BLACKLISTED");
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-1" },
      data: {
        isBanned: true,
        banReason: "Anti-Crack: integrity check failed: stuff/server/ingress.js",
      },
    });
  });

  // Lets a dev iterate locally (their own edits never match the last uploaded bundle) without a
  // client-controlled bypass switch.
  it("warns instead of blacklisting a mismatch when the license runs in DevMode", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const tampered = files.map((file) =>
      file.path === "stuff/server/ingress.js" ? { ...file, sha256: sha256("ingress!") } : file
    );
    const result = await handleReportIntegrity(devModeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files: tampered,
    });

    expectIntegrityVerdict(result, "ADMIN_EXEMPTED");
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });

  // The behaviour change: staff ownership used to be blanket immunity, which left every
  // admin-owned server - including ones handed to a customer - permanently unenforceable.
  it("blacklists a mismatch on an admin-owned license when DevMode is off", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: true });
    const tampered = files.map((file) =>
      file.path === "stuff/server/ingress.js" ? { ...file, sha256: sha256("ingress!") } : file
    );
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files: tampered,
    });

    expectIntegrityVerdict(result, "BLACKLISTED");
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-1" },
      data: { isBanned: true, banReason: expect.stringContaining("Anti-Crack:") },
    });
  });

  it("blacklists an omitted required file instead of accepting a partial report", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    const partial = files.filter((file) => file.path !== "stuff/server/server.lua");
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files: partial,
    });

    expectIntegrityVerdict(result, "BLACKLISTED");
    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "lic-1" },
      data: {
        isBanned: true,
        banReason: "Anti-Crack: integrity check failed: stuff/server/server.lua",
      },
    });
  });
  // handleReportIntegrity runs on every boot and every reconnect. Reading the bundle contents of
  // every release made that cost grow with the release history, so the release list must stay
  // metadata-only and exactly one bundle - the current reference - may be read.
  it("reads only the reference bundle, never the contents of older releases", async () => {
    setReleases([release("0.1.0", bundleFiles), release("0.1.1", bundleFiles)]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files,
    });

    expectIntegrityVerdict(result, "VERIFIED");
    for (const [args] of dbMock.version.findMany.mock.calls) {
      expect(args).not.toHaveProperty("include");
      expect(JSON.stringify(args)).not.toContain("files");
    }
    expect(dbMock.version.findUnique).toHaveBeenCalledTimes(1);
    expect(dbMock.version.findUnique).toHaveBeenCalledWith({
      where: { id: "0.1.1" },
      select: { bundle: { select: { files: true, signature: true } } },
    });
  });

  // Every boot and reconnect of every server lands here, and the reference is megabytes of base64.
  // A signed bundle never changes, so its digests are computed once per signature.
  describe("reference digest cache", () => {
    const report = (version: string, reported = files) =>
      handleReportIntegrity(fakeLicense, { protocol: "sha256-v1", version, files: reported });

    it("reads and hashes a signed reference bundle once", async () => {
      setReleases([release("0.1.1", bundleFiles, true, "sig-a")]);
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");
      expect(dbMock.version.findUnique).toHaveBeenCalledTimes(1);
    });

    it("still rejects a tampered report while the reference is cached", async () => {
      setReleases([release("0.1.1", bundleFiles, true, "sig-a")]);
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");
      const tampered = files.map((file) =>
        file.path === "stuff/server/server.lua" ? { ...file, sha256: sha256("patched") } : file
      );
      expectIntegrityVerdict(await report("0.1.1", tampered), "BLACKLISTED");
      expect(dbMock.version.findUnique).toHaveBeenCalledTimes(1);
    });

    it("reads the bundle again when its signature changes", async () => {
      setReleases([release("0.1.1", bundleFiles, true, "sig-a")]);
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");

      const replacedFiles = bundleFiles.map((file) =>
        file.path === "stuff/server/server.lua"
          ? { ...file, contentBase64: Buffer.from("server-v2", "utf8").toString("base64") }
          : file
      );
      setReleases([release("0.1.1", replacedFiles, true, "sig-b")]);
      expectIntegrityVerdict(await report("0.1.1"), "BLACKLISTED");
      const replacedReport = files.map((file) =>
        file.path === "stuff/server/server.lua" ? { ...file, sha256: sha256("server-v2") } : file
      );
      expectIntegrityVerdict(await report("0.1.1", replacedReport), "VERIFIED");
      expect(dbMock.version.findUnique).toHaveBeenCalledTimes(2);
    });

    it("never caches a reference that has no signature to key on", async () => {
      setReleases([release("0.1.1", bundleFiles)]);
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");
      expectIntegrityVerdict(await report("0.1.1"), "VERIFIED");
      expect(dbMock.version.findUnique).toHaveBeenCalledTimes(2);
    });

    it("keeps the cache small", async () => {
      for (let index = 0; index < 6; index += 1) {
        setReleases([release("0.1.1", bundleFiles, true, `sig-${index}`)]);
        await report("0.1.1");
      }
      setReleases([release("0.1.1", bundleFiles, true, "sig-0")]);
      await report("0.1.1");
      expect(dbMock.version.findUnique).toHaveBeenCalledTimes(7);
    });
  });

  it("decides an outdated report from the release list without reading any bundle", async () => {
    setReleases([release("0.1.0", bundleFiles), release("0.1.1", bundleFiles)]);
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.0",
      files,
    });

    expectIntegrityVerdict(result, "UPDATE_REQUIRED", { requiredVersion: "0.1.1" });
    for (const [args] of dbMock.version.findMany.mock.calls) {
      expect(args).not.toHaveProperty("include");
    }
    expect(dbMock.version.findUnique).not.toHaveBeenCalled();
  });

  it("closes the gate when the reference bundle disappears between the two reads", async () => {
    setReleases([release("0.1.1", bundleFiles)]);
    dbMock.version.findUnique.mockResolvedValue({ bundle: null });
    const result = await handleReportIntegrity(fakeLicense, {
      protocol: "sha256-v1",
      version: "0.1.1",
      files,
    });

    expectIntegrityVerdict(result, "REFERENCE_MISSING");
    expect(dbMock.license.update).not.toHaveBeenCalled();
  });
});

describe("Auto-updater (Batch 3 #7) — bundle signing round-trip (@wails/crypto)", () => {
  // Real Ed25519 keypair generated fresh per test run — not mocked, this exercises the actual
  // node:crypto sign/verify path apps/server (signer) and ingress.js's Part-3 verifier both rely
  // on, using the exact same canonicalBundleBytes encoding both sides must agree on byte-for-byte.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const files = [
    { path: "stuff/server/server.lua", contentBase64: Buffer.from("server code").toString("base64") },
    { path: "fxmanifest.lua", contentBase64: Buffer.from("manifest").toString("base64") },
    { path: "web/ui.js", contentBase64: Buffer.from("ui code").toString("base64") },
  ];

  it("a bundle signed with the private key verifies with the matching public key", () => {
    const signature = signBundle(privateKey, "1.2.3", files);
    expect(verifyBundleSignature(publicKey, "1.2.3", files, signature)).toBe(true);
  });

  it("file order doesn't matter — canonicalBundleBytes sorts by path before signing/verifying", () => {
    const shuffled = [files[2]!, files[0]!, files[1]!];
    const signature = signBundle(privateKey, "1.2.3", files);
    expect(verifyBundleSignature(publicKey, "1.2.3", shuffled, signature)).toBe(true);
    expect(canonicalBundleBytes("1.2.3", files)).toEqual(canonicalBundleBytes("1.2.3", shuffled));
  });

  it("rejects a signature if any file's content was tampered with after signing", () => {
    const signature = signBundle(privateKey, "1.2.3", files);
    const tampered = files.map((f) => (f.path === "fxmanifest.lua" ? { ...f, contentBase64: Buffer.from("evil").toString("base64") } : f));
    expect(verifyBundleSignature(publicKey, "1.2.3", tampered, signature)).toBe(false);
  });

  it("rejects a signature if the version string was tampered with after signing", () => {
    const signature = signBundle(privateKey, "1.2.3", files);
    expect(verifyBundleSignature(publicKey, "9.9.9", files, signature)).toBe(false);
  });

  it("rejects a signature produced by a different (wrong) private key", () => {
    const otherKeyPair = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const signature = signBundle(otherKeyPair.privateKey, "1.2.3", files);
    expect(verifyBundleSignature(publicKey, "1.2.3", files, signature)).toBe(false);
  });
});

describe("handleGetUpdate", () => {
  it("rejects a malformed payload (non-tamper, invalid_body) before touching the DB", async () => {
    const result = await handleGetUpdate(fakeLicense, { currentVersion: 123 });
    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(dbMock.version.findMany).not.toHaveBeenCalled();
  });

  it("returns upToDate: true when there is no Version at all yet", async () => {
    dbMock.version.findMany.mockResolvedValue([]);
    const result = await handleGetUpdate(fakeLicense, { currentVersion: "1.0.0" });
    expect(result).toEqual({ ok: true, data: { upToDate: true } });
  });

  it("ignores draft versions that have no uploaded files", async () => {
    dbMock.version.findMany.mockResolvedValue([]);
    const result = await handleGetUpdate(fakeLicense, { currentVersion: "1.0.0" });
    expect(result).toEqual({ ok: true, data: { upToDate: true } });
  });

  it("returns upToDate: true when the caller's currentVersion already matches the latest", async () => {
    dbMock.version.findMany.mockResolvedValue([{
      id: "version-1",
      version: "1.0.0",
    }]);
    const result = await handleGetUpdate(fakeLicense, { currentVersion: "1.0.0" });
    expect(result).toEqual({ ok: true, data: { upToDate: true } });
  });

  it("returns the bundle as-is when the caller is on an older version", async () => {
    const bundleFiles = [{ path: "fxmanifest.lua", contentBase64: "abc123" }];
    dbMock.version.findMany.mockResolvedValue([{
      id: "version-2",
      version: "2.0.0",
    }]);
    dbMock.version.findUnique.mockResolvedValue({
      id: "version-2",
      version: "2.0.0",
      bundle: { files: bundleFiles, signature: "the-signature" },
    });

    const result = await handleGetUpdate(fakeLicense, { currentVersion: "1.0.0" });

    expect(result).toEqual({
      ok: true,
      data: {
        upToDate: false,
        bundle: { version: "2.0.0", files: bundleFiles, signature: "the-signature" },
      },
    });
    expect(dbMock.version.findMany).toHaveBeenCalledWith({
      where: { bundle: { isNot: null }, isActive: true },
      select: { id: true, version: true },
    });
  });

  it("never downgrades a server when an older release was uploaded later", async () => {
    dbMock.version.findMany.mockResolvedValue([
      { id: "old", version: "0.0.1" },
      { id: "current", version: "0.1.1" },
    ]);

    const result = await handleGetUpdate(fakeLicense, { currentVersion: "0.1.1" });
    expect(result).toEqual({ ok: true, data: { upToDate: true } });
  });

  it("chooses the highest release version instead of the most recently edited row", async () => {
    const newestFiles = [{ path: "fxmanifest.lua", contentBase64: "new" }];
    dbMock.version.findMany.mockResolvedValue([
      { id: "edited-last", version: "1.9.9" },
      { id: "highest", version: "2.0.0" },
    ]);
    dbMock.version.findUnique.mockResolvedValue({
      id: "highest",
      version: "2.0.0",
      bundle: { files: newestFiles, signature: "highest" },
    });

    const result = await handleGetUpdate(fakeLicense, { currentVersion: "1.0.0" });
    expect(result).toEqual({
      ok: true,
      data: {
        upToDate: false,
        bundle: { version: "2.0.0", files: newestFiles, signature: "highest" },
      },
    });
  });
});

describe("handleNativeWatch (Wails-staff-only native value watcher diagnostic)", () => {
  // Realtime-only telemetry — no DB write, no Redis write (unlike handlePlayerState), so success
  // is checked purely against publishLicenseEvent; both mocks are asserted untouched on rejection.

  it("publishes player:nativeWatch with the validated shape for a valid payload", async () => {
    const payload = {
      serverId: 7,
      changes: [
        { native: "IsPedFalling", from: false, to: true },
        { native: "IsPedInAnyVehicle", to: true, mismatch: true, mismatchDurationMs: 1500 },
      ],
    };

    const result = await handleNativeWatch(fakeLicense, payload);

    expect(result).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledTimes(1);
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:nativeWatch", {
      serverId: 7,
      changes: payload.changes,
      reportedAt: expect.any(String),
    });
    expect(dbMock.serverInfo.upsert).not.toHaveBeenCalled();
    expect(redisMock.set).not.toHaveBeenCalled();
  });

  it("preserves a bounded replay snapshot for a dashboard that reconnects", async () => {
    const payload = {
      serverId: 7,
      changes: [{ native: "IsPedFalling", to: false }],
      snapshot: true,
      snapshotStart: true,
    };

    expect(await handleNativeWatch(fakeLicense, payload)).toEqual({ ok: true });
    expect(publishLicenseEventMock).toHaveBeenCalledWith("lic-1", "player:nativeWatch", {
      serverId: 7,
      changes: payload.changes,
      reportedAt: expect.any(String),
      snapshot: true,
      snapshotStart: true,
    });
  });

  it("rejects a payload missing the required `to` field, without publishing", async () => {
    const result = await handleNativeWatch(fakeLicense, {
      serverId: 7,
      changes: [{ native: "IsPedFalling", from: false }],
    });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("rejects a changes array over the 50-entry cap, without publishing", async () => {
    const changes = Array.from({ length: 51 }, (_, i) => ({ native: `Native${i}`, to: i }));
    const result = await handleNativeWatch(fakeLicense, { serverId: 7, changes });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("rejects source id zero to match FXServer player identity semantics", async () => {
    const result = await handleNativeWatch(fakeLicense, {
      serverId: 0,
      changes: [{ native: "IsPedFalling", to: true }],
    });

    expect(result).toEqual({ ok: false, error: "invalid_body" });
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it("invalid_body from a malformed nativeWatch payload is not classified as a tamper error", () => {
    // Guards against ever adding "nativeWatch"-flavored codes to TAMPER_ERROR_CODES — a schema
    // mismatch here (e.g. a version-skew client) must log-only, never blacklist the license.
    expect(isTamperError("invalid_body")).toBe(false);
  });
});

describe("chunked ban evidence", () => {
  // The client no longer captures/uploads a separate screenshot at all (removed 2026-07-22) -
  // only a single video chunk stream exists now. The ban-detail thumbnail is derived server-side
  // from the clip's own first frame (ffmpeg). Finalize now awaits the bounded screenshot worker so
  // its success ACK guarantees that both files are ready before the related Ban is persisted.
  it("rejects a capture when the current license setting disables gameplay proof", async () => {
    dbMock.license.findUnique.mockResolvedValue({ gameplayProofEnabled: false });
    expect(await handleEvidenceStart(fakeLicense, {
      captureId: "999-123456-654322",
      playerId: 999,
      playerName: "EvidenceTester",
      playerLicense: "license:evidence-test",
      detectionType: "Manual",
      reason: "evidence disabled test",
      mimeType: "video/webm",
    })).toEqual({ ok: false, error: "gameplay_proof_disabled" });
  });

  it("stores the video chunk stream and finalizes without a screenshot upload phase", async () => {
    const captureId = "999-123456-654321";
    const directory = path.resolve(
      process.env.EVIDENCE_STORAGE_DIR ?? path.join(process.cwd(), "data", "evidence"),
      fakeLicense.id,
      captureId,
    );
    const video = Buffer.from("test-webm-video-bytes");
    await rm(directory, { recursive: true, force: true });

    try {
      expect(await handleEvidenceStart(fakeLicense, {
        captureId,
        playerId: 999,
        playerName: "EvidenceTester",
        playerLicense: "license:evidence-test",
        detectionType: "Manual",
        reason: "evidence integration test",
        mimeType: "video/webm",
      })).toEqual({ ok: true });
      expect(await handleEvidenceChunk(fakeLicense, {
        captureId,
        chunkIndex: 0,
        chunkBase64: video.toString("base64"),
      })).toEqual({ ok: true });

      const finalized = await handleEvidenceFinalize(fakeLicense, {
        captureId,
        totalChunks: 1,
      });
      expect(finalized).toMatchObject({
        ok: true,
        data: {
          evidenceHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          screenshotReady: true,
        },
      });
      expect(await readFile(path.join(directory, "clip.webm"))).toEqual(video);

      const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
      expect(manifest.screenshotAvailable).toBe(true);
      expect((await readFile(path.join(directory, "screenshot.webp"))).length).toBeGreaterThan(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("background evidence screenshot scheduler", () => {
  it("runs at most two workers, preserves FIFO order, and continues after a rejection", async () => {
    const started: string[] = [];
    const releases = new Map<string, {
      resolve: () => void;
      reject: (error: Error) => void;
    }>();
    let active = 0;
    let maximumActive = 0;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const schedule = createEvidenceScreenshotScheduler((job) => {
      started.push(job.key);
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      return new Promise<void>((resolve, reject) => {
        releases.set(job.key, { resolve, reject });
      }).finally(() => {
        active -= 1;
      });
    });
    const job = (key: string) => ({
      key,
      directory: `directory-${key}`,
      clipPath: `clip-${key}`,
      screenshotPath: `screenshot-${key}`,
    });

    try {
      const first = schedule(job("first"));
      const secondOutcome = schedule(job("second")).then(
        () => null,
        (error: unknown) => error
      );
      const third = schedule(job("third"));
      const fourth = schedule(job("fourth"));

      await vi.waitFor(() => expect(started).toEqual(["first", "second"]));
      expect(maximumActive).toBe(2);

      releases.get("first")?.resolve();
      await vi.waitFor(() => expect(started).toEqual(["first", "second", "third"]));

      releases.get("second")?.reject(new Error("ffmpeg failed"));
      await vi.waitFor(() => expect(started).toEqual([
        "first",
        "second",
        "third",
        "fourth",
      ]));
      expect(consoleError).toHaveBeenCalledWith(
        "Evidence screenshot extraction failed for second",
        expect.objectContaining({ message: "ffmpeg failed" })
      );
      expect(await secondOutcome).toEqual(expect.objectContaining({ message: "ffmpeg failed" }));

      releases.get("third")?.resolve();
      releases.get("fourth")?.resolve();
      await expect(first).resolves.toBeUndefined();
      await expect(third).resolves.toBeUndefined();
      await expect(fourth).resolves.toBeUndefined();
      await vi.waitFor(() => expect(active).toBe(0));
      expect(maximumActive).toBe(2);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("confirmed one-shot ban evidence", () => {
  const startedAt = "2026-07-29T12:34:56.789Z";

  function evidenceDirectory(captureId: string): string {
    return path.resolve(
      process.env.EVIDENCE_STORAGE_DIR ?? path.join(process.cwd(), "data", "evidence"),
      fakeLicense.id,
      captureId,
    );
  }

  function uploadPayload(captureId: string, video: Buffer): Record<string, unknown> {
    return {
      captureId,
      playerId: 999,
      playerName: "EvidenceTester",
      playerLicense: "license:evidence-test",
      detectionType: "Manual",
      reason: "one-shot evidence integration test",
      mimeType: "video/webm",
      startedAt,
      totalChunks: 1,
      clipSha256: createHash("sha256").update(video).digest("hex"),
      clipBase64: video.toString("base64"),
    };
  }

  it("atomically stores a clip and returns the persisted URL/hash for an identical retry", async () => {
    const captureId = "999-223456-654321";
    const directory = evidenceDirectory(captureId);
    const video = Buffer.from("one-shot-test-webm-video-bytes");
    const payload = uploadPayload(captureId, video);
    const evidenceHash = createHash("sha256")
      .update("wails-evidence-v1\0")
      .update(video)
      .digest("hex");
    await rm(directory, { recursive: true, force: true });

    try {
      const first = await handleEvidenceUpload(fakeLicense, payload);
      expect(first).toEqual({
        ok: true,
        data: {
          evidenceUrl: `http://localhost:3001/api/licenses/${fakeLicense.id}/evidence/${captureId}`,
          evidenceHash,
          screenshotReady: true,
        },
      });
      expect(await readFile(path.join(directory, "clip.webm"))).toEqual(video);

      const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
      expect(manifest).toMatchObject({
        captureId,
        startedAt,
        totalChunks: 1,
        clipSha256: payload.clipSha256,
        videoBytes: video.length,
        screenshotAvailable: true,
        evidenceHash,
      });
      expect(manifest).not.toHaveProperty("clipBase64");
      expect((await readFile(path.join(directory, "screenshot.webp"))).length).toBeGreaterThan(0);

      // A lost ACK must be harmless: the immutable persisted bytes are verified and the exact
      // same URL/hash are returned without reopening or overwriting the capture directory.
      expect(await handleEvidenceUpload(fakeLicense, payload)).toEqual(first);

      for (const changedMetadata of [
        { playerId: 1000 },
        { playerName: "DifferentPlayer" },
        { playerLicense: "license:different-player" },
        { detectionType: "DifferentDetection" },
        { reason: "different reason" },
        { mimeType: "video/webm;codecs=vp8" },
        { startedAt: "2026-07-29T12:34:57.789Z" },
        { totalChunks: 2 },
      ]) {
        expect(await handleEvidenceUpload(fakeLicense, {
          ...payload,
          ...changedMetadata,
        })).toEqual({ ok: false, error: "evidence_conflict" });
      }

      const conflictingVideo = Buffer.from("different-one-shot-video");
      expect(await handleEvidenceUpload(
        fakeLicense,
        uploadPayload(captureId, conflictingVideo)
      )).toEqual({ ok: false, error: "evidence_conflict" });
      expect(await readFile(path.join(directory, "clip.webm"))).toEqual(video);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("resolves concurrent identical writes idempotently through the final-directory rename", async () => {
    const captureId = "999-223456-654322";
    const directory = evidenceDirectory(captureId);
    const video = Buffer.from("concurrent-one-shot-test-video");
    const payload = uploadPayload(captureId, video);
    await rm(directory, { recursive: true, force: true });

    try {
      const [first, second] = await Promise.all([
        handleEvidenceUpload(fakeLicense, payload),
        handleEvidenceUpload(fakeLicense, payload),
      ]);
      expect(first).toMatchObject({
        ok: true,
        data: { evidenceHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
      });
      expect(second).toEqual(first);
      expect(await readFile(path.join(directory, "clip.webm"))).toEqual(video);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads the isolation moment from the mimeType parameter and ignores anything else", () => {
    expect(evidenceScreenshotOffsetMs("video/webm;codecs=vp8;wails-iso=2750")).toBe(2750);
    expect(evidenceScreenshotOffsetMs("video/webm;wails-iso=30000")).toBe(30000);
    for (const value of [
      "video/webm",
      "video/webm;codecs=vp8",
      "video/webm;wails-iso=0",
      "video/webm;wails-iso=30001",
      "video/webm;wails-iso=-5",
      "video/webm;wails-iso=12.5",
      "video/webm;wails-iso=1234567",
      "video/webm;wails-iso=2750;codecs=vp8",
      "video/webm;wails-iso=2750 ",
      "video/webm;wails-iso=",
      undefined,
      42,
    ]) {
      expect(evidenceScreenshotOffsetMs(value)).toBe(0);
    }
  });

  it("takes the screenshot at the isolation moment and falls back to the first frame", async () => {
    const captureId = "999-223456-654330";
    const directory = evidenceDirectory(captureId);
    const video = Buffer.from("preroll-clip-bytes");
    await rm(directory, { recursive: true, force: true });
    const payload = { ...uploadPayload(captureId, video), mimeType: "video/webm;wails-iso=2750" };
    const seen: string[][] = [];
    const baseline = execFileMock.getMockImplementation()!;
    execFileMock.mockImplementation((...args: unknown[]) => {
      seen.push(args[1] as string[]);
      return baseline(...args);
    });

    try {
      expect(await handleEvidenceUpload(fakeLicense, payload)).toMatchObject({ ok: true });
      expect(seen).toHaveLength(1);
      const args = seen[0]!;
      expect(args.slice(args.indexOf("-i"), args.indexOf("-i") + 4)).toEqual([
        "-i", expect.stringContaining("clip.webm"), "-ss", "2.750",
      ]);
      expect(args[args.length - 1]).toContain("screenshot.webp");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    // An offset the clip cannot satisfy (no frame written) retries at the start instead of failing.
    const fallbackId = "999-223456-654331";
    const fallbackDirectory = evidenceDirectory(fallbackId);
    await rm(fallbackDirectory, { recursive: true, force: true });
    seen.length = 0;
    execFileMock.mockImplementation((...args: unknown[]) => {
      const commandArgs = args[1] as string[];
      seen.push(commandArgs);
      if (commandArgs.includes("-ss")) {
        (args[args.length - 1] as (error: Error | null, stdout?: string, stderr?: string) => void)(null, "", "");
        return;
      }
      return baseline(...args);
    });
    try {
      expect(await handleEvidenceUpload(
        fakeLicense,
        { ...uploadPayload(fallbackId, video), mimeType: "video/webm;wails-iso=9000" },
      )).toMatchObject({ ok: true });
      expect(seen.map((args) => args.includes("-ss"))).toEqual([true, false]);
      expect((await readFile(path.join(fallbackDirectory, "screenshot.webp"))).length).toBeGreaterThan(0);
    } finally {
      await rm(fallbackDirectory, { recursive: true, force: true });
    }
  });

  it("retires a permanently invalid WebM as an evidence conflict instead of retrying forever", async () => {
    const captureId = "999-223456-654329";
    const directory = evidenceDirectory(captureId);
    const video = Buffer.from("hash-correct-but-not-a-webm");
    await rm(directory, { recursive: true, force: true });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stderr = "[matroska,webm] EBML header parsing failed\nInvalid data found when processing input";
    const decodeError = Object.assign(new Error("ffmpeg exited with code 1"), {
      code: 1,
      stderr,
    });
    execFileMock.mockImplementationOnce((...args: unknown[]) => {
      const callback = args[args.length - 1] as (
        error: Error | null,
        stdout?: string,
        callbackStderr?: string
      ) => void;
      callback(decodeError, "", stderr);
    });

    try {
      expect(await handleEvidenceUpload(fakeLicense, uploadPayload(captureId, video)))
        .toEqual({ ok: false, error: "evidence_conflict" });
      await expect(readFile(path.join(directory, "clip.webm")))
        .rejects.toMatchObject({ code: "ENOENT" });
      expect(consoleWarn).toHaveBeenCalledWith(
        expect.stringContaining(`Rejected unprocessable evidence upload ${fakeLicense.id}:${captureId}`)
      );
    } finally {
      consoleError.mockRestore();
      consoleWarn.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("strictly rejects unknown fields, non-canonical bytes, hash mismatches, and oversized clips", async () => {
    const captureId = "999-223456-654323";
    const video = Buffer.from("strict-one-shot-video");
    const payload = uploadPayload(captureId, video);

    expect(await handleEvidenceUpload(fakeLicense, {
      ...payload,
      unexpected: true,
    })).toEqual({ ok: false, error: "invalid_body" });
    expect(await handleEvidenceUpload(fakeLicense, {
      ...uploadPayload(captureId, Buffer.from([1])),
      clipBase64: "AQ",
    })).toEqual({ ok: false, error: "invalid_body" });
    expect(await handleEvidenceUpload(fakeLicense, {
      ...payload,
      clipSha256: "0".repeat(64),
    })).toEqual({ ok: false, error: "evidence_hash_mismatch" });

    const oversized = Buffer.alloc(4 * 1024 * 1024 + 1, 0x61);
    expect(await handleEvidenceUpload(
      fakeLicense,
      uploadPayload(captureId, oversized)
    )).toEqual({ ok: false, error: "evidence_too_large" });
  });

  it("fails closed when gameplay proof is disabled", async () => {
    dbMock.license.findUnique.mockResolvedValue({ gameplayProofEnabled: false });
    const video = Buffer.from("disabled-one-shot-video");
    expect(await handleEvidenceUpload(
      fakeLicense,
      uploadPayload("999-223456-654324", video)
    )).toEqual({ ok: false, error: "gameplay_proof_disabled" });
  });
});

describe("handlePlayerScreenshot", () => {
  const livePlayer = {
    id: 7,
    license: "license:abc123",
    name: "TestPlayer",
    connectionEpoch: 3,
    resourceBootId: RESOURCE_BOOT_ID,
    ping: 25,
    health: 200,
    armor: 0,
    heading: 0,
    position: { x: 1, y: 2, z: 3 },
    status: "ON_FOOT",
  };
  const jpegBytes = (length: number) => {
    const bytes = Buffer.alloc(length, 0x41);
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    bytes[2] = 0xff;
    bytes[length - 2] = 0xff;
    bytes[length - 1] = 0xd9;
    return bytes;
  };
  const payload = (overrides: Record<string, unknown> = {}) => ({
    serverId: 7,
    connectionEpoch: 3,
    resourceBootId: RESOURCE_BOOT_ID,
    jpeg: jpegBytes(2_000).toString("base64"),
    ...overrides,
  });
  let chain: { set: ReturnType<typeof vi.fn>; hset: ReturnType<typeof vi.fn>; expire: ReturnType<typeof vi.fn>; exec: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    chain = {
      set: vi.fn().mockReturnThis(),
      hset: vi.fn().mockReturnThis(),
      expire: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([]),
    };
    redisMock.multi.mockReturnValue(chain);
    redisMock.get.mockResolvedValue(JSON.stringify([livePlayer]));
  });

  it("stores the picture for a listed connection and announces only its stamp", async () => {
    const before = Date.now();
    const result = await handlePlayerScreenshot(fakeLicense, payload());

    expect(result).toEqual({ ok: true });
    const stamp = {
      serverId: 7,
      connectionEpoch: 3,
      resourceBootId: RESOURCE_BOOT_ID,
      at: expect.any(Number),
      bytes: 2_000,
    };
    expect(chain.set).toHaveBeenCalledWith(
      screenshotImageKey("lic-1", stamp),
      expect.any(Buffer),
      "EX",
      SCREENSHOT_REDIS_TTL_SECONDS
    );
    const stored = chain.set.mock.calls[0]![1] as Buffer;
    expect(stored.equals(jpegBytes(2_000))).toBe(true);
    expect(chain.hset).toHaveBeenCalledWith(screenshotIndexKey("lic-1"), "7", expect.stringContaining('"serverId":7'));
    expect(chain.expire).toHaveBeenCalledWith(screenshotIndexKey("lic-1"), SCREENSHOT_REDIS_TTL_SECONDS);
    const [, , event] = publishLicenseEventMock.mock.calls.find((call) => call[1] === "player:screenshot")!;
    expect(event).toEqual({ stamp });
    expect(event.stamp.at).toBeGreaterThanOrEqual(before);
    expect(JSON.stringify(event)).not.toContain(payload().jpeg);
  });

  it("names the connection in the key, so a reused server id never reaches the earlier player's picture", () => {
    const first = screenshotImageKey("lic-1", { serverId: 7, connectionEpoch: 3, resourceBootId: RESOURCE_BOOT_ID });
    const second = screenshotImageKey("lic-1", { serverId: 7, connectionEpoch: 4, resourceBootId: RESOURCE_BOOT_ID });
    expect(first).not.toBe(second);
  });

  it.each([
    ["bytes that are not a JPEG", { jpeg: Buffer.alloc(2_000, 0x41).toString("base64") }, "invalid_image"],
    ["a JPEG that was cut short", { jpeg: jpegBytes(2_000).subarray(0, 1_000).toString("base64") }, "invalid_image"],
    ["a tiny blob", { jpeg: jpegBytes(40).toString("base64") }, "invalid_image"],
    ["an oversized picture", { jpeg: jpegBytes(SCREENSHOT_MAX_JPEG_BYTES + 3_000).toString("base64") }, "invalid_body"],
    ["text that is not base64", { jpeg: "not base64 at all!!" }, "invalid_body"],
    ["an unknown extra field", { extra: 1 }, "invalid_body"],
    ["a server id outside the FiveM range", { serverId: 70_000 }, "invalid_body"],
    ["a malformed boot id", { resourceBootId: "short" }, "invalid_body"],
  ])("rejects %s and stores nothing", async (_label, overrides, error) => {
    const result = await handlePlayerScreenshot(fakeLicense, payload(overrides));

    expect(result).toEqual({ ok: false, error });
    expect(redisMock.multi).not.toHaveBeenCalled();
    expect(publishLicenseEventMock).not.toHaveBeenCalled();
  });

  it.each([
    ["another epoch", { connectionEpoch: 4 }],
    ["another boot", { resourceBootId: "c".repeat(64) }],
    ["a player that is not listed", { serverId: 8 }],
  ])("drops a frame for %s", async (_label, overrides) => {
    const result = await handlePlayerScreenshot(fakeLicense, payload(overrides));

    expect(result).toEqual({ ok: false, error: "stale_player" });
    expect(redisMock.multi).not.toHaveBeenCalled();
  });

  it("drops a frame when no roster exists at all", async () => {
    redisMock.get.mockResolvedValue(null);

    expect(await handlePlayerScreenshot(fakeLicense, payload())).toEqual({ ok: false, error: "stale_player" });
    expect(redisMock.multi).not.toHaveBeenCalled();
  });

  it("forgets every stamp of a license when its socket goes away", async () => {
    await clearPlayerScreenshots("lic-1");

    expect(redisMock.del).toHaveBeenCalledWith(screenshotIndexKey("lic-1"));
  });
});
