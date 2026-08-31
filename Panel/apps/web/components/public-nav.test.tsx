import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PublicNav } from "./public-nav";

const authMocks = vi.hoisted(() => ({
  useSession: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: authMocks.useSession,
}));

describe("PublicNav session actions", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("keeps an authenticated user connected to the dashboard from every public page", () => {
    authMocks.useSession.mockReturnValue({
      data: { user: { id: "user-1" } },
      isPending: false,
    });

    render(<PublicNav />);

    expect(screen.getByRole("button", { name: /dashboard/i })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByRole("button", { name: "Login" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Register" })).not.toBeInTheDocument();
  });

  it("shows login and registration only to guests", () => {
    authMocks.useSession.mockReturnValue({ data: null, isPending: false });

    render(<PublicNav />);

    expect(screen.getByRole("button", { name: "Login" })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("button", { name: "Register" })).toHaveAttribute("href", "/register");
    expect(screen.queryByRole("button", { name: /dashboard/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/fight chat control/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/recommended privacy tools/i)).not.toBeInTheDocument();
  });

  it("does not flash guest actions while the existing session is loading", () => {
    authMocks.useSession.mockReturnValue({ data: null, isPending: true });

    render(<PublicNav />);

    expect(screen.getByTestId("public-session-loading")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Login" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Register" })).not.toBeInTheDocument();
  });
});
