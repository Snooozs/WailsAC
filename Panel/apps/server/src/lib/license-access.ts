import { db } from "@wails/database";
import type { Request } from "express";

/** Returns the license if the requesting user owns it (or is admin), else null. */
export async function getOwnedLicense(licenseId: string, user: NonNullable<Request["user"]>) {
  const license = await db.license.findUnique({ where: { id: licenseId } });
  if (!license) return null;
  if (!user.isAdmin && license.ownerId !== user.id) return null;
  return license;
}
