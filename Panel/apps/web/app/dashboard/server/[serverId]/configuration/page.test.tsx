import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Teleport settings", () => {
  it("offers one pencil, saves the selected threshold, and restores saved values on cancel", async () => {
    render(<ConfigurationPage />);
    expect(screen.getAllByLabelText(/^Edit .* settings$/)).toHaveLength(1);
    fireEvent.click(screen.getByLabelText("Edit Teleport settings"));
    const threshold = await screen.findByLabelText("Detections before ban");
    expect(threshold).toHaveValue("2");
    fireEvent.change(threshold, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      configuration: expect.objectContaining({ Teleport: true }),
      settings: expect.objectContaining({ TeleportDetectionThreshold: 4 }),
    })));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled());
    fireEvent.click(screen.getByLabelText("Edit Teleport settings"));
    const restored = await screen.findByLabelText("Detections before ban");
    expect(restored).toHaveValue("2");
    fireEvent.change(restored, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel changes" }));
    fireEvent.click(screen.getByLabelText("Edit Teleport settings"));
    expect(await screen.findByLabelText("Detections before ban")).toHaveValue("2");
    expect(save).toHaveBeenCalledTimes(1);
  }, 10_000);
});
