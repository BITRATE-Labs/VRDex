import { manualPerformer } from "./event-performer-helpers";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { waitForVisualReady } from "./public-routes";

type Capture = (page: Page, path: string) => Promise<void>;
type Theme = "light" | "dark";
export const editorModes = [
  "create",
  "resumed",
  "correction",
  "staff-create",
  "staff-edit",
] as const;
type EditorMode = (typeof editorModes)[number];
const editorPaths: Record<EditorMode, string> = {
  create: "/playwright/event-intake?revision=draft",
  resumed: "/playwright/event-intake?source=text",
  correction: "/playwright/event-intake?revision=correction",
  "staff-create": "/playwright/event-editor",
  "staff-edit": "/playwright/event-editor/edit",
};

export async function setTheme(page: Page, value: "light" | "dark") {
  await page.evaluate((next) => {
    localStorage.setItem("vrdex-theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }, value);
  await waitForVisualReady(page);
}
export async function openEditorDetails(page: Page, mode: EditorMode, color: Theme) {
  if (mode === "resumed")
    await page.addInitScript(() =>
      sessionStorage.setItem(
        "fixture-source-draft",
        JSON.stringify({
          version: 1,
          fields: {
            communitySlug: "afterglow",
            title: "Resumed night",
            eventDate: "2027-10-15",
            timezone: "UTC",
            start: { time: "20:00" },
            end: { time: "23:00" },
            venueLabel: "Harbor",
          },
        }),
      ),
    );
  await page.goto(editorPaths[mode]);
  if (mode === "correction")
    await page.getByRole("button", { name: "Correct event", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Event editor" })
    .getByRole("button", { name: "Details" })
    .click();
  await setTheme(page, color);
  if (mode === "resumed") {
    await expect(
      page.locator('[data-step="Details"] [data-testid="selected-identity"]').first(),
    ).toBeVisible();
    await expect(page.getByLabel("Ends (optional)", { exact: true })).toBeVisible();
  }
  if (mode === "correction")
    await expect(page.getByRole("button", { name: "Import poster or text" })).toHaveCount(0);
  if (mode === "staff-edit")
    await expect(page.getByLabel("Ends (optional)", { exact: true })).toBeVisible();
}
export async function captureEditorSteps(
  page: Page,
  info: TestInfo,
  capture: Capture,
  mode: EditorMode,
  color: Theme,
) {
  await capture(page, info.outputPath(`${mode}-${color}-details.png`));
  for (const step of ["Lineup", "Review"]) {
    await page
      .getByRole("navigation", { name: "Event editor" })
      .getByRole("button", { name: step })
      .click();
    await expect(page.locator(`[data-step="${step}"], [data-editor-step="${step}"]`)).toBeVisible();
    await capture(page, info.outputPath(`${mode}-${color}-${step.toLowerCase()}.png`));
  }
}
export async function captureImportStates(page: Page, info: TestInfo, capture: Capture) {
  await page.goto("/playwright/event-intake?source=stale");
  await page
    .getByRole("navigation", { name: "Event editor" })
    .getByRole("button", { name: "Details" })
    .click();
  await setTheme(page, "light");
  await page.getByRole("button", { name: "Import poster or text" }).click();
  const dialog = page.getByRole("dialog", { name: "Import event info" });
  await expect(dialog).toBeVisible();
  await capture(page, info.outputPath("import-open.png"));
  await dialog.getByLabel("Source text").fill("Afterglow Night");
  await dialog.getByRole("button", { name: "Extract details" }).click();
  await expect(dialog.getByRole("status")).toBeVisible();
  await capture(page, info.outputPath("import-error.png"));
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Time zone", exact: true }).click();
  await page.getByRole("combobox", { name: "Time zone" }).fill("America/New_York");
  await page.getByRole("option").first().click();
  await page.getByLabel("Starts", { exact: true }).fill("2027-03-14T02:30");
  await expect(page.getByText("This local time does not exist.")).toBeVisible();
  await capture(page, info.outputPath("dst-gap.png"));
  await page.getByLabel("Starts", { exact: true }).fill("2026-11-01T01:30");
  await expect(page.getByLabel("Starts occurrence")).toBeVisible();
  await page.getByText("Add end time", { exact: true }).click();
  await page.getByLabel("Ends (optional)", { exact: true }).fill("2026-11-01T01:45");
  await expect(page.getByLabel("Ends (optional) occurrence")).toBeVisible();
  await capture(page, info.outputPath("dst-repeat-and-end.png"));
}
export async function openSchedule(page: Page, color: Theme) {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "event-intake-fixture",
      JSON.stringify({
        communitySlug: "playwright-afterglow-social",
        title: "Harbor night",
        eventDate: "2027-10-15",
        timezone: "UTC",
        start: { time: "20:00" },
        end: { time: "21:00" },
      }),
    ),
  );
  await page.goto("/playwright/event-intake");
  await setTheme(page, color);
}
export async function captureScheduleStates(
  page: Page,
  info: TestInfo,
  capture: Capture,
  color: Theme,
) {
  await expect(page.getByRole("button", { name: "Time zone", exact: true })).toHaveText(
    /^UTC\s*▾$/,
  );
  await page.getByRole("button", { name: "Time zone", exact: true }).click();
  await expect(page.getByRole("option").first()).not.toContainText(" · UTC");
  await expect(page.getByRole("combobox", { name: "Time zone" })).toBeFocused();
  const popoverBackground = await page
    .getByRole("listbox")
    .evaluate((list) => getComputedStyle(list.parentElement!).backgroundColor);
  expect(popoverBackground).not.toContain("rgba");
  await capture(page, info.outputPath(`schedule-${color}-timezone.png`));
  await page.getByRole("combobox", { name: "Time zone" }).press("Escape");
  const nav = page.getByRole("navigation", { name: "Event editor" });
  await nav.getByRole("button", { name: "Lineup", exact: true }).click();
  await capture(page, info.outputPath(`schedule-${color}-setup.png`));
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  for (const [index, row] of (await page.locator("[data-lineup-row]").all()).entries())
    await manualPerformer(
      row.locator("[data-performer-field]"),
      ["Aurora", "Neon Harbor", "Lumen", "Closing session"][index],
    );
  await capture(page, info.outputPath(`schedule-${color}-lineup-conflict.png`));
  await page.getByRole("button", { name: "Add slot at position 2", exact: true }).click();
  await page.getByLabel("Slot duration", { exact: true }).fill("15");
  await capture(page, info.outputPath(`schedule-${color}-insertion.png`));
  await page.getByRole("button", { name: "Insert slot", exact: true }).click();
  await page.getByRole("button", { name: "Reset lineup", exact: true }).click();
  await capture(page, info.outputPath(`schedule-${color}-reset.png`));
  await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await nav.getByRole("button", { name: "Review", exact: true }).click();
  await capture(page, info.outputPath(`schedule-${color}-review-conflict.png`));
  await page.getByRole("button", { name: "Set event end to lineup end", exact: true }).click();
  await capture(page, info.outputPath(`schedule-${color}-review.png`));
}
