import { lineupPerformerLabel } from "../src/lib/calendar/lineup-billing";
import { linkedPerformer } from "./event-performer-helpers";
import { expect, test } from "@playwright/test";

for (const timeZone of ["UTC", "America/Los_Angeles"]) test.describe(`standalone event timing in ${timeZone}`, () => {
  test.use({ timezoneId: timeZone });
  test("retains doors and end without a poster or lineup @flow @fixture", async ({ page }, info) => {
    const doors = Date.UTC(2027, 9, 15, 22), start = Date.UTC(2027, 9, 15, 23), end = Date.UTC(2027, 9, 16, 3);
    await page.addInitScript(event => localStorage.setItem("event-lineup-fixture-public", JSON.stringify(event)), {
      id: "timing-only", slug: "timing-only", title: "Timing only", startAt: start, doorsOpenAt: doors, endAt: end,
      status: "scheduled", source: { sourceType: "community", label: "Fixture" },
      slots: [], lineup: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [],
    });
    await page.goto("/playwright/event-lineup");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Timing only", exact: true })).toBeVisible();
    for (const [label, timestamp] of [["Doors open", doors], ["End", end]] as const) {
      const row = main.getByText(label, { exact: true }).locator("..");
      await expect(row.locator("time")).toHaveAttribute("datetime", new Date(timestamp).toISOString());
      const time = row.locator("time");
      const date = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "numeric", day: "numeric" });
      const fullTime = new Intl.DateTimeFormat("en", {
        timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
      }).format(timestamp);
      if (date.format(timestamp) === date.format(start)) {
        const clockTime = new Intl.DateTimeFormat("en", {
          timeZone, hour: "numeric", minute: "2-digit",
        }).format(timestamp);
        await expect(time.locator('[aria-hidden="true"]')).toHaveText(clockTime);
        await expect(time.locator(".sr-only")).toHaveText(fullTime);
      } else {
        await expect(time).toHaveText(fullTime);
      }
    }
    await expect(main.getByRole("heading", { name: "Lineup", exact: true })).toHaveCount(0);
    await expect(main.locator("img")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("standalone-timing.png"), fullPage: true });
  });
});


test("public lineup follows the observed set through handoff, expiry and disconnect @flow @fixture", async ({ page }, info) => {
  const startAt = Date.UTC(2029, 4, 20, 20);
  const hour = 3_600_000;
  const now = startAt + hour + 120_000;
  const lineup = ["Noa b2b Ellis", "Lumen", "Nova", "River", "Echo"].map((displayLabel, position) => ({
    key: "slot-" + position, position, displayLabel, roleLabel: "DJ", startAt: startAt + position * hour,
    endAt: startAt + (position + 1) * hour, authoredEndAt: startAt + (position + 1) * hour,
    performers: position === 0 ? [{ label: "Noa", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }]
      : [{ label: displayLabel, personSlug: displayLabel.toLowerCase() }],
  }));
  await page.clock.install({ time: now - 60_000 });
  await page.addInitScript(event => localStorage.setItem("event-lineup-fixture-public", JSON.stringify(event)), {
    id: "night", slug: "night", title: "Harbor Sessions", startAt, endAt: startAt + 5 * hour,
    status: "scheduled", watchSurfaceEnabled: true, watchMode: "event_stream",
    source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [], lineup,
  });
  await page.goto("/playwright/event-lineup");
  const current = page.locator("[data-lineup-row][aria-current]");
  const summary = page.getByRole("status").filter({ hasText: /On air|Scheduled now/ });
  const scheduled = async () => {
    await expect(page.getByText("On air", { exact: true })).toHaveCount(0);
    await expect(current).toHaveAttribute("aria-current", "time");
    await expect(current).toContainText("Lumen");
    await expect(summary).toContainText("Scheduled now");
    await expect(summary.locator("time")).toHaveCount(2);
  };
  const signal = (detail: object) => page.evaluate(update => {
    window.dispatchEvent(new CustomEvent("event-lineup-fixture-signal", { detail: update }));
  }, detail);
  await expect(page.locator("#event-lineup")).toBeVisible({ timeout: 20_000 });
  await scheduled();
  await page.clock.pauseAt(now);
  const duo = { eventId: "night", setId: "slot-0", observedAt: now - 1_000, expiresAt: now + 6_000 };
  await signal({ observation: duo });
  await expect(current).toHaveAttribute("aria-current", "true");
  await expect(current).toContainText("On air");
  await expect(current.getByRole("link")).toHaveCount(2);
  for (const name of ["Noa", "Ellis"]) {
    const credit = current.getByRole("link", { name, exact: true });
    await expect(credit).toHaveAttribute("href", "/" + name.toLowerCase());
    await expect(credit).toHaveAccessibleDescription(/^On air DJ /);
  }
  await expect(summary).toContainText("Noa b2b Ellis");
  await expect(summary.locator("time")).toHaveCount(0);
  await expect(page.getByText("Scheduled now", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("observed-lineup.png"), fullPage: true });

  // A newer observation replaces the old deadline. A set may also start early.
  await page.clock.runFor(5_000);
  const next = { ...duo, setId: "slot-2", observedAt: now + 4_000, expiresAt: now + 12_000 };
  await signal({ observation: next });
  await expect(current).toContainText("Nova");
  await page.clock.runFor(6_999);
  await expect(current).toContainText("Nova");
  await page.clock.runFor(1);
  await scheduled();
  const fresh = { ...duo, observedAt: now + 11_000, expiresAt: now + 26_000 };
  await signal({ observation: fresh });
  await expect(current).toContainText("On air");
  await signal({ connected: false });
  await scheduled();
  await signal({ connected: true });
  await scheduled();
  for (const observation of [null, "error", duo, { ...fresh, eventId: "elsewhere" }, { ...fresh, setId: "removed" }]) {
    await signal({ observation: fresh });
    await expect(current).toContainText("On air");
    await signal({ observation });
    await scheduled();
  }
});

