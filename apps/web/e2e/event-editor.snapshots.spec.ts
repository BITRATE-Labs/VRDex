import { decodeVisualImages } from "./image-readiness";
import {
  captureEditorSteps,
  captureImportStates,
  captureScheduleStates,
  editorModes,
  openEditorDetails,
  openSchedule,
  setTheme,
} from "./event-editor-visual";
import { expect, test, type Page } from "@playwright/test";

import { prepareVisualPage, waitForVisualReady } from "./public-routes";
import { fullPageSnapshotOptions } from "./visual-page";

test.beforeEach(async ({ page }) => {
  await prepareVisualPage(page);
});

async function captureEditorScreenshot(page: Page, screenshot: () => Promise<unknown>) {
  await decodeVisualImages(page.locator("img"));
  await screenshot();
}

for (const outcome of ["load", "decode error"] as const) {
  test(`editor capture waits for artwork ${outcome} @flow @fixture`, async ({ page }, info) => {
    await page.addInitScript(() => {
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
      );
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () {
        if (this.src.includes("fixture-afterglow-event-poster"))
          document.documentElement.dataset.editorArtworkDecode = "pending";
        return decode.call(this);
      };
    });
    let notifyRequest!: () => void;
    const requested = new Promise<void>((resolve) => {
      notifyRequest = resolve;
    });
    let releaseImage!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseImage = resolve;
    });
    await page.route("**/api/e2e/fixture-assets/fixture-afterglow-event-poster", async (route) => {
      notifyRequest();
      await released;
      if (outcome === "decode error")
        await route.fulfill({ contentType: "image/svg+xml", body: "invalid image" });
      else await route.continue();
    });
    await page.goto("/playwright/event-intake", { waitUntil: "domcontentloaded" });
    await requested;
    let notifyCapture!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyCapture = resolve;
    });
    let captureStarted = false;
    const capturing = captureEditorScreenshot(page, async () => {
      captureStarted = true;
      notifyCapture();
      return page.screenshot({
        path: info.outputPath("delayed-editor-artwork.png"),
        fullPage: true,
        scale: "css",
      });
    });
    // Retain the rejection until the route is released and asserted below.
    const completed = capturing.then(
      () => null,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );
    try {
      const first = await Promise.race([
        started.then(() => "capture"),
        page
          .waitForFunction(() => document.documentElement.dataset.editorArtworkDecode === "pending")
          .then(() => "decode"),
      ]);
      expect(first).toBe("decode");
      expect(captureStarted).toBe(false);
      releaseImage();
      const error = await completed;
      if (outcome === "decode error") {
        expect(error?.message).toMatch(/(?:image|source).*decod/i);
        expect(captureStarted).toBe(false);
      } else {
        expect(error).toBeNull();
        expect(captureStarted).toBe(true);
        expect(
          await page
            .locator('img[src*="fixture-afterglow-event-poster"]')
            .first()
            .evaluate(
              (image) =>
                image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
            ),
        ).toBe(true);
      }
    } finally {
      releaseImage();
      await completed;
    }
  });
}

async function capture(page: Page, path: string) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.evaluate(() => scrollTo(0, 0));
  await captureEditorScreenshot(page, () =>
    page.screenshot({ path, animations: "disabled", caret: "hide", fullPage: true, scale: "css" }),
  );
  // Keep collecting later states when a visual differs; the test still fails.
  await expect
    .soft(page)
    .toHaveScreenshot(path.split("/").pop()!.split("\\").pop()!, fullPageSnapshotOptions());
}

for (const editor of [
  {
    name: "event-editor-create",
    path: "/playwright/event-editor",
    heading: "Add event",
    theme: "light",
  },
  {
    name: "event-editor-edit",
    path: "/playwright/event-editor/edit",
    heading: "Afterglow Harbor Sessions",
    theme: "dark",
  },
] as const) {
  test(`${editor.name} @snapshot`, async ({ page }) => {
    await page.goto(editor.path);
    await expect(page.getByRole("heading", { name: editor.heading }).first()).toBeVisible();
    await page
      .getByRole("navigation", { name: "Event editor" })
      .getByRole("button", { name: "Details" })
      .click();
    await expect(page.getByLabel("Event title", { exact: true })).toBeVisible();
    await setTheme(page, editor.theme);
    if (editor.name === "event-editor-edit") {
      await expect(page.getByLabel("Ends (optional)", { exact: true })).toBeVisible();
      await expect(
        page.getByText("Sep 12, 10:00 PM – Sep 13, 2:00 AM", { exact: true }).first(),
      ).toBeVisible();
    }
    for (const step of ["Details", "Lineup", "Review"]) {
      await page
        .getByRole("navigation", { name: "Event editor" })
        .getByRole("button", { name: step })
        .click();
      await expect(page.locator(`[data-editor-step="${step}"]`)).toBeVisible();
      await waitForVisualReady(page);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
      await captureEditorScreenshot(page, () =>
        expect.soft(page).toHaveScreenshot(
          `${editor.name}-${step.toLowerCase()}.png`,
          fullPageSnapshotOptions(),
        ),
      );
    }
  });
}

for (const mode of editorModes) {
  for (const color of ["light", "dark"] as const) {
    test(`${mode} ${color} editor evidence @snapshot @fixture`, async ({ page }, info) => {
      await openEditorDetails(page, mode, color);
      await expect(
        page.locator('[data-step="Details"], [data-editor-step="Details"]'),
      ).toBeVisible();
      await captureEditorSteps(page, info, capture, mode, color);
    });
  }
}

test("import dialog, failure, and DST states @snapshot @fixture", async ({ page }, info) => {
  await captureImportStates(page, info, capture);
});

for (const color of ["light", "dark"] as const)
  test(`scheduling states ${color} @snapshot @fixture`, async ({ page }, info) => {
    await openSchedule(page, color);
    const selectedCommunity = page
      .locator('[data-step="Details"]')
      .getByTestId("selected-identity");
    const previewCommunity = page
      .getByRole("complementary", { name: "Event preview" })
      .getByLabel("Community", { exact: true });
    for (const community of [selectedCommunity, previewCommunity]) {
      await expect(community).toContainText("Afterglow Social");
    }
    await captureScheduleStates(page, info, capture, color);
  });
