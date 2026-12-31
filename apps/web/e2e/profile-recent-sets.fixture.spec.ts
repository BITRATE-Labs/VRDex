import { expect, test, type Page } from "@playwright/test";

async function recentSets(page: Page) {
  await expect(page.getByRole("heading", { name: "Recent sets", exact: true })).toHaveCount(1);
  return page.getByRole("list", { name: "Recent sets" });
}

test("a DJ profile separates listening from the exact shared and solo rows @fixture", async ({ page, isMobile }) => {
  await page.goto("/playwright-ellis");
  const history = await recentSets(page);
  await expect(page.getByText("No events", { exact: true })).toHaveCount(0);
  const recording = "https://soundcloud.com/ellis/night-shift";
  const listen = history.getByRole("link", { name: "Listen to Ellis at Night Shift" });
  await expect(listen).toHaveAttribute("href", recording);
  await expect(listen).toHaveAttribute("rel", /noreferrer/);
  const event = "/playwright-afterglow-social/events/playwright-night-shift";
  for (const [index, id] of ["duo", "solo"].entries()) {
    const target = event + "#set-" + id;
    const row = history.getByRole("listitem").nth(index);
    const link = row.getByRole("link", { name: /^Night Shift/ });
    await expect(row.getByRole("link")).toHaveCount(index === 0 ? 2 : 1);
    await expect(link).toHaveAttribute("href", target);
    if (isMobile) await link.tap({ modifiers: [] });
    else {
      await link.focus();
      await page.keyboard.press("Enter");
    }
    await expect(page).toHaveURL(url => url.pathname + url.hash === target, { timeout: 20_000 });
    await expect(page.locator("#set-" + id)).toBeInViewport();
    await page.goBack();
    await expect(link).toBeVisible();
    if (!isMobile) await expect(link).toBeFocused();
  }
  await page.context().route(recording, route => route.fulfill({ status: 200, body: "Fixture recording" }));
  const popup = page.waitForEvent("popup");
  if (isMobile) await listen.tap();
  else await listen.press("Enter");
  const player = await popup;
  await expect(player).toHaveURL(recording);
  await player.close();
  await expect(page).toHaveURL(/\/playwright-ellis$/);
});

test("a club listing marks only the artist's unconfirmed appearance @fixture", async ({ page }, testInfo) => {
  await page.goto("/playwright-ellis-upcoming");
  const label = "Unconfirmed appearance";
  const link = page.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  const card = page.getByRole("article").filter({ has: link });
  await expect(card.getByText(label, { exact: true })).toBeVisible();
  await expect(link).toHaveAccessibleDescription(label);
  await expect(card.getByRole("link", { name: "Afterglow event listing" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "July Fourth Sessions" })).toBeVisible();
  await expect(page.getByText(label, { exact: true })).toHaveCount(1);
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await card.screenshot({ path: testInfo.outputPath("unconfirmed-appearance.png"), animations: "disabled" });
  }
  await page.goto("/playwright-event-only-profile");
  await expect(page.getByRole("heading", { name: "July Fourth Sessions" })).toBeVisible();
  await expect(page.getByText(label, { exact: true })).toHaveCount(0);
});

test("recent sets coexist with upcoming events and land below the header at enlarged text @fixture", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/playwright-ellis-upcoming");
  await page.addStyleTag({ content: "html {font-size:200% !important}" });
  const history = await recentSets(page);
  await expect(page.getByRole("heading", { name: "Afterglow Harbor Sessions" })).toBeVisible();
  const links = history.getByRole("link");
  await expect(links).toHaveCount(3);
  expect(await history.evaluate(list => list.scrollWidth <= list.clientWidth + 1)).toBe(true);
  for (const link of await links.all()) {
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  const target = history.getByRole("link", { name: /Noa b2b Ellis/ });
  if (isMobile) await target.tap({ modifiers: [] });
  else await target.press("Enter");
  const row = page.locator("#set-duo");
  await expect(row).toBeInViewport({ timeout: 20_000 });
  await expect.poll(() => row.evaluate(element => {
    const header = document.querySelector('[aria-label="Primary navigation"]')?.closest("header");
    const bounds = element.getBoundingClientRect();
    return bounds.top >= (header?.getBoundingClientRect().bottom ?? 0) && bounds.bottom <= innerHeight;
  })).toBe(true);
});
