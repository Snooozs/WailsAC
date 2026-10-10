import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { latestWailsVersion } from "@wails/types";
import { generateLicenseKey } from "@wails/crypto";
import { defaultLicenseConfiguration, defaultLicenseSettings } from "../lib/license-configuration.js";
import {
  LICENSE_PLANS,
  API_PLANS,
  API_PLAN_DURATION_DAYS,
  isLicensePlanId,
  isApiPlanId,
  isPlanId,
} from "../lib/plans.js";
import {
  createHeleketInvoice,
  HELEKET_ALLOWED_IP,
  HELEKET_CURRENCIES,
  HELEKET_MIN_INVOICE_AMOUNT_EUR,
  isHeleketConfigured,
  verifyHeleketSignature,
} from "../lib/heleket.js";

export const paymentsRouter = Router({ caseSensitive: true });

paymentsRouter.get("/payments/plans", (_req, res) => {
  res.json({
    licensePlans: Object.entries(LICENSE_PLANS).map(([id, plan]) => ({ id, ...plan })),
    apiPlans: [],
    currencies: HELEKET_CURRENCIES,
  });
});

const checkoutSchema = z.object({
  currencyId: z.string().min(1),
  apiKeyId: z.string().optional(),
  couponCode: z.string().trim().min(1).max(50).optional(),
});

