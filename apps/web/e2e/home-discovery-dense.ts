import { expect } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import { loadCompleteSchedule } from "./home-timeline-fixture";
import {
  test,
  TIMELINE_NOW,
  initializeDiscovery,
  usableDiscovery,
  observeDiscoveryQueries,
  changeTimelineFixture,
} from "./home-discovery-fixture";

export function registerDenseDiscovery() {
  test.describe("dense Home discovery @flow @fixture", () => {
    test.use({ timelineScenario: "discovery-dense" });
    test("bounded public queries reach distant matches while search and Schedule stay usable; unmount releases watchers", async ({
      page,
      timelineFixture,
    }, info) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.clock.setFixedTime(TIMELINE_NOW);
      await initializeDiscovery(page, timelineFixture);
      const queries = observeDiscoveryQueries(page);
      await page.goto("/");
      await loadCompleteSchedule(page);
      const activation = performance.now();
      const discover = await usableDiscovery(page);
      const usableAt = performance.now();
      await expect(
        discover.getByRole("link", {
          name: "Open Distant Horizons",
          exact: true,
        }),
      ).toBeVisible();
      await expect(discover).toContainText("Deep journeys");
      await expect(discover).not.toContainText("SECRET");
      await expect(discover.getByTestId("discovery-event-card")).toHaveCount(2);
      await expect(discover.getByTestId("discovery-club-card")).toHaveCount(2);
      const first = queries.result();
      expect(first.maximumPending).toBeLessThanOrEqual(3);
      expect(first.totalAdditions).toBeLessThanOrEqual(62);
      expect(first.pending).toBe(0);
      await page
        .getByRole("combobox", { name: "Search VRDex", exact: true })
        .fill("Aurora");
      await expect(
        page.getByRole("combobox", { name: "Search VRDex", exact: true }),
      ).toHaveValue("Aurora");
      await page.getByRole("button", { name: "Later", exact: true }).click();
      await expect(
        page.getByRole("region", { name: "Timeline chart", exact: true }),
      ).toBeVisible();
      await discover.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: info.outputPath("dense-discovery.png"),
        fullPage: true,
      });
      await discover
        .getByRole("link", { name: "Browse", exact: true })
        .first()
        .click();
      await expect(page).toHaveURL(/\/discovery$/);
      await expect.poll(() => queries.result().active).toBe(0);
      await page.goBack();
      await usableDiscovery(page);
      expect(queries.result().maximumPending).toBeLessThanOrEqual(3);
      await info.attach("discovery-query-metrics.json", {
        body: JSON.stringify(
          {
            project: info.project.name,
            fixtureEvents: 246,
            viewportToUsableMs: usableAt - activation,
            firstQueryToUsableMs:
              first.firstAddedAt === undefined
                ? null
                : usableAt - first.firstAddedAt,
            initial: first,
            afterUnmountAndBack: queries.result(),
          },
          null,
          2,
        ),
        contentType: "application/json",
      });
    });
    test("minute expiry refills inspected alternatives without discovery reads or closing the inspector", async ({
      page,
      timelineFixture,
    }, info) => {
      // Existing owned fixture: ORBIT starts seven days after the fixture anchor.
      const beforeStart = TIMELINE_NOW - 30 * 60000 + 7 * 86400000 - 30000;
      await page.clock.install({ time: beforeStart });
      await page.emulateMedia({ colorScheme: "dark" });
      await initializeDiscovery(page, timelineFixture);
      const queries = observeDiscoveryQueries(page);
      await page.goto("/");
      const discover = await usableDiscovery(page);
      const orbit = discover.getByRole("link", { name: "Open ORBIT", exact: true });
      await expect(orbit).toBeVisible();
      await expect(discover.getByRole("link", { name: "Open Distant Horizons", exact: true })).toBeVisible();
      await orbit.click();
      const panel = page.getByLabel("Event details", { exact: true });
      await expect(panel.getByRole("heading", { name: "ORBIT", exact: true })).toBeVisible();
      const before = queries.result();
      expect(before.pending).toBe(0);
      await page.clock.fastForward(60000);
      await expect(orbit).toHaveCount(0);
      await expect(discover.getByTestId("discovery-event-card")).toHaveCount(2);
      // Fallback may prefer another public host over Low Tide's shared host.
      await expect(discover.getByRole("link", { name: "Open Distant Horizons", exact: true })).toBeVisible();
      await expect(discover.getByText("No events", { exact: true })).toHaveCount(0);
      await expect(panel.getByRole("heading", { name: "ORBIT", exact: true })).toBeVisible();
      const after = queries.result();
      for (const method of ["listEvents", "listClubs", "eventSignals", "profileSignals"]) expect(after.counts[`homeDiscovery:${method}`]).toBe(before.counts[`homeDiscovery:${method}`]);
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Discover", exact: true })).toBeFocused();
      await info.attach("discovery-expiry-metrics.json", {
        body: JSON.stringify({ project: info.project.name, before, after }, null, 2),
        contentType: "application/json",
      });
    });

    test("focusedCardSurvivesOrdinaryRerank until blur after another tab updates favorites", async ({ page, context, timelineFixture }, info) => {
      await page.clock.setFixedTime(TIMELINE_NOW);
      await initializeDiscovery(page, timelineFixture);
      const queries = observeDiscoveryQueries(page);
      await page.goto("/");
      const discover = await usableDiscovery(page);
      // The card title is the keyboard stop. The poster only adds a pointer target.
      const open = discover.getByRole("link", { name: "Distant Horizons", exact: true });
      const other = await context.newPage();
      await other.goto("/search");
      await page.bringToFront();
      await loadCompleteSchedule(page);
      await open.focus();
      const beforeBounds = await open.boundingBox();
      const beforeScroll = await page.evaluate(() => window.scrollY);
      const before = queries.result();
      await other.evaluate(id => {
        const preferences = JSON.parse(localStorage.getItem("vrdex.timeline.preferences.v1")!);
        preferences.favoriteProfileIds.push(id);
        localStorage.setItem("vrdex.timeline.preferences.v1", JSON.stringify(preferences));
      }, timelineFixture.profileIds[7]);
      await expect.poll(() => queries.result().counts["homeDiscovery:profileSignals"] ?? 0).toBeGreaterThan(before.counts["homeDiscovery:profileSignals"] ?? 0);
      await expect.poll(() => queries.result().pending).toBe(0);
      await expect(open).toBeFocused();
      expect(await open.boundingBox()).toEqual(beforeBounds);
      expect(await page.evaluate(() => window.scrollY)).toBe(beforeScroll);
      const after = queries.result();
      for (const method of ["listEvents", "listClubs", "eventSignals"]) expect(after.counts[`homeDiscovery:${method}`]).toBe(before.counts[`homeDiscovery:${method}`]);
      await discover.getByRole("link", { name: "Browse", exact: true }).first().focus();
      await expect(open).toHaveCount(0);
      await expect(discover.getByRole("link", { name: "Open Low Tide", exact: true })).toBeVisible();
      await info.attach("focused-rerank.json", { body: JSON.stringify({ beforeBounds, beforeScroll, before, after }, null, 2), contentType: "application/json" });
      await other.close();
    });

    test("warmFavoriteUpdateKeepsInspectorAndReadingPosition", async ({
      page,
      timelineFixture,
    }, info) => {
      await page.clock.setFixedTime(TIMELINE_NOW);
      await page.emulateMedia({ colorScheme: "dark" });
      await initializeDiscovery(page, timelineFixture);
      const queries = observeDiscoveryQueries(page);
      await page.goto("/");
      const discover = await usableDiscovery(page);
      const open = discover.getByRole("link", {
        name: "Open Distant Horizons",
        exact: true,
      });
      await loadCompleteSchedule(page);
      await open.click();
      const panel = page.getByLabel("Event details", { exact: true });
      await expect(
        panel.getByRole("heading", { name: "Distant Horizons", exact: true }),
      ).toBeVisible();
      const beforeFavorite = queries.result();
      const beforeScrollY = await page.evaluate(() => scrollY);
      const beforePanel = await panel.boundingBox();
      const favoriteStart = performance.now();
      await panel
        .getByRole("button", {
          name: "Favorite: An Exceptionally Long Public Performer Name",
          exact: true,
        })
        .click();
      await expect(open).toHaveCount(0);
      await expect(
        discover.getByRole("link", { name: "Open Low Tide", exact: true }),
      ).toBeVisible();
      await expect(panel.getByText("Loading events", { exact: true })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("detail-short-content.png") });
      const afterFavorite = queries.result();
      expect(await page.evaluate(() => scrollY)).toBe(beforeScrollY);
      expect(await panel.boundingBox()).toEqual(beforePanel);
      for (const method of ["listEvents", "listClubs", "eventSignals"]) expect(afterFavorite.counts[`homeDiscovery:${method}`]).toBe(beforeFavorite.counts[`homeDiscovery:${method}`]);
      expect(afterFavorite.maximumActive).toBeLessThanOrEqual(42);
      await info.attach("discovery-favorite-rebuild-metrics.json", {
        body: JSON.stringify(
          {
            project: info.project.name,
            rerankMs: performance.now() - favoriteStart,
            additionalQueries:
              afterFavorite.totalAdditions - beforeFavorite.totalAdditions,
            initial: beforeFavorite,
            afterFavorite,
          },
          null,
          2,
        ),
        contentType: "application/json",
      });
      await expect(panel).toHaveCount(1);
      await expect(
        panel.getByRole("heading", { name: "Distant Horizons", exact: true }),
      ).toBeVisible();
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "Discover", exact: true }),
      ).toBeFocused();
      await page.screenshot({
        path: info.outputPath("reranked-discovery-focus.png"),
        fullPage: true,
      });
    });

    test("shared-load benchmark keeps discovery, search, toolbar and inspector interactive during dense Schedule hydration", async ({
      page,
      timelineFixture,
    }, info) => {
      test.setTimeout(60000);
      await page.clock.setFixedTime(TIMELINE_NOW);
      await page.emulateMedia({ colorScheme: "dark" });
      await initializeDiscovery(page, timelineFixture);
      const queries = observeDiscoveryQueries(page);
      const navigation = performance.now();
      await page.goto(`/?at=${TIMELINE_NOW + 5 * 86400000 - 3600000}`);
      const activation = performance.now();
      const discover = await usableDiscovery(page);
      const usableAt = performance.now();
      const state = page.getByLabel("Schedule data state");
      const stateAtCards = await state.getAttribute("data-state");
      const input = page.getByRole("combobox", {
        name: "Search VRDex",
        exact: true,
      });
      const searchStart = performance.now();
      await input.fill("Aurora");
      await expect(input).toHaveValue("Aurora");
      const searchMs = performance.now() - searchStart;
      // Close search suggestions before using the consolidated toolbar beneath them.
      await input.press("Escape");
      const toolbarStart = performance.now();
      await page.getByRole("button", { name: "Later", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Now", exact: true }),
      ).toBeVisible();
      const toolbarMs = performance.now() - toolbarStart;
      const panelStart = performance.now();
      await discover
        .getByRole("link", { name: "Open Distant Horizons", exact: true })
        .click();
      const panel = page.getByLabel("Event details", { exact: true });
      await expect(
        panel.getByRole("heading", { name: "Distant Horizons", exact: true }),
      ).toBeVisible();
      const panelMs = performance.now() - panelStart;
      await page.screenshot({
        path: info.outputPath("shared-load-inspector.png"),
      });
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      const remainingBudget = Math.max(
        1,
        25000 - (performance.now() - navigation),
      );
      let settledAt: number | null = null;
      try {
        await page.waitForFunction(
          () =>
            ["ready", "partial", "error"].includes(
              document
                .querySelector('[aria-label="Schedule data state"]')
                ?.getAttribute("data-state") ?? "",
            ),
          undefined,
          { timeout: remainingBudget },
        );
        settledAt = performance.now();
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError")
          throw error;
      }
      const metrics = {
        project: info.project.name,
        fixtureEvents: 246,
        scheduleNearEvents: 240,
        viewportToUsableMs: usableAt - activation,
        firstQueryToUsableMs:
          queries.result().firstAddedAt === undefined
            ? null
            : usableAt - queries.result().firstAddedAt!,
        scheduleStateAtUsableCards: stateAtCards,
        scheduleObservedState: await state.getAttribute("data-state"),
        scheduleSettledAfterNavigationMs:
          settledAt === null ? null : settledAt - navigation,
        observedAfterNavigationMs: performance.now() - navigation,
        searchMs,
        toolbarMs,
        panelMs,
        discovery: queries.result(),
      };
      expect(metrics.discovery.maximumPending).toBeLessThanOrEqual(3);
      await info.attach("discovery-shared-load-metrics.json", {
        body: JSON.stringify(metrics, null, 2),
        contentType: "application/json",
      });
    });
  });


  test.describe("outside-sample focused discovery club @flow @fixture", () => {
    test.use({ timelineScenario: "discovery-clubs" });
    for (const revoke of [false, true]) test(`outside-sample club ${revoke ? "revocation clears a focused pin" : "unfavorite retains one existing watch until blur"}`, async ({ page, request, timelineFixture }, info) => {
      await page.clock.setFixedTime(TIMELINE_NOW);
      await initializeDiscovery(page, timelineFixture, [timelineFixture.profileIds[0]]);
      const native = new ConvexHttpClient(process.env.PLAYWRIGHT_CONVEX_URL ?? "http://127.0.0.1:3210");
      const samples = await Promise.all((["asc", "desc"] as const).map(direction => native.query(api.homeDiscovery.listClubs, { direction })));
      for (const sample of samples) { expect(sample.items).toHaveLength(12); expect(sample.items.map(club => club.id)).not.toContain(timelineFixture.profileIds[0]); }
      const queries = observeDiscoveryQueries(page);
      await page.goto("/");
      const discover = await usableDiscovery(page);
      const card = discover.getByTestId("discovery-club-card").filter({ has: page.getByRole("link", { name: "Prism Collective", exact: true }) });
      const button = card.getByRole("button");
      await button.scrollIntoViewIfNeeded(); await button.focus();
      await expect.poll(() => queries.result().pending).toBe(0);
      const before = queries.result();
      const beforeBounds = await card.boundingBox(), beforeScroll = await page.evaluate(() => window.scrollY);
      await button.click();
      await expect(button).toHaveAttribute("aria-pressed", "false");
      // The selected-card membership query ends; the original favorite-profile
      // source stays live, with no replacement query for the focus pin.
      await expect.poll(() => queries.result().active).toBe(before.active - 1);
      const retained = queries.result();
      await expect(button).toBeFocused();
      expect(await card.boundingBox()).toEqual(beforeBounds);
      expect(await page.evaluate(() => window.scrollY)).toBe(beforeScroll);
      expect(retained.totalAdditions).toBe(before.totalAdditions);
      expect(retained.counts["homeDiscovery:profileSignals"]).toBe(1);
      await page.screenshot({ path: info.outputPath("outside-sample-retained.png"), fullPage: true });
      if (revoke) {
        await changeTimelineFixture(request, timelineFixture, 0, "suppress-host");
        await expect(card).toHaveCount(0);
        await expect(discover.getByRole("link", { name: "Open ORBIT", exact: true })).toHaveCount(0);
      } else {
        await discover.getByRole("link", { name: "Browse", exact: true }).first().focus();
        await expect(card).toHaveCount(0);
        await expect.poll(() => queries.result().active).toBe(retained.active - 1);
        expect(queries.result().totalAdditions).toBe(before.totalAdditions);
      }
      await info.attach("outside-sample-pin.json", { body: JSON.stringify({ sampleSizes: samples.map(sample => sample.items.length), excludedFavorite: true, beforeBounds, beforeScroll, before, retained, after: queries.result(), revoke }, null, 2), contentType: "application/json" });
    });
  });
}
