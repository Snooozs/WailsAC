import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createOwnershipTransferGuard } from "./ownership-transfer-guard.js";

describe("ownership transfer guard", () => {
  it.each(["close", "error"] as const)(
    "releases exactly once when the raw socket emits %s",
    async (event) => {
      const socket = new EventEmitter();
      const release = vi.fn().mockResolvedValue(true);
      createOwnershipTransferGuard(socket, release);

      socket.emit(event, event === "error" ? new Error("upgrade aborted") : undefined);
      socket.emit("close");
      await Promise.resolve();
      await Promise.resolve();

      expect(release).toHaveBeenCalledTimes(1);
    }
  );

  it("shares one release across explicit and socket abort paths", async () => {
    const socket = new EventEmitter();
    const release = vi.fn().mockResolvedValue(true);
    const guard = createOwnershipTransferGuard(socket, release);

    await Promise.all([guard.abort(), guard.abort()]);
    socket.emit("close");

    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not release after handleUpgrade transfers ownership", async () => {
    const socket = new EventEmitter();
    const release = vi.fn().mockResolvedValue(true);
    const guard = createOwnershipTransferGuard(socket, release);

    guard.transfer();
    expect(socket.listenerCount("close")).toBe(0);
    expect(socket.listenerCount("error")).toBe(0);
    socket.emit("close");
    await guard.abort();

    expect(release).not.toHaveBeenCalled();
  });

  it("rejects a late transfer after an abort already began", async () => {
    const socket = new EventEmitter();
    const release = vi.fn().mockResolvedValue(true);
    const guard = createOwnershipTransferGuard(socket, release);

    const aborting = guard.abort();
    expect(() => guard.transfer()).toThrow("ownership_already_releasing");
    await aborting;
    expect(release).toHaveBeenCalledTimes(1);
  });
});
