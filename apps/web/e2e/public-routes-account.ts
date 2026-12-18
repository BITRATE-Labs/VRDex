import { errors, expect, test, type Page, type Locator } from "@playwright/test";
import { AUTH_UNAVAILABLE_COPY } from "../src/lib/auth-copy";
import { toggleSiteTheme } from "./flow-navigation";
import { expectSearchPage, expectSignInPage, visualProfilePaths } from "./public-routes";

function suggestionCandidates(isHostedRun: boolean) {
  const hostedSlug = process.env.PLAYWRIGHT_SUGGESTION_PROFILE?.trim();
  if (isHostedRun && hostedSlug) expect(hostedSlug, "Expected a public club slug").toMatch(/^[a-z0-9-]+$/i);
  const hostedCandidates = hostedSlug ? [`/${hostedSlug}`] : ["/lost-in-a-vortex", "/sanctum", "/plur-fam"];
  return isHostedRun ? hostedCandidates : ["/playwright-sparse-community"];
}

async function openSuggestionProfile(page: Page, main: Locator, suggestion: Locator, isHostedRun: boolean) {
  const unavailable: string[] = [];
  // A public club can become claimed. Use another candidate if the action is gone.
  for (const candidate of suggestionCandidates(isHostedRun)) {
    const response = await page.goto(candidate);
    if (isHostedRun && response?.status() === 404) {
      unavailable.push(`${candidate} returned 404`);
      continue;
    }
    expect(response?.status()).toBe(200);
    const heading = main.getByRole("heading", { level: 1 });
    await expect(heading).toBeVisible();

    const clubOptions = main.getByRole("button", { name: "Club options" });
    try {
      await suggestion.or(clubOptions).first().waitFor({ state: "visible", timeout: 5000 });
    } catch (error) {
      if (isHostedRun && error instanceof errors.TimeoutError) {
        unavailable.push(`${candidate} rendered without a visible suggestion action`);
        continue;
      }
      throw error;
    }
    if (await clubOptions.isVisible()) await clubOptions.click();
    if (isHostedRun && !(await suggestion.isVisible())) {
      unavailable.push(`${candidate} has no public suggestion action`);
      continue;
    }
    await expect(suggestion).toBeVisible();

    const name = (await heading.textContent())?.trim() ?? "";
    expect(name).not.toBe("");
    return { path: new URL(page.url()).pathname, name };
  }
  throw new Error(`No eligible club for the hosted suggestion smoke. ${unavailable.join("; ")}. Set VRDEX_PRODUCTION_SMOKE_SUGGESTION_PROFILE to an unclaimed club slug.`);
}

