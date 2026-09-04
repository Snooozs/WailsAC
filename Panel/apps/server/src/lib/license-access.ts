import { db, type Prisma } from "@wails/database";
import { hasPermission, type Permission } from "@wails/types";
import type { Request } from "express";

type LicenseUser = Pick<NonNullable<Request["user"]>, "id" | "isAdmin">;

async function resolveDiscordIds(userId: string): Promise<string[]> {
  const accounts = await db.account.findMany({
    where: { userId, providerId: "discord" },
    select: { accountId: true },
  });
  return accounts.map((account) => account.accountId);
}

function permanentLicenseWhere(userId: string, discordIds: string[]): Prisma.LicenseWhereInput {
  return {
    OR: [
      { ownerId: userId },
      { members: { some: { userId } } },
      ...(discordIds.length > 0
        ? [{ members: { some: { discordId: { in: discordIds } } } }]
        : []),
    ],
  };
}

function temporaryAdminAccessWhere(
  user: LicenseUser,
  now: Date,
): Prisma.LicenseWhereInput | null {
  if (!user.isAdmin) return null;
  return {
    temporaryServerAccesses: {
      some: {
        userId: user.id,
        expiresAt: { gt: now },
        user: { isAdmin: true, isBanned: false },
      },
    },
  };
}

/** Scope granted by ownership or explicit membership only. Platform-admin status is irrelevant. */
export async function getPermanentAccessibleLicenseWhere(
  user: Pick<LicenseUser, "id">,
): Promise<Prisma.LicenseWhereInput> {
  return permanentLicenseWhere(user.id, await resolveDiscordIds(user.id));
}

/** Builds the regular dashboard scope. Admins see customer servers only while a temporary access
 * window created in the dedicated admin area is active. */
export async function getAccessibleLicenseWhere(
  user: LicenseUser,
): Promise<Prisma.LicenseWhereInput> {
  const permanent = await getPermanentAccessibleLicenseWhere(user);
  const temporary = temporaryAdminAccessWhere(user, new Date());
  return temporary ? { OR: [permanent, temporary] } : permanent;
}

/** Community/customer-only feature gate. Platform staff are allowed for moderation; every other
 * account needs at least one accessible, unbanned, unexpired license. */
export async function hasActiveAccessibleLicense(user: LicenseUser): Promise<boolean> {
  if (user.isAdmin) return true;
  const accessible = await getPermanentAccessibleLicenseWhere(user);
  const license = await db.license.findFirst({
    where: {
      AND: [
        accessible,
        { isBanned: false },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      ],
    },
    select: { id: true },
  });
  return license !== null;
}

/** Returns a license only when it is in the requesting user's regular dashboard scope. */
export async function getOwnedLicense(licenseId: string, user: NonNullable<Request["user"]>) {
  return db.license.findFirst({
    where: { id: licenseId, ...(await getAccessibleLicenseWhere(user)) },
  });
}

/** Privileged server-control operations are owner-only, except for a platform admin holding an
 * active temporary access window for this exact server. Ordinary members cannot escalate their
 * delegated permissions into FXServer console or membership control. */
export async function getLicenseForOwnerOrPlatformAdmin(
  licenseId: string,
  user: NonNullable<Request["user"]>,
) {
  const temporary = temporaryAdminAccessWhere(user, new Date());
  return db.license.findFirst({
    where: {
      id: licenseId,
      OR: [{ ownerId: user.id }, ...(temporary ? [temporary] : [])],
    },
  });
}

/** Membership management stays non-delegable, but explicitly assigned platform staff may use it
 * without opening a second temporary access window. Platform-admin status alone is insufficient. */
export async function getLicenseForExplicitPlatformAdminMembership(
  licenseId: string,
  user: NonNullable<Request["user"]>,
) {
  if (!user.isAdmin) return null;
  const securityState = await db.user.findUnique({
    where: { id: user.id },
    select: { isAdmin: true, isBanned: true },
  });
  if (!securityState?.isAdmin || securityState.isBanned) return null;
  const discordIds = await resolveDiscordIds(user.id);
  return db.license.findFirst({
    where: {
      id: licenseId,
      members: {
        some: {
          OR: [
            { userId: user.id },
            ...(discordIds.length > 0 ? [{ discordId: { in: discordIds } }] : []),
          ],
          permissions: { isEmpty: false },
        },
      },
    },
  });
}

