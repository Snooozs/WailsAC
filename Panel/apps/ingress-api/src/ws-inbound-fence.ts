export type SocketInboundFence = {
  isOpen(): boolean;
  seal(): void;
};

/** One-way admission gate used while an authenticated socket is being invalidated. */
export function createSocketInboundFence(): SocketInboundFence {
  let open = true;
  return Object.freeze({
    isOpen: () => open,
    seal: () => {
      open = false;
    },
  });
}

export function canAcknowledgeThroughInboundFence(
  fence: SocketInboundFence,
  allowSealedInbound = false
): boolean {
  return allowSealedInbound || fence.isOpen();
}
