import { expect, test } from "@playwright/test";

import { readFixtures } from "./fixtures";

test("toggling and saving a setting persists across a reload", async ({ page }) => {
  const { licenseId } = readFixtures();

  await page.goto(`/dashboard/server/${licenseId}/configuration`);
  await page.getByRole("tab", { name: "Settings" }).click();

  // Deliberately getByRole("switch") rather than getByLabel: the label text is attached to three
  // separate nodes (the tooltip trigger, the switch itself, and a hidden checkbox input), so
  // getByLabel hits Playwright's strict-mode violation. The switch is the one a user acts on.
  const toggle = page.getByRole("switch", { name: "Enable Discord logs" });
  await expect(toggle).toBeVisible();

  const wasChecked = await toggle.isChecked();
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: !wasChecked });

  await page.getByRole("button", { name: "Save changes" }).click();
  // Match the success toast specifically: /saved|updated/i also matches the
  // "No unsaved changes" status pill ("unsaved" contains "saved"), which trips
  // Playwright strict mode with two results.
  await expect(page.getByText("Configuration saved")).toBeVisible();

  await page.reload();
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByRole("switch", { name: "Enable Discord logs" }))
    .toBeChecked({ checked: !wasChecked });
});
