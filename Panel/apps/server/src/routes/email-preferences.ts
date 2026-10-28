import { Router } from "express";
import { z } from "zod";
import { db } from "@wails/database";
import { EMAIL_LOCALES, type EmailPreferences } from "@wails/types";
import { isDeliverableUserEmail, normalizeAddress } from "../lib/mail/addresses.js";
import { asLocale } from "../lib/mail/notices.js";

/** The signed-in user's own email settings (account page). */
export const emailPreferencesRouter = Router({ caseSensitive: true });

async function readPreferences(userId: string): Promise<EmailPreferences | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true, emailPreference: true },
  });
  if (!user) return null;
  const address = normalizeAddress(user.email);
  const suppressed = address ? Boolean(await db.mailSuppression.findUnique({ where: { address } })) : false;
  const preference = user.emailPreference;
  return {
    email: user.email,
    deliverable: isDeliverableUserEmail(user.email, user.emailVerified),
    suppressed,
    licenseReminders: preference?.licenseReminders ?? true,
    serverAlerts: preference?.serverAlerts ?? true,
    weeklyDigest: preference?.weeklyDigest ?? false,
    locale: asLocale(preference?.locale),
  };
}

emailPreferencesRouter.get("/account/email-preferences", async (req, res) => {
  const body = await readPreferences(req.user!.id);
  if (!body) return res.status(404).json({ error: "not_found" });
  res.set("Cache-Control", "no-store");
  res.json(body);
});

const updateSchema = z
  .object({
    licenseReminders: z.boolean().optional(),
    serverAlerts: z.boolean().optional(),
    weeklyDigest: z.boolean().optional(),
    locale: z.enum(EMAIL_LOCALES).optional(),
  })
  .strict();

emailPreferencesRouter.put("/account/email-preferences", async (req, res) => {
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "invalid_body" });
  await db.emailPreference.upsert({
    where: { userId: req.user!.id },
    create: { userId: req.user!.id, ...parsed.data },
    update: parsed.data,
  });
  const body = await readPreferences(req.user!.id);
  res.set("Cache-Control", "no-store");
  res.json(body);
});
