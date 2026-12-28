import { expect } from "@playwright/test";
import {
  test,
  TIMELINE_NOW,
  loadCompleteSchedule,
  activateTimelineEventPreference,
} from "./home-timeline-fixture";
import { saveInInspector } from "./home-timeline-actions";
import { bufferTimelineUpdates } from "./home-timeline-transport";
import { registerTimelinePreferences } from "./home-timeline-preferences";
import { registerTimelineInspector } from "./home-timeline-inspector";
import { registerTimelineNavigation } from "./home-timeline-navigation";
import { registerTimelineRoster } from "./home-timeline-roster";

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
  registerTimelinePreferences();
  registerTimelineInspector();
  registerTimelineNavigation();
  registerTimelineRoster();
});
