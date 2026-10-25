import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LICENSE_CONFIGURATION, defaultLegacyDetectionPolicy } from "@/lib/types";
import ConfigurationPage from "./page";

const { save } = vi.hoisted(() => ({ save: vi.fn().mockResolvedValue({}) }));
vi.mock("next/navigation", () => ({ useParams: () => ({ serverId: "server-1" }) }));
vi.mock("@/lib/queries", () => ({
  useConfiguration: () => ({ data: { ...DEFAULT_LICENSE_CONFIGURATION, Teleport: true }, isLoading: false }),
  useLicense: () => ({ data: { serverName: "Test server", serverIp: null }, isLoading: false }),
  useLicenseSettings: () => ({
    data: { TeleportDetectionThreshold: 2, LegacyDetectionPolicy: defaultLegacyDetectionPolicy() },
    isLoading: false,
  }),
  useUpdateLicenseSettings: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdatePolicy: () => ({ mutateAsync: save, isPending: false }),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
async function openSettings(user: ReturnType<typeof userEvent.setup>, label: string) {
  const trigger = screen.getByLabelText(label);
  if (trigger.getAttribute("aria-expanded") !== "true") await user.click(trigger);
}

describe("Detection settings", () => {
  it("starts with an empty camera whitelist, saves exact pairs and clears them", async () => {
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    await openSettings(user, "Edit Anti FreeCam settings");
    const input = await screen.findByLabelText("Whitelisted cameras");
    expect(input).toHaveValue("");
    expect(within(screen.getByRole("dialog")).getByText("No items added")).toBeInTheDocument();
    fireEvent.paste(input, { clipboardData: { getData: () => "shop:DEFAULT_SCRIPTED_CAMERA, shop:default_scripted_camera, *:camera" } });
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({ LegacyDetectionPolicy: expect.objectContaining({ FreeCamWhitelist: ["shop:default_scripted_camera"] }) }),
    })));
    await waitFor(() => expect(screen.getByText("Save changes", { selector: "button" })).toBeDisabled());
    await openSettings(user, "Edit Anti FreeCam settings");
    const restored = await screen.findByLabelText("Whitelisted cameras");
    fireEvent.change(restored, { target: { value: "shop:DEFAULT_SCRIPTED_CAMERA" } });
    fireEvent.keyDown(restored, { key: "Enter" });
    await openSettings(user, "Edit Anti FreeCam settings");
    await user.click(within(screen.getByRole("dialog")).getByText("Clear All", { selector: "button" }));
    await openSettings(user, "Edit Anti FreeCam settings");
    expect(within(screen.getByRole("dialog")).getByText("No items added")).toBeInTheDocument();
  }, 10_000);

  it("defaults the connection toast on and persists an explicit off value", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "Wails Connection Logs" } });
    const toggle = screen.getByRole("switch", { name: "Wails Connection Logs" });
    expect(toggle).toBeChecked();
    expect(screen.getByLabelText("More information about Wails Connection Logs")).toBeInTheDocument();
    await user.click(toggle);
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ settings: expect.objectContaining({ WailsConnectionLogs: false }) })));
  });

  it("uses a themed Teleport select, saves the threshold, and restores saved values on cancel", async () => {
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    expect(screen.getAllByLabelText(/^Edit .* settings$/)).toHaveLength(2);
    await openSettings(user, "Edit Teleport settings");
    const threshold = await screen.findByLabelText("Detections before ban");
    expect(threshold).toHaveTextContent("2");
    expect(threshold).toHaveAttribute("aria-expanded", "false");
    threshold.focus();
    await user.keyboard("[Space]");
    await waitFor(() => expect(threshold).toHaveAttribute("data-popup-open"));
    const four = await screen.findByRole("option", { name: "4" });
    expect(four).toHaveClass("data-[highlighted]:bg-primary");
    await user.keyboard("4[Enter]");
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      configuration: expect.objectContaining({ Teleport: true }),
      settings: expect.objectContaining({ TeleportDetectionThreshold: 4 }),
    })));
    await waitFor(() => expect(screen.getByText("Save changes", { selector: "button" })).toBeDisabled());
    await openSettings(user, "Edit Teleport settings");
    const restored = await screen.findByLabelText("Detections before ban");
    expect(restored).toHaveTextContent("2");
    restored.focus();
    await user.keyboard("[Space]5[Enter]");
    await user.click(screen.getByText("Cancel changes", { selector: "button" }));
    await openSettings(user, "Edit Teleport settings");
    expect(await screen.findByLabelText("Detections before ban")).toHaveTextContent("2");
    expect(save).toHaveBeenCalledTimes(1);
  }, 10_000);

  it("adds exact names, removes entries and saves the whitelist", async () => {
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "AntiLuaMenu" } });
    await openSettings(user, "Edit Anti Lua Menu settings");
    const input = await screen.findByLabelText("Whitelisted names");
    fireEvent.paste(input, { clipboardData: { getData: () => "CommonMenu, commonmenu, other_texture" } });
    await openSettings(user, "Edit Anti Lua Menu settings");
    await user.click(await screen.findByLabelText("Remove other_texture"));
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({ LegacyDetectionPolicy: expect.objectContaining({ LuaMenuWhitelist: ["commonmenu"] }) }),
    })));
  }, 10_000);

  it("edits the vehicle km/h margin and blocks invalid values before saving", async () => {
    const user = userEvent.setup();
    render(<ConfigurationPage />);
    fireEvent.change(screen.getByPlaceholderText("Search configuration options..."), { target: { value: "AntiVehicleModifications" } });
    await openSettings(user, "Edit Anti-Vehicle Modifications settings");
    const input = await screen.findByLabelText("Extra speed margin (km/h)");
    expect(input).toHaveValue(null);
    fireEvent.change(input, { target: { value: "501" } });
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    expect(save).not.toHaveBeenCalled();
    await openSettings(user, "Edit Anti-Vehicle Modifications settings");
    fireEvent.change(await screen.findByLabelText("Extra speed margin (km/h)"), { target: { value: "75" } });
    await user.click(screen.getByText("Save changes", { selector: "button" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({ LegacyDetectionPolicy: expect.objectContaining({ VehicleSpeedToleranceKmh: 75 }) }),
    })));
  }, 10_000);
});
