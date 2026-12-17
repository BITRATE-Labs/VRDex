import { expect, test, type Locator, type Page } from "@playwright/test";

const storageKey = "event-lineup-fixture-v1";
const startAt = Date.UTC(2027, 9, 15, 23, 30);
const hour = 3_600_000;
const sources = [
  { slug: "harbor", title: "Harbor Sessions", eventDate: "2027-10-01", rows: [
    { displayLabel: "Aurora b2b Lumen", performers: [{ label: "Aurora", personSlug: "aurora" }, { label: "Lumen", personSlug: "lumen" }],
      offsetMs: 0, durationMs: hour, roleLabel: "DJ" },
    { displayLabel: "Night lights", roleLabel: "VJ" },
    { displayLabel: "Aurora", personSlug: "aurora", offsetMs: hour, durationMs: hour, roleLabel: "DJ" },
  ] },
  { slug: "other-show", title: "Sunrise", eventDate: "2027-09-21", rows: [
    { displayLabel: "Guest", offsetMs: 15 * 60_000, durationMs: 30 * 60_000 },
  ] },
  { slug: "empty", title: "Open night", eventDate: "2027-10-04", rows: [] },
];

const nav = (page: Page, step: string) =>
  page.getByRole("navigation", { name: "Event editor" }).getByRole("button", { name: step, exact: true });

async function openEditor(page: Page, mode: "create" | "edit" = "edit") {
  await page.addInitScript(({ storageKey, startAt, hour, sources }) => {
    localStorage.setItem(storageKey, JSON.stringify({
      slug: "next-night", title: "Next night", communitySlug: "afterglow", startAt, endAt: startAt + 3 * hour,
      timezone: "UTC", updatedAt: 123, publicationState: "draft_private", status: "scheduled", scheduleKind: "timed",
      source: { sourceType: "community", label: "Afterglow" }, mediaLinks: [], worlds: [], participants: [], slots: [], lineup: [],
      preservedParticipantAssociationIds: [], preservedSlotAssociationIds: [], preservedWorldAssociationIds: [],
    }));
    localStorage.setItem("fixture-lineup-sources", JSON.stringify(sources));
  }, { storageKey, startAt, hour, sources });
  await page.goto("/playwright/event-lineup?editor&output&mode=" + mode);
  if (mode === "create") {
    await page.getByLabel("Event title", { exact: true }).fill("Next night");
    await page.getByLabel("Starts", { exact: true }).fill("2027-10-15T23:30");
  }
  await nav(page, "Lineup").click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  return {
    copy: button("Copy lineup"), apply: button("Use lineup"), button,
    harbor: page.getByRole("button", { name: /Harbor Sessions/ }),
    dialog: page.getByRole("dialog"),
    rows: page.locator("[data-lineup-row]"),
    draft: page.locator("form[data-event-dirty]"),
    saved: () => page.evaluate(key => JSON.parse(localStorage.getItem(key + "-submission") ?? "null"), storageKey),
  };
}

test("copy previews stay out of the draft until accepted and clear on lost access @flow @fixture", async ({ page }) => {
  const { copy, apply, button, dialog, rows, draft, saved } = await openEditor(page);
  await copy.press("Enter");
  const from = page.getByRole("list", { name: "From event" });
  const source = (name: RegExp) => from.getByRole("button", { name });
  await source(/Open night/).click();
  await expect(apply).toBeDisabled();
  await button("Change").click();
  await source(/Harbor Sessions/).click();
  await expect(dialog).toContainText("Aurora b2b Lumen");
  await expect(rows).toHaveCount(0);
  await expect(draft).toHaveAttribute("data-event-dirty", "false");
  await page.keyboard.press("Escape");
  await expect(copy).toBeFocused();
  await copy.click();
  await expect(source(/Harbor Sessions/)).toBeVisible();
  await source(/Sunrise/).click();
  await expect(dialog).toContainText("23:45");
  await button("Cancel").click();
  await expect(copy).toBeFocused();
  await copy.click();
  await source(/Harbor Sessions/).click();
  await expect(apply).toBeEnabled();
  await page.evaluate(() => {
    localStorage.setItem("fixture-lineup-revoked", "yes");
    window.dispatchEvent(new Event("event-lineup-fixture-refresh"));
  });
  await expect(apply).toBeDisabled();
  await expect(dialog).not.toContainText("Aurora");
  await button("Cancel").click();
  await expect(draft).toHaveAttribute("data-event-dirty", "false");
  expect(await saved()).toBeNull();
});

