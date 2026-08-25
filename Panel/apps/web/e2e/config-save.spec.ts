import { expect, test } from "@playwright/test";

import { readFixtures } from "./fixtures";

test("toggling and saving a setting persists across a reload", async ({ page }) => {
  const { licenseId } = readFixtures();

  await page.goto(`/dashboard/server/${licenseId}/configuration`);
  await page.getByRole("tab", { name: "Settings" }).click();

  const toggle = page.getByLabel("Enable Discord logs");
  await expect(toggle).toBeVisible();

  const wasChecked = await toggle.isChecked();
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: !wasChecked });

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/saved|updated/i)).toBeVisible();

  await page.reload();
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByLabel("Enable Discord logs")).toBeChecked({ checked: !wasChecked });
});
