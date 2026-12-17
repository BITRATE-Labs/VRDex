import { expect, test } from "@playwright/test";

import { contrastRatio } from "./helpers/contrast";
import { gotoComponentStory } from "./storybook-components";

test("compact schedule actions keep their shared weight and touch target @storybook-visual", async ({ page, isMobile }) => {
  await gotoComponentStory(page, "design-system-primitives--event-schedule-primitive");
  const action = page.getByRole("button", { name: "Open full schedule" });
  const rem = await page.locator("html").evaluate((root) => parseFloat(getComputedStyle(root).fontSize));
  const actions = page.locator(".gap-3").filter({ has: action });
  await expect(actions).toHaveCSS("column-gap", `${0.75 * rem}px`);
  await expect(action).toHaveCSS("font-weight", "600");
  await page.addStyleTag({ content: ":root { --bl-control-weight: 700; }" });
  await expect(action).toHaveCSS("font-weight", "700");
  if (isMobile) {
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => window.scrollTo(0, 64));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await action.tap({ position: { x: 8, y: 40 } });
  }
});

for (const motion of ["no-preference", "reduce"] as const) {
  test(`field and notice colors follow the theme switch with motion ${motion} @storybook-visual`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: motion });
    await gotoComponentStory(page, "design-system-primitives--theme-controls");
    const toggle = page.getByRole("button", { name: "Toggle color theme" });
    const root = page.locator("html");

    for (const target of ["light", "dark"]) {
      const samples = await toggle.evaluate((button) => {
        const field = document.querySelector("input");
        if (!(button instanceof HTMLButtonElement) || !field) {
          throw new Error("The theme control and field must be rendered together.");
        }
        const notices = Array.from(document.querySelectorAll("[data-notice]"));
        const read = () => [
          getComputedStyle(field).borderTopColor,
          ...notices.flatMap((notice) => {
            const style = getComputedStyle(notice);
            return [style.backgroundColor, style.borderTopColor, style.color];
          }),
        ];

        const before = read();
        button.click();
        const first = read();
        // Seek the real transitions so a busy renderer cannot skip the middle frame.
        const transitions = document.documentElement.getAnimations();
        for (const transition of transitions) {
          transition.pause();
          transition.currentTime = Number(transition.effect!.getTiming().duration) / 2;
        }
        const middle = read();
        for (const transition of transitions) transition.finish();
        return { before, first, middle, after: read(), count: transitions.length };
      });

      await expect(root).toHaveAttribute("data-theme", target);
      expect(samples.before).toHaveLength(13);
      expect(samples.first).toEqual(motion === "reduce" ? samples.after : samples.before);
      if (motion === "reduce") expect(samples.count).toBe(0);
      for (const [index, color] of samples.middle.entries()) {
        expect(samples.after[index]).not.toEqual(samples.before[index]);
        if (motion === "reduce") expect(color).toEqual(samples.after[index]);
        else expect([samples.before[index], samples.after[index]]).not.toContain(color);
      }
      await expect(root).not.toHaveAttribute("data-theme-transition", "true");
      const notices = await page.locator("[data-notice]").evaluateAll((elements) => elements.map((notice) => {
        const { color, backgroundColor } = getComputedStyle(notice);
        return { variant: notice.getAttribute("data-notice"), color, backgroundColor };
      }));
      for (const { variant, color, backgroundColor } of notices) {
        expect(contrastRatio(color, backgroundColor), `${target} ${variant} notice`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}
