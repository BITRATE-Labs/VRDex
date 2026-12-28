import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import sharp from "sharp";
import type { PublicEventShareCard } from "../../../convex/_eventShareCard";
import { ANALYTICS_OFFER_KEY } from "../src/lib/analytics-preference";
import { eventShareRevision } from "../src/lib/event-share-card";
import {
  capturedRoutes,
  prepareVisualPage,
  productionSmokeRoutes,
  visualProfilePaths,
} from "./public-routes";
import { registerAccountEntry } from "./public-routes-account";
import { registerProfileSmoke } from "./public-routes-profile";
import { registerLookupSmoke } from "./public-routes-lookup";

const routes = process.env.PLAYWRIGHT_BASE_URL ? productionSmokeRoutes : capturedRoutes;
const isHostedRun = Boolean(process.env.PLAYWRIGHT_BASE_URL);
const eventShareImageFixtures = [
  {
    name: "event-open-graph-image-no-artwork",
    event: {
      slug: "playwright-event-share-no-artwork",
      communitySlug: "playwright-afterglow-social",
      communityName: "Afterglow Social",
      title: "Night Shift",
      startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
      timezone: "America/New_York",
      status: "scheduled",
    },
  },
  {
    name: "event-open-graph-image-cancelled-long",
    event: {
      slug: "playwright-event-share-cancelled-long",
      communitySlug: "playwright-afterglow-social",
      communityName: "Afterglow Social",
      title: "Afterglow Harbor Sessions Presents an Extra Long Community Showcase Night",
      startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
      timezone: "America/New_York",
      status: "cancelled",
    },
  },
  {
    name: "event-open-graph-image-long-community",
    event: {
      slug: "playwright-event-share-long-community",
      communitySlug: "playwright-afterglow-social",
      communityName: "A".repeat(80),
      title: "Night Shift",
      startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
      timezone: "America/New_York",
      status: "scheduled",
    },
  },
] as const satisfies ReadonlyArray<{ name: string; event: PublicEventShareCard }>;

test.beforeEach(async ({ page }) => {
  await prepareVisualPage(page);
});

for (const route of routes) {
  test(`${route.name} renders`, async ({ page }) => {
    await page.goto(route.path);
    await route.expectPage(page);
  });
}

test("public world artwork loads without JavaScript", async ({ browser, baseURL }) => {
  test.skip(isHostedRun, "The world artwork uses a local fixture.");
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto("/playwright-neon-harbor");
    const artwork = page.locator('img[src="/api/e2e/fixture-assets/fixture-neon-harbor-world-image"]').first();
    await expect.poll(() => artwork.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(artwork).toHaveCSS("opacity", "1");
  } finally {
    await context.close();
  }
});

test("featured world fits the narrow discovery viewport", async ({ page }) => {
  test.skip(isHostedRun, "The featured world card uses a local fixture.");

  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/discovery");
  const compactSearch = page.getByRole("main").getByRole("button", { name: "Search VRDex", exact: true });
  await expect(compactSearch).toHaveCSS("width", "44px");
  await expect(compactSearch).toHaveCSS("height", "44px");

  const card = page.getByRole("article").filter({
    has: page.getByRole("heading", { name: "Neon Harbor", exact: true }),
  });
  await expect(card.getByRole("link", { name: "Neon Harbor", exact: true })).toHaveAttribute("href", "/playwright-neon-harbor");
  await expect(card.getByText("Next event", { exact: true })).toBeVisible();
  const nextEvent = card.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  await expect(nextEvent).toHaveAttribute("href", "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions");
  await expect.poll(async () => (await nextEvent.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expect(card.locator("time")).toBeHidden();
  expect(await card.evaluate((link) => link.getBoundingClientRect().right)).toBeLessThanOrEqual(320);
  const synopsis = card.locator("p").first();
  await expect(synopsis).toBeInViewport();
  expect(await synopsis.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0].bottom;
  })).toBeLessThanOrEqual(760);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(320);

  await nextEvent.click();
  await page.waitForURL("/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions", { waitUntil: "commit" });
  await page.goBack();
  await card.click({ position: { x: 8, y: 8 } });
  await page.waitForURL("/playwright-neon-harbor", { waitUntil: "commit" });
  await page.goBack();

  await page.setViewportSize({ width: 1280, height: 900 });
  const search = page.getByRole("main").getByRole("button", { name: "Search VRDex", exact: true });
  await expect(search.locator("svg")).toBeVisible();
  await expect(search).toHaveCSS("width", "56px");
  await expect(search).toHaveCSS("height", "56px");
  await expect(card.locator("time")).toBeVisible();
  await expect(card.getByText(/by Afterglow Social/)).toBeVisible();
});

