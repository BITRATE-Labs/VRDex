import { expect, type Locator } from "@playwright/test";

export async function expectDecodedImage(image: Locator, timeout = 15_000) {
  await image.scrollIntoViewIfNeeded();
  await expect
    .poll(
      () =>
        image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0),
      { timeout },
    )
    .toBe(true);
}

export async function decodeVisualImages(images: Locator) {
  await images.evaluateAll(async (elements) => {
    await Promise.all(
      elements.map(async (element) => {
        if (element instanceof HTMLImageElement) {
          element.loading = "eager";
          await element.decode();
        }
      }),
    );
  });
}
