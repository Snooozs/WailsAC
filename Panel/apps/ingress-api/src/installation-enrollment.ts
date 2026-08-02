export type InstallationEnrollmentMode = "existing" | "enroll" | "rotate";

export type InstallationEnrollmentDecision =
  | { ok: true; mode: InstallationEnrollmentMode; previousKeyId?: string }
  | {
      ok: false;
      error:
        | "installation_enrollment_required"
        | "installation_key_rotation_required"
        | "installation_identity_mismatch";
    };

export function hasOpenInitialInstallationEnrollment(
  license: {
    installationKeyId: string | null;
    installationPublicKey: string | null;
    installationEnrollmentExpiresAt: Date | null;
    installationRotationPending: boolean;
  },
  now: Date
): boolean {
  return !license.installationKeyId
    && !license.installationPublicKey
    && license.installationRotationPending === false
    && Boolean(
      license.installationEnrollmentExpiresAt
      && license.installationEnrollmentExpiresAt > now
    );
}

export function resolveInstallationEnrollmentMode(
  license: {
    installationKeyId: string | null;
    installationPublicKey: string | null;
    installationEnrollmentExpiresAt: Date | null;
    installationRotationPending: boolean;
  },
  keyId: string,
  publicKey: string,
  now: Date
): InstallationEnrollmentDecision {
  const enrollmentOpen = Boolean(
    license.installationEnrollmentExpiresAt
    && license.installationEnrollmentExpiresAt > now
  );
  const hasIdentity = Boolean(license.installationKeyId && license.installationPublicKey);
  if (!hasIdentity) {
    return hasOpenInitialInstallationEnrollment(license, now)
      ? { ok: true, mode: "enroll" }
      : { ok: false, error: "installation_enrollment_required" };
  }

  const currentMatches = license.installationKeyId === keyId
    && license.installationPublicKey === publicKey;
  if (license.installationRotationPending && enrollmentOpen) {
    if (currentMatches) {
      return { ok: false, error: "installation_key_rotation_required" };
    }
    return { ok: true, mode: "rotate", previousKeyId: license.installationKeyId! };
  }
  return currentMatches
    ? { ok: true, mode: "existing" }
    : { ok: false, error: "installation_identity_mismatch" };
}
