import { describe, expect, it } from "vitest";
import {
  hasActiveInstallationRotation,
  isUnenrolledInstallationIdentity,
  resolveInstallationEnrollmentMode,
} from "./installation-enrollment.js";

const NOW = new Date("2026-08-14T12:00:00.000Z");
const FUTURE = new Date(NOW.getTime() + 60_000);
const PAST = new Date(NOW.getTime() - 1);

describe("installation enrollment decisions", () => {
  it("automatically enrolls the first complete identity without a Panel step", () => {
    const base = {
      installationKeyId: null,
      installationPublicKey: null,
      installationRotationPending: false,
    };
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: null }, "a".repeat(64), "key-a", NOW
    )).toEqual({ ok: true, mode: "enroll" });
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: PAST }, "a".repeat(64), "key-a", NOW
    )).toEqual({ ok: true, mode: "enroll" });
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: FUTURE }, "a".repeat(64), "key-a", NOW
    )).toEqual({ ok: true, mode: "enroll" });
    expect(isUnenrolledInstallationIdentity(
      { ...base, installationEnrollmentExpiresAt: null }
    )).toBe(true);
  });

  it("does not treat an impossible rotation-only empty row as automatic enrollment", () => {
    expect(resolveInstallationEnrollmentMode({
      installationKeyId: null,
      installationPublicKey: null,
      installationEnrollmentExpiresAt: FUTURE,
      installationRotationPending: true,
    }, "b".repeat(64), "key-b", NOW)).toEqual({
      ok: false,
      error: "installation_identity_mismatch",
    });
  });

  it("fails closed on a partial stored identity", () => {
    expect(resolveInstallationEnrollmentMode({
      installationKeyId: "a".repeat(64),
      installationPublicKey: null,
      installationEnrollmentExpiresAt: FUTURE,
      installationRotationPending: true,
    }, "b".repeat(64), "key-b", NOW)).toEqual({
      ok: false,
      error: "installation_identity_mismatch",
    });
  });

  it("keeps the current key outside rotation and rejects replacement keys", () => {
    const license = {
      installationKeyId: "a".repeat(64),
      installationPublicKey: "key-a",
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    };
    expect(resolveInstallationEnrollmentMode(license, "a".repeat(64), "key-a", NOW))
      .toEqual({ ok: true, mode: "existing" });
    expect(resolveInstallationEnrollmentMode(license, "b".repeat(64), "key-b", NOW))
      .toEqual({ ok: false, error: "installation_identity_mismatch" });
  });

  it("rotates only in a live window and asks the enrolled client for a fresh key", () => {
    const license = {
      installationKeyId: "a".repeat(64),
      installationPublicKey: "key-a",
      installationEnrollmentExpiresAt: FUTURE,
      installationRotationPending: true,
    };
    expect(hasActiveInstallationRotation(license, NOW)).toBe(true);
    expect(resolveInstallationEnrollmentMode(license, "a".repeat(64), "key-a", NOW))
      .toEqual({ ok: false, error: "installation_key_rotation_required" });
    expect(resolveInstallationEnrollmentMode(license, "b".repeat(64), "key-b", NOW))
      .toEqual({ ok: true, mode: "rotate", previousKeyId: "a".repeat(64) });

    const expired = { ...license, installationEnrollmentExpiresAt: PAST };
    expect(hasActiveInstallationRotation(expired, NOW)).toBe(false);
    expect(resolveInstallationEnrollmentMode(expired, "a".repeat(64), "key-a", NOW))
      .toEqual({ ok: true, mode: "existing" });
    expect(resolveInstallationEnrollmentMode(expired, "b".repeat(64), "key-b", NOW))
      .toEqual({ ok: false, error: "installation_identity_mismatch" });
  });
});
