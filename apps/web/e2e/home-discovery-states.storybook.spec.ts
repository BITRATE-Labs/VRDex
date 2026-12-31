import { decodeVisualImages } from "./image-readiness";
import { test, expect } from "@playwright/test";
import { prepareVisualPage, waitForVisualReady } from "./public-routes";
import { fullPageSnapshotOptions } from "./visual-page";

test("club rail controls follow overflow and keep keyboard focus at the ends @storybook-snapshot", async ({
  page,
}) => {
  await page.setViewportSize({ width: 485, height: 800 });
  await page.goto(
    "/iframe.html?id=home-discovery--two-clubs-no-events&viewMode=story",
  );
  const clubs = page.getByRole("group", { name: "Clubs", exact: true });
  const cards = clubs.getByTestId("discovery-club-card");
  await expect(cards).toHaveCount(2, { timeout: 20_000 });
  const rail = cards.first().locator("../..");
  const previous = clubs.getByRole("button", { name: "Previous clubs", exact: true });
  const next = clubs.getByRole("button", { name: "Next clubs", exact: true });
  const browse = clubs.getByRole("link", { name: "Browse", exact: true });

  await expect(next).toBeEnabled();
  await expect(previous).toBeDisabled();
  for (const arrow of [previous, next]) {
    const box = (await arrow.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await expect(arrow.locator("svg")).toBeVisible();
  }
  const disabledColor = await previous.evaluate(element => getComputedStyle(element).color);
  await expect(next).not.toHaveCSS("color", disabledColor);
  await expect(rail).toHaveAttribute("data-scroll-right", "");
  await expect(rail).toHaveCSS("mask-image", "none");
  await cards.first().getByRole("button").focus();
  await expect(rail).toHaveCSS("mask-image", "none");

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(rail).toHaveCSS("mask-image", "none");
    await expect(cards.first()).toBeInViewport({ ratio: 0.99 });
    // A sliver of the next card is the touch affordance, with no fade over the active item.
    await expect(cards.last()).toBeInViewport();
    await expect(cards.last()).not.toBeInViewport({ ratio: 0.2 });
    await clubs.getByRole("heading", { name: "Clubs", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(browse).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(next).toBeDisabled();
    await expect(next).toHaveCSS("color", disabledColor);
    await expect(next).toBeFocused();
    await expect(previous).toBeEnabled();
    await expect(cards.first()).not.toBeInViewport({ ratio: 0.2 });
    await expect(cards.last()).toBeInViewport({ ratio: 0.99 });
    const activeClub = cards.last().getByRole("link").first();
    await page.keyboard.press("Tab");
    await expect(activeClub).toBeFocused();
    await expect(cards.first()).not.toBeInViewport({ ratio: 0.2 });
    await next.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(previous).toBeFocused();
    await previous.press("Space");
    await expect(previous).toBeDisabled();
    await expect(next).toBeEnabled();
  }

  // Native scrolling updates the same controls.
  await rail.evaluate((element) => element.scrollTo(element.scrollWidth, 0));
  await expect(rail).toHaveAttribute("data-scroll-left", "");
  await expect(rail).not.toHaveAttribute("data-scroll-right", "");
  await expect(next).toBeDisabled();
  await expect(rail).toHaveCSS("mask-image", "none");

  await browse.focus();
  await page.keyboard.press("Tab");
  await expect(previous).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cards.last().getByRole("link").first()).toBeFocused();
  await previous.focus();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(next).toHaveCount(0);
  await expect(previous).toHaveCount(0);
  await expect(rail).toHaveCSS("mask-image", "none");
  await expect(cards.last().getByRole("link").first()).toBeFocused();

  await page.setViewportSize({ width: 320, height: 800 });
  for (const story of ["one-club-no-events", "empty", "loading"]) {
    await page.goto(`/iframe.html?id=home-discovery--${story}&viewMode=story`);
    await expect(page.getByRole("heading", { name: "Discover", exact: true })).toBeVisible();
    await expect(next).toHaveCount(0);
    await expect(previous).toHaveCount(0);
    if (story === "loading") {
      const artwork = page.locator('#discovery-clubs-rail [class*="clubArtwork_"]').first();
      await expect(artwork).toBeVisible();
      const bounds = (await artwork.boundingBox())!;
      expect(bounds.height).toBeCloseTo(bounds.width, 0);
    }
  }
});

test("enlarged event cards keep the title, time and action clear of the rail edges @storybook-snapshot", async ({ page, isMobile }) => {
  await page.goto("/iframe.html?id=home-discovery--two-events-no-clubs&viewMode=story");
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  const rail = page.locator("#discovery-events-rail");
  const cards = rail.getByTestId("discovery-event-card");
  const next = page.getByRole("button", { name: "Next events", exact: true });
  await expect(cards).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(next).toBeEnabled();
    await expect(rail).toHaveCSS("mask-image", "none");
    const first = cards.first();
    const title = first.getByRole("link", { name: "ORBIT", exact: true });
    expect(await title.evaluate((link) => link.getClientRects().length)).toBe(1);
    const time = first.locator("time");
    const action = first.getByRole("button", { name: "Interested: ORBIT", exact: true });
    await expect(action).toBeVisible();
    const timeBox = (await time.boundingBox())!;
    const actionBox = (await action.boundingBox())!;
    expect(actionBox.y).toBeGreaterThanOrEqual(timeBox.y + timeBox.height);
    if (isMobile) await next.tap();
    else await next.press("Enter");
    await expect(next).toBeDisabled();
    await expect(cards.last().getByRole("heading")).toBeInViewport({ ratio: 0.99 });
    const previous = page.getByRole("button", { name: "Previous events", exact: true });
    if (isMobile) await previous.tap();
    else await previous.press("Enter");
    await expect(previous).toBeDisabled();
    await expect(title).toBeInViewport({ ratio: 0.99 });
  }
});

