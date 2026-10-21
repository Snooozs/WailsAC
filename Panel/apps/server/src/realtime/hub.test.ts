import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { Duplex } from "node:stream";

const { redisMock, getRealtimeLicenseAccessMock } = vi.hoisted(() => ({
  redisMock: {
    publish: vi.fn(),
    eval: vi.fn(),
    subscribe: vi.fn().mockResolvedValue(1),
    psubscribe: vi.fn().mockResolvedValue(1),
    on: vi.fn(),
  },
  getRealtimeLicenseAccessMock: vi.fn(),
}));

vi.mock("ioredis", () => ({
  default: vi.fn(function RedisMock() {
    return redisMock;
  }),
}));
vi.mock("../auth.js", () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock("../lib/discord-webhooks.js", () => ({ observeLicenseDiscordEvent: vi.fn() }));
vi.mock("../lib/license-access.js", () => ({
  getRealtimeLicenseAccess: getRealtimeLicenseAccessMock,
}));

import {
  DOWNSTREAM_ACK_TIMEOUT_MS,
  acceptDownstreamDeliveryAck,
  attachRealtimeRawSocketErrorGuard,
  canReceiveRealtimeEvent,
  isUnobservedLiveRoster,
  parseRealtimeEnvelope,
  publishDownstreamEventRequired,
  publishDownstreamWakeupRequired,
  redactForNonAdmin,
  resolveRealtimeViewerAccess,
  runRealtimeUpgradeSafely,
} from "./hub.js";
import { isTrustedWebOrigin } from "../lib/trusted-origins.js";
import { observeLicenseDiscordEvent } from "../lib/discord-webhooks.js";

const redisMessageHandler = redisMock.on.mock.calls.find(([event]) => event === "pmessage")?.[1] as
  | ((pattern: string, channel: string, message: string) => void)
  | undefined;

describe("required downstream publishing", () => {
  const ownerGeneration = "7";
  const ownerToken = "a".repeat(64);
  const ownerValue = `${ownerGeneration}:${ownerToken}`;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    redisMock.subscribe.mockResolvedValue(1);
    redisMock.psubscribe.mockResolvedValue(1);
    redisMock.eval.mockResolvedValue([2, ownerValue]);
  });

  it("reports a publish with no ingress subscriber as undelivered", async () => {
    redisMock.eval.mockResolvedValue([0, ownerValue]);
    await expect(
      publishDownstreamEventRequired("license-1", {
        type: "console:execute",
        command: "status",
      })
    ).rejects.toThrow("no_downstream_subscriber:license-1");
  });

  it("allows live kicks only on the required acknowledgement path", async () => {
    redisMock.eval.mockResolvedValue([0, ownerValue]);
    await expect(
      publishDownstreamEventRequired("license-1", {
        type: "player:kick",
        serverId: 42,
      })
    ).rejects.toThrow("no_downstream_subscriber:license-1");
  });

  it("allows private player messages only on the required acknowledgement path", async () => {
    redisMock.eval.mockResolvedValue([0, ownerValue]);
    await expect(
      publishDownstreamEventRequired("license-1", {
        type: "player:message",
        serverId: 42,
        sender: "member",
        message: "Hello",
      })
    ).rejects.toThrow("no_downstream_subscriber:license-1");
  });

  it("resolves only after an exact ingress socket acknowledgement", async () => {
    redisMock.eval.mockImplementation(async (
      _script: string,
      _keyCount: number,
      _ownerKey: string,
      _channel: string,
      prefix: string,
      middle: string,
      suffix: string
    ) => {
      const message = `${prefix}${ownerGeneration}${middle}${ownerToken}${suffix}`;
      const envelope = JSON.parse(message) as {
        delivery: { id: string; ackChannel: string };
        target: { generation: string; ownerToken: string };
      };
      expect(envelope.target).toEqual({
        generation: ownerGeneration,
        ownerToken,
      });
      expect(acceptDownstreamDeliveryAck(
        envelope.delivery.ackChannel,
        JSON.stringify({
          protocol: "wails-downstream-ack-v1",
          deliveryId: envelope.delivery.id,
          licenseId: "another-license",
        })
      )).toBe(false);
      queueMicrotask(() => {
        acceptDownstreamDeliveryAck(
          envelope.delivery.ackChannel,
          JSON.stringify({
            protocol: "wails-downstream-ack-v1",
            deliveryId: envelope.delivery.id,
            licenseId: "license-1",
          })
        );
      });
      return 2;
    });

    await expect(
      publishDownstreamEventRequired("license-1", {
        type: "console:execute",
        command: "status",
      })
    ).resolves.toBe(1);
  });

  it("does not treat a global ingress subscription as socket delivery", async () => {
    vi.useFakeTimers();
    redisMock.eval.mockResolvedValue([2, ownerValue]);
    const publishing = publishDownstreamEventRequired("license-1", {
      type: "console:execute",
      command: "status",
    });
    const rejected = expect(publishing).rejects.toThrow(
      "downstream_delivery_timeout:license-1"
    );

    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(DOWNSTREAM_ACK_TIMEOUT_MS);
    await rejected;
  });

  it("keeps configuration changes on the Redis wake-up contract", async () => {
    redisMock.publish.mockResolvedValue(2);
    await expect(
      publishDownstreamWakeupRequired("license-1", {
        type: "configuration:update",
        policyRevision: 10,
      })
    ).resolves.toBe(2);
    await expect(
      publishDownstreamEventRequired("license-1", {
        type: "configuration:update",
        policyRevision: 10,
      })
    ).rejects.toThrow("invalid_downstream_event:license-1");
  });
});

