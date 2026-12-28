import { expect, test } from "@playwright/test";

import { componentStories, gotoComponentStory, prepareStorybookVisualPage } from "./storybook-components";
import { fullPageSnapshotOptions } from "./visual-page";

test.beforeEach(async ({ page }) => {
  await prepareStorybookVisualPage(page);
});

for (const story of componentStories) {
  test(`${story.name} @storybook-snapshot`, async ({ page }) => {
    await gotoComponentStory(page, story.id);
    await expect(page).toHaveScreenshot(
      `storybook-${story.name}.png`,
      fullPageSnapshotOptions(),
    );
  });
}
