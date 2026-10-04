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
