import { expect, type Page } from "@playwright/test";
import {
  test,
  TIMELINE_NOW,
  usableDiscovery,
  changeTimelineFixture,
  discoveryTransportFailure,
} from "./home-discovery-fixture";
import type { TimelineFixture } from "./home-timeline-fixture";

async function fillSchedule(page: Page, fixture: TimelineFixture, savedIndex: number) {
  await page.evaluate(({ eventIds, profileIds, savedIndex }) => {
    localStorage.setItem(
      "vrdex.timeline.preferences.v1",
      JSON.stringify({
        version: 1,
        plan: [
          { kind: "event", eventId: eventIds[savedIndex] },
          ...Array.from({ length: 199 }, (_, i) => ({
            kind: "event",
            eventId: `missing-${i}`,
          })),
        ],
        favoriteProfileIds: profileIds.slice(0, 2),
      }),
    );
  }, { ...fixture, savedIndex });
}

export function registerDiscoverySchedule() {
  test("a successful Schedule removal clears a panel capacity warning", async ({
    page,
    timelineFixture,
    isMobile,
  }, info) => {
    await fillSchedule(page, timelineFixture, 0);
    await page.goto(`/?at=${TIMELINE_NOW + 7 * 86400000 - 3600000}`);
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 20000 },
    );
    const discover = page.getByRole("region", {
      name: "Discover",
      exact: true,
    });
    await discover.scrollIntoViewIfNeeded();
    await discover
      .getByRole("link", { name: "Open Low Tide", exact: true })
      .click();
    const panel = page.getByLabel("Event details", { exact: true });
    await panel
      .getByRole("button", { name: "Interested: Low Tide", exact: true })
      .click();
    const warning = page.getByText("Limit reached", { exact: true });
    await expect(warning).toHaveCount(1);
    await expect(warning).toBeInViewport({ ratio: 1 });
    await expect(warning).toHaveCSS("position", "fixed");
    await expect(warning).toHaveCSS("pointer-events", "none");
    if (isMobile) {
      const warningBounds = await warning.boundingBox();
      const navigationBounds = await page
        .getByRole("navigation")
        .first()
        .boundingBox();
      expect(warningBounds).not.toBeNull();
      expect(navigationBounds).not.toBeNull();
      if (warningBounds && navigationBounds)
        expect(warningBounds.y).toBeGreaterThanOrEqual(
          navigationBounds.y + navigationBounds.height + 4,
        );
    }
    expect(
      await warning.evaluate((element) =>
        Number(getComputedStyle(element).zIndex),
      ),
    ).toBeGreaterThan(
      await panel.evaluate((element) =>
        Number(getComputedStyle(element).zIndex),
      ),
    );
    await page.screenshot({ path: info.outputPath("panel-limit.png") });
    await panel.getByRole("button", { name: "Close", exact: true }).focus();
    await panel
      .getByRole("button", { name: "Close", exact: true })
      .press("Enter");
    const remove = page
      .getByRole("region", { name: "My night", exact: true })
      .getByRole("button", { name: "Remove interest: ORBIT", exact: true });
    await remove.scrollIntoViewIfNeeded();
    await expect(warning).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: info.outputPath("schedule-shared-limit.png"),
    });
    await remove.click();
    await expect(page.getByText("Limit reached", { exact: true })).toHaveCount(
      0,
    );
  });
  test("a native Schedule add rejection stays in view and a discovery removal clears it", async ({
    page,
    timelineFixture,
    isMobile,
  }, info) => {
    await fillSchedule(page, timelineFixture, 1);
    // One initializer preserves the explicit scenario stored on this origin.
    await page.goto(`/?at=${TIMELINE_NOW + 7 * 24 * 3_600_000 - 3_600_000}`);
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      "ready",
      { timeout: 20000 },
    );
    const bar = page.getByTestId(`event-${timelineFixture.eventIds[0]}`);
    await expect(
      bar.getByRole("button", { name: "Open Aurora at ORBIT", exact: true }),
    ).toBeVisible();
    const schedule = page.getByRole("region", {
      name: "Schedule",
      exact: true,
    });
    const panel = page.getByLabel("Event details", { exact: true });
    const add = (isMobile ? panel : schedule).getByRole("button", {
      name: "Interested: ORBIT",
      exact: true,
    });
    const clickInterested = async () => {
      const header = bar.getByRole("button", { name: "Open ORBIT", exact: true });
      if (isMobile) {
        await header.tap();
        await add.tap();
      } else {
        await header.hover();
        await add.click();
      }
    };
    await clickInterested();
    const warning = page.getByText("Limit reached", { exact: true });
    await expect(warning).toHaveCount(1);
    await expect(warning).toBeInViewport({ ratio: 1 });
    await expect(add).toBeVisible();
    await page.screenshot({
      path: info.outputPath("native-schedule-limit.png"),
    });
    if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(warning).toHaveCount(1);
    const discover = page.getByRole("region", {
      name: "Discover",
      exact: true,
    });
    await discover
      .getByRole("button", {
        name: "Remove interest: Low Tide",
        exact: true,
      })
      .click();
    await expect(warning).toHaveCount(0);
    await clickInterested();
    if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(
      schedule
        .getByRole("button", {
          name: "Remove interest: ORBIT",
          exact: true,
        })
        .last(),
    ).toBeVisible();
    await expect(warning).toHaveCount(0);
  });
  test("Schedule and discovery replace one inspector and synchronize whole-event saves and favorites", async ({
    page,
    timelineFixture,
    isMobile,
  }) => {
    await page.goto(
      `/?at=${TIMELINE_NOW + 7 * 86400000 - 3600000}`,
    );
    const schedule = page.getByRole("region", {
      name: "Schedule",
      exact: true,
    });
    const openSchedule = async () => {
      const trigger = schedule.getByTestId(`event-${timelineFixture.eventIds[0]}`).getByRole("button", {
        name: "Open ORBIT",
        exact: true,
      });
      await trigger.focus();
      await trigger.press("Enter");
    };
    const panel = page.getByLabel("Event details", { exact: true });
    await openSchedule();
    await expect(
      panel.getByRole("heading", { name: "ORBIT", exact: true }),
    ).toBeVisible();
    if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).click();
    const discover = await usableDiscovery(page);
    await discover
      .getByRole("link", { name: "Open Low Tide", exact: true })
      .click();
    await expect(panel).toHaveCount(1);
    await expect(
      panel.getByRole("heading", { name: "Low Tide", exact: true }),
    ).toBeVisible();
    if (isMobile) await panel.getByRole("button", { name: "Close", exact: true }).click();
    await openSchedule();
    await expect(panel).toHaveCount(1);
    await expect(
      panel.getByRole("heading", { name: "ORBIT", exact: true }),
    ).toBeVisible();
    await panel
      .getByRole("button", { name: "Interested: ORBIT", exact: true })
      .click();
    await expect(
      discover.getByRole("button", {
        name: "Remove interest: ORBIT",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      panel.getByRole("button", {
        name: "Included with event: Aurora",
        exact: true,
      }),
    ).toBeDisabled();
    await panel
      .getByRole("button", { name: "Remove favorite: Aurora", exact: true })
      .click();
    await expect(
      discover.getByRole("link", { name: "Aurora", exact: true }),
    ).toHaveCount(0);
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await discover
      .getByRole("button", { name: "Remove favorite: Prism Collective", exact: true })
      .click();
    // Removing every affinity can legitimately move the card out of the sample.
    await openSchedule();
    await expect(
      panel.getByRole("button", {
        name: "Favorite: Prism Collective",
        exact: true,
      }),
    ).toBeVisible();
    await panel
      .getByRole("button", { name: "Favorite: Prism Collective", exact: true })
      .click();
    await expect(
      discover.getByRole("button", {
        name: "Remove favorite: Prism Collective",
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    const reloaded = await usableDiscovery(page);
    await expect(
      reloaded.getByRole("button", {
        name: "Remove interest: ORBIT",
        exact: true,
      }),
    ).toBeVisible();
    const stored = await page.evaluate(() =>
      JSON.parse(
        localStorage.getItem("vrdex.timeline.preferences.v1") ?? "null",
      ),
    );
    expect(stored.plan).toEqual([
      { kind: "event", eventId: timelineFixture.eventIds[0] },
    ]);
    expect(stored.favoriteProfileIds).toEqual([timelineFixture.profileIds[0]]);
    expect(Object.keys(stored).sort()).toEqual([
      "favoriteProfileIds",
      "plan",
      "version",
    ]);
  });
  test("native modified event links and club navigation preserve independent actions and Back state", async ({
    page,
    context,
  }, info) => {
    const discover = await usableDiscovery(page);
    const open = discover.getByRole("link", {
      name: "Open ORBIT",
      exact: true,
    });
    const popupPromise = context.waitForEvent("page");
    await open.click({ modifiers: ["Control"] });
    const popup = await popupPromise;
    await expect(popup).toHaveURL(/\/events\/playwright-timeline-/);
    await expect(
      popup.getByRole("heading", { name: "ORBIT", exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByLabel("Event details", { exact: true }),
    ).toHaveCount(0);
    await popup.close();
    await discover
      .getByRole("button", { name: "Interested: ORBIT", exact: true })
      .click();
    const club = discover
      .getByRole("group", { name: "Clubs", exact: true })
      .getByRole("link", { name: "Tidal Society", exact: true });
    const href = await club.getAttribute("href");
    await club.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(
      page.getByRole("heading", { name: "Tidal Society", exact: true }).first(),
    ).toBeVisible();
    await page.goBack();
    await usableDiscovery(page);
    await expect(
      discover.getByRole("button", {
        name: "Remove interest: ORBIT",
        exact: true,
      }),
    ).toBeVisible();
    await open.focus();
    await open.press("Enter");
    await expect(
      page.getByLabel("Event details", { exact: true }),
    ).toHaveCount(1);
    await page
      .getByRole("button", { name: "Close", exact: true })
      .press("Enter");
    await expect(open).toBeFocused();
    await expect(open.locator("..")).toHaveCSS("outline-width", "2px");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: info.outputPath("native-keyboard-focus.png"),
      fullPage: true,
    });
  });
  test("live public revocation removes ranked metadata and safely closes the selected event", async ({
    page,
    request,
    timelineFixture,
  }) => {
    const discover = await usableDiscovery(page);
    await discover
      .getByRole("link", { name: "Open ORBIT", exact: true })
      .click();
    const panel = page.getByLabel("Event details", { exact: true });
    await expect(
      panel.getByRole("heading", { name: "ORBIT", exact: true }),
    ).toBeVisible();
    await changeTimelineFixture(request, timelineFixture, 0, "hidden");
    await expect(
      discover.getByRole("link", { name: "Open ORBIT", exact: true }),
    ).toHaveCount(0);
    await expect(panel).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Discover", exact: true }),
    ).toBeFocused();
    await expect(
      discover.getByRole("link", { name: "Open Low Tide", exact: true }),
    ).toBeVisible();
    await page.reload();
    await usableDiscovery(page);
    await expect(
      discover.getByRole("link", { name: "Open ORBIT", exact: true }),
    ).toHaveCount(0);
  });
  test("live host suppression revokes both event and club cards, including a local favorite", async ({
    page,
    request,
    timelineFixture,
  }) => {
    const discover = await usableDiscovery(page);
    await discover
      .getByRole("link", { name: "Open ORBIT", exact: true })
      .click();
    await expect(
      page.getByLabel("Event details", { exact: true }),
    ).toBeVisible();
    await changeTimelineFixture(request, timelineFixture, 0, "suppress-host");
    await expect(
      discover.getByRole("link", { name: "Open ORBIT", exact: true }),
    ).toHaveCount(0);
    await expect(
      discover.getByRole("link", { name: "Prism Collective", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByLabel("Event details", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Discover", exact: true }),
    ).toBeFocused();
    await expect(
      discover.getByRole("link", { name: "Open Low Tide", exact: true }),
    ).toBeVisible();
  });
  test("suppression during a failed public refresh clears obsolete cards and Retry restores only eligible data", async ({
    page,
    request,
    timelineFixture,
  }, info) => {
    const transport = await discoveryTransportFailure(page);
    await page.reload();
    const discover = await usableDiscovery(page);
    await discover
      .getByRole("link", { name: "Open ORBIT", exact: true })
      .click();
    transport.setFailure(true);
    await changeTimelineFixture(request, timelineFixture, 0, "suppress-host");
    await expect(
      discover.getByText("Unavailable", { exact: false }),
    ).toBeVisible();
    await expect(discover.getByTestId("discovery-event-card")).toHaveCount(0);
    await expect(discover.getByTestId("discovery-club-card")).toHaveCount(0);
    const failureBounds = await discover.getByRole("status").boundingBox();
    const frameBounds = await discover.getByTestId("discovery-placeholder").first().boundingBox();
    expect(failureBounds).not.toBeNull(); expect(frameBounds).not.toBeNull();
    if (failureBounds && frameBounds) expect(failureBounds.y + failureBounds.height).toBeLessThanOrEqual(frameBounds.y);
    await expect(
      page.getByLabel("Event details", { exact: true }),
    ).toHaveCount(0);
    const search = page.getByRole("combobox", {
      name: "Search VRDex",
      exact: true,
    });
    await search.fill("Aurora");
    await expect(search).toHaveValue("Aurora");
    await page.getByRole("button", { name: "Later", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Now", exact: true }),
    ).toBeVisible();
    await discover.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("failed-public-refresh.png"),
    });
    transport.setFailure(false);
    await discover.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(
      discover.getByRole("link", { name: "Open Low Tide", exact: true }),
    ).toBeVisible();
    await expect(
      discover.getByRole("link", { name: "Open ORBIT", exact: true }),
    ).toHaveCount(0);
    await expect(
      discover.getByRole("link", { name: "Prism Collective", exact: true }),
    ).toHaveCount(0);
  });
  test("Browse and GET search remain native with JavaScript disabled", async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      baseURL,
    });
    try {
      const page = await context.newPage();
      await page.goto("/");
      const browse = page
        .getByRole("region", { name: "Discover", exact: true })
        .getByRole("link", { name: "Browse", exact: true });
      await expect(browse).toHaveAttribute("href", "/discovery");
      await browse.click();
      await expect(page).toHaveURL(/\/discovery$/);
      await page.goto("/");
      await page
        .getByRole("combobox", { name: "Search VRDex", exact: true })
        .fill("Aurora");
      await page
        .getByRole("button", { name: "Search VRDex", exact: true })
        .click();
      await expect(page).toHaveURL(/\/search\?q=Aurora$/);
    } finally {
      await context.close();
    }
  });
  test("fractional-offset event times agree with the shared inspector", async ({
    page,
  }) => {
    await page.goto("/?tz=Asia%2FKathmandu");
    const discover = await usableDiscovery(page);
    const orbit = discover.getByTestId("discovery-event-card").filter({
      has: page.getByRole("link", { name: "Open ORBIT", exact: true }),
    });
    await expect(orbit).toContainText("2:45 AM");
    await orbit.getByRole("link", { name: "Open ORBIT", exact: true }).click();
    await expect(
      page.getByLabel("Event details", { exact: true }),
    ).toContainText("2:45 AM");
  });
}
