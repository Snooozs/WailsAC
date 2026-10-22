import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  deleteMutate,
  detectNoteLanguageMock,
  saveMutate,
  translateNoteToEnglishMock,
  translationSupportedMock,
  useLivePlayerStatsMock,
} = vi.hoisted(() => ({
  deleteMutate: vi.fn(),
  detectNoteLanguageMock: vi.fn(),
  saveMutate: vi.fn(),
  translateNoteToEnglishMock: vi.fn(),
  translationSupportedMock: vi.fn(),
  useLivePlayerStatsMock: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  useLivePlayerStats: useLivePlayerStatsMock,
  useSavePlayerNote: () => ({ mutate: saveMutate, isPending: false }),
  useDeletePlayerNote: () => ({ mutate: deleteMutate, isPending: false }),
}));
vi.mock("@/lib/translate", () => ({
  detectNoteLanguage: detectNoteLanguageMock,
  translateNoteToEnglish: translateNoteToEnglishMock,
  translationSupported: translationSupportedMock,
}));

import { StreamPlayerStats } from "./stream-player-stats";

const player = {
  id: 42,
  license: "license:player",
  connectionEpoch: 7,
  resourceBootId: "b".repeat(64),
  name: "Test Player",
};

const target = {
  serverId: 42,
  playerLicense: "license:player",
  connectionEpoch: 7,
  resourceBootId: "b".repeat(64),
};

function stats(overrides: Record<string, unknown> = {}) {
  return {
    isLoading: false,
    isError: false,
    data: {
      globalBanCount: 2,
      playTimeSeconds: 7_500,
      recentBans: [
        { reason: "NoClip", bannedAt: "2026-08-29T12:00:00.000Z", active: true, country: "DE" },
        { reason: "Aimbot", bannedAt: "2026-08-28T12:00:00.000Z", active: false, country: null },
      ],
      notes: [],
      canEditNote: false,
      ...overrides,
    },
  };
}

function open() {
  render(<StreamPlayerStats licenseId="license-1" player={player} />);
  fireEvent.click(screen.getByRole("button", { name: "View stats for Test Player" }));
}

