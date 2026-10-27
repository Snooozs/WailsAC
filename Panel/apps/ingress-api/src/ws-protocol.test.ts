import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import {
  attachRawUpgradeErrorGuard,
  createIncumbentProbe,
  claimIngressUpgrade,
  createRequestResponse,
  createIngressWebSocketServer,
  INGRESS_EVIDENCE_FRAME_MAX_BYTES,
  INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES,
  INGRESS_INTEGRITY_FRAME_MAX_BYTES,
  INGRESS_ROUTINE_FRAME_MAX_BYTES,
  INGRESS_WS_MAX_PAYLOAD_BYTES,
  isIncomingMessageFrameSizeAllowed,
  isUpdateOnlyNotice,
  parseIncomingMessage,
  runUpgradeSafely,
  UPDATE_ONLY_NOTICE_CATEGORY,
  rejectIngressUpgrade,
  attachWebSocketErrorCleanup,
  closeSocketsForPanelUpdate,
  PANEL_UPDATE_CLOSE_CODE,
  PANEL_UPDATE_CLOSE_REASON,
  UPGRADE_REJECT_STATUS,
} from "./ws-protocol.js";

const REQUEST_ID = `${"a".repeat(24)}-1`;

describe("update-only session notice", () => {
  const notice = (entry: Record<string, unknown>, extra: Record<string, unknown>[] = []) => ({
    type: "logs" as const,
    payload: { logs: [entry, ...extra] },
  });
  const entry = { severity: "warning", category: UPDATE_ONLY_NOTICE_CATEGORY, message: "cannot write" };

  it("lets exactly one warning line of the update category through", () => {
    expect(isUpdateOnlyNotice(notice(entry))).toBe(true);
  });

  it("keeps every other message blocked on an update-only session", () => {
    expect(isUpdateOnlyNotice(notice({ ...entry, category: "Protection gate" }))).toBe(false);
    expect(isUpdateOnlyNotice(notice({ ...entry, severity: "info" }))).toBe(false);
    expect(isUpdateOnlyNotice(notice({ ...entry, severity: "critical" }))).toBe(false);
    expect(isUpdateOnlyNotice(notice(entry, [entry]))).toBe(false);
    expect(isUpdateOnlyNotice({ type: "logs", payload: { logs: [] } })).toBe(false);
    expect(isUpdateOnlyNotice({ type: "logs", payload: null })).toBe(false);
    expect(isUpdateOnlyNotice({ type: "logs", payload: { logs: ["text"] } })).toBe(false);
    expect(isUpdateOnlyNotice({ type: "devLogs", payload: { logs: [entry] } })).toBe(false);
    expect(isUpdateOnlyNotice({ type: "heartbeat", payload: {} })).toBe(false);
  });
});

