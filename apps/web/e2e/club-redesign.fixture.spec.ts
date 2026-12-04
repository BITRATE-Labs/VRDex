import { expect, test } from "@playwright/test";

test("club visitors see the banner above identity, next event, and only permitted peaks @fixture", async ({ page }, testInfo) => {
  await page.clock.install({ time: new Date() });
  await page.goto("/playwright/community-telemetry?state=club-group");
  const hero = page.getByRole("region", { name: "Afterglow Social" });
  const banner = hero.locator('[style*="background-image"]').first();
  await expect(banner).toBeVisible();
  const [artwork, title] = await Promise.all([banner.boundingBox(), hero.getByRole("heading", { level: 1 }).boundingBox()]);
  expect(artwork!.y + artwork!.height).toBeLessThan(title!.y);
  await expect(hero.getByRole("link", { name: /Next event.*Afterglow Harbor Sessions/ })).toBeVisible();
  await expect(hero.getByText("Unclaimed", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Claim profile" })).toBeVisible();

  const activity = page.getByRole("region", { name: "Group activity" });
  await expect(activity.getByText("48 people in group instances")).toBeVisible();
  await expect(activity.getByText("125 members")).toBeVisible();
  await expect(activity.getByText("+5 in the past 2 days")).toBeVisible();
  await expect(page.getByRole("img", { name: "Population history" })).toHaveCount(0);
  const recent = page.getByRole("region", { name: "Recent events" });
  await expect(recent.getByRole("link")).toHaveText(["Afterglow night", "Open Decks", "Late Night"]);
  await expect(recent.getByRole("listitem").first()).toContainText("45 peak online");
  await expect(recent.getByText("peak online")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(await page.evaluate(() => innerWidth));
  await page.screenshot({ path: testInfo.outputPath("club-redesign.png"), fullPage: true });

  await page.clock.fastForward(7 * 60_000);
  await expect(activity.getByText("48 people in group instances")).toHaveCount(0);
});

test("club page handles authored artwork, stale activity, automatic policy, and empty schedules @fixture", async ({ page }) => {
  await page.goto("/playwright/community-telemetry?state=club-owner");
  const hero = page.getByRole("region", { name: "Afterglow Social" });
  await expect(hero.locator('[style*="background-image"]').first()).toHaveAttribute("style", /profile-image\.png/);
  await expect(page.getByText("48 people in group instances")).toHaveCount(0);
  await page.goto("/playwright/community-telemetry?state=club-automatic");
  await expect(page.getByText("48 people in group instances")).toBeVisible();
  await expect(page.getByText("peak online")).toHaveCount(0);
  await page.goto("/playwright/community-telemetry?state=club-sparse");
  await expect(hero.locator('[style*="background-image"]')).toHaveCount(0);
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent events" })).toHaveCount(0);
});
