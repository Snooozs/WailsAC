import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { generateRedemptionCode } from "@wails/crypto";
import { serializeCoupon, serializeRedemptionKey, serializeUser, serializeVersion } from "../serialize.js";
import { getSystemMetrics } from "../lib/system-metrics.js";

export const adminRouter = Router();

const LICENSE_TYPES = ["TRIAL", "BASIC", "PRO", "BUSINESS", "ENTERPRISE", "LIFETIME"] as const;

adminRouter.get("/admin/system-metrics", async (_req, res) => {
  res.json(await getSystemMetrics());
});

adminRouter.get("/admin/redemption-keys", async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

  const where = search ? { code: { contains: search, mode: "insensitive" as const } } : {};

  const [keys, totalCount] = await Promise.all([
    db.redemptionKey.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: { redeemedByUser: { select: { username: true } } },
    }),
    db.redemptionKey.count({ where }),
  ]);

  res.json({
    keys: keys.map(serializeRedemptionKey),
    pagination: { totalCount, totalPages: Math.ceil(totalCount / limit) },
  });
});

const createRedemptionKeysSchema = z.object({
  licenseType: z.enum(LICENSE_TYPES),
  durationDays: z.number().int().positive().nullable().optional(),
  count: z.number().int().min(1).max(50).default(1),
});

adminRouter.post("/admin/redemption-keys", async (req, res) => {
  const parsed = createRedemptionKeysSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const { licenseType, count } = parsed.data;
  const durationDays = licenseType === "LIFETIME" ? null : (parsed.data.durationDays ?? null);

  const keys = await db.$transaction(
    Array.from({ length: count }, () =>
      db.redemptionKey.create({
        data: { code: generateRedemptionCode(), licenseType, durationDays },
        include: { redeemedByUser: { select: { username: true } } },
      })
    )
  );

  res.status(201).json(keys.map(serializeRedemptionKey));
});

adminRouter.get("/admin/coupons", async (_req, res) => {
  const coupons = await db.coupon.findMany({ orderBy: { createdAt: "desc" } });
  res.json(coupons.map(serializeCoupon));
});

adminRouter.patch("/admin/coupons/:id/toggle", async (req, res) => {
  const coupon = await db.coupon.findUnique({ where: { id: req.params.id } });
  if (!coupon) return res.status(404).json({ error: "not_found" });
  await db.coupon.update({ where: { id: coupon.id }, data: { isActive: !coupon.isActive } });
  res.status(204).end();
});

const createCouponSchema = z.object({
  code: z.string().min(1).max(50),
  discountType: z.enum(["PERCENTAGE", "FIXED"]),
  discountAmount: z.number().int().positive(),
  maxUses: z.number().int().positive().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

adminRouter.post("/admin/coupons", async (req, res) => {
  const parsed = createCouponSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const code = parsed.data.code.toUpperCase().trim();
  const existing = await db.coupon.findUnique({ where: { code } });
  if (existing) return res.status(409).json({ error: "code_taken" });

  const coupon = await db.coupon.create({
    data: {
      code,
      discountType: parsed.data.discountType,
      discountAmount: parsed.data.discountAmount,
      maxUses: parsed.data.maxUses ?? null,
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
    },
  });
  res.status(201).json(serializeCoupon(coupon));
});

adminRouter.delete("/admin/coupons/:id", async (req, res) => {
  const coupon = await db.coupon.findUnique({ where: { id: req.params.id } });
  if (!coupon) return res.status(404).json({ error: "not_found" });
  await db.coupon.delete({ where: { id: coupon.id } });
  res.status(204).end();
});

const upsertVersionSchema = z.object({
  version: z.string().min(1).max(50),
  changelog: z.string().min(1),
});

adminRouter.post("/admin/versions", async (req, res) => {
  const parsed = upsertVersionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const version = await db.version.upsert({
    where: { version: parsed.data.version },
    create: { version: parsed.data.version, changelog: parsed.data.changelog },
    update: { changelog: parsed.data.changelog },
  });
  res.status(201).json(serializeVersion(version));
});

adminRouter.get("/admin/users", async (_req, res) => {
  const users = await db.user.findMany({ orderBy: { createdAt: "desc" } });
  res.json(users.map(serializeUser));
});

adminRouter.patch("/admin/users/:id/toggle-ban", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "not_found" });
  if (user.id === req.user!.id) return res.status(400).json({ error: "cannot_ban_self" });
  await db.user.update({ where: { id: user.id }, data: { isBanned: !user.isBanned } });
  res.status(204).end();
});