describe("ingress WebSocket protocol shell", () => {
  it("destroys upgrade sockets for every unowned path", () => {
    const socket = { destroyed: false, destroy: vi.fn(), write: vi.fn() };
    expect(claimIngressUpgrade(socket, "/other")).toBeNull();
    expect(socket.destroy).toHaveBeenCalledTimes(1);

    socket.destroy.mockClear();
    expect(claimIngressUpgrade(socket, "/ws?sessionToken=test")).toBeNull();
    expect(socket.destroy).toHaveBeenCalledTimes(1);

    socket.destroy.mockClear();
    expect(claimIngressUpgrade(socket, "/ws")?.pathname).toBe("/ws");
    expect(socket.destroy).not.toHaveBeenCalled();
  });

  it("answers a refused upgrade with a real status instead of closing mute", () => {
    // A mute close is rendered as a bare 502 by Caddy/Cloudflare, which the resource cannot tell
    // apart from the license server being down. Every refusal must carry its own reason.
    const socket = { destroyed: false, destroy: vi.fn(), write: vi.fn() };
    rejectIngressUpgrade(socket, "concurrent_boot_active", 15);
    const written = socket.write.mock.calls[0]![0] as string;
    expect(written.startsWith("HTTP/1.1 409 Conflict\r\n")).toBe(true);
    expect(written).toContain("X-Wails-Upgrade-Rejected: concurrent_boot_active");
    expect(written).toContain("Retry-After: 15");
    expect(written.endsWith('{"error":"concurrent_boot_active"}')).toBe(true);
    expect(written).toContain("\r\n\r\n");
    expect(socket.destroy).toHaveBeenCalledTimes(1);
  });

  it("refuses an unowned path with 404 and never writes to an already destroyed socket", () => {
    const rejected = { destroyed: false, destroy: vi.fn(), write: vi.fn() };
    claimIngressUpgrade(rejected, "/other");
    expect(rejected.write.mock.calls[0]![0] as string).toContain(
      `HTTP/1.1 ${UPGRADE_REJECT_STATUS.invalid_upgrade_target} Not Found`
    );

    const gone = { destroyed: true, destroy: vi.fn(), write: vi.fn() };
    rejectIngressUpgrade(gone, "upgrade_failed");
    expect(gone.write).not.toHaveBeenCalled();
    expect(gone.destroy).not.toHaveBeenCalled();
  });

  it("guards raw socket errors during async authorization and releases on ownership transfer", () => {
    const emitter = new EventEmitter();
    const socket = Object.assign(emitter, {
      destroyed: false,
      destroy: vi.fn(function destroy(this: { destroyed: boolean }) {
        this.destroyed = true;
      }),
    });
    const onError = vi.fn();
    const release = attachRawUpgradeErrorGuard(socket as never, onError);
    expect(emitter.listenerCount("error")).toBe(1);

    const rawError = new Error("raw socket reset");
    emitter.emit("error", rawError);
    expect(onError).toHaveBeenCalledWith(rawError);
    expect(socket.destroy).toHaveBeenCalledTimes(1);
    expect(emitter.listenerCount("error")).toBe(0);

    const secondEmitter = new EventEmitter();
    const secondSocket = Object.assign(secondEmitter, {
      destroyed: false,
      destroy: vi.fn(),
    });
    const transfer = attachRawUpgradeErrorGuard(secondSocket as never);
    expect(secondEmitter.listenerCount("error")).toBe(1);
    transfer();
    expect(secondEmitter.listenerCount("error")).toBe(0);
    release(); // idempotent
  });

  it.each([
    "null",
    "[]",
    "42",
    "\"heartbeat\"",
  ])("rejects a non-object JSON envelope: %s", (raw) => {
    expect(parseIncomingMessage(raw)).toEqual({
      ok: false,
      error: "invalid_message_envelope",
    });
  });

  it("validates type, requestId, payload presence, and unknown envelope keys", () => {
    expect(parseIncomingMessage("{}")).toEqual({
      ok: false,
      error: "invalid_message_type",
    });
    expect(parseIncomingMessage(JSON.stringify({
      type: "not-real",
      requestId: REQUEST_ID,
      payload: {},
    }))).toEqual({ ok: false, error: "invalid_message_type" });
    expect(parseIncomingMessage(JSON.stringify({
      type: "heartbeat",
      requestId: "short",
      payload: {},
    }))).toEqual({ ok: false, error: "invalid_request_id" });
    expect(parseIncomingMessage(JSON.stringify({
      type: "heartbeat",
      requestId: REQUEST_ID,
    }))).toEqual({ ok: false, error: "invalid_message_envelope" });
    expect(parseIncomingMessage(JSON.stringify({
      type: "getPolicy",
      requestId: REQUEST_ID,
      payload: {},
    }))).toEqual({ ok: false, error: "invalid_message_envelope" });
    expect(parseIncomingMessage(JSON.stringify({
      type: "heartbeat",
      requestId: REQUEST_ID,
      payload: {},
      smuggled: true,
    }))).toEqual({ ok: false, error: "invalid_message_envelope" });
  });

  it("accepts a canonical message", () => {
    expect(parseIncomingMessage(JSON.stringify({
      type: "heartbeat",
      requestId: REQUEST_ID,
      payload: { isOnline: true },
    }))).toEqual({
      ok: true,
      message: {
        type: "heartbeat",
        requestId: REQUEST_ID,
        payload: { isOnline: true },
      },
    });

    const unbanPayload = { banId: "123e4567-e89b-42d3-a456-426614174000" };
    expect(parseIncomingMessage(JSON.stringify({
      type: "unban",
      requestId: REQUEST_ID,
      payload: unbanPayload,
    }))).toEqual({
      ok: true,
      message: {
        type: "unban",
        requestId: REQUEST_ID,
        payload: unbanPayload,
      },
    });
  });

  it("requires a request id for the confirmed one-shot evidence message", () => {
    const payload = { captureId: "1-2-3" };
    expect(parseIncomingMessage(JSON.stringify({
      type: "evidenceUpload",
      requestId: REQUEST_ID,
      payload,
    }))).toEqual({
      ok: true,
      message: { type: "evidenceUpload", requestId: REQUEST_ID, payload },
    });
    expect(parseIncomingMessage(JSON.stringify({
      type: "evidenceUpload",
      payload,
    }))).toEqual({ ok: false, error: "invalid_request_id" });

    // Legacy start/chunk frames remain deliberately fire-and-forget during rolling upgrades.
    expect(parseIncomingMessage(JSON.stringify({
      type: "evidenceChunk",
      payload,
    }))).toEqual({
      ok: true,
      message: { type: "evidenceChunk", payload },
    });
  });

  it("only creates ACK/error envelopes for messages carrying a request id", () => {
    const fireAndForget = {
      type: "evidenceChunk" as const,
      payload: {},
    };
    expect(createRequestResponse(fireAndForget, { ok: true })).toBeNull();
    expect(createRequestResponse(fireAndForget, {
      ok: false,
      error: "invalid_capture_state",
    })).toBeNull();

    const confirmed = {
      type: "evidenceUpload" as const,
      requestId: REQUEST_ID,
      payload: {},
    };
    expect(createRequestResponse(confirmed, {
      ok: true,
      data: { evidenceHash: "a".repeat(64) },
    })).toEqual({
      type: "evidenceUpload:ack",
      requestId: REQUEST_ID,
      data: { evidenceHash: "a".repeat(64) },
    });
    expect(createRequestResponse(confirmed, {
      ok: false,
      error: "invalid_body",
    })).toEqual({
      type: "error",
      error: "invalid_body",
      for: "evidenceUpload",
      requestId: REQUEST_ID,
    });
  });

  it("keeps the temporary legacy integrity and one-shot evidence frame ceilings isolated", () => {
    const routine = {
      type: "heartbeat" as const,
      payload: {},
    };
    const integrity = {
      type: "reportIntegrity" as const,
      payload: {},
    };
    const evidence = {
      type: "evidenceChunk" as const,
      payload: {},
    };
    const evidenceUpload = {
      type: "evidenceUpload" as const,
      payload: {},
    };

    expect(isIncomingMessageFrameSizeAllowed(
      routine,
      INGRESS_ROUTINE_FRAME_MAX_BYTES
    )).toBe(true);
    expect(isIncomingMessageFrameSizeAllowed(
      routine,
      INGRESS_ROUTINE_FRAME_MAX_BYTES + 1
    )).toBe(false);
    expect(isIncomingMessageFrameSizeAllowed(
      integrity,
      INGRESS_INTEGRITY_FRAME_MAX_BYTES
    )).toBe(true);
    expect(isIncomingMessageFrameSizeAllowed(
      integrity,
      INGRESS_INTEGRITY_FRAME_MAX_BYTES + 1
    )).toBe(false);
    expect(isIncomingMessageFrameSizeAllowed(
      evidence,
      INGRESS_EVIDENCE_FRAME_MAX_BYTES + 1
    )).toBe(false);
    expect(isIncomingMessageFrameSizeAllowed(
      evidenceUpload,
      INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES
    )).toBe(true);
    expect(isIncomingMessageFrameSizeAllowed(
      evidenceUpload,
      INGRESS_EVIDENCE_UPLOAD_FRAME_MAX_BYTES + 1
    )).toBe(false);
  });

  it.each(["redis unavailable", "database unavailable"])(
    "destroys the upgrade socket when %s rejects",
    async (reason) => {
      const socket = {
        destroyed: false,
        destroy: vi.fn(function destroy(this: { destroyed: boolean }) {
          this.destroyed = true;
        }),
      };
      const onError = vi.fn();
      await runUpgradeSafely(
        socket as never,
        async () => {
          throw new Error(reason);
        },
        onError
      );
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: reason }));
      expect(socket.destroy).toHaveBeenCalledTimes(1);
      expect(socket.destroyed).toBe(true);
    }
  );

  it("handles an open WebSocket error through centralized close cleanup", () => {
    const emitter = new EventEmitter();
    const ws = {
      readyState: WebSocket.OPEN,
      on: emitter.on.bind(emitter),
      close: vi.fn(),
      terminate: vi.fn(),
    };
    const onError = vi.fn();
    attachWebSocketErrorCleanup(ws as never, onError);

    const transportError = new Error("frame too large");
    emitter.emit("error", transportError);
    expect(onError).toHaveBeenCalledWith(transportError);
    expect(ws.close).toHaveBeenCalledWith(1011, "transport_error");
    expect(ws.terminate).not.toHaveBeenCalled();
  });

  it("rejects an oversized frame before application JSON parsing", async () => {
    const httpServer: Server = createServer();
    const wss = createIngressWebSocketServer();
    wss.on("connection", (ws) => {
      attachWebSocketErrorCleanup(ws, () => {});
    });
    httpServer.on("upgrade", (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const address = httpServer.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    client.on("error", () => {});
    const closeCode = new Promise<number>((resolve) => {
      client.on("close", (code) => resolve(code));
    });
    await new Promise<void>((resolve) => client.on("open", () => resolve()));
    client.send(Buffer.alloc(INGRESS_WS_MAX_PAYLOAD_BYTES + 1));

    await expect(closeCode).resolves.toBe(1009);
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
    });
  }, 10_000);

  it("tells every open FXServer socket about a panel update with 1012", async () => {
    const httpServer: Server = createServer();
    const wss = createIngressWebSocketServer();
    httpServer.on("upgrade", (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        attachWebSocketErrorCleanup(ws, () => {});
        wss.emit("connection", ws, req);
      });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const address = httpServer.address();
    if (!address || typeof address === "string") throw new Error("missing_test_address");

    const clients = [0, 1].map(() => new WebSocket(`ws://127.0.0.1:${address.port}`));
    const closes = clients.map((client) => new Promise<[number, string]>((resolve) => {
      client.on("error", () => {});
      client.on("close", (code, reason) => resolve([code, reason.toString()]));
    }));
    await Promise.all(clients.map((client) => new Promise<void>((resolve) => client.on("open", () => resolve()))));
    await vi.waitFor(() => expect(wss.clients.size).toBe(2));

    expect(closeSocketsForPanelUpdate(wss)).toBe(2);
    for (const close of closes) {
      await expect(close).resolves.toEqual([PANEL_UPDATE_CLOSE_CODE, PANEL_UPDATE_CLOSE_REASON]);
    }
    expect(PANEL_UPDATE_CLOSE_CODE).toBe(1012);
    expect(closeSocketsForPanelUpdate(wss)).toBe(0);

    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve, reject) => {
      httpServer.close((error) => (error ? reject(error) : resolve()));
    });
  }, 10_000);
});

