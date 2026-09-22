// Must remain below apps/server's 3 s ACK deadline so ingress has time to fail the socket and the
// publisher cannot report a timeout while this process is still willing to accept a late send.
export const DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS = 2_000;

export interface CallbackWebSocket {
  send(message: string | Buffer, callback: (error?: Error) => void): void;
  terminate(): void;
}

/**
 * Bounds the time spent waiting for ws's send callback. A missing callback must not pin the
 * per-owner downstream queue forever, because that would eventually turn its bounded buffer into
 * a permanent command outage. `message` is a Buffer instead of a string whenever the socket has a
 * control-plane session — see ws.ts's encodeOutboundFrame — and `ws` sends a binary frame for a
 * Buffer, a text frame for a string, exactly as required on each side.
 */
export function sendWithCallbackTimeout(
  ws: CallbackWebSocket,
  message: string | Buffer,
  timeoutMs = DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS
): Promise<Error | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const settle = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(error);
    };

    timer = setTimeout(() => {
      if (settled) return;
      const timeoutError = new Error("downstream_send_callback_timeout");
      try {
        // A graceful close is queued behind the stuck send and can leave the socket in CLOSING
        // while it keeps renewing ownership. Termination tears down the transport immediately.
        ws.terminate();
      } catch {
        // Settlement must not turn a transport cleanup failure into an uncaught timer exception.
      } finally {
        settle(timeoutError);
      }
    }, timeoutMs);

    try {
      ws.send(message, (error) => {
        settle(error ?? null);
      });
    } catch (error) {
      settle(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
