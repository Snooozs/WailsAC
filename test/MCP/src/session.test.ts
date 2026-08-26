import { describe, it, expect } from "vitest";
import { BridgeSession } from "./session.js";

describe("BridgeSession", () => {
  it("hands a queued command to the next taker and resolves it on completion", async () => {
    const session = new BridgeSession();
    const pending = session.enqueue({ id: "c1", kind: "exec", body: "return 1" });
    const taken = await session.take(50);
    expect(taken).toEqual({ id: "c1", kind: "exec", body: "return 1" });
    expect(session.complete("c1", { ok: true, value: 1 })).toBe(true);
    await expect(pending).resolves.toEqual({ ok: true, value: 1 });
  });

  it("returns null when no command arrives before the poll timeout", async () => {
    const session = new BridgeSession();
    await expect(session.take(10)).resolves.toBeNull();
  });

  it("ignores a result for an unknown or already completed command", async () => {
    const session = new BridgeSession();
    expect(session.complete("nope", { ok: true, value: null })).toBe(false);
  });

  it("fails a queued command when the client never returns", async () => {
    const session = new BridgeSession({ commandTimeoutMs: 20 });
    await expect(session.enqueue({ id: "c2", kind: "exec", body: "return 1" }))
      .resolves.toEqual({ ok: false, error: "bridge_timeout" });
  });

  it("counts as connected only after a hello and forgets a stale one", () => {
    const session = new BridgeSession({ helloTimeoutMs: 20, now: () => 1000 });
    expect(session.connected).toBe(false);
    session.noteHello({ serverId: 3, endpoint: "127.0.0.1:30120", at: 1000 });
    expect(session.connected).toBe(true);
    const stale = new BridgeSession({ helloTimeoutMs: 20, now: () => 2000 });
    stale.noteHello({ serverId: 3, endpoint: "127.0.0.1:30120", at: 0 });
    expect(stale.connected).toBe(false);
  });
});
