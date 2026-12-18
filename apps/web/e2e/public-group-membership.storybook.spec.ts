import { expect, test, type Page } from "@playwright/test";

const story = (name: string) => `/iframe.html?id=profiles-public-group-membership--${name}&viewMode=story`;

const historyLabel = "Total group membership";
const historyToggle = (page: Page) => page.locator("summary", { hasText: historyLabel });

test("count and graph switches stay independent @storybook-visual", async ({ page }, testInfo) => {
  for (const [name, count, graph] of [
    ["both", true, true],
    ["count-only", true, false],
    ["graph-only", false, true],
    ["neither", false, false],
  ] as const) {
    await page.goto(story(name));
    await expect(page.getByRole("heading", { name: "Afterglow Social", level: 1 })).toBeVisible({ timeout: 20_000 });
    const activity = page.getByRole("region", { name: "Group activity" });
    await expect(activity).toHaveCount(count || graph ? 1 : 0);
    await expect(page.getByText("1,234 members", { exact: true })).toHaveCount(count ? 1 : 0);
    for (const label of ["+20", "Stale"]) await expect(page.getByText(label, { exact: true })).toHaveCount(0);
    const toggle = historyToggle(page);
    await expect(toggle).toHaveCount(graph ? 1 : 0);
    if (graph) {
      const chart = page.getByRole("group", { name: historyLabel });
      await expect(chart).toBeHidden();
      await toggle.press("Enter");
      await expect(chart).toBeVisible();
      await expect(page.getByText(historyLabel, { exact: true })).toHaveCount(1);
      await expect(chart.locator(".recharts-line")).toHaveCount(1);
      await expect(page.getByText("Group founded", { exact: true })).toHaveCount(0);
    }
    if (count) {
      const total = activity.getByText("1,234 members", { exact: true });
      await expect(total).toBeVisible();
      expect((await total.boundingBox())!.width).toBeLessThan((await activity.boundingBox())!.width);
    }
    if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
      await testInfo.attach(`membership-${name}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    }
  }
});

test("the narrow chart skips years without observations and labels the measured range @storybook-visual", async ({
  page,
  isMobile,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(story("graph-only"));
  if (isMobile) await historyToggle(page).tap();
  else await historyToggle(page).click();
  const chart = page.getByRole("group", { name: "Total group membership" });
  const labels = chart.locator(".recharts-xAxis-tick-labels text");
  await expect(labels).toHaveText(["Sep 24, 2026", "Sep 28, 2026"]);
  await expect(chart.locator('path[stroke-dasharray="3 4"]')).toHaveCount(0);
  const bounds = await labels.evaluateAll((elements) =>
    elements.map((element) => {
      const { left, right } = element.getBoundingClientRect();
      return { left, right };
    }),
  );
  expect(bounds[0].right).toBeLessThan(bounds[1].left);
  await expect(page.getByText("Group founded", { exact: true })).toHaveCount(0);
  const dots = chart.locator(".recharts-line-dots circle");
  if (isMobile) await dots.first().tap();
  else await dots.first().hover();
  const tooltip = chart.locator(".recharts-tooltip-wrapper");
  await expect(tooltip.getByText("First data point collected", { exact: true })).toBeVisible();
  await expect(tooltip.getByText("Sep 24, 2026", { exact: true })).toBeVisible();
  await expect(tooltip.getByText("Group founded", { exact: true })).toBeVisible();
  await expect(tooltip.getByText("Sep 24, 2022", { exact: true })).toBeVisible();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await testInfo.attach("first-point-tooltip", {
      body: await chart.screenshot(),
      contentType: "image/png",
    });
  }
  if (isMobile) await dots.nth(1).tap();
  else await dots.nth(1).hover();
  await expect(tooltip.getByText("Sep 25, 2026", { exact: true })).toBeVisible();
  await expect(tooltip.getByText("Group founded", { exact: true })).toHaveCount(0);
});

test("a single observation and missing creation time remain honest @storybook-visual", async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-09-29T12:00:00Z") });
  await page.goto(story("single-observation"));
  await expect(page.getByRole("group", { name: "Total group membership" })).toBeVisible();
  await expect(page.locator(".recharts-line")).toHaveCount(1);
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="3 4"]')).toHaveCount(0);
  await expect(page.getByTestId("group-today-dot")).toBeVisible();
  await page.getByTestId("group-today-dot").hover();
  await expect(
    page.locator(".recharts-tooltip-wrapper").getByText("Today", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".recharts-tooltip-wrapper").getByText("1,234 members")).toBeVisible();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await testInfo.attach("single-observation", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  }

  await page.goto(story("unknown-creation"));
  await expect(page.getByRole("group", { name: "Total group membership" })).toBeVisible();
  await expect(page.locator(".recharts-line")).toHaveCount(1);
  await page.locator(".recharts-line-dots circle").first().hover();
  await expect(
    page
      .locator(".recharts-tooltip-wrapper")
      .getByText("First data point collected", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Group founded", { exact: true })).toHaveCount(0);
});

test("Today marker expires after 48 hours without a page reload @storybook-visual", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-09-29T12:00:00Z") });
  await page.goto(story("single-observation"));
  await expect(page.getByTestId("group-today-dot")).toBeVisible();
  await page.clock.fastForward(49 * 3600_000);
  await expect(page.getByTestId("group-today-dot")).toHaveCount(0);
});

test("skipped UTC day uses a dotted segment even over 35 hours @storybook-visual", async ({
  page,
}, testInfo) => {
  await page.goto(story("missing-days"));
  await expect(page.locator(".recharts-line")).toHaveCount(2);
  await expect(page.locator('.recharts-line-curve[stroke="var(--accent)"]')).toHaveCount(1);
  const observedPath = await page
    .locator('.recharts-line-curve[stroke="var(--accent)"]')
    .getAttribute("d");
  expect(observedPath?.match(/M/g)).toHaveLength(2);
  await expect(page.locator(".recharts-line-dots circle")).toHaveCount(3);
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="3 4"]')).toHaveCount(1);
  await expect(page.getByText("Unobserved", { exact: true })).toBeVisible();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await testInfo.attach("membership-missing-days", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  }

  await page.goto(story("adjacent-long-interval"));
  await expect(page.locator('.recharts-line-curve[stroke="var(--accent)"]')).toHaveCount(1);
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="3 4"]')).toHaveCount(0);
});

test("sampled history has its own connector, while raw missing days remain unobserved @storybook-visual", async ({
  page,
}, testInfo) => {
  await page.goto(story("sampled-history"));
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="7 5"]')).toHaveCount(1);
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="3 4"]')).toHaveCount(0);
  await expect(page.getByText("Unobserved", { exact: true })).toHaveCount(0);
  const observedPath = await page
    .locator('.recharts-line-curve[stroke="var(--accent)"]:not([stroke-dasharray])')
    .getAttribute("d");
  expect(observedPath?.match(/M/g)).toHaveLength(2);
  await expect(page.locator(".recharts-line-dots circle")).toHaveCount(2);

  await page.goto(story("sampled-then-missing"));
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="7 5"]')).toHaveCount(1);
  await expect(page.locator('.recharts-line-curve[stroke-dasharray="3 4"]')).toHaveCount(1);
  await expect(page.getByText("Unobserved", { exact: true })).toBeVisible();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await testInfo.attach("sampled-and-missing", {
      body: await page.screenshot({ fullPage: true }),
      contentType: "image/png",
    });
  }
});