describe("realtime trust boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("drops malformed or structurally widened Redis envelopes", () => {
    expect(parseRealtimeEnvelope("{")).toBeNull();
    expect(parseRealtimeEnvelope("[]")).toBeNull();
    expect(parseRealtimeEnvelope(JSON.stringify({ type: "ban:created" }))).toBeNull();
    expect(
      parseRealtimeEnvelope(JSON.stringify({
        type: "ban:created",
        data: {},
        raw: "must-not-pass-through",
      }))
    ).toBeNull();
  });

  it("redacts sensitive details for a non-admin recipient", () => {
    expect(redactForNonAdmin({
      type: "ban:created",
      data: { ban: { id: "ban-1", reason: "private detail" } },
    })).toEqual({
      type: "ban:created",
      data: { ban: { id: "ban-1", reason: null } },
    });
  });

  it("maps realtime event families to their current permission", () => {
    const none = { fullAccess: false, permissions: [], canSeeReason: false };
    expect(canReceiveRealtimeEvent(none, "ban:created")).toBe(false);
    expect(canReceiveRealtimeEvent(none, "log:created")).toBe(false);
    expect(canReceiveRealtimeEvent(none, "players:live")).toBe(false);
    expect(canReceiveRealtimeEvent(none, "webrtc:answer")).toBe(false);
    expect(canReceiveRealtimeEvent(none, "player:screenshot")).toBe(false);

    expect(canReceiveRealtimeEvent(
      { ...none, permissions: ["MANAGE_BANS"] },
      "ban:created"
    )).toBe(true);
    expect(canReceiveRealtimeEvent(
      { ...none, permissions: ["VIEW_LOGS"] },
      "log:created"
    )).toBe(true);
    expect(canReceiveRealtimeEvent(
      { ...none, permissions: ["PLAYERS_LOOKUP"] },
      "players:live"
    )).toBe(true);
    expect(canReceiveRealtimeEvent(
      { ...none, permissions: ["PLAYERS_LOOKUP"] },
      "webrtc:answer"
    )).toBe(true);
    expect(canReceiveRealtimeEvent(
      { ...none, permissions: ["PLAYERS_LOOKUP"] },
      "player:screenshot"
    )).toBe(true);
    expect(canReceiveRealtimeEvent(
      { ...none, permissions: ["VIEW_LOGS", "MANAGE_BANS"] },
      "player:screenshot"
    )).toBe(false);
    expect(canReceiveRealtimeEvent(
      { fullAccess: true, permissions: [], canSeeReason: true },
      "future:event"
    )).toBe(true);
  });

  it("delivers security events to platform admins only, never to owners or members", () => {
    const owner = { fullAccess: true, permissions: [], canSeeReason: true, platformAdmin: false };
    const admin = { ...owner, platformAdmin: true };
    const manager = {
      fullAccess: false,
      permissions: ["MANAGE_ADMINS" as const],
      canSeeReason: true,
      platformAdmin: false,
    };
    for (const type of ["security:anti_crack", "security:future"]) {
      expect(canReceiveRealtimeEvent(owner, type)).toBe(false);
      expect(canReceiveRealtimeEvent(manager, type)).toBe(false);
      expect(canReceiveRealtimeEvent({ fullAccess: true, permissions: [], canSeeReason: true }, type)).toBe(false);
      expect(canReceiveRealtimeEvent(admin, type)).toBe(true);
    }
    expect(canReceiveRealtimeEvent(owner, "ban:created")).toBe(true);
  });

  it("observes permission revocation on a fresh access resolution", async () => {
    const user = { id: "member-1", isAdmin: false } as never;
    getRealtimeLicenseAccessMock
      .mockResolvedValueOnce({
        fullAccess: false,
        permissions: ["VIEW_LOGS"],
        canSeeReason: false,
      })
      .mockResolvedValueOnce(null);

    await expect(resolveRealtimeViewerAccess("license-1", user)).resolves.toEqual({
      fullAccess: false,
      permissions: ["VIEW_LOGS"],
      canSeeReason: false,
    });
    await expect(resolveRealtimeViewerAccess("license-1", user)).resolves.toBeNull();
  });

  it("requires an exact configured browser Origin", () => {
    const configured = "https://panel.example, http://localhost:3000";
    expect(isTrustedWebOrigin("https://panel.example", configured)).toBe(true);
    expect(isTrustedWebOrigin("https://evil.example", configured)).toBe(false);
    expect(isTrustedWebOrigin(undefined, configured)).toBe(false);
    expect(isTrustedWebOrigin("null", configured)).toBe(false);
  });

  it("destroys the raw socket when async upgrade authorization rejects", async () => {
    class TestSocket extends EventEmitter {
      destroyed = false;
      destroy() {
        this.destroyed = true;
        return this;
      }
    }
    const socket = new TestSocket() as unknown as Duplex;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await runRealtimeUpgradeSafely(socket, async () => {
      throw new Error("database unavailable");
    });

    expect(socket.destroyed).toBe(true);
    consoleError.mockRestore();
  });

  it("guards raw socket errors until ws takes ownership", () => {
    class TestSocket extends EventEmitter {
      destroyed = false;
      destroy() {
        this.destroyed = true;
        return this;
      }
    }
    const socket = new TestSocket();
    const onError = vi.fn();
    const release = attachRealtimeRawSocketErrorGuard(
      socket as unknown as Duplex,
      onError
    );
    socket.emit("error", new Error("reset"));
    expect(onError).toHaveBeenCalledOnce();
    expect(socket.destroyed).toBe(true);
    release();
  });
});

