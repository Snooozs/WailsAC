import { db, type Prisma } from "@wails/database";
import type { Request } from "express";

/** Builds the normal dashboard scope. Staff status deliberately grants no implicit server
 * access: an admin can use dedicated /admin routes for staff work, while the regular server
 * dashboard remains limited to licenses they own or were explicitly added to. */
export async function getAccessibleLicenseWhere(
  user: Pick<NonNullable<Request["user"]>, "id">
): Promise<Prisma.LicenseWhereInput> {
  const discordAccounts = await db.account.findMany({
    where: { userId: user.id, providerId: "discord" },
    select: { accountId: true },
  });
  const discordIds = discordAccounts.map((account) => account.accountId);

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