test("copy keeps show titles and billed rows within a narrow enlarged editor @flow @fixture", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const { copy, apply, dialog, rows, harbor } = await openEditor(page);
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await copy.click();
  await expect(harbor).toBeVisible();
  const overflow = () => dialog.evaluate(element => element.scrollWidth - element.clientWidth);
  expect(await overflow()).toBe(0);
  await harbor.click();
  await expect(apply).toBeEnabled();
  expect(await overflow()).toBe(0);
  await apply.click();
  await expect(rows).toHaveCount(3);
  await expect(rows.first().getByLabel("Feed from")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

for (const mode of ["create", "edit"] as const) {
  test(mode + " copies shared billing across midnight and saves only via the regular editor @flow @fixture", async ({ page }, info) => {
    const { copy, apply, button, rows, draft, saved, harbor } = await openEditor(page, mode);
    const touch = info.project.name === "mobile-chromium";
    const activate = (control: Locator) => touch ? control.tap() : control.press("Enter");
    await activate(copy);
    await activate(harbor);
    const preview = page.getByRole("list", { name: "Lineup preview" });
    await expect(preview.getByRole("listitem")).toHaveCount(3);
    for (const label of ["23:30", "00:30", "Untimed"]) await expect(preview).toContainText(label);
    await activate(apply);
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toBeFocused();
    await expect(copy).toHaveCount(0);
    await expect(draft).toHaveAttribute("data-event-dirty", "true");
    await expect(rows.first().getByLabel("Feed from")).toHaveValue("");
    await expect(rows.nth(1).getByLabel("Role", { exact: true })).toHaveValue("VJ");
    await nav(page, "Review").click();
    await expect(page.getByRole("complementary", { name: "Event preview" })).toContainText("Aurora b2b Lumen");
    expect(await saved()).toBeNull();
    await activate(button("Save draft"));
    await expect(draft).toHaveAttribute("data-event-dirty", "false");
    const submission = await saved();
    expect(submission).toMatchObject({ title: "Next night", startAt, communitySlug: "afterglow", published: false });
    if (mode === "edit") expect(submission).toMatchObject({ currentSlug: "next-night", expectedUpdatedAt: 123, sharedLineup: true });
    expect(submission.lineup).toMatchObject([
      { performerLabel: "Aurora b2b Lumen", performers: [{ label: "Aurora", personSlug: "aurora" }, { label: "Lumen", personSlug: "lumen" }], feedPersonSlug: null, position: 0, startAt, endAt: startAt + hour, selectedStreamId: null },
      { performerLabel: "Night lights", position: 1, roleLabel: "VJ" },
      { performerLabel: "Aurora", position: 2, personSlug: "aurora", startAt: startAt + hour, endAt: startAt + 2 * hour, selectedStreamId: null },
    ]);
    expect(submission.lineup[1].startAt).toBeUndefined();
    expect(new Set(submission.lineup.map((row: { clientKey: string }) => row.clientKey)).size).toBe(3);
    expect(JSON.stringify(submission.lineup)).not.toMatch(/previousCreditKey|editorKey|broadcastInput|playbackKey|streamChoices/);
    expect(await page.evaluate(() => localStorage.getItem("event-lineup-fixture-command-count"))).toBe("1");
  });
}
