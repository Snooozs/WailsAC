import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useStreamViewer } from "@/lib/webrtc/use-stream-viewer";
import { StreamViewer } from "./stream-viewer";

vi.mock("@/lib/webrtc/use-stream-viewer", () => ({
  useStreamViewer: vi.fn(),
}));
vi.mock("@/components/stream-player-actions", () => ({
  StreamPlayerActions: () => <div data-testid="stream-player-actions" />,
}));
const { statsProps } = vi.hoisted(() => ({ statsProps: vi.fn() }));
vi.mock("@/components/stream-player-stats", () => ({
  StreamPlayerStats: (props: { anchorRef?: RefObject<HTMLElement | null> }) => {
    statsProps(props);
    return <button data-testid="stream-player-stats">?</button>;
  },
}));

const viewerProps = {
  licenseId: "license-1",
  playerId: 7,
  playerLicense: "license:player",
  connectionEpoch: 2,
  resourceBootId: "boot-id",
  playerName: "Test Player",
  fps: 58,
  ping: 24,
};
const markVideoFrameReady = vi.fn();
const retry = vi.fn();

type ViewerState = ReturnType<typeof useStreamViewer>;

function viewerState(overrides: Partial<ViewerState> = {}): ViewerState {
  return {
    stream: null,
    status: "connecting",
    failure: null,
    markVideoFrameReady,
    retry,
    ...overrides,
  };
}

describe("StreamViewer metrics", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    retry.mockClear();
  });

  it("shows player FPS and server Ping with the requested colors and refreshes both every three seconds", () => {
    vi.useFakeTimers();
    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ status: "disconnected" }));

    const { rerender } = render(<StreamViewer {...viewerProps} />);
    const fps = screen.getByText("FPS 58");
    expect(fps).toHaveClass("text-emerald-400");
    expect(fps.parentElement).toHaveClass("absolute", "left-2", "top-2");
    expect(fps.parentElement).not.toHaveClass("rounded-full");
    expect(screen.getByText("Ping 24 ms")).toHaveClass("text-orange-400");

    rerender(<StreamViewer {...viewerProps} fps={73} ping={61} />);
    expect(screen.getByText("FPS 58")).toBeInTheDocument();
    expect(screen.getByText("Ping 24 ms")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(3_000));
    expect(screen.getByText("FPS 73")).toBeInTheDocument();
    expect(screen.getByText("Ping 61 ms")).toBeInTheDocument();
  });

  it("does not invent a frame rate before client telemetry is available", () => {
    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ status: "disconnected" }));

    render(<StreamViewer {...viewerProps} fps={undefined} />);
    expect(screen.getByText("FPS —")).toBeInTheDocument();
  });

  it("shows a red loading circle while connecting and offers a retry after ten seconds", () => {
    vi.useFakeTimers();
    vi.mocked(useStreamViewer).mockReturnValue(viewerState());

    render(<StreamViewer {...viewerProps} />);

    const connectionStatus = screen.getByRole("status");
    expect(connectionStatus).toHaveTextContent("Connecting, please wait");
    expect(connectionStatus.firstElementChild).toHaveClass(
      "size-12",
      "animate-spin",
      "rounded-full",
      "border-red-500/20",
      "border-t-red-500"
    );
    expect(connectionStatus.querySelector("svg")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry now" })).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(10_000));

    expect(connectionStatus).toHaveTextContent("Still connecting…");
    expect(screen.queryByText("Connecting, please wait")).not.toBeInTheDocument();
    expect(screen.queryByText(/refresh the panel/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("replaces a dead end with a Reconnect button instead of asking for a page refresh", () => {
    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ status: "error", failure: "other" }));

    render(<StreamViewer {...viewerProps} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Could not connect to this player.");
    expect(screen.queryByText(/refresh the panel/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("names the relay as the reason when no relay candidate came up", () => {
    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ status: "error", failure: "no_relay" }));

    render(<StreamViewer {...viewerProps} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the relay server.");
  });

  it("groups the stats trigger directly left of the status at the top right", () => {
    vi.mocked(useStreamViewer).mockReturnValue(viewerState());

    render(<StreamViewer {...viewerProps} />);

    const status = screen.getByText("Connecting…");
    const overlay = status.parentElement;
    expect(overlay).toHaveClass("absolute", "right-2", "top-2");
    expect(overlay?.children[0]).toBe(screen.getByTestId("stream-player-stats"));
    expect(status).toHaveClass("bg-popover/85");
    expect(status).not.toHaveClass("bottom-2");
  });

  it("anchors the stats popover to the whole card so it opens below the live view", () => {
    vi.mocked(useStreamViewer).mockReturnValue(viewerState());

    const { container } = render(<StreamViewer {...viewerProps} />);

    const { anchorRef } = statsProps.mock.calls.at(-1)![0] as { anchorRef: RefObject<HTMLElement | null> };
    expect(anchorRef.current).toBe(container.querySelector('[data-slot="card"]'));
  });

  it("shows the player name in a square responsive overlay at the bottom left", () => {
    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ status: "connected" }));

    render(<StreamViewer {...viewerProps} />);

    const playerName = screen.getByText("Test Player");
    expect(playerName).toHaveClass(
      "absolute",
      "bottom-2",
      "left-2",
      "max-w-[calc(100%_-_7rem)]",
      "truncate",
      "border",
      "bg-popover/85"
    );
  });

  it("keeps the loader across early tracks and retries, then reveals only the first decoded frame", () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const firstStream = {} as MediaStream;
    const replacementStream = {} as MediaStream;
    const confirmFrame = vi.fn();
    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ markVideoFrameReady: confirmFrame }));
    const { container, rerender } = render(<StreamViewer {...viewerProps} />);

    act(() => vi.advanceTimersByTime(6_000));
    vi.mocked(useStreamViewer).mockReturnValue(
      viewerState({ stream: firstStream, markVideoFrameReady: confirmFrame })
    );
    rerender(<StreamViewer {...viewerProps} />);
    expect(container.querySelector("video")).toHaveClass("opacity-0");
    expect(screen.getByText("Connecting, please wait")).toBeInTheDocument();

    vi.mocked(useStreamViewer).mockReturnValue(viewerState({ markVideoFrameReady: confirmFrame }));
    rerender(<StreamViewer {...viewerProps} />);
    act(() => vi.advanceTimersByTime(4_000));
    expect(screen.getByText("Still connecting…")).toBeInTheDocument();

    vi.mocked(useStreamViewer).mockReturnValue(
      viewerState({
        stream: replacementStream,
        status: "connected",
        markVideoFrameReady: confirmFrame,
      })
    );
    rerender(<StreamViewer {...viewerProps} />);
    const video = container.querySelector("video")!;
    expect(video).toHaveClass("opacity-0");
    expect(screen.getByText("Connecting…")).toBeInTheDocument();
    expect(screen.getByText("Still connecting…")).toBeInTheDocument();

    Object.defineProperties(video, {
      readyState: { value: HTMLMediaElement.HAVE_CURRENT_DATA },
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 },
    });
    fireEvent.loadedData(video);

    expect(confirmFrame).toHaveBeenCalledWith(replacementStream);
    expect(video).toHaveClass("opacity-100");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("● LIVE")).toBeInTheDocument();
  });
});
