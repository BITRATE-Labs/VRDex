import { expect, type Page } from "@playwright/test";
import {
  test,
  TIMELINE_NOW,
  changeTimelineFixture,
  loadCompleteSchedule,
  activateTimelineEventPreference,
} from "./home-timeline-fixture";
import { waitForPublicSearchHydration } from "./public-search-fixture";
async function saveInInspector(page: Page, title: string, performer?: string) {
  const opener = page.locator("[data-home-schedule]").getByRole("button", { name: `Open ${title}`, exact: true }).first();
  await activateTimelineEventPreference(
    page,
    opener,
    `Interested: ${performer ?? title}`,
  );
}
async function toggleAuroraFavorite(page: Page, selected: boolean) {
  await page.locator("[data-home-schedule]").getByRole("button", { name: "Open ORBIT: Interstellar Bassline Orchestra", exact: true }).first().click();
  const panel = page.getByLabel("Event details", { exact: true });
  await panel.getByRole("button", { name: `${selected ? "Remove favorite" : "Favorite"}: Aurora`, exact: true }).first().click();
  await panel.getByRole("button", { name: "Close", exact: true }).click();
}
async function bufferTimelineUpdates(page: Page) {
  let hold = false;
  const buffered: (() => void)[] = [];
  await page.routeWebSocket("**/api/**/sync", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (hold) buffered.push(() => socket.send(message));
      else socket.send(message);
    });
  });
  return {
    hold() { hold = true; },
    pending: () => buffered.length,
    release() {
      hold = false;
      for (const send of buffered.splice(0)) send();
    },
  };
}
test.describe("continuous schedule @flow @fixture", () => {
  test.beforeEach(async ({ page, timelineFixture }) => {
    void timelineFixture;
    await page.emulateMedia({ colorScheme: "dark" });
    await page.clock.setFixedTime(TIMELINE_NOW);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Schedule", exact: true }),
    ).toBeVisible();
    await loadCompleteSchedule(page);
  });
  test("past selections disappear and Next saved skips them without deleting saved history", async ({ page, timelineFixture }, info) => {
    const plan = [0, 1].map(index => ({ kind: "event", eventId: timelineFixture.eventIds[index] }));
    await page.evaluate(savedPlan => localStorage.setItem("vrdex.timeline.preferences.v1", JSON.stringify({
      version: 1, plan: savedPlan, favoriteProfileIds: [],
    })), plan);
    await page.goto(`/?at=${TIMELINE_NOW + 7 * 86400000}&tz=UTC`);
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    const night = page.getByRole("region", { name: "My night", exact: true });
    await expect(night.getByRole("button", { name: "Remove Soft Focus from My night", exact: true })).toHaveCount(0);
    await expect(night.getByRole("button", { name: "Remove Afterimage from My night", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1")!).plan)).toEqual(plan);
    await page.getByRole("button", { name: "Next saved", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("at")).toBe(String(TIMELINE_NOW + 1.5 * 3600000));
    await expect(page.locator(`[data-night-reference="${timelineFixture.eventIds[1]}"]`)).toHaveCount(1);
    await expect(page.locator(`[data-night-reference="${timelineFixture.eventIds[0]}"]`)).toHaveCount(0);
    await loadCompleteSchedule(page);
    await page.screenshot({ path: info.outputPath("my-night-skips-ended-selections.png"), fullPage: true });

    await page.clock.setFixedTime(TIMELINE_NOW + 3 * 86400000);
    await page.reload();
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    await expect(page.getByRole("heading", { name: "My night", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Next saved", exact: true })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1")!).plan)).toEqual(plan);
  });

  test("a just-ended event deliberately saved this visit stays removable outside My night", async ({ page, timelineFixture }) => {
    const openPast = page.getByTestId(`event-${timelineFixture.eventIds[0]}`)
      .getByRole("button", { name: "Open Soft Focus", exact: true });
    await activateTimelineEventPreference(page, openPast, "Interested: Soft Focus");
    await page.getByLabel("Schedule date", { exact: true }).fill("2026-11-02");
    await loadCompleteSchedule(page);
    await page.getByRole("button", { name: "Now", exact: true }).click();
    await loadCompleteSchedule(page);
    await expect(page.getByRole("heading", { name: "My night", exact: true })).toHaveCount(0);
    await openPast.click();
    const details = page.getByLabel("Event details", { exact: true });
    const interest = details.getByRole("button", { name: "Interested: Soft Focus", exact: true });
    await expect(interest).toHaveAttribute("aria-pressed", "true");
    await interest.click();
    await expect(interest).toHaveAttribute("aria-pressed", "false");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1")!).plan)).toEqual([]);
  });

  test("a full saved plan can clear past selections while keeping other saves", async ({ page, timelineFixture }) => {
    const past = { kind: "event", eventId: timelineFixture.eventIds[0] };
    const upcoming = { kind: "event", eventId: timelineFixture.eventIds[1] };
    const unavailable = Array.from({ length: 198 }, (_, index) => ({ kind: "event", eventId: `unavailable-${index}` }));
    await page.evaluate(plan => localStorage.setItem("vrdex.timeline.preferences.v1", JSON.stringify({
      version: 1, plan, favoriteProfileIds: [],
    })), [past, upcoming, ...unavailable]);
    await page.reload();
    const clear = page.getByRole("button", { name: "Clear past selections", exact: true });
    await expect(clear).toBeVisible();
    await clear.click();
    await expect(clear).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1")!).plan))
      .toEqual([upcoming, ...unavailable]);
  });

  test("a date-only listing is visible without scrolling past empty time slots", async ({ page, timelineFixture, isMobile }, info) => {
    await page.goto(`/?at=${Date.UTC(2026, 9, 26)}&tz=UTC`);
    await loadCompleteSchedule(page);
    const marker = page.getByTestId(`date-marker-${timelineFixture.eventIds[7]}`);
    await expect(marker).toContainText("Day Gathering");
    await expect.poll(() => marker.evaluate((element) => {
      const chart = element.closest<HTMLElement>('[aria-label="Timeline chart"]')!;
      const top = chart.getBoundingClientRect().top + chart.clientTop;
      const rect = element.getBoundingClientRect();
      return chart.scrollTop === 0 && rect.top >= top && rect.bottom <= top + chart.clientHeight;
    })).toBe(true);
    await page.getByRole("region", { name: "Timeline chart", exact: true }).screenshot({ path: info.outputPath("schedule-untimed.png") });
    const open = marker.getByRole("button", { name: "Open Day Gathering, Time TBA" });
    // The last pixel of the 44px row used to miss the shorter title button.
    expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const position = { x: 12, y: 43 };
    if (isMobile) await open.tap({ position });
    else await open.click({ position });
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(panel.getByRole("heading", { name: "Day Gathering", exact: true })).toBeVisible();
  });
  test("dateOnlyRecordsRemainDiscoverableWithoutAgenda", async ({ page, timelineFixture }) => {
    await page.goto(`/?at=${TIMELINE_NOW - 3600000}&tz=America%2FNew_York&scheduleView=agenda&tag=a&tag=b`);
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    await expect(page.getByRole("button", { name: "Agenda", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Timeline", exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Schedule agenda", { exact: true })).toHaveCount(0);
    const marker = page.getByTestId(`date-marker-${timelineFixture.eventIds[7]}`);
    await expect(marker).toHaveAttribute("data-calendar-date", "2026-10-26");
    await expect(marker).toContainText("Time TBA");
    await marker.getByRole("button", { name: "Open Day Gathering, Time TBA", exact: true }).click();
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(panel.getByRole("heading", { name: "Day Gathering", exact: true })).toBeVisible();
    await expect(panel.locator("time").first()).toHaveText("Oct 26, 2026 · Time TBA");
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Later", exact: true }).click();
    const query = new URL(page.url()).searchParams;
    expect(query.has("scheduleView")).toBe(false);
    expect(query.get("tz")).toBe("America/New_York");
    expect(query.getAll("tag")).toEqual(["a", "b"]);
  });
  test("openEndDoesNotInventDuration", async ({ page, timelineFixture }) => {
    const marker = page.getByTestId(`date-marker-${timelineFixture.eventIds[6]}`);
    await expect(marker).toBeVisible();
    await expect(marker).toHaveAttribute("data-start-at", String(TIMELINE_NOW + 1800000));
    await expect(page.getByTestId(`event-${timelineFixture.eventIds[6]}`)).toHaveCount(0);
    await marker.getByRole("button", { name: /Open Night Without End/ }).click();
    await expect(page.getByLabel("Event details", { exact: true })).toBeVisible();
  });
  test("savedUntimedReferencesRemainRemovable", async ({ page, timelineFixture }) => {
    for (const index of [6, 7]) {
      const marker = page.getByTestId(`date-marker-${timelineFixture.eventIds[index]}`);
      await marker.getByRole("button", { name: /^Interested:/ }).click();
      await expect(marker.getByRole("button", { name: /^Remove interest:/ })).toBeVisible();
    }
    await expect(page.getByRole("heading", { name: "My night", exact: true })).toHaveCount(0);
    await page.getByLabel("Schedule date", { exact: true }).fill("2026-11-05");
    const fallback = page.getByRole("region", { name: "My night", exact: true });
    for (const title of ["Night Without End", "Day Gathering"]) {
      await fallback.getByRole("button", { name: `Remove ${title} from My night`, exact: true }).click();
    }
    await expect(fallback).toHaveCount(0);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null").plan)).toEqual([]);
  });
  test("quietRangeNavigatesToKnownLaterEvent", async ({ page }) => {
    const width = await page.getByRole("region", { name: "Timeline chart", exact: true }).evaluate((el) => el.clientWidth);
    const quietAnchor = Date.UTC(2026, 9, 26) - (4 + width / 100) * 3600000;
    await page.goto(`/?at=${quietAnchor}&tz=UTC&tag=a&tag=b`);
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    await page.getByRole("button", { name: "Next event", exact: true }).click();
    expect(new URL(page.url()).searchParams.get("at")).toBe(String(Date.UTC(2026, 9, 26)));
    expect(new URL(page.url()).searchParams.getAll("tag")).toEqual(["a", "b"]);
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue("2026-10-26");
    await page.getByLabel("Schedule date", { exact: true }).fill("2036-11-05");
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    await expect(page.getByRole("button", { name: "Next event", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Now", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Earlier", exact: true })).toBeVisible();
  });
  test("quietRangePreservesFavoritesWhenNavigatingKnownStart", async ({ page }) => {
    await page.locator("[data-home-schedule]").getByRole("button", { name: "Open ORBIT: Interstellar Bassline Orchestra", exact: true }).click();
    const panel = page.getByLabel("Event details", { exact: true });
    await panel.getByRole("button", { name: "Favorite: Aurora", exact: true }).first().click();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    const width = await page.getByRole("region", { name: "Timeline chart", exact: true }).evaluate((el) => el.clientWidth);
    const quietAnchor = Date.UTC(2026, 9, 26) - (4 + width / 100) * 3600000;
    await page.goto(`/?at=${quietAnchor}&tz=America%2FNew_York&favorites=1&tag=keep`);
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    await expect(page.getByText("No events from favorite communities or performers", { exact: true })).toBeVisible();
    await expect(page.getByTestId("public-timeline-lanes")).toHaveCount(0);
    await page.getByRole("button", { name: "Next event", exact: true }).click();
    const params = new URL(page.url()).searchParams;
    expect(params.get("at")).toBe(String(TIMELINE_NOW - 9000000));
    expect(params.get("favorites")).toBe("1");
    expect(params.get("tz")).toBe("America/New_York");
    expect(params.get("tag")).toBe("keep");
  });
  test("mobile Favorites follows visual keyboard order and clears the filter", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/?at=${TIMELINE_NOW}&tz=UTC&favorites=1&tag=keep`);
    const schedule = page.locator("[data-home-schedule]");
    const heading = schedule.getByRole("heading", { name: "Schedule", exact: true });
    const date = schedule.getByLabel("Schedule date", { exact: true });
    const earlier = schedule.getByRole("button", { name: "Earlier", exact: true });
    const now = schedule.getByRole("button", { name: "Now", exact: true });
    const later = schedule.getByRole("button", { name: "Later", exact: true });
    const favorites = schedule.getByRole("button", { name: "Favorites only", exact: true });
    const star = favorites.locator("svg");
    const empty = schedule.getByText("No events from favorite communities or performers", { exact: true });
    const clear = schedule.getByRole("button", { name: "Clear filter", exact: true });
    const chart = schedule.getByRole("region", { name: "Timeline chart", exact: true });
    await expect(empty).toBeVisible();
    await expect(clear).toBeVisible();
    await expect(chart).toHaveCount(0);
    const summaryBounds = (await empty.boundingBox())!;
    const recoveryBounds = (await clear.boundingBox())!;
    expect(recoveryBounds.y).toBeGreaterThan(summaryBounds.y + summaryBounds.height);
    const filteredWidth = await schedule.getByTestId("favorites-empty-state").evaluate((element) => element.clientWidth);
    await expect(favorites).toHaveAttribute("aria-pressed", "true");
    await expect(star).not.toHaveCSS("fill", "none");
    await expect(earlier.getByText("Earlier", { exact: true })).toBeVisible();
    await expect(later.getByText("Later", { exact: true })).toBeVisible();

    const dateBounds = (await date.boundingBox())!;
    const earlierBounds = (await earlier.boundingBox())!;
    const laterBounds = (await later.boundingBox())!;
    const favoriteBounds = (await favorites.boundingBox())!;
    expect(dateBounds.y + dateBounds.height).toBeLessThan(earlierBounds.y);
    expect(earlierBounds.y).toBe(laterBounds.y);
    expect(laterBounds.y).toBe(favoriteBounds.y);
    expect(laterBounds.x + laterBounds.width).toBeLessThan(favoriteBounds.x);
    for (const control of [date, earlier, now, later, favorites, clear]) {
      const bounds = (await control.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    await heading.focus();
    await page.keyboard.press("Tab");
    await expect(date).toBeFocused();
    // Chromium can visit several date segments before leaving the native field.
    for (let index = 0; index < 6 && await date.evaluate((el) => el === document.activeElement); index += 1) {
      await page.keyboard.press("Tab");
    }
    await expect(earlier).toBeFocused();
    for (const next of [now, later, favorites]) {
      await page.keyboard.press("Tab");
      await expect(next).toBeFocused();
    }
    await page.keyboard.press("Tab");
    await expect(clear).toBeFocused();
    for (const previous of [favorites, later, now, earlier, date]) {
      await page.keyboard.press("Shift+Tab");
      await expect(previous).toBeFocused();
    }

    await clear.focus();
    await page.keyboard.press("Space");
    await expect(favorites).toBeFocused();
    await expect(favorites).toHaveAttribute("aria-pressed", "false");
    await expect(star).toHaveCSS("fill", "none");
    const query = new URL(page.url()).searchParams;
    expect(query.has("favorites")).toBe(false);
    expect(query.get("at")).toBe(String(TIMELINE_NOW));
    expect(query.get("tz")).toBe("UTC");
    expect(query.get("tag")).toBe("keep");
    await expect(empty).toHaveCount(0);
    await expect(chart).toBeVisible();
    expect(await chart.evaluate((element) => element.clientWidth)).toBe(filteredWidth);

    await page.goBack();
    await expect(favorites).toHaveAttribute("aria-pressed", "true");
    await expect(clear).toBeVisible();
    await expect(chart).toHaveCount(0);
    await clear.focus();
    await page.goForward();
    await expect(clear).toHaveCount(0);
    await expect(favorites).toBeFocused();

    await page.goBack();
    await expect(clear).toBeVisible();
    await later.focus();
    await page.goForward();
    await expect(clear).toHaveCount(0);
    await expect(later).toBeFocused();

    await page.goBack();
    await expect(clear).toBeVisible();
    await favorites.press("Space");
    await expect(favorites).toBeFocused();
    await expect(favorites).toHaveAttribute("aria-pressed", "false");
    await expect(chart).toBeVisible();
  });
  test("empty Favorites can be cleared while keeping a saved event in My night", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/?at=${TIMELINE_NOW - 3600000}&tz=America%2FNew_York&tag=keep`);
    const title = "Low Tide";
    await saveInInspector(page, title);
    await page.goto(`/?at=${TIMELINE_NOW + 60000}&tz=America%2FNew_York&tag=keep`);
    await loadCompleteSchedule(page);
    const schedule = page.locator("[data-home-schedule]");
    const favorites = schedule.getByRole("button", { name: "Favorites only", exact: true });
    const clear = schedule.getByRole("button", { name: "Clear filter", exact: true });
    const chart = schedule.getByRole("region", { name: "Timeline chart", exact: true });
    const lanes = chart.getByTestId("public-timeline-lanes");
    const night = chart.getByTestId("night-lanes");
    const saved = night.getByRole("button", { name: `Open ${title}`, exact: true });

    await expect(saved).toBeVisible();
    await expect(saved.locator("time")).toHaveText("5:30 PM");
    await expect(saved).toHaveAccessibleDescription(/5:30 PM/);
    const originalLanesHeight = await lanes.evaluate((el) => el.clientHeight);
    await favorites.press("Space");
    await expect(favorites).toHaveAttribute("aria-pressed", "true");
    await expect(schedule.getByText("No events from favorite communities or performers", { exact: true })).toBeVisible();
    await expect(clear).toHaveCount(1);
    await expect(clear).toBeVisible();
    const clearedParams = new URL(page.url()).searchParams;
    clearedParams.delete("favorites");
    await expect(saved).toBeVisible();
    expect(await lanes.evaluate((el) => el.clientHeight)).toBeLessThan(originalLanesHeight);
    await favorites.press("Tab");
    await expect(clear).toBeFocused();
    await clear.press("Enter");
    await expect(favorites).toBeFocused();
    await expect(favorites).toHaveAttribute("aria-pressed", "false");
    await expect(clear).toHaveCount(0);
    await expect(saved).toBeVisible();
    await expect.poll(() => lanes.evaluate((el) => el.clientHeight)).toBe(originalLanesHeight);
    expect(new URL(page.url()).searchParams.toString()).toBe(clearedParams.toString());

    await page.goBack();
    await expect(clear).toBeVisible();
    await clear.focus();
    await page.goForward();
    await expect(clear).toHaveCount(0);
    await expect(favorites).toBeFocused();
    await expect(saved).toBeVisible();
  });
  test("a pending My night save never covers loaded events", async ({ page }) => {
    const updates = await bufferTimelineUpdates(page);
    await page.reload();
    await loadCompleteSchedule(page);
    const schedule = page.locator("[data-home-schedule]");
    const opener = schedule.getByTestId("public-timeline-lanes").getByRole("button", { name: "Open Low Tide", exact: true });
    await opener.click();
    const interested = page.getByLabel("Event details", { exact: true })
      .getByRole("button", { name: "Interested: Low Tide", exact: true });
    await expect(interested).toBeVisible();
    updates.hold();
    try {
      await interested.click();
      await expect(interested).toHaveAttribute("aria-pressed", "true");
      await expect.poll(updates.pending).toBeGreaterThan(0);
      await expect(schedule.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
      await expect(schedule.locator("[data-loading-placeholder]")).toHaveCount(0);
      await expect(schedule.getByLabel("Schedule refresh")).toHaveText("Loading events");
      await expect(schedule.getByTestId("schedule-loading-indicator")).toHaveCount(0);
    } finally {
      updates.release();
    }
    await expect(schedule.getByLabel("Schedule refresh")).toBeEmpty();
    await expect(schedule.getByTestId("night-lanes")).toBeAttached();
  });
  test("empty Favorites keeps its focused recovery action through refresh", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const updates = await bufferTimelineUpdates(page);
    await page.goto(`/?at=${TIMELINE_NOW}&tz=UTC&favorites=1`);
    const status = page.getByRole("status", { name: "Schedule data state" });
    const clear = page.getByRole("button", { name: "Clear filter", exact: true });
    await expect(status).toHaveAttribute("data-state", "ready");
    await expect(clear).toBeVisible();
    const refresh = page.getByRole("status", { name: "Schedule refresh" });
    const discover = page.getByRole("heading", { name: "Discover", exact: true });
    await expect(discover).toBeVisible();
    await clear.focus();
    const discoverTop = () => discover.evaluate((heading) => heading.getBoundingClientRect().top + window.scrollY);
    const initialDiscoverTop = await discoverTop();
    updates.hold();
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(status).toHaveAttribute("data-state", "loading");
      await expect(status.getByText("Loading events", { exact: true })).toHaveCount(0);
      await expect(refresh).toHaveText("Loading events");
      await expect(page.getByTestId("schedule-loading-indicator")).toHaveCount(0);
      await expect(page.locator("[data-home-schedule] [data-loading-placeholder]")).toHaveCount(0);
      expect(await discoverTop()).toBe(initialDiscoverTop);
      await expect(clear).toBeFocused();
      await expect(page.getByText("No events from favorite communities or performers", { exact: true })).toBeVisible();
    } finally {
      updates.release();
    }
    await expect(status).toHaveAttribute("data-state", "ready");
    await expect(refresh).toBeEmpty();
    expect(await discoverTop()).toBe(initialDiscoverTop);
    await expect(clear).toBeFocused();
  });
  test("defaultHomeGeometry", async ({ page, isMobile }, info) => {
    const sizes = isMobile ? [page.viewportSize()!] : [{ width: 1280, height: 800 }, { width: 1440, height: 900 }];
    for (const size of sizes) {
      await page.setViewportSize(size);
      await page.evaluate(() => window.scrollTo(0, 0));
      const metrics = await page.evaluate(() => {
        const rect = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
        return { search: rect('input[aria-label="Search VRDex"]'), schedule: rect('[data-home-schedule]'), lanes: rect('[data-testid="public-timeline-lanes"]'), chart: rect('[aria-label="Timeline chart"]'), discover: rect('[aria-labelledby="discover-heading"]'), artwork: rect('[data-testid="discovery-event-card"] a'), bars: [...document.querySelectorAll('[data-testid^="event-"]')].map((el) => ({ id: el.getAttribute("data-testid"), top: (el as HTMLElement).style.top })), markers: document.querySelectorAll('[data-testid^="date-marker-"]').length };
      });
      await info.attach(`default-${size.width}.json`, { body: JSON.stringify({ size, ...metrics }), contentType: "application/json" });
      await page.screenshot({ path: info.outputPath(`default-${size.width}.png`), fullPage: true });
    }
  });
  test("Timeline exposes the visible range and hides clipped axis labels", async ({ page, timelineFixture }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto(`/?at=${Date.UTC(2026, 9, 26, 20, 15)}&tz=Asia%2FKolkata`);
    await loadCompleteSchedule(page);
    const chart = page.getByRole("region", { name: "Timeline chart", exact: true });
    await expect(chart).toHaveAccessibleDescription(/Oct 27, 1:45 AM GMT\+5:30 to Oct 27,/);
    const boundaryLabels = () => chart.evaluate((viewport) => {
      const { left, right } = viewport.getBoundingClientRect();
      const labels = [...viewport.querySelectorAll("[data-axis-label]")].map((label) => {
        const bounds = label.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, visible: getComputedStyle(label).visibility === "visible" };
      });
      return {
        hasInteriorLabel: labels.some((label) => label.visible),
        clipsLeft: labels.some((label) => !label.visible && label.left < left && label.right > left),
        clipsRight: labels.some((label) => !label.visible && label.left < right && label.right > right),
        visibleLabelsFit: labels.every((label) => !label.visible || (label.left >= left && label.right <= right)),
      };
    });
    const expectedLabels = { hasInteriorLabel: true, clipsLeft: true, clipsRight: true, visibleLabelsFit: true };
    await expect.poll(boundaryLabels).toEqual(expectedLabels);
    const snapshot = await chart.ariaSnapshot();
    expect(snapshot).not.toContain('text: 3:30 AM');
    await expect(chart.getByTestId(`event-${timelineFixture.eventIds[0]}`).getByRole("button", { name: "Open Soft Focus", exact: true })).toBeVisible();
    await chart.focus();
    await chart.press("ArrowRight");
    await expect(chart).toBeFocused();
    await expect(chart).toHaveAccessibleDescription(/Oct 27, 2:45 AM GMT\+5:30 to Oct 27,/);
    await expect.poll(boundaryLabels).toEqual(expectedLabels);
  });
  test("Timeline keeps hour labels separate from the current time", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const now = Date.UTC(2026, 9, 26, 21, 5);
    await page.clock.setFixedTime(now);
    await page.goto(`/?at=${now - 3600000}&tz=Asia%2FKolkata`);
    await loadCompleteSchedule(page);
    const chart = page.getByRole("region", { name: "Timeline chart", exact: true });
    const badge = chart.locator('[aria-label="Current time"] > span');
    await expect(badge).toBeVisible();
    const badgeTop = (await badge.boundingBox())!.y;
    const ticks = chart.locator('[aria-hidden="true"] > [data-axis-label-visible]');
    await expect.poll(() => ticks.count()).toBeGreaterThan(1);
    for (const tick of await ticks.all()) {
      const bottom = await tick.evaluate((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        return range.getBoundingClientRect().bottom;
      });
      expect(bottom).toBeLessThan(badgeTop);
    }
    const markerOffset = () => chart.evaluate((viewport) => {
      const marker = viewport.querySelector('[aria-label="Current time"]')!;
      return marker.getBoundingClientRect().left - viewport.getBoundingClientRect().left;
    });
    const width = await chart.evaluate((viewport) => viewport.clientWidth);
    for (const offset of [8, width - 8, width + 8, width / 2]) {
      await chart.evaluate((viewport, delta) => { viewport.scrollLeft += delta; }, await markerOffset() - offset);
      await expect.poll(async () => Math.abs(await markerOffset() - offset)).toBeLessThan(2);
      if (offset === width / 2) {
        await expect(badge).toBeVisible();
      } else {
        await expect(badge).toBeHidden();
      }
    }
  });
  test("the date, time scale and clock stay visible when scrolling a busy schedule", async ({ page }, info) => {
    const chart = page.getByRole("region", { name: "Timeline chart", exact: true });
    const labels = [
      chart.locator('[aria-hidden="true"] > div > [data-axis-label-visible]').first(),
      chart.locator('[aria-hidden="true"] > [data-axis-label-visible]').first(),
      chart.locator('[data-current-time-label]'),
    ];
    for (const label of labels) await expect(label).toBeVisible();
    const offsets = () => Promise.all(labels.map((label) => label.evaluate((element) => {
      const viewport = element.closest('[aria-label="Timeline chart"]')!;
      return Math.round(element.getBoundingClientRect().top - viewport.getBoundingClientRect().top);
    })));
    const start = await offsets();
    await chart.evaluate((viewport) => { viewport.scrollTop = viewport.scrollHeight; });
    await expect.poll(() => chart.evaluate((viewport) => viewport.scrollTop)).toBeGreaterThan(0);
    await expect.poll(offsets).toEqual(start);
    await chart.screenshot({ path: info.outputPath("schedule-scrolled.png") });
    await page.getByRole("button", { name: "Now", exact: true }).click();
    await expect.poll(() => chart.evaluate((viewport) => viewport.scrollTop)).toBe(0);
  });
  test("schedule chart keeps its height when changing from a busy date to a quiet date", async ({ page }, info) => {
    const chart = page.getByRole("region", { name: "Timeline chart", exact: true });
    const chartHeight = () => chart.evaluate((viewport) => viewport.getBoundingClientRect().height);
    const busyHeight = await chartHeight();
    await page.getByLabel("Schedule date", { exact: true }).fill("2026-11-05");
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute("data-state", "ready");
    const lanes = page.getByTestId("public-timeline-lanes");
    expect(await chartHeight()).toBe(busyHeight);
    await info.attach("quiet-lanes.json", { body: JSON.stringify(await lanes.boundingBox()), contentType: "application/json" });
    await page.screenshot({ path: info.outputPath("quiet-schedule.png"), fullPage: true });
    const scrollLeft = await chart.evaluate((element) => element.scrollLeft);
    await chart.press("ArrowRight");
    await expect.poll(() => chart.evaluate((element) => element.scrollLeft)).toBe(scrollLeft + 100);
    expect(await chartHeight()).toBe(busyHeight);
  });
  test("favorites synchronize across tabs and saves survive reload without public snapshots", async ({
    page,
    timelineFixture,
  }) => {
    await expect(
      page.getByRole("heading", { name: "My night", exact: true }),
    ).toHaveCount(0);

    const other = await page.context().newPage();
    try {
      await other.clock.setFixedTime(TIMELINE_NOW);
      await other.goto("/");
      await expect(other.getByLabel("Schedule data state")).toHaveAttribute(
        "data-state",
        "ready",
      );
      const orbit = page.getByTestId(`event-${timelineFixture.eventIds[3]}`).getByRole("button", { name: /^Open ORBIT:/ });
      await activateTimelineEventPreference(
        page,
        orbit,
        "Favorite: Prism Collective",
      );
      await expect(
        other
          .getByRole("button", {
            name: "Remove favorite: Prism Collective",
            exact: true,
          })
          .first(),
      ).toBeVisible();
      const otherOrbit = other.getByTestId(`event-${timelineFixture.eventIds[3]}`).getByRole("button", { name: /^Open ORBIT:/ });
      await activateTimelineEventPreference(other, otherOrbit, "Remove favorite: Prism Collective");
      await expect(
        page
          .getByRole("button", {
            name: "Favorite: Prism Collective",
            exact: true,
          })
          .first(),
      ).toBeVisible();
      await toggleAuroraFavorite(page, false);
      await page
        .getByRole("button", { name: "Favorites only", exact: true })
        .click();
      await expect(
        page.getByRole("button", { name: "Open Low Tide", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", {
          name: "Open ORBIT: Interstellar Bassline Orchestra",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Open Neon Harbor at ORBIT: Interstellar Bassline Orchestra",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Favorites only", exact: true })
        .click();
      await toggleAuroraFavorite(page, true);
      await saveInInspector(page, "Low Tide");
      await page.reload();
      await expect(
        page
          .getByRole("region", { name: "My night", exact: true })
          .getByText("Low Tide", { exact: false }),
      ).toBeVisible();
      expect(
        await page.evaluate(() =>
          JSON.parse(
            localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
          ),
        ),
      ).toEqual({
        version: 1,
        plan: [{ kind: "event", eventId: timelineFixture.eventIds[4] }],
        favoriteProfileIds: [],
      });
    } finally {
      await other.close();
    }
  });
  test("blocked storage retains usable session saves with Not saved", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem,
        set = Storage.prototype.setItem;
      Storage.prototype.getItem = function (key) {
        if (key === "vrdex.timeline.preferences.v1")
          throw new DOMException("Blocked", "SecurityError");
        return get.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key === "vrdex.timeline.preferences.v1")
          throw new DOMException("Blocked", "SecurityError");
        return set.call(this, key, value);
      };
    });
    await page.reload();
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
    );

    await saveInInspector(page, "Low Tide");
    await expect(page.getByText("Not saved", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "My night", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("region", { name: "My night", exact: true })
      .getByRole("button", {
        name: "Remove interest: Low Tide",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("heading", { name: "My night", exact: true }),
    ).toHaveCount(0);
  });
  test("overlapping sets survive together, whole-event replacement is explicit, and recreated slots stay unavailable", async ({
    page,
    request,
    timelineFixture,
  }) => {

    await saveInInspector(page, "ORBIT: Interstellar Bassline Orchestra", "Aurora");
    await saveInInspector(page, "Glasshouse Sessions", "Neon Harbor");
    const night = page.getByRole("region", { name: "My night", exact: true });
    const overlappingBars = page.getByTestId("night-lanes").locator("[data-night-reference]");
    await expect(overlappingBars).toHaveCount(2);
    for (const bar of await overlappingBars.all()) {
      await expect(bar.getByRole("button", { name: /^Open/ }).first()).toHaveAccessibleDescription(/Overlap/);
    }
    await changeTimelineFixture(request, timelineFixture, 3, "recreate-slot");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(night.getByText("Unavailable", { exact: true })).toBeVisible();
    await expect(night.getByText("Aurora", { exact: true })).toHaveCount(0);
    await night
      .getByRole("button", {
        name: "Remove unavailable item from My night",
        exact: true,
      })
      .click();
    await saveInInspector(page, "ORBIT: Interstellar Bassline Orchestra", "Aurora");
    await saveInInspector(page, "ORBIT: Interstellar Bassline Orchestra", "Neon Harbor");
    await saveInInspector(page, "ORBIT: Interstellar Bassline Orchestra");
    const plan = await page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
        ).plan,
    );
    expect(plan).toEqual([
      {
        kind: "set",
        eventId: timelineFixture.eventIds[2],
        slotId: timelineFixture.slotIds[5],
      },
      { kind: "event", eventId: timelineFixture.eventIds[3] },
    ]);
  });
  for (const departure of ["submit", "suggestion", "discovery"] as const) {
    test(`pending pan cannot overwrite ${departure} navigation`, async ({
      page,
    }) => {
      await waitForPublicSearchHydration(page);
      const input = page.getByRole("combobox", { name: "Search VRDex" });
      if (departure !== "discovery") {
        await input.fill("BASICBIT");
        await expect(
          page.getByRole("option", { name: /BASICBIT/ }).first(),
        ).toBeVisible();
      }
      const destination =
        departure === "discovery"
          ? "/discovery"
          : departure === "suggestion"
            ? "/basicbit"
            : "/search";
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const requested = new Promise<void>((resolve) => {
        started = resolve;
      });
      await page.route(
        (url) => url.pathname === destination,
        async (route) => {
          started();
          await barrier;
          await route.continue();
        },
      );
      await page.clock.install({ time: TIMELINE_NOW });
      await page.clock.pauseAt(TIMELINE_NOW + 1000);
      const expectedAnchor = TIMELINE_NOW - 3_600_000 + 1.2 * 3_600_000;
      const expectedScroll = await page
        .getByRole("region", { name: "Timeline chart" })
        .evaluate((element) => element.scrollLeft + 120);
      // Pan and depart in one browser task: no waits between user actions.
      await page.evaluate((departure) => {
        const chart = document.querySelector('[aria-label="Timeline chart"]');
        if (!chart) throw Error("Missing chart");
        chart.scrollLeft += 120;
        chart.dispatchEvent(new Event("scroll"));
        if (departure === "submit")
          document.querySelector("form")?.requestSubmit();
        else if (departure === "suggestion")
          document.querySelector<HTMLButtonElement>('[role="option"]')?.click();
        else
          document
            .querySelector<HTMLAnchorElement>('a[href="/discovery"]')
            ?.click();
      }, departure);
      await requested;
      try {
        await page.clock.runFor(500);
        expect(new URL(page.url()).searchParams.get("at")).toBe(
          String(expectedAnchor),
        );
      } finally {
        release();
      }
      // The pan is committed. Let Next run its timers while loading the destination.
      await page.clock.resume();
      await page.waitForURL(
        departure === "submit"
          ? /\/search\?q=BASICBIT$/
          : new RegExp(destination + "$"),
        { waitUntil: "commit" },
      );
      await page.goBack();
      await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
        "data-state",
        "ready",
      );
      expect(new URL(page.url()).searchParams.get("at")).toBe(
        String(expectedAnchor),
      );
      const chart = page.getByRole("region", { name: "Timeline chart" });
      await expect
        .poll(() => chart.evaluate((element) => element.scrollLeft))
        .toBe(expectedScroll);
    });
  }
  test("panelReservesLoadingBounds", async ({
    page,
    timelineFixture,
  }, info) => {
    const record = (value: unknown): value is Record<string, unknown> =>
      typeof value === "object" && value !== null && !Array.isArray(value);
    let held = false;
    const buffered: Array<string | Buffer> = [];
    let release = () => {};
    await page.routeWebSocket("**/api/**/sync", (socket) => {
      const server = socket.connectToServer();
      release = () => {
        held = false;
        for (const message of buffered.splice(0)) socket.send(message);
      };
      socket.onMessage((message) => {
        const payload: unknown = JSON.parse(String(message));
        if (
          record(payload) &&
          payload.type === "ModifyQuerySet" &&
          Array.isArray(payload.modifications) &&
          payload.modifications.some(
            (modification) =>
              record(modification) &&
              modification.type === "Add" &&
              modification.udfPath === "events:getPublicBySlug",
          )
        )
          held = true;
        server.send(message);
      });
      server.onMessage((message) => {
        if (held) buffered.push(message);
        else socket.send(message);
      });
    });
    await page.reload();
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
    );
    const trigger = page
      .getByTestId(`event-${timelineFixture.eventIds[3]}`)
      .getByRole("button", {
        name: "Open ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      });
    await trigger.click();
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(
      panel.getByText("Loading events", { exact: true }),
    ).toBeVisible();
    const loading = await panel.boundingBox();
    release();
    await expect(
      panel.getByRole("heading", {
        name: "ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      }),
    ).toBeVisible();
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    const ready = await panel.boundingBox();
    await info.attach("panel-loading-bounds.json", {
      body: JSON.stringify({ loading, ready }),
      contentType: "application/json",
    });
    expect(ready).toEqual(loading);
    await page.screenshot({ path: info.outputPath("panel-ready-bounds.png") });
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(trigger).toBeFocused();
  });
  test("fullEventLinkPreservesNativeActivation", async ({
    page,
    context,
    timelineFixture,
  }) => {
    await page
      .getByTestId(`event-${timelineFixture.eventIds[3]}`)
      .getByRole("button", {
        name: "Open ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      })
      .click();
    const panel = page.getByLabel("Event details", { exact: true });
    const href = `/${timelineFixture.runId}-community/events/${timelineFixture.runId}-3`;
    const link = panel.getByRole("link", { name: "Open full event page", exact: true });
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveText("Event page");
    await expect(panel.locator(`a[href="${href}"]`)).toHaveCount(1);
    const opened = context.waitForEvent("page");
    await link.click({ modifiers: ["ControlOrMeta"] });
    const tab = await opened;
    await expect(tab).toHaveURL(new RegExp(href + "$"));
    await tab.close();
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("link", { name: "Open event", exact: true }),
    ).toHaveCount(0);
  });
  test("Schedule fits its date, time zone, day label and controls at 200% text", async ({ page, isMobile }) => {
    await page.setViewportSize({ width: isMobile ? 320 : 601, height: 940 });
    await page.goto("/?tz=America%2FIndiana%2FIndianapolis");
    await loadCompleteSchedule(page);
    await page.evaluate(async () => {
      document.documentElement.style.fontSize = "200%";
      await document.fonts.ready;
    });

    const schedule = page.getByRole("region", { name: "Schedule", exact: true });
    const date = schedule.getByLabel("Schedule date", { exact: true });
    // The native input can clip the date even when its outer box fits.
    const fits = await date.evaluate((input) => {
      const style = getComputedStyle(input);
      const context = document.createElement("canvas").getContext("2d")!;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return room >= context.measureText("12/28/2026").width;
    });
    expect(fits).toBe(true);
    const city = schedule.getByText(/Indianapolis/);
    expect(await city.evaluate((zone) => {
      const range = document.createRange();
      range.selectNodeContents(zone.lastChild!);
      return [...range.getClientRects()].filter((rect) => rect.width > 0).length;
    })).toBe(1);

    const day = schedule.locator('[aria-hidden="true"] > div > [data-axis-label-visible]').first();
    await expect(day).toBeVisible();
    expect(await day.evaluate((label) =>
      label.getBoundingClientRect().bottom <= label.parentElement!.getBoundingClientRect().bottom,
    )).toBe(true);
    const later = schedule.getByRole("button", { name: "Later", exact: true });
    await later.scrollIntoViewIfNeeded();
    await expect(later).toBeInViewport({ ratio: 1 });
    expect(await schedule.evaluate((section) => section.scrollWidth <= section.clientWidth)).toBe(true);
  });

  test("phone Schedule keeps Later separate from Favorites when text is enlarged", async ({ page, isMobile }) => {
    test.skip(!isMobile);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    const schedule = page.getByRole("region", { name: "Schedule", exact: true });
    const chart = schedule.getByRole("region", { name: "Timeline chart", exact: true });
    const later = schedule.getByRole("button", { name: "Later", exact: true });
    const favorites = schedule.getByRole("button", { name: "Favorites only", exact: true });

    await expect.poll(async () => {
      const pan = await later.boundingBox();
      const filter = await favorites.boundingBox();
      return !!pan && !!filter && filter.y >= pan.y + pan.height;
    }).toBe(true);

    const before = await chart.evaluate((node) => node.scrollLeft);
    await later.tap();
    await expect(favorites).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() => chart.evaluate((node) => node.scrollLeft)).toBeGreaterThan(before);
  });

  test("phone details contain keyboard focus and close restores the invoker", async ({ page, timelineFixture, isMobile }) => {
    const invoker = page.getByTestId(`event-${timelineFixture.eventIds[3]}`).getByRole("button", {
      name: "Open ORBIT: Interstellar Bassline Orchestra", exact: true,
    });
    await invoker.focus();
    await invoker.press("Enter");
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(panel).toBeVisible();
    if (isMobile) {
      await expect(page.getByRole("dialog", { name: "Event details", exact: true })).toBeVisible();
      await expect(panel.getByRole("button", { name: "Close", exact: true })).toBeFocused();
      expect(await panel.evaluate(node => node.matches(":modal"))).toBe(true);
      for (const key of ["Shift+Tab", ...Array<string>(12).fill("Tab")]) {
        await page.keyboard.press(key);
        // Native dialog navigation may visit browser chrome before reentering the document.
        if (await page.evaluate(() => document.activeElement === document.body)) await page.keyboard.press(key);
        expect(await panel.evaluate(node => node.contains(document.activeElement))).toBe(true);
      }
    } else {
      await expect(page.getByRole("region", { name: "Event details", exact: true })).toBeVisible();
      await expect(invoker).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(invoker).toBeFocused();
  });
  test("phone details restore the Schedule button activated without focus", async ({
    page,
    timelineFixture,
    isMobile,
  }) => {
    test.skip(!isMobile);
    const chart = page.getByRole("region", { name: "Timeline chart", exact: true });
    const invoker = chart.getByTestId(`event-${timelineFixture.eventIds[3]}`).getByRole("button", {
      name: "Open ORBIT: Interstellar Bassline Orchestra",
      exact: true,
    });
    const panel = page.getByRole("dialog", { name: "Event details", exact: true });
    const close = panel.getByRole("button", { name: "Close", exact: true });
    const scrollPosition = () => chart.evaluate((node) => [window.scrollY, node.scrollLeft]);

    await invoker.scrollIntoViewIfNeeded();
    for (const dismiss of [() => close.tap(), () => page.keyboard.press("Escape")]) {
      await chart.focus();
      await expect(chart).toBeFocused();
      const before = await scrollPosition();
      // A WebKit tap can dispatch a click without moving focus to the button.
      await invoker.dispatchEvent("click");
      await expect(close).toBeFocused();
      await dismiss();
      await expect(panel).toHaveCount(0);
      await expect(invoker).toBeFocused();
      await expect.poll(scrollPosition).toEqual(before);
    }
  });
  test("panelUsesCompactPerformerControls", async ({
    page,
    timelineFixture,
    isMobile,
  }, info) => {
    let releasePoster: () => void = () => {};
    const posterHeld = new Promise<void>((resolve) => {
      releasePoster = resolve;
    });
    await page.route(
      "**/api/e2e/fixture-assets/fixture-orbit-timeline-poster",
      async (route) => {
        await posterHeld;
        await route.continue();
      },
    );
    const chart = page.getByRole("region", { name: "Timeline chart" });
    const width = await chart.evaluate((el) => el.clientWidth);
    const open = page
      .getByTestId(`event-${timelineFixture.eventIds[3]}`)
      .getByRole("button", {
        name: "Open ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      });
    await open.focus();
    const beforeOpen = await page.evaluate(() => ({
      y: window.scrollY,
      x: document.querySelector('[aria-label="Timeline chart"]')?.scrollLeft,
    }));
    await open.press("Enter");
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("heading", {
        name: "ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      }),
    ).toBeVisible();
    await expect(panel.getByRole("list", { name: "Lineup", exact: true }).getByRole("listitem")).toHaveCount(2);
    const poster = panel.getByRole("img", {
      name: "ORBIT: Interstellar Bassline Orchestra poster",
    });
    await expect(poster).toBeVisible();
    const posterBoundsBeforeDecode = await poster.boundingBox();
    releasePoster();

    await expect
      .poll(() =>
        poster.evaluate(
          (el) =>
            el instanceof HTMLImageElement &&
            el.complete &&
            el.naturalWidth > 0,
        ),
      )
      .toBe(true);
    expect(await poster.boundingBox()).toEqual(posterBoundsBeforeDecode);
    expect(await poster.evaluate((el) => getComputedStyle(el).objectFit)).toBe(
      "contain",
    );
    expect(await chart.evaluate((el) => el.clientWidth)).toBe(width);
    expect(
      await page.evaluate(() => ({
        y: window.scrollY,
        x: document.querySelector('[aria-label="Timeline chart"]')?.scrollLeft,
      })),
    ).toEqual(beforeOpen);
    expect(await page.locator("audio, video, iframe").count()).toBe(0);
    expect(await page.getByRole("dialog").count()).toBe(isMobile ? 1 : 0);
    if (!isMobile) {
      const initial = await chart.evaluate((el) => el.scrollLeft);
      await chart.focus();
      await chart.press("ArrowRight");
      await expect.poll(() => chart.evaluate((el) => el.scrollLeft)).not.toBe(initial);
    }
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Expand", exact: true }),
    ).toHaveCount(0);
    await expect(panel.getByText("DJ", { exact: true })).toHaveCount(0);
    await expect(
      panel.getByText(/ (12|24)h$/, { exact: true }),
    ).toHaveCount(0);
    await expect(panel.locator("time").first()).toHaveText(/\b2026,.*\s(?:AM|PM)\sUTC$/);
    await expect(panel.getByRole("heading", { name: "Lineup", exact: true })).toBeVisible();
    await expect(panel.getByRole("list", { name: "Lineup", exact: true })).toBeVisible();
    if (isMobile) {
      expect((await panel.boundingBox())?.height).toBeCloseTo(page.viewportSize()?.height ?? 0, 0);
    }
    const eventInterest = panel.getByRole("button", {
      name: "Interested: ORBIT: Interstellar Bassline Orchestra",
      exact: true,
    });
    await expect(eventInterest).toHaveAttribute("aria-pressed", "false");
    await eventInterest.click();
    await expect(eventInterest).toHaveText("Interested");
    await expect(eventInterest).toHaveAttribute("aria-pressed", "true");
    await expect(eventInterest).toHaveAttribute("title", "Remove interest");
    const included = panel.getByRole("button", {
      name: "Included with event: Aurora",
      exact: true,
    });
    await expect(included).toBeDisabled();
    await expect(included).toHaveText("Included with event");
    await panel
      .getByRole("button", { name: "Favorite: Aurora", exact: true })
      .first()
      .click();
    await expect(
      panel
        .getByRole("button", { name: "Remove favorite: Aurora", exact: true })
        .first(),
    ).toBeVisible();
    await eventInterest.click();
    await expect(eventInterest).toHaveAttribute("aria-pressed", "false");
    await expect(
      panel.getByRole("button", {
        name: "Interested: Aurora",
        exact: true,
      }),
    ).toBeEnabled();
    const setInterest = panel.getByRole("button", { name: "Interested: Aurora", exact: true });
    await setInterest.click();
    await expect(setInterest).toHaveText("Interested");
    await expect(setInterest).toHaveAttribute("aria-pressed", "true");
    await expect(setInterest).toHaveAttribute("title", "Remove interest");
    expect(
      await page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
          ).plan,
      ),
    ).toEqual([
      {
        kind: "set",
        eventId: timelineFixture.eventIds[3],
        slotId: timelineFixture.slotIds[6],
      },
    ]);
    const performer = panel.getByRole("listitem").first();
    await performer.scrollIntoViewIfNeeded();
    for (const button of await performer.getByRole("button").all()) {
      const bounds = await button.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(40);
      expect(bounds?.height).toBeGreaterThanOrEqual(40);
    }
    await page.screenshot({
      path: info.outputPath("detail-compact-lineup.png"),
    });
    const scroll = panel.getByTestId("event-detail-scroll");
    const maxScroll = await scroll.evaluate((el) => el.scrollHeight - el.clientHeight);
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollTop))
      .toBe(maxScroll);
    await scroll.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath("detail-panel.png") });
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(open).toBeFocused();
    await open.press("Enter");
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(open).toBeFocused();
    await open.click();
    const href = `/${timelineFixture.runId}-community/events/${timelineFixture.runId}-3`;
    await expect(
      panel.getByRole("link", { name: "Open full event page", exact: true }),
    ).toHaveAttribute("href", href);
    await panel
      .getByRole("link", { name: "Open full event page", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(href + "$"));
  });
  test("real bars, timeline markers, saves, favorites and usable public search", async ({
    page,
    timelineFixture,
  }, info) => {
    const bar = page.getByTestId(`event-${timelineFixture.eventIds[3]}`);
    await expect(bar).toBeVisible();
    await expect(
      page.getByText("Day Gathering", { exact: true }),
    ).toBeVisible();

    await expect(
      page.getByRole("button", {
        name: "Open ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      }),
    ).toBeVisible();
    await saveInInspector(page, "ORBIT: Interstellar Bassline Orchestra");
    await expect(
      page.getByRole("heading", { name: "My night", exact: true }),
    ).toBeVisible();

    await expect(page.getByTestId("night-lanes")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: info.outputPath("schedule-saved.png"),
      fullPage: true,
    });

    await activateTimelineEventPreference(
      page,
      bar.getByRole("button", { name: /^Open ORBIT:/ }),
      "Favorite: Prism Collective",
    );
    await page
      .getByRole("button", { name: "Favorites only", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Open Low Tide", exact: true }),
    ).toHaveCount(0);
    await waitForPublicSearchHydration(page);
    await page.getByRole("combobox", { name: /Search/i }).fill("Aurora");
    await page.getByRole("combobox", { name: /Search/i }).press("Enter");
    await expect(page).toHaveURL(/\/search\?q=Aurora/);
  });
  test("midnight pan, Now/date navigation, history and refresh focus", async ({
    page,
    request,
    timelineFixture,
  }, info) => {
    const viewport = page.getByRole("region", { name: "Timeline chart" });
    await viewport.focus();
    await viewport.press("ArrowRight");
    await expect.poll(() => page.url()).toContain("at=");
    await page.getByRole("button", { name: "Later", exact: true }).click();
    await expect(
      page.getByText("Oct 27, 2026", { exact: false }).first(),
    ).toBeVisible();
    await page.getByLabel("Schedule date", { exact: true }).fill("2026-10-28");
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-10-28",
    );
    await page.goBack();
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-10-27",
    );
    await page.goForward();
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-10-28",
    );
    await page.getByRole("button", { name: "Now", exact: true }).click();
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-10-26",
    );
    const nowControl = page.getByRole("button", { name: "Now", exact: true });
    await nowControl.focus();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(nowControl).toBeFocused();
    const ongoing = page
      .getByTestId(`event-${timelineFixture.eventIds[0]}`)
      .getByRole("button", { name: "Open Soft Focus", exact: true });
    await changeTimelineFixture(request, timelineFixture, 1, "hidden");
    await ongoing.focus();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
    );
    await expect(
      page.getByTestId(`event-${timelineFixture.eventIds[1]}`),
    ).toHaveCount(0);
    await expect(ongoing).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: info.outputPath("schedule-dense.png"),
      fullPage: true,
    });
  });
  test("pointer drag suppresses selection, keyboard and touch actions select deliberately", async ({
    page,
    timelineFixture,
    isMobile,
  }) => {
    const bar = page.getByTestId(`event-${timelineFixture.eventIds[3]}`);
    const open = bar.getByRole("button", {
      name: "Open ORBIT: Interstellar Bassline Orchestra",
      exact: true,
    });
    if (!isMobile) {
      const box = await open.boundingBox();
      if (!box) throw Error("Missing event bounds");
      await page.mouse.move(box.x + 50, box.y + 20);
      await page.mouse.down();
      await page.mouse.move(box.x - 100, box.y + 20, { steps: 8 });
      await page.mouse.up();
      await expect(open).toHaveAttribute("aria-pressed", "false");
      await open.focus();
      await open.press("Enter");
      await expect(open).toHaveAttribute("aria-pressed", "true");
    } else {

      const inlineInterest = bar.getByRole("button", { name: "Interested: ORBIT: Interstellar Bassline Orchestra", exact: true });
      await expect(inlineInterest).toHaveCSS("opacity", "0");
      await open.tap();
      const panel = page.getByLabel("Event details", { exact: true });
      await panel.getByRole("button", { name: "Interested: ORBIT: Interstellar Bassline Orchestra", exact: true }).tap();
      await panel.getByRole("button", { name: "Close", exact: true }).tap();
      await expect(open).toBeFocused();
      await expect(bar.getByRole("button", { name: "Remove interest: ORBIT: Interstellar Bassline Orchestra", exact: true })).toHaveCSS("opacity", "0");
      await expect(
        page.getByTestId("night-lanes").getByRole("heading", { name: "My night", exact: true }),
      ).toBeVisible();
    }
  });
  test("saved conflicts, Next saved and revoked metadata use real public resolution", async ({
    page,
    request,
    timelineFixture,
  }, info) => {

    for (const title of [
      "ORBIT: Interstellar Bassline Orchestra",
      "Low Tide",
    ])
      await saveInInspector(page, title);
    const dayMarker = page.getByTestId(`date-marker-${timelineFixture.eventIds[7]}`);
    await activateTimelineEventPreference(
      page,
      dayMarker.getByRole("button", { name: "Open Day Gathering, Time TBA", exact: true }),
      "Interested: Day Gathering",
    );
    const night = page.getByRole("region", { name: "My night", exact: true });
    const overlappingBars = page.getByTestId("night-lanes").locator("[data-night-reference]");
    await expect(overlappingBars).toHaveCount(2);
    for (const bar of await overlappingBars.all()) {
      await expect(bar.getByRole("button", { name: /^Open/ }).first()).toHaveAccessibleDescription(/Overlap/);
    }
    await expect(
      dayMarker.getByText("Time TBA", { exact: true }),
    ).toBeVisible();

    await page.getByLabel("Schedule date", { exact: true }).fill("2026-11-02");
    await expect(
      page.getByRole("button", { name: "Next saved", exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("night-lanes")).toHaveCount(0);
    await expect(
      page.getByLabel("Schedule data state", { exact: true }),
      ).toHaveAttribute("data-state", "ready");
    await expect(page.getByText("No events in this range", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Next saved", exact: true }).click();
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-10-26",
    );
    await changeTimelineFixture(request, timelineFixture, 3, "cancelled");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(night.getByText("Cancelled", { exact: true })).toBeVisible();
    await night
      .getByRole("button", {
        name: "ORBIT: Interstellar Bassline Orchestra Cancelled",
        exact: true,
      })
      .click();
    const cancelledPanel = page.getByLabel("Event details", { exact: true });
    await expect(
      cancelledPanel.getByText("Cancelled", { exact: true }),
    ).toBeVisible();
    await cancelledPanel
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await changeTimelineFixture(request, timelineFixture, 3, "hidden");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(night.getByText("Unavailable", { exact: true })).toBeVisible();
    await expect(
      night.getByText("ORBIT: Interstellar Bassline Orchestra", {
        exact: true,
      }),
    ).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
    );
    await page.screenshot({
      path: info.outputPath("schedule-unavailable.png"),
      fullPage: true,
    });
    await night
      .getByRole("button", {
        name: "Remove unavailable item from My night",
        exact: true,
      })
      .click();
    await expect(night.getByText("Unavailable", { exact: true })).toHaveCount(
      0,
    );
    const saved = await page.evaluate(() =>
      JSON.parse(
        localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
      ),
    );
    expect(saved.plan).toHaveLength(2);
    expect(Object.keys(saved.plan[0]).sort()).toEqual(["eventId", "kind"]);
  });
  test("unsupported query dates fall back to the useful Now range", async ({
    page,
  }) => {
    await page.goto("/?at=253402300800000&tz=%2B02%3A00");
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-10-26",
    );
    await expect(
      page.getByLabel("Timeline chart", { exact: true }),
    ).toBeVisible();
  });
  test("included sets cannot remove their whole-event save", async ({ page, timelineFixture, isMobile }, info) => {
    const title = "ORBIT: Interstellar Bassline Orchestra";
    await saveInInspector(page, title);
    const bar = page.getByTestId(`event-${timelineFixture.eventIds[3]}`);
    const chartIncluded = bar.getByRole("button", { name: `Included with event: Aurora at ${title}`, exact: true, includeHidden: true });
    await expect(chartIncluded).toBeDisabled();
    await expect(chartIncluded).toHaveAttribute("title", "Included with event");
    await chartIncluded.dispatchEvent("click");
    await bar.getByRole("button", { name: `Open ${title}`, exact: true }).click();
    const panel = page.getByLabel("Event details", { exact: true });
    const included = panel.getByRole("button", { name: "Included with event: Aurora", exact: true });
    await expect(included).toBeDisabled();
    await included.dispatchEvent("click");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null").plan)).toEqual([{ kind: "event", eventId: timelineFixture.eventIds[3] }]);
    await page.screenshot({ path: info.outputPath("schedule-included.png"), fullPage: true });
    const eventInterest = panel.getByRole("button", { name: `Interested: ${title}`, exact: true });
    await expect(eventInterest).toHaveAttribute("aria-pressed", "true");
    if (isMobile) await eventInterest.tap(); else await eventInterest.click();
    await expect(eventInterest).toHaveAttribute("aria-pressed", "false");
    await expect(panel.getByRole("button", { name: "Interested: Aurora", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null").plan)).toEqual([]);
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("heading", { name: "My night", exact: true })).toHaveCount(0);
  });
  test("detail replacement, hostless navigation and vanished-invoker focus", async ({
    page,
    timelineFixture,
    isMobile,
  }) => {
    const panel = page.getByLabel("Event details", { exact: true });

    await page
      .getByRole("button", {
        name: "Open ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      })
      .click();
    await expect(
      panel.getByRole("heading", {
        name: "ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      }),
    ).toBeVisible();
    const other = page.getByRole("button", {
      name: "Open Low Tide",
      exact: true,
    });
    if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).click();
    await other.focus();
    await other.press("Enter");
    await expect(
      panel.getByRole("heading", { name: "Low Tide", exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByRole("heading", {
        name: "ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      panel.getByRole("link", { name: "Open full event page", exact: true }),
    ).toHaveCount(0);
    if (isMobile) {
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await expect(other).toBeFocused();
      await page.getByLabel("Schedule date", { exact: true }).fill("2026-11-02");
      await expect(other).toHaveCount(0);
      return;
    }
    await page.getByLabel("Schedule date", { exact: true }).fill("2026-11-02");
    await expect(other).toHaveCount(0);
    await expect(
      panel.getByRole("heading", { name: "Low Tide", exact: true }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Schedule", exact: true }),
    ).toBeFocused();
    await expect(page.getByLabel("Schedule date", { exact: true })).toHaveValue(
      "2026-11-02",
    );
    void timelineFixture;
  });
  test.describe("dense detail roster", () => {
    test.use({ timelineScenario: "detail" });
    test("selected-read transport failure offers independent Retry without dropping usable lineup", async ({
      page,
      timelineFixture,
    }, info) => {
      const record = (value: unknown): value is Record<string, unknown> =>
        typeof value === "object" && value !== null && !Array.isArray(value);
      const failures = new Map<number, "selected" | "continuation">();
      let failSelected = true,
        selectedRequests = 0,
        detailRequests = 0;
      await page.routeWebSocket("**/api/**/sync", (socket) => {
        const server = socket.connectToServer();
        socket.onMessage((message) => {
          const payload: unknown = JSON.parse(String(message));
          if (
            record(payload) &&
            payload.type === "ModifyQuerySet" &&
            Array.isArray(payload.modifications)
          ) {
            for (const modification of payload.modifications) {
              if (
                !record(modification) ||
                modification.type !== "Add" ||
                typeof modification.queryId !== "number" ||
                !Array.isArray(modification.args)
              )
                continue;
              const args: unknown = modification.args[0];
              if (!record(args)) continue;
              if (
                modification.udfPath === "eventTimeline:listPublicRoster" &&
                args.detail === true &&
                args.eventId === timelineFixture.eventIds[3]
              ) {
                detailRequests++;
                if (typeof args.cursor === "string")
                  failures.set(modification.queryId, "continuation");
              }
              if (
                modification.udfPath === "eventTimeline:resolveSaved" &&
                Array.isArray(args.references)
              ) {
                const ref: unknown = args.references[0];
                if (record(ref) && ref.slotId === timelineFixture.slotIds[86]) {
                  selectedRequests++;
                  if (failSelected)
                    failures.set(modification.queryId, "selected");
                }
              }
            }
          }
          server.send(message);
        });
        server.onMessage((message) => {
          const payload: unknown = JSON.parse(String(message));
          if (
            record(payload) &&
            payload.type === "Transition" &&
            Array.isArray(payload.modifications)
          ) {
            payload.modifications = payload.modifications.map(
              (modification: unknown) => {
                if (
                  !record(modification) ||
                  modification.type !== "QueryUpdated" ||
                  typeof modification.queryId !== "number"
                )
                  return modification;
                const failure = failures.get(modification.queryId);
                if (!failure) return modification;
                if (failure === "selected") failSelected = false;
                return {
                  type: "QueryFailed",
                  queryId: modification.queryId,
                  errorMessage: "Injected transport failure",
                  errorData: null,
                  logLines: [],
                  journal: modification.journal,
                };
              },
            );
            socket.send(JSON.stringify(payload));
          } else socket.send(message);
        });
      });
      await page.reload();
      await loadCompleteSchedule(page);

      await page
        .getByRole("button", {
          name: "Open Later-page guest at ORBIT: Interstellar Bassline Orchestra",
          exact: true,
        })
        .click();
      const panel = page.getByLabel("Event details", { exact: true });
      const rows = panel.getByRole("listitem");
      await expect(rows).toHaveCount(80);
      await expect(panel.locator('[data-selected="true"]')).toHaveCount(0);
      const retry = panel.getByRole("button", {
        name: "Retry selected set",
        exact: true,
      });
      await expect(retry).toBeInViewport();
      await page.screenshot({
        path: info.outputPath("selected-retry-error.png"),
      });
      expect(selectedRequests).toBe(1);
      expect(detailRequests).toBe(2);
      await retry.click();
      await expect(panel.locator('[data-selected="true"]')).toHaveAttribute(
        "data-slot-id",
        timelineFixture.slotIds[86],
      );
      await expect(panel.locator('[data-selected="true"]')).toBeInViewport();
      await expect(rows).toHaveCount(81);
      await expect(retry).toHaveCount(0);
      expect(selectedRequests).toBe(2);
      expect(detailRequests).toBe(2);
      await page.screenshot({ path: info.outputPath("selected-retry.png") });
    });

    test("panelKeepsLatePageSetAndFocus", async ({
      page,
      request,
      timelineFixture,
      isMobile,
    }, info) => {

      const later = page.getByRole("button", {
        name: "Open Later-page guest at ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      });
      await later.focus();
      const beforeSelection = await page.evaluate(() => window.scrollY);
      await later.press("Enter");
      const panel = page.getByLabel("Event details", { exact: true });
      const row = panel.locator('[data-selected="true"]');
      await expect(row).toHaveAttribute(
        "data-slot-id",
        timelineFixture.slotIds[86],
      );
      await expect(row).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(beforeSelection);
      const firstSet = page.getByRole("button", {
        name: "Open Aurora at ORBIT: Interstellar Bassline Orchestra",
        exact: true,
      });
      if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).click();
      await firstSet.focus();
      const beforeSameEvent = await page.evaluate(() => window.scrollY);
      await firstSet.press("Enter");
      await expect(row).toHaveAttribute(
        "data-slot-id",
        timelineFixture.slotIds[6],
      );
      await expect(row).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(beforeSameEvent);
      if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).click();
      await later.focus();
      await later.press("Enter");
      await expect(row).toHaveAttribute(
        "data-slot-id",
        timelineFixture.slotIds[86],
      );
      await expect(row).toBeInViewport();
      expect(
        await page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
            )?.plan ?? [],
        ),
      ).toEqual([]);
      await expect(
        panel.getByText("Manual guest", { exact: true }),
      ).toHaveCount(1);
      await expect(
        panel.getByText("Untimed Aurora", { exact: true }),
      ).toHaveCount(1);
      await expect(
        panel.getByText("SECRET PERSON", { exact: true }),
      ).toHaveCount(0);
      expect(await panel.innerHTML()).not.toContain(
        timelineFixture.profileIds[2],
      );
      const manual = panel
        .getByRole("listitem")
        .filter({ has: page.getByText("Manual guest", { exact: true }) });
      await expect(
        manual.getByRole("button", { name: /Favorite/ }),
      ).toHaveCount(0);
      await expect(manual.getByText("Host", { exact: true })).toHaveCount(1);
      await expect(manual.getByRole("link")).toHaveCount(0);
      await expect(panel.getByText("DJ", { exact: true })).toHaveCount(0);
      const favorite = row.getByRole("button", {
        name: "Favorite: Aurora",
        exact: true,
      });
      await favorite.focus();
      const scrollBefore = await panel
        .getByTestId("event-detail-scroll")
        .evaluate((el) => el.scrollTop);
      await favorite.press("Enter");
      await expect(
        row.getByRole("button", {
          name: "Remove favorite: Aurora",
          exact: true,
        }),
      ).toBeFocused();
      expect(
        await panel
          .getByTestId("event-detail-scroll")
          .evaluate((el) => el.scrollTop),
      ).toBe(scrollBefore);
      await row
        .getByRole("button", { name: "Remove favorite: Aurora", exact: true })
        .press("Enter");
      await page.screenshot({
        path: info.outputPath("detail-selected-later.png"),
      });
      await row
        .getByRole("button", {
          name: "Interested: Later-page guest",
          exact: true,
        })
        .click();
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await page
        .getByLabel("Schedule date", { exact: true })
        .fill("2036-11-04");
      await expect(
        page.getByLabel("Schedule data state", { exact: true }),
      ).toHaveAttribute("data-state", "ready");
      const saved = page
        .getByRole("region", { name: "My night", exact: true })
        .getByRole("button", { name: /^Later-page guest/ });
      await saved.click();
      await expect(row).toBeInViewport();
      await row
        .getByRole("button", { name: "Favorite: Aurora", exact: true })
        .click();
      await expect(
        row.getByRole("button", {
          name: "Remove favorite: Aurora",
          exact: true,
        }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
            ).favoriteProfileIds,
        ),
      ).toEqual([timelineFixture.profileIds[1]]);
      await changeTimelineFixture(request, timelineFixture, 3, "hidden");
      await expect(panel).toHaveCount(0);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(
        page
          .getByRole("region", { name: "My night", exact: true })
          .getByText("Unavailable", { exact: true }),
      ).toBeVisible();
    });
  });
  test.describe("prefetch row stability", () => {
    test.use({ timelineScenario: "prefetch" });
    test("Tab skips a completely clipped prefetched event", async ({ page, timelineFixture }) => {
      const selectedTime = Date.UTC(2026, 9, 26, 3);
      await page.goto(`/?at=${selectedTime}&tz=UTC`);
      await loadCompleteSchedule(page);

      const chart = page.getByRole("region", { name: "Timeline chart" });
      const earlier = chart.getByTestId(`event-${timelineFixture.eventIds[0]}`)
        .getByRole("button", { name: "Open Soft Focus", exact: true });
      const ongoing = chart.getByTestId(`event-${timelineFixture.eventIds[1]}`)
        .getByRole("button", { name: "Open Afterimage", exact: true });
      await expect(earlier).toHaveAttribute("tabindex", "-1");
      await chart.focus();
      const initialScroll = await chart.evaluate((element) => element.scrollLeft);
      await page.keyboard.press("Tab");
      await expect(ongoing).toBeFocused();
      await expect.poll(() => chart.evaluate((element) => element.scrollLeft)).toBe(initialScroll);
      expect(new URL(page.url()).searchParams.get("at")).toBe(String(selectedTime));

      await page.keyboard.press("Shift+Tab");
      await expect(chart).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => chart.evaluate((element) => element.scrollLeft)).toBe(initialScroll + 100);
    });
    test("ordinary panning across the six-hour threshold preserves an unchanged ongoing row", async ({
      page,
      timelineFixture,
    }, info) => {
      const h = 3_600_000,
        boundary = Date.UTC(2026, 9, 26);
      await page.goto(`/?at=${boundary + 3 * h}`);
      await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
        "data-state",
        "ready",
      );
      const earlier = page.getByTestId(`event-${timelineFixture.eventIds[0]}`);
      const ongoing = page.getByTestId(`event-${timelineFixture.eventIds[1]}`);
      await expect(earlier).toHaveCount(1);
      await expect(ongoing).toBeVisible();
      const initialTop = await ongoing.evaluate((el) => el.style.top);
      expect(initialTop).toBe("102px");
      const chart = page.getByRole("region", { name: "Timeline chart" });
      await chart.evaluate((el) => {
        el.scrollLeft += 400;
      });
      // The previous-window-only record disappearing witnesses the real query/window transition.
      await expect(earlier).toHaveCount(0);
      await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
        "data-state",
        "ready",
      );
      await expect(ongoing).toBeVisible();
      await expect
        .poll(() => ongoing.evaluate((el) => el.style.top))
        .toBe(initialTop);
      await chart.evaluate((el) => {
        el.scrollLeft -= 400;
      });
      await expect(earlier).toHaveCount(1);
      await expect
        .poll(() => ongoing.evaluate((el) => el.style.top))
        .toBe(initialTop);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: info.outputPath("schedule-stable-row.png"),
        fullPage: true,
      });
      // Starting without the neighbor also preserves the established row when
      // panning back loads that earlier window for the first time.
      const updates = await bufferTimelineUpdates(page);
      await page.goto(`/?at=${boundary + 7 * h}`);
      await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
        "data-state",
        "ready",
      );
      await expect(earlier).toHaveCount(0);
      await expect
        .poll(() => ongoing.evaluate((el) => el.style.top))
        .toBe("8px");
      const geometry = () =>
        chart.evaluate((el) => {
          const { top, height } = el.getBoundingClientRect();
          return [top + window.scrollY, height];
        });
      const before = await geometry();
      const indicator = page.getByTestId("schedule-loading-indicator");
      updates.hold();
      try {
        await chart.evaluate((el) => {
          el.scrollLeft -= 400;
        });
        await expect.poll(updates.pending).toBeGreaterThan(0);
        await expect(indicator).toBeVisible();
        await expect(page.getByLabel("Schedule refresh")).toHaveText("Loading events");
        await expect(ongoing).toBeVisible();
        await expect(chart.locator("[data-loading-placeholder]")).toHaveCount(0);
        expect(await geometry()).toEqual(before);
        await page.locator("[data-home-schedule]").screenshot({ path: info.outputPath("schedule-partial-window.png") });
      } finally {
        updates.release();
      }
      await expect(earlier).toHaveCount(1);
      await expect(indicator).toHaveCount(0);
      expect(await geometry()).toEqual(before);
      await expect
        .poll(() => ongoing.evaluate((el) => el.style.top))
        .toBe("8px");
    });
  });
});