test("public lineup follows the unique authored set window while open @flow @fixture", async ({ page }) => {
  const startAt = Date.UTC(2029, 4, 20, 22);
  const lineup = [
    { key: "one", position: 0, displayLabel: "Opening set", startAt: startAt + 10_000, authoredEndAt: startAt + 20_000, endAt: startAt + 20_000 },
    { key: "two", position: 1, displayLabel: "Second set", startAt: startAt + 20_000, authoredEndAt: startAt + 30_000, endAt: startAt + 30_000 },
    { key: "derived", position: 2, displayLabel: "No published end", startAt: startAt + 35_000 },
    { key: "three", position: 3, displayLabel: "Third set", startAt: startAt + 45_000, authoredEndAt: startAt + 60_000, endAt: startAt + 60_000 },
    { key: "four", position: 4, displayLabel: "Fourth set", startAt: startAt + 55_000, authoredEndAt: startAt + 70_000, endAt: startAt + 70_000 },
  ];
  await page.clock.install({ time: startAt - 30_000 });
  await page.addInitScript(event => localStorage.setItem("event-lineup-fixture-public", JSON.stringify(event)), {
    id: "lineup-current", slug: "lineup-current", title: "Afterglow Harbor Sessions",
    startAt, endAt: startAt + 80_000, status: "scheduled",
    source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [], lineup,
  });
  await page.goto("/playwright/event-lineup");
  const current = page.locator("li[aria-current=time]");
  const summary = page.getByRole("heading", { name: "Lineup", exact: true }).locator("xpath=../following-sibling::p[1]");
  const pendingEnd = page.locator('[data-lineup-row="derived"]');
  await expect(pendingEnd.locator("time")).toHaveCount(2);
  await page.clock.pauseAt(startAt - 900);
  await expect(current).toHaveCount(0);

  let offset = -900;
  for (const [at, label] of [
    // Let the event start render before the fake clock crosses the first set boundary.
    [0, null],
    [10_000, "Opening set"],
    [20_000, "Second set"],
    [30_000, null],
    [35_000, null],
    [45_000, "Third set"],
    [55_000, null],
    [60_000, "Fourth set"],
    [70_000, null],
  ] as const) {
    await page.clock.runFor(at - offset);
    offset = at;
    if (label) {
      // Let React arm any timer due at this boundary after the event-start render.
      // Flush only the current instant so a late change cannot pass.
      await expect.poll(async () => {
        await page.clock.runFor(0);
        return current.count();
      }).toBe(1);
      await expect(current).toContainText(label);
      await expect(summary.getByText("Scheduled now", { exact: true })).toBeVisible();
      await expect(summary.getByText(label, { exact: true })).toBeVisible();
      const scheduled = lineup.find(row => row.displayLabel === label)!;
      await expect(summary.locator("time").first()).toHaveAttribute("datetime", new Date(scheduled.startAt).toISOString());
      await expect(summary.locator("time").last()).toHaveAttribute("datetime", new Date(scheduled.authoredEndAt!).toISOString());
      await expect(current.getByText("Scheduled now", { exact: true })).toBeVisible();
    } else {
      await expect(current).toHaveCount(0);
      await expect(summary).toHaveCount(0);
    }
  }
});

