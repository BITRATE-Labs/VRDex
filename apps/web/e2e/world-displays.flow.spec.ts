import { expect, test, type Page } from "@playwright/test";

// Exclude the sticky site navigation from a stitched component capture.
const capture = { style: "header { visibility: hidden !important; }" };

async function checkFit(page: Page) {
  const section = page.getByRole("region", { name: "World displays" });
  await expect(section).toBeVisible();
  expect(await section.evaluate(root => {
    const width = document.documentElement.clientWidth;
    return [root, ...root.querySelectorAll("button, label, select, h2, h3, code")].flatMap(node => {
      const rect = node.getBoundingClientRect();
      return rect.x < -1 || rect.right > width + 1 ? [node.tagName + " " + node.textContent] : [];
    });
  })).toEqual([]);
}

test.describe("World displays @flow @fixture", () => {
  for (const theme of ["light", "dark"]) {
    test("selects a print, saves, cancels and reloads stale changes in " + theme, async ({ page, isMobile }, info) => {
      await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 });
      await page.addInitScript(value => localStorage.setItem("vrdex-theme", value), theme);
      await page.goto("/playwright/world-displays");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const panel = page.getByRole("region", { name: "World displays" });
      await expect(page.getByRole("navigation", { name: "Club navigation" }).getByRole("link", { name: "Integrations" })).toBeVisible();
      await checkFit(page);
      const save = panel.getByRole("button", { name: "Save display" });
      await expect(save).toBeDisabled();
      const last = panel.getByRole("button", { name: "Print 12, Empty" });
      if (isMobile) await last.tap();
      else await last.press("Enter");
      const picker = page.getByRole("dialog", { name: /Right wall · Print 12/ });
      await picker.getByRole("button", { name: /Reuse Solaris/ }).click();
      await expect(picker).toHaveCount(0);
      await save.click();
      await expect(panel.getByRole("status")).toHaveText("Saved");
      await expect(save).toBeDisabled();
      const chosen = panel.getByRole("button", { name: "Print 12, Solaris" });
      await expect(chosen).toBeVisible();
      await panel.locator("img").evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
      await info.attach("world-displays-" + theme, { body: await panel.screenshot(capture), contentType: "image/png" });
      await chosen.click();
      await picker.getByRole("button", { name: "Clear" }).click();
      await expect(last).toBeVisible();
      await panel.getByRole("button", { name: "Cancel" }).click();
      await expect(chosen).toBeVisible();
      await panel.getByRole("checkbox", { name: "Public lineups", exact: true }).uncheck();
      await page.getByRole("button", { name: "Remote edit" }).click();
      await expect(save).toBeDisabled();
      await expect(panel.getByRole("alert")).toHaveText("Display changed");
      await panel.getByRole("button", { name: "Reload" }).click();
      await expect(panel.getByRole("checkbox", { name: "Public lineups", exact: true })).toBeChecked();
      await expect(panel.getByRole("checkbox", { name: /lineups on GitHub Pages/ })).toBeChecked();
      await page.setViewportSize({ width: 320, height: 640 });
      await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      await checkFit(page);
      await info.attach("world-displays-large", { body: await panel.screenshot(capture), contentType: "image/png" });
    });
  }

  test("manages public lineups without artwork or event connectors", async ({ page }) => {
    await page.goto("/playwright/world-displays?posters=off");
    const panel = page.getByRole("region", { name: "World displays" });
    await expect(panel.getByRole("button", { name: /, Empty$/ })).toHaveCount(13);
    await expect(panel.getByRole("checkbox", { name: /posters on GitHub Pages/ })).toBeDisabled();
    const lineups = panel.getByRole("checkbox", { name: "Public lineups", exact: true });
    const pages = panel.getByRole("checkbox", { name: /lineups on GitHub Pages/ });
    const save = panel.getByRole("button", { name: "Save display" });
    await pages.uncheck();
    await save.click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(lineups).toBeChecked();
    await expect(pages).not.toBeChecked();
    await pages.check();
    await lineups.uncheck();
    await expect(pages).not.toBeChecked();
    await expect(pages).toBeDisabled();
    await save.click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(lineups).not.toBeChecked();
    await lineups.check();
    await expect(pages).toBeEnabled();
    await expect(pages).not.toBeChecked();
  });
  test("keeps an unavailable position marked through unrelated edits until explicitly changed", async ({ page }) => {
    await page.goto("/playwright/world-displays");
    const panel = page.getByRole("region", { name: "World displays" });
    const print = (value: string) => panel.getByRole("button", { name: "Print 2, " + value, exact: true });
    const picker = page.getByRole("dialog");
    await page.getByRole("button", { name: "Withdraw print" }).click();
    await expect(print("Unavailable")).toBeVisible();
    await panel.getByRole("checkbox", { name: "Public lineups", exact: true }).uncheck();
    await expect(print("Unavailable")).toBeVisible();
    await panel.getByRole("button", { name: "Print 12, Empty" }).click();
    await picker.getByRole("button", { name: "Reuse Solaris" }).click();
    await expect(print("Unavailable")).toBeVisible();
    await print("Unavailable").click();
    await picker.getByRole("button", { name: "Clear" }).click();
    await expect(print("Empty")).toBeVisible();
    await panel.getByRole("button", { name: "Cancel" }).click();
    await print("Unavailable").click();
    await picker.getByRole("button", { name: "Reuse Luma" }).click();
    await expect(print("Luma")).toBeVisible();
    await panel.getByRole("button", { name: "Save display" }).click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(print("Luma")).toBeVisible();
  });

  test("drops withdrawn prints from a moved draft without losing the other edits", async ({ page }) => {
    await page.goto("/playwright/world-displays");
    const panel = page.getByRole("region", { name: "World displays" });
    await panel.getByRole("button", { name: "Print 2, Velvet Circuit" }).click();
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await panel.getByRole("button", { name: "Move Print 2 to Print 11" }).click();
    const lineup = panel.getByRole("checkbox", { name: "Public lineups", exact: true });
    await lineup.uncheck();
    await page.getByRole("button", { name: "Withdraw print" }).click();
    await expect(panel.getByRole("button", { name: "Print 2, Empty" })).toBeVisible();
    const missing = panel.getByRole("button", { name: "Print 11, Unavailable" });
    await missing.click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Clear" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await panel.getByRole("button", { name: "Save display" }).click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(panel.getByRole("button", { name: "Print 11, Empty" })).toBeVisible();
    await expect(lineup).not.toBeChecked();
  });

  test("rejects a display change between drag start and drop", async ({ page }) => {
    await page.goto("/playwright/world-displays");
    const panel = page.getByRole("region", { name: "World displays" });
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await panel.getByRole("button", { name: "Print 2, Velvet Circuit" }).dispatchEvent("dragstart", { dataTransfer: transfer });
    await page.getByRole("button", { name: "Remote edit" }).click();
    await panel.getByRole("button", { name: "Print 9, Empty" }).dispatchEvent("drop", { dataTransfer: transfer });
    await expect(panel.getByRole("alert")).toHaveText("Display changed");
    await expect(panel.getByRole("button", { name: "Save display" })).toBeDisabled();
    await expect(panel.getByRole("button", { name: "Print 2, Velvet Circuit" })).toBeVisible();
    await transfer.dispose();
  });

  test("keeps a rejected poster visible in a short keyboard dialog", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto("/playwright/world-displays");
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    let attempts = 0;
    await page.route("**/api/account/world-displays/posters?*", route => {
      attempts++;
      return route.fulfill({ status: [422, 503, 429, 403, 412][attempts - 1] });
    });
    await page.getByRole("button", { name: "Featured poster, Luma" }).click();
    const picker = page.getByRole("dialog");
    await picker.getByRole("button", { name: "First Night" }).click();
    await expect(picker.getByRole("alert")).toBeInViewport();
    await expect(picker.getByRole("alert")).toHaveText("Image could not be prepared for upload.");
    await expect(picker.getByRole("button", { name: "Upload poster" })).toBeEnabled();
    const animated = Buffer.alloc(30);
    animated.write("RIFF");
    animated.writeUInt32LE(animated.length - 8, 4);
    animated.write("WEBPVP8X", 8);
    animated.writeUInt32LE(10, 16);
    animated[20] = 0x02;
    await picker.locator('input[type="file"]').setInputFiles({
      name: "animated.webp", mimeType: "image/webp", buffer: animated,
    });
    await expect(picker.getByRole("alert")).toHaveText("Profile media must be one valid, still image.");
    await expect(picker.getByRole("alert")).toBeInViewport();
    expect(attempts).toBe(1);
    for (const message of ["Try again.", "Limit reached", "Access denied", "Display changed"]) {
      await picker.getByRole("button", { name: "First Night" }).click();
      await expect(picker.getByRole("alert")).toHaveText(message);
      await expect(picker.getByRole("alert")).toBeInViewport();
    }
    expect(attempts).toBe(5);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Featured poster, Luma" })).toBeVisible();
  });

  test("keeps Pages consent for cleared and reused prints, never for a new addition", async ({ page }) => {
    await page.goto("/playwright/world-displays");
    const panel = page.getByRole("region", { name: "World displays" });
    const sharing = panel.getByRole("checkbox", { name: /posters on GitHub Pages/ });
    const save = panel.getByRole("button", { name: "Save display" });
    const choose = async (position: string, action: string) => {
      await panel.getByRole("button", { name: position, exact: true }).click();
      await page.getByRole("dialog").getByRole("button", { name: action }).click();
    };
    await sharing.check();
    await save.click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await choose("Print 2, Velvet Circuit", "Clear");
    await choose("Print 12, Empty", "Reuse Velvet Circuit");
    await expect(sharing).toBeChecked();
    await expect(panel.getByText("GitHub Pages · All posters off")).toHaveCount(0);
    await choose("Print 12, Velvet Circuit", "Clear");
    await choose("Print 1, Solaris", "Clear");
    await choose("Featured poster, Luma", "Clear");
    await expect(sharing).toBeDisabled();
    await expect(sharing).not.toBeChecked();
    await choose("Print 2, Empty", "Reuse Luma");
    await expect(sharing).toBeChecked();

    // Reconfirm only Luma. Other prints used to be shared but are outside that choice.
    await sharing.uncheck();
    await choose("Print 2, Luma", "Clear");
    await choose("Print 1, Empty", "Reuse Luma");
    await expect(sharing).not.toBeChecked();
    await sharing.check();
    await choose("Print 2, Empty", "Reuse Solaris");
    await expect(sharing).not.toBeChecked();
    await expect(panel.getByRole("status")).toHaveText("GitHub Pages · All posters off");
    await sharing.check();
    await choose("Print 1, Luma", "Clear");
    await choose("Print 2, Solaris", "Clear");
    await save.click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(sharing).toBeDisabled();
    await expect(sharing).not.toBeChecked();
  });

  test("moves or swaps prints and shares only the selected art", async ({ page, isMobile }, info) => {
    await page.goto("/playwright/world-displays");
    const panel = page.getByRole("region", { name: "World displays" });
    const left = panel.getByRole("group", { name: "Left wall" });
    const print = (name: string) => panel.getByRole("button", { name, exact: true });
    const sharing = panel.getByRole("checkbox", { name: /posters on GitHub Pages/ });
    const picker = page.getByRole("dialog");
    await expect(left.getByRole("button")).toHaveCount(2);
    await sharing.check();
    await print("Print 2, Velvet Circuit").click();
    await picker.getByRole("button", { name: "Move" }).click();
    await print("Move Print 2 to Print 11").click();
    await expect(print("Print 2, Empty")).toBeVisible();
    const target = print("Print 11, Velvet Circuit");
    await expect(target).toBeVisible();
    if (isMobile) {
      await target.tap();
      await picker.getByRole("button", { name: "Move" }).tap();
      await print("Swap Print 11 with Featured poster").tap();
    } else {
      await target.dragTo(print("Featured poster, Luma"));
    }
    await expect(print("Print 11, Luma")).toBeVisible();
    await expect(print("Featured poster, Velvet Circuit")).toBeVisible();
    await expect(sharing).toBeChecked();
    await expect(panel.getByText("GitHub Pages · All posters off")).toHaveCount(0);
    await panel.getByRole("button", { name: "Save display" }).click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await page.route("**/api/account/world-displays/posters?*", async route => {
      const req = route.request();
      if (req.headers()["content-type"] === "application/json") {
        expect(req.postDataJSON().id).toBe("example");
        return route.fulfill({ json: { id: "sample", title: "First Night", url: "/seed/fixture-avatar-velvet-circuit.svg" } });
      }
      return route.fulfill({ json: { id: "test", title: "Upload", url: "/seed/fixture-avatar-luma.svg" } });
    });
    await print("Print 2, Empty").click();
    await info.attach("picker", { body: await picker.screenshot(), contentType: "image/png" });
    await picker.getByRole("button", { name: "First Night" }).click();
    await expect(print("Print 2, First Night")).toBeVisible();
    await expect(sharing).not.toBeChecked();
    await expect(panel.getByRole("status")).toHaveText("GitHub Pages · All posters off");
    await expect(panel.getByRole("checkbox", { name: /lineups on GitHub Pages/ })).toBeChecked();
    await print("Print 9, Empty").click();
    const image = await panel.getByRole("button", { name: "Print 2, First Night" }).screenshot();
    await picker.locator("input[type=file]").setInputFiles({ name: "example.png", mimeType: "image/png", buffer: image });
    await expect(print("Print 9, Upload")).toBeVisible();
    await expect(print("Print 9, Upload").locator("img")).toHaveCount(1);
    await expect(panel.locator(".ph-no-capture[data-ph-no-capture]").getByRole("button", { name: "Print 9, Upload" })).toBeVisible();
    await sharing.check();
    await expect(panel.getByText("GitHub Pages · All posters off")).toHaveCount(0);
    await panel.getByRole("button", { name: "Save display" }).click();
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await expect(sharing).toBeChecked();
    await expect(print("Print 9, Upload")).toBeVisible();
    await expect(print("Print 2, First Night")).toBeVisible();
    await checkFit(page);
  });
});
