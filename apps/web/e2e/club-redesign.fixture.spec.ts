import { expect, test, type Locator, type Page } from "@playwright/test";

const clubUrl = (state: string) => `/playwright/community-telemetry?state=club-${state}`;
const clubHeader = (page: Page) => page.getByRole("region", { name: "Afterglow Social" });
const recentEvents = (page: Page) => page.getByRole("region", { name: "Recent events" });
const bannerImage = '[style*="background-image"]';
const population = "In group instances · 48";

function clubActions(scope: Page | Locator) {
  const link = (name: string) => scope.getByRole("link", { name });
  return {
    options: scope.getByRole("button", { name: "Club options" }),
    add: link("Add event"),
    claim: link("Claim profile"),
    suggest: link("Suggest an edit"),
  };
}

test("club visitors see the banner above identity, next event, and only permitted peaks @fixture", async ({ page, isMobile }, testInfo) => {
  await page.clock.install({ time: new Date() });
  await page.goto(clubUrl("group"));
  const hero = clubHeader(page);
  const banner = hero.locator(bannerImage).first();
  await expect(banner).toBeVisible();
  const [artwork, title] = await Promise.all([banner.boundingBox(), hero.getByRole("heading", { level: 1 }).boundingBox()]);
  expect(artwork!.y + artwork!.height).toBeLessThan(title!.y);
  await expect(hero.getByRole("link", { name: /Next event.*Afterglow Harbor Sessions/ })).toBeVisible();
  await expect(hero.getByText("Unclaimed", { exact: true })).toHaveCount(0);
  await expect(hero.getByText("Unverified", { exact: true })).toBeVisible();
  const { options, claim, suggest } = clubActions(hero);
  const { x, y, width } = (await options.boundingBox())!;
  expect(y).toBeGreaterThan(artwork!.y);
  expect(x + width).toBeGreaterThan(artwork!.x + artwork!.width - 16);
  await expect(claim).toBeHidden();
  await options.press("Enter");
  await expect(claim).toBeVisible();
  await expect(suggest).toBeVisible();
  await claim.press("Escape");
  await expect(claim).toBeHidden();
  await expect(options).toBeFocused();

  const activity = page.getByRole("region", { name: "Group activity" });
  for (const text of [population, "125 members", "+5 (2 days)"]) {
    await expect(activity.getByText(text)).toBeVisible();
  }
  await expect(page.getByRole("img", { name: "Population history" })).toHaveCount(0);

  const recent = recentEvents(page);
  await expect(recent.getByRole("link").locator("div > strong")).toHaveText(["Afterglow night", "Open Decks", "Late Night"]);
  const recentLink = recent.getByRole("link", { name: /Afterglow night/ });
  const row = recent.getByRole("listitem").first();
  expect((await recentLink.boundingBox())?.width).toBe((await row.boundingBox())?.width);
  await expect(recentLink.locator("time")).toBeVisible();
  if (!isMobile) {
    const background = () => recentLink.evaluate(link => getComputedStyle(link).backgroundColor);
    const before = await background();
    await recentLink.hover({ position: { x: 4, y: 4 } });
    await expect.poll(background).not.toBe(before);
  }
  await expect(row).toContainText("45 peak online");
  await expect(recent.getByText("peak online")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await page.screenshot({ path: testInfo.outputPath("club-redesign.png"), fullPage: true });

  await page.clock.fastForward(7 * 60_000);
  await expect(activity.getByText(population)).toHaveCount(0);
});

test("club page handles authored artwork, stale activity, automatic policy, and empty schedules @fixture", async ({ page }) => {
  await page.goto(clubUrl("owner"));
  await expect(page.getByText("Community submitted", { exact: true })).toBeVisible();
  await expect(page.getByText("Unverified", { exact: true })).toHaveCount(0);
  const banners = clubHeader(page).locator(bannerImage);
  await expect(banners.first()).toHaveAttribute("style", /profile-image\.png/);
  await expect(page.getByText(population)).toHaveCount(0);
  await page.goto(clubUrl("automatic"));
  await expect(page.getByText(population)).toBeVisible();
  await expect(page.getByText("peak online")).toHaveCount(0);
  await page.goto(clubUrl("sparse"));
  await expect(banners).toHaveCount(0);
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent events" })).toHaveCount(0);
});

test("a club's recent events keep each lineup credit separate and return to the right one @fixture", async ({ page, isMobile }) => {
  const url = clubUrl("lineup");
  await page.goto(url);
  const recent = recentEvents(page);
  const linkNamed = (name: string | RegExp) => recent.getByRole("link", { name });
  await expect(linkNamed(/Afterglow Harbor Sessions/)).toContainText("45 peak online");
  await expect(linkNamed(/Night Shift/).filter({ has: page.locator("time") })).toContainText("0 peak online");
  await expect(recent.getByText("peak online")).toHaveCount(2);
  await expect(recent.getByText("DJ Lumen")).toHaveCount(2);
  const shared = recent.getByRole("listitem").filter({ hasText: "Lyric b2b Aurora b2b PSIBO" });
  const sharedCredit = shared.getByRole("link", { name: "Aurora", exact: true });
  await expect(shared.getByRole("link", { name: "PSIBO" }))
    .toHaveAttribute("href", "/playwright-princess-starlight-interstellar-bassline");
  await expect(linkNamed("Lyric")).toHaveCount(0);
  await expect(linkNamed(/DJ Lumen|Open Decks/)).toHaveCount(0);
  await expect(recent.locator('time[datetime="2024-09-20"]')).toBeVisible();
  await expect(recent.getByText("Time TBA")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Hosted events" })).toHaveCount(0);
  const credit = linkNamed("Aurora on vinyl");
  const other = recent.getByRole("link", { name: "DJ Aurora", exact: true });
  for (const artist of [credit, sharedCredit, other]) {
    await expect(artist).toHaveAttribute("href", "/playwright-dj-aurora");
  }
  const more = linkNamed("Full lineup for Night Shift");
  await expect(more).toHaveAttribute("href", /club-night-shift#event-lineup$/);
  await expect(more).toHaveText("Full lineup");
  for (const link of [credit, sharedCredit, more]) {
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    if (isMobile) await link.tap({ modifiers: [] });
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
  await page.goto(clubUrl("lineup"));
  const { options } = clubActions(page);
  await expect(options).toBeVisible();
  // Strip unsupported anchors. The top-layer menu can overflow without widening the page.
  await page.evaluate(() => {
    function stripAnchors(sheet: CSSStyleSheet | CSSGroupingRule) {
      for (const rule of sheet.cssRules) {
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

test("when only past events remain, club options keep Add event and respect profile ownership @fixture", async ({ page, isMobile }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  for (const state of ["lineup", "claimed"]) {
    await page.goto(clubUrl(state));
    await page.addStyleTag({ content: "html { font-size: 200% !important }" });
    if (state === "lineup") {
      const archive = page.getByRole("link", { name: /Afterglow event archive/ });
      const label = archive.getByText("Afterglow event archive", { exact: true });
      await expect(label).toBeVisible();
      const { width, height } = (await label.boundingBox())!;
      expect(width).toBeGreaterThan(180);
      expect(height).toBeLessThanOrEqual(140);
    }
    const { options, add, claim, suggest } = clubActions(page);
    await expect(add).toBeHidden();
    if (isMobile) await options.tap();
    else await options.click();
    await expect(add).toHaveAttribute("href", "/events/new?community=playwright-group-population-managed");
    await expect(add).toBeInViewport({ ratio: 1 });
    const count = state === "claimed" ? 0 : 1;
    const unverified = page.getByText("Unverified", { exact: true });
    for (const item of [unverified, claim, suggest]) await expect(item).toHaveCount(count);
    if (count) {
      await page.setViewportSize({ width: 568, height: 320 });
      await expect(add).toBeInViewport({ ratio: 1 });
      await expect(suggest).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 320, height: 844 });
    }
    await page.keyboard.press("Escape");
    await expect(add).toBeHidden();
    await expect(options).toBeFocused();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});
