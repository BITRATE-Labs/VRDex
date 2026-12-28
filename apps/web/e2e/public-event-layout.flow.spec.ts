import { expect, test, type Locator, type Page } from "@playwright/test";
import { activateSectionLink, expectReturnToRow } from "./section-navigation";

const path = "/playwright-afterglow-social/events/";
const listedSlug = "playwright-afterglow-harbor-sessions";
const guestListedSlug = `${listedSlug}-guest`;
const watchSlug = "playwright-afterglow-watch-room";
const guestWatchSlug = `${watchSlug}-guest`;
const sparseSlug = "playwright-date-only-sparse-guest";
const posterlessSlug = "playwright-watch-without-poster-guest";
const watchTime = new Date("2025-01-01T12:00:00Z");

async function renderedTextLines(text: Locator) {
  return text.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const rowOffsets = new Map<number, [number, number]>();
    let offset = 0;

    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      for (let index = 0; index < text.data.length; index++) {
        if (!text.data[index].trim()) continue;
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        const row = Math.round(range.getBoundingClientRect().top);
        const previous = rowOffsets.get(row);
        rowOffsets.set(row, [previous?.[0] ?? offset + index, offset + index + 1]);
      }
      offset += text.data.length;
    }

    return [...rowOffsets.values()].map(([start, end]) =>
      element.textContent?.slice(start, end),
    );
  });
}

test.skip(Boolean(process.env.PLAYWRIGHT_BASE_URL), "Public event layout fixtures run locally.");

test("keyboard Back resumes the event shortcut tab order @flow @fixture", async ({ page }) => {
  await page.clock.setFixedTime(watchTime);
  await page.goto(path + guestWatchSlug, { waitUntil: "networkidle" });
  const origin = page.url();
  const main = page.getByRole("main");
  const lineup = main.getByRole("link", { name: "Lineup", exact: true });
  const watch = main.getByRole("link", { name: "Watch", exact: true });
  const media = main.getByRole("link", { name: "Media links", exact: true });
  const calendar = main.getByRole("link", { name: "Add to calendar", exact: true });
  const report = main.getByRole("button", { name: "Report event", exact: true });
  const expectFocusOutline = async (control: Locator) => {
    await expect(control).toBeFocused();
    await expect(control).toHaveCSS("outline-style", "solid");
    await expect(control).toHaveCSS("outline-width", "2px");
    await expect(control).toHaveCSS("outline-offset", "2px");
  };
  const initialHistoryLength = await page.evaluate(() => history.length);

  await lineup.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(origin + "#event-lineup");
  await expect(page.locator("#event-lineup")).toBeFocused();
  expect(await page.evaluate(() => history.length)).toBe(initialHistoryLength + 1);
  await page.keyboard.press("Tab");
  await expect(watch).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(origin + "#event-watch");
  await expect(main.getByRole("region", { name: "Watch", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(main.getByRole("button", { name: /^Play / })).toBeFocused();
  await expect(main.locator("video, iframe")).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(origin + "#event-lineup");
  await expectFocusOutline(watch);
  await page.keyboard.press("Tab");
  await expect(main.getByRole("link", { name: "DJ Aurora", exact: true })).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(origin);
  await expect(lineup).toBeFocused();
  await page.keyboard.press("Tab");
  await expectFocusOutline(calendar);

  await media.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(origin + "#event-links");
  await expect(page.locator("#event-links")).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(origin);
  await expectFocusOutline(media);
  await page.keyboard.press("Tab");
  await expectFocusOutline(report);

  await page.goForward();
  await expect(page).toHaveURL(origin + "#event-links");
  await page.goBack();
  await expect(media).toBeFocused();
});

test("keyboard Back from an event venue restores the exact World link @flow @fixture", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(path + listedSlug, { waitUntil: "networkidle" });
  const eventUrl = page.url();
  const main = page.getByRole("main");
  const venue = main.getByRole("link", { name: "Neon Harbor World", exact: true });
  const reference = main.getByRole("link", { name: /Afterglow event listing · Reference link/ });
  await venue.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 110));
  await venue.focus();
  const departureY = await page.evaluate(() => window.scrollY);

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/playwright-neon-harbor$/);
  await expect(main.getByRole("heading", { name: "Neon Harbor", exact: true, level: 1 })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(eventUrl);
  await expect(venue).toBeFocused();
  await expect.poll(() => venue.evaluate((link) => link.matches(":focus-visible"))).toBe(true);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(departureY);

  await page.keyboard.press("Tab");
  await expect(reference).toBeFocused();
});

