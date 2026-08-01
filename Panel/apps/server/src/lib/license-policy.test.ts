import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock, publishRequiredMock } = vi.hoisted(() => ({
  dbMock: {
    license: {
      update: vi.fn(),
    },
  },
  publishRequiredMock: vi.fn(),
}));

vi.mock("@wails/database", () => ({
  db: dbMock,
}));

vi.mock("../realtime/hub.js", () => ({
  publishDownstreamWakeupRequired: publishRequiredMock,
}));

import {
  licensePolicySnapshot,
  publishLicensePolicySnapshot,
  updateLicenseWithPolicyRevision,
} from "./license-policy.js";

const updatedLicense = {
  id: "license-1",
  policyRevision: 8,
  configuration: { Teleport: true, NoClip: false },
  settings: {
    EnableBans: true,
    MainWebhook: "https://discord.com/api/webhooks/secret",
  },
  gameplayProofEnabled: false,
};

describe("authoritative license policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.license.update.mockResolvedValue(updatedLicense);
    publishRequiredMock.mockResolvedValue(1);
  });

  it("increments policyRevision in the same database update as the policy mutation", async () => {
    await updateLicenseWithPolicyRevision(
      "license-1",
      { gameplayProofEnabled: false },
      true
    );

    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "license-1" },
      data: {
        gameplayProofEnabled: false,
        policyRevision: { increment: 1 },
      },
    });
  });

  it("does not increment the revision for metadata-only updates", async () => {
    await updateLicenseWithPolicyRevision(
      "license-1",
      { serverName: "Renamed" },
      false
    );

    expect(dbMock.license.update).toHaveBeenCalledWith({
      where: { id: "license-1" },
      data: { serverName: "Renamed" },
    });
  });

  it("publishes one complete snapshot and waits for Redis", async () => {
    let resolvePublish!: (value: number) => void;
    const pending = new Promise<number>((resolve) => {
      resolvePublish = resolve;
    });
    publishRequiredMock.mockReturnValue(pending);

    const publishing = publishLicensePolicySnapshot(updatedLicense as never);
    expect(publishRequiredMock).toHaveBeenCalledWith("license-1", {
      type: "configuration:update",
      policyRevision: 8,
      configuration: { Teleport: true, NoClip: false },
      runtimeSettings: expect.objectContaining({ EnableBans: true }),
      gameplayProofEnabled: false,
      legacyDetectionPolicy: expect.objectContaining({
        ProjectilesLimitIn5Seconds: 8,
        BlackListedWeapons: expect.arrayContaining(["weapon_rpg"]),
      }),
    });

    let settled = false;
    void publishing.finally(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    resolvePublish(1);
    await expect(publishing).resolves.toBe(1);
  });

  it("never exposes Panel-only webhook settings in the runtime snapshot", () => {
    expect(licensePolicySnapshot(updatedLicense as never).runtimeSettings).not.toHaveProperty(
      "MainWebhook"
    );
  });

  it("supplies a complete disabled-rollout legacy policy for pre-migration rows", () => {
    const snapshot = licensePolicySnapshot(updatedLicense as never);
    expect(snapshot.legacyDetectionPolicy.WhiteListedProjectiles).toEqual([
      "weapon_bzgas",
      "weapon_snowball",
      "weapon_smokegrenade",
    ]);
    expect(snapshot.legacyDetectionPolicy.VehicleWindowMs).toBe(5000);
  });
});
