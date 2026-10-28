import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { enable, verifyTotp, disable, toastSuccess, toastError, sessionUser, updateUser } = vi.hoisted(() => ({
  updateUser: vi.fn(),
  enable: vi.fn(),
  verifyTotp: vi.fn(),
  disable: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  sessionUser: { username: "ryan", email: "ryan@example.invalid", twoFactorEnabled: false },
}));

vi.mock("@/lib/auth-client", () => ({
  authClient: { twoFactor: { enable, verifyTotp, disable }, updateUser },
  useSession: () => ({ data: { user: sessionUser } }),
}));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(async () => "data:image/png;base64,AAAA") } }));
vi.mock("@/components/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/components/email-preferences-card", () => ({ EmailPreferencesCard: () => null }));

// jsdom has no ResizeObserver; input-otp needs one to mount the code field.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

import AccountPage from "./page";

const setup = {
  totpURI: "otpauth://totp/Wails:ryan?secret=ABC",
  backupCodes: ["AAAAA-11111", "BBBBB-22222"],
};

const invalidPassword = {
  data: null,
  error: { code: "INVALID_PASSWORD", message: "Invalid password", status: 400, statusText: "Bad Request" },
};

function passwordInput() {
  return document.querySelector<HTMLInputElement>('input[type="password"]');
}

function otpInput() {
  return document.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]');
}

describe("AccountPage profile", () => {
  afterEach(cleanup);

  it("shows the Discord handle read-only and offers no way to save a different one", () => {
    render(<AccountPage />);

    const username = screen.getByDisplayValue("ryan") as HTMLInputElement;
    expect(username.readOnly).toBe(true);
    fireEvent.change(username, { target: { value: "someone-else" } });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe("AccountPage two-factor setup", () => {
  afterEach(() => {
    cleanup();
    enable.mockReset();
    verifyTotp.mockReset();
    disable.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    sessionUser.twoFactorEnabled = false;
  });

  it("starts setup without a password for Discord-only accounts and keeps the backup codes visible", async () => {
    enable.mockResolvedValueOnce({ data: setup, error: null });
    verifyTotp.mockResolvedValueOnce({ data: { status: true }, error: null });
    render(<AccountPage />);

    fireEvent.click(screen.getByRole("button", { name: "Enable" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByAltText("TOTP QR-Code")).toBeInTheDocument();
    expect(enable).toHaveBeenCalledWith({ password: undefined });
    expect(passwordInput()).toBeNull();

    fireEvent.change(otpInput()!, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(verifyTotp).toHaveBeenCalledWith({ code: "123456" }));
    expect(await screen.findByText("Save your backup codes")).toBeInTheDocument();
    expect(screen.getByText("AAAAA-11111")).toBeInTheDocument();
    expect(screen.getByText("BBBBB-22222")).toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalledWith("2FA enabled");
  });

  it("asks for the account password only after the server says one is needed", async () => {
    enable
      .mockResolvedValueOnce(invalidPassword)
      .mockResolvedValueOnce({ data: setup, error: null });
    render(<AccountPage />);

    fireEvent.click(screen.getByRole("button", { name: "Enable" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Confirm your password to begin.")).toBeInTheDocument();
    expect(enable).toHaveBeenNthCalledWith(1, { password: undefined });
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    fireEvent.change(passwordInput()!, { target: { value: "correct horse" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByAltText("TOTP QR-Code")).toBeInTheDocument();
    expect(enable).toHaveBeenNthCalledWith(2, { password: "correct horse" });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps the password step and reports a wrong password", async () => {
    enable.mockResolvedValue(invalidPassword);
    render(<AccountPage />);

    fireEvent.click(screen.getByRole("button", { name: "Enable" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Confirm your password to begin.");

    fireEvent.change(passwordInput()!, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Incorrect password"));
    expect(passwordInput()).not.toBeNull();
    expect(verifyTotp).not.toHaveBeenCalled();
  });

  it("turns 2FA off without a password for Discord-only accounts", async () => {
    sessionUser.twoFactorEnabled = true;
    disable.mockResolvedValueOnce({ data: { status: true }, error: null });
    render(<AccountPage />);

    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    const confirmButtons = await screen.findAllByRole("button", { name: "Disable" });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(disable).toHaveBeenCalledWith({ password: undefined }));
    expect(toastSuccess).toHaveBeenCalledWith("2FA disabled");
  });
});
