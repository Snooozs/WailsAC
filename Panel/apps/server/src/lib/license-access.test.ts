import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    account: { findMany: vi.fn() },
    license: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import { getRealtimeLicenseAccess } from "./license-access.js";

const member = {
  id: "member-1",
  isAdmin: false,
} as never;

describe("realtime license access snapshots", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMock.account.findMany.mockResolvedValue([]);
  });

  it("retains a permissionless member as a member but grants no event permissions", async () => {
    dbMock.license.findFirst.mockResolvedValue({
      ownerId: "owner-1",
      members: [{ permissions: [] }],
    });

    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toEqual({
      fullAccess: false,
      permissions: [],
      canSeeReason: false,
    });
  });

  it("returns the latest permissions after a member role changes", async () => {
    dbMock.license.findFirst
      .mockResolvedValueOnce({
        ownerId: "owner-1",
        members: [{ permissions: ["VIEW_LOGS", "PLAYERS_LOOKUP"] }],
      })
      .mockResolvedValueOnce({
        ownerId: "owner-1",
        members: [{ permissions: ["PLAYERS_LOOKUP"] }],
      });

    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toEqual({
      fullAccess: false,
      permissions: ["VIEW_LOGS", "PLAYERS_LOOKUP"],
      canSeeReason: false,
    });
    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toEqual({
      fullAccess: false,
      permissions: ["PLAYERS_LOOKUP"],
      canSeeReason: false,
    });
  });

  it("fails closed once the membership query no longer finds the license", async () => {
    dbMock.license.findFirst.mockResolvedValue(null);
    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toBeNull();
  });
});
