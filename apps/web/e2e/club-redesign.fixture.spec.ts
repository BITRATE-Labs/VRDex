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
  await expect(hero.getByText("Unverified", { exact: true })).toBeVisible();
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
  await expect(activity.getByText("In group instances · 48")).toBeVisible();
  await expect(activity.getByText("125 members")).toBeVisible();
  await expect(activity.getByText("+5 (2 days)")).toBeVisible();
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
  await expect(activity.getByText("In group instances · 48")).toHaveCount(0);
});

test("club page handles authored artwork, stale activity, automatic policy, and empty schedules @fixture", async ({ page }) => {
  await page.goto("/playwright/community-telemetry?state=club-owner");
  await expect(page.getByText("Community submitted", { exact: true })).toBeVisible();
  await expect(page.getByText("Unverified", { exact: true })).toHaveCount(0);
  const hero = page.getByRole("region", { name: "Afterglow Social" });
  await expect(hero.locator('[style*="background-image"]').first()).toHaveAttribute("style", /profile-image\.png/);
  await expect(page.getByText("In group instances · 48")).toHaveCount(0);
  await page.goto("/playwright/community-telemetry?state=club-automatic");
  await expect(page.getByText("In group instances · 48")).toBeVisible();
  await expect(page.getByText("peak online")).toHaveCount(0);
  await page.goto("/playwright/community-telemetry?state=club-sparse");
  await expect(hero.locator('[style*="background-image"]')).toHaveCount(0);
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent events" })).toHaveCount(0);
});

test("a club's recent events keep each lineup credit separate and return to the right one @fixture", async ({ page }, testInfo) => {
  const url = "/playwright/community-telemetry?state=club-lineup";
  await page.goto(url);
  const recent = page.getByRole("region", { name: "Recent events" });
  const event = recent.getByRole("link", { name: /Afterglow Harbor Sessions/ });
  await expect(event).toContainText("45 peak online");
  await expect(recent.getByRole("link", { name: /Night Shift/ }).filter({ has: page.locator("time") })).toContainText("0 peak online");
  await expect(recent.getByText("peak online")).toHaveCount(2);
  await expect(recent.getByText("DJ Lumen")).toHaveCount(2);
  const shared = recent.getByRole("listitem").filter({ hasText: "Lyric b2b Aurora b2b PSIBO" });
  const sharedCredit = shared.getByRole("link", { name: "Aurora", exact: true });
  await expect(sharedCredit).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(shared.getByRole("link", { name: "PSIBO" })).toHaveAttribute("href", "/playwright-princess-starlight-interstellar-bassline");
  await expect(recent.getByRole("link", { name: "Lyric" })).toHaveCount(0);
  await expect(recent.getByRole("link", { name: /DJ Lumen|Open Decks/ })).toHaveCount(0);
  await expect(recent.locator('time[datetime="2024-09-20"]')).toBeVisible();
  await expect(recent.getByText("Time TBA")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Hosted events" })).toHaveCount(0);
  const credit = recent.getByRole("link", { name: "Aurora on vinyl" });
  const other = recent.getByRole("link", { name: "DJ Aurora", exact: true });
  await expect(other).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(credit).toHaveAttribute("href", "/playwright-dj-aurora");
  const more = recent.getByRole("link", { name: "Full lineup for Night Shift" });
  await expect(more).toHaveAttribute("href", /club-night-shift#event-lineup$/);
  await expect(more).toHaveText("Full lineup");
  const mobile = testInfo.project.use.isMobile;
  for (const link of [credit, sharedCredit, more]) {
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    if (mobile) await link.tap({ modifiers: [] });
    else await link.press("Enter");
    if (link !== more) {
      await expect(page.getByRole("heading", { level: 1, name: "DJ Aurora" })).toBeVisible();
    } else {
      await expect(page.locator("#event-lineup")).toBeInViewport();
      await expect(page.getByText("Orbit", { exact: true }).first()).toBeVisible();
      await expect(page).toHaveURL(/club-night-shift#event-lineup$/);
    }
    await page.goBack();
    await expect(page).toHaveURL(url);
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport({ ratio: 1 });
  }
});

test("club options remain reachable without CSS anchor positioning @fixture", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/playwright/community-telemetry?state=club-lineup");
  const options = page.getByRole("button", { name: "Club options" });
  await expect(options).toBeVisible();
  // Simulate an engine discarding declarations it cannot parse. Popovers are in
  // the top layer, so document scrollWidth alone cannot catch off-screen links.
  await page.evaluate(() => {
    function stripAnchors(sheet: CSSStyleSheet | CSSGroupingRule) {
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSStyleRule) {
          for (const side of ["top", "right"]) {
            if (rule.style.getPropertyValue(side).includes("anchor(")) rule.style.removeProperty(side);
          }
        }
        if ("cssRules" in rule) stripAnchors(rule as CSSGroupingRule);
      }
    }
    for (const sheet of document.styleSheets) {
      if (!sheet.href || new URL(sheet.href).origin === location.origin) stripAnchors(sheet);
    }
  });
  await options.press("Enter");
  const menu = page.locator("[popover]:popover-open");
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  const trigger = (await options.boundingBox())!;
  expect(box.x + box.width).toBeGreaterThanOrEqual(trigger.x);
  for (const name of ["Add event", "Claim profile", "Suggest an edit"]) {
    await expect(page.getByRole("link", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press("Escape");
  await expect(options).toBeFocused();
});

test("when only past events remain, club options keep Add event and respect profile ownership @fixture", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 844 });
  for (const state of ["club-lineup", "club-claimed"]) {
    await page.goto(`/playwright/community-telemetry?state=${state}`);
    await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    if (state === "club-lineup") {
      const archive = page.getByRole("link", { name: /Afterglow event archive/ });
      const label = archive.getByText("Afterglow event archive", { exact: true });
      await expect(label).toBeVisible();
      const box = await label.boundingBox();
      expect(box!.width).toBeGreaterThan(180);
      expect(box!.height).toBeLessThanOrEqual(140);
    }
    const options = page.getByRole("button", { name: "Club options" });
    const add = page.getByRole("link", { name: "Add event" });
    await expect(add).toBeHidden();
    if (testInfo.project.use.isMobile) await options.tap();
    else await options.click();
    await expect(add).toHaveAttribute("href", "/events/new?community=playwright-group-population-managed");
    await expect(add).toBeInViewport({ ratio: 1 });
    const count = state === "club-claimed" ? 0 : 1;
    await expect(page.getByText("Unverified", { exact: true })).toHaveCount(count);
    await expect(page.getByRole("link", { name: "Claim profile" })).toHaveCount(count);
    const suggest = page.getByRole("link", { name: "Suggest an edit" });
    await expect(suggest).toHaveCount(count);
    if (count) {
      await page.setViewportSize({ width: 568, height: 320 });
      await expect(add).toBeInViewport({ ratio: 1 });
      await expect(suggest).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 320, height: 844 });
    }
    await page.keyboard.press("Escape");
    await expect(add).toBeHidden();
    await expect(options).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});
