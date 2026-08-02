import { describe, expect, it } from "vitest";
import { resolveInstallationEnrollmentMode } from "./installation-enrollment.js";

const NOW = new Date("2026-08-02T20:00:00.000Z");
const OPEN = new Date(NOW.getTime() + 300_000);
const EXPIRED = new Date(NOW.getTime() - 1);

describe("installation enrollment decisions", () => {
  it("enrolls the first complete identity automatically", () => {
    const base = {
      installationKeyId: null,
      installationPublicKey: null,
      installationRotationPending: false,
    };
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: null }, "a".repeat(64), "key-a", NOW
    )).toEqual({ ok: true, mode: "enroll" });
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: OPEN }, "a".repeat(64), "key-a", NOW
    )).toEqual({ ok: true, mode: "enroll" });
  });

  it("fails closed for a partially stored identity", () => {
    expect(resolveInstallationEnrollmentMode({
      installationKeyId: "a".repeat(64),
      installationPublicKey: null,
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    }, "a".repeat(64), "key-a", NOW)).toEqual({
      ok: false,
      error: "installation_identity_mismatch",
    });
  });

  it("accepts only the enrolled identity outside rotation", () => {
    const license = {
      installationKeyId: "a".repeat(64),
      installationPublicKey: "key-a",
      installationEnrollmentExpiresAt: EXPIRED,
      installationRotationPending: true,
    };
    expect(resolveInstallationEnrollmentMode(license, "a".repeat(64), "key-a", NOW))
      .toEqual({ ok: true, mode: "existing" });
    expect(resolveInstallationEnrollmentMode(license, "b".repeat(64), "key-b", NOW))
      .toEqual({ ok: false, error: "installation_identity_mismatch" });
  });

  it("forces a fresh local key during an active rotation window", () => {
    const license = {
      installationKeyId: "a".repeat(64),
      installationPublicKey: "key-a",
      installationEnrollmentExpiresAt: OPEN,
      installationRotationPending: true,
    };
    expect(resolveInstallationEnrollmentMode(license, "a".repeat(64), "key-a", NOW))
      .toEqual({ ok: false, error: "installation_key_rotation_required" });
    expect(resolveInstallationEnrollmentMode(license, "b".repeat(64), "key-b", NOW))
      .toEqual({ ok: true, mode: "rotate", previousKeyId: "a".repeat(64) });
  });
});
