import { expect, test } from "@playwright/test";

test("the fabricated session is treated as a real logged-in user", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).not.toHaveURL(/\/login/);
});