/** Returns a license for its owner, a member holding the requested permission, or a platform
 * admin with an active temporary access window. Admin status alone never bypasses this gate. */
export async function getLicenseForPermission(
  licenseId: string,
  user: NonNullable<Request["user"]>,
  permission: Permission | "ANY",
) {
  const now = new Date();
  const discordIds = await resolveDiscordIds(user.id);
  const permanent = permanentLicenseWhere(user.id, discordIds);
  const temporary = temporaryAdminAccessWhere(user, now);
  const memberWhere = {
    OR: [
      { userId: user.id },
      ...(discordIds.length > 0 ? [{ discordId: { in: discordIds } }] : []),
    ],
  };

  const license = await db.license.findFirst({
    where: {
      id: licenseId,
      ...(temporary ? { OR: [permanent, temporary] } : permanent),
    },
    include: {
      members: {
        where: memberWhere,
        select: { permissions: true },
      },
      temporaryServerAccesses: {
        where: {
          userId: user.id,
          expiresAt: { gt: now },
          user: { isAdmin: true, isBanned: false },
        },
        select: { id: true },
      },
    },
  });
  if (!license) return null;
  if (license.ownerId === user.id) return license;
  if (user.isAdmin && license.temporaryServerAccesses.length > 0) return license;
  if (!hasPermission(license.members[0]?.permissions ?? [], permission)) return null;
  return license;
}

/** Detail-visibility tier for a license already returned by getLicenseForPermission. */
export function isLicenseAdminTier(
  license: {
    ownerId: string;
    members: { permissions: Permission[] }[];
    temporaryServerAccesses?: { id: string }[];
  },
  userId: string,
): boolean {
  return license.ownerId === userId
    || (license.temporaryServerAccesses?.length ?? 0) > 0
    || hasPermission(license.members[0]?.permissions ?? [], "MANAGE_ADMINS");
}

export async function isLicenseAdmin(
  licenseId: string,
  user: NonNullable<Request["user"]>,
): Promise<boolean> {
  return (await getLicenseForPermission(licenseId, user, "MANAGE_ADMINS")) !== null;
}

/** One-query access snapshot for a realtime dashboard socket. The temporary expiry is evaluated
 * again on every periodic revalidation, so an already-open socket loses access automatically. */
export async function getRealtimeLicenseAccess(
  licenseId: string,
  user: NonNullable<Request["user"]>,
): Promise<{
  fullAccess: boolean;
  permissions: Permission[];
  canSeeReason: boolean;
} | null> {
  const securityState = await db.user.findUnique({
    where: { id: user.id },
    select: { isAdmin: true, isBanned: true },
  });
  if (!securityState || securityState.isBanned) return null;

  const currentUser = { id: user.id, isAdmin: securityState.isAdmin };
  const now = new Date();
  const discordIds = await resolveDiscordIds(user.id);
  const permanent = permanentLicenseWhere(user.id, discordIds);
  const temporary = temporaryAdminAccessWhere(currentUser, now);
  const memberWhere = {
    OR: [
      { userId: user.id },
      ...(discordIds.length > 0 ? [{ discordId: { in: discordIds } }] : []),
    ],
  };

  const license = await db.license.findFirst({
    where: {
      id: licenseId,
      ...(temporary ? { OR: [permanent, temporary] } : permanent),
    },
    select: {
      ownerId: true,
      members: {
        where: memberWhere,
        select: { permissions: true },
      },
      temporaryServerAccesses: {
        where: {
          userId: user.id,
          expiresAt: { gt: now },
          user: { isAdmin: true, isBanned: false },
        },
        select: { id: true },
      },
    },
  });
  if (!license) return null;

  const temporaryFullAccess = securityState.isAdmin
    && license.temporaryServerAccesses.length > 0;
  const fullAccess = license.ownerId === user.id || temporaryFullAccess;
  const permissions = license.members[0]?.permissions ?? [];
  return {
    fullAccess,
    permissions,
    canSeeReason: fullAccess || hasPermission(permissions, "MANAGE_ADMINS"),
  };
}