test("mobile discovery keeps Add event alongside the populated upcoming heading", async ({ page }) => {
  test.skip(isHostedRun, "The populated event schedule uses a local fixture.");

  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/discovery");

  const heading = page.getByRole("heading", { name: "Upcoming events", exact: true });
  const section = heading.locator("xpath=ancestor::section[1]");
  const addEvent = section.getByRole("link", { name: "Add event", exact: true });
  const event = section.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  const performer = section.getByRole("link", { name: "DJ Aurora", exact: true });
  await expect(addEvent).toHaveAttribute("href", "/events/new");
  await expect(event).toBeVisible();
  const localStart = event.locator("xpath=ancestor::article[1]").locator("time").first();
  await expect(localStart).toHaveAttribute("datetime", "2026-06-15T02:00:00.000Z");
  await expect(localStart.locator("span.whitespace-nowrap").first()).toHaveCSS("white-space", "nowrap");

  await expect(heading).toBeVisible();
  await expect(addEvent).toBeVisible();
  const [headingBounds, actionBounds] = await Promise.all([heading.boundingBox(), addEvent.boundingBox()]);
  if (!headingBounds || !actionBounds) throw new Error("Missing Discovery event header bounds");
  expect(actionBounds.height).toBeGreaterThanOrEqual(44);
  expect(actionBounds.x).toBeGreaterThanOrEqual(headingBounds.x + headingBounds.width);
  expect(actionBounds.y).toBeLessThan(headingBounds.y + headingBounds.height);
  expect(headingBounds.y).toBeLessThan(actionBounds.y + actionBounds.height);

  const host = section.getByRole("link", { name: "Afterglow Social", exact: true });
  await expect(host).toHaveAttribute("href", "/playwright-afterglow-social");
  await expect(section.getByRole("heading", { name: "Lineup" })).toBeVisible();
  await expect(section.locator('a[href$="#event-lineup"]')).toHaveCount(0);
  const [eventBounds, hostBounds, performerBounds] = await Promise.all([event.boundingBox(), host.boundingBox(), performer.boundingBox()]);
  if (!eventBounds || !hostBounds || !performerBounds) throw new Error("Missing Discovery event link bounds");
  expect(eventBounds.width).toBeGreaterThanOrEqual(44);
  expect(eventBounds.height).toBeGreaterThanOrEqual(44);
  expect(hostBounds.width).toBeGreaterThanOrEqual(44);
  expect(hostBounds.height).toBeGreaterThanOrEqual(44);
  expect(performerBounds.width).toBeGreaterThanOrEqual(44);
  expect(performerBounds.height).toBeGreaterThanOrEqual(44);
  expect(eventBounds.y + eventBounds.height).toBeLessThanOrEqual(hostBounds.y);
  expect(hostBounds.y + hostBounds.height).toBeLessThanOrEqual(performerBounds.y);
  await addEvent.focus();
  await page.keyboard.press("Tab");
  await expect(event).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(host).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(performer).toBeFocused();
});

