import { Router, type Request } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { getPermanentAccessibleLicenseWhere } from "../lib/license-access.js";
import { invalidateLicensePermission } from "../lib/permission-cache.js";

export const adminAccessRouter = Router({ caseSensitive: true });

const grantSchema = z.object({
  minutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
}).strict();

async function readAccessStatus(
  licenseId: string,
  user: NonNullable<Request["user"]>,
) {
  const permanentWhere = await getPermanentAccessibleLicenseWhere(user);
  const now = new Date();
  const [license, permanentAccess, temporaryAccess] = await Promise.all([
    db.license.findUnique({
      where: { id: licenseId },
      select: { id: true, serverName: true },
    }),
    db.license.findFirst({
      where: { id: licenseId, ...permanentWhere },
      select: { id: true },
    }),
    db.temporaryServerAccess.findFirst({
      where: { userId: user.id, licenseId, expiresAt: { gt: now } },
      select: { expiresAt: true },
    }),
  ]);
  if (!license) return null;
  return {
    licenseId: license.id,
    serverName: license.serverName,
    hasPermanentAccess: permanentAccess !== null,
    hasDashboardAccess: permanentAccess !== null || temporaryAccess !== null,
    temporaryAccessExpiresAt: temporaryAccess?.expiresAt.toISOString() ?? null,
  };
}

adminAccessRouter.get("/admin/licenses/:id/temporary-access", async (req, res) => {
  const status = await readAccessStatus(req.params.id, req.user!);
  if (!status) return res.status(404).json({ error: "not_found" });
  res.set("Cache-Control", "no-store");
  res.json(status);
});

adminAccessRouter.post("/admin/licenses/:id/temporary-access", async (req, res) => {
  const parsed = grantSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const status = await readAccessStatus(req.params.id, req.user!);
  if (!status) return res.status(404).json({ error: "not_found" });
  if (status.hasPermanentAccess) {
    return res.status(409).json({ error: "permanent_access_exists" });
  }

  const expiresAt = new Date(Date.now() + parsed.data.minutes * 60_000);
  await db.temporaryServerAccess.upsert({
    where: {
      userId_licenseId: { userId: req.user!.id, licenseId: req.params.id },
    },
    create: { userId: req.user!.id, licenseId: req.params.id, expiresAt },
    update: { expiresAt },
  });
  invalidateLicensePermission(req.params.id, req.user!.id);

  res.set("Cache-Control", "no-store");
  res.status(201).json({
    ...status,
    hasDashboardAccess: true,
    temporaryAccessExpiresAt: expiresAt.toISOString(),
  });
});

adminAccessRouter.delete("/admin/licenses/:id/temporary-access", async (req, res) => {
  const license = await db.license.findUnique({
    where: { id: req.params.id },
    select: { id: true },
  });
  if (!license) return res.status(404).json({ error: "not_found" });

  await db.temporaryServerAccess.deleteMany({
    where: { userId: req.user!.id, licenseId: license.id },
  });
  invalidateLicensePermission(license.id, req.user!.id);
  res.status(204).end();
});
