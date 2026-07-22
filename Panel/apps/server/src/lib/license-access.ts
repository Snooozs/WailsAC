import { db, type Prisma } from "@wails/database";
import { hasPermission, type Permission } from "@wails/types";
import type { Request } from "express";

async function resolveDiscordIds(userId: string): Promise<string[]> {
  const accounts = await db.account.findMany({ where: { userId, providerId: "discord" }, select: { accountId: true } });
  return accounts.map((account) => account.accountId);
}

/** Builds the normal dashboard scope. Staff status deliberately grants no implicit server
 * access: an admin can use dedicated /admin routes for staff work, while the regular server
 * dashboard remains limited to licenses they own or were explicitly added to. */
export async function getAccessibleLicenseWhere(
  user: Pick<NonNullable<Request["user"]>, "id">
): Promise<Prisma.LicenseWhereInput> {
  const discordIds = await resolveDiscordIds(user.id);

  return {
    OR: [
      { ownerId: user.id },
      { members: { some: { userId: user.id } } },
      ...(discordIds.length > 0 ? [{ members: { some: { discordId: { in: discordIds } } } }] : []),
    ],
  };
}

/** Returns a license only when it is in the requesting user's normal dashboard scope. */
export async function getOwnedLicense(licenseId: string, user: NonNullable<Request["user"]>) {
  return db.license.findFirst({
    where: { id: licenseId, ...(await getAccessibleLicenseWhere(user)) },
  });
}

/** Strict ownership check for credential-management operations that invited members must never perform. */
export async function getLicenseOwnedByUser(licenseId: string, user: NonNullable<Request["user"]>) {
  return db.license.findFirst({ where: { id: licenseId, ownerId: user.id } });
}

/**
 * Returns a license only when the user is the owner, or an explicitly invited member holding
 * `permission` (or "ANY"/"ALL" per hasPermission's wildcard rules). This is the enforcement point
 * for every per-license action a low-privilege invited member should NOT get by default - before
 * this existed, Member.permissions was schema/UI-only and every member got owner-equivalent
 * access to console execute, ban management, webrtc spectate, and member management alike.
 */
export async function getLicenseForPermission(
  licenseId: string,
  user: NonNullable<Request["user"]>,
  permission: Permission | "ANY"
) {
  const discordIds = await resolveDiscordIds(user.id);
  const license = await db.license.findFirst({
    where: {
      id: licenseId,
      OR: [
        { ownerId: user.id },
        { members: { some: { userId: user.id } } },
        ...(discordIds.length > 0 ? [{ members: { some: { discordId: { in: discordIds } } } }] : []),
      ],
    },
    include: {
      members: {
        where: { OR: [{ userId: user.id }, ...(discordIds.length > 0 ? [{ discordId: { in: discordIds } }] : [])] },
        select: { permissions: true },
      },
    },
  });
  if (!license) return null;
  if (license.ownerId === user.id) return license;
  if (!hasPermission(license.members[0]?.permissions ?? [], permission)) return null;
  return license;
}
