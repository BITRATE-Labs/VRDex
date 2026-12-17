import { expect } from "@playwright/test";
import { test, loadCompleteSchedule } from "./home-timeline-fixture";

export function registerTimelineInspector() {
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
}