describe("live roster fan-out without an audience", () => {
  const roster = JSON.stringify({ type: "players:live", data: { players: [{ id: 1 }] } });
  const heartbeat = JSON.stringify({ type: "server:heartbeat", data: { info: { isOnline: true } } });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(observeLicenseDiscordEvent).mockResolvedValue(undefined);
  });

  it("only skips a roster snapshot nobody on this process can receive", () => {
    expect(isUnobservedLiveRoster(roster, false)).toBe(true);
    expect(isUnobservedLiveRoster(roster, true)).toBe(false);
    expect(isUnobservedLiveRoster(heartbeat, false)).toBe(false);
    expect(isUnobservedLiveRoster(JSON.stringify({ data: {}, type: "players:live" }), false)).toBe(false);
  });

  it("does not parse or observe a roster snapshot when no dashboard is connected", async () => {
    expect(redisMessageHandler).toBeTypeOf("function");
    const parse = vi.spyOn(JSON, "parse");
    redisMessageHandler!("license:*:events", "license:lic-idle:events", roster);
    await new Promise((resolve) => setImmediate(resolve));
    expect(parse).not.toHaveBeenCalled();
    expect(observeLicenseDiscordEvent).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it("still hands every other event type to the Discord observer", async () => {
    redisMessageHandler!("license:*:events", "license:lic-idle:events", heartbeat);
    await new Promise((resolve) => setImmediate(resolve));
    expect(observeLicenseDiscordEvent).toHaveBeenCalledTimes(1);
    expect(observeLicenseDiscordEvent).toHaveBeenCalledWith("lic-idle", {
      type: "server:heartbeat",
      data: { info: { isOnline: true } },
    });
  });
});
