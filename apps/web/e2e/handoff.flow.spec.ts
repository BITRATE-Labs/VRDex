import { expect, test, type Locator } from "@playwright/test";

import { contrastRatio } from "./helpers/contrast";
import { prepareVisualPage } from "./public-routes";

test.beforeEach(async ({ page }) => {
  await prepareVisualPage(page);
});

async function expectLightPrimary(action: Locator) {
  await expect(action).toHaveCSS("background-color", "rgb(36, 96, 229)");
  await expect(action).toHaveCSS("color", "rgb(248, 250, 252)");
}

for (const theme of ["light", "dark"] as const) {
  test(`handoff keeps light actions and keyboard focus in the ${theme} site theme @flow @fixture`, async ({ page, isMobile }) => {
    await page.addInitScript((value) => localStorage.setItem("vrdex-theme", value), theme);
    await page.goto("/handoff/playwright-ready");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const action = page.getByRole("button", { name: "Take ownership", exact: true });
    await expectLightPrimary(action);
    await page.keyboard.press("Tab");
    await action.focus();
    await expect(action).toBeFocused();
    await expect(action).toHaveCSS("outline-width", "2px");
    await expect(action).toHaveCSS("outline-color", "rgb(29, 78, 216)");
    if (!isMobile) {
      await action.hover();
      await expect(action).toHaveCSS("background-color", "rgb(29, 78, 216)");
      await expect(action).toHaveCSS("color", "rgb(248, 250, 252)");
    }
  });
}

test("handoff invitations are excluded from indexing @flow @fixture", async ({ page }) => {
  await page.goto("/handoff/playwright-ready");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    /noindex/,
  );
});

test("handoff shows a loading state @flow @fixture", async ({ page }) => {
  await page.goto("/handoff/playwright-loading");
  await expect(page.getByRole("status")).toContainText("Opening your invitation");
  await expect(page.getByRole("heading", { name: "Preparing your review." })).toBeVisible();
});

for (const state of [
  { token: "invalid", heading: "Invitation not found" },
  { token: "expired", heading: "Invitation expired" },
  { token: "revoked", heading: "Invitation revoked" },
] as const) {
  test(`handoff shows the ${state.token} state @flow @fixture`, async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("vrdex-theme", "dark"));
    await page.goto(`/handoff/playwright-${state.token}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1, name: state.heading, exact: true })).toBeVisible();
    const terminal = main.getByRole("region", { name: state.heading, exact: true });
    const actions = terminal.getByRole("navigation", { name: "Page", exact: true });
    await expect(actions.getByRole("link")).toHaveText(["Return to VRDex", "Account"]);
    await expect(actions.getByRole("link", { name: "Account", exact: true })).toHaveAttribute("href", "/account");
    const recovery = actions.getByRole("link", { name: "Return to VRDex", exact: true });
    await expect(recovery).toBeVisible();
    await expect(recovery).toHaveAttribute("href", "/");
    await expectLightPrimary(recovery);
  });
}

test("handoff shows the accepted state and owner destination @flow @fixture", async ({ page }) => {
  await page.goto("/handoff/playwright-accepted");
  await expect(page.getByRole("heading", { name: "Invitation already accepted" })).toBeVisible();
  const status = page.getByText("Handoff complete", { exact: true });
  await expect(status).toBeVisible();
  const color = await status.evaluate((element) => getComputedStyle(element).color);
  const backdrop = await page.getByRole("main").evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(contrastRatio(color, backdrop)).toBeGreaterThanOrEqual(4.5);
  await expect(page.getByRole("link", { name: "Open account" })).toHaveAttribute(
    "href",
    "/account/privacy?profileId=playwright-profile",
  );
});

test("handoff preserves the invitation through sign-in @flow @fixture", async ({ page }) => {
  await page.goto("/handoff/playwright-signed-out");
  await expect(page.getByRole("heading", { name: "DJ Aurora" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Continue to your account" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Continue to sign in" })).toHaveAttribute(
    "href",
    "/sign-in?returnTo=%2Fhandoff%2Fplaywright-signed-out",
  );
  await expect(page.getByLabel("Include Display name")).toBeDisabled();
});

test("an invitation without optional details keeps its light notice in dark mode @flow @fixture", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("vrdex-theme", "dark"));
  await page.goto("/handoff/playwright-no-details");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const notice = page.getByText("No optional details were included with this invitation.", { exact: true });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveCSS("background-color", "rgba(248, 250, 252, 0.86)");
  await expect(notice).toHaveCSS("color", "rgb(71, 85, 105)");
});

test("handoff blocks acceptance until email is verified @flow @fixture", async ({ page }) => {
  await page.goto("/handoff/playwright-unverified");
  await expect(page.getByRole("heading", { name: "Verify your email first" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open account" })).toHaveAttribute("href", "/account");
  await expect(page.getByLabel("Include Display name")).toBeDisabled();
});

test("handoff accepts individually selected fields and routes to the owner profile @flow @fixture", async ({ page }) => {
  await page.goto("/handoff/playwright-ready");
  await expect(page.getByRole("heading", { name: "DJ Aurora" })).toBeVisible();
  await expect(page.getByText("4 of 4 selected")).toBeVisible();
  await expect(page.getByRole("link", { name: "soundcloud.com/dj-aurora-example" })).toHaveAttribute(
    "href",
    "https://soundcloud.com/dj-aurora-example",
  );

  await page.getByLabel("Include About").uncheck();
  await expect(page.getByText("3 of 4 selected")).toBeVisible();
  await page.getByRole("button", { name: "Take ownership" }).click();

  // The first visit can compile the destination after the invitation is accepted.
  await page.waitForURL(/\/account\/privacy\?profileId=playwright-profile$/, { waitUntil: "commit" });
  await expect
    .poll(async () =>
      page.evaluate(() => window.sessionStorage.getItem("vrdex.e2e.handoff.selectedFieldIds")),
    )
    .toBe('["display-name","soundcloud","vrchat"]');
});
