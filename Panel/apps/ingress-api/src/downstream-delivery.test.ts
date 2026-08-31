import { describe, expect, it, vi } from "vitest";
import {
  DOWNSTREAM_ACK_CHANNEL_PREFIX,
  DOWNSTREAM_ACK_PROTOCOL,
  DOWNSTREAM_DELIVERY_PROTOCOL,
  parseDownstreamDeliveryAck,
} from "@wails/types";
import {
  decodeDownstreamMessage,
  encodeDownstreamDeliveryAck,
  sendToCurrentDownstreamSocket,
} from "./downstream-delivery.js";

const DELIVERY_ID = "a".repeat(32);
const ACK_CHANNEL = `${DOWNSTREAM_ACK_CHANNEL_PREFIX}${"b".repeat(32)}`;
const TARGET = {
  generation: "17",
  ownerToken: "c".repeat(64),
};

function wrapped(event: Record<string, unknown>) {
  return JSON.stringify({
    protocol: DOWNSTREAM_DELIVERY_PROTOCOL,
    delivery: {
      id: DELIVERY_ID,
      ackChannel: ACK_CHANNEL,
    },
    target: TARGET,
    event,
  });
}

describe("downstream delivery protocol", () => {
  it("strips a strict delivery wrapper before forwarding a command", () => {
    const decoded = decodeDownstreamMessage(wrapped({
      type: "console:execute",
      command: "status",
    }));

    expect(decoded).toEqual({
      event: { type: "console:execute", command: "status" },
      forwardMessage: JSON.stringify({ type: "console:execute", command: "status" }),
      delivery: {
        id: DELIVERY_ID,
        ackChannel: ACK_CHANNEL,
      },
      target: TARGET,
    });
  });

  it("accepts a connection-bound live-player kick only through strict delivery", () => {
    const event = {
      type: "player:kick",
      serverId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: "b".repeat(64),
    };

    expect(decodeDownstreamMessage(wrapped(event))).toEqual({
      event,
      forwardMessage: JSON.stringify(event),
      delivery: {
        id: DELIVERY_ID,
        ackChannel: ACK_CHANNEL,
      },
      target: TARGET,
    });
    expect(decodeDownstreamMessage(JSON.stringify(event))).toBeNull();
  });

  it("accepts a connection-bound live-player message only through strict delivery", () => {
    const event = {
      type: "player:message",
      serverId: 42,
      playerLicense: "license:player",
      connectionEpoch: 7,
      resourceBootId: "b".repeat(64),
      sender: "member",
      message: "Hello from the administration team.",
    };

    expect(decodeDownstreamMessage(wrapped(event))).toEqual({
      event,
      forwardMessage: JSON.stringify(event),
      delivery: {
        id: DELIVERY_ID,
        ackChannel: ACK_CHANNEL,
      },
      target: TARGET,
    });
    expect(decodeDownstreamMessage(JSON.stringify(event))).toBeNull();
  });

  it("keeps configuration updates on the unacknowledged wake-up path", () => {
    expect(decodeDownstreamMessage(JSON.stringify({
      type: "configuration:update",
      policyRevision: 9,
    }))).toEqual({
      event: {
        type: "configuration:update",
        policyRevision: 9,
      },
      forwardMessage: JSON.stringify({
        type: "configuration:update",
        policyRevision: 9,
      }),
      delivery: null,
      target: null,
    });

    expect(decodeDownstreamMessage(wrapped({
      type: "configuration:update",
      policyRevision: 9,
    }))).toBeNull();
  });

  it("rejects widened, malformed, and unsupported delivery envelopes", () => {
    expect(decodeDownstreamMessage(JSON.stringify({
      protocol: DOWNSTREAM_DELIVERY_PROTOCOL,
      delivery: { id: DELIVERY_ID, ackChannel: ACK_CHANNEL },
      target: TARGET,
      event: { type: "console:execute", command: "status" },
      injected: true,
    }))).toBeNull();
    expect(decodeDownstreamMessage(JSON.stringify({
      protocol: DOWNSTREAM_DELIVERY_PROTOCOL,
      delivery: { id: "../bad", ackChannel: ACK_CHANNEL },
      target: TARGET,
      event: { type: "console:execute", command: "status" },
      type: "session:invalidate",
    }))).toBeNull();
    expect(decodeDownstreamMessage(JSON.stringify({
      protocol: DOWNSTREAM_DELIVERY_PROTOCOL,
      delivery: { id: "../bad", ackChannel: "license:x:events" },
      target: TARGET,
      event: { type: "console:execute", command: "status" },
    }))).toBeNull();
    expect(decodeDownstreamMessage(JSON.stringify({
      protocol: DOWNSTREAM_DELIVERY_PROTOCOL,
      delivery: { id: DELIVERY_ID, ackChannel: ACK_CHANNEL },
      target: { generation: "16", ownerToken: "not-a-token" },
      event: { type: "console:execute", command: "status" },
    }))).toBeNull();
    expect(decodeDownstreamMessage(JSON.stringify({
      type: "console:execute",
      command: "status",
    }))).toBeNull();
    expect(decodeDownstreamMessage(JSON.stringify({
      type: "unknown:command",
    }))).toBeNull();
  });

  it("encodes a strict acknowledgement bound to delivery and license", () => {
    const encoded = encodeDownstreamDeliveryAck(
      { id: DELIVERY_ID, ackChannel: ACK_CHANNEL },
      "license-1"
    );
    expect(parseDownstreamDeliveryAck(JSON.parse(encoded))).toEqual({
      protocol: DOWNSTREAM_ACK_PROTOCOL,
      deliveryId: DELIVERY_ID,
      licenseId: "license-1",
    });
  });

  it("acknowledges only after the current open socket accepts the frame", () => {
    let sendCallback: ((error?: Error) => void) | null = null;
    let current = true;
    const accepted = vi.fn();
    const failed = vi.fn();
    const socket = {
      OPEN: 1,
      readyState: 1,
      send: vi.fn((_message: string, callback: (error?: Error) => void) => {
        sendCallback = callback;
      }),
    };

    expect(sendToCurrentDownstreamSocket(
      socket,
      '{"type":"console:execute"}',
      () => current,
      accepted,
      failed
    )).toBe(true);
    expect(accepted).not.toHaveBeenCalled();

    (sendCallback as ((error?: Error) => void) | null)?.();
    expect(accepted).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();

    accepted.mockClear();
    sendCallback = null;
    expect(sendToCurrentDownstreamSocket(
      socket,
      '{"type":"console:execute"}',
      () => current,
      accepted,
      failed
    )).toBe(true);
    current = false;
    (sendCallback as ((error?: Error) => void) | null)?.();
    expect(accepted).not.toHaveBeenCalled();
  });

  it("does not acknowledge closed or failed socket sends", () => {
    const accepted = vi.fn();
    const failed = vi.fn();
    const closedSocket = {
      OPEN: 1,
      readyState: 3,
      send: vi.fn(),
    };
    expect(sendToCurrentDownstreamSocket(
      closedSocket,
      "{}",
      () => true,
      accepted,
      failed
    )).toBe(false);
    expect(closedSocket.send).not.toHaveBeenCalled();

    const error = new Error("closed during send");
    const failingSocket = {
      OPEN: 1,
      readyState: 1,
      send: vi.fn((_message: string, callback: (sendError?: Error) => void) => callback(error)),
    };
    expect(sendToCurrentDownstreamSocket(
      failingSocket,
      "{}",
      () => true,
      accepted,
      failed
    )).toBe(true);
    expect(accepted).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith(error);
  });
});