test("Back from a linked performer restores the Event lineup row @flow @fixture", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: 390, height: 750 });
  await page.clock.setFixedTime(watchTime);
  const performerPage = page.getByRole("heading", { name: "DJ Aurora", exact: true, level: 1 });
  const shortcut = page.getByRole("link", { name: "Lineup", exact: true });
  const heading = page.getByRole("heading", { name: "Lineup", exact: true });
  const performer = page.getByRole("link", { name: "DJ Aurora", exact: true });
  const row = performer.locator("xpath=ancestor::li");
  for (const [keyboard, slug, title] of [
    [false, guestListedSlug, "Afterglow Harbor Sessions"],
    [true, guestWatchSlug, "Afterglow Watch Room"],
  ] as const) {
    const event = page.getByRole("heading", { name: title, exact: true, level: 1 });
    const lineupUrl = (url: URL) => url.pathname === path + slug && url.hash === "#event-lineup";
    await page.goto(path + slug, { waitUntil: "networkidle" });
    await activateSectionLink(shortcut, keyboard, isMobile);
    await expect(page).toHaveURL(lineupUrl);
    if (keyboard) await expect(heading).toBeFocused();

    await performer.evaluate((link) =>
      link.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    const departureTop = await row.evaluate((element) => element.getBoundingClientRect().top);
    await activateSectionLink(performer, keyboard, isMobile);
    await expect(performerPage).toBeVisible();

    await expectReturnToRow(page, {
      url: lineupUrl,
      source: event,
      destination: performerPage,
      link: performer,
      row,
      departureTop,
      keyboard,
    });
  }
});

async function followWatchShortcut(
  page: Page,
  width: number,
  headerBottom: number,
  links: { main: Locator; watch: Locator; shortcut: Locator; heading: Locator },
) {
  const { main, watch, shortcut, heading } = links;
  await expect(watch).toHaveAttribute("href", "#event-watch");
  await expect(watch).toBeFocused();
  await expect(watch).toBeInViewport({ ratio: 1 });
  if (width === 320) {
    const target = await watch.boundingBox();
    expect(target?.width).toBeGreaterThanOrEqual(44);
    expect(target?.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#event-watch$/);
  await expect(main.getByRole("region", { name: "Watch", exact: true })).toBeFocused();
  const play = main.getByRole("button", { name: /^Play / });
  const playControl = play.locator("[data-watch-play-control]");
  await expect(playControl).toBeInViewport({ ratio: 1 });
  expect((await playControl.boundingBox())?.y).toBeGreaterThanOrEqual(headerBottom);
  await page.keyboard.press("Tab");
  await expect(play).toBeFocused();
  await expect(main.locator("video, iframe")).toHaveCount(0);

  await shortcut.focus();
  await page.keyboard.press("Enter");
  await expect(heading).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(watch).toBeFocused();
  await page.keyboard.press("Tab");
}
async function expectPublishedLineup(page: Page, width: number, slug: string) {
  await page.goto(path + slug);
  const main = page.getByRole("main");
  const shortcut = main.getByRole("link", { name: "Lineup", exact: true });
  const heading = main.getByRole("heading", { name: "Lineup", exact: true });
  const lineup = heading.locator("xpath=ancestor::section[1]");
  const firstPerformer = lineup.getByRole("link", { name: "DJ Aurora", exact: true });
  const watch = lineup.getByRole("link", { name: "Watch", exact: true });

  if (slug === guestWatchSlug) await expect(watch).toBeVisible();
  else await expect(watch).toHaveCount(0);

  await expect(shortcut).toHaveAttribute("href", "#event-lineup");
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  await shortcut.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#event-lineup$/);
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport({ ratio: 1 });

  const [headingBox, headerBox] = await Promise.all([
    heading.boundingBox(),
    page.getByRole("banner").boundingBox(),
  ]);
  if (!headingBox || !headerBox) throw new Error("Missing event header or lineup");
  expect(headingBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);

  await page.keyboard.press("Tab");
  if (slug === guestWatchSlug)
    await followWatchShortcut(page, width, headerBox.y + headerBox.height, {
      main,
      watch,
      shortcut,
      heading,
    });
  await expect(firstPerformer).toBeFocused();
  await expect(firstPerformer).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(firstPerformer).toHaveAccessibleDescription(/^House .+ - .+$/);
  await expect(lineup.getByText("DJ Lumen", { exact: true })).toBeVisible();
  await expect(lineup.getByRole("link", { name: "DJ Lumen" })).toHaveCount(0);
  if (width === 320) {
    const row = await firstPerformer.boundingBox();
    if (!row) throw new Error("Missing lineup profile link");
    expect(row.width).toBeGreaterThanOrEqual(44);
    expect(row.height).toBeGreaterThanOrEqual(44);
    await firstPerformer.click({ position: { x: 14, y: row.height / 2 } });
    await expect(page).toHaveURL(/\/playwright-dj-aurora$/);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
}
test("published lineups are directly reachable from the event hero @flow @fixture", async ({
  page,
}) => {
  await page.clock.setFixedTime(watchTime);

  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: width === 320 ? 740 : 900 });
    for (const slug of [listedSlug, guestWatchSlug]) {
      await expectPublishedLineup(page, width, slug);
    }
  }
});