describe("StreamPlayerStats", () => {
  beforeEach(() => {
    translationSupportedMock.mockReturnValue(false);
    detectNoteLanguageMock.mockResolvedValue({ kind: "unsupported" });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("opens a themed popover with global bans, playtime and status, and keeps the ban reasons hidden", () => {
    useLivePlayerStatsMock.mockReturnValue(stats());

    render(<StreamPlayerStats licenseId="license-1" player={player} />);
    const trigger = screen.getByRole("button", { name: "View stats for Test Player" });
    expect(trigger).toHaveClass("size-6", "border-border", "bg-popover/85", "backdrop-blur-md");
    expect(trigger).not.toHaveClass("bg-black/35", "border-white/10", "hover:bg-white/10");
    fireEvent.click(trigger);

    const description = screen.getByText("Player stats");
    expect(description.closest('[data-slot="popover-content"]')).toHaveClass("bg-popover");
    expect(screen.getByText("Global Wails bans")).toBeInTheDocument();
    expect(screen.getByText("2", { selector: "p" })).toHaveClass("border", "tabular-nums");
    expect(screen.getByText("2h 5m")).toHaveClass("border", "tabular-nums");
    expect(screen.getByText("Potential Threat")).toHaveClass("border", "text-destructive");
    expect(screen.getByText("Ban reasons")).toBeInTheDocument();
    expect(screen.queryByText("NoClip")).not.toBeInTheDocument();
    expect(screen.queryByText("Aimbot")).not.toBeInTheDocument();
  });

  it("shows the bans with the country of the server that issued them after Show bans", () => {
    useLivePlayerStatsMock.mockReturnValue(stats());
    open();

    fireEvent.click(screen.getByRole("button", { name: "Show bans" }));

    expect(screen.getByText("NoClip")).toBeInTheDocument();
    expect(screen.getByText("Aimbot")).toBeInTheDocument();
    expect(screen.getByText("Germany")).toBeInTheDocument();
    expect(screen.getByAltText("DE")).toBeInTheDocument();
    expect(screen.getByText("Unknown location")).toBeInTheDocument();
    expect(screen.getByText("Active · 29 Aug 2026")).toBeInTheDocument();
    expect(screen.getByText("Past · 28 Aug 2026")).toBeInTheDocument();
    expect(screen.queryByText(/Showing the latest/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide bans" }));
    expect(screen.queryByText("NoClip")).not.toBeInTheDocument();
  });

  it("says how many bans exist when only the newest ten are listed", () => {
    useLivePlayerStatsMock.mockReturnValue(stats({ globalBanCount: 23 }));
    open();

    fireEvent.click(screen.getByRole("button", { name: "Show bans" }));

    expect(screen.getByText("Showing the latest 10 of 23 bans.")).toBeInTheDocument();
  });

  it("hides the bans again after the popover was closed", () => {
    useLivePlayerStatsMock.mockReturnValue(stats());
    open();
    fireEvent.click(screen.getByRole("button", { name: "Show bans" }));
    expect(screen.getByText("NoClip")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View stats for Test Player" }));
    fireEvent.click(screen.getByRole("button", { name: "View stats for Test Player" }));

    expect(screen.queryByText("NoClip")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show bans" })).toBeInTheDocument();
  });

  it("marks players without a global Wails ban as safe", () => {
    useLivePlayerStatsMock.mockReturnValue(stats({ globalBanCount: 0, recentBans: [] }));
    open();

    expect(screen.getByText("Safe Player")).toHaveClass("border", "text-emerald-400");
    fireEvent.click(screen.getByRole("button", { name: "Show bans" }));
    expect(screen.getByText("No Wails bans found.")).toBeInTheDocument();
  });

  it("shows this server's note and other servers' notes with only a country", () => {
    useLivePlayerStatsMock.mockReturnValue(
      stats({
        notes: [
          { id: "n1", text: "Warned about boosting", updatedAt: "2026-10-17T10:00:00.000Z", own: true, author: "member", country: "DE" },
          { id: "n2", text: "Menu user", updatedAt: "2026-10-20T10:00:00.000Z", own: false, author: null, country: "US" },
        ],
      }),
    );
    open();

    expect(screen.getByText("Warned about boosting")).toBeInTheDocument();
    expect(screen.getByText("Your server · member")).toBeInTheDocument();
    expect(screen.getByText("Menu user")).toBeInTheDocument();
    expect(screen.getByText("Another server")).toBeInTheDocument();
    expect(screen.getByText("United States")).toBeInTheDocument();
    expect(screen.queryByText("No notes about this player yet.")).not.toBeInTheDocument();
  });

  it("offers the pencil only to staff who may write notes", () => {
    useLivePlayerStatsMock.mockReturnValue(stats());
    open();
    expect(screen.queryByRole("button", { name: "Add a note" })).not.toBeInTheDocument();
    expect(screen.getByText("No notes about this player yet.")).toBeInTheDocument();
    cleanup();

    useLivePlayerStatsMock.mockReturnValue(stats({ canEditNote: true }));
    open();
    expect(screen.getByRole("button", { name: "Add a note" })).toBeInTheDocument();
  });

  it("saves a note bound to the viewed connection", () => {
    useLivePlayerStatsMock.mockReturnValue(stats({ canEditNote: true }));
    open();

    fireEvent.click(screen.getByRole("button", { name: "Add a note" }));
    fireEvent.change(screen.getByLabelText("Note about this player"), { target: { value: "  Uses a menu  " } });
    expect(screen.getByText("15/200")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));

    expect(saveMutate).toHaveBeenCalledWith(
      { ...target, text: "Uses a menu" },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    );
  });

  it("refuses insults, links and overlong notes before asking the server", () => {
    useLivePlayerStatsMock.mockReturnValue(stats({ canEditNote: true }));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Add a note" }));
    const field = screen.getByLabelText("Note about this player");

    fireEvent.change(field, { target: { value: "what a f u c k e r" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Please keep the note free of insults and profanity.");

    fireEvent.change(field, { target: { value: "join discord.gg/abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Links and invites are not allowed in notes.");

    fireEvent.change(field, { target: { value: "a".repeat(201) } });
    expect(screen.getByText("201/200")).toHaveClass("text-destructive");
    expect(screen.getByRole("button", { name: "Save note" })).toBeDisabled();
    expect(saveMutate).not.toHaveBeenCalled();
  });

  it("edits and deletes this server's own note", () => {
    useLivePlayerStatsMock.mockReturnValue(
      stats({
        canEditNote: true,
        notes: [
          { id: "n1", text: "Warned about boosting", updatedAt: "2026-10-17T10:00:00.000Z", own: true, author: "member", country: "DE" },
          { id: "n2", text: "Menu user", updatedAt: "2026-10-20T10:00:00.000Z", own: false, author: null, country: "US" },
        ],
      }),
    );
    open();

    fireEvent.click(screen.getByRole("button", { name: "Edit note" }));
    expect(screen.getByLabelText("Note about this player")).toHaveValue("Warned about boosting");
    expect(screen.getByText("Menu user")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete note" }));

    expect(deleteMutate).toHaveBeenCalledWith(
      target,
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    );
  });

  it("shows the server's message when saving fails", async () => {
    useLivePlayerStatsMock.mockReturnValue(stats({ canEditNote: true }));
    const { ApiError } = await import("@/lib/api/client");
    saveMutate.mockImplementation((_input, options) => {
      options.onError(new ApiError(400, "invalid_note", { message: "Links and invites are not allowed in notes." }));
    });
    open();

    fireEvent.click(screen.getByRole("button", { name: "Add a note" }));
    fireEvent.change(screen.getByLabelText("Note about this player"), { target: { value: "fine note" } });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Links and invites are not allowed in notes.");
  });

  describe("translation", () => {
    const foreignNote = {
      notes: [{ id: "n2", text: "Benutzt ein Mod-Menü", updatedAt: "2026-10-20T10:00:00.000Z", own: false, author: null, country: "AT" }],
    };

    it("offers no translate button without browser support", async () => {
      useLivePlayerStatsMock.mockReturnValue(stats(foreignNote));
      open();

      await waitFor(() => expect(screen.getByText("Benutzt ein Mod-Menü")).toBeInTheDocument());
      expect(detectNoteLanguageMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: /Translate/ })).not.toBeInTheDocument();
    });

    it("translates a note in another language to English and can show the original again", async () => {
      translationSupportedMock.mockReturnValue(true);
      detectNoteLanguageMock.mockResolvedValue({ kind: "foreign", language: "de" });
      translateNoteToEnglishMock.mockResolvedValue("Uses a mod menu");
      useLivePlayerStatsMock.mockReturnValue(stats(foreignNote));
      open();

      fireEvent.click(await screen.findByRole("button", { name: "Translate to English" }));

      expect(await screen.findByText("Uses a mod menu")).toBeInTheDocument();
      expect(translateNoteToEnglishMock).toHaveBeenCalledWith("Benutzt ein Mod-Menü", "de");
      expect(screen.queryByText("Benutzt ein Mod-Menü")).not.toBeInTheDocument();
      expect(screen.getByText("Translated to English by your browser.")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Show original" }));
      expect(screen.getByText("Benutzt ein Mod-Menü")).toBeInTheDocument();
    });

    it("hides the button for a note that is already English", async () => {
      translationSupportedMock.mockReturnValue(true);
      detectNoteLanguageMock.mockResolvedValue({ kind: "english" });
      useLivePlayerStatsMock.mockReturnValue(stats(foreignNote));
      open();

      await waitFor(() => expect(detectNoteLanguageMock).toHaveBeenCalled());
      expect(screen.queryByRole("button", { name: /Translate/ })).not.toBeInTheDocument();
    });

    it("tells an unsure reader when a click finds the note is English", async () => {
      translationSupportedMock.mockReturnValue(true);
      detectNoteLanguageMock.mockImplementation(async (_text: string, download: boolean) =>
        download ? { kind: "english" } : { kind: "unknown" },
      );
      useLivePlayerStatsMock.mockReturnValue(stats(foreignNote));
      open();

      fireEvent.click(await screen.findByRole("button", { name: "Translate to English" }));

      expect(await screen.findByText("This note is already in English.")).toBeInTheDocument();
      expect(translateNoteToEnglishMock).not.toHaveBeenCalled();
    });
  });
});