export function registerAccountEntry(isHostedRun: boolean) {
  test("sign-in offers a route to create an account", async ({ page }) => {
    await page.goto("/sign-in");

    // The credential fields and the progressive-disclosure button belonged to the
    // removed VRDex form; Clerk's identifier-first UI owns them now and asserting
    // its markup would break on any upstream change. What is still VRDex's, and
    // still worth guarding, is that a visitor can reach account creation — the
    // action Clerk routes to `/sign-up`, which needs its own catch-all route to
    // exist rather than 404.
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();

    await page.goto("/sign-up");
    const shell = page.getByRole("region", { name: "Create account", exact: true });
    const title = shell.getByRole("heading", { name: "Create account", exact: true, level: 1 });
    await expect(shell).toBeVisible();
    if (await shell.getByText(AUTH_UNAVAILABLE_COPY, { exact: true }).count()) {
      await expect(title).toBeVisible();
      await expect(title).not.toHaveClass(/\bsr-only\b/);
    } else {
      await expect(title).toHaveClass(/\bsr-only\b/);
    }
  });

  test("legacy discovery query redirects to search", async ({ page }) => {
    await page.goto("/discover?q=aurora");
    await expect(page).toHaveURL(/\/search\?q=aurora$/);

    if (process.env.PLAYWRIGHT_BASE_URL) {
      await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
      await expect(page.getByRole("region", { name: "Search results" })).toHaveAccessibleDescription("Results for aurora");
      await expect(page.getByRole("button", { name: /Search VRDex/i })).toBeVisible();
      return;
    }

    await expectSearchPage(page);
  });

  test("legacy root query and lookup URL keep the DJ lookup destination", async ({ page }) => {
    for (const path of ["/?q=%20BASICBIT%20", "/lookup?q=BASICBIT"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
      await expect(page.getByLabel("DJ name")).toHaveValue("BASICBIT");
      await expect(page.getByRole("navigation", { name: "Search view" })).toHaveCount(0);
      await expect(page.getByRole("banner").getByRole("button", { name: "Search", exact: true })).toBeVisible();
    }
  });

  test("missing public event offers themed recovery", async ({ page }) => {
    test.skip(isHostedRun, "The invalid canonical route uses a local public event fixture.");

    const wrongCommunityPath = visualProfilePaths.eventPath.replace(
      "/playwright-afterglow-social/",
      "/playwright-wrong-community/",
    );
    const response = await page.goto(wrongCommunityPath);
    expect(response?.status()).toBe(404);

    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "404", exact: true })).toBeVisible();
    await expect(main.getByText("This page could not be found.", { exact: true })).toBeVisible();
    await expect(main.getByRole("link", { name: "Search", exact: true })).toHaveAttribute("href", "/search");
    const discovery = main.getByRole("link", { name: "Discovery", exact: true });
    await expect(discovery).toHaveAttribute("href", "/discovery");

    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const lightBackground = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
    await expect(main).toHaveCSS("background-color", lightBackground);

    await toggleSiteTheme(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const darkBackground = await page.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
    expect(darkBackground).not.toBe(lightBackground);
    await expect(main).toHaveCSS("background-color", darkBackground);

    await discovery.click();
    await expect(page).toHaveURL("/discovery");
  });


  test("legacy media contribution route rejects claimed profiles", async ({ page }) => {
    test.skip(isHostedRun, "The Playwright-only media contribution flag is local-only.");

    const response = await page.goto(`${visualProfilePaths.verifiedPersonPath}/contribute-media`);

    expect(response?.status()).toBe(404);
  });

  test("private profile claim actions stay on owner-aware routes", async ({ page }) => {
    test.skip(isHostedRun, "The Playwright-only claim fixture is not enabled on hosted targets.");

    await page.goto("/playwright/claim?private=1");

    await expect(page.getByRole("link", { name: "Back to account" })).toHaveAttribute("href", "/account");
    await expect(page.getByRole("link", { name: "Manage profile" })).toHaveAttribute(
      "href",
      "/account/appearance?profileId=playwright-profile",
    );
    await expect(page.getByRole("link", { name: "View profile" })).toHaveCount(0);
    await expect(page.getByText("vrdex.net/basicbit")).toHaveCount(0);

    await page.getByRole("link", { name: "Manage profile" }).click();
    await expect(page).toHaveURL(/\/account\/appearance\?profileId=playwright-profile$/);
    await expect(page.getByRole("link", { name: "View profile" })).toHaveCount(0);
  });

  test("sign-in describes recognized contribution return paths without echoing them", async ({ page }) => {
    const cases = [
      ["/submit", "Add profile"],
      ["/claim/playwright-sparse-import?source=profile", "Claim profile"],
      ["/playwright-sparse-import/edit?section=media#media-contributions", "Edit profile"],
      ["/account"],
      ["https://example.invalid/submit"],
      ["https://example.invalid/events/new"],
      ["/events/newer"],
      ["/claim/"],
    ] as const;
    for (const [returnTo, journeyLabel] of cases) {
      expect((await page.goto("/sign-in?" + new URLSearchParams({ returnTo })))?.status()).toBe(200);
      await expectSignInPage(page, journeyLabel);
      if (!journeyLabel) {
        await expect(page.getByText("Manage your VRDex profile and events.", { exact: true })).toBeVisible();
      }
    }
  });

  test("the public suggestion keeps the profile and task through account entry", async ({ page }) => {
    const main = page.getByRole("main");
    const suggestion = page.getByRole("link", { name: "Suggest an edit", exact: true });
    const { path, name } = await openSuggestionProfile(page, main, suggestion, isHostedRun);
    const returnTo = `${path}/edit?intent=suggest`;
    await expect(suggestion).toHaveAttribute("href", returnTo);
    await suggestion.click();
    await expect(page).toHaveURL((url) => url.pathname === `${path}/edit` || url.pathname === "/sign-in");

    if (new URL(page.url()).pathname === `${path}/edit`) {
      await expect(main.getByRole("heading", { name: "Suggest an edit", exact: true })).toBeVisible();
      await expect(main.getByText(name, { exact: true })).toBeVisible();
      const signIn = main.getByRole("link", { name: "Sign in", exact: true });
      if (await signIn.isVisible()) await signIn.click();
    }
    await expect(page).toHaveURL((url) => url.pathname === "/sign-in" && url.searchParams.get("returnTo") === returnTo);
    await expect(main.getByRole("heading", { name: "Suggest an edit", exact: true })).toBeVisible();
    await expect(main.getByText(name, { exact: true })).toBeVisible();

    await page.goto("/sign-up?" + new URLSearchParams({ returnTo }));
    await expect(main.getByRole("heading", { name: "Suggest an edit", exact: true })).toBeVisible();
    await expect(main.getByText(name, { exact: true })).toBeVisible();
  });

  test("direct and ineligible profile edits keep the ordinary editor entry", async ({ page }) => {
    const paths = [
      "/playwright-sparse-community/edit",
      "/playwright-sparse-community/edit?intent=suggest&intent=suggest",
      "/basicbit/edit?intent=suggest",
      "/playwright-missing-contribution/edit?intent=suggest",
    ];
    for (const path of paths) {
      await page.goto(path);
      const main = page.getByRole("main");
      await expect(main.getByRole("heading", { name: "Edit profile", exact: true })).toBeVisible();
      await expect(main.getByRole("heading", { name: "Suggest an edit", exact: true })).toHaveCount(0);
      await expect(main.getByText("Sparse Community", { exact: true })).toHaveCount(0);
    }

    for (const returnTo of paths.slice(1)) {
      await page.goto("/sign-in?" + new URLSearchParams({ returnTo }));
      await expectSignInPage(page, "Edit profile");
      await expect(page.getByRole("main").getByText("Sparse Community", { exact: true })).toHaveCount(0);
    }
  });

  test("Clerk account switches retain the contribution return target", async ({ page }) => {
    test.skip(process.env.PLAYWRIGHT_SKIP_CLERK_SWITCH === "true", "The deployed health workflow has no canonical Clerk origin.");
    const returnTo = "/submit";
    const clerkBaseUrl = process.env.PLAYWRIGHT_CLERK_BASE_URL?.trim();

    function openAccountPage(path: string) {
      return page.goto(clerkBaseUrl ? new URL(path, clerkBaseUrl).href : path);
    }

    await openAccountPage("/sign-in?" + new URLSearchParams({ returnTo }));
    await expectSignInPage(page, "Add profile");
    const localProviderUnavailable = !isHostedRun
      && await page.getByText(AUTH_UNAVAILABLE_COPY, { exact: true }).count() > 0;

    async function switchTo(label: string, pathname: string) {
      const link = page.getByRole("main").getByRole("link", { name: label, exact: true });
      await expect(link, `Expected Clerk's ${label} link on ${new URL(page.url()).origin}. Set PLAYWRIGHT_CLERK_BASE_URL if this deployment is on a different host.`).toBeVisible();
      const url = new URL((await link.getAttribute("href"))!, page.url());
      expect(url.origin).toBe(new URL(page.url()).origin);
      expect(url.pathname).toBe(pathname);
      expect(url.searchParams.get("returnTo")).toBe(returnTo);
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL((next) => next.pathname === pathname);
    }

    if (localProviderUnavailable) {
      await openAccountPage("/sign-up?" + new URLSearchParams({ return_to: returnTo }));
    } else {
      await switchTo("Sign up", "/sign-up");
    }
    const signUpShell = page.locator('section[aria-labelledby="sign-up-heading"]');
    await expect(signUpShell.getByText("Add profile", { exact: true })).toBeVisible();

    if (!localProviderUnavailable) {
      await switchTo("Sign in", "/sign-in");
      await expectSignInPage(page, "Add profile");
    }
  });

  test("direct account routes preserve or reject return targets on the smoke host", async ({ page }) => {
    const returnTo = "/submit";
    await page.goto("/sign-in?" + new URLSearchParams({ return_to: returnTo }));
    await expectSignInPage(page, "Add profile");
    await page.goto("/sign-in?" + new URLSearchParams({ returnTo: "/events/new", return_to: returnTo }));
    await expectSignInPage(page, "Add event");

    await page.goto("/sign-up?" + new URLSearchParams({ return_to: "https://example.invalid/submit" }));
    await expect(page.locator("h1#sign-up-heading")).toHaveText("Create account");
    await expect(page.getByRole("main").getByText("Add profile", { exact: true })).toHaveCount(0);
  });

  test("add event sign-in keeps the contribution context and full return target", async ({ page }) => {
    for (const returnTo of [
      "/events/new",
      "/events/new?community=playwright-afterglow-social",
      "/events/new?draft=fixture-draft",
      "/events/new?community=playwright-afterglow-social&draft=fixture-draft",
    ]) {
      expect((await page.goto(returnTo))?.status()).toBe(200);
      await expect(page).toHaveURL(
        (url) => url.pathname === "/sign-in" && url.searchParams.get("returnTo") === returnTo,
      );
      await expectSignInPage(page, "Add event");
      await expect(page.locator('section[aria-labelledby="sign-in-heading"]')).not.toContainText(returnTo);
    }
  });
}
