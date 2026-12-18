import { expect, type Route } from "@playwright/test";
import { test, waitForPublicSearchHydration } from "./public-search-fixture";
import { publicResultRow } from "./homepage-search-results";

export function registerSuggestionTests() {
  test("public preview caps real eight-result responses without shifting layout @flow @fixture", async ({ page, createSearchProfiles }, info) => {
    const { query, profiles } = await createSearchProfiles(8);
    await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
    await page.goto("/discovery");
    const input = page.getByRole("combobox", { name: /Search/i });
    const heading = page.getByRole("heading", { name: "Discover VR", exact: true });
    const before = await heading.boundingBox();
    const response = page.waitForResponse((value) => new URL(value.url()).pathname === "/search/suggest"
      && new URL(value.url()).searchParams.get("q") === query);
    await input.fill(query);
    const payload = await (await response).json();
    expect(payload.results).toHaveLength(8);
    expect(payload.results.map((result: { routePath: string }) => result.routePath).sort()).toEqual(profiles.map((profile) => profile.profilePath).sort());
    await expect(page.getByRole("option")).toHaveCount(5);
    await expect(page.getByRole("listbox").getByRole("link", { name: "View all results" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "View all results", exact: true })).toBeVisible();
    expect(await heading.boundingBox()).toEqual(before);
    const ids = await page.getByRole("option").evaluateAll((options) => options.map((option) => option.id));
    for (let index = 0; index < 6; index++) {
      await input.press("ArrowDown");
      await expect(input).toHaveAttribute("aria-activedescendant", ids[index % 5]);
    }
    await input.press("ArrowUp");
    await expect(input).toHaveAttribute("aria-activedescendant", ids[4]);
    await page.screenshot({ path: info.outputPath("public-search-preview.png"), fullPage: true });
  });

  test("selected Enter opens the canonical public profile @flow @fixture", async ({ page }, info) => {
    await page.addInitScript(() => localStorage.setItem("vrdex-theme", "dark"));
    await page.goto("/discovery");
    await waitForPublicSearchHydration(page);
    const input = page.getByRole("combobox", { name: /Search/i });
    await input.fill("basic");
    await expect(page.getByRole("option", { name: /BASICBIT/ })).toBeVisible();
    await input.press("ArrowDown");
    await expect(page.getByRole("option", { name: /BASICBIT/ })).toHaveAttribute("aria-selected", "true");
    await page.screenshot({ path: info.outputPath("public-search-identity.png"), fullPage: true });
    await input.press("Enter");
    await expect(page).toHaveURL(/\/basicbit$/, { timeout: 15_000 });
  });

  for (const [name, path, submitted, action, destination] of [
    ["Home Enter", "/", "  Aurora  ", "enter", "/search?q=Aurora"],
    ["Home button", "/", "  Aurora  ", "button", "/search?q=Aurora"],
    ["Discovery Enter", "/discovery", "  Aurora  ", "enter", "/search?q=Aurora"],
    ["Discovery button", "/discovery", "  Aurora  ", "button", "/search?q=Aurora"],
    ["filtered Search replacement", "/search?q=basic&type=person", "  Aurora  ", "enter", "/search?q=Aurora&type=person"],
    ["filtered Search clearing", "/search?q=basic&type=person", "", "button", "/search?type=person"],
    ["filtered multiword Search clearing", "/search?q=Afterglow%20Harbor%20Sessions&type=event", "", "enter", "/search?type=event"],
  ] as const) {
    test(`cold ${name} submits what the browser field contains @flow @fixture`, async ({ page, isMobile }) => {
      let releaseScripts!: () => void;
      const held = new Promise<void>((resolve) => { releaseScripts = resolve; });
      let heldCount = 0;
      await page.route("**/_next/static/**/*.js*", async (route) => {
        heldCount++;
        await held;
        await route.continue();
      });

      try {
        await page.goto(path, { waitUntil: "commit" });
        const main = page.getByRole("main");
        const input = main.getByRole("combobox", { name: "Search VRDex" });
        await expect(input).toBeVisible();
        await expect.poll(() => heldCount).toBeGreaterThan(0);
        await input.press("ControlOrMeta+a");
        await input.press("Backspace");
        if (submitted) await input.pressSequentially(submitted);
        await expect(input).toHaveValue(submitted);

        releaseScripts();
        await waitForPublicSearchHydration(page);
        await expect(input).toHaveValue(submitted);
        if (action === "enter") {
          await expect(input).toBeFocused();
          await page.keyboard.press("Enter");
        } else {
          const submit = main.getByRole("button", { name: "Search VRDex", exact: true });
          if (isMobile) await submit.tap();
          else await submit.click();
        }
        await expect(page).toHaveURL((url) => url.pathname + url.search === destination);
        await expect(input).toHaveValue(submitted.trim());
      } finally {
        releaseScripts();
      }
    });
  }

  test("View all results opens the full search from each public suggestion footer @flow @fixture", async ({ page, isMobile }) => {
    for (const [source, destination] of [
      ["/", "/search?q=Aurora"],
      ["/discovery", "/search?q=Aurora"],
      ["/search?q=basic&type=person", "/search?q=Aurora&type=person"],
    ]) {
      await page.goto(source, { waitUntil: "networkidle" });
      await waitForPublicSearchHydration(page);
      const main = page.getByRole("main");
      const input = main.getByRole("combobox", { name: "Search VRDex" });
      await input.focus();
      await input.fill("  Aurora  ");
      await expect(main.getByRole("option", { name: /DJ Aurora/ })).toBeVisible();
      const footer = main.getByRole("link", { name: "View all results", exact: true });
      await expect(footer).toHaveAttribute("href", destination);
      if (isMobile) await footer.tap();
      else await footer.click();
      await expect(page).toHaveURL((url) => url.pathname + url.search === destination);
      await expect(main.getByRole("heading", { name: "Search results", exact: true })).toBeVisible();
      await expect(input).toHaveValue("Aurora");
    }
  });

  for (const submit of ["Enter", "View all results"]) test(`unselected ${submit} preserves trimmed query and filter @flow @fixture`, async ({ page }) => {
    await page.goto("/search?q=basic&type=person");
    const input = page.getByRole("combobox", { name: /Search/i });
    await input.fill("  Aurora  ");
    await expect(page.getByRole("option", { name: /DJ Aurora/ })).toBeVisible();
    if (submit === "Enter") await input.press("Enter");
    else await page.getByRole("link", { name: submit, exact: true }).click();
    await expect(page).toHaveURL(/\/search\?q=Aurora&type=person$/);
    await expect(input).toHaveValue("Aurora");
    await page.goBack();
    await expect(input).toHaveValue("basic");
    await page.goForward();
    await expect(input).toHaveValue("Aurora");
  });

  test("clear, dismissal, focus, IME and pointer selection stay usable @flow @fixture", async ({ page, isMobile }) => {
    await page.goto("/discovery");
    await waitForPublicSearchHydration(page);
    const input = page.getByRole("combobox", { name: /Search/i });
    await input.fill("basic");
    await expect(page.getByRole("option")).toHaveCount(1);
    await input.press("ArrowDown");
    await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await expect(page).toHaveURL(/\/discovery$/);
    await input.press("Escape");
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=basic$/);
    await page.goto("/discovery");
    await waitForPublicSearchHydration(page);
    await input.fill("basic");
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.getByRole("heading", { name: "Discover VR", exact: true }).click();
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.focus();
    await expect(page.getByRole("option")).toHaveCount(1);
    await input.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.focus();
    await page.getByRole("button", { name: "Clear search", exact: true }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.fill("basic");
    const option = page.getByRole("option", { name: /BASICBIT/ });
    await expect(option).toBeVisible();
    if (isMobile) await option.tap();
    else await option.click();
    await expect(page).toHaveURL(/\/basicbit$/);
  });

  test("old query responses and cleared requests cannot restore stale options @flow @fixture", async ({ page }) => {
    let releaseOld = () => {};
    const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
    let sawOld = () => {};
    const oldStarted = new Promise<void>((resolve) => { sawOld = resolve; });
    await page.route("**/search/suggest?**", async (route) => {
      const response = await route.fetch();
      if (new URL(route.request().url()).searchParams.get("q") === "basic") {
        sawOld();
        await oldGate;
      }
      await route.fulfill({ response });
    });
    await page.goto("/discovery");
    await waitForPublicSearchHydration(page);
    const input = page.getByRole("combobox", { name: /Search/i });
    await input.fill("basic");
    await oldStarted;
    await input.fill("Aurora");
    await expect(page.getByRole("option", { name: /DJ Aurora/ })).toBeVisible();
    releaseOld();
    await expect(page.getByRole("option", { name: /BASICBIT/ })).toHaveCount(0);
    await input.press("ArrowDown");
    await page.getByRole("button", { name: "Clear search", exact: true }).click();
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.fill("Aurora");
    await expect(page.getByRole("option", { name: /DJ Aurora/ })).toBeVisible();
    await expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  test("changing the entity filter invalidates the same visible query @flow @fixture", async ({ page }) => {
    let releaseFiltered = () => {};
    const filteredGate = new Promise<void>((resolve) => { releaseFiltered = resolve; });
    let sawFiltered = () => {};
    const filteredStarted = new Promise<void>((resolve) => { sawFiltered = resolve; });
    await page.route("**/search/suggest?**", async (route) => {
      const response = await route.fetch();
      if (new URL(route.request().url()).searchParams.get("type") === "person") {
        sawFiltered();
        await filteredGate;
      }
      await route.fulfill({ response });
    });
    await page.goto("/search?q=afterglow");
    const input = page.getByRole("combobox", { name: /Search/i });
    await input.fill("Afterglow");
    await expect(page.getByRole("option", { name: /Afterglow Harbor Sessions/ })).toBeVisible();
    await input.press("ArrowDown");
    const response = page.waitForResponse((value) => value.url().includes("/search/suggest?q=Afterglow&type=person"));
    await page.getByRole("link", { name: "People", exact: true }).focus();
    await page.getByRole("link", { name: "People", exact: true }).press("Enter");
    await expect(input).toHaveValue("Afterglow");
    await filteredStarted;
    await input.focus();
    await expect(page.getByRole("option", { name: /Afterglow Harbor Sessions/ })).toHaveCount(0);
    releaseFiltered();
    await response;
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=Afterglow&type=person$/);
  });

  for (const entry of ["/", "/discovery"]) test(`${entry} empty input and private lookup recents never enumerate public suggestions @flow @fixture`, async ({ page }) => {
    const requests: string[] = [];
    const reads: string[] = [];
    await page.exposeFunction("recordPrivateRecentRead", (key: string) => reads.push(key));
    await page.addInitScript(() => {
      localStorage.setItem("vrdex.lookup.recentSearches", JSON.stringify(["private seed secret"]));
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === "vrdex.lookup.recentSearches") {
          // Record the read even if a caller catches its storage error.
          window.dispatchEvent(new CustomEvent("private-recent-read", { detail: key }));
        }
        return read.call(this, key);
      };
    });
    await page.addInitScript(() => {
      window.addEventListener("private-recent-read", (event) => {
        if (event instanceof CustomEvent) {
          const recorder = Reflect.get(window, "recordPrivateRecentRead");
          if (typeof recorder === "function") void recorder(event.detail);
        }
      });
    });
    page.on("request", (request) => { if (request.url().includes("/suggest")) requests.push(request.url()); });
    await page.goto(entry);
    const input = page.getByRole("combobox", { name: /Search/i });
    await input.focus();
    await input.fill("   ");
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(page.getByText("private seed secret")).toHaveCount(0);
    expect(requests).toEqual([]);
    await input.fill("basic");
    await expect(page.getByRole("option", { name: /BASICBIT/ })).toBeVisible();
    expect(requests.every((url) => new URL(url).pathname === "/search/suggest")).toBe(true);
    expect(reads).toEqual([]);
  });

  test("Home and full search exclude private seed terms and nonpublic profile fields @flow @fixture", async ({ page, request }, info) => {
    test.skip(Boolean(process.env.PLAYWRIGHT_BASE_URL), "Uses anonymous local Convex fixtures only.");
    const headers = { "x-vrdex-e2e-token": process.env.VRDEX_E2E_BROWSER_TOKEN ?? "local-playwright-token" };
    const runId = `playwright-home-privacy-${info.project.name}-${Date.now()}`;
    const displayName = `Home Visibility ${info.project.name} ${Date.now()}`;
    const privateTerm = `secret${Date.now()}`;
    const suggestRequests: string[] = [];
    page.on("request", (value) => { if (value.url().includes("/suggest")) suggestRequests.push(value.url()); });
    try {
      const created = await request.post("/api/e2e/profile-submissions", {
        headers,
        data: { runId, profileType: "person", displayName, aliases: [privateTerm], bio: privateTerm,
          roleTags: [privateTerm], outboundLinks: [{ type: "website", url: "https://example.invalid/private" }],
          fieldVisibility: { aliases: "private", bio: "unlisted", personRoleTags: "private", outboundLinks: "private" } },
      });
      await expect(created).toBeOK();
      const { profilePath } = await created.json();
      await page.goto("/");
      await waitForPublicSearchHydration(page);
      const input = page.getByRole("combobox", { name: /Search/i });
      const response = page.waitForResponse((value) => new URL(value.url()).pathname === "/search/suggest");
      await input.fill(displayName);
      const payload = await (await response).json();
      expect(payload.results.some((value: { routePath: string }) => value.routePath === profilePath)).toBe(true);
      expect(JSON.stringify(payload)).not.toContain(privateTerm);
      expect(JSON.stringify(payload)).not.toContain("example.invalid/private");
      await input.press("Enter");
      const row = publicResultRow(page, profilePath);
      await expect(row).toBeVisible();
      await expect(row).not.toContainText(privateTerm);
      await expect(row.getByText("Links", { exact: true })).toHaveCount(0);
      for (const term of [privateTerm, "nwinn"]) {
        await page.goto("/");
        await waitForPublicSearchHydration(page);
        const suggested = page.waitForResponse((value) => new URL(value.url()).pathname === "/search/suggest");
        await input.fill(term);
        expect((await (await suggested).json()).results).toEqual([]);
        await input.press("Enter");
        await expect(publicResultRow(page, profilePath)).toHaveCount(0);
        await expect(page.getByText("DJ Northstar", { exact: true })).toHaveCount(0);
        await expect(page.getByText("No public results matched that search yet.", { exact: true })).toBeVisible();
      }
      expect(suggestRequests.length).toBeGreaterThan(0);
      expect(suggestRequests.every((value) => new URL(value).pathname === "/search/suggest")).toBe(true);
    } finally {
      const cleanup = await request.delete("/api/e2e/profile-submissions", { headers, data: { runId } });
      await expect(cleanup).toBeOK();
    }
  });

  test("suggestion failure still permits explicit search @flow @fixture", async ({ page }) => {
    await page.route("**/search/suggest?**", (route) => route.fulfill({ status: 503, body: "<!doctype html>" }));
    await page.goto("/discovery");
    await waitForPublicSearchHydration(page);
    const input = page.getByRole("combobox", { name: /Search/i });
    const failed = page.waitForResponse((response) => response.url().includes("/search/suggest"));
    await input.fill("basic");
    await failed;
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=basic$/);
  });

  test("clearing an in-flight request invalidates it before the same query is retyped @flow @fixture", async ({ page }) => {
    await page.goto("/discovery");
    await waitForPublicSearchHydration(page);
    const input = page.getByRole("combobox", { name: /Search/i });
    const first = Promise.withResolvers<Route>();
    const second = Promise.withResolvers<Route>();
    const requests = [first, second];
    await page.route(
      (url) => url.pathname === "/search/suggest" && url.searchParams.get("q") === "basic",
      (route) => {
        const pending = requests.shift();
        if (!pending) throw new Error("Unexpected third request for the same query");
        pending.resolve(route);
      },
    );
    const profile = { entityType: "profile", profileType: "person", slug: "basicbit", routePath: "/basicbit" };

    await input.fill("basic");
    const oldRequest = await first.promise;
    await page.getByRole("button", { name: "Clear search", exact: true }).click();
    await input.fill("basic");
    const newRequest = await second.promise;

    // Different titles expose a stale response even though the query and profile are identical.
    await oldRequest.fulfill({ json: { results: [{ ...profile, title: "Old profile name" }] } });
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.press("ArrowDown");
    await expect(input).not.toHaveAttribute("aria-activedescendant");
    await newRequest.fulfill({ json: { results: [{ ...profile, title: "BASICBIT" }] } });
    await expect(page.getByRole("option", { name: /BASICBIT/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /Old profile name/ })).toHaveCount(0);
    await expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  test("GET search remains usable without JavaScript @flow @fixture", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 320, height: 800 } });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "DJs, clubs & events", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Schedule", exact: true })).toBeHidden();
    const nav = page.getByRole("navigation", { name: "Primary navigation", exact: true });
    await expect(nav.getByRole("link", { name: "Discovery", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Add profile", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Menu", exact: true })).toBeHidden();
    const homeInput = page.getByRole("combobox", { name: /Search/i });
    await homeInput.fill("BASICBIT");
    await homeInput.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=BASICBIT$/);
    await expect(publicResultRow(page, "/basicbit")).toBeVisible();
    await page.goto("/search?q=basic&type=person");
    const input = page.getByRole("combobox", { name: /Search/i });
    await expect(input.locator("xpath=ancestor::form")).toHaveAttribute("action", "/search");
    await expect(input.locator("xpath=ancestor::form")).toHaveAttribute("method", "get");
    await input.fill("Aurora");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/search\?q=Aurora&type=person$/);
    await context.close();
  });
}