test.describe("Discovery event date at enlarged text", () => {
  test.use({ timezoneId: "Australia/Adelaide", viewport: { width: 320, height: 760 } });

  test("a long UTC offset can wrap without splitting the clock time", async ({ page }) => {
    test.skip(isHostedRun, "The populated event schedule uses a local fixture.");
    await page.goto("/discovery");
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    const card = page.getByRole("article").filter({
      has: page.getByRole("heading", { name: "Afterglow Harbor Sessions", exact: true }),
    });
    const time = card.locator("time").first();
    await expect(time).toHaveText(/11:30 AM GMT\+9:30/);
    await page.evaluate(() => document.fonts.ready);
    await expect(time.getByText("11:30 AM", { exact: true })).toHaveCSS("white-space", "nowrap");
    expect(await card.evaluate((article) => article.scrollWidth <= article.clientWidth)).toBe(true);
  });
});

test("mobile discovery jumps to the directory without hiding the heading", async ({ page }) => {
  test.skip(isHostedRun, "The populated discovery directory uses a local fixture.");

  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/discovery");

  const shortcuts = page.getByRole("navigation", { name: "Discovery categories" });
  await expect(shortcuts.getByRole("link")).toHaveText(["People", "Communities", "Worlds"]);
  const communities = shortcuts.getByRole("link", { name: "Communities" });
  const heading = page.getByRole("heading", { name: "Communities", exact: true });
  const header = page.getByRole("banner");
  const firstProfile = heading.locator("..").getByRole("link").first();

  await expect(firstProfile).toBeVisible();
  await communities.press("Enter");
  await expect(page).toHaveURL(/#communities$/);
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  const [headingBounds, headerBounds] = await Promise.all([heading.boundingBox(), header.boundingBox()]);
  if (!headingBounds || !headerBounds) throw new Error("Missing discovery heading or header bounds");
  expect(headingBounds.y).toBeGreaterThanOrEqual(headerBounds.y + headerBounds.height);

  await page.keyboard.press("Tab");
  await expect(firstProfile).toBeFocused();

  await page.setViewportSize({ width: 1279, height: 900 });
  await expect(shortcuts).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(shortcuts).toBeHidden();
});

test("mobile discovery aligns directory titles while showing both artwork assets", async ({ page }) => {
  test.skip(isHostedRun, "The populated discovery directory uses a local fixture.");

  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/discovery");

  const people = page.getByRole("heading", { name: "People", exact: true }).locator("xpath=ancestor::section[1]");
  const aurora = people.getByText("DJ Aurora", { exact: true });
  const card = aurora.locator("xpath=ancestor::a[1]");
  await expect(card).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(card.getByRole("img", { name: "DJ Aurora", exact: true })).toBeVisible();
  await expect(card.getByRole("img", { name: "DJ Aurora logo", exact: true })).toBeVisible();

  const titles = [aurora, ...["BASICBIT", "Moth"].map((name) => people.getByText(name, { exact: true }))];
  const leftEdges = await Promise.all(titles.map((title) => title.evaluate((node) => node.getBoundingClientRect().left)));
  expect(new Set(leftEdges).size).toBe(1);
});

test("discovery puts a single event and featured world beside each other at xl", async ({ page }) => {
  test.skip(isHostedRun, "The single event and featured world use a local fixture.");

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/discovery");

  const events = page.getByRole("heading", { name: "Upcoming events", exact: true }).locator("xpath=ancestor::section[1]");
  const worlds = page.getByRole("heading", { name: "Featured worlds", exact: true }).locator("xpath=ancestor::section[1]");
  const event = events.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  const performer = events.getByRole("link", { name: "DJ Aurora", exact: true });
  const world = worlds.getByRole("link", { name: "Neon Harbor", exact: true });
  const nextEvent = worlds.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  await expect(event).toHaveAttribute("href", "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions");
  await expect(performer).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(world).toHaveAttribute("href", "/playwright-neon-harbor");
  await expect(performer).toHaveCSS("text-decoration-line", "underline");
  await expect(world.getByText("Neon Harbor", { exact: true })).toHaveCSS("text-decoration-line", "underline");
  const main = page.getByRole("main");
  const heading = main.getByRole("heading", { name: "Discover VR", exact: true });
  const search = main.getByRole("combobox", { name: "Search VRDex", exact: true });
  const [titleBox, inputBox] = await Promise.all([heading.boundingBox(), search.boundingBox()]);
  if (!titleBox || !inputBox) throw new Error("Missing Discovery search bounds");
  expect(inputBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  expect(inputBox.width).toBeGreaterThan(titleBox.width * 0.8);
  const eventTitleSize = await event.evaluate((element) => getComputedStyle(element).fontSize);
  await expect(world.getByText("Neon Harbor", { exact: true })).toHaveCSS("font-size", eventTitleSize);
  await world.focus();
  await page.keyboard.press("Tab");
  await expect(nextEvent).toBeFocused();

  const [eventSection, worldSection] = await Promise.all([events.boundingBox(), worlds.boundingBox()]);
  if (!eventSection || !worldSection) throw new Error("Missing Discovery section bounds");
  expect(worldSection.y).toBe(eventSection.y);
  expect(worldSection.x).toBeGreaterThan(eventSection.x + eventSection.width);
  expect(eventSection.width).toBeGreaterThan(worldSection.width);

  await page.setViewportSize({ width: 320, height: 760 });
  const [mobileEvents, mobileWorlds] = await Promise.all([events.boundingBox(), worlds.boundingBox()]);
  if (!mobileEvents || !mobileWorlds) throw new Error("Missing mobile Discovery section bounds");
  expect(mobileWorlds.y).toBeGreaterThanOrEqual(mobileEvents.y + mobileEvents.height);
  expect(mobileWorlds.x).toBe(mobileEvents.x);
  expect(mobileWorlds.width).toBe(mobileEvents.width);
});

registerAccountEntry(isHostedRun);

test("OpenAPI YAML document is served", async ({ page }) => {
  const response = await page.request.get("/api/v0/openapi.yaml");

  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toContain("application/yaml");

  const body = await response.text();

  expect(body).toContain("openapi: 3.1.0");
  expect(body).toContain("/api/v0/openapi.yaml:");
});

test("profile links expose Discord-ready metadata and a generated image", async ({ page }, testInfo) => {
  test.skip(isHostedRun, "The deterministic profile metadata fixture is local-only.");

  await page.goto("/playwright-dj-aurora");

  await expect(page).toHaveTitle("DJ Aurora | VRDex");
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
    "content",
    "DJ Aurora | VRDex",
  );
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    "content",
    "Melodic house sets for late-night VRChat floors.",
  );
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
    "content",
    /\/playwright-dj-aurora$/,
  );

  const imageUrl = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(imageUrl).not.toBeNull();

  const rasterFixture = await page.request.get(
    "/api/e2e/fixture-assets/fixture-aurora-profile-image-raster",
  );
  expect(rasterFixture.ok()).toBe(true);
  expect(rasterFixture.headers()["content-type"]).toContain("image/jpeg");
  expect(Array.from((await rasterFixture.body()).subarray(0, 3))).toEqual([
    0xff, 0xd8, 0xff,
  ]);

  const imageRequestUrl = new URL(imageUrl!);
  imageRequestUrl.searchParams.set("fixture", "raster-avatar");
  const imageResponse = await page.request.get(imageRequestUrl.href);
  expect(imageResponse.ok()).toBe(true);
  expect(imageResponse.headers()["content-type"]).toContain("image/png");
  const imageBody = await imageResponse.body();
  expect(imageBody.byteLength).toBeGreaterThan(1_000);
  const profileOpenGraphImagePath = testInfo.outputPath("profile-open-graph-image.png");
  await writeFile(profileOpenGraphImagePath, imageBody);
  await testInfo.attach("profile-open-graph-image", {
    path: profileOpenGraphImagePath,
    contentType: "image/png",
  });
  const renderedPixels = await sharp(imageBody).ensureAlpha().raw().toBuffer();
  let rasterFixturePixelCount = 0;
  for (let offset = 0; offset < renderedPixels.length; offset += 4) {
    if (
      Math.abs(renderedPixels[offset]! - 0xd6) <= 12 &&
      Math.abs(renderedPixels[offset + 1]! - 0x6a) <= 12 &&
      Math.abs(renderedPixels[offset + 2]! - 0x4d) <= 12
    ) {
      rasterFixturePixelCount += 1;
    }
  }
  expect(rasterFixturePixelCount).toBeGreaterThan(1_000);

  const maxContentImage = await page.request.get("/playwright-max-share-card/opengraph-image");
  expect(maxContentImage.ok()).toBe(true);
  await testInfo.attach("profile-open-graph-image-max-content", {
    body: await maxContentImage.body(),
    contentType: "image/png",
  });

  const invalidSlugImage = await page.request.get("/not_valid/opengraph-image");
  expect(invalidSlugImage.status()).toBe(404);

  const missingSlugImage = await page.request.get("/scanner-unique-123/opengraph-image");
  expect(missingSlugImage.status()).toBe(404);

  // Events have a community-scoped, revision-bound image route, covered below.
  const bareEventImage = await page.request.get("/playwright-afterglow-harbor-sessions/opengraph-image");
  expect(bareEventImage.status()).toBe(404);

  for (const entitySlug of [
    "playwright-neon-harbor",
    "playwright-afterglow-social",
  ]) {
    const entityImage = await page.request.get(`/${entitySlug}/opengraph-image`);
    expect(entityImage.status()).toBe(200);
    expect(entityImage.headers()["content-type"]).toContain("image/png");
  }
});

