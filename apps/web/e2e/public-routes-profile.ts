import { expect, test, type Page } from "@playwright/test";
import { expectProfilePlaybackLinks, waitForVisualReady } from "./public-routes";

async function openAuroraWithPendingImage(page: Page, asset: "profile-image" | "primary-logo") {
  let releaseImage: () => void = () => {};
  const imageHold = new Promise<void>((resolve) => {
    releaseImage = resolve;
  });

  await page.route(`**/api/e2e/fixture-assets/fixture-aurora-${asset}`, async (route) => {
    const response = await route.fetch();
    const body = await response.body();
    await imageHold;
    await route.fulfill({ body, contentType: response.headers()["content-type"] });
  });

  await page.goto("/playwright-dj-aurora", { waitUntil: "domcontentloaded" });
  return releaseImage;
}

async function holdAuroraStream(page: Page) {
  let releaseMedia: () => void = () => {};
  const mediaHold = new Promise<void>((resolve) => {
    releaseMedia = resolve;
  });

  await page.route("https://stream.vrcdn.live/live/dj-aurora.live.ts*", async (route) => {
    await mediaHold;
    await route.abort();
  });
  return releaseMedia;
}

async function delayAuroraOfflineResponse(page: Page) {
  let attempts = 0;
  let releaseFirstResponse: () => void = () => {};
  const firstResponseHold = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });

  await page.route("**/api/profile-live/playwright-dj-aurora/vrcdn*", async (route) => {
    attempts += 1;

    if (attempts === 1) {
      await firstResponseHold;
    }

    await route.fulfill({ contentType: "application/json", json: { states: { "dj-aurora": "offline", "suggested-aurora": "offline" } } });
  });
  return { releaseFirstResponse, attempts: () => attempts };
}

