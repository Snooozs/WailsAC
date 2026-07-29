export type FixedWindowTokenBucket = {
  tokens: number;
  lastRefillAt: number;
};

export type BoundedKeyedFixedWindow = {
  readonly capacity: number;
  readonly windowMs: number;
  readonly maxKeys: number;
  readonly entries: Map<string, { tokens: number; lastRefillAt: number }>;
};

export type PendingWorkBudget = {
  readonly maxItems: number;
  readonly maxBytes: number;
  items: number;
  bytes: number;
};

export function createFixedWindowTokenBucket(
  capacity: number,
  now: number
): FixedWindowTokenBucket {
  return { tokens: capacity, lastRefillAt: now };
}

/**
 * Consumes one token from a fixed-window bucket. `Date.now()` can move backwards after an NTP or
 * host-clock correction; treating negative elapsed time as a fresh window prevents the bucket
 * from remaining empty until wall time catches up to its old timestamp.
 */
export function consumeFixedWindowToken(
  bucket: FixedWindowTokenBucket,
  capacity: number,
  windowMs: number,
  now: number
): boolean {
  const elapsed = now - bucket.lastRefillAt;
  if (elapsed < 0 || elapsed >= windowMs) {
    bucket.tokens = capacity;
    bucket.lastRefillAt = now;
  }
  if (bucket.tokens <= 0) return false;
  bucket.tokens -= 1;
  return true;
}

export function createBoundedKeyedFixedWindow(
  capacity: number,
  windowMs: number,
  maxKeys: number
): BoundedKeyedFixedWindow {
  if (
    !Number.isSafeInteger(capacity)
    || capacity < 1
    || !Number.isSafeInteger(windowMs)
    || windowMs < 1
    || !Number.isSafeInteger(maxKeys)
    || maxKeys < 1
  ) {
    throw new TypeError("invalid_rate_limit_configuration");
  }
  return { capacity, windowMs, maxKeys, entries: new Map() };
}

/**
 * Bounded per-key limiter for unauthenticated socket upgrades. New identities are rejected once
 * all slots contain active windows; evicting a live entry would let an attacker rotate source
 * addresses to continuously reset its own budget.
 */
export function consumeBoundedKeyedFixedWindow(
  limiter: BoundedKeyedFixedWindow,
  key: string,
  now: number
): boolean {
  let entry = limiter.entries.get(key);
  if (!entry) {
    for (const [candidateKey, candidate] of limiter.entries) {
      const elapsed = now - candidate.lastRefillAt;
      if (elapsed < 0 || elapsed >= limiter.windowMs) {
        limiter.entries.delete(candidateKey);
      }
    }
    if (limiter.entries.size >= limiter.maxKeys) return false;
    entry = { tokens: limiter.capacity, lastRefillAt: now };
    limiter.entries.set(key, entry);
  }

  return consumeFixedWindowToken(
    entry,
    limiter.capacity,
    limiter.windowMs,
    now
  );
}

export function createPendingWorkBudget(
  maxItems: number,
  maxBytes: number
): PendingWorkBudget {
  if (
    !Number.isSafeInteger(maxItems)
    || maxItems < 1
    || !Number.isSafeInteger(maxBytes)
    || maxBytes < 1
  ) {
    throw new TypeError("invalid_pending_work_budget");
  }
  return { maxItems, maxBytes, items: 0, bytes: 0 };
}

export function reservePendingWork(
  budget: PendingWorkBudget,
  bytes: number
): boolean {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return false;
  if (budget.items >= budget.maxItems || budget.bytes + bytes > budget.maxBytes) {
    return false;
  }
  budget.items += 1;
  budget.bytes += bytes;
  return true;
}

export function releasePendingWork(
  budget: PendingWorkBudget,
  bytes: number
): void {
  budget.items = Math.max(0, budget.items - 1);
  budget.bytes = Math.max(0, budget.bytes - Math.max(0, bytes));
}
