import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_COUNTRIES_SETTING_MIN_VERSION,
  ANTI_ESP_SETTING_MIN_VERSION,
  BAN_HOLOGRAM_SETTING_MIN_VERSION,
  BLOCKED_IPS_SETTING_MIN_VERSION,
  CONFIGURATION_KEYS_SINCE_WIDE_POLICY,
  DEFAULT_LICENSE_CONFIGURATION,
  LEGACY_CONFIGURATION_KEY_LIMIT,
  defaultLegacyDetectionPolicy,
} from "@wails/types";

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
  it("sends BanHologram only as an explicit false and only to resources that know the key", async () => {
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
      settings: { BanHologram: false },
    });
    const older = await loadLicensePolicySnapshot("license-1", BAN_HOLOGRAM_SETTING_MIN_VERSION.replace(/\d+$/, (patch) => String(Number(patch) - 1)));
    const unknown = await loadLicensePolicySnapshot("license-1");
    const current = await loadLicensePolicySnapshot("license-1", BAN_HOLOGRAM_SETTING_MIN_VERSION);
    expect(older?.runtimeSettings).not.toHaveProperty("BanHologram");
    expect(unknown?.runtimeSettings).not.toHaveProperty("BanHologram");
    expect(current?.runtimeSettings.BanHologram).toBe(false);

    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
      settings: { BanHologram: true },
    });
    const enabled = await loadLicensePolicySnapshot("license-1", BAN_HOLOGRAM_SETTING_MIN_VERSION);
    expect(enabled?.runtimeSettings).not.toHaveProperty("BanHologram");
  });
  it("sends AntiESP only as an explicit true and only to resources that know the key", async () => {
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
      settings: { AntiESP: true },
    });
    const older = await loadLicensePolicySnapshot("license-1", ANTI_ESP_SETTING_MIN_VERSION.replace(/\d+$/, (patch) => String(Number(patch) - 1)));
    const unknown = await loadLicensePolicySnapshot("license-1");
    const current = await loadLicensePolicySnapshot("license-1", ANTI_ESP_SETTING_MIN_VERSION);
    expect(older?.runtimeSettings).not.toHaveProperty("AntiESP");
    expect(unknown?.runtimeSettings).not.toHaveProperty("AntiESP");
    expect(current?.runtimeSettings.AntiESP).toBe(true);

    for (const stored of [{ AntiESP: false }, {}, { AntiESP: "true" }]) {
      dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
        settings: stored,
      });
      const off = await loadLicensePolicySnapshot("license-1", ANTI_ESP_SETTING_MIN_VERSION);
      expect(off?.runtimeSettings).not.toHaveProperty("AntiESP");
    }
  });
  it("sends AllowedCountries only when it is not empty and only to resources that know the key", async () => {
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
      settings: { AllowedCountries: ["us", "DE", "DE", "xyz", 5, ""] },
    });
    const older = await loadLicensePolicySnapshot("license-1", ALLOWED_COUNTRIES_SETTING_MIN_VERSION.replace(/\d+$/, (patch) => String(Number(patch) - 1)));
    const unknown = await loadLicensePolicySnapshot("license-1");
    const current = await loadLicensePolicySnapshot("license-1", ALLOWED_COUNTRIES_SETTING_MIN_VERSION);
    expect(older?.runtimeSettings).not.toHaveProperty("AllowedCountries");
    expect(unknown?.runtimeSettings).not.toHaveProperty("AllowedCountries");
    // Normalised: upper case, each once, sorted, nothing that is not a two-letter code.
    expect(current?.runtimeSettings.AllowedCountries).toEqual(["DE", "US"]);

    // An empty list means "everyone may join" and must never travel: an older resource would reject
    // the unknown key and a newer one reads absence as the same thing.
    for (const stored of [{ AllowedCountries: [] }, {}, { AllowedCountries: "DE" }, { AllowedCountries: [1, "x"] }]) {
      dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
        settings: stored,
      });
      const off = await loadLicensePolicySnapshot("license-1", ALLOWED_COUNTRIES_SETTING_MIN_VERSION);
      expect(off?.runtimeSettings).not.toHaveProperty("AllowedCountries");
    }
  });
  it("sends BlockedIPs only when it is not empty and only to resources that know the key", async () => {
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
      settings: { BlockedIPs: ["203.0.113.9", " 198.51.100.1 ", "203.0.113.9", "256.1.1.1", "01.2.3.4", "::1", "example.com", 5, ""] },
    });
    const older = await loadLicensePolicySnapshot("license-1", BLOCKED_IPS_SETTING_MIN_VERSION.replace(/\d+$/, (patch) => String(Number(patch) - 1)));
    const unknown = await loadLicensePolicySnapshot("license-1");
    const current = await loadLicensePolicySnapshot("license-1", BLOCKED_IPS_SETTING_MIN_VERSION);
    expect(older?.runtimeSettings).not.toHaveProperty("BlockedIPs");
    expect(unknown?.runtimeSettings).not.toHaveProperty("BlockedIPs");
    // Normalised: trimmed, each once, numeric order, nothing that is not a plain IPv4 address.
    expect(current?.runtimeSettings.BlockedIPs).toEqual(["198.51.100.1", "203.0.113.9"]);

    // An empty list blocks nobody and must never travel: an older resource would reject the unknown key.
    for (const stored of [{ BlockedIPs: [] }, {}, { BlockedIPs: "203.0.113.9" }, { BlockedIPs: [1, "x"] }]) {
      dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: { AntiFreeCam: true }, gameplayProofEnabled: false,
        settings: stored,
      });
      const off = await loadLicensePolicySnapshot("license-1", BLOCKED_IPS_SETTING_MIN_VERSION);
      expect(off?.runtimeSettings).not.toHaveProperty("BlockedIPs");
    }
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
  // Resources up to 0.3.71 fail auth outright on a policy with more than 128 keys (2026-09-27 the
  // 129th key took every connected server offline). A fully saved configuration must stay under it.
  it("never sends a pre-0.3.72 resource more detection keys than it accepts", async () => {
    const everyKey = Object.fromEntries(Object.keys(DEFAULT_LICENSE_CONFIGURATION).map((key) => [key, true]));
    dbMock.license.findUnique.mockResolvedValue({ policyRevision: 1, configuration: everyKey,
      gameplayProofEnabled: false, settings: {} });
    for (const version of ["0.3.70", "0.3.71", undefined]) {
      const older = await loadLicensePolicySnapshot("license-1", version);
      expect(Object.keys(older!.configuration).length).toBeLessThanOrEqual(LEGACY_CONFIGURATION_KEY_LIMIT);
      for (const key of CONFIGURATION_KEYS_SINCE_WIDE_POLICY) expect(older!.configuration).not.toHaveProperty(key);
    }
    const current = await loadLicensePolicySnapshot("license-1", "0.3.72");
    expect(Object.keys(current!.configuration).length).toBe(Object.keys(DEFAULT_LICENSE_CONFIGURATION).length);
    expect(current!.configuration.AntiNativeHookSpoof).toBe(true);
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
