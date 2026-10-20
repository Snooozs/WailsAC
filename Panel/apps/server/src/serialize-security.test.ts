import { describe, expect, it } from "vitest";
import { serializeLicense } from "./serialize.js";

describe("license credential serialization", () => {
  const license = {
    id: "license-1",
    licenseKey: "WAILS-SECRET-KEY",
    serverName: "Server",
    serverIp: null,
    bannerUrl: null,
    appealDiscordUrl: null,
    licenseType: "BASIC",
    expiresAt: null,
    isBanned: false,
    banReason: null,
    gameplayProofEnabled: true,
    policyRevision: 1,
    configuration: {},
    settings: {},
    ownerId: "owner-1",
    createdAt: new Date("2026-08-01T00:00:00Z"),
    updatedAt: new Date("2026-08-01T00:00:00Z"),
  } as never;

  it("redacts the legacy key by default", () => {
    expect(serializeLicense(license).licenseKey).toBe("[redacted]");
  });

  it("returns the key only for an explicit admin serializer call", () => {
    expect(serializeLicense(license, { includeLicenseKey: true }).licenseKey).toBe("WAILS-SECRET-KEY");
  });
});

describe("anti-crack suspension reason", () => {
  const suspended = (banReason: string | null) => ({
    id: "license-1",
    licenseKey: "k",
    serverName: "Server",
    serverIp: null,
    bannerUrl: null,
    appealDiscordUrl: null,
    licenseType: "BASIC",
    expiresAt: null,
    isBanned: true,
    banReason,
    gameplayProofEnabled: true,
    policyRevision: 1,
    ownerId: "owner-1",
    createdAt: new Date("2026-08-01T00:00:00Z"),
  }) as never;

  it.each([
    "Anti-Crack: integrity check failed: stuff/server/ingress.js",
    "Anti-Crack: ingress protocol violation: invalid_body",
    "anti-crack: lower case",
    "  Anti-Crack: leading whitespace",
    "ingress protocol violation: invalid_body",
  ])("shows customers a neutral text instead of %j", (reason) => {
    expect(serializeLicense(suspended(reason)).banReason).toBe("License suspended. Contact support.");
    expect(serializeLicense(suspended(reason), { includeAntiCrackReason: false }).banReason)
      .toBe("License suspended. Contact support.");
  });

  it("gives platform staff the full reason", () => {
    const reason = "Anti-Crack: integrity check failed: stuff/server/ingress.js";
    expect(serializeLicense(suspended(reason), { includeAntiCrackReason: true }).banReason).toBe(reason);
  });

  it("leaves every other reason, and no reason, alone", () => {
    expect(serializeLicense(suspended("Chargeback received")).banReason).toBe("Chargeback received");
    expect(serializeLicense(suspended("Anticrack discussion in ticket")).banReason)
      .toBe("Anticrack discussion in ticket");
    expect(serializeLicense(suspended(null)).banReason).toBeNull();
  });
});
