import { expect, test } from "@playwright/test";

import { readFixtures } from "./fixtures";

test("redeeming a valid code creates a license and lands on its server page", async ({ page }) => {
  const { redemptionCode } = readFixtures();

  await page.goto("/dashboard/redeem");
  await page.getByLabel("License or voucher code").fill(redemptionCode);
  await page.getByRole("button", { name: "Redeem" }).click();

  await expect(page).toHaveURL(/\/dashboard\/server\/[^/]+$/);
  await expect(page.getByText(/License redeemed/i)).toBeVisible();
});

test("redeeming an already-used code shows an error instead of silently succeeding", async ({ page }) => {
  const { usedRedemptionCode } = readFixtures();

  await page.goto("/dashboard/redeem");
  await page.getByLabel("License or voucher code").fill(usedRedemptionCode);
  await page.getByRole("button", { name: "Redeem" }).click();

  await expect(page.getByText(/already been redeemed/i)).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard\/redeem$/);
});
