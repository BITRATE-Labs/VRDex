import { expect, type Page } from "@playwright/test";
import { prepareVisualPage, waitForVisualReady } from "./public-routes";
import { test, waitForPublicSearchHydration } from "./public-search-fixture";

export function publicResultRow(page: Page, path: string) {
  return page.getByRole("region", { name: "Search results" }).locator(`a[href="${path}"]`).locator("..");
}

export function registerPublicResultTests() {
  test("Search distinguishes known timed event states and preserves historical links @flow @fixture", async ({ page }) => {
    const query = "/search?q=Afterglow+event+schedule";
    const historicalPath = "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions";
    const results = page.getByRole("region", { name: "Search results" });
    const expectedEvents = [
      ["Afterglow Summer Signal", "Upcoming"],
      ["Afterglow Harbor Sessions", "Ended"],
      ["Afterglow Watch Room", "Ended"],
      ["Afterglow Live Session", "In progress"],
      ["Afterglow Late Shift", null],
      ["Afterglow Open Decks", null],
      ["Afterglow Studio Session", null],
    ] as const;

    for (const route of [query, `${query}&type=event`]) {
      await page.goto(route);
      const eventLinks = results.locator('a[href*="/events/"]');
      await expect(eventLinks).toHaveCount(expectedEvents.length);
      await expect(results.getByText("Ended", { exact: true })).toHaveCount(2);
      for (const [index, [title, status]] of expectedEvents.entries()) {
        const event = eventLinks.nth(index);
        await expect(event.getByText(title, { exact: true })).toBeVisible();
        const label = event.getByText(/^(Ended|In progress|Upcoming)$/);
        if (status === null) await expect(label).toHaveCount(0);
        else await expect(label).toHaveText(status);
      }
      await expect(eventLinks.nth(1)).toHaveAttribute("href", historicalPath);
    }
    await results.locator(`a[href="${historicalPath}"]`).click();
    await expect(page).toHaveURL(historicalPath);
    await expect(page.getByRole("heading", { level: 1, name: "Afterglow Harbor Sessions" })).toBeVisible();
    await expect(page.getByText("Ended", { exact: true })).toBeVisible();
  });

  test("mobile Search keeps event initials visible until artwork loads @flow @fixture", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    const poster = "**/events/afterglow-harbor-poster.png";
    const event = page.getByRole("link", { name: /Afterglow Harbor Sessions/ }).first();
    const initials = event.getByText("AH", { exact: true });
    const artwork = event.locator("img");

    for (const succeeds of [false, true]) {
      let release!: () => void;
      const pending = new Promise<void>((resolve) => { release = resolve; });
      await page.route(poster, async (route) => {
        await pending;
        if (!succeeds) return route.abort();
        return route.fulfill({
          contentType: "image/png",
          body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSioAAAAASUVORK5CYII=", "base64"),
        });
      });
      try {
        await page.goto("/search?q=Afterglow", { waitUntil: "commit" });
        await expect(initials).toBeVisible();
        await expect(artwork).toHaveCSS("opacity", "0");
        release();
        if (succeeds) {
          await expect(artwork).toHaveCSS("opacity", "1");
          await expect(initials).toHaveCount(0);
        } else {
          await expect(artwork).toHaveCount(0);
          await expect(initials).toBeVisible();
        }
      } finally {
        release();
        await page.unroute(poster);
      }
    }
  });

  test("narrow Search gives event descriptions room below the identity row @flow @fixture", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto("/search?q=Afterglow", { waitUntil: "commit" });
    const event = page.getByRole("link", { name: /Afterglow Harbor Sessions/ }).first();
    const eventTitle = event.getByText("Afterglow Harbor Sessions", { exact: true });
    const community = publicResultRow(page, "/playwright-afterglow-social");
    const communityTitle = community.getByText("Afterglow Social", { exact: true });
    const summary = event.getByText("Late-night harbor club session with house, trance, and warm social energy.", { exact: true });
    const communitySummary = community.getByText("A warm VRChat club night for music-first communities.", { exact: true });
    const left = async (locator: typeof summary) => (await locator.boundingBox())?.x;

    await expect(summary).toBeVisible();
    await expect.poll(() => summary.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
    expect(await left(summary)).toBeLessThan((await left(eventTitle))!);
    expect(await left(communitySummary)).toBe(await left(communityTitle));

    await page.setViewportSize({ width: 390, height: 740 });
    await expect.poll(() => left(summary)).toBe(await left(eventTitle));

    await page.setViewportSize({ width: 320, height: 740 });
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    const artwork = event.locator(":scope > :first-child");
    await expect.poll(() => left(eventTitle)).toBe(await left(artwork));
    expect(await left(summary)).toBe(await left(eventTitle));
    expect(await eventTitle.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  });

  test("populated Search aligns titles and keeps media and role details available at 320px @flow @fixture", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
    await page.goto("/search?q=DJ");
    const aurora = publicResultRow(page, "/playwright-dj-aurora");
    const basicbit = publicResultRow(page, "/basicbit");
    const moth = publicResultRow(page, "/playwright-moth");
    const titles = await Promise.all([
      aurora.getByText("DJ Aurora", { exact: true }).boundingBox(),
      basicbit.getByText("BASICBIT", { exact: true }).boundingBox(),
      moth.getByText("Moth", { exact: true }).boundingBox(),
    ]);
    expect(titles.every((bounds) => bounds && bounds.x === titles[0]?.x)).toBe(true);

    const thumbnail = aurora.locator("img");
    await expect(thumbnail).toHaveCount(1);
    await expect(thumbnail).toHaveAttribute("src", /\/api\/e2e\/fixture-assets\/fixture-aurora-profile-image$/);
    await expect.poll(() => thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(aurora.getByText("Melodic house sets for late-night VRChat floors.", { exact: true })).toBeVisible();
    await expect(aurora.getByText("DJ · Producer · Host", { exact: true })).toBeVisible();
    await expect(basicbit.getByText("Software Dev | 3D Designer | VRDJ", { exact: true })).toBeVisible();
    await expect(basicbit.getByText("Software Dev · 3D Designer · VRDJ", { exact: true })).toHaveCount(0);
    const mothRoles = moth.getByText("DJ · VRDJ · Fixture lineup", { exact: true });
    await expect(mothRoles).toBeVisible();
    await expect(moth.getByText("Techno · Hardgroove · Electro", { exact: true })).toBeVisible();
    await expect(moth.locator('a[href^="/claim/"]')).toHaveCount(0);
    await expect(moth.getByText("Community submitted", { exact: true })).toHaveCSS("border-inline-start-width", "0px");

    const genrePreview = basicbit.getByText("DnB · House · Techno", { exact: true });
    const moreGenres = basicbit.getByLabel("8 more genres", { exact: true });
    await expect.poll(() => moreGenres.innerText()).toBe("+8 genres");
    const links = basicbit.getByText("Links", { exact: true });
    const [previewBounds, moreBounds, linksBounds] = await Promise.all([
      genrePreview.boundingBox(),
      moreGenres.boundingBox(),
      links.boundingBox(),
    ]);
    expect(previewBounds!.x).toBe(titles[1]!.x);
    expect(moreBounds!.x).toBe(previewBounds!.x);
    expect(moreBounds!.y).toBeGreaterThanOrEqual(previewBounds!.y + previewBounds!.height);
    expect(linksBounds!.y).toBe(moreBounds!.y);
    expect(linksBounds!.x).toBeGreaterThan(moreBounds!.x);
    const mothLinksBounds = await moth.getByText("Links", { exact: true }).boundingBox();
    for (const bounds of [moreBounds!, linksBounds!, mothLinksBounds!]) {
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }

    await moreGenres.focus();
    await moreGenres.press("Enter");
    await expect(moreGenres).toBeFocused();
    const expandedGenres = basicbit.getByText("Bass · 140 · Trap · Space Bass · Midtempo · UKG · Dancefloor · Neurofunk", { exact: true });
    await expect(expandedGenres).toBeVisible();
    expect(await moreGenres.boundingBox()).toEqual(moreBounds);
    expect(await links.boundingBox()).toEqual(linksBounds);
    await links.focus();
    await links.press("Enter");
    await expect(links).toBeFocused();
    expect(await links.boundingBox()).toEqual(linksBounds);

    const expandedLinks = links.locator("..").locator(":scope > div");
    const website = expandedLinks.getByRole("link", { name: "Website: basicbit.net", exact: true });
    const twitch = expandedLinks.getByRole("link", { name: /^Twitch:/ });
    await expect(website).toHaveAttribute("href", "https://basicbit.net/");
    await expect(website.getByText("basicbit.net", { exact: true })).toBeVisible();
    await expect(twitch.getByText("Twitch", { exact: true })).toBeVisible();
    for (const destination of [website, twitch]) {
      const bounds = await destination.boundingBox();
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
    }
    const [genresPanel, linksPanel] = await Promise.all([expandedGenres.boundingBox(), expandedLinks.boundingBox()]);
    expect(genresPanel!.x).toBe(previewBounds!.x);
    expect(linksPanel!.x).toBeLessThan(genresPanel!.x);
    expect(linksPanel!.x + linksPanel!.width).toBe(genresPanel!.x + genresPanel!.width);
    expect(linksPanel!.y).toBeGreaterThanOrEqual(genresPanel!.y + genresPanel!.height);
    await links.press("Space");
    await expect(links).toBeFocused();
    await expect(expandedLinks).toBeHidden();
    await moreGenres.press("Space");
    await expect(moreGenres).toBeFocused();
    await expect(expandedGenres).toBeHidden();

    const avatarRoute = "**/api/e2e/fixture-assets/fixture-aurora-profile-image";
    await page.route(avatarRoute, (route) => route.abort());
    await page.reload();
    await waitForPublicSearchHydration(page);
    await expect(aurora.getByText("DA", { exact: true })).toBeVisible();
    await expect(thumbnail).toHaveCount(0);
    await page.unroute(avatarRoute);

    await aurora.getByRole("link", { name: /DJ Aurora/ }).click();
    await expect(page).toHaveURL(/\/playwright-dj-aurora$/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { name: "Media kit", exact: true })).toBeVisible();
  });

  test("public result genres and Links disclose independently per person @flow @fixture", async ({ page, isMobile }, info) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 650 });
    await prepareVisualPage(page);
    await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
    await page.goto("/search?q=VRDJ");
    await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Search view" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "DJ links", exact: true })).toHaveCount(0);
    const first = publicResultRow(page, "/basicbit");
    const second = publicResultRow(page, "/playwright-moth");
    await expect(first.getByRole("link", { name: /BASICBIT/ })).toBeVisible();
    await expect(first.getByText("Software Dev | 3D Designer | VRDJ", { exact: true })).toBeVisible();
    await expect(second.getByText("Moth fixture profile for lookup density checks.", { exact: true })).toBeVisible();
    await expect(second.getByText("DJ · VRDJ · Fixture lineup", { exact: true })).toBeVisible();
    await expect(second.locator("details").filter({ has: page.locator("summary", { hasText: "Links" }) })).not.toHaveAttribute("open");
    await expect(first.getByText("DnB · House · Techno", { exact: true })).toBeVisible();
    await expect(first.getByText("Drum and Bass", { exact: true })).toHaveCount(0);
    await expect(first.getByRole("button", { name: "Copy", exact: true })).toHaveCount(0);
    await expect(second.getByRole("button", { name: "Copy", exact: true })).toHaveCount(0);
    await expect(first.getByText("Bass · 140 · Trap · Space Bass · Midtempo · UKG · Dancefloor · Neurofunk", { exact: true })).toBeHidden();
    // A full-page Chromium capture can reset touch emulation before the taps below.
    await page.screenshot({ path: info.outputPath("public-results-collapsed.png"), fullPage: !isMobile });
    const overflow = first.getByLabel("8 more genres", { exact: true });
    await expect(overflow.getByText("+8 genres", { exact: true })).toBeVisible();
    const genreChevron = overflow.locator("svg");
    await expect(genreChevron).toBeVisible();
    await expect(genreChevron).toHaveCSS("rotate", "none");
    await overflow.focus();
    await overflow.press("Enter");
    await expect(genreChevron).toHaveCSS("rotate", "180deg");
    await expect(first.getByText("Bass · 140 · Trap · Space Bass · Midtempo · UKG · Dancefloor · Neurofunk", { exact: true })).toBeVisible();
    await expect(first.getByRole("button", { name: "Copy", exact: true })).toHaveCount(0);
    for (const row of [first, second]) {
      const links = row.locator("summary", { hasText: "Links" });
      if (isMobile) await links.tap();
      else await links.click();
    }
    await expect(page).toHaveURL(/\/search\?q=VRDJ$/);
    await expect(first.getByRole("button", { name: "Copy", exact: true }).first()).toBeVisible();
    await expect(second.getByRole("button", { name: "Copy", exact: true }).first()).toBeVisible();
    await expect(first.locator('a[href="/basicbit"] button, a[href="/basicbit"] summary')).toHaveCount(0);
    await expect(first.getByRole("link", { name: "Website: basicbit.net", exact: true })).toHaveAttribute("href", "https://basicbit.net/");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath("public-results-expanded.png"), fullPage: !isMobile });
    const title = first.getByText("BASICBIT", { exact: true });
    await expect(title).toHaveCSS("text-decoration-line", "underline");
    if (isMobile) await title.tap();
    else await title.click();
    await expect(page).toHaveURL(/\/basicbit$/, { timeout: 15_000 });
    await page.goBack();
    await expect(first.locator("details[open]")).toHaveCount(2);
    await expect(second.locator("details[open]")).toHaveCount(1);
  });

  test("Search Back restores the keyboard-activated result and tab order @flow @fixture", async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 650 });
    const search = "/search?q=VRDJ";
    const profile = "/basicbit";
    const result = publicResultRow(page, profile);
    const name = result.locator(`a[href="${profile}"]`);
    const genres = result.getByLabel("8 more genres", { exact: true });

    await page.goto(search);
    await waitForPublicSearchHydration(page);
    await expect(name).toBeVisible();
    await expect(genres).toBeVisible();
    for (let step = 0; step < 30; step++) {
      await page.keyboard.press("Tab");
      if (await name.evaluate(link => link === document.activeElement)) break;
    }
    await expect(name).toBeFocused();
    const scrollY = await page.evaluate(() => window.scrollY);

    await page.keyboard.press("Enter");
    await expect(page).toHaveURL((url) => url.pathname === profile);
    await page.goBack();
    await expect(page).toHaveURL((url) => url.pathname === "/search" && url.searchParams.get("q") === "VRDJ");
    await expect(name).toBeFocused();
    expect(Math.abs(await page.evaluate(() => window.scrollY) - scrollY)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Tab");
    await expect(genres).toBeFocused();

    if (isMobile) await name.tap();
    else await name.click();
    await expect(page).toHaveURL((url) => url.pathname === profile);
    await page.goBack();
    await expect(name).toBeVisible();
    await expect(name).not.toBeFocused();
  });

  test("Search Back restores the keyboard result after a full-document history rewrite @flow @fixture", async ({ page }) => {
    const profile = "/playwright-sparse-import";
    const result = page.getByRole("region", { name: "Search results" }).locator(`a[href="${profile}"]`);

    await page.goto("/search?q=Sparse%20Import");
    await waitForPublicSearchHydration(page);
    const initialDocument = await page.evaluate(() => performance.timeOrigin);
    await result.evaluate(link => {
      link.addEventListener("click", event => {
        // Simulate an auth startup rewrite after result capture, before native anchor navigation.
        const state = { ...history.state };
        delete state.vrdexSearchResultFocus;
        const url = new URL(location.href);
        url.search = url.searchParams.toString();
        history.replaceState(state, "", url);
        event.stopPropagation();
      }, { once: true });
    });

    await result.press("Enter");
    await expect(page).toHaveURL(url => url.pathname === profile);
    await expect.poll(() => page.evaluate(() => performance.timeOrigin)).not.toBe(initialDocument);

    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=Sparse\+Import$/);
    await expect(result).toBeFocused();
  });

  test("Search Back and Forward restore disclosures independently by entry @flow @fixture", async ({ page, isMobile }) => {
    test.setTimeout(60_000);
    if (isMobile) await page.setViewportSize({ width: 320, height: 568 });
    const search = "/search?q=VRDJ";
    const profile = "/playwright-moth";
    const result = publicResultRow(page, profile);
    const mainSearch = page.getByRole("main").getByRole("combobox", { name: "Search VRDex" });
    const name = result.getByRole("link", { name: /Moth/ }).first();
    const links = result.locator("summary", { hasText: "Links" });
    const publicLink = result.getByRole("link", { name: "VRChat profile VRChat", exact: true });
    const genres = publicResultRow(page, "/basicbit").getByLabel("8 more genres", { exact: true });

    await page.goto(search);
    await waitForPublicSearchHydration(page);
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await page.evaluate(() => history.replaceState({ ...history.state, disclosureProbe: true }, ""));
    await links.press("Enter");
    await expect(publicLink).toBeVisible();
    await name.click();
    await expect(page).toHaveURL(/\/playwright-moth$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=VRDJ$/);
    await expect(publicLink).toBeVisible();
    expect(await page.evaluate(() => history.state.disclosureProbe)).toBe(true);

    await mainSearch.press("Enter");
    await expect(publicLink).toBeVisible();
    await genres.press("Enter");
    await expect(genres.locator("..")).toHaveJSProperty("open", true);
    const people = page.getByRole("navigation", { name: "Entity type" }).getByRole("link", { name: "People" });
    await people.click();
    await expect(page).toHaveURL(/\/search\?q=VRDJ&type=person$/);
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await expect(genres.locator("..")).toHaveJSProperty("open", false);
    await page.goBack();
    await expect(publicLink).toBeVisible();
    await expect(genres.locator("..")).toHaveJSProperty("open", true);
    await page.goForward();
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await page.goBack();

    await expect(publicLink).toBeVisible();
    await name.click();
    await expect(page).toHaveURL(/\/playwright-moth$/);
    const nav = page.getByRole("banner").getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Search", exact: true }).click();
    const quickSearch = nav.getByRole("combobox", { name: "Search VRDex" });
    await quickSearch.fill("VRDJ");
    await quickSearch.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=VRDJ$/);
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await page.goBack();
    await expect(page).toHaveURL(/\/playwright-moth$/);
    await page.goBack();
    await expect(publicLink).toBeVisible();
    await links.press("Enter");
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await name.click();
    await expect(page).toHaveURL(/\/playwright-moth$/);
    await page.goBack();
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await expect(genres.locator("..")).toHaveJSProperty("open", true);

    await page.goto(search + "&type=all");
    await waitForPublicSearchHydration(page);
    await links.press("Enter");
    await expect(publicLink).toBeVisible();
    await mainSearch.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=VRDJ$/);
    await expect(links.locator("..")).toHaveJSProperty("open", false);
    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=VRDJ&type=all$/);
    await expect(publicLink).toBeVisible();
    await page.goForward();
    await expect(links.locator("..")).toHaveJSProperty("open", false);
  });

  test("sparse public results omit empty disclosure controls @flow @fixture", async ({ page, isMobile }, info) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
    await prepareVisualPage(page);
    await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
    await page.goto("/search?q=Sparse%20Import");
    const row = publicResultRow(page, "/playwright-sparse-import");
    const profile = row.getByRole("link", { name: /Sparse Import/ });
    await expect(profile).toBeVisible();
    await expect(profile.getByText("Unverified", { exact: true })).toBeVisible();
    await expect(row.getByText(/Unclaimed|Community submitted|Claim this profile/)).toHaveCount(0);
    await expect(row.getByRole("link")).toHaveCount(1);
    await expect(row.getByText("Links", { exact: true })).toHaveCount(0);
    await expect(row.locator("summary")).toHaveCount(0);
    await expect(row.getByText("No public links", { exact: true })).toHaveCount(0);
    await waitForVisualReady(page);
    const results = page.getByRole("region", { name: "Search results" });
    const form = page.getByRole("main").locator('form[action="/search"]');
    const resultsBounds = (await results.boundingBox())!;
    const formBounds = (await form.boundingBox())!;
    expect(resultsBounds.x).toBe(formBounds.x);
    expect(resultsBounds.width).toBe(formBounds.width);
    expect(resultsBounds.x * 2 + resultsBounds.width).toBeCloseTo(await page.evaluate(() => document.documentElement.clientWidth), 0);
    expect((await profile.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    if (isMobile) {
      const typeBounds = (await profile.getByText("Person", { exact: true }).boundingBox())!;
      const trustBounds = (await profile.getByText("Unverified", { exact: true }).boundingBox())!;
      expect(trustBounds.x).toBeGreaterThan(typeBounds.x + typeBounds.width);
      expect(trustBounds.y).toBe(typeBounds.y);
      await expect(profile.getByText("·", { exact: true })).toHaveCount(0);
      expect((await row.boundingBox())!.y).toBeLessThan(410);
    }
    await page.screenshot({ path: info.outputPath("public-results-sparse.png"), fullPage: true });
    if (isMobile) await profile.tap();
    else await profile.press("Enter");
    await expect(page.getByRole("link", { name: "Claim profile", exact: true }))
      .toHaveAttribute("href", "/claim/playwright-sparse-import?source=profile");
  });

  test("suggestions distinguish imported people and community submissions without claim prompts @flow @fixture", async ({ page, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 800 });
    for (const route of ["/", "/discovery", "/search"]) {
      await page.goto(route);
      await waitForPublicSearchHydration(page);
      const input = page.locator("main [data-inline-search]");
      await input.fill("Sparse Import");
      const imported = page.getByRole("option", { name: /Sparse Import/ });
      await expect(imported.getByText("Unverified", { exact: true })).toBeVisible();
      await expect(imported).not.toContainText(/Unclaimed|Community submitted/);
      const clear = page.getByRole("main").getByRole("button", { name: "Clear search", exact: true });
      const size = await clear.boundingBox();
      expect(size).toMatchObject({ width: 44, height: 44 });
      if (isMobile) await clear.tap();
      else await clear.click();
      await expect(input).toBeFocused();
      await input.fill("Afterglow");
      const community = page.getByRole("option", { name: /Afterglow Social/ });
      await expect(community.getByText("Community submitted", { exact: true })).toBeVisible();
      await expect(community).not.toContainText(/Unclaimed|Claim this profile/);
    }
    await page.goto("/search?q=Afterglow");
    const club = publicResultRow(page, "/playwright-afterglow-social");
    await expect(club.getByText("Community submitted", { exact: true })).toBeVisible();
    await expect(club.locator('a[href^="/claim/"]')).toHaveCount(0);
    const profile = club.getByRole("link", { name: /Afterglow Social/ });
    if (isMobile) await profile.tap();
    else await profile.press("Enter");
    await expect(page).toHaveURL((url) => url.pathname === "/playwright-afterglow-social");
    const options = page.getByRole("button", { name: "Club options" });
    const claim = page.getByRole("link", { name: "Claim profile", exact: true });
    await expect(claim).toBeHidden();
    if (isMobile) await options.tap();
    else await options.press("Enter");
    await expect(claim).toBeVisible();
    await expect(claim)
      .toHaveAttribute("href", "/claim/playwright-afterglow-social?source=profile");
  });

  test("long public names and link destinations fit narrow results @flow @fixture", async ({ page, isMobile, createSearchProfiles }, info) => {
    const { query, profiles } = await createSearchProfiles(1);
    const [profile] = profiles;
    await prepareVisualPage(page);
    await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
    if (isMobile) await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/search?q=${query}`);
    const row = publicResultRow(page, profile.profilePath);
    await expect(row.getByRole("link", { name: /Princess Starlight Interstellar Bassline Orchestra/ })).toBeVisible();
    await row.getByText("Links", { exact: true }).click();
    await expect(row.getByRole("link", { name: "Website: website.example.invalid", exact: true })).toHaveAttribute(
      "href", profile.website,
    );
    await waitForVisualReady(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("public-results-long.png"), fullPage: true });
  });

  for (const outcome of ["clipboard", "fallback", "failure", "fallback throws"] as const) {
    test(`public result ${outcome} copy preserves panels, focus and URL @flow @fixture`, async ({ page }) => {
      const copied: string[] = [];
      const fallbacks: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction("recordCopiedValue", (value: string) => copied.push(value));
      await page.exposeFunction("recordFallbackValue", (value: string) => fallbacks.push(value));
      await page.addInitScript((mode) => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
          writeText: async (value: string) => {
            const record = Reflect.get(window, "recordCopiedValue");
            if (typeof record === "function") await record(value);
            if (mode !== "clipboard") throw new Error("Clipboard denied");
          },
        } });
        document.execCommand = (command) => {
          if (command !== "copy") throw new Error("Unexpected clipboard command");
          const record = Reflect.get(window, "recordFallbackValue");
          if (typeof record === "function") void record(document.activeElement instanceof HTMLTextAreaElement ? document.activeElement.value : "");
          if (mode === "fallback throws") throw new Error("Fallback denied");
          return mode === "fallback";
        };
      }, outcome);
      await page.goto("/search?q=VRDJ");
      const first = publicResultRow(page, "/basicbit");
      const second = publicResultRow(page, "/playwright-moth");
      await first.getByText("Links", { exact: true }).click();
      await second.getByText("Links", { exact: true }).click();
      const url = page.url();
      const button = first.locator("button").first();
      await button.click();
      await expect(first.getByRole("status").filter({ hasText: outcome === "failure" || outcome === "fallback throws" ? "Copy failed" : "Copied" })).toHaveCount(1);
      await expect(button).toBeFocused();
      await expect(first.locator('details[open]')).toHaveCount(1);
      await expect(second.locator('details[open]')).toHaveCount(1);
      await expect(second.getByRole("button", { name: "Copy", exact: true }).first()).toBeVisible();
      await expect(page).toHaveURL(url);
      await expect(page.locator("textarea")).toHaveCount(0);
      expect(copied).toEqual(["basic_bit"]);
      expect(fallbacks).toEqual(outcome === "clipboard" ? [] : ["basic_bit"]);
      expect(errors).toEqual([]);
      if (outcome === "clipboard" || outcome === "fallback") {
        await expect(button).toHaveAccessibleName("Copy");
        await expect(first.getByRole("status").filter({ hasText: "Copied" })).toHaveCount(0);
      }
    });
  }

  test("overlapping public copies retain one reset timer and cancel it on unmount @flow @fixture", async ({ page }) => {
    await page.goto("/search?q=VRDJ");
    const row = publicResultRow(page, "/basicbit");
    await row.getByText("Links", { exact: true }).click();
    const button = row.getByRole("button", { name: "Copy", exact: true }).first();
    const now = new Date();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now);
    await page.evaluate(() => {
      const copies: Array<() => void> = [];
      const timers = new Set<number>();
      let fired = 0;
      const setTimer = window.setTimeout.bind(window);
      const clearTimer = window.clearTimeout.bind(window);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText: () => new Promise<void>((resolve) => copies.push(resolve)),
      } });
      // Observe the real reset callbacks while Playwright controls browser time.
      Object.defineProperty(window, "setTimeout", { configurable: true, value: (handler: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (delay !== 1400 || typeof handler !== "function") return setTimer(handler, delay, ...args);
        const timer = setTimer(() => {
          timers.delete(timer);
          fired++;
          handler(...args);
        }, delay);
        timers.add(timer);
        return timer;
      } });
      Object.defineProperty(window, "clearTimeout", { configurable: true, value: (timer?: number) => {
        if (timer !== undefined) timers.delete(timer);
        clearTimer(timer);
      } });
      Reflect.set(window, "copyLifecycle", {
        count: () => copies.length,
        settle: (index: number) => copies[index]?.(),
        timers: () => ({ pending: timers.size, fired }),
      });
    });
    await button.click();
    await button.click();
    expect(await page.evaluate(() => Reflect.get(window, "copyLifecycle").count())).toBe(2);
    await page.evaluate(async () => {
      Reflect.get(window, "copyLifecycle").settle(0);
      await Promise.resolve();
    });
    await page.clock.runFor(900);
    await page.evaluate(() => Reflect.get(window, "copyLifecycle").settle(1));
    await expect(row.getByRole("status").filter({ hasText: "Copied" })).toHaveCount(1);
    expect(await page.evaluate(() => Reflect.get(window, "copyLifecycle").timers())).toEqual({ pending: 1, fired: 0 });
    await page.getByRole("link", { name: "Communities", exact: true }).click();
    await expect(page).toHaveURL(/\/search\?q=VRDJ&type=community$/);
    await expect(row).toHaveCount(0);
    expect(await page.evaluate(() => Reflect.get(window, "copyLifecycle").timers())).toEqual({ pending: 0, fired: 0 });
    await page.clock.runFor(3000);
    expect(await page.evaluate(() => Reflect.get(window, "copyLifecycle").timers())).toEqual({ pending: 0, fired: 0 });
  });

  test("expanded public links agree with legacy provider formatting @flow @fixture", async ({ page }) => {
    const copied: string[] = [];
    await page.exposeFunction("recordStreamCopy", (value: string) => copied.push(value));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText: (value: string) => Reflect.get(window, "recordStreamCopy")(value),
      } });
    });

    for (const view of ["standard", "dj"]) {
      await page.goto(`/search?q=DJ+Aurora${view === "dj" ? "&view=dj" : ""}`);
      if (view === "standard") {
        await waitForPublicSearchHydration(page);
        await publicResultRow(page, "/playwright-dj-aurora").getByText("Links", { exact: true }).click();
      }

      const previousCopies = copied.length;
      const expectedCopies: string[] = [];
      for (const [name, id] of [["VRCDN", "dj-aurora"], ["Suggested VRCDN", "suggested-aurora"]]) {
        const group = page.getByRole("group", { name, exact: true });
        await expect(group.getByText(name, { exact: true })).toBeVisible();
        await expect(group.getByText("Community-submitted", { exact: true })).toHaveCount(id === "suggested-aurora" ? 1 : 0);
        await expect(group.getByRole("link", { name: `${name} preview`, exact: true })).toHaveAttribute(
          "href", `https://panel.vrcdn.live/preview/${id}`,
        );

        for (const [platform, value] of [
          ["Quest MPEG-TS", `https://stream.vrcdn.live/live/${id}.live.ts`],
          ["PC RTSPT", `rtspt://stream.vrcdn.live/live/${id}`],
        ]) {
          const row = group.locator(".lookup-primary-url-card").filter({ hasText: platform });
          const address = row.locator("code");
          await expect(address).toHaveText(value);
          expect(await address.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
          await row.getByRole("button", { name: `Copy ${name} ${platform}`, exact: true }).click();
          await expect(row.getByRole("status")).toHaveText("Copied");
          expectedCopies.push(value);
        }
      }
      expect(copied.slice(previousCopies)).toEqual(expectedCopies);
    }
  });

  test("non-person public results retain canonical metadata and viewer-local event dates @flow @fixture", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, timezoneId: "America/Los_Angeles" });
    const page = await context.newPage();
    await page.goto("/search?q=Afterglow");
    const event = publicResultRow(page, "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions");
    await expect(event.getByText("Afterglow Social", { exact: true })).toBeVisible();
    await expect(event.getByText("Late-night harbor club session with house, trance, and warm social energy.", { exact: true })).toBeVisible();
    const time = event.locator("time");
    const timestamp = await time.getAttribute("datetime");
    expect(timestamp).not.toBeNull();
    await expect(time).toHaveText(new Intl.DateTimeFormat("en", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(timestamp!)));
    const community = publicResultRow(page, "/playwright-afterglow-social");
    await expect(community.getByText("A warm VRChat club night for music-first communities.", { exact: true })).toBeVisible();
    await expect(event.locator("summary")).toHaveCount(0);
    await expect(community.locator("summary")).toHaveCount(0);
    await community.locator('a[href="/playwright-afterglow-social"]').click();
    await expect(page).toHaveURL(/\/playwright-afterglow-social$/);
    await page.goto("/search?q=Neon%20Harbor");
    const world = publicResultRow(page, "/playwright-neon-harbor");
    await expect(world.getByText("Cyberpunk harbor club world with layered dance floors and quiet balcony corners.", { exact: true })).toBeVisible();
    await expect(world.locator("summary")).toHaveCount(0);
    await world.locator('a[href="/playwright-neon-harbor"]').click();
    await expect(page).toHaveURL(/\/playwright-neon-harbor$/);
    await context.close();
  });
}
