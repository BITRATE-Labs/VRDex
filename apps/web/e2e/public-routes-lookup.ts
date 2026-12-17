import { expect, test } from "@playwright/test";
import { waitForPublicSearchHydration } from "./public-search-fixture";
import { expectEventPage } from "./public-routes";

export function registerLookupSmoke() {
  test("event short link redirects to its public event", async ({ page }) => {
    await page.goto("/l/afh2x67");
    await expect(page).toHaveURL(
      /\/playwright-afterglow-social\/events\/playwright-afterglow-harbor-sessions$/,
    );
    await expectEventPage(page);
  });

  test("lookup suggestions select a public person row", async ({ page }) => {
    await page.goto("/lookup");
    await page.getByLabel("DJ name").fill("b");
    const basicBitOption = page.getByRole("option", { name: /BASICBIT/i });
    await expect(basicBitOption).toHaveCount(1);
    await expect(basicBitOption).not.toContainText("Private seed");
    await page.getByLabel("DJ name").press("ArrowDown");
    await expect(page.getByRole("option", { selected: true })).toHaveClass(/bg-surface-strong/);
    await basicBitOption.click();
    await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
    await expect(page.getByRole("link", { name: "BASICBIT", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Website: basicbit.net", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "VRCDN stream preview", exact: true })).toBeVisible();
    await expect(page.locator('input[value="basic_bit"]')).toHaveCount(2);
    await expect(page.getByRole("link", { name: /Discord:/ })).toHaveCount(0);
    await expect(page.locator("code").filter({ hasText: "https://stream.vrcdn.live/live/basicbit.live.ts" })).toHaveCount(2);
    await expect(page.locator("code").filter({ hasText: "rtspt://stream.vrcdn.live/live/basicbit" })).toHaveCount(2);
    await expect(page.locator('input[value="https://www.twitch.tv/basic_bit"]')).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Twitch: twitch.tv", exact: true })).toBeVisible();
    await expect(page.getByText("BASIC", { exact: true })).toHaveCount(2);
    const copyButton = page.getByRole("button", { name: "Copy" }).first();
    const copyButtonWidth = await copyButton.evaluate((element) => (element as HTMLElement).offsetWidth);
    await copyButton.click();
    const copiedButton = page.getByRole("button", { name: "Copied" }).first();
    await expect(copiedButton).toBeVisible();
    const copiedButtonWidth = await copiedButton.evaluate((element) => (element as HTMLElement).offsetWidth);
    expect(copiedButtonWidth).toBe(copyButtonWidth);
    await expect.poll(async () => await page.evaluate(() => JSON.parse(window.localStorage.getItem("vrdex.lookup.recentSearches") ?? "[]")[0])).toBe("BASICBIT");
    await page.getByRole("button", { name: "Clear lookup" }).click();
    await page.getByLabel("DJ name").focus();
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toBeVisible();
  });

  test("lookup hides stale suggestions as soon as the visible query changes", async ({ page }) => {
    await page.goto("/search?view=dj");
    const lookupInput = page.getByLabel("DJ name");

    await lookupInput.fill("b");
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toBeVisible();
    await lookupInput.fill("unrelated query");
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toHaveCount(0);
  });

  test("lookup promotes Shift+Enter and multiline paste into bulk mode", async ({ page }) => {
    await page.goto("/search?view=dj");
    const lookupInput = page.getByLabel("DJ name");

    await lookupInput.fill("BASICBIT");
    await lookupInput.press("Shift+Enter");

    const shiftedBulkEditor = page.getByLabel("Lineup text");
    await expect(shiftedBulkEditor).toBeFocused();
    await expect(shiftedBulkEditor).toHaveValue("BASICBIT\n");
    await expect(page.getByRole("button", { name: "Single" })).toHaveAttribute("aria-pressed", "true");

    await page.goto("/search?view=dj");
    const pasteTarget = page.getByLabel("DJ name");

    await pasteTarget.evaluate((element) => {
      const clipboardData = new DataTransfer();

      clipboardData.setData("text/plain", "BASICBIT\nDJ Aurora");
      element.dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }));
    });

    const pastedBulkEditor = page.getByLabel("Lineup text");
    await expect(pastedBulkEditor).toBeFocused();
    await expect(pastedBulkEditor).toHaveValue("BASICBIT\nDJ Aurora");
    await expect(page.getByText("2 pasted entries")).toBeVisible();
  });

  test("standard search hides stale suggestions as soon as the visible query changes", async ({ page }) => {
    await page.goto("/search");
    const searchInput = page.getByRole("combobox", { name: /Search/i });

    await searchInput.fill("basic");
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toBeVisible();
    await searchInput.fill("unrelated query");
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toHaveCount(0);
  });

  test("standard search keeps typeahead and submission within the active entity filter", async ({ page }) => {
    await page.goto("/search?q=BASICBIT&type=person");
    const searchInput = page.getByRole("combobox", { name: /Search/i });
    const suggestionResponse = page.waitForResponse((response) =>
      response.url().includes("/search/suggest?q=Afterglow&type=person"),
    );

    await searchInput.fill("Afterglow");
    await suggestionResponse;
    await expect(page.getByRole("option", { name: /Afterglow Harbor Sessions/i })).toHaveCount(0);
    await expect(page.getByRole("option", { name: /Afterglow Social/i })).toHaveCount(0);

    await searchInput.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=Afterglow&type=person$/);
    await expect(page.getByRole("link", { name: "People" })).toHaveAttribute("aria-current", "page");
  });

  test("unified search preserves BASICBIT identity across standard and legacy DJ URLs", async ({ page }) => {
    await page.goto("/search?q=BASICBIT");

    await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
    const standardResults = page.getByRole("region", { name: "Search results" });
    const standardResult = standardResults.getByRole("link", { name: /\bBASICBIT\b/ });
    await expect(standardResult).toHaveCount(1);
    await expect(standardResult).toBeVisible();
    await expect(standardResult).toHaveAttribute("href", "/basicbit");
    await expect(standardResult.getByText("Software Dev | 3D Designer | VRDJ")).toBeVisible();
    const standardAvatar = standardResult.locator("img");
    await expect(standardAvatar).toBeVisible();
    await expect(standardAvatar).toHaveAttribute("src", /fixture-avatar-velvet-circuit\.svg/);

    await page.reload();
    await expect(page).toHaveURL(/\/search\?q=BASICBIT$/);
    await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
    await expect(standardResult).toBeVisible();
    await expect(standardResult).toHaveAttribute("href", "/basicbit");

    await expect(page.getByRole("link", { name: "DJ links", exact: true })).toHaveCount(0);
    await page.goto("/search?q=BASICBIT&view=dj");
    await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
    await expect(page.getByRole("heading", { name: "DJ links", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Search results", exact: true })).toHaveAttribute("href", "/search?q=BASICBIT");
    const djResult = page.getByRole("region", { name: "Lookup results" }).getByRole("link", { name: "BASICBIT", exact: true });
    await expect(djResult).toBeVisible();
    await expect(djResult).toHaveAttribute("href", "/basicbit");
    await expect(page.getByRole("link", { name: "Website: basicbit.net", exact: true })).toBeVisible();
    const djAvatar = page.locator(".lookup-avatar img").first();
    await expect(djAvatar).toBeVisible();
    await expect(djAvatar).toHaveAttribute("src", /fixture-avatar-velvet-circuit\.svg/);

    await page.reload();
    await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
    await expect(page.getByRole("link", { name: "Search results", exact: true })).toHaveAttribute("href", "/search?q=BASICBIT");
    await expect(djResult).toBeVisible();
    await expect(djResult).toHaveAttribute("href", "/basicbit");

    await page.getByRole("link", { name: "Search results", exact: true }).click();
    await expect(page).toHaveURL(/\/search\?q=BASICBIT$/);
    await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
    await expect(page.getByRole("link", { name: "Search results", exact: true })).toHaveAttribute("href", "/search?q=BASICBIT");

    await page.goForward();
    await expect(page).toHaveURL(/\/search\?q=BASICBIT$/);
    await expect(page.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
  });

  test("DJ links preserves the legacy lookup query and offers search recovery", async ({ page }) => {
    await page.goto("/lookup?q=No%20Matching%20Fixture");
    await expect(page).toHaveURL(/\/search\?q=No(?:%20|\+)Matching(?:%20|\+)Fixture&view=dj$/);
    const lookupResults = page.getByRole("region", { name: "Lookup results" });
    await expect(lookupResults.getByText("No matches found.", { exact: true })).toBeVisible();
    const searchRecovery = lookupResults.getByRole("link", { name: "Search results", exact: true });
    await expect(page.getByRole("link", { name: "Search results", exact: true })).toHaveCount(1);

    await searchRecovery.click();
    await expect(page).toHaveURL(/\/search\?q=No(?:%20|\+)Matching(?:%20|\+)Fixture$/);
    await expect(page.getByText("No public results matched that search yet.", { exact: true })).toBeVisible();

    await page.goto("/search?q=BASICBIT&view=dj&type=world");
    await expect(page).toHaveURL(/\/search\?q=BASICBIT&view=dj$/);
    await expect(page.getByRole("link", { name: "Search results", exact: true })).toHaveAttribute("href", "/search?q=BASICBIT");
  });

  test("DJ links recovers a community miss and keeps its clear control usable on phones", async ({ page }) => {
    await page.goto("/search?q=Afterglow+Social&view=dj");
    const lookupResults = page.getByRole("region", { name: "Lookup results" });
    await expect(lookupResults.getByText("No matches found.", { exact: true })).toBeVisible();

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const clearControl = page.getByRole("button", { name: "Clear lookup" });
      await expect(clearControl).toBeVisible();
      const bounds = await clearControl.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(40);
      expect(bounds?.height).toBeGreaterThanOrEqual(40);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }

    await lookupResults.getByRole("link", { name: "Search results", exact: true }).click();
    await expect(page).toHaveURL("/search?q=Afterglow+Social");
    await expect(page.getByRole("region", { name: "Search results" })
      .getByText("Afterglow Social", { exact: true }).first()).toBeVisible();
  });

  test("DJ links distinguishes unavailable lookup and all-miss bulk results", async ({ page }) => {
    await page.route("**/lookup/suggest?q=Unavailable%20Lookup", async (route) => {
      await route.fulfill({ status: 503, json: { results: [], privateResults: [] } });
    });
    await page.goto("/search?q=Afterglow+Social&view=dj");
    await expect(page.getByText("No matches found.", { exact: true })).toBeVisible();
    await page.getByLabel("DJ name").fill("Unavailable Lookup");
    await page.getByRole("button", { name: "Lookup", exact: true }).click();
    await expect(page.getByText("Lookup data is temporarily unavailable.")).toBeVisible();
    await expect(page.getByText("No matches found.", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Bulk", exact: true }).click();
    await page.getByLabel("Lineup text").fill("No Artist Alpha Fixture\nNo Artist Beta Fixture");
    await expect(page.getByText("No match", { exact: true })).toHaveCount(2);
    await expect(page.getByText("No matches found.", { exact: true })).toHaveCount(0);
    await expect(page.getByText("Lookup data is temporarily unavailable.")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Search results", exact: true })).toHaveAttribute(
      "href",
      "/search",
    );
  });

  test("standard search supports keyboard typeahead and sparse profile fallbacks", async ({ page }) => {
    await page.goto("/search");
    const searchInput = page.getByRole("combobox", { name: /Search/i });

    await waitForPublicSearchHydration(page);
    await searchInput.fill("basic");
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toBeVisible();
    await searchInput.press("ArrowDown");
    await expect(page.getByRole("option", { name: /BASICBIT/i })).toHaveAttribute("aria-selected", "true");
    await expect(searchInput).toBeFocused();
    await searchInput.press("Enter");
    await expect(page).toHaveURL(/\/basicbit$/);

    await page.goto("/search?q=Sparse%20Import");
    const sparseResult = page.getByRole("region", { name: "Search results" });
    const sparseProfile = sparseResult.getByRole("link", { name: /^Sparse Import\b/ });
    await expect(sparseProfile).toBeVisible();
    await expect(sparseProfile).toHaveAttribute("href", "/playwright-sparse-import");
    await expect(sparseProfile.locator("img")).toHaveCount(0);
    await expect(sparseResult.getByText("Unverified", { exact: true })).toBeVisible();
    await expect(sparseResult.locator('a[href^="/claim/"]')).toHaveCount(0);
    await expect(sparseResult.getByText("Imported profile seed", { exact: true })).toHaveCount(0);

    await page.goto("/search?q=Sparse%20Import&view=dj");
    const djResult = page.getByRole("region", { name: "Lookup results" }).getByRole("link", { name: "Sparse Import", exact: true });
    await expect(djResult).toBeVisible();
    await expect(djResult).toHaveAttribute("href", "/playwright-sparse-import");
    await expect(page.getByText(/Imported profile seed|Unclaimed/, { exact: true })).toHaveCount(0);

    await page.goto("/search?q=DJ%20Aurora&view=dj");
    await expect(page.getByText("Community submitted", { exact: true })).toHaveCount(0);
  });

  test("lookup suggestions include authorized private seed rows", async ({ page }) => {
    await page.goto("/lookup");
    await page.getByLabel("DJ name").fill("nwinn");

    const privateOption = page.getByRole("option", { name: "DJ Northstar", exact: true });

    await expect(privateOption).toBeVisible();
    await expect(privateOption).not.toContainText(/Private seed|NWinn/);
    await privateOption.click();
    await expect(page).toHaveURL((url) =>
      url.pathname === "/search" &&
      url.searchParams.get("q") === "DJ Northstar" &&
      url.searchParams.get("view") === "dj",
    );
    const privateResult = page.locator(".lookup-result-card.ph-no-capture").filter({ hasText: "DJ Northstar" });
    await expect(privateResult).toBeVisible();
    await expect(privateResult).not.toContainText(/Private seed|Source|Reviewed|Freshness|Jul 9, 2026|Checked Jul 8, 2026/);
  });

  test("logo-only DJ suggestions stay contained and unframed", async ({ page }) => {
    await page.route("**/lookup/suggest?q=logo-only", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        json: {
          privateResults: [],
          results: [{
            aliases: [],
            avatarImageKind: "logo",
            avatarImageUrl: "/seed/fixture-avatar-luma.svg",
            displayName: "Logo Only",
            genres: [],
            outboundLinks: [],
            profilePath: "/logo-only",
            roleTags: ["DJ"],
            slug: "logo-only",
            tags: [],
            trustLabel: "claimed_unverified",
          }],
          viewerAccess: { allowed: false, source: "signed_out" },
        },
      });
    });

    await page.goto("/search?view=dj");
    await page.getByLabel("DJ name").fill("logo-only");
    const option = page.getByRole("option", { name: /Logo Only/ });
    const logo = option.locator(".lookup-avatar--logo");

    await expect(option).toBeVisible();
    await expect(logo).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(logo).toHaveCSS("border-top-width", "0px");
    await expect(logo).toHaveCSS("border-radius", "0px");
    await expect(logo.locator("img")).toHaveCSS("object-fit", "contain");
  });

  test("verified profiles use the same compact mark across profile and search views", async ({ page }) => {
    await page.goto("/basicbit");
    const profileMark = page.getByLabel("Verified profile");
    await expect(profileMark).toBeVisible();
    const profileBox = await profileMark.boundingBox();

    await page.goto("/search?q=BASICBIT");
    const searchRegion = page.getByRole("region", { name: "Search results" });
    const searchResult = searchRegion.getByRole("link", { name: /\bBASICBIT\b/ });
    const searchMark = searchResult.getByLabel("Verified profile");
    await expect(searchMark).toBeVisible();
    await expect(searchResult.getByText("Person", { exact: true })).toBeVisible();
    await expect(searchResult.getByText("BASICBIT", { exact: true })).toHaveCSS("text-decoration-line", "underline");
    await searchResult.focus();
    await expect(searchResult).toBeFocused();
    const searchBox = await searchMark.boundingBox();

    await page.goto("/search?q=BASICBIT&view=dj");
    const lookupMark = page.getByLabel("Verified profile").first();
    await expect(lookupMark).toBeVisible();
    const lookupBox = await lookupMark.boundingBox();

    expect(profileBox).not.toBeNull();
    expect(searchBox).not.toBeNull();
    expect(lookupBox).not.toBeNull();
    expect(profileBox!.width).toBeLessThanOrEqual(18);
    expect(profileBox!.width).toBe(searchBox!.width);
    expect(profileBox!.height).toBe(searchBox!.height);
    expect(profileBox!.width).toBe(lookupBox!.width);
    expect(profileBox!.height).toBe(lookupBox!.height);
  });

  test("bulk lookup summaries dedupe overlapping public and private rows", async ({ page }) => {
    await page.goto("/lookup");
    await page.getByRole("button", { name: "Bulk" }).click();
    await page.getByLabel("Lineup text").fill("BASICBIT");
    await page.getByRole("button", { name: "Lookup lineup" }).click();

    const summaryRow = page.locator(".lookup-bulk-row").filter({ hasText: "BASICBIT" });

    await expect(summaryRow).toBeVisible();
    await expect(summaryRow.locator(".text-sm")).toHaveText("BASICBIT");
  });
}
