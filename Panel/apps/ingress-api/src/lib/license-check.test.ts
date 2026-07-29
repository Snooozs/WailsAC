import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    license: { findMany: vi.fn() },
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
    const expected = license("license-1", "2001:0DB8:0000:0000:0000:0000:0000:0001");
    dbMock.license.findMany.mockResolvedValue([expected]);

    await expect(findLicenseByCallerIp("2001:db8::1")).resolves.toEqual({
      ok: true,
      license: expected,
    });
  });

  it("fails closed when legacy rows contain semantic duplicate pins", async () => {
    dbMock.license.findMany.mockResolvedValue([
      license("license-1", "2001:db8::1"),
      license("license-2", "2001:0DB8:0:0:0:0:0:1"),
    ]);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(findLicenseByCallerIp("2001:db8::1")).resolves.toEqual({
      ok: false,
      status: 403,
      error: "ambiguous_license_for_ip",
      callerIp: "2001:db8::1",
    });
    expect(consoleError).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });
});
