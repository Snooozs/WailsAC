import { db, type License } from "@wails/database";
import {
  toLicensePolicySnapshot,
  type LicensePolicySnapshot,
} from "@wails/types";
import { findLicenseByCallerIp } from "./lib/license-check.js";
import { hasActiveInstallationRotation } from "./installation-enrollment.js";

/** Always reads all policy components and their revision in one Postgres statement. Neither
 * Redis payloads nor the License object captured during WebSocket upgrade are authoritative. */
export async function loadLicensePolicySnapshot(
  licenseId: string
): Promise<LicensePolicySnapshot | null> {
  const license = await db.license.findUnique({
    where: { id: licenseId },
    select: {
      policyRevision: true,
      configuration: true,
      settings: true,
      gameplayProofEnabled: true,
    },
  });
  return license ? toLicensePolicySnapshot(license) : null;
}

/** Re-checks the trust-boundary fields captured at WebSocket upgrade. This is called on every
 * heartbeat, bounding a lost `session:invalidate` notification by the heartbeat interval. */
export async function revalidateLicenseSession(
  licenseId: string,
  callerIp: string,
  installationKeyId: string
): Promise<License | null> {
  const check = await findLicenseByCallerIp(callerIp);
  return check.ok
    && check.license.id === licenseId
    && check.license.installationKeyId === installationKeyId
    && !hasActiveInstallationRotation(check.license)
    ? check.license
    : null;
}
