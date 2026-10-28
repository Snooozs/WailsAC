import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { generateLicenseKey } from "@wails/crypto";
import { defaultLicenseConfiguration, defaultLicenseSettings } from "../lib/license-configuration.js";
import { serializeLicense } from "../serialize.js";
import { noticeLicenseRedeemed } from "../lib/mail/notices.js";

export const redeemRouter = Router({ caseSensitive: true });

const DEFAULT_DURATION_DAYS = 365;

const redeemSchema = z.object({ code: z.string().min(1) });

redeemRouter.post("/redeem", async (req, res) => {
  const parsed = redeemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const key = await db.redemptionKey.findUnique({ where: { code: parsed.data.code.trim() } });
  if (!key) return res.status(404).json({ error: "invalid_code" });
  if (key.redeemedAt) return res.status(400).json({ error: "already_redeemed" });
  if (key.redeemBy && key.redeemBy <= new Date()) return res.status(400).json({ error: "code_expired" });

  // Atomic claim: the old code read redeemedAt, decided, then wrote it at the end - two parallel
  // requests with the same code (two tabs, or two colluding accounts) could both pass the read
  // above before either write landed, both create a license, and the code silently yields two
  // licenses from one purchase. where: { redeemedAt: null } makes this a single conditional
  // UPDATE - only one concurrent request can ever match it.
  // redeemBy is repeated here so a code cannot be claimed in the gap after the check above.
  const claim = await db.redemptionKey.updateMany({
    where: {
      id: key.id,
      redeemedAt: null,
      ...(key.redeemBy ? { redeemBy: { gt: new Date() } } : {}),
    },
    data: { redeemedAt: new Date(), redeemedByUserId: req.user!.id },
  });
  if (claim.count === 0) return res.status(400).json({ error: "already_redeemed" });

  const expiresAt =
    key.licenseExpiresAt
      ?? (key.licenseType === "LIFETIME"
        ? null
        : new Date(Date.now() + (key.durationDays ?? DEFAULT_DURATION_DAYS) * 86_400_000));

  const license = await db.license.create({
    data: {
      licenseKey: generateLicenseKey(),
      licenseType: key.licenseType,
      expiresAt,
      ownerId: req.user!.id,
      configuration: defaultLicenseConfiguration(),
      settings: defaultLicenseSettings(),
    },
  });

  noticeLicenseRedeemed(license);
  res.status(201).json(serializeLicense(license));
});
