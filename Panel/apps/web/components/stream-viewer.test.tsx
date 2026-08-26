import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useStreamViewer } from "@/lib/webrtc/use-stream-viewer";
import { StreamViewer } from "./stream-viewer";

vi.mock("@/lib/webrtc/use-stream-viewer", () => ({
  useStreamViewer: vi.fn(),
}));

const viewerProps = {
  licenseId: "license-1",
  playerId: 7,
  playerLicense: "license:player",
  connectionEpoch: 2,
  resourceBootId: "boot-id",
  playerName: "Test Player",
  ping: 24,
};
const originalPlaybackQuality = Object.getOwnPropertyDescriptor(
  HTMLVideoElement.prototype,
  "getVideoPlaybackQuality"
);

describe("StreamViewer metrics", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalPlaybackQuality) {
      Object.defineProperty(HTMLVideoElement.prototype, "getVideoPlaybackQuality", originalPlaybackQuality);
    } else {
      delete (HTMLVideoElement.prototype as Partial<HTMLVideoElement>).getVideoPlaybackQuality;
    }
  });

  it("shows per-player FPS and Ping with the requested colors and refreshes Ping every three seconds", () => {
    vi.useFakeTimers();
    vi.mocked(useStreamViewer).mockReturnValue({ stream: null, status: "disconnected" });

    const { rerender } = render(<StreamViewer {...viewerProps} />);
    expect(screen.getByText("FPS 0")).toHaveClass("text-emerald-400");
    expect(screen.getByText("Ping 24 ms")).toHaveClass("text-orange-400");

    rerender(<StreamViewer {...viewerProps} ping={61} />);
    expect(screen.getByText("Ping 24 ms")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(3_000));
    expect(screen.getByText("Ping 61 ms")).toBeInTheDocument();
  });

  it("reports the actually decoded stream frame rate instead of the configured target", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let totalVideoFrames = 0;
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    Object.defineProperty(HTMLVideoElement.prototype, "getVideoPlaybackQuality", {
      configurable: true,
      value: () => ({ totalVideoFrames }),
    });
    vi.mocked(useStreamViewer).mockReturnValue({
      stream: {} as MediaStream,
      status: "connected",
    });

    render(<StreamViewer {...viewerProps} />);
    totalVideoFrames = 90;
    act(() => vi.advanceTimersByTime(3_000));

    expect(screen.getByText("FPS 30")).toBeInTheDocument();
  });
});