for (const scenario of ["pointer", "scroll", "keyboard"] as const) {
  const userTakesOver = scenario === "scroll";
  const expected = scenario === "keyboard" ? "restores keyboard focus" : userTakesOver ? "respects a new scroll" : "keeps the selected row";
  test(`Lineup Back ${expected} when a cold poster loads @flow @fixture`, async ({ page }) => {
    const startAt = Date.UTC(2026, 10, 28, 2);
    const posterPath = "/held-lineup-poster.svg";
    const performerPath = "/playwright-dj-aurora";
    await page.setViewportSize({ width: 390, height: 750 });
    await page.addInitScript(({ startAt, posterPath }) => {
      // Exercise the app fallback even in engines with native scroll anchoring.
      document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.overflowAnchor = "none"; });
      // Reproduce the router replacing the entry after the browser has delivered Back.
      window.addEventListener("popstate", (event) => {
        if (location.pathname !== "/playwright/event-lineup" || !event.state?.vrdexEventLineupReturn) return;
        const nextState = { ...event.state };
        delete nextState.vrdexEventLineupReturn;
        history.replaceState(nextState, "");
        document.documentElement.dataset.lineupHistoryRewritten = "true";
      }, true);
      localStorage.setItem("event-lineup-fixture-public", JSON.stringify({
        id: "held-poster-event", slug: "held-poster-event", title: "Afterglow Harbor Sessions",
        source: { sourceType: "manual", label: "Organizer" },
        posterImageUrl: posterPath, watchSurfaceEnabled: false, startAt,
        slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [],
        lineup: Array.from({ length: 14 }, (_, i) => ({
          key: `row-${i}`, position: i, displayLabel: i === 6 ? "DJ Aurora" : `Set ${i + 1}`,
          startAt: startAt + i * 1_800_000, roleLabel: "DJ set",
          ...(i === 6 ? { performer: { slug: "playwright-dj-aurora", displayName: "DJ Aurora", outboundLinks: [] } } : {}),
        })),
      }));
    }, { startAt, posterPath });

    let releasePoster!: () => void;
    const heldPoster = new Promise<void>((resolve) => { releasePoster = resolve; });
    await page.route(`**${posterPath}`, async (route) => {
      await heldPoster;
      await route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500"><rect width="400" height="500" fill="#174358"/></svg>',
      });
    });

    try {
      await page.goto("/playwright/event-lineup", { waitUntil: "domcontentloaded" });
      const performer = page.getByRole("link", { name: "DJ Aurora", exact: true });
      const row = performer.locator("xpath=ancestor::li");
      const poster = page.getByAltText("Afterglow Harbor Sessions poster");
      await performer.evaluate((link) => link.scrollIntoView({ block: "center", behavior: "instant" }));
      const rowTop = await row.evaluate((element) => element.getBoundingClientRect().top);
      const moved = () => row.evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), rowTop);
      expect(await poster.evaluate((image) => image.getBoundingClientRect().height)).toBe(0);

      if (scenario === "keyboard") await performer.press("Enter");
      else await performer.click();
      await expect(page).toHaveURL(performerPath, { timeout: 12_000 });
      await page.goBack({ waitUntil: "domcontentloaded" });
      await expect(page.locator("html")).toHaveAttribute("data-lineup-history-rewritten", "true");
      await expect.poll(moved).toBeLessThan(3);
      if (scenario === "keyboard") await expect(performer).toBeFocused();

      if (userTakesOver) {
        await page.keyboard.press("ArrowDown");
        await page.evaluate(() => window.scrollBy({ top: 80, behavior: "instant" }));
      }
      const scrollY = await page.evaluate(() => window.scrollY);
      releasePoster();
      await expect.poll(() => poster.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      const ratio = await poster.evaluate((image) => {
        const box = image.getBoundingClientRect();
        return box.height / box.width;
      });
      expect(ratio).toBeCloseTo(1.25);

      if (userTakesOver) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(scrollY);
        expect(await moved()).toBeGreaterThan(100);
      } else {
        await expect.poll(moved).toBeLessThan(3);
        await expect(performer).toBeInViewport({ ratio: 1 });
        if (scenario === "keyboard") await expect(performer).toBeFocused();
        await page.goForward({ waitUntil: "domcontentloaded" });
        await expect(page).toHaveURL(performerPath);
        await page.goBack({ waitUntil: "domcontentloaded" });
        await expect.poll(moved).toBeLessThan(3);
      }
    } finally {
      releasePoster();
    }
  });
}

for (const mode of ["create", "edit"]) test(`staff ${mode} keeps mounted values through steps and saves a draft`, async ({ page }, testInfo) => {
  await page.goto(`/playwright/event-lineup?editor&mode=${mode}`);
  const navigation = page.getByRole("navigation", { name: "Event editor" });
  await page.locator("summary").filter({ hasText: /^Source/ }).click();
  await page.getByLabel("Announcement link", { exact: true }).fill("https://example.com/new-source");
  await navigation.getByRole("button", { name: "Details" }).click();
  await page.getByLabel("Event title", { exact: true }).fill("Retained staff event");
  await page.getByLabel("Starts", { exact: true }).fill("2027-10-15T23:00");
  if (mode === "edit") await page.getByLabel("Ends (optional)", { exact: true }).fill("2027-10-16T03:00");
  await page.getByLabel("Description", { exact: true }).fill("Retained description");
  await navigation.getByRole("button", { name: "Lineup" }).click();
  if (mode === "create") await page.getByRole("button", { name: "Generate", exact: true }).click();
  await linkedPerformer(page.locator("[data-performer-field]").first(), "Aurora");
  await expect(page.locator("[data-performer-field]").first().getByTestId("selected-identity")).toContainText("Aurora");
  await expect(page.locator('img[src$="/seed/fixture-avatar-luma.svg"]').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath(`staff-${mode}-lineup.png`), fullPage: true });
  await expect(page.getByLabel("Event title", { exact: true })).toBeHidden();
  await navigation.getByRole("button", { name: "Details" }).click();
  await expect(page.getByLabel("Announcement link", { exact: true })).toHaveValue("https://example.com/new-source");
  await navigation.getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Retained staff event" }).first()).toBeVisible();
  page.on("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: mode === "create" ? "Save draft" : "Unpublish and save draft", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("event-lineup-fixture-v1-submission"))).not.toBeNull();
  const payload = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  expect(payload.title).toBe("Retained staff event");
  expect(payload.summary).toBe("Retained description");
  expect(payload.sourceUrl).toBe("https://example.com/new-source");
  expect(payload.lineup[0].personSlug).toBe("aurora");
  expect(payload.published).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("event-lineup-fixture-command"))).toBe(`events:${mode === "create" ? "create" : "update"}CommunityEvent`);
  await expect(page).toHaveURL(/playwright\/event-lineup\?/);
  await page.getByRole("button", { name: mode === "create" ? "Publish event" : "Save and publish", exact: true }).click();
  await expect(page).toHaveURL(/playwright-afterglow-social\/events\/playwright-afterglow-harbor-sessions$/);
});