test("event links expose community-scoped metadata and a poster share image", async ({ page }, testInfo) => {
  test.skip(isHostedRun, "The deterministic event metadata fixture is local-only.");

  await page.goto(visualProfilePaths.eventPath);

  await expect(page).toHaveTitle("Afterglow Harbor Sessions | VRDex");
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
    "content",
    "Afterglow Harbor Sessions | VRDex",
  );
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    "content",
    "Late-night harbor club session with house, trance, and warm social energy.",
  );
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
    "content",
    /\/playwright-afterglow-social\/events\/playwright-afterglow-harbor-sessions$/,
  );

  const imageUrl = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(imageUrl).not.toBeNull();
  expect(imageUrl).toMatch(/\/opengraph-image\?revision=[0-9a-f]{16}$/);

  const imageResponse = await page.request.get(imageUrl!);
  expect(imageResponse.ok()).toBe(true);
  expect(imageResponse.headers()["content-type"]).toContain("image/png");
  expect(imageResponse.headers()["cache-control"]).toBe("no-store");
  const imageBody = await imageResponse.body();
  const metadata = await sharp(imageBody).metadata();
  expect(metadata.width).toBe(1200);
  expect(metadata.height).toBe(630);

  const imagePath = testInfo.outputPath("event-open-graph-image.png");
  await writeFile(imagePath, imageBody);
  await testInfo.attach("event-open-graph-image", {
    path: imagePath,
    contentType: "image/png",
  });

  const renderedPixels = await sharp(imageBody).ensureAlpha().raw().toBuffer();
  let posterPixelCount = 0;
  for (let offset = 0; offset < renderedPixels.length; offset += 4) {
    if (
      renderedPixels[offset]! > 40 &&
      renderedPixels[offset + 2]! > 80 &&
      renderedPixels[offset + 2]! > renderedPixels[offset + 1]!
    ) {
      posterPixelCount += 1;
    }
  }
  expect(posterPixelCount).toBeGreaterThan(1_000);

  for (const fixture of eventShareImageFixtures) {
    const fixtureResponse = await page.request.get(
      `/playwright-afterglow-social/events/${fixture.event.slug}/opengraph-image?revision=${eventShareRevision(fixture.event)}`,
    );
    expect(fixtureResponse.ok()).toBe(true);
    const fixtureBody = await fixtureResponse.body();
    const fixturePath = testInfo.outputPath(`${fixture.name}.png`);
    await writeFile(fixturePath, fixtureBody);
    await testInfo.attach(fixture.name, {
      path: fixturePath,
      contentType: "image/png",
    });
  }

  const fabricatedRevisionUrl = new URL(imageUrl!);
  fabricatedRevisionUrl.searchParams.set("revision", "0000000000000000");
  const fabricatedRevision = await page.request.get(fabricatedRevisionUrl.href);
  expect(fabricatedRevision.status()).toBe(404);
  expect(fabricatedRevision.headers()["cache-control"]).toBe("no-store");

  const extraQueryUrl = new URL(imageUrl!);
  extraQueryUrl.searchParams.set("cache-buster", "1");
  expect((await page.request.get(extraQueryUrl.href)).status()).toBe(404);

  const wrongCommunityImage = await page.request.get(
    "/playwright-dj-aurora/events/playwright-afterglow-harbor-sessions/opengraph-image",
  );
  expect(wrongCommunityImage.status()).toBe(404);

  const missingEventImage = await page.request.get(
    "/playwright-afterglow-social/events/missing-event/opengraph-image",
  );
  expect(missingEventImage.status()).toBe(404);
});