describe("createIncumbentProbe", () => {
  type FakeSocket = {
    readyState: number;
    pings: number;
    terminated: boolean;
    handlers: Array<() => void>;
    ping(): void;
    terminate(): void;
    once(event: string, handler: () => void): void;
    off(event: string, handler: () => void): void;
    pong(): void;
  };

  function fakeSocket(readyState = 1): FakeSocket {
    return {
      readyState,
      pings: 0,
      terminated: false,
      handlers: [],
      ping() {
        this.pings += 1;
      },
      terminate() {
        this.terminated = true;
      },
      once(event, handler) {
        if (event === "pong") this.handlers.push(handler);
      },
      off(event, handler) {
        if (event !== "pong") return;
        this.handlers = this.handlers.filter((entry) => entry !== handler);
      },
      pong() {
        for (const handler of [...this.handlers]) handler();
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("terminates a silent incumbent and clears the retry for the same request", async () => {
    const socket = fakeSocket();
    const probe = createIncumbentProbe(() => socket as never, 2_000);

    const result = probe("license-a");
    expect(socket.pings).toBe(1);
    expect(socket.terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toBe(true);
    expect(socket.terminated).toBe(true);
  });

  it("keeps a live incumbent, so a genuine second boot is still refused", async () => {
    const socket = fakeSocket();
    const probe = createIncumbentProbe(() => socket as never, 2_000);

    const result = probe("license-a");
    socket.pong();

    expect(await result).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(socket.terminated).toBe(false);
  });

  it("joins a probe already running for the same license", async () => {
    const socket = fakeSocket();
    const probe = createIncumbentProbe(() => socket as never, 2_000);

    const first = probe("license-a");
    const second = probe("license-a");

    expect(second).toBe(first);
    expect(socket.pings).toBe(1);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toBe(true);
  });

  it("leaves a socket that was superseded while the probe was in flight", async () => {
    const incumbent = fakeSocket();
    const replacement = fakeSocket();
    let current: FakeSocket = incumbent;
    const probe = createIncumbentProbe(() => current as never, 2_000);

    const result = probe("license-a");
    current = replacement;
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await result).toBe(true);
    expect(incumbent.terminated).toBe(false);
    expect(replacement.terminated).toBe(false);
  });

  it("reports nothing to reclaim when the incumbent is not held by this instance", async () => {
    const probe = createIncumbentProbe(() => undefined, 2_000);
    expect(await probe("license-a")).toBe(false);
  });

  it("reports nothing to reclaim for a socket that is not open", async () => {
    const socket = fakeSocket(3);
    const probe = createIncumbentProbe(() => socket as never, 2_000);

    expect(await probe("license-a")).toBe(false);
    expect(socket.pings).toBe(0);
    expect(socket.terminated).toBe(false);
  });

  it("allows a later probe once the previous one settled", async () => {
    const socket = fakeSocket();
    const probe = createIncumbentProbe(() => socket as never, 2_000);

    const first = probe("license-a");
    socket.pong();
    expect(await first).toBe(false);

    const second = probe("license-a");
    expect(second).not.toBe(first);
    expect(socket.pings).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await second).toBe(true);
  });
});
