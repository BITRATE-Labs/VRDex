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
      const picker = panel.getByRole("combobox", { name: "Print 12" });
      await picker.selectOption({ label: "Solaris" });
      await save.click();
      await expect(panel.getByRole("status")).toHaveText("Saved");
      await expect(save).toBeDisabled();
      await expect(panel.getByRole("button", { name: "Print 12, Solaris" })).toHaveAttribute("aria-pressed", "true");
      await panel.locator("img").evaluateAll(images => Promise.all(images.map(image => (image as HTMLImageElement).decode())));
      await info.attach("world-displays-" + theme, { body: await panel.screenshot(capture), contentType: "image/png" });
      await panel.getByRole("button", { name: "Clear Print 12" }).click();
      await expect(last).toBeVisible();
      await panel.getByRole("button", { name: "Cancel" }).click();
      await expect(picker).toHaveValue("2");
      await panel.getByRole("checkbox", { name: "Public lineups", exact: true }).uncheck();
      await page.getByRole("button", { name: "Remote edit" }).click();
      await expect(save).toBeDisabled();
      await expect(panel.getByRole("alert")).toHaveText("Display changed");
      await panel.getByRole("button", { name: "Reload" }).click();
      await expect(panel.getByRole("checkbox", { name: "Public lineups", exact: true })).toBeChecked();
      await expect(panel.getByRole("checkbox", { name: /GitHub Pages/ })).toBeChecked();
      await page.setViewportSize({ width: 320, height: 640 });
      await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
      await checkFit(page);
      await info.attach("world-displays-large", { body: await panel.screenshot(capture), contentType: "image/png" });
    });
  }

  test("manages public lineups without artwork or event connectors", async ({ page }) => {
    await page.goto("/playwright/world-displays?posters=off");
    const panel = page.getByRole("region", { name: "World displays" });
    await expect(panel.getByRole("combobox")).toHaveCount(0);
    const lineups = panel.getByRole("checkbox", { name: "Public lineups", exact: true });
    const pages = panel.getByRole("checkbox", { name: /GitHub Pages/ });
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
});
