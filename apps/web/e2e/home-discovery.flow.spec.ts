import { expect, test as browserTest } from "@playwright/test";
import { decodeVisualImages } from "./image-readiness";
import {
  test,
  TIMELINE_NOW,
  initializeDiscovery,
  usableDiscovery,
  observeDiscoveryQueries,
  changeTimelineFixture,
  discoveryTransportFailure,
} from "./home-discovery-fixture";
import { registerDiscoverySchedule } from "./home-discovery-schedule";
import { registerDenseDiscovery } from "./home-discovery-dense";

browserTest("Discover Browse is reachable while loading at enlarged phone text sizes @flow", async ({ page, isMobile }) => {
  browserTest.skip(!isMobile);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.routeWebSocket("**/api/**/sync", () => {});
  await page.goto("/");
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  const discover = page.getByRole("region", { name: "Discover", exact: true });
  await expect(discover.getByRole("status")).toHaveText("Loading");
  const browse = discover.getByRole("link", { name: "Browse", exact: true });

  await expect.poll(() => browse.evaluate(link => {
    const { left, right } = link.getBoundingClientRect();
    return window.scrollX === 0 && left >= 0 && right <= window.innerWidth;
  })).toBe(true);
  await browse.tap();
  await expect(page).toHaveURL(/\/discovery$/);
});

