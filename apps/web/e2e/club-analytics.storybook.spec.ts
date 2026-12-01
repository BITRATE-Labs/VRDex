import { expect, test } from "@playwright/test";

test("population outages remain separate chart segments @storybook-visual", async ({page,isMobile}) => {
  await page.goto('/iframe.html?id=clubs-analytics--population-outage&viewMode=story');
  await expect(page.getByRole('group',{name:'Population',exact:true})).toBeVisible();
  const line=page.locator('.recharts-line-curve');
  await expect(line).toHaveAttribute('d',/M.*M/);
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await page.screenshot({path:`../../.cache/artifacts/population-outage-${isMobile?'mobile':'desktop'}.png`,fullPage:true});
  }
  await page.getByRole('button',{name:'Show data table'}).click();
  await expect(page.getByRole('table')).toContainText('12');
  await expect(page.getByRole('table')).toContainText('14');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test("event managers review private suggestions from Analytics @storybook-visual", async ({ page, isMobile }) => {
  await page.goto("/iframe.html?id=clubs-analytics--analytics&viewMode=story");
  await expect(page.getByRole("heading", { name: "Analytics", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Event associations", exact: true })).toBeVisible();
  await expect(page.getByText("Suggested match · 75% confidence")).toHaveCount(2);
  const stale = page.getByText("Instance unavailable.").locator("..").locator("..");
  await expect(stale.getByRole("button", { name: "Confirm" })).toBeDisabled();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await page.screenshot({
      path: `../../.cache/artifacts/suggestion-review-${isMobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: /Afterhours Lounge/ }).click();
  await expect(page.getByText("Data completeness", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to instances" }).click();
  await expect(page.getByText("Suggested match · 75% confidence")).toHaveCount(2);
  await page.getByRole("button", { name: "Confirm", exact: true }).first().click();
  await expect(page.getByText("Suggestion confirmed.", { exact: true })).toBeVisible();
  await expect(page.getByText("Suggested match · 75% confidence")).toHaveCount(1);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByText("Suggestion rejected.", { exact: true })).toBeVisible();
  await expect(page.getByText("Suggested match · 75% confidence")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("staff without event management cannot see suggestions @storybook-visual", async ({ page }) => {
  await page.goto("/iframe.html?id=clubs-analytics--analytics-without-event-management&viewMode=story");
  await expect(page.getByRole("heading", { name: "Analytics", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Event associations", exact: true })).toHaveCount(0);
});

test("event managers without instance history can review suggestions without a detail link @storybook-visual", async ({ page, isMobile }) => {
  await page.goto("/iframe.html?id=clubs-analytics--analytics-without-instance-history&viewMode=story");
  await expect(page.getByRole("heading", { name: "Event associations", exact: true })).toBeVisible();
  await expect(page.getByText(/Afterhours Lounge/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Afterhours Lounge/ })).toHaveCount(0);
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await page.screenshot({
      path: `../../.cache/artifacts/suggestion-review-limited-${isMobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "Confirm", exact: true }).first().click();
  await expect(page.getByText("Suggestion confirmed.", { exact: true })).toBeVisible();
  await expect(page.getByText("Suggested match · 75% confidence")).toHaveCount(1);
});
for (const kind of ["invalid", "unreadable"]) {
  test(`${kind} instance link retains a working Back button @storybook-visual`, async ({
    page,
  }) => {
    await page.goto(
      `/iframe.html?id=clubs-analytics--${kind}-instance&viewMode=story`,
    );
    await expect(
      page.getByText("Instance unavailable.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Unable to load this page.", { exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Back to instances", exact: true })
      .click();
    await expect(
      page.getByText("Instance history", { exact: true }),
    ).toBeVisible();
  });
}

test("dashboard charts, drilldown and preferences @storybook-visual", async ({
  page,
  isMobile,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/iframe.html?id=clubs-analytics--home&viewMode=story");
  const memberCard = page.getByText("Group members", { exact: true }).first().locator("..");
  await expect(memberCard.getByText(/^Observed /)).toBeVisible();
  const populationCard = page.getByText("People now", { exact: true }).locator("..");
  expect(await memberCard.getByText(/^Observed /).textContent()).not.toBe(
    await populationCard.getByText(/^Observed /).textContent(),
  );
  await expect(
    page.getByText("Total group membership", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".recharts-bar-rectangle").first()).toBeVisible();
  await expect(page.locator(".recharts-line-curve").first()).toBeVisible();
  await expect(
    page.getByText("Membership movement", { exact: true }),
  ).toHaveCount(0);
  if (!isMobile) {
    await page.locator(".recharts-bar-rectangle").first().hover();
    await expect(
      page
        .getByRole("group", { name: "Peak people", exact: true })
        .locator(".recharts-tooltip-wrapper"),
    ).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "Group members", exact: true })
        .locator(".recharts-tooltip-wrapper"),
    ).toBeHidden();
  }
  await page.getByLabel("Select month").fill("2026-08");
  await expect(page.getByLabel("Date range")).toContainText(
    "2026-08-01 to 2026-08-31",
  );
  await page.getByRole("button", { name: "Show data table" }).first().click();
  await page
    .getByRole("button", { name: "Inspect day", exact: true })
    .first()
    .click();
  await expect(
    page.getByText("Activity on selected day", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Inspect day", { exact: true })).toHaveValue(
    "2026-08-01",
  );
  await page.getByRole("button", { name: "Back to range" }).click();
  await expect(page.getByText("Daily activity", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Date range")).toContainText(
    "2026-08-01 to 2026-08-31",
  );
  await page.getByRole("button", { name: "Customize", exact: true }).click();
  await page
    .getByRole("checkbox", { name: "Total membership", exact: true })
    .uncheck();
  await page
    .getByRole("button", { name: "Save dashboard", exact: true })
    .click();
  await expect(
    page.getByText("Total group membership", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Customize", exact: true }).click();
  await page.getByRole("button", { name: "Reset to club default" }).click();
  await expect(
    page.getByText("Total group membership", { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("instance list emphasizes population and opens detail @storybook-visual", async ({
  page,
  isMobile,
}) => {
  await page.goto("/iframe.html?id=clubs-analytics--instances&viewMode=story");
  await expect(page.getByText("Instance history", { exact: true })).toBeVisible();
  await expect(page.getByText("Coverage", { exact: true })).toHaveCount(0);
  await expect(page.getByText("State", { exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Afterhours Lounge", exact: true })
    .click();
  await expect(
    page.getByText("Data completeness", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Instance population chart", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Event", { exact: true }).selectOption("fixture-event");
  await page
    .getByRole("button", { name: "Associate event", exact: true })
    .click();
  await expect(
    page.getByText("Event: Afterhours 043", { exact: true }),
  ).toBeVisible();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await page.screenshot({
      path: `../../.cache/artifacts/event-association-${isMobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "Back to instances" }).click();
  await expect(page.getByText("Instance history", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("membership lines segment collection gaps in range and selected day @storybook-visual", async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/iframe.html?id=clubs-analytics--home&viewMode=story");
  await page.getByLabel("Select month").fill("2026-08");
  const chart = page.getByRole("group", { name: "Group members", exact: true });
  const segments = () => chart.locator(".recharts-line-curve").evaluateAll(paths => paths.reduce((count, path) => count + (path.getAttribute("d")?.match(/M/g)?.length ?? 0), 0));
  await expect.poll(segments).toBeGreaterThan(1);
  await expect(chart.locator('circle[r="3"]').first()).toBeVisible();
  await chart.scrollIntoViewIfNeeded();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await chart.screenshot({ path: `../../.cache/artifacts/task8-membership-range-${isMobile ? "mobile" : "desktop"}.png` });
  }
  await page.getByLabel("Inspect day", { exact: true }).fill("2026-08-01");
  await expect.poll(segments).toBe(2);
  await chart.scrollIntoViewIfNeeded();
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    await chart.screenshot({ path: `../../.cache/artifacts/task8-membership-day-${isMobile ? "mobile" : "desktop"}.png` });
  }
  await chart.locator("..").getByRole("button", { name: "Show data table" }).click();
  await expect(chart.locator("..").getByRole("cell", { name: "Unknown" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Back to range" }).click();
  await expect.poll(segments).toBeGreaterThan(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

for (const reactive of [false, true]) {
  test(`membership coverage expires on the mounted range without collector writes, reactive=${reactive} @storybook-visual`, async ({
    page,
  }) => {
    const time = new Date(Date.UTC(2026, 8, 23, 12));
    await page.clock.install({ time });
    await page.clock.pauseAt(time);
    await page.goto(
      "/iframe.html?id=clubs-analytics--membership-clock&viewMode=story",
    );
    const chart = page.getByRole("group", {
      name: "Group members",
      exact: true,
    });
    const connections = () =>
      chart
        .locator(".recharts-line-curve")
        .evaluateAll((paths) =>
          paths.reduce(
            (count, path) =>
              count + (path.getAttribute("d")?.match(/L/g)?.length ?? 0),
            0,
          ),
        );
    await expect.poll(connections).toBe(1);
    await page.clock.runFor(300_000);
    if (reactive)
      await page
        .getByRole("button", { name: "Reactive refresh", exact: true })
        .click();
    // Wall-clock changes must not change the established server deadline.
    await page.clock.setSystemTime(new Date(Date.UTC(2028, 0, 1)));
    await page.clock.runFor(300_000);
    await expect.poll(connections).toBe(1);
    await page.clock.runFor(1);
    await expect.poll(connections).toBe(0);
    await expect(chart.locator('circle[r="3"]')).toHaveCount(2);
    if (!reactive)
      {
        if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
          await chart.screenshot({
            path: `../../.cache/artifacts/task8-i1-expired-${test.info().project.name}.png`,
          });
        }
      }
    await chart
      .locator("..")
      .getByRole("button", { name: "Show data table" })
      .click();
    await expect(
      chart.locator("..").getByRole("cell", { name: "2,430" }),
    ).toBeVisible();
    // Keep cached results alive while replacing the query owner. A new nonce
    // must leave it loading until evaluated, and must not restart the lifetime.
    await page
      .getByRole("button", { name: "Hold new evaluations", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Remount range", exact: true })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Loading membership" }),
    ).toBeVisible();
    await expect(chart).toHaveCount(0);
    await page
      .getByRole("button", { name: "Release evaluations", exact: true })
      .click();
    await expect(chart).toBeVisible();
    await expect.poll(connections).toBe(0);
    await expect(chart.locator('circle[r="3"]')).toHaveCount(2);
  });
}


test("recap cutoff saves, clears and preserves errors @storybook-visual", async ({ page, isMobile }) => {
  await page.goto("/iframe.html?id=clubs-analytics--analytics&viewMode=story");
  await expect(page.getByText("Updating", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Recap end", exact: true }).click();
  const input = page.getByLabel("Recap end", { exact: true });
  await input.fill("2026-01-01T00:00");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Unable to save.");
  await expect(input).toHaveValue("2026-01-01T00:00");
  await input.fill("2026-11-08T23:00");
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") await page.getByRole("heading", { name: "Event recaps", exact: true }).locator("..").screenshot({ path: `../../.cache/artifacts/recap-end-editor-${isMobile ? "mobile" : "desktop"}.png` });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(input).toHaveCount(0);
  await page.getByRole("button", { name: "Recap end", exact: true }).click();
  await expect(input).toHaveValue("2026-11-08T23:00");
  await page.getByRole("button", { name: "Automatic", exact: true }).click();
  await page.getByRole("button", { name: "Recap end", exact: true }).click();
  await expect(input).not.toHaveValue("2026-11-08T23:00");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto("/iframe.html?id=clubs-analytics--analytics-without-event-management&viewMode=story");
  await expect(page.getByRole("heading", { name: "Event recaps", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Recap end", exact: true })).toHaveCount(0);
});


test("invalid recap ranges retain a usable correction editor @storybook-visual", async ({ page, isMobile }) => {
  await page.goto("/iframe.html?id=clubs-analytics--invalid-recap-range&viewMode=story");
  await expect(page.getByText("Invalid range", { exact: true })).toBeVisible();
  await expect(page.getByText("602", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Recap end", exact: true }).click();
  const input = page.getByLabel("Recap end", { exact: true });
  await expect(input).not.toHaveValue("");
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") await page.getByRole("heading", { name: "Event recaps", exact: true }).locator("..").screenshot({ path: `../../.cache/artifacts/recap-invalid-range-${isMobile ? "mobile" : "desktop"}.png` });
  await page.getByRole("button", { name: "Automatic", exact: true }).click();
  await expect(page.getByText("Invalid range", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Recap end", exact: true }).click();
  await expect(input).not.toHaveValue("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const scenario of ["paired", "paged", "legacy", "no-queue", "partial", "multi-day"]) {
  test(`real instance detail chart ${scenario} @storybook-visual`, async ({ page, isMobile }) => {
    await page.goto(`/iframe.html?id=clubs-analytics--instance-chart-${scenario}&viewMode=story`);
    await expect(page.getByText("Data completeness", { exact: true })).toBeVisible();
    const chart = page.getByRole("group", { name: "Instance population chart", exact: true });
    await expect(chart).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await expect(chart.locator('.recharts-line-curve[name="Queue"]')).toHaveCount(["legacy", "no-queue"].includes(scenario) ? 0 : 1);
    await expect(chart.locator('.recharts-line-curve[name="Windows"]')).toHaveCount(["legacy", "partial"].includes(scenario) ? 0 : 1);
    await expect(chart.locator('.recharts-line-curve[name="Android"]')).toHaveCount(scenario === "legacy" ? 0 : 1);
    const closure = chart.locator('.recharts-reference-line-line[stroke-dasharray="2 4"]');
    await expect(closure).toHaveCount(1);
    await expect(chart.getByText('Closed to new joins', { exact: true })).toBeVisible();
    if (scenario === "multi-day") {
      const path = await chart.locator('.recharts-line-curve[name="Population"]').getAttribute("d");
      const xs = Array.from((path ?? "").matchAll(/[ML]([\d.]+),/g), match => Number(match[1]));
      expect(xs[5]! - xs[4]!).toBeGreaterThan(100 * (xs[1]! - xs[0]!));
      const marker = Number(await closure.getAttribute("x1"));
      expect(marker).toBeGreaterThan(xs[5]!);
      expect(marker).toBeLessThan(xs[6]!);
    }
    if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") await page.screenshot({path:`../../.cache/artifacts/instance-detail-compact-${scenario}-${isMobile ? "mobile" : "desktop"}.png`,fullPage:true});
    await page.getByRole("button", { name: "Show data table", exact: true }).click();
    const table = page.getByRole("table", { name: "Instance population values", exact: true });
    await expect(table).toBeVisible();
    if (scenario === "paired") await expect(table.getByRole("row").filter({ hasText: "110" })).toContainText("135");
    if (scenario === "paged") await expect(table.getByRole("row").last()).toContainText("28");
    if (scenario === "legacy") await expect(table.getByRole("row").nth(1)).toContainText("Unknown");
    await page.getByText("Diagnostics", { exact: true }).click();
    await expect(page.getByRole("table", { name: "Instance diagnostic counts", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") await page.screenshot({path:`../../.cache/artifacts/instance-detail-${scenario}-${isMobile ? "mobile" : "desktop"}.png`,fullPage:true});
  });
}