test("staff editor preserves legacy date-only drafts and artwork while correcting or removing contributed names", async ({ page }, testInfo) => {
  // This synthetic owned URL has no backend asset in the local transport fixture.
  await page.route("**/api/v0/events/event-contributed/artwork/artwork-owned", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640" fill="#1b4538"/></svg>',
  }));
  await page.addInitScript(() => {
    if (localStorage.getItem("event-lineup-fixture-v1")) return;
    localStorage.setItem("event-lineup-fixture-v1", JSON.stringify({
      id: "event-contributed", slug: "contributed", title: "Contributed night", scheduleKind: "date_only", eventDate: "2027-10-15",
      venueLabel: "Harbor", status: "scheduled", communitySlug: "afterglow", publicationState: "draft_private",
      source: { sourceType: "contributor", label: "Community-submitted" }, posterImageUrl: "/api/v0/events/event-contributed/artwork/artwork-owned",
      watchSurfaceEnabled: false, watchMode: "event_stream", mediaLinks: [], authoredMediaLinks: [], worlds: [], participants: [], slots: [],
      lineup: [{ key: "guest", position: 0, displayLabel: "Unmatched guest" }],
      preservedParticipantAssociationIds: [], preservedSlotAssociationIds: [], preservedWorldAssociationIds: [],
    }));
  });
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  const artwork = page.getByRole("img", { name: "Event artwork", exact: true });
  await expect(artwork).toHaveAttribute("src", "/api/v0/events/event-contributed/artwork/artwork-owned");
  await expect.poll(() => artwork.evaluate(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)).toBe(true);
  await expect(page.getByRole("checkbox", { name: "Time TBA", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Starts", { exact: true })).toHaveValue("");
  await page.getByLabel("Event title", { exact: true }).fill("Corrected night");
  await page.getByLabel("Where", { exact: true }).fill("New harbor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await expect(page.getByRole("textbox", { name: "Performer", exact: true })).toHaveValue("Unmatched guest");
  await expect(page.getByText("Unlinked", { exact: true })).toBeVisible();
  await page.getByLabel("Performer", { exact: true }).fill("Corrected guest");
  await page.screenshot({ path: testInfo.outputPath("staff-date-only-editor.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("event-lineup-fixture-v1-submission"))).not.toBeNull();
  const payload = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  expect(payload.scheduleKind).toBe("date_only");
  expect(payload.startAt).toBeUndefined();
  expect(payload.venueLabel).toBe("New harbor");
  expect(payload.posterImageUrl).toBe("/api/v0/events/event-contributed/artwork/artwork-owned");
  expect(payload.lineup[0].performerLabel).toBe("Corrected guest");
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await page.getByRole("button", { name: "Remove slot", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove slot", exact: true }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!).lineup)).toEqual([]);
  await expect(page).toHaveURL(/playwright\/event-lineup\?/);
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByText("Add start time", { exact: true }).click();
  await page.getByRole("button", { name: "Time zone", exact: true }).click();
  await page.getByRole("combobox", { name: "Time zone", exact: true }).fill("UTC");
  await page.getByRole("option", { name: /^UTC(?: |$)/ }).click();
  await page.getByLabel("Starts", { exact: true }).fill("2027-10-15T19:00");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save and publish", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!).scheduleKind)).toBe("timed");
});

for (const authorThenClear of [false, true]) test(`staff published date-only correction ${authorThenClear ? "requires an authored start after clearing" : "preserves its schedule on a title edit"}`, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("event-lineup-fixture-v1", JSON.stringify({
    id: "event-contributed", slug: "contributed", title: "Contributed night", scheduleKind: "date_only", eventDate: "2027-10-15",
    status: "scheduled", communitySlug: "afterglow", publicationState: "published",
    source: { sourceType: "contributor", label: "Community-submitted" },
    watchSurfaceEnabled: false, watchMode: "event_stream", mediaLinks: [], authoredMediaLinks: [], worlds: [], participants: [], slots: [],
    lineup: [{ key: "guest", position: 0, displayLabel: "Unmatched guest" }],
    preservedParticipantAssociationIds: [], preservedSlotAssociationIds: [], preservedWorldAssociationIds: [],
  })));
  await page.goto("/playwright/event-lineup?editor");
  const navigation = page.getByRole("navigation", { name: "Event editor" });
  await navigation.getByRole("button", { name: "Details", exact: true }).click();
  const starts = page.getByLabel("Starts", { exact: true });
  await expect(starts).not.toHaveAttribute("required", "");
  await page.getByLabel("Event title", { exact: true }).fill("Corrected night");
  if (authorThenClear) {
    await page.getByText("Add start time", { exact: true }).click();
    await starts.fill("2027-10-15T20:00");
    await starts.fill("");
  }
  await navigation.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  if (authorThenClear) {
    await expect(starts).toBeFocused();
    expect(await page.evaluate(() => localStorage.getItem("event-lineup-fixture-v1-submission"))).toBeNull();
    return;
  }
  await expect.poll(() => page.evaluate(() => localStorage.getItem("event-lineup-fixture-v1-submission"))).not.toBeNull();
  const payload = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  expect(payload.title).toBe("Corrected night");
  expect(payload.scheduleKind).toBe("date_only");
  expect(payload.startAt).toBeUndefined();
  expect(payload.lineup).toBeUndefined();
  expect(payload.published).toBe(true);
});

test("staff title edit does not confirm an untouched contributed lineup", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("event-lineup-fixture-v1", JSON.stringify({
    id: "event-contributed", slug: "contributed", title: "Contributed night", scheduleKind: "date_only", eventDate: "2027-10-15",
    status: "scheduled", communitySlug: "afterglow", publicationState: "draft_private",
    source: { sourceType: "contributor", label: "Community-submitted" },
    watchSurfaceEnabled: false, watchMode: "event_stream", mediaLinks: [], authoredMediaLinks: [], worlds: [], participants: [], slots: [],
    lineup: [{ key: "guest", position: 0, displayLabel: "Guest", performer: { slug: "nova", displayName: "Nova" } }],
    preservedParticipantAssociationIds: [], preservedSlotAssociationIds: [], preservedWorldAssociationIds: [],
  })));
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByLabel("Event title", { exact: true }).fill("Corrected night");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("event-lineup-fixture-v1-submission"))).not.toBeNull();
  const payload = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  expect(payload.lineup).toBeUndefined();
  await expect(page).toHaveURL(/playwright\/event-lineup\?/);
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByText("Add start time", { exact: true }).click();
  await page.getByRole("button", { name: "Time zone", exact: true }).click();
  await page.getByRole("combobox", { name: "Time zone", exact: true }).fill("UTC");
  await page.getByRole("option", { name: /^UTC(?: |$)/ }).click();
  await page.getByLabel("Starts", { exact: true }).fill("2027-10-15T19:00");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save and publish", exact: true }).click();
  const rescheduled = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  expect(rescheduled.preserveLineupConfirmation).toBe(true);
  expect(rescheduled.lineup[0].personSlug).toBe("nova");
});

test("staff editor sends explicit clears for optional event details", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("event-lineup-fixture-v1", JSON.stringify({
    id: "event-contributed", slug: "contributed", title: "Contributed night", scheduleKind: "date_only", eventDate: "2027-10-15",
    status: "scheduled", communitySlug: "afterglow", publicationState: "draft_private", venueLabel: "Harbor", summary: "Old summary", notes: "Old notes",
    source: { sourceType: "contributor", label: "Flyer", url: "https://example.com/source" },
    posterImageUrl: "https://example.com/poster.png", authoredBannerImageUrl: "https://example.com/banner.png", authoredThumbnailImageUrl: "https://example.com/thumb.png",
    watchSurfaceEnabled: false, watchMode: "event_stream", mediaLinks: [], authoredMediaLinks: [], worlds: [], participants: [], slots: [], lineup: [],
    preservedParticipantAssociationIds: [], preservedSlotAssociationIds: [], preservedWorldAssociationIds: [],
  })));
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.locator('[name="summary"]').fill("");
  await page.getByRole("combobox", { name: "Where", exact: true }).fill("");
  await page.locator("summary").filter({ hasText: "Private notes" }).click();
  await page.getByLabel("Private notes", { exact: true }).fill("");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.locator("summary").filter({ hasText: /^Advanced/ }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.locator("summary").filter({ hasText: /^Source/ }).click();
  for (const name of ["sourceLabel", "sourceUrl", "posterImageUrl", "bannerImageUrl", "thumbnailImageUrl"]) {
    await page.locator(`[name="${name}"]`).fill("");
  }
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  const payload = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  for (const key of ["summary", "notes", "sourceUrl", "posterImageUrl", "bannerImageUrl", "thumbnailImageUrl"]) expect(payload[key]).toBe(null);
  expect(payload.sourceLabel).toBe("");
  expect(payload.venueLabel).toBe("");
});

