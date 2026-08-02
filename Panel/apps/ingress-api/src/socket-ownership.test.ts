import { describe, expect, it, vi } from "vitest";
import {
  ingressSocketOwnerKey,
  ingressSocketOwnerTakeoverChannel,
} from "@wails/types";
import {
  acquireSocketOwnership,
  enforceSocketOwnership,
  publishIfSocketOwnerCurrent,
  releaseSocketOwnership,
  renewSocketOwnership,
  ingressSocketBootKey,
  socketOwnershipMatchesTarget,
} from "./socket-ownership.js";

class FakeOwnershipRedis {
  readonly values = new Map<string, string>();
  readonly generations = new Map<string, number>();
  readonly publications: Array<{ channel: string; message: string }> = [];
  requiredPublishSubscribers = 1;
  failGet: Error | null = null;

  async get(key: string): Promise<string | null> {
    if (this.failGet) throw this.failGet;
    return this.values.get(key) ?? null;
  }

  async eval(
    script: string,
    keyCount: number,
    ...args: Array<string | number>
  ): Promise<unknown> {
    const strings = args.map(String);
    if (keyCount === 3 && script.includes('redis.call("INCR"')) {
      const [leaseKey, generationKey, bootKey, bootId, ownerToken, , takeoverChannel] = strings;
      const current = this.values.get(leaseKey!);
      if (current && this.values.get(bootKey!) !== bootId) return null;
      const generation = (this.generations.get(generationKey!) ?? 0) + 1;
      this.generations.set(generationKey!, generation);
      const owner = `${generation}:${ownerToken}`;
      this.values.set(leaseKey!, owner);
      this.values.set(bootKey!, bootId!);
      this.publications.push({ channel: takeoverChannel!, message: owner });
      return owner;
    }
    if (keyCount === 2 && script.includes('redis.call("PEXPIRE"')) {
      const [leaseKey, bootKey, expected, bootId] = strings;
      return this.values.get(leaseKey!) === expected
        && this.values.get(bootKey!) === bootId ? 1 : 0;
    }
    if (keyCount === 2 && script.includes('redis.call("DEL"')) {
      const [leaseKey, bootKey, expected, bootId] = strings;
      if (this.values.get(leaseKey!) !== expected || this.values.get(bootKey!) !== bootId) return 0;
      this.values.delete(leaseKey!);
      this.values.delete(bootKey!);
      return 1;
    }
    if (keyCount === 1 && script.includes('redis.call("PUBLISH"')) {
      const [leaseKey, expected, channel, message] = strings;
      if (this.values.get(leaseKey!) !== expected) return 0;
      this.publications.push({ channel: channel!, message: message! });
      return this.requiredPublishSubscribers;
    }
    throw new Error("unsupported_script");
  }
}

const LICENSE_ID = "license-1";
const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);
const BOOT_A = "c".repeat(64);
const BOOT_B = "d".repeat(64);

