import { beforeEach, describe, expect, it, vi } from "vitest";

const { redisGetMock } = vi.hoisted(() => ({
  redisGetMock: vi.fn(),
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return { get: redisGetMock };
  }),
}));

import {
  matchesLivePlayerTarget,
  resolveLivePlayerTarget,
} from "./live-player-target.js";

const RESOURCE_BOOT_ID = "b".repeat(64);

describe("live downstream player identity", () => {
  beforeEach(() => {
    redisGetMock.mockReset();
  });

  it("resolves only the complete server-owned connection tuple", async () => {
    redisGetMock.mockResolvedValue(JSON.stringify([
      {
        id: 42,
        license: "license:current",
        connectionEpoch: 17,
        resourceBootId: RESOURCE_BOOT_ID,
        name: "Current Player",
        extraDisplayField: true,
      },
    ]));

    await expect(resolveLivePlayerTarget("license-1", 42)).resolves.toEqual({
      playerId: 42,
      playerLicense: "license:current",
      connectionEpoch: 17,
      resourceBootId: RESOURCE_BOOT_ID,
    });
  });

  it("fails closed for malformed snapshots and pre-epoch legacy entries", async () => {
    redisGetMock.mockResolvedValueOnce("{broken");
    await expect(resolveLivePlayerTarget("license-1", 42)).resolves.toBeNull();

    redisGetMock.mockResolvedValueOnce(JSON.stringify([
      { id: 42, license: "license:legacy" },
    ]));
    await expect(resolveLivePlayerTarget("license-1", 42)).resolves.toBeNull();
  });

  it("rejects zero-valued source ids and connection epochs to match the Lua target contract", async () => {
    redisGetMock.mockResolvedValueOnce(JSON.stringify([
      {
        id: 0,
        license: "license:zero-source",
        connectionEpoch: 1,
        resourceBootId: RESOURCE_BOOT_ID,
      },
    ]));
    await expect(resolveLivePlayerTarget("license-1", 0)).resolves.toBeNull();

    redisGetMock.mockResolvedValueOnce(JSON.stringify([
      {
        id: 42,
        license: "license:zero-epoch",
        connectionEpoch: 0,
        resourceBootId: RESOURCE_BOOT_ID,
      },
    ]));
    await expect(resolveLivePlayerTarget("license-1", 42)).resolves.toBeNull();
  });

  it("detects source-id reuse, identity changes, and reconnect epochs", () => {
    const current = {
      playerId: 42,
      playerLicense: "license:current",
      connectionEpoch: 17,
      resourceBootId: RESOURCE_BOOT_ID,
    };
    expect(matchesLivePlayerTarget(current, current)).toBe(true);
    expect(matchesLivePlayerTarget(current, { ...current, playerId: 43 })).toBe(false);
    expect(matchesLivePlayerTarget(current, {
      ...current,
      playerLicense: "license:other",
    })).toBe(false);
    expect(matchesLivePlayerTarget(current, {
      ...current,
      connectionEpoch: 18,
    })).toBe(false);
    expect(matchesLivePlayerTarget(current, {
      ...current,
      resourceBootId: "c".repeat(64),
    })).toBe(false);
  });
});
