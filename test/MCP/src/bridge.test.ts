import { describe, it, expect, afterEach } from "vitest";
import { BridgeSession } from "./session.js";
import { startBridge } from "./bridge.js";

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; });

const headers = (token = "secret") => ({
  "x-wails-bridge-token": token,
  "content-type": "application/json",
});

describe("bridge", () => {
  it("rejects a missing or wrong token", async () => {
    const bridge = await startBridge({ session: new BridgeSession(), token: "secret" });
    close = bridge.close;
    expect((await fetch(`http://127.0.0.1:${bridge.port}/commands`)).status).toBe(403);
    const wrong = await fetch(`http://127.0.0.1:${bridge.port}/commands`, {
      headers: { "x-wails-bridge-token": "nope" },
    });
    expect(wrong.status).toBe(403);
  });

  it("delivers a queued command and takes its result back", async () => {
    const session = new BridgeSession();
    const bridge = await startBridge({ session, token: "secret" });
    close = bridge.close;
    const pending = session.enqueue({ id: "c1", kind: "exec", body: "return 2" });
    const polled = await fetch(`http://127.0.0.1:${bridge.port}/commands`, { headers: headers() });
    expect(polled.status).toBe(200);
    expect(await polled.json()).toEqual({ id: "c1", kind: "exec", body: "return 2" });
    await fetch(`http://127.0.0.1:${bridge.port}/result`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ id: "c1", result: { ok: true, value: 2 } }),
    });
    await expect(pending).resolves.toEqual({ ok: true, value: 2 });
  });

  it("answers 204 when the poll finds nothing", async () => {
    const bridge = await startBridge({ session: new BridgeSession(), token: "secret", pollTimeoutMs: 10 });
    close = bridge.close;
    const polled = await fetch(`http://127.0.0.1:${bridge.port}/commands`, { headers: headers() });
    expect(polled.status).toBe(204);
  });

  it("records a hello and reports the client as connected", async () => {
    const session = new BridgeSession();
    const bridge = await startBridge({ session, token: "secret" });
    close = bridge.close;
    const response = await fetch(`http://127.0.0.1:${bridge.port}/hello`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ serverId: 7, endpoint: "127.0.0.1:30120" }),
    });
    expect(response.status).toBe(204);
    expect(session.connected).toBe(true);
    expect(session.client?.serverId).toBe(7);
  });

  it("refuses an unknown route and an oversized body", async () => {
    const bridge = await startBridge({ session: new BridgeSession(), token: "secret" });
    close = bridge.close;
    expect((await fetch(`http://127.0.0.1:${bridge.port}/nope`, { headers: headers() })).status).toBe(404);
    const huge = await fetch(`http://127.0.0.1:${bridge.port}/result`, {
      method: "POST",
      headers: headers(),
      body: "x".repeat(1024 * 1024 + 64),
    });
    expect(huge.status).toBe(413);
  });

  it("binds to loopback only", async () => {
    const bridge = await startBridge({ session: new BridgeSession(), token: "secret" });
    close = bridge.close;
    expect(bridge.address).toBe("127.0.0.1");
  });
});