describe("cross-replica socket ownership", () => {
  it("atomically fences A when B takes over with a newer generation", async () => {
    const redis = new FakeOwnershipRedis();
    const ownerA = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_A);
    const ownerB = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_B);

    expect(ownerA).toMatchObject({ generation: "1", ownerToken: TOKEN_A });
    expect(ownerB).toMatchObject({ generation: "2", ownerToken: TOKEN_B });
    expect(redis.publications).toEqual([
      {
        channel: ingressSocketOwnerTakeoverChannel(LICENSE_ID),
        message: ownerA.value,
      },
      {
        channel: ingressSocketOwnerTakeoverChannel(LICENSE_ID),
        message: ownerB.value,
      },
    ]);
    expect(await enforceSocketOwnership(redis as never, ownerA, vi.fn())).toBe(false);
    expect(await enforceSocketOwnership(redis as never, ownerB, vi.fn())).toBe(true);
    expect(socketOwnershipMatchesTarget(ownerA, ownerB)).toBe(false);
    expect(socketOwnershipMatchesTarget(ownerB, ownerB)).toBe(true);
  });

  it("rejects takeover from another resource boot until the active lease is released", async () => {
    const redis = new FakeOwnershipRedis();
    const ownerA = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_A);
    await expect(
      acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_B, TOKEN_B)
    ).rejects.toThrow("concurrent_boot_active");
    expect(redis.values.get(ingressSocketOwnerKey(LICENSE_ID))).toBe(ownerA.value);
    expect(redis.values.get(ingressSocketBootKey(LICENSE_ID))).toBe(BOOT_A);
    expect(await releaseSocketOwnership(redis as never, ownerA)).toBe(true);
    await expect(
      acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_B, TOKEN_B)
    ).resolves.toMatchObject({ bootId: BOOT_B });
  });

  it("uses the lease key rather than stale Pub/Sub ordering as ownership truth", async () => {
    const redis = new FakeOwnershipRedis();
    const ownerA = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_A);
    const ownerB = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_B);
    const closeA = vi.fn();
    const closeB = vi.fn();

    // A's earlier takeover publication may be delivered after B's command reply installed B.
    // Reconciliation must keep B and fence A regardless of that notification ordering.
    expect(await enforceSocketOwnership(redis as never, ownerB, closeB)).toBe(true);
    expect(closeB).not.toHaveBeenCalled();
    expect(await enforceSocketOwnership(redis as never, ownerA, closeA)).toBe(false);
    expect(closeA).toHaveBeenCalledWith("owner_mismatch");
  });

  it("does not let stale renew or cleanup overwrite/delete the new owner", async () => {
    const redis = new FakeOwnershipRedis();
    const ownerA = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_A);
    const ownerB = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_B);

    expect(await renewSocketOwnership(redis as never, ownerA)).toBe(false);
    expect(await releaseSocketOwnership(redis as never, ownerA)).toBe(false);
    expect(redis.values.get(ingressSocketOwnerKey(LICENSE_ID))).toBe(ownerB.value);
    expect(await renewSocketOwnership(redis as never, ownerB)).toBe(true);
    expect(await releaseSocketOwnership(redis as never, ownerB)).toBe(true);
    expect(redis.values.has(ingressSocketOwnerKey(LICENSE_ID))).toBe(false);
  });

  it("atomically prevents stale owners from publishing delivery ACKs", async () => {
    const redis = new FakeOwnershipRedis();
    const ownerA = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_A);
    const ownerB = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_B);
    redis.publications.length = 0;

    expect(await publishIfSocketOwnerCurrent(
      redis as never,
      ownerA,
      "wails:downstream:ack:test",
      "stale-ack"
    )).toBe(0);
    expect(redis.publications).toEqual([]);

    redis.requiredPublishSubscribers = 2;
    expect(await publishIfSocketOwnerCurrent(
      redis as never,
      ownerB,
      "wails:downstream:ack:test",
      "current-ack"
    )).toBe(2);
    expect(redis.publications).toEqual([{
      channel: "wails:downstream:ack:test",
      message: "current-ack",
    }]);
  });

  it("fails closed on lease expiry and Redis verification errors", async () => {
    const redis = new FakeOwnershipRedis();
    const owner = await acquireSocketOwnership(redis as never, LICENSE_ID, BOOT_A, TOKEN_A);
    const onLost = vi.fn();

    redis.values.delete(ingressSocketOwnerKey(LICENSE_ID));
    expect(await enforceSocketOwnership(redis as never, owner, onLost)).toBe(false);
    expect(onLost).toHaveBeenCalledWith("owner_mismatch");

    onLost.mockClear();
    redis.failGet = new Error("redis unavailable");
    expect(await enforceSocketOwnership(redis as never, owner, onLost)).toBe(false);
    expect(onLost).toHaveBeenCalledWith(redis.failGet);
  });
});
