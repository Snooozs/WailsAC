import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { banMutate, kickMutate, messageMutate } = vi.hoisted(() => ({
  banMutate: vi.fn(),
  kickMutate: vi.fn(),
  messageMutate: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  useBanLivePlayer: () => ({ mutate: banMutate, isPending: false }),
  useKickLivePlayer: () => ({ mutate: kickMutate, isPending: false }),
  useSendLivePlayerMessage: () => ({ mutate: messageMutate, isPending: false }),
}));

import { StreamPlayerActions } from "./stream-player-actions";

const player = {
  id: 42,
  license: "license:player",
  connectionEpoch: 7,
  resourceBootId: "b".repeat(64),
  name: "Test Player",
};

describe("StreamPlayerActions", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders ban, kick, and private message actions from left to right", () => {
    render(<StreamPlayerActions licenseId="license-1" player={player} />);

    const actionGroup = screen.getByRole("group", { name: "Moderate Test Player" });
    const buttons = screen.getAllByRole("button");
    expect(actionGroup).toHaveClass("absolute", "bottom-2", "right-3", "rounded-none");
    expect(actionGroup).not.toHaveClass("top-2", "rounded-full");
    expect(buttons[0]).toHaveAccessibleName("Ban Test Player");
    expect(buttons[0]).toHaveClass("rounded-none");
    expect(buttons[1]).toHaveAccessibleName("Kick Test Player");
    expect(buttons[1]).toHaveClass("rounded-none");
    expect(buttons[2]).toHaveAccessibleName("Message Test Player");
    expect(buttons[2]).toHaveClass("rounded-none");
  });

  it("submits a reasoned ban bound to the viewed connection", () => {
    render(<StreamPlayerActions licenseId="license-1" player={player} />);

    fireEvent.click(screen.getByRole("button", { name: "Ban Test Player" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "manual review" } });
    fireEvent.click(screen.getByRole("button", { name: "Ban player" }));

    expect(banMutate).toHaveBeenCalledWith(
      {
        serverId: 42,
        playerLicense: "license:player",
        connectionEpoch: 7,
        resourceBootId: "b".repeat(64),
        reason: "manual review",
      },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) })
    );
  });

  it("confirms a kick bound to the viewed connection", () => {
    render(<StreamPlayerActions licenseId="license-1" player={player} />);

    fireEvent.click(screen.getByRole("button", { name: "Kick Test Player" }));
    fireEvent.click(screen.getByRole("button", { name: "Kick player" }));

    expect(kickMutate).toHaveBeenCalledWith(
      {
        serverId: 42,
        playerLicense: "license:player",
        connectionEpoch: 7,
        resourceBootId: "b".repeat(64),
      },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) })
    );
  });

  it("sends a private message bound to the viewed connection", () => {
    render(<StreamPlayerActions licenseId="license-1" player={player} />);

    fireEvent.click(screen.getByRole("button", { name: "Message Test Player" }));
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Please open a support ticket." } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    expect(messageMutate).toHaveBeenCalledWith(
      {
        serverId: 42,
        playerLicense: "license:player",
        connectionEpoch: 7,
        resourceBootId: "b".repeat(64),
        message: "Please open a support ticket.",
      },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) })
    );
  });
});
