import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { getServerInfoMock } = vi.hoisted(() => ({ getServerInfoMock: vi.fn() }));

vi.mock("@/lib/api/client", () => ({ getServerInfo: getServerInfoMock }));
// The socket is up: before the fix this switched the server info poll off for good.
vi.mock("@/lib/use-live-channel", () => ({ useLiveChannelConnected: () => true }));

import { useServerInfo } from "@/lib/queries";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useServerInfo", () => {
  it("keeps refreshing while the live channel is connected", async () => {
    vi.useFakeTimers();
    getServerInfoMock
      .mockResolvedValueOnce({ licenseId: "license-1", isOnline: true, playerCount: 12 })
      .mockResolvedValue({ licenseId: "license-1", isOnline: false, playerCount: 0 });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { result } = renderHook(() => useServerInfo("license-1"), {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.data?.isOnline).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    // TanStack batches observer notifications on a zero-delay timer of its own.
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(getServerInfoMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.isOnline).toBe(false);
    queryClient.clear();
  });
});
