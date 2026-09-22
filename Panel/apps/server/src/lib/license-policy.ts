import { db, type License as DbLicense, type Prisma } from "@wails/database";
import {
  toLicensePolicySnapshot,
  type LicensePolicySnapshot,
} from "@wails/types";

import { publishDownstreamWakeupRequired } from "../realtime/hub.js";
import { invalidateLicensePermission } from "./permission-cache.js";

/** Applies a License-row mutation and, when it changes runtime policy, increments the revision in
 * the exact same atomic SQL UPDATE. Concurrent writers therefore receive distinct, ordered
 * revisions even though their Redis publishes may arrive in another order. */
export async function updateLicenseWithPolicyRevision(
  licenseId: string,
  data: Prisma.LicenseUpdateInput,
  policyChanged: boolean
): Promise<DbLicense> {
  const updated = await db.license.update({
    where: { id: licenseId },
    data: policyChanged
      ? {
          ...data,
          policyRevision: { increment: 1 },
        }
      : data,
  });
  invalidateLicensePermission(licenseId);
  return updated;
}

export function licensePolicySnapshot(license: DbLicense): LicensePolicySnapshot {
  return toLicensePolicySnapshot(license);
}

/** Redis carries only a full, versioned snapshot and is only a low-latency wake-up path.
 * Ingress deliberately reloads this snapshot from Postgres before forwarding it, so even a
 * delayed event cannot replay the payload supplied here. */
export async function publishLicensePolicySnapshot(license: DbLicense): Promise<number> {
  const snapshot = licensePolicySnapshot(license);
  return publishDownstreamWakeupRequired(license.id, {
    type: "configuration:update",
    ...snapshot,
  });
}