test("missing or failed artwork keeps the logo linked without duplicating the club name", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 840 });
  await page.route("https://example.invalid/broken.png", (route) => route.abort());

  for (const state of ["missing-artwork", "broken-artwork"]) {
    await page.goto(`/iframe.html?id=home-discovery--${state}&viewMode=story`);
    const card = page.getByTestId("discovery-club-card").first();
    const title = card.getByRole("heading").getByRole("link", { name: "Prism Collective", exact: true });
    const artwork = card.locator('[class*="clubArtwork_"]').first();
    await expect(title).toBeVisible();
    await expect(artwork).toHaveText("PC");
    await expect(artwork.locator("img")).toHaveCount(0);
    await expect(card.getByText("Prism Collective", { exact: true })).toHaveCount(1);
    await expect(card.getByRole("link")).toHaveCount(1);
    const [tile, name] = await Promise.all([artwork.boundingBox(), title.boundingBox()]);
    if (!tile || !name) throw new Error("Missing club name or artwork");
    expect(name.x).toBeGreaterThanOrEqual(tile.x + tile.width);
    await artwork.scrollIntoViewIfNeeded();
    const logoHref = await artwork.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2)?.closest("a")?.getAttribute("href");
    });
    expect(logoHref).toBe("/prism");

    await title.focus();
    await page.keyboard.press("Tab");
    const favorite = card.getByRole("button", { name: /favorite: Prism Collective$/i });
    await expect(favorite).toBeFocused();
    await favorite.click({ trial: true });
  }
});