test("public API supports browser CORS and preflight", async ({ page }) => {
  const origin = "https://developer.example.test";
  const response = await page.request.get("/api/v0/openapi.json", {
    headers: { Origin: origin },
  });

  expect(response.ok()).toBe(true);
  expect(response.headers()["access-control-allow-origin"]).toBe("*");
  expect(response.headers()["access-control-allow-credentials"]).toBeUndefined();
  expect(response.headers()["access-control-expose-headers"]).toContain("RateLimit-Limit");

  const preflight = await page.request.fetch("/api/v0/developer/oauth-apps/example", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Headers": "authorization, content-type",
      "Access-Control-Request-Method": "PATCH",
    },
  });

  expect(preflight.ok()).toBe(true);
  expect(preflight.headers()["access-control-allow-origin"]).toBe("*");
  expect(preflight.headers()["access-control-allow-credentials"]).toBeUndefined();
  expect(preflight.headers()["access-control-allow-methods"]).toContain("PATCH");
  expect(preflight.headers()["access-control-allow-headers"]).toContain("Authorization");
  expect(preflight.headers()["access-control-allow-headers"]).not.toContain("Cookie");
  expect(preflight.headers()["access-control-allow-headers"]).not.toContain("X-CSRF-Token");
  expect(preflight.headers()["access-control-allow-headers"]).not.toContain("X-Arbitrary-Client-Header");
  expect(preflight.headers()["access-control-max-age"]).toBe("600");
});

