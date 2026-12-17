import { expect, test } from "@playwright/test";

test("embedded profile preview keeps a single page landmark @storybook-visual", async ({ page }, testInfo) => {
  await page.goto("/iframe.html?id=profiles-profile-editor--embedded-preview&viewMode=story");
  await expect(page.getByRole("heading", { name: "Example DJ", exact: true })).toBeVisible();
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Edit profile", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Twitch / })).toBeVisible();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await testInfo.attach("embedded-preview", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
});

test("club previews show published events without attributing instance reads to them @storybook-visual", async ({ page }, testInfo) => {
  await page.goto("/iframe.html?id=profiles-profile-editor--recent-club-events&viewMode=story");
  const section = page.getByRole("region", { name: "Recent events" });
  await expect(section.getByRole("link", { name: /Harbor Sessions/ })).toHaveAttribute("href", "/afterglow/events/harb0r1");
  await expect(section.getByText(/peak online/)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Recent instances" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Neon Harbor" })).toHaveCount(0);
  await expect(page.getByText("VRChat instance", { exact: true })).toHaveCount(0);
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await testInfo.attach("recent-club-events", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  }
});
