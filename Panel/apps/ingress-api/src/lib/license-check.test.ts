import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    license: { findUnique: vi.fn() },
  },
}));

vi.mock("@wails/database", () => ({ db: dbMock }));

import { findLicenseByCallerIp, normalizeIp } from "./license-check.js";

function license(id: string, serverIp: string) {
  return {
    id,
    serverIp,
    isBanned: false,
    expiresAt: null,
  };
}

describe("canonical license IP matching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8::1"],
    ["::ffff:203.0.113.9", "203.0.113.9"],
    ["::FFFF:CB00:7109", "203.0.113.9"],
    ["::1", "127.0.0.1"],
  ])("canonicalizes %s to %s", (input, expected) => {
    expect(normalizeIp(input)).toBe(expected);
  });

  it.each(["::::", "010.0.0.1", "203.0.113.1:30120", "fe80::1%eth0", "example.test"])(
    "rejects non-canonicalizable input %s",
    (input) => {
      expect(normalizeIp(input)).toBeNull();
    }
  );

  it("matches an expanded stored IPv6 pin against its compressed caller form", async () => {
    const expected = license("license-1", "2001:db8::1");
    dbMock.license.findUnique.mockResolvedValue(expected);

    await expect(findLicenseByCallerIp("2001:db8::1")).resolves.toEqual({
      ok: true,
      license: expected,
    });
    expect(dbMock.license.findUnique).toHaveBeenCalledWith({
      where: { serverIp: "2001:db8::1" },
    });
  });

  it("uses the canonical unique IP index instead of scanning every license", async () => {
    dbMock.license.findUnique.mockResolvedValue(null);
    await expect(findLicenseByCallerIp("::ffff:203.0.113.9")).resolves.toEqual({
      ok: false,
      status: 403,
      error: "no_license_for_ip",
      callerIp: "203.0.113.9",
    });
    expect(dbMock.license.findUnique).toHaveBeenCalledWith({
      where: { serverIp: "203.0.113.9" },
    });
  });
});