test("event roster offers host view without performer stream controls", async ({ page }) => {
  await page.goto("/playwright/event-lineup");
  await expect(page.getByRole("heading", { name: "Lineup", exact: true })).toBeVisible();
  await expect(page.locator("summary", { hasText: "DJ links" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy PC", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Tickets", exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "Private fixture link" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Host view", exact: true })).toHaveAttribute("href", "/afterglow/events/harbor-sessions-7k2m4q/host");
});

test("editor submits and reloads selected mode and source", async ({ page }) => {
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.locator("summary").filter({ hasText: /^Advanced/ }).click();
  await expect(page.getByLabel("Watch mode", { exact: true })).toHaveValue("automatic");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  const sources = page.getByLabel("Stream", { exact: true });
  await expect(sources.nth(2)).toHaveValue("removed-source");
  await sources.nth(2).selectOption("lumen-visuals");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page).toHaveURL(/\/playwright-afterglow-social\/events\/playwright-afterglow-harbor-sessions$/);
  const payload = await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!));
  expect(payload.watchMode).toBe("performer_sequence");
  expect(payload.lineup[2].selectedStreamId).toBe("lumen-visuals");
  expect(payload.lineup[3].personSlug).toBeUndefined();
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await expect(page.getByLabel("Stream", { exact: true }).nth(2)).toHaveValue("lumen-visuals");
});