test("listed events order visitor links on mobile and group context beside the poster on desktop @flow @fixture", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(path + guestListedSlug);

  const main = page.getByRole("main");
  const world = main.getByRole("link", { name: "Neon Harbor World", exact: true });
  const reference = main.getByRole("link", { name: "example.invalid Afterglow event listing · Reference link", exact: true });
  const poster = main.getByRole("link", { name: "Afterglow Harbor Sessions poster", exact: true });
  const host = main.getByRole("link", { name: "Afterglow Social Host", exact: true });
  await expect(world).toHaveAttribute("href", "/playwright-neon-harbor");
  await expect(reference).toHaveAttribute("href", "https://example.invalid/events/afterglow-harbor-sessions");
  await expect(reference).toHaveAttribute("target", "_blank");
  expect(await renderedTextLines(reference.getByText("example.invalid", { exact: true }))).toEqual(["example.invalid"]);

  for (const link of [world, reference, host]) {
    await expect(link).toBeInViewport({ ratio: 1 });
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  const [worldBox, referenceBox, hostBox, posterBox] = await Promise.all([world.boundingBox(), reference.boundingBox(), host.boundingBox(), poster.boundingBox()]);
  if (!worldBox || !referenceBox || !hostBox || !posterBox) throw new Error("Missing listed event layout");
  expect(Math.abs(worldBox.y - referenceBox.y)).toBeLessThanOrEqual(1);
  expect(referenceBox.y + referenceBox.height).toBeLessThan(hostBox.y);
  expect(hostBox.y + hostBox.height).toBeLessThanOrEqual(posterBox.y);

  await world.focus();
  await page.keyboard.press("Tab");
  await expect(reference).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(host).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(poster).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await poster.locator("img").evaluate((image: HTMLImageElement) => image.decode());

  const lineup = main.getByRole("heading", { name: "Lineup", exact: true });
  const [desktopPoster, desktopReference, desktopHost, desktopLineup] = await Promise.all([
    poster.boundingBox(),
    reference.boundingBox(),
    host.boundingBox(),
    lineup.boundingBox(),
  ]);
  if (!desktopPoster || !desktopReference || !desktopHost || !desktopLineup) {
    throw new Error("Missing desktop listed event layout");
  }
  for (const box of [desktopReference, desktopHost, desktopLineup]) {
    expect(box.x).toBeGreaterThan(desktopPoster.x + desktopPoster.width);
  }
  expect(Math.abs(desktopReference.y - desktopPoster.y)).toBeLessThanOrEqual(2);
  expect(desktopReference.y + desktopReference.height).toBeLessThan(desktopHost.y);
  expect(desktopHost.y + desktopHost.height).toBeLessThan(desktopLineup.y);
  expect(desktopLineup.y).toBeLessThan(desktopPoster.y + desktopPoster.height);

  await reference.focus();
  await page.keyboard.press("Tab");
  await expect(poster).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(host).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(lineup.locator("xpath=ancestor::section[1]").getByRole("link").first()).toBeFocused();
});

