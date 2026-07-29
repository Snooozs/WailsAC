import { describe, expect, it, vi } from "vitest";
import {
  DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS,
  sendWithCallbackTimeout,
  type CallbackWebSocket,
} from "./bounded-ws-send.js";

describe("sendWithCallbackTimeout", () => {
  it("settles and closes when ws never invokes its send callback", async () => {
    vi.useFakeTimers();
    try {
      const ws: CallbackWebSocket = {
        send: vi.fn(),
        terminate: vi.fn(),
      };

      const resultPromise = sendWithCallbackTimeout(ws, "required-command");
      await vi.advanceTimersByTimeAsync(DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS);

      await expect(resultPromise).resolves.toMatchObject({
        message: "downstream_send_callback_timeout",
      });
      expect(ws.terminate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the timeout and settles only once when the callback arrives", async () => {
    vi.useFakeTimers();
    try {
      let callback: ((error?: Error) => void) | undefined;
      const ws: CallbackWebSocket = {
        send: vi.fn((_message, completion) => {
          callback = completion;
        }),
        terminate: vi.fn(),
      };

      const resultPromise = sendWithCallbackTimeout(ws, "required-command");
      callback?.();
      callback?.(new Error("late_duplicate_callback"));
      await expect(resultPromise).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS);
      expect(ws.terminate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles synchronous send failures without leaving the timeout armed", async () => {
    vi.useFakeTimers();
    try {
      const ws: CallbackWebSocket = {
        send: vi.fn(() => {
          throw new Error("synchronous_send_failure");
        }),
        terminate: vi.fn(),
      };

      await expect(sendWithCallbackTimeout(ws, "required-command")).resolves.toMatchObject({
        message: "synchronous_send_failure",
      });
      await vi.advanceTimersByTimeAsync(DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS);
      expect(ws.terminate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still settles when termination itself throws", async () => {
    vi.useFakeTimers();
    try {
      const ws: CallbackWebSocket = {
        send: vi.fn(),
        terminate: vi.fn(() => {
          throw new Error("terminate_failed");
        }),
      };

      const resultPromise = sendWithCallbackTimeout(ws, "required-command");
      await vi.advanceTimersByTimeAsync(DOWNSTREAM_SEND_CALLBACK_TIMEOUT_MS);

      await expect(resultPromise).resolves.toMatchObject({
        message: "downstream_send_callback_timeout",
      });
      expect(ws.terminate).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