adminRouter.patch("/admin/users/:id/toggle-admin", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "not_found" });
  if (user.id === req.user!.id) return res.status(400).json({ error: "cannot_demote_self" });
  await db.user.update({ where: { id: user.id }, data: { isAdmin: !user.isAdmin } });
  res.status(204).end();
});

adminRouter.delete("/admin/users/:id", async (req, res) => {
  const user = await db.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).json({ error: "not_found" });
  if (user.id === req.user!.id) return res.status(400).json({ error: "cannot_delete_self" });

  // License.ownerId isn't a real FK (a license outlives its owner's account by design, e.g. for
  // ownership transfer), so deleting a user with active licenses would silently orphan their
  // servers instead of failing loudly — block it explicitly and make the admin deal with the
  // licenses first (transfer or ban) rather than losing track of them.
  const ownedLicenseCount = await db.license.count({ where: { ownerId: user.id } });
  if (ownedLicenseCount > 0) return res.status(409).json({ error: "user_has_licenses" });

  await db.user.delete({ where: { id: user.id } });
  res.status(204).end();
});

const toggleLicenseBanSchema = z.object({ banReason: z.string().max(500).optional() });

adminRouter.patch("/admin/licenses/:id/toggle-ban", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = toggleLicenseBanSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const banning = !license.isBanned;
  await db.license.update({
    where: { id: license.id },
    data: { isBanned: banning, banReason: banning ? (parsed.data.banReason ?? null) : null },
  });
  res.status(204).end();
});

adminRouter.post("/admin/licenses/:id/reset-ip", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });

  await db.$transaction([
    db.license.update({ where: { id: license.id }, data: { serverIp: null } }),
    db.serverLog.create({
      data: {
        licenseId: license.id,
        severity: "warning",
        category: "ADMIN",
        message: `Server-IP von Admin ${req.user!.username} zurückgesetzt`,
      },
    }),
  ]);
  res.status(204).end();
});

const DURATION_DAYS: Record<"week" | "month" | "3months", number> = { week: 7, month: 30, "3months": 90 };

const modifyDurationSchema = z.object({
  action: z.enum(["add", "remove"]),
  unit: z.enum(["week", "month", "3months", "lifetime"]),
});

adminRouter.post("/admin/licenses/:id/modify-duration", async (req, res) => {
  const license = await db.license.findUnique({ where: { id: req.params.id } });
  if (!license) return res.status(404).json({ error: "not_found" });

  const parsed = modifyDurationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  const { action, unit } = parsed.data;

  if (unit === "lifetime") {
    // "Remove lifetime" has no sensible target date — an admin undoing a lifetime grant should
    // pick a concrete new expiry via "add" afterwards instead of us guessing one.
    if (action === "remove") return res.status(400).json({ error: "cannot_remove_lifetime" });
    await db.license.update({ where: { id: license.id }, data: { expiresAt: null, licenseType: "LIFETIME" } });
    return res.status(204).end();
  }

  if (license.expiresAt === null) return res.status(409).json({ error: "license_is_lifetime" });

  const days = DURATION_DAYS[unit];
  if (days === undefined) return res.status(400).json({ error: "invalid_unit" });
  const base = action === "add" && license.expiresAt < new Date() ? new Date() : license.expiresAt;
  const deltaMs = days * 86_400_000 * (action === "add" ? 1 : -1);
  const newExpiresAt = new Date(base.getTime() + deltaMs);

  await db.license.update({ where: { id: license.id }, data: { expiresAt: newExpiresAt } });
  res.status(204).end();
});
