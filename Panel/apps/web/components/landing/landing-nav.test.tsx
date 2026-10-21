import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LandingNav } from "./landing-nav";

const authMocks = vi.hoisted(() => ({
  useSession: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
  useSession: authMocks.useSession,
}));

describe("LandingNav session actions", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("keeps an authenticated user connected to the dashboard from every public page", () => {
    authMocks.useSession.mockReturnValue({
      data: { user: { id: "user-1" } },
      isPending: false,
    });

    render(<LandingNav />);

    expect(screen.getByRole("link", { name: /dashboard/i })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByRole("link", { name: "Log in" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Register" })).not.toBeInTheDocument();
  });

  it("shows login and registration only to guests", () => {
    authMocks.useSession.mockReturnValue({ data: null, isPending: false });

    render(<LandingNav />);

    expect(screen.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: "Register" })).toHaveAttribute("href", "/register");
    expect(screen.queryByRole("link", { name: /dashboard/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Get access" })).toHaveAttribute("href", "/#access");
    expect(screen.queryByText(/fight chat control/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/recommended privacy tools/i)).not.toBeInTheDocument();
  });

  it("does not flash guest actions while the existing session is loading", () => {
    authMocks.useSession.mockReturnValue({ data: null, isPending: true });

    render(<LandingNav />);

    expect(screen.getByTestId("public-session-loading")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Log in" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Register" })).not.toBeInTheDocument();
  });

  it("lets other pages point Get access somewhere else", () => {
    authMocks.useSession.mockReturnValue({ data: null, isPending: false });

    render(<LandingNav accessHref="/shop" />);

    expect(screen.getByRole("link", { name: "Get access" })).toHaveAttribute("href", "/shop");
  });
});
