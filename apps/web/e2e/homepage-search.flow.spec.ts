import { expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { openSiteMenu, toggleSiteTheme } from "./flow-navigation";
import { expectHomePage, prepareVisualPage, waitForVisualReady } from "./public-routes";
import { test, waitForPublicSearchHydration } from "./public-search-fixture";
import { publicResultRow, registerPublicResultTests } from "./homepage-search-results";
import { registerDiscoverySearchTests } from "./homepage-search-discovery";
import { registerSuggestionTests } from "./homepage-search-suggestions";

test("approved wordmark is exact and visible on Home and both search shells @flow @fixture", async ({ page, request }) => {
  const canonical = await readFile("../../docs/brand/wordmark/vrdex-wordmark.svg");
  const asset = await request.get("/brand/vrdex-wordmark.svg");
  await expect(asset).toBeOK();
  expect(await asset.body()).toEqual(canonical);
  const lightAsset = await request.get("/brand/vrdex-wordmark-light.svg");
  await expect(lightAsset).toBeOK();
  expect(await lightAsset.text()).toContain('fill="#547EAE"');
  const license = await request.get("/brand/LICENSE-OpenSans.txt");
  await expect(license).toBeOK();
  expect(await license.body()).toEqual(await readFile("../../docs/brand/wordmark/LICENSE-OpenSans.txt"));
  for (const route of ["/", "/search?q=BASICBIT", "/search?q=BASICBIT&view=dj"]) {
    await page.goto(route);
    const wordmark = page.getByRole("navigation").first().getByRole("img", { name: "VRDex", exact: true });
    await expect(wordmark).toBeVisible();
    const quickSearch = page.getByRole("banner").getByRole("button", { name: "Search", exact: true });
    if (route === "/search?q=BASICBIT") {
      await expect(quickSearch).toBeHidden();
    } else {
      await expect(quickSearch).toBeVisible();
    }
    const dark = await page.locator("html").getAttribute("data-theme") === "dark";
    await expect(wordmark).toHaveAttribute("src", dark ? "/brand/vrdex-wordmark.svg" : "/brand/vrdex-wordmark-light.svg");
    const box = await wordmark.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBe(128);
    expect(box!.width / box!.height).toBeCloseTo(469.002 / 132, 2);
    const explanation = page.getByText("Search across public people, communities, worlds, and events.", { exact: true });
    await expect(explanation).toHaveCount(0);
    if (route.includes("view=dj")) {
      await expect(page.getByRole("heading", { name: "DJ links", exact: true })).toBeVisible();
    }
    await toggleSiteTheme(page);
    await expect(wordmark).toBeVisible();
    await expect(wordmark).toHaveAttribute("src", dark ? "/brand/vrdex-wordmark-light.svg" : "/brand/vrdex-wordmark.svg");
    await expect(wordmark.locator("..")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await wordmark.locator("..").click();
    await expect(page).toHaveURL((url) => url.pathname === "/" && !url.search);
  }
  await page.goto("/discovery");
  const discoveryBrand = page.getByRole("navigation").first().getByRole("link", { name: "VRDex", exact: true });
  await expect(discoveryBrand).toHaveAttribute("href", "/");
  await expect(discoveryBrand.getByRole("img", { name: "VRDex", exact: true })).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", { name: "Search", exact: true })).toBeVisible();
});

test("new Home submissions and old root bookmarks retain distinct destinations @flow @fixture", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");
  await expectHomePage(page);
  const input = page.getByRole("combobox", { name: /Search/i });
  await waitForPublicSearchHydration(page);
  const submit = page.getByRole("main").getByRole("button", { name: "Search VRDex", exact: true });
  await expect(submit.locator("svg")).toBeVisible();
  const [inputBounds, submitBounds] = await Promise.all([input.boundingBox(), submit.boundingBox()]);
  expect(Math.abs(inputBounds!.y - submitBounds!.y)).toBeLessThanOrEqual(1);
  const expectedSize = isMobile ? 44 : 56;
  expect(submitBounds).toMatchObject({ width: expectedSize, height: expectedSize });
  expect(inputBounds!.height).toBeGreaterThanOrEqual(expectedSize);
  await input.fill("  BASICBIT  ");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=BASICBIT$/, { timeout: 15_000 });
  await expect(publicResultRow(page, "/basicbit")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Search view" })).toHaveCount(0);
  await page.goto("/?q=%20BASICBIT%20");
  await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
  await expect(page.getByLabel("DJ name")).toHaveValue("BASICBIT");
  await expect(page.getByRole("link", { name: "Website: basicbit.net", exact: true })).toBeVisible();
});

test("Home search keeps the hint and query readable at enlarged phone text size @flow @fixture", async ({ page, isMobile }) => {
  test.skip(!isMobile);
  await page.setViewportSize({ width: 320, height: 568 });

  for (const scale of [150, 200]) {
    await page.goto("/");
    await page.addStyleTag({ content: `html { font-size: ${scale}%; }` });
    await waitForPublicSearchHydration(page);
    await page.evaluate(() => document.fonts.ready);

    const main = page.getByRole("main");
    const input = main.getByRole("combobox", { name: "Search VRDex", exact: true });
    const submit = main.getByRole("button", { name: "Search VRDex", exact: true });
    const textFits = () => input.evaluate((element: HTMLInputElement) => {
      const css = getComputedStyle(element);
      const available = element.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd);
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return false;
      context.font = css.font;
      return available >= context.measureText(element.value || element.placeholder).width;
    });

    await expect.poll(textFits).toBe(true);
    await input.fill("District One");
    await expect.poll(textFits).toBe(true);
    const clear = main.getByRole("button", { name: "Clear search", exact: true });
    const clearBounds = (await clear.boundingBox())!;
    expect(Math.min(clearBounds.width, clearBounds.height)).toBeGreaterThanOrEqual(44);
    await clear.tap();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await expect.poll(textFits).toBe(true);

    const suggestion = main.getByRole("option", { name: /Afterglow Social/ }).first();
    const viewAll = main.getByRole("link", { name: "View all results", exact: true });
    await expect(async () => {
      await input.fill("");
      await input.pressSequentially("Afterglow");
      await expect(suggestion).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 10_000 });
    const [option, field, trust, type] = await Promise.all([
      suggestion.boundingBox(),
      input.boundingBox(),
      suggestion.getByText("Community submitted", { exact: true }).boundingBox(),
      suggestion.getByText("Community", { exact: true }).boundingBox(),
    ]);
    if (scale === 150) {
      const button = (await submit.boundingBox())!;
      expect(option!.y).toBeGreaterThanOrEqual(button.y + button.height);
      expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44);
      expect(type!.y).toBeGreaterThanOrEqual(trust!.y + trust!.height);
    } else {
      await expect(submit).toBeHidden();
      expect(option!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
      expect(trust!.y).toBeGreaterThanOrEqual(type!.y + type!.height);
    }
    await suggestion.tap({ trial: true });
    await input.press("Tab");
    await expect(clear).toBeFocused();
    await clear.press("Tab");
    await expect(viewAll).toBeFocused();
    await viewAll.tap({ trial: true });
    if (scale === 150) await submit.tap();
    else await viewAll.tap();
    await expect(page).toHaveURL((url) => url.pathname === "/search" && url.searchParams.get("q") === "Afterglow");
    await expect(publicResultRow(page, "/playwright-afterglow-social")).toBeVisible();
  }
});

