import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  DEFAULT_LICENSE_CONFIGURATION,
  WEBHOOK_MASKED_VALUE,
  defaultLegacyDetectionPolicy,
} from "@/lib/types";
import ConfigurationPage from "./page";

const { save, viewer } = vi.hoisted(() => ({
  save: vi.fn().mockResolvedValue({}),
  viewer: { owner: false, platformAdmin: false, webhook: "" },
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ serverId: "server-1" }) }));
vi.mock("@/lib/queries", () => ({
  useConfiguration: () => ({ data: { ...DEFAULT_LICENSE_CONFIGURATION }, isLoading: false }),
  useLicense: () => ({
    data: {
      serverName: "Test server",
      serverIp: null,
      viewerIsOwner: viewer.owner,
      viewerIsPlatformAdmin: viewer.platformAdmin,
    },
    isLoading: false,
  }),
  useLicenseSettings: () => ({
    data: {
      TeleportDetectionThreshold: 2,
      EnableDiscordLogs: true,
      ShowIpAddress: false,
      MainWebhook: viewer.webhook,
      EntitiesWebhook: "",
      BanMessage: "You have been banned from this server.",
      IgnoredScripts: ["my_resource"],
      BlockedIPs: ["203.0.113.7"],
      LegacyDetectionPolicy: {
        ...defaultLegacyDetectionPolicy(),
        IgnoredEvents: ["owner:event"],
      },
    },
    isLoading: false,
  }),
  useUpdateLicenseSettings: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdatePolicy: () => ({ mutateAsync: save, isPending: false }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  Object.assign(viewer, { owner: false, platformAdmin: false, webhook: "" });
});

async function toggleConnectionLogsAndSave() {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const user = userEvent.setup();
  fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), {
    target: { value: "Wails Connection Logs" },
  });
  await user.click(screen.getByRole("switch", { name: "Wails Connection Logs" }));
  await user.click(screen.getByText("Save changes", { selector: "button" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  return save.mock.calls[0]![0] as { settings: Record<string, unknown> };
}

describe("owner-only settings in the dashboard", () => {
  it("shows a member whether a webhook is set but never offers the value, and never posts it back", async () => {
    viewer.webhook = WEBHOOK_MASKED_VALUE;
    render(<ConfigurationPage />);

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "webhook" } });
    expect(screen.getByText(/Configured · only the server owner/)).toBeInTheDocument();
    expect(screen.getAllByText(/Not set · only the server owner/).length).toBeGreaterThan(0);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByDisplayValue(WEBHOOK_MASKED_VALUE)).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Enable Discord logs" } });
    expect(screen.getByRole("switch", { name: "Enable Discord logs" })).toHaveAttribute("aria-disabled", "true");

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "" } });
    const payload = await toggleConnectionLogsAndSave();
    expect(payload.settings).not.toHaveProperty("MainWebhook");
    expect(payload.settings).not.toHaveProperty("EntitiesWebhook");
    expect(JSON.stringify(payload)).not.toContain(WEBHOOK_MASKED_VALUE);
    expect(payload.settings).toMatchObject({ WailsConnectionLogs: false });
  }, 15_000);

  it("keeps the event ignore list read-only for a member", () => {
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Ignored Events" } });
    expect(screen.getByText("owner:event")).toBeInTheDocument();
    expect(screen.getByText("Only the server owner can change this list.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Remove owner:event")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear All" })).toBeNull();
  });

  it("keeps the blocked IP list read-only for a member", () => {
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Block custom IPs" } });
    expect(screen.getByText("203.0.113.7")).toBeInTheDocument();
    expect(screen.getByText("Only the server owner can change this list.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Remove 203.0.113.7")).toBeNull();
    expect(screen.queryByPlaceholderText("Add an IP address, or paste a comma/newline separated list...")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear All" })).toBeNull();
  });

  it("lets the owner add IPv4 addresses, refuses anything else and saves the list", async () => {
    viewer.owner = true;
    vi.stubGlobal("PointerEvent", MouseEvent);
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Block custom IPs" } });
    const input = screen.getByPlaceholderText("Add an IP address, or paste a comma/newline separated list...");

    for (const bad of ["::1", "example.com", "256.1.1.1", "01.2.3.4", "203.0.113.0/24"]) {
      await user.type(input, bad);
      await user.click(screen.getByRole("button", { name: "Add" }));
      expect(screen.queryByText(bad)).toBeNull();
      await user.clear(input);
    }
    expect(screen.getByText("1 / 256 items")).toBeInTheDocument();

    await user.type(input, "203.0.113.9");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("203.0.113.9")).toBeInTheDocument();
    // The stored address is not added a second time.
    await user.type(input, "203.0.113.7");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getAllByText("203.0.113.7")).toHaveLength(1);

    await user.click(screen.getByText("Save changes", { selector: "button" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = save.mock.calls[0]![0] as { settings: Record<string, unknown> };
    expect(payload.settings.BlockedIPs).toEqual(["203.0.113.7", "203.0.113.9"]);
  }, 20_000);

  it("lets the owner see and edit the webhook and the lists", async () => {
    viewer.owner = true;
    viewer.webhook = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz";
    render(<ConfigurationPage />);

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "webhook" } });
    const field = document.querySelector<HTMLInputElement>("#setting-MainWebhook");
    expect(field).not.toBeNull();
    expect(field!.value).toBe(viewer.webhook);

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Enable Discord logs" } });
    expect(screen.getByRole("switch", { name: "Enable Discord logs" })).not.toHaveAttribute("aria-disabled", "true");

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Ignored Events" } });
    expect(screen.getByLabelText("Remove owner:event")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "" } });
    const payload = await toggleConnectionLogsAndSave();
    expect(payload.settings).toMatchObject({ MainWebhook: viewer.webhook });
  }, 15_000);

  it("treats a platform admin like the owner", () => {
    viewer.platformAdmin = true;
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Enable Discord logs" } });
    expect(screen.getByRole("switch", { name: "Enable Discord logs" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("counts the ban message in bytes and refuses to save one the resource would reject", async () => {
    viewer.owner = true;
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Ban message" } });
    const input = document.querySelector<HTMLInputElement>("#setting-BanMessage")!;
    fireEvent.change(input, { target: { value: "я".repeat(257) } });
    expect(screen.getByText(/514 \/ 512 bytes/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "" } });
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    expect(save).not.toHaveBeenCalled();
  });
});
