import { expect } from "@playwright/test";
import { test, changeTimelineFixture, loadCompleteSchedule } from "./home-timeline-fixture";
import { bufferTimelineUpdates, interceptTimelineQueries, record } from "./home-timeline-transport";

export function registerTimelineRoster() {
  test.describe("dense detail roster", () => {
    test.use({ timelineScenario: "detail" });
    test("selected-read transport failure offers independent Retry without dropping usable lineup", async ({
      page,
      timelineFixture,
    }, info) => {
      const failures = new Map<number, "selected" | "continuation">();
      let failSelected = true,
        selectedRequests = 0,
        detailRequests = 0;
      function observeQuery(modification: unknown) {
        if (
          !record(modification) ||
          modification.type !== "Add" ||
          typeof modification.queryId !== "number" ||
          !Array.isArray(modification.args)
        )
          return;
        const args: unknown = modification.args[0];
        if (!record(args)) return;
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

      await interceptTimelineQueries(page, () => ({
        observeQuery,
        failureFor(queryId) {
          const failure = failures.get(queryId);
          if (!failure) return;
          if (failure === "selected") failSelected = false;
          return "Injected transport failure";
        },
      }));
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
      await expect(
        panel.getByRole("heading", { name: "Lineup", exact: true }),
      ).toBeInViewport({ ratio: 0.99 });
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
}
