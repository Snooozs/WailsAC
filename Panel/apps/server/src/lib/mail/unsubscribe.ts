import { createHmac, timingSafeEqual } from "node:crypto";

/** The optional mail categories. Security and account notices have no category: they always go out. */
export const OPTIONAL_MAIL_CATEGORIES = ["licenseReminders", "serverAlerts", "weeklyDigest"] as const;
export type OptionalMailCategory = (typeof OPTIONAL_MAIL_CATEGORIES)[number];

export function isOptionalMailCategory(value: unknown): value is OptionalMailCategory {
  return typeof value === "string" && (OPTIONAL_MAIL_CATEGORIES as readonly string[]).includes(value);
}

function signature(secret: string, userId: string, category: OptionalMailCategory): string {
  return createHmac("sha256", secret).update(`wails-unsubscribe:${userId}:${category}`).digest("base64url").slice(0, 43);
}

/** Unsubscribe links never expire: a mail from last year must still be able to stop the next one. */
export function unsubscribeToken(secret: string, userId: string, category: OptionalMailCategory): string {
  return `${userId}.${category}.${signature(secret, userId, category)}`;
}

export function verifyUnsubscribeToken(
  secret: string,
  token: unknown,
): { userId: string; category: OptionalMailCategory } | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [userId, category, given] = parts as [string, string, string];
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId) || !isOptionalMailCategory(category)) return null;
  const expected = Buffer.from(signature(secret, userId, category));
  const actual = Buffer.from(given);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  return { userId, category };
}

export function unsubscribeUrl(apiUrl: string, secret: string, userId: string, category: OptionalMailCategory): string {
  return `${apiUrl}/email/unsubscribe?t=${encodeURIComponent(unsubscribeToken(secret, userId, category))}`;
}