for (const state of [
  "mixed",
  "one-event-two-clubs",
  "cold-start",
  "sparse",
  "empty",
  "one-club-no-events",
  "two-clubs-no-events",
  "two-events-no-clubs",
  "partial",
  "failed",
  "loading",
  "missing-artwork",
  "missing-public-genres",
  "long-custom-labels",
]) {
  test(`discovery ${state} presentation @storybook-snapshot`, async ({
    page,
    isMobile,
  }) => {
    await prepareVisualPage(page);
    await page.goto(`/iframe.html?id=home-discovery--${state}&viewMode=story`);
    await expect(
      page.getByRole("heading", { name: "Discover", exact: true }),
    ).toBeVisible();
    await waitForVisualReady(page);
    if (state === "loading") {
      await expect(page.getByRole("status").getByText("Loading", { exact: true })).toBeVisible();
    }
    if (!isMobile && state === "one-event-two-clubs") {
      const event = page.getByRole("link", { name: "Open ORBIT", exact: true });
      const clubs = page.getByTestId("discovery-club-card");
      await expect(page.getByTestId("discovery-event-card")).toHaveCount(1);
      await expect(clubs).toHaveCount(2);
      const viewport = page.viewportSize()!;
      const compactCard = (await page.getByTestId("discovery-event-card").boundingBox())!;
      const compactClubs = (await clubs.first().boundingBox())!;
      expect(compactCard.width).toBeCloseTo(compactClubs.width);
      expect(compactCard.y).toBeCloseTo(compactClubs.y);
      await page.setViewportSize({ width: 1280, height: viewport.height });
      const eventBounds = (await page.getByTestId("discovery-event-card").boundingBox())!;
      const firstClub = (await clubs.first().boundingBox())!;
      const secondClub = (await clubs.last().boundingBox())!;
      expect(eventBounds.width).toBeCloseTo(firstClub.width);
      expect(eventBounds.width).toBeCloseTo(secondClub.width);
      expect(firstClub.x - eventBounds.x - eventBounds.width).toBe(24);
      expect(firstClub.y).toBeCloseTo(eventBounds.y);
      expect(secondClub.y + secondClub.height).toBeCloseTo(eventBounds.y + eventBounds.height, 0);
      const browse = page.getByRole("link", { name: "Browse", exact: true });
      const browseBounds = (await browse.boundingBox())!;
      expect(browseBounds.x + browseBounds.width).toBeLessThan(firstClub.x);
      await event.focus();
      await expect(event).toBeFocused();
      await event.blur();
      await page.setViewportSize(viewport);
    }
    if (state === "mixed") {
      const event = page.getByTestId("discovery-event-card").first();
      const interest = event.getByRole("button", { name: /^Interested:/ });
      const favorite = page.getByTestId("discovery-club-card").getByRole("button", { name: /^Favorite:/ }).first();
      const visualLabel = interest.getByText("Interested", { exact: true });
      await expect(visualLabel).toHaveAttribute("aria-hidden", "true");
      await expect(visualLabel).toBeVisible();
      await expect(interest).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
      await expect(favorite.locator("svg")).toBeVisible();
      for (const action of [interest, favorite]) {
        const bounds = (await action.boundingBox())!;
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
      }
      await expect(interest).toHaveCSS("opacity", "1");
      const artwork = (await event.getByRole("link", { name: /^Open / }).boundingBox())!;
      const action = (await interest.boundingBox())!;
      const caption = (await event.locator("p").first().boundingBox())!;
      expect(caption.x).toBeGreaterThan(artwork.x + artwork.width);
      expect(action.x).toBeGreaterThan(artwork.x + artwork.width);
      expect(action.y).toBeGreaterThanOrEqual(caption.y + caption.height);
      expect(action.y + action.height).toBeLessThanOrEqual(artwork.y + artwork.height);
      const nextArtwork = (await page.getByTestId("discovery-event-card").nth(1).getByRole("link", { name: /^Open / }).boundingBox())!;
      expect(artwork.y).toBeCloseTo(nextArtwork.y);
      expect(artwork.width).toBeCloseTo(nextArtwork.width);
    }
    if (state.includes("-no-")) {
      const emptyName = state.endsWith("-no-events") ? "Events" : "Clubs";
      const populatedName = emptyName === "Events" ? "Clubs" : "Events";
      const empty = page.getByRole("group", { name: emptyName, exact: true });
      const populated = page.getByRole("group", { name: populatedName, exact: true });
      const status = empty.getByText(`No ${emptyName.toLowerCase()}`, { exact: true });
      await expect(status).toBeVisible();
      const groups = page.getByRole("region", { name: "Discover" }).getByRole("group");
      await expect(groups.first()).toHaveAccessibleName(populatedName);
      await expect(groups.last()).toHaveAccessibleName(emptyName);
      const emptyBounds = (await empty.boundingBox())!;
      const populatedBounds = (await populated.boundingBox())!;
      expect(emptyBounds.y).toBeGreaterThanOrEqual(populatedBounds.y + populatedBounds.height);
      expect(emptyBounds.height).toBeLessThan(60);
      const browse = populated.getByRole("link", { name: "Browse", exact: true });
      await expect(browse).toHaveAttribute("href", "/discovery");
      const bounds = (await browse.boundingBox())!;
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      const heading = (await populated.getByRole("heading", { name: populatedName, exact: true }).boundingBox())!;
      expect(bounds.x).toBeGreaterThan(heading.x + heading.width);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(populatedBounds.x + populatedBounds.width);
    }
    await decodeVisualImages(page.locator("img"));
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    await expect(page).toHaveScreenshot(
      `home-discovery-state-${state}.png`,
      fullPageSnapshotOptions(),
    );
    if (state === "mixed") {
      const events = page.getByTestId("discovery-event-card");
      const event = events.first();
      await event.getByRole("link", { name: "ORBIT", exact: true }).focus();
      await page.keyboard.press("Tab");
      await expect(event.getByRole("link", { name: "Prism Collective" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(event.getByRole("link", { name: "Aurora" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(event.getByRole("button", { name: "Interested: ORBIT" })).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(events.nth(1).getByRole("link", { name: "Low Tide", exact: true })).toBeFocused();
    }
  });
}
