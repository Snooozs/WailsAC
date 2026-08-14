export type InstallationEnrollmentMode = "existing" | "enroll" | "rotate";

export type InstallationEnrollmentDecision =
  | { ok: true; mode: InstallationEnrollmentMode; previousKeyId?: string }
  | {
      ok: false;
      error:
        | "installation_key_rotation_required"
        | "installation_identity_mismatch";
    };

type InstallationIdentityState = {
  installationKeyId: string | null;
  installationPublicKey: string | null;
  installationEnrollmentExpiresAt: Date | null;
  installationRotationPending: boolean;
};

function hasOpenEnrollmentWindow(
  license: InstallationIdentityState,
  now: Date
): boolean {
  return Boolean(
    license.installationEnrollmentExpiresAt
    && license.installationEnrollmentExpiresAt > now
  );
}

export function hasActiveInstallationRotation(
  license: InstallationIdentityState,
  now = new Date()
): boolean {
  return Boolean(
    license.installationKeyId
    && license.installationPublicKey
    && license.installationRotationPending
    && hasOpenEnrollmentWindow(license, now)
  );
}

/**
 * A license without any stored identity enrolls automatically on its first valid IP-pinned proof.
 * Rotation is deliberately different: once a key exists, replacement still needs a live recovery
 * window so automatic setup never turns into automatic takeover of an established installation.
 */
export function isUnenrolledInstallationIdentity(
  license: InstallationIdentityState,
): boolean {
  return !license.installationKeyId
    && !license.installationPublicKey
    && license.installationRotationPending === false;
}

export function resolveInstallationEnrollmentMode(
  license: InstallationIdentityState,
  keyId: string,
  publicKey: string,
  now = new Date()
): InstallationEnrollmentDecision {
  const hasKeyId = Boolean(license.installationKeyId);
  const hasPublicKey = Boolean(license.installationPublicKey);
  if (hasKeyId !== hasPublicKey) {
    // A partial row is never repaired from an unauthenticated ingress request. It requires an
    // explicit operator recovery instead of letting either surviving field authorize a key swap.
    return { ok: false, error: "installation_identity_mismatch" };
  }

  if (!hasKeyId) {
    return isUnenrolledInstallationIdentity(license)
      ? { ok: true, mode: "enroll" }
      : { ok: false, error: "installation_identity_mismatch" };
  }

  const currentMatches = license.installationKeyId === keyId
    && license.installationPublicKey === publicKey;
  if (hasActiveInstallationRotation(license, now)) {
    // The currently enrolled installation receives this signal and creates a fresh key locally.
    if (currentMatches) {
      return { ok: false, error: "installation_key_rotation_required" };
    }
    return {
      ok: true,
      mode: "rotate",
      previousKeyId: license.installationKeyId!,
    };
  }

  return currentMatches
    ? { ok: true, mode: "existing" }
    : { ok: false, error: "installation_identity_mismatch" };
}
