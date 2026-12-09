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
  const options = hero.getByRole("button", { name: "Club options" });
  const optionsBox = await options.boundingBox();
  expect(optionsBox!.y).toBeGreaterThan(artwork!.y);
  expect(optionsBox!.x + optionsBox!.width).toBeGreaterThan(artwork!.x + artwork!.width - 16);
  const claim = hero.getByRole("link", { name: "Claim profile" });
  await expect(claim).toBeHidden();
  await options.press("Enter");
  await expect(claim).toBeVisible();
  await expect(hero.getByRole("link", { name: "Suggest an edit" })).toBeVisible();
  await claim.press("Escape");
  await expect(claim).toBeHidden();
  await expect(options).toBeFocused();

  const activity = page.getByRole("region", { name: "Group activity" });
  await expect(activity.getByText("48 people in group instances")).toBeVisible();
  await expect(activity.getByText("125 members")).toBeVisible();
  await expect(activity.getByText("+5 in the past 2 days")).toBeVisible();
  await expect(page.getByRole("img", { name: "Population history" })).toHaveCount(0);
  const recent = page.getByRole("region", { name: "Recent events" });
  await expect(recent.getByRole("link").locator("div > strong")).toHaveText(["Afterglow night", "Open Decks", "Late Night"]);
  const recentLink = recent.getByRole("link", { name: /Afterglow night/ });
  const row = recent.getByRole("listitem").first();
  expect((await recentLink.boundingBox())?.width).toBe((await row.boundingBox())?.width);
  await expect(recentLink.locator("time")).toBeVisible();
  if (!testInfo.project.use.isMobile) {
    const unhoveredBackground = await recentLink.evaluate(link => getComputedStyle(link).backgroundColor);
    await recentLink.hover({ position: { x: 4, y: 4 } });
    await expect.poll(() => recentLink.evaluate(link => getComputedStyle(link).backgroundColor)).not.toBe(unhoveredBackground);
  }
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
