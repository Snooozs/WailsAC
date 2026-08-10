export type InstallationEnrollmentMode = "existing" | "enroll" | "rotate";

export type InstallationEnrollmentDecision =
  { ok: true; mode: InstallationEnrollmentMode; previousKeyId?: string };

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
): InstallationEnrollmentDecision {
  const hasIdentity = Boolean(license.installationKeyId && license.installationPublicKey);
  const hasPartialIdentity = Boolean(license.installationKeyId) !== Boolean(license.installationPublicKey);
  if (hasPartialIdentity) {
    return {
      ok: true,
      mode: "rotate",
      ...(license.installationKeyId ? { previousKeyId: license.installationKeyId } : {}),
    };
  }
  if (!hasIdentity) {
    return { ok: true, mode: "enroll" };
  }

  const currentMatches = license.installationKeyId === keyId
    && license.installationPublicKey === publicKey;
  return currentMatches
    ? { ok: true, mode: "existing" }
    : { ok: true, mode: "rotate", previousKeyId: license.installationKeyId! };
}