test.describe("public event across the viewer's midnight", () => {
  test.use({ timezoneId: "America/Indianapolis" });

  test("schedule only shortens secondary times on the same local date @flow @fixture", async ({ page }) => {
    await page.goto(path + guestListedSlug);
    const main = page.getByRole("main");
    const actions = main.getByRole("navigation", { name: "Event actions" });
    await expect(actions.getByRole("link", { name: "Add to calendar" })).toBeVisible();
    await expect(actions.getByRole("button", { name: "Report event" })).toBeVisible();
    await expect(actions.getByRole("link", { name: "Host view" })).toHaveCount(0);
    await expect(main.getByRole("button", { name: /^Play / })).toHaveCount(0);

    const schedule = main.locator("section").first();
    await expect(schedule.locator('time[datetime="2026-06-15T02:00:00.000Z"]')).toHaveText("Jun 14, 2026, 10:00 PM EDT");
    const doors = schedule.locator('time[datetime="2026-06-15T01:30:00.000Z"]');
    const end = schedule.locator('time[datetime="2026-06-15T05:00:00.000Z"]');

    await expect(doors.locator('[aria-hidden="true"]')).toHaveText("9:30 PM");
    await expect(doors.locator(".sr-only")).toHaveText("Jun 14, 9:30 PM EDT");
    await expect(end).toHaveText("Jun 15, 1:00 AM EDT");
  });
});

