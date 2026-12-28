import { expect, type Page, type Locator } from "@playwright/test";
export async function activateSectionLink(link: Locator, keyboard: boolean, isMobile: boolean) {
  if (keyboard) await link.press("Enter");
  else if (isMobile) await link.tap();
  else await link.click();
}

type RowVisit = {
  url: string | ((url: URL) => boolean);
  source: Locator;
  destination: Locator;
  link: Locator;
  row: Locator;
  departureTop: number;
  keyboard: boolean;
};
export async function expectReturnToRow(
  page: Page,
  { url, source, destination, link, row, departureTop, keyboard }: RowVisit,
) {
  for (let visit = 0; visit < 2; visit++) {
    await page.goBack();
    await expect(page).toHaveURL(url);
    await expect(source).toBeVisible();
    await expect(link).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        row.evaluate(
          (element, top) => Math.abs(element.getBoundingClientRect().top - top),
          departureTop,
        ),
      )
      .toBeLessThan(3);
    if (keyboard && visit === 0) await expect(link).toBeFocused();
    if (visit === 0) {
      await page.goForward();
      await expect(destination).toBeVisible();
    }
  }
}
