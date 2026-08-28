import { describe, expect, it } from "vitest";

import {
  consumeBoundedKeyedFixedWindow,
  consumeFixedWindowToken,
  createBoundedKeyedFixedWindow,
  createPendingWorkBudget,
  createFixedWindowTokenBucket,
  releasePendingWork,
  reservePendingWork,
} from "./rate-limit.js";
import { MESSAGE_WORK_RATE_LIMITS } from "./work-rate-limits.js";

describe("fixed-window ingress rate buckets", () => {
  it("refills both routine and evidence buckets after the wall clock moves backwards", () => {
    const routine = createFixedWindowTokenBucket(1, 10_000);
    const evidence = createFixedWindowTokenBucket(1, 10_000);

    expect(consumeFixedWindowToken(routine, 1, 10_000, 10_000)).toBe(true);
    expect(consumeFixedWindowToken(evidence, 1, 10_000, 10_000)).toBe(true);
    expect(consumeFixedWindowToken(routine, 1, 10_000, 10_001)).toBe(false);
    expect(consumeFixedWindowToken(evidence, 1, 10_000, 10_001)).toBe(false);

    expect(consumeFixedWindowToken(routine, 1, 10_000, 9_000)).toBe(true);
    expect(consumeFixedWindowToken(evidence, 1, 10_000, 9_000)).toBe(true);
    expect(routine.lastRefillAt).toBe(9_000);
    expect(evidence.lastRefillAt).toBe(9_000);
  });

  it("bounds pre-auth identity storage and does not evict active windows", () => {
    const limiter = createBoundedKeyedFixedWindow(1, 10_000, 2);

    expect(consumeBoundedKeyedFixedWindow(limiter, "ip-1", 1_000)).toBe(true);
    expect(consumeBoundedKeyedFixedWindow(limiter, "ip-2", 1_000)).toBe(true);
    expect(consumeBoundedKeyedFixedWindow(limiter, "ip-3", 1_001)).toBe(false);
    expect(limiter.entries.has("ip-1")).toBe(true);
    expect(limiter.entries.has("ip-2")).toBe(true);

    expect(consumeBoundedKeyedFixedWindow(limiter, "ip-3", 11_001)).toBe(true);
    expect(limiter.entries.size).toBe(1);
  });

  it("bounds queued work by both item count and retained bytes", () => {
    const budget = createPendingWorkBudget(2, 100);
    expect(reservePendingWork(budget, 60)).toBe(true);
    expect(reservePendingWork(budget, 41)).toBe(false);
    expect(reservePendingWork(budget, 40)).toBe(true);
    expect(reservePendingWork(budget, 0)).toBe(false);

    releasePendingWork(budget, 60);
    expect(reservePendingWork(budget, 60)).toBe(true);
    expect(budget).toMatchObject({ items: 2, bytes: 100 });
  });

  it("gives bodyless and hash/bundle work independent finite budgets", () => {
    // These must stay above the resource's own worst case, not at its nominal cadence. The
    // resource refreshes bans every 10s (6/min) behind a 5s floor shared by every caller, so its
    // ceiling is 12/min plus a forced boot/unban refresh; heartbeats are 4/min plus recovery
    // attempts. At 8 and 6 a single ban - which puts the resource into offline reconciliation -
    // exceeded both budgets and got the socket closed as message_work_rate_exceeded.
    expect(MESSAGE_WORK_RATE_LIMITS).toMatchObject({
      heartbeat: { capacity: 10, windowMs: 60_000 },
      unban: { capacity: 20, windowMs: 60_000 },
      getBans: { capacity: 16, windowMs: 60_000 },
      getPolicy: { capacity: 6, windowMs: 60_000 },
      getUpdate: { capacity: 2, windowMs: 60_000 },
      reportIntegrity: { capacity: 2, windowMs: 60_000 },
      evidenceUpload: { capacity: 240, windowMs: 60_000 },
    });
    for (const limit of Object.values(MESSAGE_WORK_RATE_LIMITS)) {
      expect(limit.capacity).toBeGreaterThan(0);
      expect(limit.windowMs).toBeGreaterThan(0);
    }
  });
});
