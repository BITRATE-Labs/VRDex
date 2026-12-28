import { expect } from "@playwright/test";
import { test, changeTimelineFixture, activateTimelineEventPreference } from "./home-timeline-fixture";
import { waitForPublicSearchHydration } from "./public-search-fixture";
import { saveInInspector } from "./home-timeline-actions";

export function registerTimelineNavigation() {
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
}
