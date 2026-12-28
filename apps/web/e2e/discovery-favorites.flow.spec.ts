import { expect, test, type Page } from "@playwright/test";
import { PREFERENCE_STORAGE_KEY } from "../src/lib/timeline/preference-storage";
import { waitForPublicSearchHydration } from "./public-search-fixture";

const club = "fixture-profile-afterglow";
const dj = "fixture-profile-dj-aurora";
const eventKey = "upcoming_events:/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions";
const artistSelector = `main a[data-discovery-result^="${eventKey}:slot:"]`;
// Match the fixture clock so the schedule stays valid across navigation.
const now = Date.UTC(2025, 0, 1, 12);
const preferences = (favoriteProfileIds: string[]) => ({
  key: PREFERENCE_STORAGE_KEY, newValue: JSON.stringify({ version: 1, plan: [], favoriteProfileIds }),
});

function discovery(page: Page) {
  return {
    filter: page.getByRole("button", { name: "Favorites only" }),
    clear: page.getByRole("button", { name: "Clear filter" }),
    event: page.locator(`main a[data-discovery-result="${eventKey}"]`),
    add: page.getByRole("link", { name: "Add event", exact: true }),
    heading: page.getByRole("heading", { name: "Upcoming events" }),
  };
}

test("Discovery uses local club and DJ favorites and restores the filtered keyboard result on Back @flow @fixture", async ({ page, isMobile }) => {
  await page.clock.setFixedTime(now);
  await page.goto("/discovery");
  await waitForPublicSearchHydration(page);
  const { filter, event, clear, add } = discovery(page);
  const host = page.locator(`main a[data-discovery-result="${eventKey}:host"]`);
  const artist = page.locator(artistSelector);
  await expect(filter).toHaveCount(0);
  await expect(event).toBeVisible();

  const update = (ids: string[]) => page.evaluate(({ key, newValue }) => {
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
  }, preferences(ids));

  await update([club]);
  if (isMobile) await filter.tap();
  else await filter.press("Enter");
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/discovery\?favorites=1$/);
  await expect(event).toHaveCount(1);
  await expect(host).toHaveAttribute("href", "/playwright-afterglow-social");

  // The final preference can be the one that matches.
  await update([...Array.from({ length: 499 }, (_, i) => `other-${i}`), dj]);
  await expect(artist).toHaveAttribute("href", "/playwright-dj-aurora");
  await artist.scrollIntoViewIfNeeded();
  await artist.focus();
  await expect(artist).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/playwright-dj-aurora$/, { waitUntil: "commit" });
  await expect(page.getByRole("heading", { level: 1, name: "DJ Aurora", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/discovery\?favorites=1$/);
  // A full document return can render the filter before the cards hydrate.
  await expect(artist).toBeVisible({ timeout: 15_000 });
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(artist).toBeFocused();
  await expect(artist).toBeInViewport();

  await update([club, dj]);
  await expect(event).toHaveCount(1);
  await update(["other"]);
  await expect(event).toHaveCount(0);
  await expect(page.getByText("No events from favorite communities or performers")).toBeVisible();
  await expect(add).toBeVisible();
  await clear.press("Enter");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/\/discovery$/);
  await expect(event).toBeVisible();
  await update([]);
  await expect(filter).toHaveCount(0);
});

test("Discovery keeps a filtered keyboard result when a reload replaces history during hydration @flow @fixture", async ({ page }) => {
  await page.clock.setFixedTime(now);
  await page.addInitScript(({ key, newValue, artistSelector }) => {
    localStorage.setItem(key, newValue);
    if (!history.state?.vrdexDiscoveryResultFocus) return;
    // Simulate a router refresh dropping custom state as the returning cards mount.
    const refresh = new MutationObserver(() => {
      if (!document.querySelector(artistSelector)) return;
      refresh.disconnect();
      const state = { ...history.state };
      delete state.vrdexDiscoveryResultFocus;
      history.replaceState(state, "");
    });
    refresh.observe(document, { childList: true, subtree: true });
  }, { ...preferences([dj]), artistSelector });
  await page.goto("/discovery?favorites=1");
  const artist = page.locator(artistSelector);
  await artist.evaluate(link => {
    history.replaceState({ ...history.state, vrdexDiscoveryResultFocus: link.getAttribute("data-discovery-result") }, "");
  });
  await page.reload();
  await expect(artist).toBeFocused();
  await expect(artist).toBeInViewport();
});

for (const fixture of ["empty-schedule", "no-credits", ""]) {
  test(`Discovery clears a shared filter with ${fixture || "no local favorites"} @flow @fixture`, async ({ page, isMobile }) => {
    await page.clock.setFixedTime(now);
    if (fixture) await page.addInitScript(({ key, newValue }) => localStorage.setItem(key, newValue), preferences([club]));
    const path = fixture ? "/discovery?fixture=" + fixture + "&" : "/discovery?";
    const suffix = fixture ? "source=test#discovery-events" : "source=test";
    await page.goto(path + "favorites=1&" + suffix);
    await waitForPublicSearchHydration(page);
    const { clear, filter, heading, add, event } = discovery(page);
    const result = fixture === "empty-schedule" ? page.getByText("No events", { exact: true }) : event;
    await expect(result).toBeVisible({ visible: !!fixture });
    if (fixture) await expect(filter).toHaveCount(0);
    await expect(add).toBeVisible();
    await expect(clear).toBeVisible();
    await page.evaluate(() => history.replaceState({ ...history.state, vrdexDiscoveryResultScroll: 10 }, ""));
    if (isMobile) await clear.tap();
    else await clear.press("Enter");
    await expect(page).toHaveURL(path + suffix);
    await expect(heading).toBeFocused();
    await expect(filter).toHaveCount(0);
    await expect(clear).toHaveCount(0);
    await expect(result).toBeVisible();
    expect(await page.evaluate(() => history.state.vrdexDiscoveryResultScroll)).toBe(10);
  });
}