test.describe("hosted lookup smoke", () => {
  test.skip(!isHostedRun, "Hosted-only smoke coverage.");

  test("anonymous public API search succeeds", async ({ page }) => {
    const response = await page.request.get("/api/v0/search?q=basicbit&limit=1");
    const responseText = await response.text();

    expect(response.status(), responseText).toBe(200);

    const body = JSON.parse(responseText) as { results?: unknown };
    expect(Array.isArray(body.results)).toBe(true);
  });

  test("lookup route and suggest endpoint render", async ({ page }) => {
    await page.goto("/lookup");
    await expect(page.getByRole("heading", { name: "DJ links", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/search\?view=dj$/);
    await expect(page.getByLabel("DJ name")).toBeVisible();
    await expect(page.getByRole("button", { name: "Lookup", exact: true })).toBeVisible();

    const suggestResponse = await page.request.get("/lookup/suggest?q=a");
    expect(suggestResponse.ok()).toBe(true);
    const suggestBody = await suggestResponse.json();
    expect(Array.isArray(suggestBody.results)).toBe(true);
  });
});

test.describe("fixture lookup smoke", () => {
  test.skip(isHostedRun, "Fixture-specific lookup suggestions are local-only.");

  registerProfileSmoke();
  registerLookupSmoke();
});

test("public OAuth failure groups the status and documented recovery", async ({ page }) => {
  const authorizationCodeDocs = "https://docs.vrdex.net/docs/developers/api-auth#authorization-code-with-pkce";
  for (const [query, message, docsHref] of [
    ["?problem=invalid_request", "response_type, client_id, redirect_uri, scope, resource, and an S256 PKCE code challenge are required.", authorizationCodeDocs],
    ["", "The OAuth consent transaction is invalid or expired.", authorizationCodeDocs],
    ["?problem=invalid_client", "This OAuth client cannot use the requested redirect URI, resource, or scopes.", "/developers/api"],
  ]) {
    expect((await page.goto("/oauth/authorize/review" + query))?.status()).toBe(200);
    const main = page.getByRole("main");
    const card = main.getByRole("region", { name: "Authorization request failed" });
    const heading = card.getByRole("heading", { level: 1, name: "Authorization request failed", exact: true });
    const status = card.getByText(message, { exact: true });
    const recovery = card.getByRole("link", { name: "API docs", exact: true });
    await expect(heading).toBeVisible();
    await expect(status).toBeVisible();
    await expect(recovery).toHaveAttribute("href", docsHref);
    if (docsHref === authorizationCodeDocs) await expect(recovery).toHaveAttribute("referrerpolicy", "no-referrer");
    await expect(recovery).toBeVisible();
    const [titleBox, statusBox, linkBox] = await Promise.all([
      heading.boundingBox(), status.boundingBox(), recovery.boundingBox(),
    ]);
    if (!titleBox || !statusBox || !linkBox) throw new Error("Expected all OAuth problem card elements");
    expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(statusBox.y);
    expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(linkBox.y);
  }
});

test("VRDex Time sign-in keeps the visitor's return path", async ({ page }) => {
  test.skip(isHostedRun, "The signed-out Time surface is tested with the local Convex binding.");
  expect((await page.goto("/time"))?.status()).toBe(200);
  const main = page.getByRole("main");
  const gate = main.getByRole("region", { name: "VRDex Time", exact: true });
  const heading = gate.getByRole("heading", { level: 1, name: "VRDex Time", exact: true });
  await expect(heading).toBeVisible();
  await expect(gate.getByText(/Turn phrases like/)).toContainText("next Friday at 8");
  const signIn = gate.getByRole("link", { name: "Sign in", exact: true });
  await expect(signIn).toHaveAttribute("href", "/sign-in?returnTo=%2Ftime");
  const box = await signIn.boundingBox();
  if (!box) throw new Error("Expected a visible Time sign-in action");
  expect(box.height).toBeGreaterThanOrEqual(44);
  await signIn.click();
  await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Ftime$/);
  await expect(page.getByRole("heading", { level: 1, name: "Sign in", exact: true })).toBeVisible();
});

test("public API reference puts endpoints in the first phone viewport", async ({ page }) => {
  // The fresh analytics offer has its own mobile layout coverage.
  await page.addInitScript(key => localStorage.setItem(key, "1"), ANALYTICS_OFFER_KEY);
  await page.setViewportSize({ width: 320, height: 760 });
  expect((await page.goto("/developers/api"))?.status()).toBe(200);
  const main = page.getByRole("main");
  const directory = main.getByRole("region", { name: "Endpoints" });
  const filter = directory.getByRole("searchbox", { name: "Filter endpoints" });
  const operations = directory.getByRole("list", { name: "Operations" });
  const rows = operations.locator(":scope > li");
  const firstEndpoint = rows.first().locator("code");
  const tags = directory.locator("summary").filter({ hasText: /^Tags$/ });
  const tools = directory.locator("summary").filter({ hasText: /^API tools$/ });
  await expect(main.getByRole("heading", { name: "VRDex Public API", exact: true, level: 1 })).toBeVisible();
  await expect(filter).toBeVisible();
  await expect(rows.nth(3)).toBeInViewport({ ratio: 1 });
  const total = await rows.count();
  expect(total).toBeGreaterThan(1);
  await expect(directory.getByRole("status")).toHaveText(`${total} operations`);

  const utilityPosition = await tools.boundingBox();
  expect(utilityPosition).not.toBeNull();
  await filter.fill("gET   cLaImS");
  await expect(directory.getByRole("status")).toHaveText("1 operation");
  expect(await tools.boundingBox()).toEqual(utilityPosition);
  expect(await firstEndpoint.evaluate((endpoint) => {
    const range = document.createRange();
    range.selectNodeContents(endpoint);
    return range.toString();
  })).toBe("/api/v0/claims/{slug}/status");
  await filter.fill("");
  await expect(rows).toHaveCount(total);

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: width === 320 ? 760 : 900 });
    await expect(firstEndpoint).toBeInViewport();
    const box = await firstEndpoint.boundingBox();
    if (!box) throw new Error("Expected a visible endpoint");
    expect(box.y).toBeLessThan(width === 320 ? 350 : 330);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }

  const endpointBeforeOpening = await firstEndpoint.boundingBox();
  await tags.press("Enter");
  await expect(tags.locator("..")).toHaveAttribute("open", "");
  await expect(tags.locator("..").getByText("Events", { exact: true })).toBeVisible();
  expect((await firstEndpoint.boundingBox())?.y).toBe(endpointBeforeOpening?.y);

  await tools.press("Enter");
  await expect(tags.locator("..")).not.toHaveAttribute("open", "");
  const actions = directory.getByRole("navigation", { name: "API tools" });
  for (const [name, href] of [
    ["OpenAPI JSON", "/api/v0/openapi.json"],
    ["OpenAPI YAML", "/api/v0/openapi.yaml"],
    ["Developer tokens", "/developers/tokens"],
    ["OAuth apps", "/developers/apps"],
  ]) {
    const link = actions.getByRole("link", { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", href);
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await tools.press("Enter");
  await expect(actions).toBeHidden();

  for (const [value, path] of [
    ["gET   cLaImS", "/api/v0/claims/{slug}/status"],
    ["public claim and trust", "/api/v0/claims/{slug}/status"],
    ["eVenTs", "/api/v0/worlds/{slug}/events"],
  ]) {
    await filter.fill(value);
    await expect(operations.getByText(path, { exact: true })).toBeVisible();
    await expect.poll(() => rows.count()).toBeLessThan(total);
    const count = await rows.count();
    await expect(directory.getByRole("status")).toHaveText(`${count} ${count === 1 ? "operation" : "operations"}`);
  }

  await filter.fill("no-endpoint-should-match");
  await expect(rows).toHaveCount(0);
  await expect(directory.getByRole("status")).toHaveText("0 operations");
  await expect(directory.getByText("No results", { exact: true })).toBeVisible();
  await directory.getByRole("button", { name: "Reset", exact: true }).press("Enter");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("");
  await expect(rows).toHaveCount(total);
});

test("public API reference and exports remain available without JavaScript", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 320, height: 760 } });
  try {
    const page = await context.newPage();
    await page.goto("/developers/api");
    const main = page.getByRole("main");
    const rows = main.getByRole("list", { name: "Operations" }).locator(":scope > li");
    await expect(main.getByRole("searchbox", { name: "Filter endpoints" })).toBeHidden();
    expect(await rows.count()).toBeGreaterThan(1);
    await expect(main.getByRole("status")).toHaveText(`${await rows.count()} operations`);
    await expect(rows.first().locator("code")).toBeInViewport();
    await main.locator("summary").filter({ hasText: /^API tools$/ }).press("Enter");
    await expect(main.getByRole("link", { name: "OpenAPI JSON" })).toHaveAttribute("href", "/api/v0/openapi.json");
    await expect(main.getByRole("link", { name: "OpenAPI YAML" })).toHaveAttribute("href", "/api/v0/openapi.yaml");
  } finally {
    await context.close();
  }
});
