import type { Page } from "@playwright/test";
import path from "node:path";

export async function captureClubStoryByDevice(page: Page, isMobile: boolean, name: string) {
  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS !== "false") {
    const fileName = `${name}-${isMobile ? "mobile" : "desktop"}.png`;
    await page.screenshot({
      path: path.resolve(process.cwd(), "../../.cache/artifacts", fileName),
      fullPage: true,
    });
  }
}
