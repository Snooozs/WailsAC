import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { generateLicenseKey } from "@wails/crypto";
import { defaultLicenseConfiguration } from "../lib/license-configuration.js";
import { serializeLicense } from "../serialize.js";

export const redeemRouter = Router();

const DEFAULT_DURATION_DAYS = 365;

const redeemSchema = z.object({ code: z.string().min(1) });

redeemRouter.post("/redeem", async (req, res) => {
  const parsed = redeemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });

  const key = await db.redemptionKey.findUnique({ where: { code: parsed.data.code.trim() } });
  if (!key) return res.status(404).json({ error: "invalid_code" });
  if (key.redeemedAt) return res.status(400).json({ error: "already_redeemed" });

  const expiresAt =
    key.licenseType === "LIFETIME"
      ? null
      : new Date(Date.now() + (key.durationDays ?? DEFAULT_DURATION_DAYS) * 86_400_000);

  const [license] = await db.$transaction([
    db.license.create({
      data: {
        licenseKey: generateLicenseKey(),
        licenseType: key.licenseType,
        expiresAt,
        ownerId: req.user!.id,
        configuration: defaultLicenseConfiguration(),
      },
    }),
    db.redemptionKey.update({
      where: { id: key.id },
      data: { redeemedAt: new Date(), redeemedByUserId: req.user!.id },
    }),
  ]);

  res.status(201).json(serializeLicense(license));
});
