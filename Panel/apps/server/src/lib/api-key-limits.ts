import type { License } from "@wails/database";

// Base daily request quota is derived from the bound license's purchased duration rather than
// stored on the APIKey row, so it can never drift out of sync with the license it belongs to.
export function computeDailyLimit(license: Pick<License, "expiresAt" | "createdAt">): number {
  if (!license.expiresAt) return 100; // Lifetime
  const days = Math.round((license.expiresAt.getTime() - license.createdAt.getTime()) / 86_400_000);
  if (days >= 90) return 30; // 3 Monate
  return 10; // 1 Monat (oder kürzer)
}
