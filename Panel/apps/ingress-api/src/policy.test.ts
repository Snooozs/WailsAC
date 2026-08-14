import { beforeEach, describe, expect, it, vi } from "vitest";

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

  it("refreshes the active License row when trust-boundary fields still match", async () => {
    const current = {
      id: "license-1",
      isBanned: false,
      expiresAt: new Date(Date.now() + 60_000),
      serverIp: "203.0.113.7",
      installationKeyId: "a".repeat(64),
      policyRevision: 4,
    };
    dbMock.license.findUnique.mockResolvedValue(current);

    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7", "a".repeat(64))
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
            installationKeyId: "a".repeat(64),
            ...current,
          }
        : null
    );
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7", "a".repeat(64))
    ).resolves.toBeNull();
  });

  it("rejects a session after installation-key rotation", async () => {
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-1",
      isBanned: false,
      expiresAt: null,
      serverIp: "203.0.113.7",
      installationKeyId: "b".repeat(64),
    });
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7", "a".repeat(64))
    ).resolves.toBeNull();
  });

  it("revokes the current key as soon as an active rotation window opens", async () => {
    dbMock.license.findUnique.mockResolvedValue({
      id: "license-1",
      isBanned: false,
      expiresAt: null,
      serverIp: "203.0.113.7",
      installationKeyId: "a".repeat(64),
      installationPublicKey: "enrolled-public-key",
      installationRotationPending: true,
      installationEnrollmentExpiresAt: new Date(Date.now() + 60_000),
    });
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7", "a".repeat(64))
    ).resolves.toBeNull();
  });

  it("does not leave a license locked after an abandoned rotation window expires", async () => {
    const current = {
      id: "license-1",
      isBanned: false,
      expiresAt: null,
      serverIp: "203.0.113.7",
      installationKeyId: "a".repeat(64),
      installationPublicKey: "enrolled-public-key",
      installationRotationPending: true,
      installationEnrollmentExpiresAt: new Date(Date.now() - 1),
    };
    dbMock.license.findUnique.mockResolvedValue(current);
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7", "a".repeat(64))
    ).resolves.toBe(current);
  });

  it("propagates a database failure to the upgrade safety wrapper", async () => {
    dbMock.license.findUnique.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(
      revalidateLicenseSession("license-1", "203.0.113.7", "a".repeat(64))
    ).rejects.toThrow("database unavailable");
  });
});
