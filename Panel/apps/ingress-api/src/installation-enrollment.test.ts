import { describe, expect, it } from "vitest";
import { resolveInstallationEnrollmentMode } from "./installation-enrollment.js";

describe("installation enrollment decisions", () => {
  it("enrolls the first complete identity automatically", () => {
    const base = {
      installationKeyId: null,
      installationPublicKey: null,
      installationRotationPending: false,
    };
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: null }, "a".repeat(64), "key-a"
    )).toEqual({ ok: true, mode: "enroll" });
    expect(resolveInstallationEnrollmentMode(
      { ...base, installationEnrollmentExpiresAt: new Date() }, "a".repeat(64), "key-a"
    )).toEqual({ ok: true, mode: "enroll" });
  });

  it("automatically repairs a partial stored identity", () => {
    expect(resolveInstallationEnrollmentMode({
      installationKeyId: "a".repeat(64),
      installationPublicKey: null,
      installationEnrollmentExpiresAt: null,
      installationRotationPending: false,
    }, "a".repeat(64), "key-a")).toEqual({
      ok: true,
      mode: "rotate",
      previousKeyId: "a".repeat(64),
    });
  });

  it("keeps the existing identity or automatically rotates to a new valid one", () => {
    const license = {
      installationKeyId: "a".repeat(64),
      installationPublicKey: "key-a",
      installationEnrollmentExpiresAt: null,
      installationRotationPending: true,
    };
    expect(resolveInstallationEnrollmentMode(license, "a".repeat(64), "key-a"))
      .toEqual({ ok: true, mode: "existing" });
    expect(resolveInstallationEnrollmentMode(license, "b".repeat(64), "key-b"))
      .toEqual({ ok: true, mode: "rotate", previousKeyId: "a".repeat(64) });
  });
});