export function registerProfileSmoke() {
  test("profile image keeps its fallback until the asset loads", async ({ page }) => {
    const releaseImage = await openAuroraWithPendingImage(page, "profile-image");

    const avatarState = page.locator('[aria-busy="true"]').filter({ hasText: "DA" });
    await expect(avatarState).toBeVisible();
    const avatar = page.getByRole("img", { name: "DJ Aurora display image" });
    await expect(avatar.locator("img")).toHaveCSS("opacity", "0");

    releaseImage();

    await expect(avatar.locator("img")).toHaveCSS("opacity", "1");
    await expect(avatar.getByText("DA", { exact: true })).toHaveCSS("opacity", "0");
    await expect(avatarState).toHaveCount(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("img", { name: "DJ Aurora display image" }).locator("img")).toHaveCSS("opacity", "1");
  });

  test("media preview shows progress until its image loads", async ({ page }) => {
    const releaseImage = await openAuroraWithPendingImage(page, "primary-logo");
    const mediaKit = page.getByRole("heading", { name: "Media kit" }).locator("xpath=ancestor::section");
    await mediaKit.scrollIntoViewIfNeeded();

    const logoCard = mediaKit.getByRole("article").filter({ hasText: "Primary logo" });
    const preview = logoCard.getByRole("img", { name: "Aurora wordmark" });
    await expect(logoCard.getByRole("status", { name: "Loading image" })).toBeVisible();
    await expect(preview).toHaveCSS("opacity", "0");

    releaseImage();

    await expect(preview).toHaveCSS("opacity", "1");
    await expect(logoCard.locator('div[aria-hidden="true"] > span.animate-none').locator(".."))
      .toHaveCSS("opacity", "0");
    await expect(logoCard.getByRole("status", { name: "Loading image" })).toHaveCount(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    const reloadedMediaKit = page.getByRole("heading", { name: "Media kit" }).locator("xpath=ancestor::section");
    await reloadedMediaKit.scrollIntoViewIfNeeded();
    await expect(reloadedMediaKit.getByRole("img", { name: "Aurora wordmark" })).toHaveCSS("opacity", "1");
  });

  test("VRCDN live state recovers after the profile renders without a reload", async ({ page }) => {
    let attempts = 0;
    let releaseFirstResponse: () => void = () => {};
    const firstResponseHold = new Promise<void>((resolve) => {
      releaseFirstResponse = resolve;
    });

    await page.route("**/api/profile-live/basicbit/vrcdn*", async (route) => {
      attempts += 1;

      if (attempts === 1) {
        await firstResponseHold;
        await route.fulfill({ contentType: "application/json", json: { states: { basicbit: "unavailable" } } });
        return;
      }

      await route.fulfill({ contentType: "application/json", json: { states: { basicbit: "live" } } });
    });

    await page.goto("/basicbit");
    await expect(page.getByRole("heading", { name: "BASICBIT" })).toBeVisible();
    await expect.poll(() => attempts).toBe(1);
    await expect(page.getByRole("heading", { name: "Watch", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open preview" })).toHaveCount(0);
    await expectProfilePlaybackLinks(page, 1);
    await expect(page.getByText("Live now", { exact: true }).and(page.locator(":not(nav *)"))).toHaveCount(0);

    await page.clock.install();
    const firstResponse = page.waitForResponse((response) =>
      response.url().includes("/api/profile-live/basicbit/vrcdn"),
    );
    releaseFirstResponse();
    await firstResponse;
    await page.clock.fastForward(17_000);

    await expect(page.getByText("VRCDN stream", { exact: true })).toBeVisible();
    await expect(page.getByText("Live now", { exact: true }).and(page.locator(":not(nav *)"))).toBeVisible();
    await expect(page.getByRole("button", { name: "Play VRCDN stream" })).toBeVisible();
    await expect(page.locator("video")).toHaveCount(0);
    expect(attempts).toBe(2);
  });

  test("VRCDN-only profile keeps its compact copy controls while offline", async ({ page }) => {
    let attempts = 0;

    await page.route("**/api/profile-live/playwright-dj-night-market/vrcdn*", async (route) => {
      attempts += 1;
      await route.fulfill({ contentType: "application/json", json: { states: { "dj-night-market": "offline" } } });
    });

    await page.goto("/playwright-dj-night-market");
    await expect(page.getByRole("heading", { name: "DJ Night Market" })).toBeVisible();
    await expect.poll(() => attempts).toBe(1);
    await expect(page.getByRole("heading", { name: "Watch", exact: true })).toHaveCount(0);
    const watch = page.locator("aside").filter({ has: page.getByText("VRCDN stream", { exact: true }) });
    await expect(watch).toBeVisible();
    await expect(watch.getByRole("link", { name: "Open preview" })).toHaveCount(0);
    await expectProfilePlaybackLinks(page, 1);
    let copiedPlayback = "";
    await page.exposeFunction("capturePlaybackCopy", (value: string) => { copiedPlayback = value; });
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText: (value: string) => (window as unknown as {
          capturePlaybackCopy: (value: string) => Promise<void>;
        }).capturePlaybackCopy(value),
      } });
    });
    const playback = watch;
    for (const [label, value] of [
      ["Quest", "https://stream.vrcdn.live/live/dj-night-market.live.ts"],
      ["PC", "rtspt://stream.vrcdn.live/live/dj-night-market"],
    ]) {
      await expect(playback.getByText(value, { exact: true })).toBeVisible();
      await playback.getByRole("button", { name: `Copy ${label}`, exact: true }).click();
      await expect(playback.getByRole("button", { name: `${label} copied`, exact: true })).toBeVisible();
      await expect.poll(() => copiedPlayback).toBe(value);
    }
    await expect(page.getByRole("link", { exact: true, name: "VRCDN stream" })).toHaveCount(0);
    await expect(page.getByText("Live now", { exact: true }).and(page.locator(":not(nav *)"))).toHaveCount(0);
  });

  test("confirmed live VRCDN waits for two offline observations", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 760 });
    const { releaseFirstResponse, attempts } = await delayAuroraOfflineResponse(page);

    await page.goto("/playwright-dj-aurora");
    const vrcdnBlock = page.getByRole("region", { name: "VRCDN · dj-aurora", exact: true });
    const shortcutStatus = page.getByRole("navigation", { name: "Profile sections" }).getByText("Live now", { exact: true });
    const player = page.getByRole("button", { name: "Play VRCDN" });
    const preview = page.getByRole("link", { name: "Open preview" });
    await expect(player).toBeVisible();
    await expect(page.getByText("Suggested VRCDN", { exact: true })).toBeVisible();
    await expect(preview).toHaveCount(0);
    await waitForVisualReady(page);
    const copyPosition = () => vrcdnBlock.evaluate((block) => {
      const link = block.querySelector('button[aria-label="Copy Quest for VRCDN · dj-aurora"]')!;
      const linkRect = link.getBoundingClientRect();
      const blockRect = block.getBoundingClientRect();
      return { x: linkRect.x - blockRect.x, y: linkRect.y - blockRect.y,
        width: linkRect.width, height: linkRect.height };
    });
    const copyBefore = await copyPosition();
    await player.evaluate((element) => {
      element.setAttribute("data-lifecycle-marker", "original");
    });

    await page.clock.install();
    const firstResponse = page.waitForResponse((response) =>
      response.url().includes("/api/profile-live/playwright-dj-aurora/vrcdn"),
    );
    releaseFirstResponse();
    await firstResponse;

    await expect(player).toHaveAttribute("data-lifecycle-marker", "original");
    await expect(player).toBeVisible();
    await expect(vrcdnBlock.getByText("Live now", { exact: true })).toBeVisible();
    await expect(shortcutStatus).toBeVisible();

    await page.clock.fastForward(10_000);

    await expect.poll(attempts).toBe(2);
    await expect(player).toHaveCount(0);
    await expect(vrcdnBlock.getByText("Live now", { exact: true })).toHaveCount(0);
    await expect(shortcutStatus).toBeHidden();
    await expect(vrcdnBlock.getByRole("button", { name: "Copy Quest for VRCDN · dj-aurora", exact: true })).toBeVisible();
    expect(await copyPosition()).toEqual(copyBefore);
  });

  // Public-page fixtures have synthetic IDs; retained authorization must read the
  // same projection, rather than accidentally querying an unrelated seeded row.
  async function retainAuroraFixture(page: Page) {
    await page.route("**/api/query", async route => {
      const query = route.request().postDataJSON();
      const args = Array.isArray(query.args) ? query.args[0] : query.args;
      if (query.path !== "profiles:getPublicBySlug" || args?.slug !== "playwright-dj-aurora") return route.fallback();
      await route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        contentType: "application/json",
        json: {
          status: "success",
          value: {
            id: "fixture-profile-dj-aurora",
            slug: "playwright-dj-aurora",
            displayName: "DJ Aurora",
            outboundLinks: [{ type: "vrcdn", url: "https://stream.vrcdn.live/live/dj-aurora.live.ts" }],
          },
        },
      });
    });
  }

  test("confirmed offline state does not interrupt active VRCDN playback", async ({ page }) => {
    await retainAuroraFixture(page);
    const releaseMedia = await holdAuroraStream(page);
    const { releaseFirstResponse, attempts } = await delayAuroraOfflineResponse(page);

    await page.goto("/playwright-dj-aurora");
    const vrcdnBlock = page.getByRole("region", { name: "VRCDN · dj-aurora", exact: true });
    const player = page.getByRole("button", { name: "Play VRCDN" });
    await expect(player).toBeVisible();
    await player.click();
    const video = page.locator("video");
    await expect(video).toBeVisible();
    await video.evaluate((element) => {
      element.setAttribute("data-lifecycle-marker", "playing");
      // This policy fixture holds network bytes; model the state of a real playing event.
      Object.defineProperty(element, "paused", { configurable: true, get: () => false });
      element.dispatchEvent(new Event("playing"));
    });
    await expect(page.getByText("LIVE", { exact: true })).toBeVisible();

    await page.clock.install();
    const firstResponse = page.waitForResponse((response) =>
      response.url().includes("/api/profile-live/playwright-dj-aurora/vrcdn"),
    );
    releaseFirstResponse();
    await firstResponse;
    await page.clock.fastForward(10_000);

    await expect.poll(attempts).toBe(2);
    await expect(video).toHaveAttribute("data-lifecycle-marker", "playing");
    await expect(video).toBeVisible();
    await expect(vrcdnBlock.getByText("Live now", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open preview" })).toHaveCount(0);

    releaseMedia();
  });

  test("player ended requests a sanity check without declaring offline", async ({ page }, testInfo) => {
    await retainAuroraFixture(page);
    let attempts = 0;
    const releaseMedia = await holdAuroraStream(page);
    await page.route("**/api/profile-live/playwright-dj-aurora/vrcdn*", async (route) => {
      attempts += 1;
      await route.fulfill({ contentType: "application/json", json: { states: { "dj-aurora": "live", "suggested-aurora": "offline" } } });
    });

    await page.goto("/playwright-dj-aurora");
    const vrcdnBlock = page.getByRole("region", { name: "VRCDN · dj-aurora", exact: true });
    await expect.poll(() => attempts).toBe(1);
    const player = page.getByRole("button", { name: "Play VRCDN" });
    await player.click();
    const video = page.locator("video");
    await expect(video).toBeVisible();

    await page.clock.install();
    await video.evaluate((element) => {
      Object.defineProperty(element, "paused", { configurable: true, get: () => false });
      element.dispatchEvent(new Event("playing"));
      Object.defineProperty(element, "paused", { configurable: true, get: () => true });
      element.dispatchEvent(new Event("ended"));
    });

    // The playback event ends this connection, but liveness stays with the
    // provider: the badge holds until the requested check answers.
    await expect(page.getByText("Playback stopped", { exact: true })).toBeVisible();
    await expect(vrcdnBlock.getByText("Live now", { exact: true })).toBeVisible();

    await page.clock.fastForward(10_000);
    await expect.poll(() => attempts).toBe(2);
    await expect(vrcdnBlock.getByText("Live now", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
      await testInfo.attach("profile-playback-stopped", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
    }

    releaseMedia();
  });

  test("VRCDN live endpoint stays profile-scoped and private", async ({ page }) => {
    const response = await page.request.get("/api/profile-live/playwright-dj-aurora/vrcdn");

    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ states: { "dj-aurora": "live" } });
  });

  test("profile claim actions stay separate and keyboard focusable", async ({ page }) => {
    await page.goto("/playwright-afterglow-social");

    const communityCard = page.getByRole("region", { name: "Afterglow Social" });
    const options = communityCard.getByRole("button", { name: "Club options" });
    const communityClaim = communityCard.getByRole("link", { name: "Claim profile" });

    await expect(communityClaim).toBeHidden();
    await options.press("Enter");
    await expect(communityClaim).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(communityCard.getByRole("link", { name: "Add event" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(communityClaim).toBeFocused();
    expect(await communityClaim.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(options).toBeFocused();

    await page.goto("/playwright-dj-aurora");

    const personCard = page.getByRole("region", { name: "DJ Aurora" });
    const personClaim = page
      .getByRole("complementary", { name: "Profile ownership" })
      .getByRole("link", { name: "Claim profile" });

    await expect(personCard.getByRole("link", { name: "Claim profile" })).toHaveCount(0);
    await personClaim.focus();
    await expect(personClaim).toBeFocused();

    await page.goto("/basicbit");
    await expect(page.getByRole("complementary", { name: "Profile ownership" })).toHaveCount(0);
  });
}