test("unavailable choices survive unrelated saves and clear on performer changes", async ({ page }) => {
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByLabel("Event title", { exact: true }).fill("Afterglow updated");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page).toHaveURL(/\/playwright-afterglow-social\/events\/playwright-afterglow-harbor-sessions$/);
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  const source = page.getByLabel("Stream", { exact: true }).nth(2);
  await expect(source).toHaveValue("removed-source");
  await source.selectOption("");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!).lineup[2].selectedStreamId)).toBe(null);
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await expect(page.getByLabel("Stream", { exact: true }).nth(2)).toHaveValue("");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await page.getByLabel("Stream", { exact: true }).nth(2).selectOption("lumen-main");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await linkedPerformer(page.locator("[data-performer-field]").nth(2), "Nova");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await expect(page.getByLabel("Stream", { exact: true }).nth(2).getByRole("option", { name: "Automatic: nova" })).toHaveCount(1);
  await expect(page.getByLabel("Stream", { exact: true }).nth(2)).toHaveValue("");
  await expect(page.getByLabel("Stream", { exact: true }).nth(2).locator('option[value="lumen-main"]')).toHaveCount(0);
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!).lineup[2].personSlug)).toBe("nova");
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await expect(page.locator("[data-performer-field]").nth(2).getByTestId("selected-identity")).toContainText("Nova");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await expect(page.getByLabel("Stream", { exact: true }).nth(2)).toHaveValue("");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Lineup" }).click();
  await page.locator("[data-performer-field]").nth(2).getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!).lineup[2].selectedStreamId)).toBe(null);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("event-lineup-fixture-v1-submission")!).lineup[2].personSlug)).toBeUndefined();
});

