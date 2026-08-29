import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LivePlayerState } from "@/lib/types";

import { ActiveStreamGrid } from "./page";

vi.mock("@/components/stream-viewer", () => ({
  StreamViewer: ({ playerId, large }: { playerId: number; large?: boolean }) => (
    <div data-testid={`stream-${playerId}`} data-large={large ? "true" : "false"} />
  ),
}));

afterEach(cleanup);

function player(id: number): LivePlayerState {
  return {
    id,
    license: `license:${id}`,
    connectionEpoch: 1,
    resourceBootId: `${id}`.repeat(64).slice(0, 64),
    name: `Player ${id}`,
    ping: 20 + id,
    fps: 60,
    health: 100,
    armor: 0,
    heading: 0,
    position: { x: 0, y: 0, z: 0 },
    status: "ON_FOOT",
  };
}

describe("ActiveStreamGrid", () => {
  it("preserves an existing viewer when another stream is added or removed", () => {
    const first = player(1);
    const second = player(2);
    const { rerender } = render(<ActiveStreamGrid licenseId="server-1" players={[first]} />);
    const firstViewer = screen.getByTestId("stream-1");
    expect(firstViewer).toHaveAttribute("data-large", "true");

    rerender(<ActiveStreamGrid licenseId="server-1" players={[first, second]} />);
    expect(screen.getByTestId("stream-1")).toBe(firstViewer);
    expect(firstViewer).toHaveAttribute("data-large", "false");
    expect(screen.getByTestId("stream-2")).toBeInTheDocument();

    rerender(<ActiveStreamGrid licenseId="server-1" players={[first]} />);
    expect(screen.getByTestId("stream-1")).toBe(firstViewer);
    expect(firstViewer).toHaveAttribute("data-large", "true");
  });

  it("keeps dense stream grids single-column on narrow screens before scaling up", () => {
    const players = Array.from({ length: 12 }, (_, index) => player(index + 1));
    render(<ActiveStreamGrid licenseId="server-1" players={players} />);

    const grid = screen.getByTestId("stream-1").parentElement;
    expect(grid).toHaveClass(
      "grid-cols-1",
      "sm:grid-cols-2",
      "lg:grid-cols-3",
      "xl:grid-cols-4"
    );
    expect(grid).not.toHaveClass("grid-cols-3");
  });
});
