import { expect } from "@playwright/test";
import {
  test,
  TIMELINE_NOW,
  HOME_DATA_TIMEOUT_MS,
  changeTimelineFixture,
  activateTimelineEventPreference,
  waitForScheduleReady,
} from "./home-timeline-fixture";
import { waitForPublicSearchHydration } from "./public-search-fixture";
import { saveInInspector, toggleAuroraFavorite } from "./home-timeline-actions";

export function registerTimelinePreferences() {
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
        ).toBeVisible({ timeout: HOME_DATA_TIMEOUT_MS });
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
      const expectedAnchor = TIMELINE_NOW - 3_600_000 + 1.2 * 3_600_000;
      const expectedScroll = await page
        .getByRole("region", { name: "Timeline chart" })
        .evaluate((element) => element.scrollLeft + 120);
      // Pan and depart in one browser task: no waits between user actions.
      const committedAnchor = await page.evaluate((departure) => {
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
        return new URL(location.href).searchParams.get("at");
      }, departure);
      await requested;
      try {
        // The departure must flush the pan synchronously, before the debounce fires.
        expect(committedAnchor).toBe(String(expectedAnchor));
        await page.clock.runFor(500);
        expect(new URL(page.url()).searchParams.get("at")).toBe(
          String(expectedAnchor),
        );
      } finally {
        release();
      }
      await page.waitForURL(
        departure === "submit"
          ? /\/search\?q=BASICBIT$/
          : new RegExp(destination + "$"),
        { waitUntil: "commit" },
      );
      await page.goBack();
      // Back may refetch the whole viewport. It must finish without clicking More.
      await waitForScheduleReady(page);
      expect(new URL(page.url()).searchParams.get("at")).toBe(
        String(expectedAnchor),
      );
      const chart = page.getByRole("region", { name: "Timeline chart" });
      await expect
        .poll(() => chart.evaluate((element) => element.scrollLeft))
        .toBe(expectedScroll);
    });
  }
}