test("roster copy controls work with keyboard without navigating", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/playwright-afterglow-social/events/playwright-event-host-view/host");
  const copy = page.getByRole("button", { name: "Copy PC", exact: true }).first();
  await copy.focus();
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("rtspt://stream.vrcdn.live/live/dj-aurora");
  const quest = page.getByRole("button", { name: "Copy Quest", exact: true }).first();
  await quest.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("https://stream.vrcdn.live/live/dj-aurora.live.ts");
  await expect(page.getByRole("button", { name: "Copy Discord", exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/playwright-event-host-view\/host$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("performer sequence hides output operations and event stream restores them", async ({ page }, testInfo) => {
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.locator("summary").filter({ hasText: /^Advanced/ }).click();
  await expect(page.getByRole("heading", { name: "VRCDN output", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Worker status", exact: true })).toHaveCount(0);
  await page.getByLabel("Watch mode", { exact: true }).selectOption("event_stream");
  await expect(page.getByRole("heading", { name: "VRCDN output", exact: true })).toBeVisible();
  await page.locator("summary").filter({ hasText: /^Operations/ }).click();
  await expect(page.getByRole("button", { name: "Cancel event", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Change history", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("staff-advanced-controls.png"), fullPage: true });
  await expect(page.getByLabel("Stream", { exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page).toHaveURL(/\/playwright-afterglow-social\/events\/playwright-afterglow-harbor-sessions$/);
  await page.goto("/playwright/event-lineup?editor");
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Details" }).click();
  await page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: "Review" }).click();
  await page.locator("summary").filter({ hasText: /^Advanced/ }).click();
  await expect(page.getByLabel("Watch mode", { exact: true })).toHaveValue("event_stream");
});

test("shared set shows each profile link and one time range @flow @fixture", async ({ page }, info) => {
  const startAt = Date.UTC(2027, 9, 15, 23);
  const longCredits = ["Aurora", "Kite", "Guest"].map((name, index) => ({ label: `${name} ${String(index).repeat(48)}` }));
  const compactBilling = lineupPerformerLabel(longCredits);
  expect(compactBilling).toBe(longCredits.slice(0, 2).map(person => person.label).join(", ") + "…");
  await page.addInitScript(event => localStorage.setItem("event-lineup-fixture-public", JSON.stringify(event)), {
    id: "shared-lineup", slug: "shared-lineup", title: "Shared lineup", startAt, endAt: startAt + 3600000,
    status: "scheduled", source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [],
    lineup: [{
      key: "shared", position: 0, displayLabel: "Aurora & DJ Kite with a longer billing name, with Guest", startAt, endAt: startAt + 3600000,
      performers: [{ label: "Aurora", personSlug: "playwright-dj-aurora" }, { label: "DJ Kite with a longer billing name", personSlug: "playwright-dj-kite" }, { label: "Guest" }],
    }, {
      key: "long-set", position: 1, displayLabel: compactBilling,
      performers: longCredits,
    }],
  });
  await page.goto("/playwright/event-lineup");
  const row = page.locator('[data-lineup-row="shared"]');
  await expect(row.getByRole("link", { name: "Aurora", exact: true })).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(row.getByRole("link", { name: "DJ Kite with a longer billing name", exact: true })).toHaveAttribute("href", "/playwright-dj-kite");
  await expect(row.getByRole("link")).toHaveCount(2);
  await expect(row).toContainText("Aurora & DJ Kite with a longer billing name, with Guest");
  await expect(row.locator("time")).toHaveCount(2);
  await expect(page.locator('[data-lineup-row="long-set"]').getByText(longCredits.map(person => person.label).join(", "), { exact: true })).toBeVisible();
  await row.screenshot({ path: info.outputPath("shared-set.png") });

  await page.setViewportSize({ width: 320, height: 780 });
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  const longCredit = row.getByRole("link", { name: "DJ Kite with a longer billing name", exact: true });
  await expect(longCredit).toHaveText("DJ Kite with a longer billing name,");
  const { width, lines, overflow } = await longCredit.evaluate(link => {
    const box = link.getBoundingClientRect();
    return {
      width: box.width,
      lines: Math.ceil(box.height / parseFloat(getComputedStyle(link).lineHeight)),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(width).toBeGreaterThanOrEqual(190);
  expect(lines).toBeLessThanOrEqual(6);
  expect(overflow).toBe(0);
  const start = await row.locator("time").first().boundingBox();
  const billing = await row.getByRole("link").first().boundingBox();
  if (!start || !billing) throw new Error("Missing enlarged set time or billing");
  expect(start.y + start.height).toBeLessThanOrEqual(billing.y);
});

test("mixed timed and untimed DJ credits keep consistent role labels @flow @fixture", async ({ page }) => {
  const startAt = Date.UTC(2027, 9, 15, 23);
  await page.addInitScript(event => localStorage.setItem("event-lineup-fixture-public", JSON.stringify(event)), {
    id: "roles", slug: "roles", title: "Mixed schedule", startAt, endAt: startAt + 3_600_000,
    status: "scheduled", source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [],
    lineup: [
      { key: "opening", position: 0, displayLabel: "Aurora", roleLabel: "DJ", startAt },
      { key: "closing", position: 1, displayLabel: "Orbit", roleLabel: "DJ" },
    ],
  });
  await page.goto("/playwright/event-lineup");
  for (const key of ["opening", "closing"]) {
    const label = page.locator(`li[data-lineup-row="${key}"]`).getByText("DJ", { exact: true });
    await expect(label).toBeVisible();
    expect((await label.boundingBox())?.height).toBeGreaterThan(1);
  }
});

test("keyboard Back keeps a reordered artist clear of the header before and after a late poster @flow @fixture", async ({ page }) => {
  const key = "event-lineup-fixture-public";
  const posterImageUrl = "/late-lineup-poster.svg";
  const startAt = Date.UTC(2027, 9, 15, 23);
  const aurora = { label: "DJ Aurora", personSlug: "playwright-dj-aurora" };
  const guests = [
    { label: "The Electronic Underground Sound Collective", personSlug: "playwright-dj-kite" },
    { label: "Pacific Coast Bass Ensemble" }, { label: "Midnight Harbour Crew" },
  ];
  const event = (performers: { label: string; personSlug?: string }[]) => ({
    id: "landscape", slug: "landscape", title: "Afterglow", posterImageUrl, startAt, endAt: startAt + 3_600_000,
    status: "scheduled", source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [],
    lineup: [{ key: "shared", position: 0, displayLabel: performers.map(person => person.label).join(", "), startAt, performers }],
  });
  await page.setViewportSize({ width: 568, height: 320 });
  await page.addInitScript(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key, data: event([...guests, aurora]) });
  let releasePoster!: () => void;
  const held = new Promise<void>(resolve => { releasePoster = resolve; });
  await page.route(`**${posterImageUrl}`, async route => {
    await held;
    await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500"/>' });
  });
  try {
    await page.goto("/playwright/event-lineup", { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: "html { font-size: 200% !important; overflow-anchor: none }" });
    const row = page.locator('li[data-lineup-row="shared"]');
    const artist = row.getByRole("link", { name: aurora.label, exact: true });
    const expectVisibleFocus = async () => {
      await expect(artist).toBeFocused();
      await expect(artist).toHaveCSS("outline-style", "solid");
      await expect.poll(() => artist.evaluate(link => {
        const bounds = link.getBoundingClientRect();
        const header = document.querySelector("header")!.getBoundingClientRect();
        const viewport = window.visualViewport;
        const bottom = viewport ? viewport.offsetTop + viewport.height : innerHeight;
        return Math.min(bounds.top - header.bottom, bottom - bounds.bottom);
      })).toBeGreaterThanOrEqual(0);
    };
    await artist.evaluate(link => link.scrollIntoView({ block: "center", behavior: "instant" }));
    expect((await row.boundingBox())?.height).toBeGreaterThan(320);
    await artist.press("Enter");
    await expect(page.getByRole("heading", { name: aurora.label, level: 1 })).toBeVisible();
    await page.evaluate(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key, data: event([aurora, ...guests]) });
    await page.goBack({ waitUntil: "domcontentloaded" });
    await expect(row.getByRole("link").first()).toHaveAccessibleName(aurora.label);
    await expectVisibleFocus();
    releasePoster();
    const poster = page.getByAltText("Afterglow poster");
    await expect.poll(() => poster.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expectVisibleFocus();
  } finally {
    releasePoster();
  }
});

test("a changed credit returns keyboard focus to its original set @flow @fixture", async ({ page }) => {
  const key = "event-lineup-fixture-public";
  const guest = { label: "DJ Kite", personSlug: "playwright-dj-kite" };
  const aurora = { label: "DJ Aurora", personSlug: "playwright-dj-aurora" };
  const startAt = Date.UTC(2027, 9, 15, 23);
  const event = {
    id: "revised", slug: "revised", title: "Updated lineup", startAt, endAt: startAt + 3_600_000,
    status: "scheduled", source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [],
    lineup: [{ key: "duo", position: 0, displayLabel: "DJ Kite & DJ Aurora", startAt, performers: [guest, aurora] }],
  };
  await page.addInitScript(({ key, event }) => localStorage.setItem(key, JSON.stringify(event)), { key, event });
  await page.goto("/playwright/event-lineup");
  const row = page.locator('li[data-lineup-row="duo"]');
  await row.getByRole("link", { name: aurora.label }).press("Enter");
  await expect(page.getByRole("heading", { name: aurora.label, level: 1 })).toBeVisible();
  const updated = { ...event, lineup: [{ ...event.lineup[0], performers: [guest, { label: aurora.label }] }] };
  await page.evaluate(({ key, updated }) => localStorage.setItem(key, JSON.stringify(updated)), { key, updated });
  await page.goBack();
  await expect(row.getByRole("link")).toHaveCount(1);
  await expect(row).toBeFocused();
  await expect(row).toHaveCSS("outline-style", "solid");
  // A window blur can leave the row as the active element in this document.
  await row.dispatchEvent("blur", { relatedTarget: null });
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute("tabindex", "-1");
  await expect(row).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Tab");
  await expect(row.getByRole("link", { name: guest.label })).toBeFocused();
  await expect(row).not.toHaveAttribute("data-lineup-return");
  await expect(row).not.toHaveAttribute("tabindex");
});

test("public lineup returns to the exact shared credit and keeps the whole solo row actionable @flow @fixture", async ({ page, isMobile }) => {
  const startAt = Date.UTC(2027, 9, 15, 23);
  const hour = 3_600_000;
  const aurora = { label: "DJ Aurora", personSlug: "playwright-dj-aurora" };
  const guest = { label: "PSIBO", personSlug: "playwright-princess-starlight-interstellar-bassline" };
  await page.clock.setFixedTime(startAt + hour + 1);
  await page.addInitScript(event => localStorage.setItem("event-lineup-fixture-public", JSON.stringify(event)), {
    id: "mixed", slug: "mixed", title: "Shared lineup", startAt, endAt: startAt + 3 * hour,
    status: "scheduled", source: { sourceType: "community", label: "Fixture" },
    slots: [], participants: [], worlds: [], mediaLinks: [], authoredMediaLinks: [],
    lineup: [
      { key: "solo", position: 0, displayLabel: aurora.label, roleLabel: "DJ", startAt,
        performer: { slug: aurora.personSlug, displayName: aurora.label, imageUrl: "/seed/fixture-avatar-luma.svg" } },
      { key: "duo", position: 1, displayLabel: "PSIBO & DJ Aurora, with Guest", roleLabel: "DJ & VJ",
        startAt: startAt + hour, endAt: startAt + 2 * hour, authoredEndAt: startAt + 2 * hour, performers: [guest, aurora, { label: "Guest" }] },
      { key: "plain", position: 2, displayLabel: "Orbit", roleLabel: "DJ", startAt: startAt + 2 * hour },
      { key: "alias", position: 3, displayLabel: "Closing B2B", performers: [aurora, guest] },
    ],
  });
  await page.goto("/playwright/event-lineup");
  await page.getByRole("link", { name: "Lineup", exact: true }).press("Enter");
  await expect(page.locator("#event-lineup")).toBeFocused();
  const soloRow = page.locator('li[data-lineup-row="solo"]');
  const solo = soloRow.getByRole("link", { name: aurora.label, exact: true });
  const duo = page.locator('li[data-lineup-row="duo"]');
  const first = duo.getByRole("link", { name: guest.label, exact: true });
  const second = duo.getByRole("link", { name: aurora.label, exact: true });
  await expect(duo).toHaveAttribute("aria-current", "time");
  await expect(duo.getByRole("link")).toHaveCount(2);
  await expect(duo).toContainText("PSIBO & DJ Aurora, with Guest");
  await expect(page.getByText("Scheduled now", { exact: true })).toHaveCount(1);
  await expect(page.locator('li[data-lineup-row="plain"] a')).toHaveCount(0);
  await expect(page.locator('li[data-lineup-row="alias"]')).toHaveText("Closing B2B (DJ Aurora, PSIBO)");
  await expect(solo).toHaveAccessibleDescription(/^DJ .+ - .+$/);
  const rowBox = await soloRow.boundingBox();
  if (!rowBox) throw new Error("Missing solo lineup row");
  expect((await solo.boundingBox())?.width).toBe(rowBox.width);
  for (const link of [first, second]) {
    await expect(link).toHaveAccessibleDescription(/^Scheduled now DJ & VJ .+ - .+$/);
    const box = await link.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(await link.evaluate(el => el.getClientRects().length)).toBe(1);
  }

  if (isMobile) {
    const time = await duo.locator("time").first().boundingBox();
    const name = await first.boundingBox();
    if (!time || !name) throw new Error("Missing shared set time or link");
    expect(time.y + time.height).toBeLessThanOrEqual(name.y);
  }

  const position = { x: 3, y: 3 };
  if (isMobile) await first.tap({ position });
  else await first.click({ position });
  await expect(page).toHaveURL("/" + guest.personSlug, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Princess Starlight Interstellar Bassline Orchestra", level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/playwright\/event-lineup#event-lineup$/);
  await expect(first).toBeInViewport({ ratio: 1 });

  await first.focus();
  await page.keyboard.press("Tab");
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/" + aurora.personSlug, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: aurora.label, level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/playwright\/event-lineup#event-lineup$/);
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS("outline-style", "solid");
  await expect(second).toBeInViewport({ ratio: 1 });

  // A direct visit has neither a fragment nor a poster to trigger scroll restoration.
  await page.goto("/playwright/event-lineup");
  await second.press("Enter");
  await expect(page.getByRole("heading", { name: aurora.label, level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/playwright/event-lineup");
  await expect(second).toBeFocused();
  await expect(second).toBeInViewport({ ratio: 1 });
});
