import { expect, test } from "@playwright/test";

import { readFixtures } from "./fixtures";

test("bans page shows a real ban record for the license", async ({ page }) => {
  const { licenseId, fixturePlayerName } = readFixtures();

  await page.goto(`/dashboard/server/${licenseId}/bans`);

  await expect(page.getByRole("heading", { name: "Bans" })).toBeVisible();
  await expect(page.getByText(fixturePlayerName)).toBeVisible();
  await expect(page.getByText("SpeedHack")).toBeVisible();
});