paymentsRouter.post("/payments/plans/:planId/checkout", async (req, res) => {
  const { planId } = req.params;
  if (!isPlanId(planId)) return res.status(404).json({ error: "invalid_plan" });
  if (isApiPlanId(planId)) return res.status(410).json({ error: "api_keys_temporarily_disabled" });
  if (!isLicensePlanId(planId)) return res.status(404).json({ error: "invalid_plan" });

  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  if (!isHeleketConfigured()) return res.status(503).json({ error: "payments_not_configured" });

  const currencyConfig = HELEKET_CURRENCIES.find((c) => c.id === parsed.data.currencyId);
  if (!currencyConfig) return res.status(400).json({ error: "invalid_currency" });

  let apiKeyId: string | null = null;
  let priceEur: number;
  let couponId: string | null = null;
  let couponSnapshot: { discountType: string; discountAmount: number } | null = null;

  priceEur = LICENSE_PLANS[planId].priceEur;

  if (parsed.data.couponCode) {
    const coupon = await db.coupon.findUnique({ where: { code: parsed.data.couponCode.toUpperCase() } });
    if (!coupon || !coupon.isActive || (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) || (coupon.expiresAt && coupon.expiresAt <= new Date())) {
      return res.status(400).json({ error: "invalid_coupon" });
    }
    const releases = await db.version.findMany({ where: { bundle: { isNot: null }, isActive: true }, select: { version: true } });
    const latestVersion = latestWailsVersion(releases)?.version;
    if (coupon.validLatestVersions.length > 0 && (!latestVersion || !coupon.validLatestVersions.includes(latestVersion))) {
      return res.status(400).json({ error: "coupon_not_valid_for_version" });
    }
    couponId = coupon.id;
    couponSnapshot = { discountType: coupon.discountType, discountAmount: coupon.discountAmount };
    priceEur = coupon.discountType === "PERCENTAGE"
      ? Math.max(0.01, priceEur * (1 - coupon.discountAmount / 100))
      : Math.max(0.01, priceEur - coupon.discountAmount);
  }

  if (priceEur < HELEKET_MIN_INVOICE_AMOUNT_EUR) {
    return res.status(422).json({
      error: "payment_amount_below_minimum",
      minimumAmountEur: HELEKET_MIN_INVOICE_AMOUNT_EUR,
    });
  }

  const orderId = randomUUID();

  // Reserve a limited-use coupon before asking the provider to create an invoice. A row lock
  // serializes concurrent checkouts for the same coupon; otherwise maxUses=1 could mint many
  // discounted invoices before any of them reached the paid webhook and incremented usedCount.
  try {
    await db.$transaction(async (tx) => {
      if (couponId) {
        await tx.$queryRaw`SELECT "id" FROM "coupons" WHERE "id" = ${couponId} FOR UPDATE`;
        const [coupon, activeReservations] = await Promise.all([
          tx.coupon.findUnique({ where: { id: couponId } }),
          tx.pendingPayment.count({
            where: {
              couponId,
              isCompleted: false,
              isFailed: false,
              createdAt: { gt: new Date(Date.now() - 65 * 60_000) },
            },
          }),
        ]);
        if (
          !coupon
          || !coupon.isActive
          || (coupon.expiresAt && coupon.expiresAt <= new Date())
          || coupon.discountType !== couponSnapshot?.discountType
          || coupon.discountAmount !== couponSnapshot?.discountAmount
          || (coupon.maxUses !== null && coupon.usedCount + activeReservations >= coupon.maxUses)
        ) {
          throw new Error("coupon_unavailable");
        }
      }

      await tx.pendingPayment.create({
        data: {
          orderId,
          provider: "heleket",
          planId,
          ownerId: req.user!.id,
          apiKeyId,
          couponId,
          amount: Math.round(priceEur * 100),
          currency: "EUR",
        },
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "coupon_unavailable") {
      return res.status(409).json({ error: "coupon_unavailable" });
    }
    throw error;
  }

  let invoice;
  try {
    invoice = await createHeleketInvoice({
      amount: priceEur.toFixed(2),
      orderId,
      toCurrency: currencyConfig.toCurrency,
      network: currencyConfig.network,
    });
  } catch (error) {
    // Heleket's response message is intentionally preserved by HeleketApiError. It contains the
    // actionable provider reason (for example a changed minimum or disabled payment service),
    // while credentials and the signed request body never enter the log.
    console.error("Heleket invoice creation failed:", error);
    await db.pendingPayment.updateMany({
      where: { orderId, isCompleted: false },
      data: { isFailed: true },
    });
    return res.status(502).json({ error: "payment_creation_failed" });
  }

  await db.pendingPayment.update({
    where: { orderId },
    data: { heleketUuid: invoice.uuid },
  });

  res.status(201).json({
    orderId,
    address: invoice.address,
    addressQrCode: invoice.addressQrCode,
    payerAmount: invoice.payerAmount,
    payerCurrency: invoice.payerCurrency,
    expiredAt: invoice.expiredAt,
    priceEur,
  });
});

paymentsRouter.get("/payments/:orderId/status", async (req, res) => {
  const payment = await db.pendingPayment.findUnique({ where: { orderId: req.params.orderId } });
  if (!payment) return res.status(404).json({ error: "not_found" });
  if (payment.ownerId !== req.user!.id) return res.status(404).json({ error: "not_found" });

  if (payment.isCompleted) return res.json({ status: "paid" as const, deliveredLicenseKey: payment.deliveredLicenseKey });
  if (payment.isFailed) return res.json({ status: "failed" as const });
  return res.json({ status: "pending" as const });
});

/**
 * Mounted directly in index.ts with express.raw() BEFORE express.json() (same ordering
 * requirement as the better-auth mount) — Heleket's signature covers the exact raw request
 * body, so it must never pass through a JSON-parse/re-serialize round trip first.
 */
export async function handleHeleketWebhook(req: Request, res: Response) {
  try {
    const clientIp = req.ip;
    if (clientIp !== HELEKET_ALLOWED_IP) {
      console.warn(`Heleket webhook: rejected IP ${clientIp}`);
      return res.status(403).json({ error: "forbidden" });
    }

    const rawBody = (req.body as Buffer).toString("utf8");
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return res.status(400).json({ error: "invalid_json" });
    }

    const sign = payload.sign as string | undefined;
    const status = payload.status as string | undefined;
    const orderId = payload.order_id as string | undefined;
    const heleketUuid = payload.uuid as string | undefined;

    if (!sign || !orderId) return res.status(400).json({ error: "missing_fields" });
    if (!verifyHeleketSignature(payload, sign)) {
      console.error("Heleket webhook: invalid signature for order", orderId);
      return res.status(400).json({ error: "invalid_signature" });
    }

    if ((status === "paid" || status === "paid_over") && payload.is_final === true) {
      await deliverPayment(orderId, heleketUuid);
    } else if (status && ["fail", "wrong_amount", "cancel", "system_fail"].includes(status)) {
      await db.pendingPayment.updateMany({ where: { orderId, isCompleted: false }, data: { isFailed: true } });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("Heleket webhook error:", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

async function deliverPayment(orderId: string, heleketUuid?: string) {
  // Claim and delivery share one transaction. If license creation fails, isCompleted rolls back
  // too, so a provider retry can recover instead of leaving a paid order undelivered forever.
  // An earlier fail, wrong_amount, cancel or system_fail report does not block delivery: money
  // that arrives later still makes this a paid order, and refusing it would leave a paying
  // customer without a license.
  await db.$transaction(async (tx) => {
    const claim = await tx.pendingPayment.updateMany({
      where: { orderId, isCompleted: false },
      data: { isCompleted: true },
    });
    if (claim.count === 0) return;

    const payment = await tx.pendingPayment.findUniqueOrThrow({ where: { orderId } });
    if (payment.heleketUuid && heleketUuid && payment.heleketUuid !== heleketUuid) {
      throw new Error("heleket_uuid_mismatch");
    }

    if (isLicensePlanId(payment.planId)) {
      const plan = LICENSE_PLANS[payment.planId];
      const expiresAt = plan.durationDays === null ? null : new Date(Date.now() + plan.durationDays * 86_400_000);
      const licenseKey = generateLicenseKey();

      await tx.license.create({
        data: {
          licenseKey,
          licenseType: "BASIC",
          expiresAt,
          ownerId: payment.ownerId,
          configuration: defaultLicenseConfiguration(),
          settings: defaultLicenseSettings(),
        },
      });
      await tx.pendingPayment.update({
        where: { orderId },
        data: { deliveredLicenseKey: licenseKey, ...(heleketUuid ? { heleketUuid } : {}) },
      });
      if (payment.couponId) {
        await tx.coupon.update({
          where: { id: payment.couponId },
          data: { usedCount: { increment: 1 } },
        });
      }
      console.log(`Heleket: license ${licenseKey} delivered for order ${orderId}`);
      return;
    }

    if (isApiPlanId(payment.planId) && payment.apiKeyId) {
      const plan = API_PLANS[payment.planId];
      const paidPlanExpiresAt = new Date(Date.now() + API_PLAN_DURATION_DAYS * 86_400_000);

      await tx.aPIKey.update({
        where: { id: payment.apiKeyId },
        data: { paidHourlyLimit: plan.hourlyLimit, paidPlanExpiresAt },
      });
      await tx.pendingPayment.update({
        where: { orderId },
        data: { ...(heleketUuid ? { heleketUuid } : {}) },
      });
      console.log(`Heleket: API plan ${payment.planId} applied to key ${payment.apiKeyId} for order ${orderId}`);
      return;
    }

    throw new Error(`unresolvable_pending_payment:${orderId}`);
  });
}
