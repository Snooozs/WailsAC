import { describe, expect, it } from "vitest";
import {
  canAcknowledgeThroughInboundFence,
  createSocketInboundFence,
} from "./ws-inbound-fence.js";

describe("authenticated WebSocket inbound fence", () => {
  it("irreversibly rejects work after session invalidation starts", () => {
    const fence = createSocketInboundFence();
    expect(fence.isOpen()).toBe(true);

    fence.seal();
    fence.seal();

    expect(fence.isOpen()).toBe(false);
    expect(Object.isFrozen(fence)).toBe(true);
  });

  it("allows a sealed gate only for the explicit invalidation ACK exception", () => {
    const fence = createSocketInboundFence();
    expect(canAcknowledgeThroughInboundFence(fence)).toBe(true);

    fence.seal();

    expect(canAcknowledgeThroughInboundFence(fence)).toBe(false);
    expect(canAcknowledgeThroughInboundFence(fence, true)).toBe(true);
  });
});
