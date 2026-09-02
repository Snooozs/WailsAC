import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { useLivePlayerStatsMock } = vi.hoisted(() => ({
  useLivePlayerStatsMock: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  useLivePlayerStats: useLivePlayerStatsMock,
}));

import { StreamPlayerStats } from "./stream-player-stats";

const player = {
  id: 42,
  license: "license:player",
  connectionEpoch: 7,
  resourceBootId: "b".repeat(64),
  name: "Test Player",
};

describe("StreamPlayerStats", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("opens a square player-stats popover with global bans, reasons, and local playtime", () => {
    useLivePlayerStatsMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        globalBanCount: 2,
        playTimeSeconds: 7_500,
        recentBans: [
          { reason: "NoClip", bannedAt: "2026-08-29T12:00:00.000Z", active: true },
          { reason: "Aimbot", bannedAt: "2026-08-28T12:00:00.000Z", active: false },
        ],
      },
    });

    render(<StreamPlayerStats licenseId="license-1" player={player} />);

    const trigger = screen.getByRole("button", { name: "View stats for Test Player" });
    expect(trigger).toHaveClass("size-5", "rounded-none", "border", "bg-black/35", "backdrop-blur-md");
    fireEvent.click(trigger);

    const description = screen.getByText("Player stats");
    expect(description).toBeInTheDocument();
    expect(description.closest('[data-slot="popover-content"]')).toHaveClass(
      "bg-background/80",
      "backdrop-blur-md"
    );
    expect(screen.getByText("Global Wails bans")).toBeInTheDocument();
    expect(screen.getByText("2", { selector: "p" })).toHaveClass("border", "tabular-nums");
    expect(screen.getByText("2h 5m")).toHaveClass("border", "tabular-nums");
    expect(screen.getByText("Potential Threat")).toHaveClass("border", "text-red-400");
    expect(screen.getByText("NoClip")).toBeInTheDocument();
    expect(screen.getByText("Aimbot")).toBeInTheDocument();
    expect(screen.getByText("Active · 29 Aug 2026")).toBeInTheDocument();
    expect(screen.getByText("Past · 28 Aug 2026")).toBeInTheDocument();
  });

  it("marks players without a global Wails ban as safe", () => {
    useLivePlayerStatsMock.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        globalBanCount: 0,
        playTimeSeconds: 60,
        recentBans: [],
      },
    });

    render(<StreamPlayerStats licenseId="license-1" player={player} />);
    fireEvent.click(screen.getByRole("button", { name: "View stats for Test Player" }));

    expect(screen.getByText("Safe Player")).toHaveClass("border", "text-emerald-400");
  });
});