test("Home keeps the first enlarged suggestion and View all results in view @flow @fixture", async ({ page, isMobile }) => {
  test.skip(!isMobile);
  await page.setViewportSize({ width: 320, height: 568 });
  const titles = ["District One", "District Two", "District Three", "District Four", "District Five"];
  await page.route("**/search/suggest?**", (route) => route.fulfill({
    json: {
      results: titles.map((title) => {
        const slug = title.toLowerCase().replace(" ", "-");
        return { entityType: "profile", profileType: "community", routePath: "/" + slug, slug, title, trustLabel: "community_submitted" };
      }),
    },
  }));
  await page.goto("/");
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await waitForPublicSearchHydration(page);
  await page.evaluate(() => document.fonts.ready);

  const main = page.getByRole("main");
  const input = main.getByRole("combobox", { name: "Search VRDex", exact: true });
  const options = main.getByRole("option");
  const viewAll = main.getByRole("link", { name: "View all results", exact: true });
  await input.fill("District");
  await expect(options).toHaveCount(titles.length);
  await expect(main.getByRole("button", { name: "Search VRDex", exact: true })).toBeHidden();
  await expect(options.first()).toBeInViewport({ ratio: 1 });
  await expect(viewAll).toBeInViewport({ ratio: 1 });
  await expect.poll(() => viewAll.evaluate((link) => {
    const form = link.closest("form");
    return Boolean(form && form.getBoundingClientRect().bottom >= link.getBoundingClientRect().bottom);
  })).toBe(true);

  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(options.nth(1)).toBeInViewport({ ratio: 1 });
  await expect(viewAll).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);

  await viewAll.tap();
  await expect(page).toHaveURL((url) => url.pathname === "/search" && url.searchParams.get("q") === "District");
});