async function expectScheduleTimes(main: Locator, time: Locator, slug: string, timezoneId: string) {
  const expectedZone = timezoneId === "UTC" ? "UTC" : "PST";
  await expect(time).toHaveText(
    slug === sparseSlug
      ? "Jul 4, 2026 · Time TBA"
      : timezoneId === "UTC"
        ? "Jan 1, 2025, 12:00 PM UTC"
        : "Jan 1, 2025, 4:00 AM PST",
  );
  if (slug !== sparseSlug) {
    const schedule = main.locator("section").first();
    const doors = schedule.locator('time[datetime="2025-01-01T11:30:00.000Z"]');
    const end = schedule.locator('time[datetime="2025-01-01T15:00:00.000Z"]');
    await expect(doors).toHaveAttribute("title", new RegExp(expectedZone));
    await expect(doors.locator('[aria-hidden="true"]')).toHaveText(
      timezoneId === "UTC" ? "11:30 AM" : "3:30 AM",
    );
    await expect(end.locator('[aria-hidden="true"]')).toHaveText(
      timezoneId === "UTC" ? "3:00 PM" : "7:00 AM",
    );
    await expect(end.locator(".sr-only")).toContainText(expectedZone);
  }
}
async function expectResponsiveActions(page: Page, actions: Locator, time: Locator) {
  for (const width of [320, 360, 412, 640, 768]) {
    await page.setViewportSize({ width, height: 720 });
    const actionLayout = await actions.evaluate((nav) => {
      const container = nav.getBoundingClientRect();
      const buttons = [...nav.querySelectorAll("a, button")].map((button) =>
        button.getBoundingClientRect(),
      );
      return {
        contained: buttons.every(
          (button) => button.left >= container.left && button.right <= container.right,
        ),
        ordered: buttons.slice(1).every((button, index) => {
          const previous = buttons[index];
          return Math.abs(button.top - previous.top) <= 1
            ? button.left >= previous.right
            : button.top >= previous.bottom;
        }),
        mobileTargets:
          window.innerWidth >= 640 ||
          buttons.every((button) => button.height >= 44 && button.width >= 44),
      };
    });
    expect(actionLayout).toEqual({ contained: true, ordered: true, mobileTargets: true });
    const [timeBox, actionsBox] = await Promise.all([time.boundingBox(), actions.boundingBox()]);
    if (!timeBox || !actionsBox) throw new Error("Missing event hero layout");
    if (width < 640) {
      expect(timeBox.y + timeBox.height).toBeLessThan(actionsBox.y);
    } else {
      expect(actionsBox.y + actionsBox.height).toBeLessThan(timeBox.y);
    }
    const lines = await renderedTextLines(time);
    expect(lines).not.toContain("UTC");
    expect(lines).not.toContain("PST");
    expect(lines).not.toContain("TBA");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
}
async function expectMobilePlayback(main: Locator, actions: Locator, slug: string) {
  if (slug === sparseSlug) {
    await expect(main.getByRole("button", { name: /^Play / })).toHaveCount(0);
  } else {
    const play = main.getByRole("button", { name: /^Play / });
    await expect(play.getByText("Play", { exact: true })).toBeVisible();
    await expect(play.locator("[data-watch-play-poster]")).toHaveCSS(
      "background-image",
      /url\(.*fixture-afterglow-event-banner/,
    );
    if (slug === watchSlug) {
      await actions.getByRole("link", { name: "Host view" }).hover();
      await expect(actions.getByRole("tooltip", { name: "Host view" })).toBeHidden();
    }
    const control = await play.locator("[data-watch-play-control]").boundingBox();
    expect(control && control.y + control.height).toBeLessThanOrEqual(620);
    const host = main.getByRole("link", { name: "Afterglow Social Host", exact: true });
    await expect(host).toBeVisible();
    await expect(host).toHaveAttribute("href", "/playwright-afterglow-social");
    await host.scrollIntoViewIfNeeded();
    await expect(host).toBeInViewport({ ratio: 1 });
  }
  await expect(main.locator("video, iframe")).toHaveCount(0);
}
for (const timezoneId of ["UTC", "America/Los_Angeles"]) {
  test.describe(`public event in ${timezoneId}`, () => {
    test.use({ timezoneId });
    test("schedule and actions fit narrow phone widths @flow @fixture", async ({ page }) => {
      await page.route("https://*.vrcdn.live/**", (route) => route.abort());
      await page.clock.setFixedTime(watchTime);
      for (const slug of [watchSlug, guestWatchSlug, sparseSlug]) {
        const result = await page.goto(path + slug);
        expect(result?.status()).toBe(200);
        const main = page.getByRole("main");
        const time = main.locator("section").first().locator("time").first();
        await expectScheduleTimes(main, time, slug, timezoneId);
        const actions = main.getByRole("navigation", { name: "Event actions" });
        await expect(actions.getByRole("link", { name: "Host view" })).toHaveCount(
          slug === watchSlug ? 1 : 0,
        );
        await expect(actions.getByRole("link", { name: "Add to calendar" })).toHaveAttribute(
          "href",
          path + slug + "/calendar.ics",
        );
        await expect(actions.getByRole("button", { name: "Report event" })).toBeVisible();

        await expect(actions.getByText("Calendar", { exact: true })).toBeVisible();
        await expect(actions.getByText("Report", { exact: true })).toBeVisible();

        await expectResponsiveActions(page, actions, time);

        await page.setViewportSize({ width: 320, height: 740 });
        const calendar = actions.getByRole("link", { name: "Add to calendar" });
        await calendar.focus();
        await expect(actions.getByRole("tooltip", { name: "Add to calendar" })).toBeInViewport({
          ratio: 1,
        });

        await expectMobilePlayback(main, actions, slug);
      }
    });
  });
}

test("sparse guest events preserve real content and deny Host routes @flow @fixture", async ({ page, request }) => {
  await page.route("https://*.vrcdn.live/**", (route) => route.abort());
  await page.clock.setFixedTime(watchTime);
  for (const slug of [guestWatchSlug, sparseSlug, posterlessSlug]) {
    expect((await request.get(path + slug + "/host")).status()).toBe(404);
    const status = await request.get(path + slug + "/host/status");
    expect(status.status()).toBe(404);
    expect(status.headers()["cache-control"]).toContain("no-store");
  }
  expect((await request.get(path + watchSlug + "/host")).status()).toBe(200);

  await page.goto(path + sparseSlug);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "July Fourth Sessions" })).toBeVisible();
  await expect(main.getByAltText(/ poster$/)).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "Lineup", exact: true })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Lineup", exact: true })).toHaveCount(0);
  await expect(main.getByRole("heading", { name: /^(Media links|Event links|Links)$/ })).toHaveCount(0);
  await expect(main.getByRole("link", { name: /^(Media links|Links)$/ })).toHaveCount(0);
  const sparseHost = main.getByRole("link", { name: /Afterglow Social.*Host/ });
  await expect(sparseHost).toBeVisible();
  await expect(sparseHost).toHaveAttribute("href", "/playwright-afterglow-social");
  await expect.poll(() => sparseHost.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect((await sparseHost.boundingBox())?.width).toBeLessThan(576);
  const calendar = await request.get(path + sparseSlug + "/calendar.ics");
  expect(calendar.status()).toBe(200);
  expect(calendar.headers()["content-type"]).toContain("text/calendar");
  expect(calendar.headers()["content-disposition"]).toBe('attachment; filename="July-Fourth-Sessions.ics"');
  const ics = await calendar.text();
  expect(ics).toContain("DTSTART;VALUE=DATE:20260704");
  expect(ics).not.toContain("DTEND");

  const report = main.getByRole("button", { name: "Report event" });
  await page.setViewportSize({ width: 320, height: 740 });
  await report.focus();
  await expect(main.getByRole("tooltip", { name: "Report event" })).toBeInViewport({ ratio: 1 });
  await report.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Report event" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(report).toBeFocused();

  const hostAvatarRoute = "**/api/e2e/fixture-assets/fixture-afterglow-event-poster";
  await page.route(hostAvatarRoute, (route) => route.abort());
  await page.reload();
  await expect(sparseHost.getByText("AS", { exact: true })).toBeVisible();
  await page.unroute(hostAvatarRoute);

  await page.goto(path + posterlessSlug);
  await expect(main.getByAltText(/ poster$/)).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "Media links", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "Media links", exact: true })).toHaveAttribute("href", "#event-links");
  await expect(main.getByRole("heading", { name: "Lineup", exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: /^Play / })).toHaveCount(1);
  await expect(main.locator("video, iframe")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  const stage = await main.getByRole("button", { name: /^Play / }).boundingBox();
  expect(stage?.width).toBeGreaterThan(400);
  expect(stage?.width).toBeLessThan(1000);
});

