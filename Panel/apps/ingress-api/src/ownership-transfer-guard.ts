export interface OwnershipTransferSocket {
  once(event: "close" | "error", listener: () => void): unknown;
  off(event: "close" | "error", listener: () => void): unknown;
}

export type OwnershipTransferGuard = {
  transfer(): void;
  abort(): Promise<void>;
};

/**
 * Holds a freshly-acquired lease until ws.handleUpgrade has transferred it to a WebSocket state.
 * Every raw-socket abort converges on the same one-shot release promise.
 */
export function createOwnershipTransferGuard(
  socket: OwnershipTransferSocket,
  release: () => Promise<unknown>
): OwnershipTransferGuard {
  let transferred = false;
  let releasePromise: Promise<void> | null = null;

  const detach = (): void => {
    socket.off("close", onSocketAbort);
    socket.off("error", onSocketAbort);
  };
  const releaseOnce = (): Promise<void> => {
    if (transferred) return Promise.resolve();
    if (!releasePromise) {
      releasePromise = Promise.resolve()
        .then(release)
        .then(() => undefined);
    }
    return releasePromise;
  };
  const onSocketAbort = (): void => {
    detach();
    void releaseOnce();
  };

  socket.once("close", onSocketAbort);
  socket.once("error", onSocketAbort);

  return {
    transfer(): void {
      if (releasePromise) {
        throw new Error("ownership_already_releasing");
      }
      transferred = true;
      detach();
    },
    async abort(): Promise<void> {
      detach();
      await releaseOnce();
    },
  };
}
