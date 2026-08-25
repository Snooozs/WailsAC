import { expect, test } from "@playwright/test";

import { readFixtures } from "./fixtures";

test("bans page shows a real ban record for the license", async ({ page }) => {
  const { licenseId, fixturePlayerName } = readFixtures();

  await page.goto(`/dashboard/server/${licenseId}/bans`);

  await expect(page.getByRole("heading", { name: "Bans" })).toBeVisible();

  // Scoped to the fixture player's own row rather than asserting on a bare "SpeedHack" anywhere
  // on the page: the seed script hands each of its random bans a random detection type from a
  // list that includes SpeedHack, so a page-wide match is a coin flip between one and several
  // hits. Row-scoping also actually asserts the thing that matters - that *this* player's ban
  // carries *that* detection type.
  const row = page.getByRole("row").filter({ hasText: fixturePlayerName });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("SpeedHack");
});