test("whitespace root query keeps Home and discovery reachable @flow @fixture", async ({ page }) => {
  await page.goto("/?q=%20%20%20");
  await expectHomePage(page);
  await expect(page.getByRole("combobox", { name: /Search/i })).toHaveValue("");
  await expect(page.getByRole("heading", { name: /My night|Upcoming events|Favorites|Timeline/i })).toHaveCount(0);
  await openSiteMenu(page);
  await page.getByRole("banner").getByRole("link", { name: "Discovery", exact: true }).click();
  await expect(page).toHaveURL(/\/discovery$/);
  await expect(page.getByRole("heading", { name: "Discover VR", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Search VRDex", exact: true })).toHaveAttribute("placeholder", "Search VRDex");
});

test("Home search, filters, refresh and history keep URL and results aligned @flow @fixture", async ({ page }) => {
  await page.goto("/");
  await waitForPublicSearchHydration(page);
  const input = page.getByRole("combobox", { name: /Search/i });
  await input.fill("Afterglow");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=Afterglow$/);
  await expect(publicResultRow(page, "/playwright-afterglow-social")).toBeVisible();
  await expect(publicResultRow(page, "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions")).toBeVisible();
  await page.getByRole("link", { name: "Communities", exact: true }).click();
  const assertCommunityState = async () => {
    await expect(page).toHaveURL(/\/search\?q=Afterglow&type=community$/);
    await expect(input).toHaveValue("Afterglow");
    await expect(page.getByRole("link", { name: "Communities", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(publicResultRow(page, "/playwright-afterglow-social")).toBeVisible();
    await expect(publicResultRow(page, "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions")).toHaveCount(0);
  };
  await assertCommunityState();
  await page.reload();
  await waitForPublicSearchHydration(page);
  await assertCommunityState();
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=Afterglow$/);
  await expect(input).toHaveValue("Afterglow");
  await expect(page.getByRole("link", { name: "All", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(publicResultRow(page, "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions")).toBeVisible();
  await page.goForward();
  await assertCommunityState();
});

test("Search identifies the applied query when the draft differs @flow @fixture", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/search?q=Afterglow");
  await waitForPublicSearchHydration(page);
  const input = page.getByRole("main").getByRole("combobox", { name: "Search VRDex", exact: true });
  const results = page.getByRole("region", { name: "Search results" });
  const caption = results.locator("#search-results-query");
  const timeout = { timeout: 15_000 };

  await expect(results).toHaveAccessibleDescription("Results for Afterglow");
  await expect(caption).toHaveCSS("position", "absolute");
  await input.fill("  Afterglow  ");
  await expect(caption).toHaveCSS("position", "absolute");

  await input.fill("BASICBIT");
  await input.press("Escape");
  await expect(caption).toHaveCSS("position", "static");
  await results.getByRole("link", { name: "Communities", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?q=Afterglow&type=community$/, timeout);
  await expect(input).toHaveValue("BASICBIT");
  await expect(caption).toHaveText("Results for Afterglow");
  await expect(caption).toHaveCSS("position", "static");
  await expect(publicResultRow(page, "/playwright-afterglow-social")).toBeVisible();

  await page.getByRole("main").getByRole("button", { name: "Search VRDex", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?q=BASICBIT&type=community$/, timeout);
  await expect(results).toHaveAccessibleDescription("Results for BASICBIT");
  await expect(caption).toHaveCSS("position", "absolute");
});

test("Search groups public matches in one named list @flow @fixture", async ({ page }) => {
  await page.goto("/search?q=Afterglow");
  const clear = page.getByRole("button", { name: "Clear search", exact: true });
  await expect(clear).toHaveCSS("width", "44px");
  await expect(clear).toHaveCSS("height", "44px");
  const matches = page.locator("[data-search-result]");
  await expect(matches.first()).toBeVisible();
  const list = page.getByRole("list", { name: "Search results", exact: true });
  const items = list.locator(':scope > [data-slot="item"][role="listitem"]').filter({ has: page.locator("[data-search-result]") });
  await expect(items).toHaveCount(await matches.count(), { timeout: 3000 });
});

test("Search category Enter keeps focus and the next category in tab order @flow @fixture", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/search?q=Afterglow");
  await waitForPublicSearchHydration(page);
  const categories = page.getByRole("navigation", { name: "Entity type" });
  const events = categories.getByRole("link", { name: "Events", exact: true });
  const people = categories.getByRole("link", { name: "People", exact: true });

  await events.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=Afterglow&type=event$/);
  await expect(events).toHaveAttribute("aria-current", "page");
  await expect(events).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(people).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=Afterglow&type=person$/);
  await expect(people).toHaveAttribute("aria-current", "page");
  await expect(people).toBeFocused();
});

test("Search recovers from empty Events with the same query and preserves history @flow @fixture", async ({ page }) => {
  await page.goto("/search");
  await waitForPublicSearchHydration(page);
  const main = page.getByRole("main");
  const input = main.getByRole("combobox", { name: "Search VRDex", exact: true });
  await expect(main.getByRole("heading", { level: 1, name: "Search", exact: true })).toBeVisible();
  await expect(input).toHaveAttribute("placeholder", "Search VRDex");
  await input.fill("DJ");
  await main.getByRole("button", { name: "Search VRDex", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?q=DJ$/);
  await expect(main.getByRole("heading", { level: 1, name: "Search results", exact: true })).toBeVisible();
  const match = publicResultRow(page, "/basicbit");
  await expect(match).toBeVisible();

  const filters = page.getByRole("navigation", { name: "Entity type" });
  const events = filters.getByRole("link", { name: "Events", exact: true });
  await events.click();
  await expect(page).toHaveURL(/\/search\?q=DJ&type=event$/);
  await expect(input).toHaveValue("DJ");
  await expect(events).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
  await expect(match).toHaveCount(0);
  const recover = page.getByRole("link", { name: "Search all", exact: true });
  await expect(recover).toHaveAttribute("href", "/search?q=DJ");
  await expect(page.getByRole("link", { name: "Add event", exact: true })).toHaveAttribute("href", "/events/new");
  await recover.click();
  await expect(page).toHaveURL(/\/search\?q=DJ$/);
  await expect(input).toHaveValue("DJ");
  await expect(filters.getByRole("link", { name: "All", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(match).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=DJ&type=event$/);
  await expect(input).toHaveValue("DJ");
  await expect(recover).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
  test(`Search preserves a long unbroken no-match query at 320px in ${theme} @flow @fixture`, async ({ page }) => {
    const query = `VRDexNoMatch${"W".repeat(35)}`;
    await page.setViewportSize({ width: 320, height: 800 });
    await page.addInitScript((value) => localStorage.setItem("vrdex-theme", value), theme);
    await page.goto(`/search?q=${query}&source=fixture`);

    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: /^Results for/ })).toHaveCount(0);
    await expect(main.getByRole("heading", { level: 1, name: "Search results" })).toBeVisible();
    await expect(main.getByRole("region", { name: "Search results" })).toHaveAccessibleDescription(`Results for ${query}`);
    const input = main.getByRole("combobox", { name: "Search VRDex", exact: true });
    const submit = main.getByRole("button", { name: "Search VRDex", exact: true });
    await expect(input).toHaveValue(query);
    await expect(submit).toBeVisible();
    const fieldBounds = (await input.boundingBox())!;
    const submitBounds = (await submit.boundingBox())!;
    expect(submitBounds.x).toBeGreaterThan(fieldBounds.x + fieldBounds.width);
    expect(submitBounds.y).toBeLessThan(fieldBounds.y + fieldBounds.height);
    expect(Math.min(submitBounds.width, submitBounds.height)).toBeGreaterThanOrEqual(44);
    const filters = main.getByRole("navigation", { name: "Entity type" }).getByRole("link");
    await expect(filters).toHaveCount(5);
    const filterBounds = [];
    for (const link of await filters.all()) {
      const bounds = (await link.boundingBox())!;
      expect(Math.min(bounds.width, bounds.height)).toBeGreaterThanOrEqual(44);
      filterBounds.push(bounds);
    }
    const categoryNav = main.getByRole("navigation", { name: "Entity type" });
    const navBounds = (await categoryNav.boundingBox())!;
    const columnGap = await categoryNav.evaluate(nav => parseFloat(getComputedStyle(nav).columnGap));
    const requiredWidth = filterBounds.reduce((sum, bounds) => sum + bounds.width, 0) + columnGap * (filterBounds.length - 1);
    if (requiredWidth <= navBounds.width) {
      expect(Math.max(...filterBounds.map(({ y }) => y))).toBe(Math.min(...filterBounds.map(({ y }) => y)));
    }
    for (let i = 1; i < filterBounds.length; i++) {
      const previous = filterBounds[i - 1];
      const current = filterBounds[i];
      if (current.y === previous.y) expect(current.x).toBeGreaterThanOrEqual(previous.x + previous.width);
      else expect(current.y).toBeGreaterThanOrEqual(previous.y + previous.height);
    }
    await expect(page.getByText("No public results matched that search yet.", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const edit = main.getByRole("link", { name: "Edit search", exact: true });
    await expect(edit).toHaveAttribute("href", "#standard-search-query");
    const hint = main.getByText("Try a community name, DJ alias, world name, event title, genre, or scene term.", { exact: true });
    const editBounds = (await edit.boundingBox())!;
    expect(Math.min(editBounds.width, editBounds.height)).toBeGreaterThanOrEqual(44);
    const hintBounds = (await hint.boundingBox())!;
    expect(editBounds.y).toBeGreaterThan(hintBounds.y + hintBounds.height);
    expect(editBounds.x).toBe(hintBounds.x);
    await waitForPublicSearchHydration(page);
    const originalUrl = page.url();
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(query);
    const selection = await input.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd]);
    expect(selection).toEqual([0, query.length]);
    await expect(page).toHaveURL(originalUrl);
  });
}

test("Edit search reveals and replaces a no-match query at enlarged phone text size @flow @fixture", async ({ page, isMobile }) => {
  test.skip(!isMobile);
  const query = "VRDexEditSearchNoMatch7831";
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(`/search?q=${query}`);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await waitForPublicSearchHydration(page);
  const main = page.getByRole("main");
  const edit = main.getByRole("link", { name: "Edit search", exact: true });
  const input = main.getByRole("combobox", { name: "Search VRDex", exact: true });
  const submit = main.getByRole("button", { name: "Search VRDex", exact: true });
  const header = page.locator("[data-site-header]");
  await header.evaluate((element: HTMLElement) => {
    Object.assign(element.style, { height: "65px", overflow: "hidden", transformOrigin: "top" });
  });
  await expect(edit).toHaveAttribute("href", "#standard-search-query");
  await edit.tap();
  await expect(input).toBeFocused();
  await expect.poll(() => input.evaluate((element) => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(65);
  // Grow the header's visual obstruction after reveal, without shifting the field's document position.
  await header.evaluate((element: HTMLElement) => {
    element.style.transform = `scaleY(${117 / 65})`;
  });
  await expect.poll(() => input.evaluate((element: HTMLInputElement) => {
    const { left, top, bottom } = element.getBoundingClientRect();
    const headerBottom = document.querySelector("[data-site-header]")?.getBoundingClientRect().bottom ?? 0;
    return top >= headerBottom && bottom <= window.innerHeight
      && [top + 6, bottom - 6].every((y) => document.elementFromPoint(left + 12, y) === element)
      && element.selectionStart === 0 && element.selectionEnd === element.value.length;
  })).toBe(true);
  await expect(page).toHaveURL((url) => url.searchParams.get("q") === query && !url.hash);

  await page.keyboard.insertText("DJ Aurora");
  await expect(input).toHaveValue("DJ Aurora");
  await expect.poll(() => input.evaluate((element: HTMLInputElement) => {
    const css = getComputedStyle(element);
    const available = element.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd);
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) return false;
    canvas.font = css.font;
    return available >= canvas.measureText(element.value).width;
  })).toBe(true);
  const suggestion = page.getByRole("option", { name: /DJ Aurora/ }).first();
  await expect(suggestion).toBeVisible();
  await expect.poll(async () => {
    const [option, button] = await Promise.all([suggestion.boundingBox(), submit.boundingBox()]);
    return Boolean(option && button && option.y >= button.y + button.height);
  }).toBe(true);
  await submit.tap();
  await expect(page).toHaveURL((url) => url.pathname === "/search" && url.searchParams.get("q") === "DJ Aurora");
  const result = main.getByRole("link", { name: /DJ Aurora/ }).first();
  await expect(result).toHaveAttribute("href", "/playwright-dj-aurora");
  await result.tap();
  await expect(page).toHaveURL("/playwright-dj-aurora");
});

test("Search reports a failed fetch without claiming there were no matches @flow @fixture", async ({ page }) => {
  test.skip(Boolean(process.env.PLAYWRIGHT_BASE_URL), "Uses the local Search outage fixture.");
  const query = "playwright-search-unavailable";
  const path = `/search?q=${query}&type=community`;
  await page.goto(path);

  const results = page.getByRole("region", { name: "Search results" });
  const outage = results.getByRole("status").filter({ hasText: "Search data is temporarily unavailable." });
  await expect(outage).toBeVisible();
  await expect(results.getByRole("link", { name: "Search all", exact: true })).toHaveCount(0);
  await expect(results.getByRole("link", { name: "Edit search", exact: true })).toHaveCount(0);
  await expect(results.getByText("No public results matched that search yet.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: /Search/i })).toHaveValue(query);
  const filters = results.getByRole("navigation", { name: "Entity type" });
  await expect(filters.getByRole("link")).toHaveCount(5);
  await expect(filters.getByRole("link", { name: "Communities" })).toHaveAttribute("aria-current", "page");
  const retry = results.getByRole("link", { name: "Retry", exact: true });
  await expect(retry).toHaveAttribute("href", path);
  await Promise.all([
    page.waitForRequest((request) => request.isNavigationRequest() && request.url() === new URL(path, page.url()).href),
    retry.click(),
  ]);
  await expect(outage).toBeVisible();
});

for (const destination of [
  { query: "BASICBIT", name: /BASICBIT/, path: "/basicbit" },
  { query: "Afterglow Social", name: /Afterglow Social/, path: "/playwright-afterglow-social" },
  { query: "Afterglow Harbor Sessions", name: /Afterglow Harbor Sessions/, path: "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions" },
  { query: "Neon Harbor", name: /Neon Harbor/, path: "/playwright-neon-harbor" },
]) {
  test(`Home preview opens canonical ${destination.path} @flow @fixture`, async ({ page, isMobile }) => {
    await page.goto("/");
    await page.getByRole("combobox", { name: /Search/i }).fill(destination.query);
    const option = page.getByRole("option", { name: destination.name }).first();
    await expect(option).toBeVisible();
    // The first profile navigation includes the local server's route compilation.
    await Promise.all([
      page.waitForURL((url) => url.pathname === destination.path && !url.search, { timeout: 15_000 }),
      isMobile ? option.tap() : option.click(),
    ]);
    await expect(page).toHaveURL((url) => url.pathname === destination.path && !url.search);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
}

test("Home rest and five-option preview stay within the viewport @flow @fixture", async ({ page, createSearchProfiles }, info) => {
  const { query } = await createSearchProfiles(8);
  await prepareVisualPage(page);
  await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
  await page.goto("/");
  await expectHomePage(page);
  await waitForVisualReady(page);
  await page.screenshot({ path: info.outputPath("home-rest.png"), fullPage: true });
  const heading = page.getByRole("heading", { name: "DJs, clubs & events", exact: true });
  const before = await heading.boundingBox();
  const input = page.getByRole("combobox", { name: /Search/i });
  await input.fill(query);
  await expect(page.getByRole("option")).toHaveCount(5);
  expect(await heading.boundingBox()).toEqual(before);
  await expect(page.getByRole("link", { name: "View all results", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("home-preview.png"), fullPage: true });
});

registerPublicResultTests();
registerDiscoverySearchTests();
registerSuggestionTests();
