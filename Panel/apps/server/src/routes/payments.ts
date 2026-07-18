import { randomUUID } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { generateLicenseKey } from "@wails/crypto";
import { defaultLicenseConfiguration } from "../lib/license-configuration.js";
import {
  LICENSE_PLANS,
  API_PLANS,
  API_PLAN_DURATION_DAYS,
  isLicensePlanId,
  isApiPlanId,
  isPlanId,
} from "../lib/plans.js";
import { createHeleketInvoice, isHeleketConfigured, verifyHeleketSignature, HELEKET_ALLOWED_IP, HELEKET_CURRENCIES } from "../lib/heleket.js";

export const paymentsRouter = Router();

paymentsRouter.get("/payments/plans", (_req, res) => {
  res.json({
    licensePlans: Object.entries(LICENSE_PLANS).map(([id, plan]) => ({ id, ...plan })),
    apiPlans: Object.entries(API_PLANS).map(([id, plan]) => ({ id, ...plan })),
    currencies: HELEKET_CURRENCIES,
  });
});

const checkoutSchema = z.object({
  currencyId: z.string().min(1),
  apiKeyId: z.string().optional(),
});

paymentsRouter.post("/payments/plans/:planId/checkout", async (req, res) => {
  const { planId } = req.params;
  if (!isPlanId(planId)) return res.status(404).json({ error: "invalid_plan" });

  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  if (!isHeleketConfigured()) return res.status(503).json({ error: "payments_not_configured" });

  const currencyConfig = HELEKET_CURRENCIES.find((c) => c.id === parsed.data.currencyId);
  if (!currencyConfig) return res.status(400).json({ error: "invalid_currency" });

  let apiKeyId: string | null = null;
  let priceEur: number;

  if (isApiPlanId(planId)) {
    if (!parsed.data.apiKeyId) return res.status(400).json({ error: "api_key_id_required" });
    const key = await db.aPIKey.findUnique({ where: { id: parsed.data.apiKeyId } });
    if (!key || key.userId !== req.user!.id) return res.status(404).json({ error: "api_key_not_found" });
    apiKeyId = key.id;
    priceEur = API_PLANS[planId].priceEur;
  } else {
    priceEur = LICENSE_PLANS[planId].priceEur;
  }

  const orderId = randomUUID();

  let invoice;
  try {
    invoice = await createHeleketInvoice({
      amount: priceEur.toFixed(2),
      orderId,
      toCurrency: currencyConfig.toCurrency,
      network: currencyConfig.network,
    });
  } catch (error) {
    console.error("Heleket invoice creation failed:", error);
    return res.status(502).json({ error: "heleket_invoice_failed" });
  }

  await db.pendingPayment.create({
    data: {
      orderId,
      heleketUuid: invoice.uuid,
      provider: "heleket",
      planId,
      ownerId: req.user!.id,
      apiKeyId,
      amount: priceEur,
      currency: "EUR",
    },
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
    if (!verifyHeleketSignature(rawBody, sign)) {
      console.error("Heleket webhook: invalid signature for order", orderId);
      return res.status(400).json({ error: "invalid_signature" });
    }

    if (status === "paid" || status === "paid_over") {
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
  // Atomic claim before doing any delivery work: Heleket (like most payment gateways) retries
  // webhook delivery on a non-2xx/timeout response, and can legitimately fire the same "paid"
  // callback twice. The old code read isCompleted, decided, and only wrote it true at the very
  // end - two concurrent deliveries for the same order_id could both read isCompleted: false
  // before either write landed, both proceed, and both create a license (or double-credit an API
  // key) for a single payment. The where: { isCompleted: false } below is a single atomic
  // UPDATE - Postgres row-level locking means only one concurrent caller can ever match it.
  const claim = await db.pendingPayment.updateMany({
    where: { orderId, isCompleted: false },
    data: { isCompleted: true },
  });
  if (claim.count === 0) return;

  const payment = await db.pendingPayment.findUniqueOrThrow({ where: { orderId } });

  if (isLicensePlanId(payment.planId)) {
    const plan = LICENSE_PLANS[payment.planId];
    const expiresAt = plan.durationDays === null ? null : new Date(Date.now() + plan.durationDays * 86_400_000);
    const licenseKey = generateLicenseKey();

    await db.$transaction([
      db.license.create({
        data: {
          licenseKey,
          licenseType: "BASIC",
          expiresAt,
          ownerId: payment.ownerId,
          configuration: defaultLicenseConfiguration(),
        },
      }),
      db.pendingPayment.update({
        where: { orderId },
        data: { deliveredLicenseKey: licenseKey, ...(heleketUuid ? { heleketUuid } : {}) },
      }),
    ]);
    console.log(`Heleket: license ${licenseKey} delivered for order ${orderId}`);
  } else if (isApiPlanId(payment.planId) && payment.apiKeyId) {
    const plan = API_PLANS[payment.planId];
    const paidPlanExpiresAt = new Date(Date.now() + API_PLAN_DURATION_DAYS * 86_400_000);

    await db.$transaction([
      db.aPIKey.update({
        where: { id: payment.apiKeyId },
        data: { paidHourlyLimit: plan.hourlyLimit, paidPlanExpiresAt },
      }),
      db.pendingPayment.update({
        where: { orderId },
        data: { ...(heleketUuid ? { heleketUuid } : {}) },
      }),
    ]);
    console.log(`Heleket: API plan ${payment.planId} applied to key ${payment.apiKeyId} for order ${orderId}`);
  } else {
    console.error("Heleket: unresolvable pending payment for order", orderId, payment.planId, payment.apiKeyId);
  }
}
