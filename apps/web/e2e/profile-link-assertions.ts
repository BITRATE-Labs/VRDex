import { expect, type Page, type Locator } from "@playwright/test";
export async function observeProfileCopies(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          sessionStorage.setItem("copied-profile-link", text);
        },
      },
    });
  });
}
export async function expectProfileStream(page: Page, stream: string, context: string) {
  const card = page.getByRole("region", { name: context, exact: true });
  await expect(card.getByText("Community-submitted", { exact: true })).toHaveCount(
    stream === "suggested-aurora" ? 1 : 0,
  );
  for (const [device, value] of [
    ["Quest", `https://stream.vrcdn.live/live/${stream}.live.ts`],
    ["PC", `rtspt://stream.vrcdn.live/live/${stream}`],
  ]) {
    const endpoint = card.locator("code").filter({ hasText: value });
    await expect(endpoint).toHaveText(value);
    await expect(endpoint.locator("span")).toHaveText([
      device === "Quest" ? "https://stream.vrcdn.live/" : "rtspt://stream.vrcdn.live/",
      "live/",
      device === "Quest" ? `${stream}.live.ts` : stream,
    ]);
    const copyName = `Copy ${device} for ${context}`;
    const copy = card.getByRole("button", { name: copyName, exact: true });
    await expect(copy).toHaveAttribute("title", copyName);
    const narrow = (page.viewportSize()?.width ?? 1280) < 640;
    const visibleLabel = copy.getByText("Copy", { exact: true });
    if (narrow) {
      await expect(visibleLabel).toBeVisible();
      const bounds = await copy.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    } else {
      await expect(visibleLabel).toBeHidden();
    }
    await copy.click();
    const copied = card.getByRole("button", {
      name: `${device} copied for ${context}`,
      exact: true,
    });
    await expect(copied).toBeVisible();
    if (narrow) await expect(copied.getByText("Copied", { exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("copied-profile-link")))
      .toBe(value);
  }
}

export async function expectVisitorLinks(page: Page) {
  const linksSection = page.locator("#profile-links").locator("xpath=ancestor::section[1]");
  const soundCloud = linksSection.getByRole("link", { name: /^DJ Aurora SoundCloud/ });
  await expect(soundCloud).toHaveAttribute("href", "https://soundcloud.com/dj-aurora-example");
  const [vrchatLink, soundCloudLink, soundCloudTitle, soundCloudDomain, soundCloudIcon] =
    await Promise.all([
      linksSection.getByRole("link", { name: /^VRChat/ }).boundingBox(),
      soundCloud.boundingBox(),
      soundCloud.getByText("DJ Aurora SoundCloud", { exact: true }).boundingBox(),
      soundCloud.getByText("soundcloud.com", { exact: true }).boundingBox(),
      soundCloud.locator("svg.lucide-external-link").boundingBox(),
    ]);
  if (!vrchatLink || !soundCloudLink || !soundCloudTitle || !soundCloudDomain || !soundCloudIcon)
    throw new Error("Missing public visitor links");
  expect(vrchatLink.y).toBeLessThanOrEqual(633);
  expect(Math.min(vrchatLink.height, soundCloudLink.height)).toBeGreaterThanOrEqual(44);
  for (const { y, height } of [soundCloudTitle, soundCloudDomain, soundCloudIcon]) {
    expect(y + height).toBeLessThanOrEqual(760);
  }
}
export async function expectProfileShortcuts(page: Page, nav: Locator) {
  for (const [label, id] of [
    ["Links", "profile-links"],
    ["VRCDN", "profile-streams"],
    ["Upcoming events", "profile-events"],
    ["Media kit", "profile-media-kit"],
    ["Worlds", "profile-worlds"],
  ]) {
    const shortcut = nav.getByRole("link", { name: label, exact: true });
    const isStream = id === "profile-streams";
    const targetSection = isStream
      ? page.getByRole("complementary", { name: label, exact: true })
      : page.getByRole("heading", { name: label, exact: true });
    const section = isStream ? targetSection : targetSection.locator("xpath=ancestor::section[1]");
    const firstAction = section.locator("a[href]:visible, button:not([disabled]):visible").first();
    await expect(shortcut).toHaveAttribute("href", "#" + id);
    await expect(targetSection).toHaveAttribute("id", id);
    await shortcut.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL((url) => url.hash === "#" + id);
    await expect(targetSection).toBeFocused();
    await expect(targetSection).toBeInViewport();
    const [target, header] = await Promise.all([
      targetSection.boundingBox(),
      page.getByRole("banner").boundingBox(),
    ]);
    if (!target || !header) throw new Error("Missing profile section target or header bounds");
    expect(target.y).toBeGreaterThanOrEqual(header.y + header.height);
    await page.keyboard.press("Tab");
    await expect(firstAction).toBeFocused();
  }
}
export async function expectDesktopProfileSections(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const links = page
    .getByRole("heading", { name: "Links", exact: true })
    .locator("xpath=ancestor::section[1]");
  const streams = page.getByRole("complementary", { name: "VRCDN", exact: true });
  const events = page.getByRole("heading", { name: "Upcoming events", exact: true });
  await expect(events).toHaveCount(1);
  const [linkBounds, streamBounds, eventBounds] = await Promise.all([
    links.boundingBox(),
    streams.boundingBox(),
    events.boundingBox(),
  ]);
  if (!linkBounds || !streamBounds || !eventBounds)
    throw new Error("Missing desktop profile section bounds");
  expect(eventBounds.x).toBe(linkBounds.x);
  expect(eventBounds.x + eventBounds.width).toBeLessThan(streamBounds.x);
  expect(eventBounds.y).toBeGreaterThanOrEqual(linkBounds.y + linkBounds.height);
  expect(eventBounds.y).toBeLessThan(streamBounds.y + streamBounds.height);
  expect(
    await streams.evaluate((element) =>
      Boolean(
        element.compareDocumentPosition(document.getElementById("profile-events")!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ),
  ).toBe(true);
}

async function expectGroupedEventEntry(page: Page, groupUrl: string) {
  await page.setViewportSize({ width: 320, height: 568 });
  expect((await page.goto("/playwright-afterglow-social-group"))?.status()).toBe(200);
  const richIdentity = page.getByRole("region", { name: "Afterglow Social", exact: true });
  const richGroup = richIdentity.getByRole("link", { name: "VRChat group", exact: true });
  const groupedEntry = richIdentity.getByRole("link", { name: /Afterglow Harbor Sessions/ });
  await expect(richGroup).toHaveAttribute("href", groupUrl);
  await expect(richGroup).toHaveAttribute("target", "_blank");
  await expect(richGroup).toHaveAttribute("rel", "noreferrer");
  await expect(
    page.getByRole("link", { name: "VRChat group VRChat group 1234…9abc", exact: true }),
  ).toHaveAttribute("href", groupUrl);
  await expect(groupedEntry).toHaveAttribute(
    "href",
    "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions",
  );
  const [richGroupBox, groupedEntryBox] = await Promise.all([
    richGroup.boundingBox(),
    groupedEntry.boundingBox(),
  ]);
  if (!richGroupBox || !groupedEntryBox) throw new Error("Missing group or event entry bounds");
  expect(groupedEntryBox.y + groupedEntryBox.height).toBeLessThanOrEqual(richGroupBox.y);
  expect(richGroupBox.height).toBeGreaterThanOrEqual(44);
  await expect(groupedEntry).toBeInViewport({ ratio: 1 });
  await expect(richGroup).toBeInViewport({ ratio: 1 });
  await expect(groupedEntry.getByText("Hosted event", { exact: true })).toBeVisible();
  return { richIdentity, richGroup };
}
async function expectCommunityContent(
  page: Page,
  richIdentity: Locator,
  richGroup: Locator,
  ownership: Locator,
  claim: Locator,
) {
  await page.setViewportSize({ width: 320, height: 720 });
  expect((await page.goto("/playwright-afterglow-social"))?.status()).toBe(200);
  await expect(richGroup).toHaveCount(0);
  await expect(richIdentity.getByText("Unclaimed", { exact: true })).toBeVisible();
  await expect(page.getByText("Unclaimed", { exact: true })).toHaveCount(1);
  await expect(claim).toHaveAttribute("href", "/claim/playwright-afterglow-social?source=profile");
  await expect(
    ownership.getByRole("link", { name: "Suggest an edit", exact: true }),
  ).toHaveAttribute("href", "/playwright-afterglow-social/edit?intent=suggest");
  const richEventsHeading = page.getByRole("heading", { name: "Hosted events", exact: true });
  const richAddEvent = page.getByRole("link", { name: "Add event", exact: true });
  await expect(richAddEvent).toHaveAttribute(
    "href",
    "/events/new?community=playwright-afterglow-social",
  );
  const [headingBounds, addEventBounds] = await Promise.all([
    richEventsHeading.boundingBox(),
    richAddEvent.boundingBox(),
  ]);
  if (!headingBounds || !addEventBounds)
    throw new Error("Missing hosted events heading or action bounds");
  expect(addEventBounds.height).toBeGreaterThanOrEqual(44);
  expect(addEventBounds.x).toBeGreaterThan(headingBounds.x + headingBounds.width);
  expect(addEventBounds.y).toBeLessThan(headingBounds.y + headingBounds.height);
  expect(addEventBounds.y + addEventBounds.height).toBeGreaterThan(headingBounds.y);
  const visitorContent = [
    page.getByText("Afterglow event archive", { exact: true }),
    page.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true }),
    page.getByRole("heading", { name: "Worlds", exact: true }),
  ];
  const richClaims = await claim.boundingBox();
  if (!richClaims) throw new Error("Missing populated community claim bounds");
  for (const content of visitorContent) {
    await expect(content).toBeVisible();
    const bounds = await content.boundingBox();
    if (!bounds) throw new Error("Missing populated community content bounds");
    expect(bounds.y + bounds.height).toBeLessThan(richClaims.y);
  }
  await expect(page.getByText("No events", { exact: true })).toHaveCount(0);
}
async function expectHostedEventLinks(page: Page, richIdentity: Locator) {
  const entry = richIdentity.getByRole("link", { name: /Afterglow Harbor Sessions/ });
  const event = page.getByRole("link", { name: "Afterglow Harbor Sessions", exact: true });
  const eventPath = "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions";
  const source = event
    .locator("xpath=ancestor::article[1]")
    .getByRole("link", { name: "Afterglow event listing", exact: true });
  await expect(source).toHaveAttribute(
    "href",
    "https://example.invalid/events/afterglow-harbor-sessions",
  );
  await expect(source).toHaveAttribute("target", "_blank");
  await expect(
    richIdentity.getByRole("link", { name: "Hosted events", exact: true, includeHidden: true }),
  ).toHaveCount(0);
  await expect(entry).toHaveAttribute("href", eventPath);
  await expect(event).toHaveAttribute("href", eventPath);
  for (const action of [entry, event, source]) {
    const bounds = await action.boundingBox();
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
  }
  for (const [width, height] of [
    [320, 568],
    [390, 750],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(entry).toBeInViewport({ ratio: 1 });
    await expect(entry.locator("time")).toHaveAttribute("datetime", /Z$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await entry.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL((url) => url.pathname === eventPath);
  await expect(
    page.getByRole("heading", { level: 1, name: "Afterglow Harbor Sessions", exact: true }),
  ).toBeVisible();
}
export async function expectPopulatedCommunity(
  page: Page,
  groupUrl: string,
  ownership: Locator,
  claim: Locator,
) {
  const { richIdentity, richGroup } = await expectGroupedEventEntry(page, groupUrl);
  await expectCommunityContent(page, richIdentity, richGroup, ownership, claim);
  await expectHostedEventLinks(page, richIdentity);
}

export async function expectHostedEventReturn(
  page: Page,
  origin: string,
  keyboard: boolean,
  scroll: number,
  links: { card: Locator; community: Locator; event: Locator },
) {
  const { card, community, event } = links;
  for (let visit = 0; visit < 2; visit++) {
    await page.goBack();
    await expect(page).toHaveURL(origin + "#profile-events");
    await expect(community).toBeVisible();
    await expect
      .poll(
        () =>
          card.evaluate((link, enteredWithKeyboard) => {
            const active = document.activeElement;
            if (active === link || (!enteredWithKeyboard && active?.id === "profile-events"))
              return "restored";
            return {
              tag: active?.tagName,
              id: active?.id,
              href: active?.getAttribute("href"),
              scrollY,
              state: history.state?.vrdexEventEditorPosition,
            };
          }, keyboard),
        { message: `Hosted event Back focus, keyboard=${keyboard}, return=${visit + 1}` },
      )
      .toBe("restored");
    await expect(card).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() => page.evaluate((expected) => Math.abs(window.scrollY - expected), scroll))
      .toBeLessThan(3);

    if (visit === 0) {
      await page.goForward();
      await expect(event).toBeVisible();
    }
  }
}
