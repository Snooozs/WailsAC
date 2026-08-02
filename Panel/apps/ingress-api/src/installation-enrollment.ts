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

export function isUnenrolledInstallationIdentity(
  license: {
    installationKeyId: string | null;
    installationPublicKey: string | null;
    installationEnrollmentExpiresAt: Date | null;
    installationRotationPending: boolean;
  },
): boolean {
  return !license.installationKeyId
    && !license.installationPublicKey
    && license.installationRotationPending === false;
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
  const hasPartialIdentity = Boolean(license.installationKeyId) !== Boolean(license.installationPublicKey);
  if (hasPartialIdentity) {
    return { ok: false, error: "installation_identity_mismatch" };
  }
  if (!hasIdentity) {
    return isUnenrolledInstallationIdentity(license)
      ? { ok: true, mode: "enroll" }
      : { ok: false, error: "installation_identity_mismatch" };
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
