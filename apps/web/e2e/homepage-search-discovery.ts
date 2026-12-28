import { expect } from "@playwright/test";
import { test, waitForPublicSearchHydration } from "./public-search-fixture";

export function registerDiscoverySearchTests() {
  test("Discovery search and category headings fit at enlarged phone text size @flow @fixture", async ({ page, isMobile }) => {
    test.skip(!isMobile);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/discovery");
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await waitForPublicSearchHydration(page);
    const input = page.getByRole("combobox", { name: "Search VRDex", exact: true });
    const submit = page.getByRole("button", { name: "Search VRDex", exact: true });
    await expect(submit).toBeInViewport({ ratio: 1 });
    await expect.poll(() => input.evaluate((element) => {
      if (!(element instanceof HTMLInputElement)) return false;
      const css = getComputedStyle(element);
      const available = element.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd);
      const canvas = document.createElement("canvas").getContext("2d");
      if (!canvas) return false;
      canvas.font = css.font;
      return available >= canvas.measureText(element.placeholder).width
        && document.documentElement.scrollWidth === window.innerWidth
        && [...document.querySelectorAll("main h1, main h2")].every((heading) => heading.scrollWidth <= heading.clientWidth);
    })).toBe(true);

    const option = page.getByRole("option", { name: /DJ Aurora/ });
    await expect(async () => {
      await input.fill("");
      await input.fill("Aurora");
      await expect(option).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 10_000 });
    await expect(input).toHaveValue("Aurora");
    await expect(submit).toBeHidden();
    await option.tap({ trial: true });
    await input.press("Enter");
    await expect(page).toHaveURL((url) => url.pathname === "/search" && url.searchParams.get("q") === "Aurora");
  });

  test("Discovery keeps the enlarged query and first suggestion in view @flow @fixture", async ({ page, isMobile }) => {
    test.skip(!isMobile);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.route((url) => url.pathname === "/search/suggest" && url.searchParams.get("q") === "District One", (route) => route.fulfill({
      json: {
        results: [{
          entityType: "profile",
          profileType: "community",
          routePath: "/playwright-afterglow-social",
          slug: "playwright-afterglow-social",
          title: "District One",
          trustLabel: "community_submitted",
        }],
      },
    }));
    await page.goto("/discovery");
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await waitForPublicSearchHydration(page);
    await page.evaluate(() => document.fonts.ready);

    const main = page.getByRole("main");
    const input = main.getByRole("combobox", { name: "Search VRDex", exact: true });
    await input.fill("District One");
    await expect.poll(() => input.evaluate((element) => {
      if (!(element instanceof HTMLInputElement)) return false;
      const css = getComputedStyle(element);
      const canvas = document.createElement("canvas").getContext("2d");
      if (!canvas) return false;
      canvas.font = css.font;
      const available = element.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd);
      return available >= canvas.measureText(element.value).width;
    })).toBe(true);

    const option = main.getByRole("option", { name: /District One/ });
    await expect(option).toBeInViewport({ ratio: 1 });
    await expect(option.getByText("Community submitted", { exact: true })).toBeInViewport({ ratio: 1 });
    const submit = main.getByRole("button", { name: "Search VRDex", exact: true });
    const viewAll = main.getByRole("link", { name: "View all results", exact: true });
    await expect(viewAll).toBeInViewport({ ratio: 1 });
    await expect(submit).toBeHidden();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);

    await input.press("Escape");
    await expect(viewAll).toBeHidden();
    await expect(submit).toBeInViewport({ ratio: 1 });
    await expect(input).toHaveValue("District One");

    await input.fill("");
    await input.fill("District One");
    await expect(viewAll).toBeVisible();
    await expect(option).toHaveAttribute("aria-selected", "false");
    await input.press("Enter");
    await expect(page).toHaveURL((url) => url.pathname === "/search" && url.searchParams.get("q") === "District One");
  });

  test("Discovery Back restores the keyboard-activated result @flow @fixture", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 750 });
    const community = "/playwright-afterglow-social";
    const event = community + "/events/playwright-afterglow-harbor-sessions";
    for (const [resultKey, path, nextPath] of [
      [`upcoming_events:${event}`, event, community],
      [`upcoming_events:${event}:host`, community, "/playwright-dj-aurora"],
      [`home:${community}`, community, "/playwright-neon-harbor"],
    ]) {
      await page.goto("/discovery");
      await waitForPublicSearchHydration(page);
      const link = page.locator(`main a[data-discovery-result="${resultKey}"]`);
      await expect(link).toHaveAttribute("href", path);
      await link.scrollIntoViewIfNeeded();
      await link.focus();
      await expect(link).toBeInViewport();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL((url) => url.pathname === path);
      if (path === community) {
        // A refresh may rewrite the entry before Discovery remounts.
        await page.evaluate(() => window.addEventListener("popstate", () => {
          const state = { ...history.state };
          delete state.vrdexDiscoveryResultFocus;
          history.replaceState(state, "");
        }, { once: true, capture: true }));
      }
      await page.goBack();
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
      await page.keyboard.press("Tab");
      await expect(page.locator("main a:focus")).toHaveAttribute("href", nextPath);
    }
  });

  test("Back from a Discovery category result restores the category @flow @fixture", async ({ page, isMobile }) => {
    await page.setViewportSize({ width: isMobile ? 320 : 390, height: 750 });
    const category = page.getByRole("navigation", { name: "Discovery categories" }).getByRole("link", { name: "People", exact: true });
    const people = page.getByRole("heading", { name: "People", exact: true });
    const discovery = page.getByRole("heading", { name: "Discover VR", exact: true });
    const profile = page.getByRole("heading", { name: "DJ Aurora", exact: true, level: 1 });
    const result = page.locator('a[data-discovery-result="home:/playwright-dj-aurora"]');

    for (const keyboard of [false, true]) {
      await page.goto("/discovery", { waitUntil: "networkidle" });
      await waitForPublicSearchHydration(page);

      if (keyboard) await category.press("Enter");
      else if (isMobile) await category.tap();
      else await category.click();
      await expect(page).toHaveURL(/\/discovery#people$/);
      await expect(people).toBeInViewport();
      if (keyboard) await expect(people).toBeFocused();

      await result.scrollIntoViewIfNeeded();
      const position = await page.evaluate(() => window.scrollY);
      if (keyboard) await result.press("Enter");
      else if (isMobile) await result.tap();
      else await result.click();
      await page.waitForURL("/playwright-dj-aurora", { waitUntil: "commit" });
      await expect(profile).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL(/\/discovery#people$/);
      await expect(discovery).toBeVisible();
      await expect(result).toBeInViewport();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(position);
      if (keyboard) await expect(result).toBeFocused();

      await page.goForward();
      await expect(profile).toBeVisible();
      await page.goBack();
      await expect(discovery).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(position);
    }
  });

  test("Discovery Back waits for the last row to settle and yields to the next key @flow @fixture", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 750 });
    const category = page.getByRole("navigation", { name: "Discovery categories" }).getByRole("link", { name: "Communities", exact: true });
    const result = page.locator('a[data-discovery-result="home:/playwright-afterglow-social"]');
    for (const interrupt of [false, true]) {
      await page.goto("/discovery", { waitUntil: "networkidle" });
      await waitForPublicSearchHydration(page);
      await category.press("Enter");
      await expect(page).toHaveURL(/\/discovery#communities$/);
      // Simulate a shorter returning page while the final rows are still loading.
      const position = await page.evaluate(() => {
        document.body.style.paddingBottom = "120px";
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
        return window.scrollY;
      });
      await expect(result).toBeInViewport();
      await result.press("Enter");
      await expect(page).toHaveURL(/\/playwright-afterglow-social$/);
      await page.evaluate(() => { document.body.style.paddingBottom = ""; });
      await page.goBack();
      await expect(page).toHaveURL(/\/discovery#communities$/);
      await expect(result).toBeFocused();
      await expect(result).toBeInViewport();
      if (interrupt) await page.keyboard.press("Tab");
      const offset = await page.evaluate(() => window.scrollY);
      expect(offset).toBeLessThan(position);
      await page.evaluate(() => {
        document.body.style.paddingBottom = "120px";
        return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(interrupt ? offset : position);
      if (interrupt) await expect(result).not.toBeFocused();
      else await expect(result).toBeFocused();
    }
  });

  test("Discovery Back preserves an adjusted scroll position beyond the category anchor @flow @fixture", async ({ page, isMobile }) => {
    await page.setViewportSize({ width: 390, height: 750 });
    await page.goto("/discovery", { waitUntil: "networkidle" });
    await waitForPublicSearchHydration(page);
    const category = page.getByRole("navigation", { name: "Discovery categories" }).getByRole("link", { name: "People", exact: true });
    if (isMobile) await category.tap();
    else await category.click();
    await expect(page).toHaveURL(/\/discovery#people$/);

    // Place the World result in view at an intermediate offset rather than the anchor or page end.
    const position = 932;
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), position);
    const world = page.locator('a[data-discovery-result="home:/playwright-neon-harbor"]');
    await expect(world).toBeInViewport();
    if (isMobile) await world.tap();
    else await world.click();
    const destination = page.getByRole("heading", { name: "Neon Harbor", exact: true, level: 1 });
    const discovery = page.getByRole("heading", { name: "Discover VR", exact: true, level: 1 });
    await expect(destination).toBeVisible();

    for (let visit = 0; visit < 2; visit++) {
      await page.goBack();
      await expect(page).toHaveURL(/\/discovery#people$/);
      await expect(discovery).toBeVisible();
      const settledScroll = await page.evaluate(() => new Promise<number>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.scrollY))));
      }));
      expect(settledScroll).toBe(position);
      if (visit === 0) {
        await page.goForward();
        await expect(destination).toBeVisible();
      }
    }
  });
}
