import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvidenceVideoPlayer } from "./evidence-video-player";

describe("EvidenceVideoPlayer", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("starts a metadata-less evidence clip at the beginning of a five-second timeline", () => {
    const { container } = render(
      <EvidenceVideoPlayer src="/evidence/clip.webm" poster="/evidence/screenshot.webp" />
    );

    const video = container.querySelector("video");
    expect(video).not.toHaveAttribute("controls");
    expect(video).toHaveAttribute("src", "/evidence/clip.webm");
    expect(video).toHaveAttribute("poster", "/evidence/screenshot.webp");
    expect(video).toHaveAttribute("preload", "auto");
    expect(screen.getByText("0:00 / 0:05")).toBeInTheDocument();
    expect(screen.getByTestId("evidence-video-progress")).toHaveStyle({ transform: "scaleX(0)" });
  });

  it("seeks to a clicked timeline position and continues playback", () => {
    const { container } = render(<EvidenceVideoPlayer src="/evidence/clip.webm" />);
    const video = container.querySelector("video")!;
    const timeline = screen.getByTestId("evidence-video-timeline");
    const play = vi.spyOn(video, "play").mockResolvedValue();
    Object.defineProperty(video, "duration", { configurable: true, value: 5 });
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    vi.spyOn(timeline, "getBoundingClientRect").mockReturnValue({
      bottom: 10,
      height: 10,
      left: 10,
      right: 210,
      toJSON: () => ({}),
      top: 0,
      width: 200,
      x: 10,
      y: 0,
    });

    fireEvent.click(timeline, { clientX: 110 });

    expect(video.currentTime).toBe(2.5);
    expect(screen.getByTestId("evidence-video-progress")).toHaveStyle({ transform: "scaleX(0.5)" });
    expect(play).toHaveBeenCalledOnce();
  });

  it("uses the same control to enter and exit fullscreen", async () => {
    const { container } = render(<EvidenceVideoPlayer src="/evidence/clip.webm" />);
    const player = container.firstElementChild as HTMLDivElement;
    let fullscreenElement: Element | null = null;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenElement,
    });
    Object.defineProperty(player, "requestFullscreen", {
      configurable: true,
      value: vi.fn(async () => {
        fullscreenElement = player;
        document.dispatchEvent(new Event("fullscreenchange"));
      }),
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: vi.fn(async () => {
        fullscreenElement = null;
        document.dispatchEvent(new Event("fullscreenchange"));
      }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Show evidence video fullscreen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Exit evidence video fullscreen" }));

    expect(player.requestFullscreen).toHaveBeenCalledOnce();
    expect(document.exitFullscreen).toHaveBeenCalledOnce();
    expect(await screen.findByRole("button", { name: "Show evidence video fullscreen" })).toBeInTheDocument();
  });
});
