import { expect, test } from "@playwright/test";
import { PREFERENCE_STORAGE_KEY } from "../src/lib/timeline/preference-storage";
import { waitForPublicSearchHydration } from "./public-search-fixture";

const club = "fixture-profile-afterglow";
const dj = "fixture-profile-dj-aurora";
const path = "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions";
const artistSelector = `main a[data-discovery-result^="upcoming_events:${path}:slot:"]`;

test("Discovery uses local club and DJ favorites and restores the filtered keyboard result on Back @flow @fixture", async ({ page, isMobile }) => {
  // Match fetchDiscovery's fixture clock so an expired schedule doesn't trigger
  // a router refresh during the filter change or Back navigation.
  await page.clock.setFixedTime(Date.UTC(2025, 0, 1, 12));
  await page.goto("/discovery");
  await waitForPublicSearchHydration(page);
  const filter = page.getByRole("button", { name: "Favorites only" });
  const event = page.locator(`main a[data-discovery-result="upcoming_events:${path}"]`);
  const host = page.locator(`main a[data-discovery-result="upcoming_events:${path}:host"]`);
  const artist = page.locator(artistSelector);
  await expect(filter).toHaveCount(0);
  await expect(event).toBeVisible();

  const update = (ids: string[]) => page.evaluate(({ key, ids }) => {
    const newValue = JSON.stringify({ version: 1, plan: [], favoriteProfileIds: ids });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
  }, { key: PREFERENCE_STORAGE_KEY, ids });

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
  await expect(page.getByRole("link", { name: "Add event", exact: true })).toBeVisible();
  const clear = page.getByRole("button", { name: "Clear filter" });
  await clear.press("Enter");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/\/discovery$/);
  await expect(event).toBeVisible();
  await update([]);
  await expect(filter).toHaveCount(0);
});

test("Discovery keeps a filtered keyboard result when a reload replaces history during hydration @flow @fixture", async ({ page }) => {
  await page.clock.setFixedTime(Date.UTC(2025, 0, 1, 12));
  await page.addInitScript(({ key, dj, artistSelector }) => {
    localStorage.setItem(key, JSON.stringify({ version: 1, plan: [], favoriteProfileIds: [dj] }));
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
  }, { key: PREFERENCE_STORAGE_KEY, dj, artistSelector });
  await page.goto("/discovery?favorites=1");
  const artist = page.locator(artistSelector);
  await artist.evaluate(link => {
    history.replaceState({ ...history.state, vrdexDiscoveryResultFocus: link.getAttribute("data-discovery-result") }, "");
  });
  await page.reload();
  await expect(artist).toBeFocused();
  await expect(artist).toBeInViewport();
});

test("Discovery lets a visitor clear the favorites filter on an empty schedule @flow @fixture", async ({ page, isMobile }) => {
  await page.addInitScript(({ key, club }) => {
    localStorage.setItem(key, JSON.stringify({ version: 1, plan: [], favoriteProfileIds: [club] }));
  }, { key: PREFERENCE_STORAGE_KEY, club });
  await page.goto("/discovery?fixture=empty-schedule&favorites=1&source=test#discovery-events");
  await waitForPublicSearchHydration(page);
  const clear = page.getByRole("button", { name: "Clear filter" });
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Favorites only" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add event", exact: true })).toBeVisible();
  if (isMobile) await clear.tap();
  else await clear.press("Enter");
  await expect(page).toHaveURL(/\/discovery\?fixture=empty-schedule&source=test#discovery-events$/);
  await expect(page.getByRole("heading", { name: "Upcoming events" })).toBeFocused();
  await expect(clear).toHaveCount(0);
  await expect(page.getByText("No events", { exact: true })).toBeVisible();
});

test("Discovery lets an anonymous visitor clear a shared filter with no local favorites @flow @fixture", async ({ page, isMobile }) => {
  await page.goto("/discovery?favorites=1&source=test");
  const clear = page.getByRole("button", { name: "Clear filter" });
  await expect(clear).toBeVisible();
  if (isMobile) await clear.tap();
  else await clear.click();
  await expect(page).toHaveURL(/\/discovery\?source=test$/);
  await expect(page.getByRole("heading", { name: "Upcoming events" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Favorites only" })).toHaveCount(0);
  await expect(page.locator(`main a[data-discovery-result="upcoming_events:${path}"]`)).toBeVisible();
});
