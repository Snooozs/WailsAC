import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultLegacyDetectionPolicy } from "@wails/types";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    license: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@wails/database", () => ({
  db: dbMock,
}));

import {
  loadLicensePolicySnapshot,
  revalidateLicenseSession,
} from "./policy.js";

describe("authoritative ingress policy snapshots", () => {
  it("keeps camera settings away from pre-0.2.49 connections", async () => {
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
      settings: { WailsConnectionLogs: false, LegacyDetectionPolicy: { ...defaultLegacyDetectionPolicy(), FreeCamWhitelist: ["shop:DEFAULT_SCRIPTED_CAMERA"] } },
    });
    const older = await loadLicensePolicySnapshot("license-1", "0.2.48");
    const current = await loadLicensePolicySnapshot("license-1", "0.2.49");
    expect(older?.legacyDetectionPolicy).not.toHaveProperty("FreeCamWhitelist");
    expect(older?.runtimeSettings).not.toHaveProperty("WailsConnectionLogs");
    expect(current?.legacyDetectionPolicy.FreeCamWhitelist).toEqual(["shop:DEFAULT_SCRIPTED_CAMERA"]);
    expect(current?.runtimeSettings.WailsConnectionLogs).toBe(false);
  });
  it("gates the new client detection settings on the authenticated resource version", async () => {
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1,
      configuration: { AntiLuaMenu: true, AntiVehicleModifications: true }, gameplayProofEnabled: false,
      settings: { LegacyDetectionPolicy: { ...defaultLegacyDetectionPolicy(), LuaMenuWhitelist: ["commonmenu"], VehicleSpeedToleranceKmh: 75 } },
    });
    const older = await loadLicensePolicySnapshot("license-1", "0.2.47");
    const current = await loadLicensePolicySnapshot("license-1", "0.2.48");
    expect(older?.legacyDetectionPolicy).not.toHaveProperty("LuaMenuWhitelist");
    expect(older?.legacyDetectionPolicy).not.toHaveProperty("VehicleSpeedToleranceKmh");
    expect(current?.legacyDetectionPolicy).toMatchObject({ LuaMenuWhitelist: ["commonmenu"], VehicleSpeedToleranceKmh: 75 });
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads revision and every policy component in one query", async () => {
    dbMock.license.findUnique.mockResolvedValue({
      policyRevision: 12,
      configuration: {
        Teleport: true,
        NoClip: false,
        AntiVanity: false,
        LegacyDetectionSuite: true,
      },
      settings: {
        EnableBans: true,
        MainWebhook: "https://discord.com/api/webhooks/private",
      },
      gameplayProofEnabled: false,
    });

    await expect(loadLicensePolicySnapshot("license-1")).resolves.toEqual({
      policyRevision: 12,
      configuration: { Teleport: true, NoClip: false },
      runtimeSettings: expect.objectContaining({ EnableBans: true }),
      gameplayProofEnabled: false,
      legacyDetectionPolicy: expect.objectContaining({
        ProjectilesLimitIn5Seconds: 8,
        VehicleWindowMs: 5000,
      }),
    });
    expect(dbMock.license.findUnique).toHaveBeenCalledWith({
      where: { id: "license-1" },
      select: {
        policyRevision: true,
        configuration: true,
        settings: true,
        gameplayProofEnabled: true,
      },
    });
  });

  it("does not expose Panel-only settings", async () => {
    dbMock.license.findUnique.mockResolvedValue({
      policyRevision: 2,
      configuration: { Teleport: true },
      settings: { MainWebhook: "https://discord.com/api/webhooks/private" },
      gameplayProofEnabled: true,
    });

    const snapshot = await loadLicensePolicySnapshot("license-1");
    expect(snapshot?.runtimeSettings).not.toHaveProperty("MainWebhook");
  });

  it("returns null when the license disappeared", async () => {
    dbMock.license.findUnique.mockResolvedValue(null);
    await expect(loadLicensePolicySnapshot("missing")).resolves.toBeNull();
  });

  it("sends the Teleport threshold only to a compatible authenticated resource version", async () => {
    dbMock.license.findUnique.mockResolvedValue({
      policyRevision: 3,
      configuration: { Teleport: true },
      settings: { TeleportDetectionThreshold: 4 },
      gameplayProofEnabled: false,
    });
    const older = await loadLicensePolicySnapshot("license-1", "0.2.46");
    const current = await loadLicensePolicySnapshot("license-1", "0.2.47");
    expect(older?.runtimeSettings).not.toHaveProperty("TeleportDetectionThreshold");
    expect(current?.runtimeSettings.TeleportDetectionThreshold).toBe(4);
    expect(older?.configuration).toEqual(current?.configuration);
  });

  it("refreshes the active License row when trust-boundary fields still match", async () => {
    const current = {
      id: "license-1",
      isBanned: false,
      expiresAt: new Date(Date.now() + 60_000),
      serverIp: "203.0.113.7",
      policyRevision: 4,
    };
    dbMock.license.findUnique.mockResolvedValue(current);

    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7")
    ).resolves.toBe(current);
    expect(dbMock.license.findUnique).toHaveBeenCalledWith({
      where: { serverIp: "203.0.113.7" },
    });
  });

  it.each([
    { isBanned: true, expiresAt: null, serverIp: "203.0.113.7" },
    { isBanned: false, expiresAt: new Date(Date.now() - 1_000), serverIp: "203.0.113.7" },
    { isBanned: false, expiresAt: null, serverIp: "198.51.100.8" },
    { isBanned: false, expiresAt: null, serverIp: null },
  ])("rejects heartbeat reconciliation after license trust drift: %o", async (current) => {
    dbMock.license.findUnique.mockResolvedValue(
      current.serverIp === "203.0.113.7"
        ? {
            id: "license-1",
            ...current,
          }
        : null
    );
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7")
    ).resolves.toBeNull();
  });

  it("propagates a database failure to the upgrade safety wrapper", async () => {
    dbMock.license.findUnique.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7")
    ).rejects.toThrow("database unavailable");
  });
});
