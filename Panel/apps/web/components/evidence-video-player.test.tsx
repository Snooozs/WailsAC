import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { EvidenceVideoPlayer } from "./evidence-video-player";

describe("EvidenceVideoPlayer", () => {
  it("starts a metadata-less evidence clip at the beginning of a five-second timeline", () => {
    const { container } = render(<EvidenceVideoPlayer src="/evidence/clip.webm" />);

    const video = container.querySelector("video");
    expect(video).not.toHaveAttribute("controls");
    expect(screen.getByText("0:00 / 0:05")).toBeInTheDocument();
    expect(screen.getByTestId("evidence-video-progress")).toHaveStyle({ transform: "scaleX(0)" });
  });
});
