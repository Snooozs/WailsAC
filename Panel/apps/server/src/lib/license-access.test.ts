import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    account: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    license: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import {
  getLicenseForExplicitPlatformAdminMembership,
  getLicenseForPermission,
  getOwnedLicense,
  getRealtimeLicenseAccess,
  hasActiveAccessibleLicense,
} from "./license-access.js";
import { resetPermissionCaches } from "./permission-cache.js";

const member = {
  id: "member-1",
  isAdmin: false,
} as never;

describe("realtime license access snapshots", () => {
  beforeEach(() => {
    resetPermissionCaches();
    vi.clearAllMocks();
    dbMock.account.findMany.mockResolvedValue([]);
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: false, isBanned: false });
  });

  it("retains a permissionless member as a member but grants no event permissions", async () => {
    dbMock.license.findFirst.mockResolvedValue({
      ownerId: "owner-1",
      members: [{ permissions: [] }],
      temporaryServerAccesses: [],
    });

    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toEqual({
      fullAccess: false,
      permissions: [],
      canSeeReason: false,
      platformAdmin: false,
    });
  });

  it("returns the latest permissions after a member role changes", async () => {
    dbMock.license.findFirst
      .mockResolvedValueOnce({
        ownerId: "owner-1",
        members: [{ permissions: ["VIEW_LOGS", "PLAYERS_LOOKUP"] }],
        temporaryServerAccesses: [],
      })
      .mockResolvedValueOnce({
        ownerId: "owner-1",
        members: [{ permissions: ["PLAYERS_LOOKUP"] }],
        temporaryServerAccesses: [],
      });

    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toEqual({
      fullAccess: false,
      permissions: ["VIEW_LOGS", "PLAYERS_LOOKUP"],
      canSeeReason: false,
      platformAdmin: false,
    });
    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toEqual({
      fullAccess: false,
      permissions: ["PLAYERS_LOOKUP"],
      canSeeReason: false,
      platformAdmin: false,
    });
  });

  it("fails closed once the membership query no longer finds the license", async () => {
    dbMock.license.findFirst.mockResolvedValue(null);
    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toBeNull();
  });

  it("does not retain a stale admin role after database demotion", async () => {
    dbMock.license.findFirst.mockResolvedValue(null);
    await expect(getRealtimeLicenseAccess("license-1", {
      id: "member-1",
      username: "former-admin",
      email: "former-admin@example.test",
      isAdmin: true,
    })).resolves.toBeNull();
    expect(dbMock.license.findUnique).not.toHaveBeenCalled();
  });

  it("does not give a platform admin global realtime access", async () => {
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: true, isBanned: false });
    dbMock.license.findFirst.mockResolvedValue(null);

    await expect(getRealtimeLicenseAccess("license-1", {
      id: "admin-1",
      username: "admin",
      email: "admin@example.test",
      isAdmin: true,
    })).resolves.toBeNull();

    expect(dbMock.license.findUnique).not.toHaveBeenCalled();
    expect(dbMock.license.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "license-1", OR: expect.any(Array) }),
    }));
  });

  it("grants full realtime access only while an admin access window is active", async () => {
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: true, isBanned: false });
    dbMock.license.findFirst.mockResolvedValue({
      ownerId: "owner-1",
      members: [],
      temporaryServerAccesses: [{ id: "temporary-1" }],
    });

    await expect(getRealtimeLicenseAccess("license-1", {
      id: "admin-1",
      username: "admin",
      email: "admin@example.test",
      isAdmin: true,
    })).resolves.toEqual({
      fullAccess: true,
      permissions: [],
      canSeeReason: true,
      platformAdmin: true,
    });
  });

  it("scopes ordinary license reads even for platform admins", async () => {
    dbMock.license.findFirst.mockResolvedValue(null);
    const admin = {
      id: "admin-1",
      username: "admin",
      email: "admin@example.test",
      isAdmin: true,
    } as never;

    await expect(getOwnedLicense("license-1", admin)).resolves.toBeNull();
    expect(dbMock.license.findUnique).not.toHaveBeenCalled();
    expect(dbMock.license.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "license-1", OR: expect.any(Array) }),
    }));
  });

  it("requires an active temporary row for admin permission routes", async () => {
    dbMock.license.findFirst.mockResolvedValue({
      ownerId: "owner-1",
      members: [],
      temporaryServerAccesses: [],
    });
    const admin = {
      id: "admin-1",
      username: "admin",
      email: "admin@example.test",
      isAdmin: true,
    } as never;

    await expect(getLicenseForPermission("license-1", admin, "VIEW_LOGS")).resolves.toBeNull();
  });

  it("limits explicit membership management to assigned platform staff", async () => {
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: true, isBanned: false });
    dbMock.account.findMany.mockResolvedValue([{ accountId: "discord-admin-1" }]);
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    const admin = {
      id: "admin-1",
      username: "admin",
      email: "admin@example.test",
      isAdmin: true,
    } as never;

    await expect(getLicenseForExplicitPlatformAdminMembership("license-1", admin))
      .resolves.toEqual({ id: "license-1" });
    expect(dbMock.license.findFirst).toHaveBeenCalledWith({
      where: {
        id: "license-1",
        members: {
          some: {
            OR: [
              { userId: "admin-1" },
              { discordId: { in: ["discord-admin-1"] } },
            ],
            permissions: { isEmpty: false },
          },
        },
      },
    });
  });

  it("never treats an ordinary membership as membership-management authority", async () => {
    await expect(getLicenseForExplicitPlatformAdminMembership("license-1", member))
      .resolves.toBeNull();
    expect(dbMock.license.findFirst).not.toHaveBeenCalled();
  });

  it("fails closed for a banned account before resolving license access", async () => {
    dbMock.user.findUnique.mockResolvedValue({ isAdmin: false, isBanned: true });
    await expect(getRealtimeLicenseAccess("license-1", member)).resolves.toBeNull();
    expect(dbMock.license.findFirst).not.toHaveBeenCalled();
  });

  it("requires an active accessible license for customer-only features", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1" });
    await expect(hasActiveAccessibleLicense(member)).resolves.toBe(true);
    expect(dbMock.license.findFirst).toHaveBeenCalledWith({
      where: {
        AND: [
          {
            OR: [
              { ownerId: "member-1" },
              { members: { some: { userId: "member-1" } } },
            ],
          },
          { isBanned: false },
          { OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }] },
        ],
      },
      select: { id: true },
    });
  });

  it("allows platform staff to moderate customer-only features without enumerating licenses", async () => {
    await expect(hasActiveAccessibleLicense({ id: "admin-1", isAdmin: true }))
      .resolves.toBe(true);
    expect(dbMock.license.findFirst).not.toHaveBeenCalled();
  });

  it("caches getOwnedLicense and invalidates correctly", async () => {
    dbMock.license.findFirst.mockResolvedValue({ id: "license-1", ownerId: "member-1" });
    const user = { id: "member-1", isAdmin: false } as never;

    const res1 = await getOwnedLicense("license-1", user);
    expect(res1).toEqual({ id: "license-1", ownerId: "member-1" });

    const res2 = await getOwnedLicense("license-1", user);
    expect(res2).toEqual({ id: "license-1", ownerId: "member-1" });

    // DB query only executed once due to cache
    expect(dbMock.license.findFirst).toHaveBeenCalledTimes(1);

    const { invalidateLicensePermission } = await import("./permission-cache.js");
    invalidateLicensePermission("license-1");

    const res3 = await getOwnedLicense("license-1", user);
    expect(res3).toEqual({ id: "license-1", ownerId: "member-1" });
    expect(dbMock.license.findFirst).toHaveBeenCalledTimes(2);
  });

  it("caches getLicenseForPermission and collapses parallel queries", async () => {
    dbMock.license.findFirst.mockResolvedValue({
      id: "license-1",
      ownerId: "member-1",
      members: [{ permissions: ["MANAGE_BANS"] }],
      temporaryServerAccesses: [],
    });
    const user = { id: "member-1", isAdmin: false } as never;

    const [p1, p2] = await Promise.all([
      getLicenseForPermission("license-1", user, "MANAGE_BANS"),
      getLicenseForPermission("license-1", user, "MANAGE_BANS"),
    ]);
    expect(p1).toBeTruthy();
    expect(p2).toBeTruthy();

    expect(dbMock.license.findFirst).toHaveBeenCalledTimes(1);
  });

  it("expires a temporary-access grant from cache no later than its own expiresAt", async () => {
    vi.useFakeTimers();
    try {
      const expiresAt = new Date(Date.now() + 2000);
      dbMock.license.findFirst.mockResolvedValue({
        id: "license-1",
        ownerId: "owner-1",
        members: [],
        temporaryServerAccesses: [{ id: "temp-1", expiresAt }],
      });
      const admin = { id: "admin-1", isAdmin: true } as never;

      await getLicenseForPermission("license-1", admin, "VIEW_LOGS");
      expect(dbMock.license.findFirst).toHaveBeenCalledTimes(1);

      // Still well inside the normal 15s TTL, but past the grant's own expiresAt.
      vi.advanceTimersByTime(2001);

      await getLicenseForPermission("license-1", admin, "VIEW_LOGS");
      expect(dbMock.license.findFirst).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
