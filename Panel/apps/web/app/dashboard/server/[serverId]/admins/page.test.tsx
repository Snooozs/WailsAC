import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { lookup } = vi.hoisted(() => ({
  lookup: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useParams: () => ({ serverId: "server-1" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/page-header", () => ({
  PageHeader: ({ actions }: { actions?: ReactNode }) => <div>{actions}</div>,
}));
vi.mock("@/lib/queries", () => ({
  useMembers: () => ({ data: [], isLoading: false }),
  useRemoveMember: () => ({ mutate: vi.fn() }),
  useUpdateMemberPermissions: () => ({ mutate: vi.fn(), isPending: false }),
  useAddMember: () => ({ mutate: vi.fn(), isPending: false }),
  useLookupDiscordUser: (_licenseId: string, query: string) => lookup(query),
}));

import AdminsPage from "./page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Add admin preview", () => {
  it("shows the Discord ID the invitation will be bound to, next to the name", () => {
    lookup.mockImplementation((query: string) => query
      ? {
          data: {
            id: "1263091979307454496",
            username: "target.user",
            displayName: "Target User",
            avatar: null,
          },
          isFetching: false,
          isError: false,
        }
      : { data: undefined, isFetching: false, isError: false });
    render(<AdminsPage />);

    fireEvent.click(screen.getByRole("button", { name: /Add admin/ }));
    fireEvent.change(screen.getByPlaceholderText("123456789012345678 or username"), {
      target: { value: "target.user" },
    });

    expect(screen.getByText("Target User")).toBeInTheDocument();
    expect(screen.getByText("@target.user")).toBeInTheDocument();
    expect(screen.getByText("Discord ID 1263091979307454496")).toBeInTheDocument();
  });
});

describe("In-game panel permission", () => {
  it("is its own checkbox that ALL neither includes nor clears", () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    lookup.mockReturnValue({ data: undefined, isFetching: false, isError: false });
    render(<AdminsPage />);
    fireEvent.click(screen.getByRole("button", { name: /Add admin/ }));

    const ingame = screen.getByRole("checkbox", { name: /In-game panel/ });
    const all = screen.getByRole("checkbox", { name: /All dashboard permissions/ });
    expect(ingame).not.toBeChecked();

    fireEvent.click(ingame);
    expect(ingame).toBeChecked();
    fireEvent.click(all);
    expect(all).toBeChecked();
    expect(ingame).toBeChecked();
    fireEvent.click(all);
    expect(all).not.toBeChecked();
    expect(ingame).toBeChecked();
  });
});