test("guest Event report can be dismissed at 200 percent text on a narrow screen @flow @fixture", async ({ page, isMobile }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(path + guestListedSlug, { waitUntil: "networkidle" });
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  const report = page.getByRole("main").getByRole("button", { name: "Report event", exact: true });
  const dialog = page.getByRole("dialog", { name: "Report event", exact: true });
  const close = dialog.getByRole("button", { name: "Close", exact: true });

  for (let tabs = 0; tabs < 30 && !await report.evaluate((button) => button === document.activeElement); tabs++) {
    await page.keyboard.press("Tab");
  }
  await expect(report).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Submit report", exact: true })).toBeDisabled();
  await expect(close).toBeFocused();
  const focusOutline = await close.evaluate((button) => {
    const style = getComputedStyle(button);
    return { color: style.outlineColor, accent: style.getPropertyValue("--accent-strong").trim(), width: style.outlineWidth, offset: style.outlineOffset, style: style.outlineStyle };
  });
  expect(focusOutline).toMatchObject({ color: focusOutline.accent, width: "2px", offset: "2px", style: "solid" });
  const center = await close.evaluate((button) => {
    const dialog = button.closest("dialog")!;
    const buttonBounds = button.getBoundingClientRect();
    const dialogBounds = dialog.getBoundingClientRect();
    const x = buttonBounds.left + buttonBounds.width / 2;
    const y = buttonBounds.top + buttonBounds.height / 2;
    return {
      x,
      y,
      hitsClose: button.contains(document.elementFromPoint(x, y)),
      fits: buttonBounds.left >= dialogBounds.left && buttonBounds.right <= dialogBounds.right
        && dialog.scrollWidth === dialog.clientWidth,
    };
  });
  expect(center.fits).toBe(true);
  expect(center.hitsClose).toBe(true);
  if (isMobile) await page.touchscreen.tap(center.x, center.y);
  else await page.mouse.click(center.x, center.y);
  await expect(dialog).not.toBeVisible();
  await expect(report).toBeFocused();

  await report.press("Enter");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(report).toBeFocused();
});