test.describe("Home with clubs only @flow @fixture", () => {
  test.use({ timelineScenario: "discovery" });
  test("a club opens above the fold, restores on Back and keeps focus when events return", async ({ page, timelineFixture, isMobile }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Low Tide is the last recommendation. Cross its start inside the same
    // local day so the controller refreshes without resetting the session.
    const lastStart = TIMELINE_NOW + 40 * 86_400_000 - 30 * 60_000;
    await page.clock.setFixedTime(lastStart + 60_000);
    await initializeDiscovery(page, timelineFixture);
    await page.goto("/");
    const discover = page.getByRole("region", { name: "Discover", exact: true });
    const clubs = discover.getByRole("group", { name: "Clubs", exact: true });
    const cards = clubs.getByTestId("discovery-club-card");
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready", { timeout: 20000 });
    await expect(discover.getByText("No events", { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(cards).toHaveCount(2);
    await expect(discover.getByRole("group").first()).toHaveAccessibleName("Clubs");
    const first = cards.first().getByRole("link");
    await expect(first).toBeInViewport({ ratio: 0.99 });
    await expect(cards.first().getByRole("button")).toBeInViewport({ ratio: 0.99 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: info.outputPath("home-club-first.png") });

    const next = clubs.getByRole("button", { name: "Next clubs", exact: true });
    if (isMobile) await next.tap();
    else await next.press("Enter");
    await expect(next).toBeDisabled();
    const second = cards.last().getByRole("link");
    await expect(second).toBeInViewport({ ratio: 0.99 });
    const href = await second.getAttribute("href");
    if (!href) throw new Error("Missing club destination");
    if (isMobile) await second.tap();
    else await second.press("Enter");
    await expect(page).toHaveURL(new URL(href, page.url()).href);
    await page.goBack();
    await expect(discover.getByText("No events", { exact: true })).toBeVisible();
    const restored = clubs.locator(`a[href="${href}"]`);
    await expect(restored).toBeInViewport({ ratio: 0.99 });
    await expect(restored).toBeFocused();
    await page.clock.setFixedTime(lastStart - 60_000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(discover.getByTestId("discovery-event-card").first()).toBeVisible();
    await expect(restored).toBeFocused();
    await expect(restored).toBeInViewport({ ratio: 0.99 });
    await expect(discover.getByText("No events", { exact: true })).toHaveCount(0);
  });
});

test.describe("Home discovery @flow @fixture", () => {
  test.use({ timelineScenario: "discovery" });
  test.beforeEach(async ({ page, timelineFixture }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.clock.setFixedTime(TIMELINE_NOW);
    await initializeDiscovery(page, timelineFixture);
    await page.goto("/");
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 20000 },
    );
  });
  test("club name opens its profile and Favorite remains a separate action", async ({ page, timelineFixture, isMobile }) => {
    if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
    const discover = await usableDiscovery(page);
    const card = discover.getByTestId("discovery-club-card").filter({
      has: page.getByRole("heading", { name: "Prism Collective", exact: true }),
    });
    const title = card.getByRole("link", { name: "Prism Collective", exact: true });
    const favorite = card.getByRole("button");
    await expect(card.getByRole("link")).toHaveCount(1);
    await expect(card.getByRole("heading").getByRole("link")).toHaveAttribute("href", `/${timelineFixture.runId}-community`);
    const wasFavorite = await favorite.getAttribute("aria-pressed");
    if (isMobile) await favorite.tap();
    else await favorite.click();
    await expect(favorite).toHaveAttribute("aria-pressed", wasFavorite === "true" ? "false" : "true");
    await expect(page).toHaveURL(/\/$/);

    if (isMobile) await title.tap();
    else await title.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/${timelineFixture.runId}-community$`));
  });

  test("Back restores the opened club's rail position", async ({ page, isMobile }) => {
    const width = isMobile ? 320 : 390;
    await page.setViewportSize({ width, height: 740 });
    const discover = await usableDiscovery(page);
    const clubs = discover.getByRole("group", { name: "Clubs", exact: true });
    const rail = clubs.locator("#discovery-clubs-rail");
    const next = clubs.getByRole("button", { name: "Next clubs", exact: true });
    const previous = clubs.getByRole("button", { name: "Previous clubs", exact: true });
    const link = rail.getByRole("link").last();
    const href = await link.getAttribute("href");
    if (!href) throw new Error("Expected the club profile link to have a destination");
    const offset = () => rail.evaluate((element) => element.scrollLeft);
    const openedClubInRail = () => rail.locator(`a[href="${href}"]`).evaluate((anchor) => {
      const railBounds = anchor.closest("#discovery-clubs-rail")!.getBoundingClientRect();
      const linkBounds = anchor.getBoundingClientRect();
      return linkBounds.left >= railBounds.left - 1 && linkBounds.right <= railBounds.right + 1;
    });

    await expect(next).toHaveAttribute("aria-disabled", "false");
    if (isMobile) await next.tap();
    else await next.click();
    await expect(next).toHaveAttribute("aria-disabled", "true");
    const openedPosition = await offset();
    expect(openedPosition).toBeGreaterThan(0);
    await expect.poll(openedClubInRail).toBe(true);

    if (isMobile) await link.tap();
    else await link.press("Enter");
    await expect(page).toHaveURL(new URL(href, page.url()).href);
    const profileURL = page.url();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await page.goBack();
      await usableDiscovery(page);
      await expect.poll(() => page.evaluate(() => history.state?.vrdexHomeRailPosition))
        .toMatchObject({ rail: "clubs", left: openedPosition, index: 1, count: 2 });
      await expect.poll(offset).toBe(openedPosition);
      await expect.poll(openedClubInRail).toBe(true);
      await expect(previous).toHaveAttribute("aria-disabled", "false");
      await page.goForward();
      await expect(page).toHaveURL(profileURL);
    }

    await page.setViewportSize({ width: isMobile ? 390 : 320, height: 740 });
    await page.goBack();
    await usableDiscovery(page);
    await expect.poll(openedClubInRail).toBe(true);
    expect(await offset()).not.toBe(openedPosition);
    await page.goForward();
    await expect(page).toHaveURL(profileURL);

    await page.getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "VRDex", exact: true }).click();
    await usableDiscovery(page);
    await expect.poll(offset).toBeLessThanOrEqual(4);
    await expect(next).toHaveAttribute("aria-disabled", "false");
  });

  test("Back restores the event rail after opening a host or full event page", async ({ page, isMobile }) => {
    await page.setViewportSize({ width: isMobile ? 320 : 390, height: 740 });
    const discover = await usableDiscovery(page);
    const events = discover.getByRole("group", { name: "Events", exact: true });
    const rail = events.locator("#discovery-events-rail");
    const next = events.getByRole("button", { name: "Next events", exact: true });
    const card = rail.getByTestId("discovery-event-card").last();
    const title = card.getByRole("heading").getByRole("link");
    const host = card.locator("p a[href]");
    const position = () => rail.evaluate(element => ({ left: element.scrollLeft, top: window.scrollY }));
    const activate = (link: typeof title) => isMobile ? link.tap() : link.press("Enter");

    await expect(next).toHaveAttribute("aria-disabled", "false");
    if (isMobile) await next.tap();
    else await next.click();
    await expect(next).toHaveAttribute("aria-disabled", "true");
    await host.scrollIntoViewIfNeeded();
    const fromHost = await position();
    expect(fromHost.left).toBeGreaterThan(0);
    const hostURL = new URL((await host.getAttribute("href"))!, page.url()).href;
    await activate(host);
    await expect(page).toHaveURL(hostURL);
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();

    await page.goBack();
    await usableDiscovery(page);
    await expect.poll(position).toEqual(fromHost);
    await expect(next).toHaveAttribute("aria-disabled", "true");

    const eventURL = new URL((await title.getAttribute("href"))!, page.url()).href;
    const fromEvent = await position();
    await activate(title);
    const openEvent = page.getByRole("link", { name: "Open full event page", exact: true });
    await expect(openEvent).toHaveAttribute("href", new URL(eventURL).pathname);
    await activate(openEvent);
    await expect(page).toHaveURL(eventURL);
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();

    await page.goBack();
    await usableDiscovery(page);
    await expect.poll(position).toEqual(fromEvent);
    await expect(next).toHaveAttribute("aria-disabled", "true");

    const previous = events.getByRole("button", { name: "Previous events", exact: true });
    if (isMobile) await previous.tap();
    else await previous.click();
    await expect.poll(async () => (await position()).left).toBeLessThanOrEqual(4);
    const browse = discover.getByRole("link", { name: "Browse", exact: true });
    if (isMobile) await browse.tap();
    else await browse.press("Enter");
    await expect(page).toHaveURL(/\/discovery$/);
    await page.goBack();
    await usableDiscovery(page);
    await expect.poll(async () => (await position()).left).toBeLessThanOrEqual(4);
    await expect(next).toHaveAttribute("aria-disabled", "false");
  });

  test("favoriteChangeKeepsCandidatesAndCards", async ({ page }, info) => {
    const queries = observeDiscoveryQueries(page);
    await page.reload();
    const discover = await usableDiscovery(page);
    const card = discover.getByTestId("discovery-club-card").filter({ has: page.getByRole("link", { name: "Tidal Society", exact: true }) });
    const button = card.getByRole("button");
    await button.scrollIntoViewIfNeeded();
    await button.focus();
    await expect.poll(() => queries.result().pending).toBe(0);
    const beforeBounds = await card.boundingBox();
    const beforeScroll = await page.evaluate(() => window.scrollY);
    const before = queries.result();
    await discover.evaluate(element => {
      const state = { minimumCards: element.querySelectorAll('[data-testid="discovery-club-card"]').length };
      Object.assign(window, { discoveryRetention: state });
      new MutationObserver(() => { state.minimumCards = Math.min(state.minimumCards, element.querySelectorAll('[data-testid="discovery-club-card"]').length); }).observe(element, { childList: true, subtree: true });
    });
    await button.click();
    await expect.poll(() => queries.result().counts["homeDiscovery:profileSignals"] ?? 0).toBeGreaterThan(before.counts["homeDiscovery:profileSignals"] ?? 0);
    await expect.poll(() => queries.result().pending).toBe(0);
    const after = queries.result();
    const afterBounds = await card.count() ? await card.boundingBox() : null;
    const afterScroll = await page.evaluate(() => window.scrollY);
    const minimumCards = await page.evaluate(() => (window as unknown as { discoveryRetention: { minimumCards: number } }).discoveryRetention.minimumCards);
    await info.attach("favorite-retention.json", { body: JSON.stringify({ beforeBounds, afterBounds, beforeScroll, afterScroll, before, after, minimumCards }, null, 2), contentType: "application/json" });
    await page.screenshot({ path: info.outputPath("favorite-retention.png"), fullPage: true });
    expect(after.favoriteLineupBounds.maxEvents).toBe(2);
    expect(after.favoriteLineupBounds.maxFavorites).toBeLessThanOrEqual(25);
    expect(after.favoriteLineupBounds.emptyRequests).toBe(0);
    expect(minimumCards).toBe(2);
    expect(afterBounds).toEqual(beforeBounds);
    expect(afterScroll).toBe(beforeScroll);
    for (const method of ["listEvents", "listClubs", "eventSignals"]) expect(after.counts[`homeDiscovery:${method}`]).toBe(before.counts[`homeDiscovery:${method}`]);
    await expect(button).toBeFocused();
  });
  test("no favorite IDs register no favorite reads", async ({ page }, info) => {
    await page.evaluate(() => localStorage.setItem("vrdex.timeline.preferences.v1", JSON.stringify({ version: 1, plan: [], favoriteProfileIds: [] })));
    const queries = observeDiscoveryQueries(page);
    await page.reload();
    const discover = await usableDiscovery(page);
    await expect.poll(() => queries.result().pending).toBe(0);
    expect(queries.result().counts["homeDiscovery:profileSignals"] ?? 0).toBe(0);
    expect(queries.result().counts["homeDiscovery:favoriteLineup"] ?? 0).toBe(0);
    await expect(discover.getByLabel("Favorite people")).toHaveCount(0);
    await info.attach("no-favorite-reads.json", { body: JSON.stringify(queries.result(), null, 2), contentType: "application/json" });
  });
  test("revocationClearsRetainedContent even with a focused favorite card", async ({ page, request, timelineFixture }) => {
    const discover = await usableDiscovery(page);
    const card = discover.getByTestId("discovery-club-card").filter({ has: page.getByRole("link", { name: "Tidal Society", exact: true }) });
    await card.getByRole("button").click();
    await expect(card.getByRole("button")).toBeFocused();
    await changeTimelineFixture(request, timelineFixture, 1, "suppress-host");
    await expect(card).toHaveCount(0);
    await expect(discover.getByRole("link", { name: "Open Low Tide", exact: true })).toHaveCount(0);
  });
  test("slowHomeKeepsItsFootprint", async ({ page, isMobile }, info) => {
    if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
    let held = true;
    const messages: (() => void)[] = [];
    await page.routeWebSocket("**/api/**/sync", socket => {
      const server = socket.connectToServer();
      server.onMessage(message => { if (held) messages.push(() => socket.send(message)); else socket.send(message); });
    });
    // Use the existing ORBIT range so Schedule's empty-range compaction is outside this geometry check.
    await page.goto(`/?at=${TIMELINE_NOW + 7 * 86400000 - 3600000}`);
    const discover = page.getByRole("region", { name: "Discover", exact: true });
    await expect(discover).toHaveAttribute("aria-busy", "true");
    const shell = discover.getByTestId("discovery-placeholder").first();
    await expect(shell).toHaveCount(1);
    const shellBounds = await shell.boundingBox();
    const geometry = () => page.evaluate(() => ({
      footerDocumentY: (document.querySelector("footer")?.getBoundingClientRect().top ?? 0) + scrollY,
      scheduleDocumentY: (document.querySelector("[data-home-schedule]")?.getBoundingClientRect().top ?? 0) + scrollY,
      discoveryDocumentY: (document.querySelector('[aria-labelledby="discover-heading"]')?.getBoundingClientRect().top ?? 0) + scrollY,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
      scrollY,
    }));
    const before = await geometry();
    await expect(discover.getByRole("status")).toHaveText("Loading");
    await expect(discover.getByRole("status")).toHaveCount(1);
    await page.getByRole("combobox", { name: "Search VRDex", exact: true }).fill("Aurora");
    await page.screenshot({ path: info.outputPath("slow-home.png"), fullPage: true });
    const releasedAt = performance.now();
    held = false; messages.splice(0).forEach(send => send());
    await usableDiscovery(page);
    await expect(discover).toHaveAttribute("aria-busy", "false");
    await expect(discover.getByTestId("discovery-placeholder")).toHaveCount(0);
    for (const name of ["Open ORBIT", "Open Low Tide"]) {
      await expect(
        discover.getByRole("link", { name, exact: true }),
      ).toHaveCount(1);
    }
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 20000 },
    );
    await expect(
      page.getByRole("region", { name: "Schedule", exact: true })
        .getByRole("button", { name: "Open ORBIT", exact: true }),
    ).toBeVisible();
    const readyBounds = await discover.getByTestId("discovery-event-card").first().boundingBox();
    const after = await geometry();
    expect(Math.abs(after.footerDocumentY - before.footerDocumentY)).toBeLessThanOrEqual(1);
    expect(after.documentWidth).toBeLessThanOrEqual(after.viewportWidth);
    expect(readyBounds?.width).toBe(shellBounds?.width);
    expect(readyBounds?.height).toBe(shellBounds?.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const images = discover.locator("img");
    await expect(images).toHaveCount(4);
    await decodeVisualImages(images);
    await expect(images).toHaveCount(4);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath("ready-home.png"), fullPage: true });
    await info.attach("loading-geometry.json", { body: JSON.stringify({ before, after, shellBounds, readyBounds, releaseToReadyMs: performance.now() - releasedAt }), contentType: "application/json" });
    if (!isMobile) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: info.outputPath("ready-home-1440.png"), fullPage: true });
    }
  });
  test("two event and two club cards use public musical identity and separate actions", async ({
    page,
    timelineFixture,
    isMobile,
  }, info) => {
    const discover = page.getByRole("region", {
      name: "Discover",
      exact: true,
    });
    await expect(discover).toBeVisible();
    await discover.scrollIntoViewIfNeeded();
    const events = discover.getByTestId("discovery-event-card");
    const clubs = discover.getByTestId("discovery-club-card");
    await expect(events).toHaveCount(2, { timeout: 20000 });
    await expect(clubs).toHaveCount(2);
    await expect(
      events.first().getByRole("link", { name: "Open ORBIT", exact: true }),
    ).toHaveAttribute(
      "href",
      `/${timelineFixture.runId}-community/events/${timelineFixture.runId}-0`,
    );
    await expect(
      events.nth(1).getByRole("link", { name: "Open Low Tide", exact: true }),
    ).toHaveAttribute(
      "href",
      `/${timelineFixture.runId}-community2/events/${timelineFixture.runId}-1`,
    );
    await expect(
      events.first().getByRole("link", { name: "Aurora", exact: true }),
    ).toHaveAttribute("data-favorite", "true");
    await expect(events.first().getByLabel("Favorite people")).toContainText(
      "Aurora",
    );
    await expect(events.first()).not.toContainText("Liquid DnB");
    await expect(events.nth(1)).toContainText("Dec 5");
    await expect(
      clubs
        .first()
        .getByRole("link", { name: "Prism Collective", exact: true }),
    ).toHaveAttribute("href", `/${timelineFixture.runId}-community`);
    await expect(
      clubs.nth(1).getByRole("link", { name: "Tidal Society", exact: true }),
    ).toHaveAttribute("href", `/${timelineFixture.runId}-community2`);
    await expect(clubs.first()).toContainText("Liquid DnB");
    await expect(clubs.first()).not.toContainText(/upcoming|next event/i);
    const save = events
      .first()
      .getByRole("button", { name: "Interested: ORBIT", exact: true });
    if (isMobile) {
      await expect(save).toHaveCSS("opacity", "1");
      await expect(
        events.nth(1).getByRole("button", {
          name: "Interested: Low Tide",
          exact: true,
        }),
      ).toHaveCSS("opacity", "1");
      await save.tap();
    } else await save.click();
    await expect(
      events.first().getByRole("button", {
        name: "Remove interest: ORBIT",
        exact: true,
      }),
    ).toBeVisible();
    await events
      .first()
      .getByRole("link", { name: "Open ORBIT", exact: true })
      .click();
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(panel).toHaveCount(1);
    await expect(
      panel.getByRole("heading", { name: "ORBIT", exact: true }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(
      events.first().getByRole("link", { name: "Open ORBIT", exact: true }),
    ).toBeFocused();
    await discover.scrollIntoViewIfNeeded();
    await expect(discover.locator("img")).toHaveCount(4);
    await discover.locator("img").evaluateAll((images) => {
      for (const image of images) {
        if (image instanceof HTMLImageElement) image.loading = "eager";
      }
    });
    await expect
      .poll(() =>
        discover
          .locator("img")
          .evaluateAll((images) =>
            images.every(
              (image) =>
                image instanceof HTMLImageElement &&
                image.complete &&
                image.naturalWidth > 0,
            ),
          ),
      )
      .toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (isMobile)
      await expect(
        events.nth(1).getByRole("button", {
          name: "Interested: Low Tide",
          exact: true,
        }),
      ).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: info.outputPath("home-discovery.png"),
      fullPage: true,
    });
  });
  registerDiscoverySchedule();
});

registerDenseDiscovery();

test.describe("Home initial transport integration @flow @fixture", () => {
  test.use({ timelineScenario: "discovery" });
  test("failedInitialLoadSettlesWithRetry", async ({ page, timelineFixture }, info) => {
    await page.clock.setFixedTime(TIMELINE_NOW);
    await initializeDiscovery(page, timelineFixture);
    const transport = await discoveryTransportFailure(page);
    transport.setFailure(true);
    await page.goto("/");
    const discover = page.getByRole("region", { name: "Discover", exact: true });
    await expect(discover.getByRole("button", { name: "Retry", exact: true })).toBeVisible({ timeout: 20000 });
    await expect(discover).toHaveAttribute("aria-busy", "false");
    await expect(discover.getByRole("status")).toContainText("Unavailable");
    await expect(discover.getByRole("status")).not.toContainText("Loading");
    await expect(discover.getByTestId("discovery-event-card")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    await page.screenshot({ path: info.outputPath("failed-initial-home.png"), fullPage: true });
    transport.setFailure(false);
    await discover.getByRole("button", { name: "Retry", exact: true }).click();
    await usableDiscovery(page);
    await expect(discover).toHaveAttribute("aria-busy", "false");
  });
  test("coldSearchRemainsUsable", async ({ page, timelineFixture }, info) => {
    await page.clock.setFixedTime(TIMELINE_NOW);
    await initializeDiscovery(page, timelineFixture);
    let held = true;
    const messages: (() => void)[] = [];
    await page.routeWebSocket("**/api/**/sync", socket => {
      const server = socket.connectToServer();
      server.onMessage(message => { if (held) messages.push(() => socket.send(message)); else socket.send(message); });
    });
    await page.goto("/");
    const search = page.getByRole("combobox", { name: "Search VRDex", exact: true });
    await search.fill("Aurora");
    await expect(search).toHaveValue("Aurora");
    await expect(page.getByRole("region", { name: "Discover", exact: true })).toHaveAttribute("aria-busy", "true");
    await page.screenshot({ path: info.outputPath("cold-usable-search.png"), fullPage: true });
    held = false; messages.splice(0).forEach(send => send());
    await search.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=Aurora/);
    await expect(page.getByRole("combobox", { name: "Search VRDex", exact: true })).toHaveValue("Aurora");
  });
});

test.describe("complete selected Home roster @flow @fixture", () => {
  test.use({ timelineScenario: "discovery-roster" });
  test("allFavoriteNamesSurviveLargeRoster", async ({ page, timelineFixture }, info) => {
    await page.clock.setFixedTime(TIMELINE_NOW);
    await initializeDiscovery(page, timelineFixture, timelineFixture.profileIds.slice(4));
    const queries = observeDiscoveryQueries(page);
    await page.goto("/");
    const discover = await usableDiscovery(page);
    const card = discover.getByTestId("discovery-event-card").filter({ has: page.getByRole("link", { name: "Open ORBIT", exact: true }) });
    const people = card.getByLabel("Favorite people", { exact: true });
    for (let index = 1; index <= 12; index++)
      await expect(people).toContainText(`Favorite performer ${String(index).padStart(2, "0")} with a complete public name`);
    await expect(discover).not.toContainText("SECRET");
    const geometry = await people.evaluate(element => ({
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
    }));
    expect(geometry.height).toBeGreaterThan(geometry.lineHeight * 2);
    expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight + 1);
    expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth);
    await expect.poll(() => queries.result().pending).toBe(0);
    expect(queries.result().favoriteLineupBounds.maxEvents).toBe(2);
    expect(queries.result().favoriteLineupBounds.maxFavorites).toBe(13);
    await page.screenshot({ path: info.outputPath("complete-wrapped-favorite-roster.png"), fullPage: true });
    await info.attach("large-roster.json", { body: JSON.stringify({ fixture: { events: 2, profiles: 17, slots: 95, precedingNonfavoriteRows: 80, publicFavorites: 12, hiddenControl: 1 }, geometry, discovery: queries.result() }, null, 2), contentType: "application/json" });
  });
});
