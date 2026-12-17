import { expect, test, type Locator } from "@playwright/test";
import { toggleSiteTheme } from "./flow-navigation";
import { activateSectionLink, expectReturnToRow } from "./section-navigation";
import {
  observeProfileCopies,
  expectProfileStream,
  expectVisitorLinks,
  expectProfileShortcuts,
  expectDesktopProfileSections,
  expectPopulatedCommunity,
  expectHostedEventReturn,
} from "./profile-link-assertions";

test("same-label website cards distinguish their paths without displaying query or fragment @fixture", async ({ page }) => {
  await page.goto("/playwright-website-destinations");

  for (const [name, href] of [
    ["Website temple.example.invalid/face", "https://temple.example.invalid/face"],
    ["Website temple.example.invalid/donate", "https://temple.example.invalid/donate?campaign=fixture#form"],
    ["Homepage temple.example.invalid", "https://temple.example.invalid/"],
    ["Archive archive.example.invalid/", "https://archive.example.invalid/"],
    [`Archive archive.example.invalid/${"collection".repeat(20)}`, `https://archive.example.invalid/${"collection".repeat(20)}`],
  ]) {
    const link = page.getByRole("link", { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noreferrer");
  }
  await expect(page.getByRole("link", { name: "Notes example.invalid", exact: true })).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("Discord keeps its handle visible and copies it from the compact control @fixture", async ({
  page,
}) => {
  await observeProfileCopies(page);
  await page.goto("/basicbit");
  const copy = page.getByRole("button", { name: "Copy Discord", exact: true });
  await expect(copy.getByText("basic_bit", { exact: true })).toBeVisible();
  await copy.click();
  await expect(page.getByRole("button", { name: "Discord copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("copied-profile-link"))).toBe(
    "basic_bit",
  );
  await expect(
    page
      .getByRole("button", { name: "Discord copied", exact: true })
      .getByText("basic_bit", { exact: true }),
  ).toBeVisible();
});

test("VRChat keeps the account name visible inside its destination card @fixture", async ({ page }) => {
  await page.goto("/basicbit");
  const link = page.getByRole("link", { name: "VRChat BASICBIT", exact: true });
  await expect(link.getByText("BASICBIT", { exact: true })).toBeVisible();
  await expect(link.getByText("VRChat", { exact: true })).toHaveCount(1);
  await expect(link.getByText(/VRChat:/)).toHaveCount(0);
  await expect(link).toHaveAttribute("href", /vrchat\.com\/home\/user\//);
});

test("Twitch joins the link cards and compact VRCDN controls keep full copy values @fixture", async ({
  page,
}) => {
  await observeProfileCopies(page);
  await page.route("**/api/profile-live/basicbit/vrcdn*", (route) =>
    route.fulfill({ json: { states: { basicbit: "live" } } }),
  );
  await page.goto("/basicbit");
  const links = page
    .getByRole("heading", { name: "Links", exact: true })
    .locator("xpath=ancestor::section[1]");
  await expect(links.getByRole("link", { name: "Twitch basic_bit", exact: true })).toHaveAttribute(
    "href",
    "https://www.twitch.tv/basic_bit",
  );
  await expect(page.getByRole("link", { name: /Open preview/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Play VRCDN stream", exact: true })).toBeVisible();
  for (const [label, value] of [
    ["Quest", "https://stream.vrcdn.live/live/basicbit.live.ts"],
    ["PC", "rtspt://stream.vrcdn.live/live/basicbit"],
  ]) {
    await page.getByRole("button", { name: `Copy ${label}`, exact: true }).click();
    expect(await page.evaluate(() => sessionStorage.getItem("copied-profile-link"))).toBe(value);
  }
});

test("multiple profile streams expose distinct copy actions and keep exact destinations @fixture", async ({
  page,
}) => {
  await observeProfileCopies(page);
  await page.route("**/api/profile-live/playwright-dj-aurora/vrcdn*", (route) =>
    route.fulfill({ json: { states: {} } }),
  );
  await page.goto("/playwright-dj-aurora");

  for (const [stream, context] of [
    ["dj-aurora", "VRCDN · dj-aurora"],
    ["suggested-aurora", "Suggested VRCDN · suggested-aurora"],
  ]) {
    await expectProfileStream(page, stream, context);
  }
});

test("an artless occurrence on a sparse profile uses its theme colors @fixture", async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("vrdex-theme", "light"));
  expect((await page.goto("/playwright-event-only-profile"))?.status()).toBe(200);
  await expect(page.getByRole("navigation", { name: "Profile sections" }).getByRole("link", { name: "VRCDN", exact: true })).toHaveCount(0);

  const title = page.getByRole("link", { name: "July Fourth Sessions", exact: true });
  await expect(title).toHaveAttribute("href", "/playwright-afterglow-social/events/playwright-date-only-sparse-guest");
  const card = page.getByRole("article").filter({ has: title });
  const date = card.locator("time");
  await expect(date).toHaveText(/Time TBA/);
  await expect(date).toHaveAttribute("datetime", "2026-07-04");
  const header = card.locator(":scope > div").first();
  await expect(header).toHaveCSS("background-image", "none");
  await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const host = card.getByText("Afterglow Social", { exact: true });
  await expect(host).toBeVisible();
  const [dateBox, titleBox, hostBox] = await Promise.all([date.boundingBox(), title.boundingBox(), host.boundingBox()]);
  if (!dateBox || !titleBox || !hostBox) throw new Error("Missing event schedule, title or host bounds");
  expect(dateBox.y + dateBox.height).toBeLessThanOrEqual(titleBox.y);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(hostBox.y);
  await expect(title).toHaveCSS("text-underline-offset", "6px");
  await expect(card.getByText("Afterglow event listing", { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "Afterglow event listing" })).toHaveCount(0);

  const luminance = (color: string) => {
    const channels = color.match(/[\d.]+/g)?.map(Number);
    if (channels?.length !== 3) throw new Error(`Expected an opaque RGB color, got ${color}`);
    const [red, green, blue] = channels.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };

  let lightBackdrop: string | undefined;
  for (const theme of ["light", "dark"] as const) {
    if (theme === "dark") {
      await toggleSiteTheme(page);
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("html")).not.toHaveAttribute("data-theme-transition", "true");
    const [titleColor, dateColor, hostColor, backdrop] = await Promise.all([
      title.evaluate((element) => getComputedStyle(element).color),
      date.evaluate((element) => getComputedStyle(element).color),
      host.evaluate((element) => getComputedStyle(element).color),
      card.evaluate((element) => getComputedStyle(element).backgroundColor),
    ]);
    if (theme === "light") lightBackdrop = backdrop;
    else expect(backdrop).not.toBe(lightBackdrop);

    const contrast = (color: string) => {
      const foreground = luminance(color);
      const background = luminance(backdrop);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    };
    const ratios = { title: contrast(titleColor), date: contrast(dateColor), host: contrast(hostColor) };
    await testInfo.attach(`artless-occurrence-${theme}-contrast`, {
      body: JSON.stringify({ backdrop, titleColor, dateColor, hostColor, ratios }, null, 2),
      contentType: "application/json",
    });
    for (const ratio of Object.values(ratios)) expect(ratio).toBeGreaterThanOrEqual(4.5);
    if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
      await card.screenshot({ path: testInfo.outputPath(`artless-occurrence-${theme}.png`), animations: "disabled" });
    }
  }
});

test("populated person profiles give visitors keyboard shortcuts before ownership actions @fixture", async ({
  page,
}) => {
  await page.route("**/api/profile-live/playwright-dj-aurora/vrcdn*", (route) =>
    route.fulfill({
      json: { states: { "dj-aurora": "live", "suggested-aurora": "offline" } },
    }),
  );
  await page.setViewportSize({ width: 320, height: 760 });
  expect((await page.goto("/playwright-dj-aurora"))?.status()).toBe(200);

  const identity = page.getByRole("region", { name: "DJ Aurora", exact: true });
  const nav = identity.getByRole("navigation", { name: "Profile sections" });
  const ownership = page.getByRole("complementary", { name: "Profile ownership" });
  await expect(identity.getByText("Unclaimed", { exact: true })).toBeVisible();
  await expect(page.getByText("Unclaimed", { exact: true })).toHaveCount(1);
  await expect(nav.getByRole("link")).toHaveText([
    "Links",
    "VRCDN",
    "Upcoming events",
    "Media kit",
    "Worlds",
  ]);
  await expect(nav.getByRole("link", { name: "Upcoming events", exact: true })).toBeInViewport();
  await expect(nav.getByRole("link", { name: "VRCDN", exact: true })).toBeInViewport();
  await expect(nav.getByText("Live now", { exact: true })).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  const shortcutBounds = await nav.getByRole("link").evaluateAll((links) =>
    links.map((link) => {
      const { y, width, height } = link.getBoundingClientRect();
      return { y, width, height };
    }),
  );
  expect(new Set(shortcutBounds.map(({ y }) => y)).size).toBe(2);
  expect(shortcutBounds.every(({ width, height }) => width >= 44 && height >= 44)).toBe(true);
  const [avatar, name] = await Promise.all([
    identity.getByRole("img", { name: "DJ Aurora display image", exact: true }).boundingBox(),
    identity.getByRole("heading", { name: "DJ Aurora", exact: true }).boundingBox(),
  ]);
  if (!avatar || !name) throw new Error("Missing profile avatar or name bounds");
  expect(avatar.x + avatar.width).toBeLessThan(name.x);
  expect(avatar.y).toBeLessThan(name.y + name.height);
  expect(name.y).toBeLessThan(avatar.y + avatar.height);
  await expectVisitorLinks(page);
  await expect(ownership.getByRole("link", { name: "Claim profile", exact: true })).toHaveAttribute(
    "href",
    "/claim/playwright-dj-aurora?source=profile",
  );
  await expect(
    ownership.getByRole("link", { name: "Suggest an edit", exact: true }),
  ).toHaveAttribute("href", "/playwright-dj-aurora/edit?intent=suggest");

  await expectProfileShortcuts(page, nav);

  expect(
    await ownership.evaluate((element) =>
      Boolean(
        document.getElementById("profile-worlds")!.compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ),
  ).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await expectDesktopProfileSections(page);
});

test("keyboard Back returns to the public profile section shortcut @fixture", async ({ page }) => {
  await page.goto("/playwright-dj-aurora", { waitUntil: "networkidle" });
  const nav = page.getByRole("navigation", { name: "Profile sections" });
  const links = nav.getByRole("link", { name: "Links", exact: true });
  const streams = nav.getByRole("link", { name: "VRCDN", exact: true });
  const media = nav.getByRole("link", { name: "Media kit", exact: true });
  const linksHeading = page.locator("#profile-links");
  const mediaHeading = page.locator("#profile-media-kit");

  await links.focus();
  const origin = page.url();
  const before = await page.evaluate(() => ({ length: history.length, y: scrollY }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(origin + "#profile-links");
  await expect(linksHeading).toBeFocused();
  expect(await page.evaluate(() => history.length)).toBe(before.length + 1);

  await media.press("Enter");
  await expect(page).toHaveURL(origin + "#profile-media-kit");
  await expect(mediaHeading).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(origin + "#profile-links");
  await expect(media).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(origin);
  await expect(links).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(before.y);
  await page.keyboard.press("Tab");
  await expect(streams).toBeFocused();

  await page.goForward();
  await expect(page).toHaveURL(origin + "#profile-links");
  await page.goBack();
  await expect(links).toBeFocused();
});

test("a profile section shortcut still works after native Skip to content @fixture", async ({ page }) => {
  await page.goto("/playwright-dj-aurora", { waitUntil: "networkidle" });
  const worlds = page.getByRole("navigation", { name: "Profile sections" }).getByRole("link", { name: "Worlds", exact: true });
  const heading = page.locator("#profile-worlds");
  const skip = page.getByRole("link", { name: "Skip to content", exact: true });
  const main = page.getByRole("main");
  const origin = page.url();

  await worlds.press("Enter");
  await expect(heading).toBeFocused();

  await skip.press("Enter");
  await expect(page).toHaveURL(origin + "#main-content");
  await expect(main).toBeFocused();

  await worlds.press("Enter");
  await expect(page).toHaveURL(origin + "#profile-worlds");
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();

  await page.goBack();
  await expect(page).toHaveURL(origin + "#main-content");
  await expect(worlds).toBeFocused();
});

test("Back from a linked World restores the public Person World card @fixture", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: isMobile ? 320 : 390, height: 750 });
  const person = page.getByRole("heading", { name: "DJ Aurora", exact: true, level: 1 });
  const world = page.getByRole("heading", { name: "Neon Harbor", exact: true, level: 1 });
  const shortcut = page
    .getByRole("navigation", { name: "Profile sections" })
    .getByRole("link", { name: "Worlds", exact: true });
  const heading = page.locator("#profile-worlds");
  const card = page.locator('a[data-profile-world][href="/playwright-neon-harbor"]');

  for (const keyboard of [false, true]) {
    await page.goto("/playwright-dj-aurora", { waitUntil: "networkidle" });
    const origin = page.url();
    await activateSectionLink(shortcut, keyboard, isMobile);
    await expect(page).toHaveURL(origin + "#profile-worlds");
    if (keyboard) await expect(heading).toBeFocused();

    await card.evaluate((element) =>
      element.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    const top = await card.evaluate((element) => element.getBoundingClientRect().top);
    await activateSectionLink(card, keyboard, isMobile);
    await expect(world).toBeVisible();

    await expectReturnToRow(page, {
      url: origin + "#profile-worlds",
      source: person,
      destination: world,
      link: card,
      row: card,
      departureTop: top,
      keyboard,
    });
  }
});

test("profile events identify the authored current window @fixture", async ({ page }) => {
  await page.clock.setFixedTime(Date.UTC(2026, 0, 2, 12));
  await page.route("**/api/profile-live/**/vrcdn*", route => route.fulfill({ json: { states: {} } }));
  for (const [slug, heading] of [
    ["playwright-person-current-events", "Events"],
    ["playwright-community-current-events", "Hosted events"],
  ]) {
    expect((await page.goto(`/${slug}`))?.status()).toBe(200);
    const title = page.getByRole("heading", { name: heading, exact: true });
    await expect(title).toBeVisible();
    const section = title.locator("xpath=ancestor::section[1]");
    for (const [event, scheduledNow] of [
      ["Harbor Current Sessions", true],
      ["Harbor Next Sessions", false],
      ["Harbor Open End", false],
    ] as const) {
      const card = section.getByRole("article").filter({ has: page.getByRole("heading", { name: event, exact: true }) });
      await expect(card.getByText("Now", { exact: true })).toHaveCount(scheduledNow ? 1 : 0);
    }
    if (heading === "Events") {
      await expect(page.getByRole("navigation", { name: "Profile sections" }).getByRole("link", { name: "Events", exact: true }))
        .toHaveAttribute("href", "#profile-events");
    } else {
      const featured = page.getByRole("link", { name: /Hosted event.*Harbor Current Sessions/ });
      await expect(featured.getByText("Now", { exact: true })).toBeVisible();
      await expect(featured).toHaveAttribute("href", "/playwright-afterglow-social/events/playwright-harbor-current");
    }
  }
  await page.goto("/playwright-person-open-end-event");
  await expect(page.getByRole("heading", { name: "Events", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Harbor Open End", exact: true })).toBeVisible();
  await expect(page.getByText("Now", { exact: true })).toHaveCount(0);
  await page.goto("/playwright-dj-aurora");
  await expect(page.getByRole("heading", { name: "Upcoming events", exact: true })).toBeVisible();
  await expect(page.getByText("Now", { exact: true })).toHaveCount(0);
});

test("person event titles open from anywhere on the title row @fixture", async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1280, height: 900 });
  await page.route("**/api/profile-live/playwright-dj-aurora/vrcdn*", route => route.fulfill({ json: { states: {} } }));
  expect((await page.goto("/playwright-dj-aurora"))?.status()).toBe(200);

  const events = page.locator("#profile-events").locator("xpath=ancestor::section[1]");
  const title = events.getByRole("heading", { name: "Afterglow Harbor Sessions", exact: true });
  const link = title.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  const source = events.getByRole("link", { name: "Afterglow event listing", exact: true });
  const eventPath = "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions";
  await expect(link).toHaveAttribute("href", eventPath);
  await expect(source).toHaveAttribute("href", "https://example.invalid/events/afterglow-harbor-sessions");
  await expect(source).toHaveAttribute("target", "_blank");

  await title.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect(title).toBeInViewport({ ratio: 1 });
  const bounds = await title.boundingBox();
  if (!bounds) throw new Error("Missing person event title row");
  if (isMobile) expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const x = bounds.x + bounds.width - 6;
  const y = bounds.y + bounds.height / 2;
  if (isMobile) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(page).toHaveURL((url) => url.pathname === eventPath);
  await expect(page.getByRole("heading", { level: 1, name: "Afterglow Harbor Sessions", exact: true })).toBeVisible();
});

test("a sparse person profile puts its identity and ownership together @fixture", async ({ page }) => {
  expect((await page.goto("/playwright-sparse-import"))?.status()).toBe(200);
  const identity = page.getByRole("region", { name: "Sparse Import", exact: true });
  await expect(page.getByRole("navigation", { name: "Profile sections" })).toHaveCount(0);
  const ownership = page.getByRole("complementary", { name: "Profile ownership" });
  await expect(identity.getByRole("img", { name: "Sparse Import display image", exact: true })).toBeVisible();
  await expect(ownership.getByText("Unclaimed", { exact: true })).toBeVisible();
  await expect(ownership.getByRole("link", { name: "Claim profile", exact: true })).toHaveAttribute("href", "/claim/playwright-sparse-import?source=profile");
  await expect(ownership.getByRole("link", { name: "Suggest an edit", exact: true })).toHaveAttribute("href", "/playwright-sparse-import/edit?intent=suggest");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(identity).toBeInViewport({ ratio: 1 });
    const [hero, actions] = await Promise.all([identity.boundingBox(), ownership.boundingBox()]);
    if (!hero || !actions) throw Error("Missing sparse profile identity or ownership bounds");
    expect(Math.abs(hero.y + hero.height - actions.y)).toBeLessThanOrEqual(2);
    expect(hero.width).toBeLessThanOrEqual(672);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("a rich community confirms when its hosted event list is empty @fixture", async ({ page }) => {
  const slug = "playwright-group-population";
  expect((await page.goto(`/${slug}`, { waitUntil: "commit" }))?.status()).toBe(200);

  const heading = page.getByRole("heading", { name: "Hosted events", exact: true });
  const events = heading.locator("xpath=ancestor::section[1]");
  const status = events.getByText("No events", { exact: true });
  const addEvent = events.getByRole("link", { name: "Add event", exact: true });

  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 740 });
    await heading.scrollIntoViewIfNeeded();
    await expect(status).toBeVisible();
    await expect(addEvent).toHaveAttribute("href", `/events/new?community=${slug}`);
    const [statusBox, actionBox] = await Promise.all([status.boundingBox(), addEvent.boundingBox()]);
    if (!statusBox || !actionBox) throw new Error("Missing hosted event status or action");
    expect(statusBox.y).toBeGreaterThanOrEqual(actionBox.y + actionBox.height);
    expect(actionBox.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("a compact community keeps its name and group link readable at 200% text @fixture", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  expect((await page.goto("/playwright-sparse-community"))?.status()).toBe(200);
  await page.evaluate(() => document.fonts.ready);
  const title = page.getByRole("heading", { name: "Sparse Community", level: 1 });
  const initials = page.getByRole("img", { name: "Sparse Community display image", includeHidden: true });
  const group = page.getByRole("link", { name: "VRChat group", exact: true });
  await expect(initials).toBeVisible();
  const groupLabel = group.getByText("VRChat group", { exact: true });
  const fontSize = (label: Locator) => label.evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize));
  const [normalTitleSize, normalGroupSize] = await Promise.all([fontSize(title), fontSize(groupLabel)]);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });

  function unbrokenWords(label: Locator) {
    return label.evaluate(element => {
      const text = element.firstChild;
      if (!(text instanceof Text)) throw new Error("Expected plain label text");
      const range = document.createRange();
      return Array.from(text.data.matchAll(/\S+/g)).flatMap(word => {
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        return range.getClientRects().length === 1 ? [word[0]] : [];
      });
    });
  }

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(group).toBeInViewport({ ratio: 1 });
    expect(await fontSize(title)).toBe(normalTitleSize * 2);
    expect(await fontSize(groupLabel)).toBe(normalGroupSize * 2);
    expect(await groupLabel.evaluate(element => {
      const label = document.createRange();
      label.selectNodeContents(element);
      return label.getClientRects().length;
    })).toBe(1);
    expect(await unbrokenWords(title)).toContain("Sparse");
    if (width === 320) {
      await expect(initials).toBeHidden();
    } else {
      expect(await unbrokenWords(title)).toContain("Community");
      await expect(initials).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("a sparse community highlights its group and confirms empty hosted events @fixture", async ({
  page,
}) => {
  const slug = "playwright-sparse-community";
  const groupUrl = "https://vrchat.com/home/group/grp_12345678-1234-1234-1234-123456789abc";
  await page.setViewportSize({ width: 320, height: 720 });
  expect((await page.goto(`/${slug}`))?.status()).toBe(200);

  const identity = page.getByRole("region", { name: "Sparse Community", exact: true });
  const status = identity.getByText("Unclaimed", { exact: true });
  await expect(status).toBeVisible();
  await expect(page.getByText("Unclaimed", { exact: true })).toHaveCount(1);
  const group = identity.getByRole("link", { name: "VRChat group", exact: true });
  await expect(group).toHaveAttribute("href", groupUrl);
  await expect(group).toBeInViewport({ ratio: 1 });
  await expect(
    identity.getByRole("link", { name: "Hosted events", exact: true, includeHidden: true }),
  ).toHaveCount(0);
  const ownership = page.getByRole("complementary", { name: "Profile ownership" });
  const claim = ownership.getByRole("link", { name: "Claim profile", exact: true });
  await expect(claim).toHaveAttribute("href", `/claim/${slug}?source=profile`);
  const suggestion = ownership.getByRole("link", { name: "Suggest an edit", exact: true });
  await expect(suggestion).toHaveAttribute("href", `/${slug}/edit?intent=suggest`);
  const [groupBounds, claimBounds] = await Promise.all([group.boundingBox(), claim.boundingBox()]);
  if (!groupBounds || !claimBounds)
    throw new Error("Missing community group link or claim action bounds");
  expect(claimBounds.height).toBeGreaterThanOrEqual(44);
  expect((await suggestion.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(groupBounds.y + groupBounds.height).toBeLessThan(claimBounds.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const events = page
    .getByRole("heading", { name: "Hosted events", exact: true })
    .locator("xpath=ancestor::section[1]");
  await expect(events.getByText("No events", { exact: true })).toBeVisible();
  await expect(events.getByRole("link", { name: "Add event", exact: true })).toHaveAttribute(
    "href",
    `/events/new?community=${slug}`,
  );
  const eventsBounds = await events.boundingBox();
  if (!eventsBounds) throw new Error("Missing hosted events bounds");
  expect(eventsBounds.y + eventsBounds.height).toBeLessThanOrEqual(claimBounds.y);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => document.fonts.ready);
  const [desktopGroupBounds, desktopTitleBounds] = await Promise.all([
    group.boundingBox(),
    identity.getByRole("heading", { name: "Sparse Community", level: 1 }).boundingBox(),
  ]);
  if (!desktopGroupBounds || !desktopTitleBounds)
    throw new Error("Missing desktop community identity or group link");
  expect(desktopGroupBounds.height).toBeGreaterThanOrEqual(44);
  expect(desktopGroupBounds.width).toBeLessThan(groupBounds.width);
  expect(desktopGroupBounds.x).toBeGreaterThan(desktopTitleBounds.x + desktopTitleBounds.width);
  expect(desktopGroupBounds.y).toBeLessThan(desktopTitleBounds.y + desktopTitleBounds.height);

  expect((await page.goto(`/${slug}-custom`))?.status()).toBe(200);
  await expect(
    page.getByRole("link", { name: "VRChat group Official meetup group", exact: true }),
  ).toHaveAttribute("href", groupUrl);

  await expectPopulatedCommunity(page, groupUrl, ownership, claim);
});

test("the rich community group shortcut uses a verified destination only when its group is unambiguous @fixture", async ({ page }) => {
  const hero = page.getByRole("region", { name: "Afterglow Social", exact: true });
  const group = hero.getByRole("link", { name: "VRChat group", exact: true });
  const groupUrl = "https://vrchat.com/home/group/grp_12345678-1234-1234-1234-123456789abc";
  expect((await page.goto("/playwright-afterglow-group-alias"))?.status()).toBe(200);
  await expect(group).toHaveAttribute("href", groupUrl);
  await expect(page.locator('a[href="https://vrc.group/TEST.1234"]')).toHaveCount(1);

  expect((await page.goto("/playwright-afterglow-group-ambiguous"))?.status()).toBe(200);
  await expect(hero.getByRole("link", { name: /Afterglow Harbor Sessions/ })).toBeVisible();
  await expect(group).toHaveCount(0);
  await expect(page.locator(`a[href="${groupUrl}"]`)).toHaveCount(1);
  await expect(page.locator('a[href="https://vrchat.com/home/group/grp_87654321-1234-1234-1234-123456789abc"]')).toHaveCount(1);
});
test("Back from a hosted event restores the Community event list @fixture", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: isMobile ? 320 : 390, height: 750 });
  const community = page.getByRole("heading", { name: "Afterglow Social", exact: true, level: 1 });
  const hero = page.getByRole("region", { name: "Afterglow Social", exact: true });
  const shortcut = hero.getByRole("link", { name: "Hosted events", exact: true });
  const events = page.getByRole("heading", { name: "Hosted events", exact: true, level: 2 });
  const eventSection = events.locator("xpath=ancestor::section[1]");
  for (const keyboard of [false, true]) {
    const title = keyboard ? "July Fourth Sessions" : "Afterglow Harbor Sessions";
    const card = eventSection.getByRole("link", { name: title, exact: true });
    const event = page.getByRole("heading", { name: title, exact: true, level: 1 });
    await page.goto("/playwright-group-population-multiple-events");
    const origin = page.url();
    await page.waitForFunction(() => Boolean(history.state?.__NA));

    await activateSectionLink(shortcut, keyboard, isMobile);
    await expect(page).toHaveURL(origin + "#profile-events");
    await expect(events).toBeFocused();
    if (keyboard) {
      await card.focus();
      await card.evaluate((link) => link.scrollIntoView({ block: "center", behavior: "instant" }));
    } else {
      await card.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy({ top: 16, behavior: "instant" }));
    }
    const scroll = await page.evaluate(() => window.scrollY);

    if (keyboard) await page.keyboard.press("Enter");
    else if (isMobile) await card.tap();
    else await card.click();
    await expect(event).toBeVisible();

    await expectHostedEventReturn(page, origin, keyboard, scroll, { card, community, event });
  }
});

test("an event entry stays above rich community content and the list follows the owner order @fixture", async ({ page, isMobile }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/playwright-group-population-multiple-events");
  const identity = page.getByRole("region", { name: "Afterglow Social", exact: true });
  const entry = identity.getByRole("link", { name: /Afterglow Harbor Sessions/ });
  const list = identity.getByRole("link", { name: "Hosted events", exact: true });
  const links = page.getByRole("heading", { name: "Links", exact: true });
  const activity = page.getByRole("heading", { name: "Activity", exact: true });
  const worlds = page.getByRole("heading", { name: "Worlds", exact: true });
  const events = page.getByRole("heading", { name: "Hosted events", exact: true });
  const eventSection = events.locator("xpath=ancestor::section[1]");
  const addEvent = eventSection.getByRole("link", { name: "Add event", exact: true });
  const firstEvent = eventSection.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  const source = eventSection.getByRole("link", { name: "Afterglow event listing", exact: true }).first();

  await expect(entry).toBeInViewport({ ratio: 1 });
  await expect(identity.getByRole("link", { name: /July Fourth Sessions/ })).toHaveCount(0);
  for (const [first, second] of [[entry, links], [links, activity], [activity, worlds], [worlds, events]]) {
    await expect(first).toBeVisible();
    await expect(second).toBeVisible();
    const [firstBox, secondBox] = await Promise.all([first.boundingBox(), second.boundingBox()]);
    if (!firstBox || !secondBox) throw new Error("Missing community section bounds");
    expect(firstBox.y).toBeLessThan(secondBox.y);
  }
  await list.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#profile-events$/);
  await expect(events).toBeFocused();
  const [headerBox, headingBox] = await Promise.all([page.getByRole("banner").boundingBox(), events.boundingBox()]);
  if (!headerBox || !headingBox) throw new Error("Missing anchored heading or header bounds");
  expect(headingBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
  await expect(firstEvent).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Tab");
  await expect(addEvent).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(firstEvent).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(source).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(firstEvent).toBeFocused();
  await expect(eventSection.getByRole("link", { name: "July Fourth Sessions", exact: true })).toBeVisible();

  await page.goto("/playwright-group-population-events");
  await expect(entry).toBeInViewport({ ratio: 1 });
  if (isMobile) await entry.tap();
  else await entry.click();
  await expect(page).toHaveURL(url => url.pathname === "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions");
  await expect(page.getByRole("heading", { level: 1, name: "Afterglow Harbor Sessions", exact: true })).toBeVisible();
});

test.describe("artless card variants", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test("keeps sparse and long event cards readable at their natural heights @fixture", async ({ page, request }) => {
    expect((await page.goto("/playwright-event-card-variants"))?.status()).toBe(200);
    const eventBase = "/playwright-afterglow-social/events";
    const externalEvent = eventBase + "/playwright-artless-date-external";
    const timedEvent = eventBase + "/playwright-artless-timed-long";
    const sparseTitle = page.getByRole("link", { name: "Independence Day Guest Sessions", exact: true });
    const timedTitle = page.getByRole("link", { name: "Harbor Sound System Presents the Late Night Interstellar Bassline Sessions", exact: true });
    const sparse = page.getByRole("article").filter({ has: sparseTitle });
    const timed = page.getByRole("article").filter({ has: timedTitle });

    await expect(sparseTitle).toHaveAttribute("href", externalEvent);
    await expect(timedTitle).toHaveAttribute("href", timedEvent);
    await expect(sparse.locator("time")).toHaveText(/Time TBA/);
    const source = sparse.getByRole("link", { name: "Guest event listing", exact: true });
    await expect(source).toHaveAttribute("href", "https://example.invalid/events/independence-day-guest-sessions");
    await expect(source).toHaveAttribute("target", "_blank");
    const start = timed.locator("time").first();
    const doors = timed.locator("time").last().locator("..");
    await expect(start).toHaveText(/Jun 14.*7:00 PM PDT/);
    await expect(doors).toHaveText(/Doors 6:30 PM/);
    await expect(timed.getByText("Afterglow Social and the Interstellar Sound System Collective", { exact: true })).toBeVisible();

    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const [shortCard, richCard] = await Promise.all([sparse.boundingBox(), timed.boundingBox()]);
      if (!shortCard || !richCard) throw new Error("Expected both event cards");
      expect(shortCard.height).toBeLessThan(richCard.height);
      const [startBox, doorsBox] = await Promise.all([start.boundingBox(), doors.boundingBox()]);
      if (!startBox || !doorsBox) throw new Error("Expected the event start and Doors");
      if (doorsBox.y > startBox.y + startBox.height) {
        expect(doorsBox.x).toBe(startBox.x);
        await expect(doors).toHaveCSS("padding-inline-start", "0px");
      }
    }
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 720 });
      const wraps = await timedTitle.evaluate((link) => {
        const original = link.textContent;
        link.textContent = "Interstellar".repeat(7) + "XYZ";
        try {
          const bounds = link.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(link);
          const lines = Array.from(text.getClientRects());
          return lines.length > 1 && lines.every((line) => line.right <= bounds.right + 1);
        } finally {
          link.textContent = original;
        }
      });
      expect(wraps).toBe(true);
    }

    for (const path of [externalEvent, timedEvent]) {
      expect((await request.get(path)).status()).toBe(200);
    }
  });
});

test("pictured profile occurrences keep their artwork and canonical link @fixture", async ({ page }) => {
  expect((await page.goto("/playwright-dj-aurora"))?.status()).toBe(200);
  const title = page.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  await expect(title).toHaveAttribute("href", /^\/playwright-afterglow-social\/events\//);
  const card = page.getByRole("article").filter({ has: title });
  await expect(card.locator(":scope > div").first()).toHaveCSS("background-image", /url\(/);
  await expect(card.getByText("Afterglow Social", { exact: true })).toBeVisible();
});