test("desktop watch shares the media row with event details @flow @fixture", async ({ page }) => {
  await page.route("https://*.vrcdn.live/**", (route) => route.abort());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.clock.setFixedTime(watchTime);

  await page.goto(path + guestWatchSlug);
  const main = page.getByRole("main");
  const poster = main.getByAltText(/ poster$/);
  const stage = main.getByRole("button", { name: /^Play / });
  const host = main.getByRole("link", { name: /Afterglow Social.*Host/ });
  const lineup = main.getByRole("heading", { name: "Lineup", exact: true });
  await expect(stage).toBeVisible();
  const idlePreview = stage.locator("[data-watch-play-poster]");
  await expect(idlePreview).toHaveCSS("background-image", /fixture-afterglow-event-banner/);
  await expect(idlePreview).not.toHaveCSS("background-image", /fixture-afterglow-event-poster/);
  await expect(idlePreview).toHaveCSS("box-shadow", /inset/);
  await expect(main.locator("video, iframe")).toHaveCount(0);
  await expect(host).toBeVisible();
  await poster.evaluate((image: HTMLImageElement) => image.decode());
  const [posterBox, stageBox, hostBox, lineupBox] = await Promise.all([
    poster.boundingBox(),
    stage.boundingBox(),
    host.boundingBox(),
    lineup.boundingBox(),
  ]);
  if (!posterBox || !stageBox || !hostBox || !lineupBox) throw new Error("Missing desktop event layout");
  expect(Math.abs(posterBox.y - stageBox.y)).toBeLessThanOrEqual(2);
  expect(hostBox.x + hostBox.width).toBeLessThan(stageBox.x);
  expect(hostBox.y).toBeGreaterThanOrEqual(posterBox.y + posterBox.height);
  expect(lineupBox.y).toBeGreaterThan(stageBox.y + stageBox.height);
  expect(lineupBox.y).toBeLessThan(980);

  await poster.evaluate((image: HTMLImageElement) => {
    image.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='480' height='960'%3E%3Crect width='480' height='960' fill='teal'/%3E%3C/svg%3E";
    return image.decode();
  });
  const portrait = await poster.boundingBox();
  expect(portrait?.height).toBeLessThanOrEqual(272);
  await expect(poster.locator("..")).toHaveAttribute("target", "_blank");

  await page.clock.setFixedTime(new Date("2025-01-01T11:00:00Z"));
  await page.reload();
  await expect(stage).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Watch", exact: true })).toHaveCount(0);
  const [idlePoster, idleHost] = await Promise.all([poster.boundingBox(), host.boundingBox()]);
  if (!idlePoster || !idleHost) throw new Error("Missing pre-doors event layout");
  expect(idleHost.x).toBeGreaterThan(idlePoster.x + idlePoster.width);
});
