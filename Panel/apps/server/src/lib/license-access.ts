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
    where: user.isAdmin ? { id: licenseId } : { id: licenseId, ...(await getAccessibleLicenseWhere(user)) },
  });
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
  if (user.isAdmin) {
    return db.license.findUnique({ where: { id: licenseId }, include: { members: { select: { permissions: true } } } });
  }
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
  if (user.isAdmin) return license;
  if (license.ownerId === user.id) return license;
  if (!hasPermission(license.members[0]?.permissions ?? [], permission)) return null;
  return license;
}

/**
 * "Panel admin" tier for ban-reason/log-detail visibility: the owner, or a member holding
 * MANAGE_ADMINS (or ALL). Distinct from `getLicenseForPermission("MANAGE_ADMINS")`'s 404-or-
 * license gate - this is a plain boolean for routes/hub code that already has access (e.g. via
 * MANAGE_BANS/VIEW_LOGS) and needs a *second*, non-blocking decision about how much detail to
 * include in the response, not whether to allow the request at all.
 */
export function isLicenseAdminTier(
  license: { ownerId: string; members: { permissions: Permission[] }[] },
  userId: string
): boolean {
  return license.ownerId === userId || hasPermission(license.members[0]?.permissions ?? [], "MANAGE_ADMINS");
}

/** Async variant for call sites (the realtime WS upgrade) that only have a licenseId, not an
 *  already-fetched license+members shape from getLicenseForPermission. */
export async function isLicenseAdmin(licenseId: string, user: NonNullable<Request["user"]>): Promise<boolean> {
  return (await getLicenseForPermission(licenseId, user, "MANAGE_ADMINS")) !== null;
}
