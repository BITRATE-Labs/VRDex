import { closeSiteMenu, openSiteMenu } from "./flow-navigation";
import { expect, type Page } from "@playwright/test";
import { AUTH_UNAVAILABLE_COPY } from "../src/lib/auth-copy";
import { expectDecodedImage } from "./image-readiness";

export { captureRouteScreenshot, prepareVisualPage, waitForVisualReady } from "./visual-page";

export const visualProfilePaths = {
  personPath: "/playwright-dj-aurora",
  verifiedPersonPath: "/basicbit",
  communityPath: "/playwright-afterglow-social",
  worldPath: "/playwright-neon-harbor",
  eventPath: "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions",
  eventWatchPath: "/playwright-afterglow-social/events/playwright-afterglow-watch-room",
  lookupPath: "/lookup?q=lineup",
} as const;

export type CapturedRoute = {
  name: string;
  path: string;
  expectPage: (page: Page) => Promise<void>;
};

export async function expectHomePage(page: Page) {
  await expect(page.getByRole("heading", { name: "DJs, clubs & events", exact: true })).toBeVisible();
  const input = page.getByRole("combobox", { name: /Search/i });
  await expect(input).toBeVisible();
  await expect(input.locator("xpath=ancestor::form")).toHaveAttribute("action", "/search");
  await expect(page.getByLabel("DJ name")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Search view" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "DJ links", exact: true })).toHaveCount(0);
  await openSiteMenu(page);
  await expect(page.getByRole("banner").getByRole("link", { name: "Discovery", exact: true })).toHaveAttribute("href", "/discovery");
  await expect(page.getByRole("banner").getByRole("button", { name: "Toggle color theme" })).toBeVisible();
  await closeSiteMenu(page);
  await expect(page.getByText(/Start with a name, scene, world, genre, or event/i)).toHaveCount(0);
  await expect(page.getByText("Start with a name or genre.", { exact: true })).toHaveCount(0);
  // Checked on the busiest route, because the footer is the only thing that
  // makes support and the developer pages reachable at all. Both were orphans
  // before it, and losing it would put them straight back.
  await expectFooterReachesSupport(page);
}

export async function expectDiscoveryPage(page: Page) {
  await expect(page.getByRole("heading", { name: /Discover VR/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /Search VRDex/i })).toBeVisible();
  await openSiteMenu(page);
  await expect(page.getByRole("banner").getByRole("button", { name: "Toggle color theme" })).toBeVisible();
  await closeSiteMenu(page);
  await expect(page.getByRole("heading", { name: /Upcoming events/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Featured worlds" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Neon Harbor", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /Afterglow Harbor Sessions/i }).first()).toBeVisible();
  await expect(page.getByLabel("Verified profile").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Featured", exact: true })).toHaveCount(0);
}

export async function expectSearchPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Search results" })).toHaveAccessibleDescription("Results for aurora");
  await expect(page.getByRole("button", { name: /Search VRDex/i })).toBeVisible();
  const results = page.getByRole("region", { name: "Search results" });
  const aurora = results.getByRole("link", { name: /^DJ Aurora\b/ });
  await expect(aurora).toBeVisible();
  await expect(aurora).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(aurora.locator("img")).toHaveAttribute("src", /\/api\/e2e\/fixture-assets\/fixture-aurora-profile-image$/);
  for (const image of await results.locator("img").all()) {
    await expectDecodedImage(image);
  }
  await expect(page.getByRole("heading", { name: /Upcoming events/i })).toHaveCount(0);
}

export async function expectLookupPage(page: Page) {
  await expect(page.getByRole("heading", { name: "DJ links", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Search results", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Search view" })).toHaveCount(0);
  await expect(page.getByLabel("DJ name")).toBeVisible();
  await openSiteMenu(page);
  await expect(page.getByRole("banner").getByRole("button", { name: "Toggle color theme" })).toBeVisible();
  await closeSiteMenu(page);
  await expect(page.getByRole("link", { name: "BASICBIT", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Princess Starlight Interstellar Bassline Orchestra", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Velvet Circuit", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Moth", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Website: basicbit.net", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Website: example.invalid", exact: true }).first()).toBeVisible();
  await expect(page.getByText("Genres:", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Claimed", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Software Dev | 3D Designer | VRDJ", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Multigenre DJ but I really love DnB <3", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open profile", exact: true })).toHaveCount(0);
}

export async function expectPrivateSeedLookupPage(page: Page) {
  const privateResult = page.locator(".lookup-result-card.ph-no-capture:visible");

  await expect(page.getByRole("heading", { name: "DJ links", exact: true })).toBeVisible();
  await expect(privateResult).toHaveCount(1);
  await expect(privateResult.getByText("DJ Northstar", { exact: true })).toBeVisible();
  await expect(privateResult.getByText("Northstar", { exact: true })).toBeVisible();
  await expect(privateResult).not.toContainText(/Private seed|NWinn|Source|Reviewed|Freshness|Jul 9, 2026|Checked Jul 8, 2026/);
  await expect(privateResult.getByRole("link", { name: "Twitch: dj-northstar" })).toBeVisible();
  await expect(privateResult.getByRole("link", { name: "VRChat profile VRChat", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open profile", exact: true })).toHaveCount(0);
}

export async function expectSubmitPage(page: Page) {
  await expectProtectedRouteRedirect(page, "/submit", "Add profile");
}

export async function expectSignInPage(page: Page, journeyLabel?: string) {
  // Assert the VRDex shell rather than the provider's step-specific heading.
  const heading = page.locator("h1#sign-in-heading");
  await expect(heading).toBeVisible();
  if (!journeyLabel) {
    await expect(heading).toHaveText("Sign in");
    return;
  }
  const shell = page.locator('section[aria-labelledby="sign-in-heading"]');
  const unavailable = await shell.getByText(AUTH_UNAVAILABLE_COPY, { exact: true }).count() > 0;
  await expect(heading).toHaveText(unavailable ? "Sign in" : journeyLabel);
  await expect(shell.getByText(journeyLabel, { exact: true })).toHaveCount(1);
}

async function expectProtectedRouteRedirect(page: Page, returnTo: string, journeyLabel?: string) {
  await expect(page).toHaveURL((url) =>
    url.pathname === "/sign-in" && url.searchParams.get("returnTo") === returnTo,
  );
  await expectSignInPage(page, journeyLabel);
}

export async function expectHandoffPage(page: Page) {
  await expect(page.getByRole("heading", { name: "DJ Aurora" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Choose the details to keep" })).toBeVisible();
  await expect(page.getByLabel("Include Display name")).toBeChecked();
  await expect(page.getByRole("button", { name: "Take ownership" })).toBeVisible();
}

export async function expectAccountPage(page: Page) {
  await expectProtectedRouteRedirect(page, "/account");
}

export async function expectAppearancePage(page: Page) {
  await expect(page.getByRole("heading", { name: "Personalization", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Privacy", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Profile picture shape and border" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Supporting section order" })).toBeVisible();
  await expect(page.getByLabel("Avatar roundedness")).toBeVisible();
}

export async function expectPrivacyPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Privacy", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Personalization", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Field visibility" })).toBeVisible();
  await expect(page.getByLabel("Bio visibility")).toBeVisible();
  await expect(page.getByText("Current settings", { exact: true })).toBeVisible();
}

export async function expectSupportPage(page: Page) {
  const formRegion = page.getByRole("main");
  await expect(formRegion.getByRole("heading", { name: "Contact VRDex" })).toBeVisible();
  await expect(formRegion.getByLabel("Request type")).toBeVisible();
  if (await formRegion.getByLabel("Request type").inputValue()) await expect(formRegion.getByLabel("Profile type", { exact: true })).toBeVisible();
  // A name-only opt-out with no type makes the acceptance resolver scan people
  // *and* communities, so this field is what stops one accepted request from
  // retracting every namesake of both kinds.
  await expect(formRegion.getByLabel("Message")).toBeVisible();
  await expect(formRegion.getByRole("button", { name: "Send request" })).toBeVisible();
  // The two suppression topics live in the same selector as the rest. They are
  // the reason this route replaced `/privacy/suppression` rather than sitting
  // beside it, so their absence would mean the fold silently came undone.
  await expect(
    formRegion.getByRole("option", { name: "Remove my listing" }),
  ).toHaveCount(1);
  await expect(
    formRegion.getByRole("option", { name: "Listing safety concern" }),
  ).toHaveCount(1);
}

/**
 * The old address, which is in the production smoke set and in whatever
 * bookmarks and operator replies already carry it. It has to land on the folded
 * form with its topic chosen, not on a 404.
 */
export async function expectSuppressionPage(page: Page) {
  await expect(page).toHaveURL((url) =>
    url.pathname === "/support" && url.searchParams.get("topic") === "owner_opt_out",
  );
  await expect(page.getByRole("main").getByLabel("Request type")).toHaveValue("owner_opt_out");
  await expectSupportPage(page);
}

/**
 * A bare `/support` opens with nothing chosen.
 *
 * The claim page's footer offers transfer, recovery, and dispute in one
 * sentence, so a link that preselected any of the three filed the other two
 * under the wrong heading. This is what stops that from coming back.
 */
export async function expectSupportPageWithNoTopicChosen(page: Page) {
  const formRegion = page.getByRole("main");
  await expect(formRegion.getByLabel("Request type")).toHaveValue("");
  await expect(formRegion.getByRole("button", { name: "Send request" })).toBeDisabled();
  await expectSupportPage(page);
}

export async function expectFooterReachesSupport(page: Page) {
  const footer = page.getByRole("navigation", { name: "Site" });

  await expect(footer.getByRole("link", { name: "Contact" })).toHaveAttribute("href", "/support");
  await expect(footer.getByRole("link", { name: "Developers" })).toHaveAttribute(
    "href",
    "/developers/api",
  );
}

export async function expectNewEventPage(page: Page) {
  await expectProtectedRouteRedirect(page, "/events/new", "Add event");
}

export async function expectDeveloperApiPage(page: Page) {
  await expect(page.getByRole("heading", { name: /VRDex Public API/i })).toBeVisible();
  const tools = page.getByRole("main").locator("summary").filter({ hasText: /^API tools$/ });
  await tools.press("Enter");
  await expect(page.getByRole("link", { name: "OpenAPI JSON" })).toBeVisible();
  await expect(page.getByRole("link", { name: "OpenAPI YAML" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Developer tokens" })).toBeVisible();
  await expect(page.getByRole("link", { name: "OAuth apps" })).toBeVisible();
  await tools.press("Enter");
  await expect(page.getByText("operations", { exact: false })).toBeVisible();
  await expect(page.getByText("/api/v0/search", { exact: true })).toBeVisible();
  await expect(page.getByText("/api/v0/openapi.json", { exact: true })).toBeVisible();
  await expect(page.getByText("/api/v0/openapi.yaml", { exact: true })).toBeVisible();
  await expect(page.getByText("/api/v0/worlds/{slug}/events", { exact: true })).toBeVisible();
}

export async function expectDeveloperTokensPage(page: Page) {
  await expectProtectedRouteRedirect(page, "/developers/tokens");
}

export async function expectOAuthAppsPage(page: Page) {
  await expectProtectedRouteRedirect(page, "/developers/apps");
}

export async function expectOAuthAuthorizeProblemPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Authorization request failed" })).toBeVisible();
  await expect(page.getByRole("link", { name: "API docs" })).toBeVisible();
  await expect(page.getByText(/response_type/i)).toBeVisible();
}

export async function expectPersonProfilePage(page: Page) {
  await expect(page.getByRole("heading", { name: "DJ Aurora" })).toBeVisible();
  const profileCard = page.getByRole("region", { name: "DJ Aurora" });
  const ownershipAction = page.getByRole("complementary", { name: "Profile ownership" });
  const claimLink = ownershipAction.getByRole("link", { name: "Claim profile" });
  await expect(ownershipAction.getByText("Is this your profile?", { exact: true })).toBeVisible();
  await expect(claimLink).toHaveAttribute("href", "/claim/playwright-dj-aurora?source=profile");
  await expect(ownershipAction.getByRole("link", { name: "Suggest an edit" })).toHaveAttribute(
    "href",
    "/playwright-dj-aurora/edit?intent=suggest",
  );
  await expect(ownershipAction.getByRole("link", { name: "Add media" })).toHaveCount(0);
  await expect(profileCard.getByRole("link", { name: "Claim profile" })).toHaveCount(0);
  expect(await claimLink.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(page.getByText("Melodic house DJ playing warm, vocal-led sets across VRChat club nights.")).toBeVisible();
  await expect(page.getByText("Known for sunrise handoffs, soft-focus visuals, and long blends that keep the room moving.")).toHaveCount(0);
  await expect(page.getByText(/Jan 1, 2025/i)).toHaveCount(0);
  await expect(page.getByText(/Source:/i)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Upcoming events" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Afterglow Harbor Sessions" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Links" })).toBeVisible();
  await expect(page.getByText(/Creator links/i)).toHaveCount(0);
  await expect(page.getByText("VRChat profile", { exact: true })).toBeVisible();
  await expect(page.getByText("DJ Aurora SoundCloud", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Watch", exact: true })).toHaveCount(0);
  // One badge per provider. The fixture is live on Twitch and on VRCDN, so a
  // single-match assertion would pass with either one of them missing.
  const liveBadges = page.getByText("Live now", { exact: true }).and(page.locator(":not(nav *)"));
  await expect(liveBadges).toHaveCount(2);
  await expect(liveBadges.first()).toBeVisible();
  await expect(liveBadges.last()).toBeVisible();
  await expect(page.getByRole("link", { name: /^Twitch /i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Open preview/ })).toHaveCount(0);
  await expectProfilePlaybackLinks(page, 2);
  // Live in this fixture, so the player is offered. It has to stay a control
  // rather than a connection: nothing may reach VRCDN until a viewer presses
  // it, or every visitor spends one of the operator's capped viewer slots.
  await expect(page.getByRole("button", { name: "Play VRCDN" })).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy Discord" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Media kit" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Primary logo/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /Download logos/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Worlds" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Neon Harbor/i })).toBeVisible();
}

export async function expectProfilePlaybackLinks(page: Page, count: number) {
  await expect(page.getByText("Playback links", { exact: true })).toHaveCount(0);
  for (const label of ["Quest", "PC"]) {
    const name = new RegExp(count > 1 ? `^Copy ${label} for .+$` : `^Copy ${label}$`);
    const buttons = page.getByRole("button", { name });
    await expect(buttons).toHaveCount(count);
    for (const button of await buttons.all()) await expect(button).toBeVisible();
  }
}

export async function expectProfileEditSignedOutPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Edit profile" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign-in required" })).toBeVisible();
  await expect(
    page.locator(
      'a[href="/sign-in?returnTo=%2Fplaywright-dj-aurora%2Fedit%3Fsection%3Dmedia%23media-contributions"]',
    ),
  ).toHaveText("Sign in");
}

export async function expectVerifiedPersonProfilePage(page: Page) {
  await expect(page.getByRole("heading", { name: "BASICBIT" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Profile ownership" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Claim profile" })).toHaveCount(0);
  await expect(page.getByLabel("Verified profile")).toBeVisible();
  await expect(page.getByText("Multigenre DJ but I really love DnB <3", { exact: true })).toBeVisible();
  await expect(page.getByText(/Public lookup seed for validating operator workflows/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy Discord" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Watch", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Twitch basic_bit", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open preview" })).toHaveCount(0);
  await expectProfilePlaybackLinks(page, 1);
  await expect(page.getByRole("link", { exact: true, name: "VRCDN stream" })).toHaveCount(0);
  // Twitch and the permanent VRCDN controls keep the Watch surface present.
  // The fixture has no confirmed VRCDN liveness, so only the player stays out.
  await expect(page.getByRole("button", { name: /^Play / })).toHaveCount(0);
}

export async function expectCommunityProfilePage(page: Page) {
  await expect(page.getByRole("heading", { name: "Afterglow Social" })).toBeVisible();
  const profileCard = page.getByRole("region", { name: "Afterglow Social" });
  const ownershipAction = page.getByRole("complementary", { name: "Profile ownership" });
  const claimLink = ownershipAction.getByRole("link", { name: "Claim profile" });
  await expect(ownershipAction.getByText("Manage this community?", { exact: true })).toBeVisible();
  await expect(claimLink).toHaveAttribute("href", "/claim/playwright-afterglow-social?source=profile");
  await expect(profileCard.getByRole("link", { name: "Claim profile" })).toHaveCount(0);
  expect(await claimLink.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(page.getByRole("heading", { name: "Hosted events" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Afterglow Harbor Sessions" })).toBeVisible();
  await expect(page.getByText("A warm VRChat club night for music-first communities.", { exact: true })).toBeVisible();
  await expect(page.getByText(/Club night \/ Global \/ Music \/ Dancing/i)).toHaveCount(0);
  await expect(page.getByText("Afterglow event archive", { exact: true })).toBeVisible();
  await expect(page.getByText("World Author", { exact: true })).toBeVisible();
}

export async function expectEventPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Afterglow Harbor Sessions" })).toBeVisible();
  await expect(page.locator('main time[datetime="2026-06-15T02:00:00.000Z"]').first()).toHaveText("Jun 15, 2026, 2:00 AM UTC");
  await expect(page.getByText(/Your time/i)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Lineup", exact: true })).toBeVisible();
  const schedule = page.getByRole("list").filter({ has: page.getByRole("link", { name: "DJ Aurora", exact: true }) });
  const slots = schedule.getByRole("listitem");
  await expect(slots).toHaveCount(2);
  await expect(slots.nth(0).getByRole("link", { name: "DJ Aurora", exact: true })).toHaveAttribute("href", "/playwright-dj-aurora");
  await expect(slots.nth(0).getByText("House", { exact: true })).toBeVisible();
  await expect(slots.nth(0).getByText("2:00 AM - 2:45 AM", { exact: true })).toBeVisible();
  await expect(slots.nth(1).getByText("DJ Lumen", { exact: true })).toBeVisible();
  await expect(slots.nth(1).getByText("Trance", { exact: true })).toBeVisible();
  await expect(slots.nth(1).getByText("2:45 AM - 3:30 AM", { exact: true })).toBeVisible();

  await expect(page.getByText("Participants", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "DJ Aurora", exact: true }).first()).toBeVisible();
  await expect(page.getByText("Neon Harbor", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add to calendar", exact: true })).toHaveAttribute(
    "href",
    "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions/calendar.ics",
  );
  await expect(page.getByRole("link", { name: "Edit event" })).toHaveCount(0);
  await expect(page.getByText("Afterglow watch link", { exact: true })).toBeVisible();
  await expect(page.getByText("VRCDN copy link", { exact: true })).toHaveCount(0);
  await expect(page.locator("summary", { hasText: "DJ links" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Host view", exact: true })).toBeVisible();
  await expect(page.locator('a[href="https://stream.vrcdn.live/live/playwright-afterglow-harbor-sessions.live.ts"]')).toHaveCount(0);
  await expect(page.getByText("Watch now", { exact: true })).toHaveCount(0);
}

export async function expectEventWatchPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Afterglow Watch Room" })).toBeVisible();
  // Offered, not connected. The player attaches to VRCDN only once a viewer
  // presses play, so there is no `video` on the page until it is used -- which
  // is what keeps a scheduled event's watch page from spending a viewer slot
  // per visitor.
  //
  // Deliberately not clicked through: this runs inside the snapshot spec too,
  // so a click would put a real connection to `stream.vrcdn.live` into CI and
  // capture a connecting player as the baseline.
  const play = page.getByRole("button", { name: "Play Afterglow Watch Room", exact: true });
  await expect(play.getByText("Play", { exact: true })).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);

  const poster = page.getByAltText("Afterglow Watch Room poster", { exact: true });
  await expect(poster).toBeVisible();
  if ((page.viewportSize()?.width ?? Infinity) < 1024) {
    await expect.poll(async () => {
      const [playBox, posterBox] = await Promise.all([play.boundingBox(), poster.boundingBox()]);
      return playBox !== null && posterBox !== null && playBox.y < posterBox.y;
    }).toBe(true);
  }
  // No open affordance for a VRCDN stream, because there is nowhere to open: the
  // service publishes no page for one. The player above is the whole surface.
  // This used to assert an `https://vrcdn.live/<id>` href, which answered 404.
  await expect(page.getByRole("link", { name: "Open stream" })).toHaveCount(0);
  await expect(page.getByText("YouTube archive link", { exact: true })).toBeVisible();
  await expect(page.locator('a[href="https://www.twitch.tv/twitchdev"]')).toHaveCount(1);
  await expect(page.locator('a[href="https://www.twitch.tv/twitchdev"]')).toBeVisible();
  await expect(page.locator("summary", { hasText: "DJ links" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Host view", exact: true })).toBeVisible();
}

export async function expectVrcdnMediaLinkPreviewPage(page: Page) {
  await expect(page.getByRole("heading", { name: "VRCDN media-link input" })).toBeVisible();
  await expect(page.getByText("https://stream.vrcdn.live/live/basicbit.live.ts", { exact: true })).toBeVisible();
  await expect(page.getByText("Quest MPEG-TS", { exact: true })).toBeVisible();
  await expect(page.getByText("PC RTSPT", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open preview" })).toHaveAttribute(
    "href",
    "https://panel.vrcdn.live/preview/basicbit",
  );
  await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(2);
}

export async function expectCommunityTelemetryPage(page: Page) {
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Public profile" })).toHaveAttribute("href", "/the-faceless");
  await expect(page.getByText("54", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("img", { name: /Population over time/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Active instances over time/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Group members over time/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /wrld_faceless instance population/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Coverage" })).toBeVisible();
  // Publication controls now live in the club's Data visibility screen.
  await expect(page.getByRole("heading", { name: "Public stats" })).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Event associations" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(2);
  const chartRange = page.getByRole("combobox", { name: "Chart range" });
  await chartRange.focus();
  await page.keyboard.press("End");
  await expect(chartRange).toHaveValue("720");
  await page.keyboard.press("Home");
  await expect(chartRange).toHaveValue("24");
  const overflows = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflows).toBe(false);
}

export async function expectWorldProfilePage(page: Page) {
  await expect(page.getByRole("heading", { name: "Neon Harbor", exact: true })).toBeVisible();
  await expect(page.getByText(/World profile/i)).toHaveCount(0);
  await expect(page.getByText(/wrld_/i)).toHaveCount(0);
  await expect(page.getByText(/Neon Harbor mixes warm booth lighting/i)).toBeVisible();
  await expect(page.getByText(/Events at this world/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Afterglow Harbor Sessions" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Neon Harbor Opening Night" })).toBeVisible();
}

export const capturedRoutes: CapturedRoute[] = [
  {
    name: "home",
    path: "/",
    expectPage: expectHomePage,
  },
  {
    name: "discovery",
    path: "/discovery",
    expectPage: expectDiscoveryPage,
  },
  {
    name: "submit",
    path: "/submit",
    expectPage: expectSubmitPage,
  },
  {
    name: "sign-in",
    path: "/sign-in",
    expectPage: expectSignInPage,
  },
  {
    name: "handoff-ready",
    path: "/handoff/playwright-ready",
    expectPage: expectHandoffPage,
  },
  {
    name: "account-signed-out",
    path: "/account",
    expectPage: expectAccountPage,
  },
  {
    name: "appearance-demo",
    path: "/account/appearance",
    expectPage: expectAppearancePage,
  },
  {
    name: "privacy-demo",
    path: "/account/privacy",
    expectPage: expectPrivacyPage,
  },
  {
    name: "search",
    path: "/search?q=aurora",
    expectPage: expectSearchPage,
  },
  {
    name: "lookup",
    path: visualProfilePaths.lookupPath,
    expectPage: expectLookupPage,
  },
  {
    name: "lookup-private-seed",
    path: "/lookup?q=nwinn",
    expectPage: expectPrivateSeedLookupPage,
  },
  {
    name: "support",
    path: "/support",
    expectPage: expectSupportPageWithNoTopicChosen,
  },
  {
    name: "privacy-suppression",
    path: "/privacy/suppression",
    expectPage: expectSuppressionPage,
  },
  {
    name: "event-new-signed-out",
    path: "/events/new",
    expectPage: expectNewEventPage,
  },
  {
    name: "developer-api",
    path: "/developers/api",
    expectPage: expectDeveloperApiPage,
  },
  {
    name: "developer-tokens-signed-out",
    path: "/developers/tokens",
    expectPage: expectDeveloperTokensPage,
  },
  {
    name: "developer-oauth-apps-signed-out",
    path: "/developers/apps",
    expectPage: expectOAuthAppsPage,
  },
  {
    name: "oauth-authorize-invalid",
    path: "/oauth/authorize",
    expectPage: expectOAuthAuthorizeProblemPage,
  },
  {
    name: "person-profile",
    path: visualProfilePaths.personPath,
    expectPage: expectPersonProfilePage,
  },
  {
    name: "verified-person-profile",
    path: visualProfilePaths.verifiedPersonPath,
    expectPage: expectVerifiedPersonProfilePage,
  },
  {
    name: "community-profile",
    path: visualProfilePaths.communityPath,
    expectPage: expectCommunityProfilePage,
  },
  {
    name: "world-profile",
    path: visualProfilePaths.worldPath,
    expectPage: expectWorldProfilePage,
  },
  {
    name: "event-profile",
    path: visualProfilePaths.eventPath,
    expectPage: expectEventPage,
  },
  {
    name: "event-watch-surface",
    path: visualProfilePaths.eventWatchPath,
    expectPage: expectEventWatchPage,
  },
  {
    name: "vrcdn-media-link-preview",
    path: "/playwright/vrcdn-media-links",
    expectPage: expectVrcdnMediaLinkPreviewPage,
  },
  {
    name: "community-telemetry",
    path: "/playwright/community-telemetry",
    expectPage: expectCommunityTelemetryPage,
  },
];

export const productionSmokeRoutes: CapturedRoute[] = capturedRoutes.filter((route) =>
  // `privacy-suppression` stays alongside `support`: it is now a redirect, and
  // the redirect is the part that keeps every bookmark and operator reply
  // already carrying that address out of a 404.
  ["submit", "sign-in", "support", "privacy-suppression", "event-new-signed-out"].includes(
    route.name,
  ),
);
