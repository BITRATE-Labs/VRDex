import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
const screenshotDir = path.join(process.cwd(), "playwright-artifacts", "screenshots");

export function fullPageSnapshotOptions() {
  return {
    animations: "disabled",
    caret: "hide",
    fullPage: true,
    maxDiffPixelRatio: 0.002,
    scale: "css",
    threshold: 0.2,
  } as const;
}

/**
 * Normalizes a page for screenshot capture: pinned theme, frozen clock, no
 * animations, transitions, caret, or Next.js dev overlay.
 *
 * `freezeClock` is separable because a signed-in Clerk page cannot take it.
 * Clerk's client SDK decides token freshness from `Date.now()`, so a page that
 * reports 2025-01-01 while holding a token minted today is making refresh
 * decisions against a clock nearly two years out. Convex validates `exp` server
 * side against real time regardless, so the two disagree — leave it on for
 * anonymous captures, off for authenticated ones.
 */
export async function prepareVisualPage(page: Page, options?: { freezeClock?: boolean }) {
  // Next's dev server can reload an open editor when another route compiles.
  // Hold only local Next HMR sockets, preserving application data connections.
  await page.routeWebSocket(
    (url) =>
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      url.pathname === "/_next/webpack-hmr",
    () => {
      /* Leave the socket open without connecting to the dev server. */
    },
  );
  await page.addInitScript(
    ({ freezeClock }: { freezeClock: boolean }) => {
      const storedTheme = window.localStorage.getItem("vrdex-theme");
      if (storedTheme !== "light" && storedTheme !== "dark") {
        window.localStorage.setItem("vrdex-theme", "light");
      }

      const fixedNow = Date.UTC(2025, 0, 1, 12, 0, 0);
      const NativeDate = Date;

      class FixedDate extends NativeDate {
        constructor();
        constructor(value: string | number | Date);
        constructor(
          year: number,
          monthIndex: number,
          date?: number,
          hours?: number,
          minutes?: number,
          seconds?: number,
          ms?: number,
        );
        constructor(
          ...args:
            | []
            | [string | number | Date]
            | [number, number, number?, number?, number?, number?, number?]
        ) {
          if (args.length === 0) {
            super(fixedNow);
            return;
          }

          super(...(args as [number, number, number?, number?, number?, number?, number?]));
        }

        static now() {
          return fixedNow;
        }
      }

      FixedDate.UTC = NativeDate.UTC;
      FixedDate.parse = NativeDate.parse;

      if (freezeClock) {
        globalThis.Date = FixedDate as DateConstructor;
      }

      const style = document.createElement("style");
      style.setAttribute("data-visual-test", "true");
      style.textContent = `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        transition-property: none !important;
      }
      html {
        scroll-behavior: auto !important;
      }
      body {
        caret-color: transparent !important;
      }
      nextjs-portal,
      [data-next-badge-root],
      [data-nextjs-toast],
      [data-nextjs-dialog-root],
      [data-nextjs-dev-tools-button],
      [aria-label*="Next.js"],
      body > *:has([aria-label*="Next.js"]),
      body > *:has([data-next-badge-root]),
      body > *:has([data-nextjs-dev-tools-button]),
      body > *:has(button[aria-label="Open issues overlay"]),
      body > *:has(button[aria-label="Collapse issues badge"]) {
        display: none !important;
      }
    `;
      const installVisualStyle = () => {
        if (!document.head || document.querySelector("[data-visual-test]")) {
          return;
        }

        document.head.appendChild(style);
      };

      installVisualStyle();
      document.addEventListener("DOMContentLoaded", installVisualStyle, { once: true });

      const isDevOverlay = (element: Element) => {
        const box = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        const isBottomLeftDevBadge =
          (style.position === "fixed" ||
            style.position === "sticky" ||
            element.tagName === "IFRAME") &&
          box.left < 80 &&
          window.innerHeight - box.bottom < 80 &&
          box.width <= 96 &&
          box.height <= 96;
        const isSmallBottomLeftOverlay =
          box.left < 96 &&
          box.top > window.innerHeight - 140 &&
          box.width <= 160 &&
          box.height <= 160;
        return isBottomLeftDevBadge || isSmallBottomLeftOverlay;
      };
      const removeDevIndicators = () => {
        const directSelectors = [
          "nextjs-portal",
          "[data-next-badge-root]",
          "[data-nextjs-dev-tools-button]",
          'iframe[title*="Next"]',
          'iframe[src*="next"]',
          '[aria-label*="Next.js"]',
        ];

        for (const selector of directSelectors) {
          for (const element of document.querySelectorAll(selector)) {
            element.remove();
          }
        }

        if (!document.body) {
          return;
        }

        for (const element of Array.from(document.body.children)) {
          if (isDevOverlay(element)) element.remove();
        }
      };

      removeDevIndicators();
      new MutationObserver(removeDevIndicators).observe(document, {
        childList: true,
        subtree: true,
      });
      window.setInterval(removeDevIndicators, 250);
    },
    { freezeClock: options?.freezeClock ?? true },
  );

  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
}

export async function waitForVisualReady(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  if (
    new URL(page.url()).pathname === "/" &&
    (await page.locator("[data-home-schedule]").count())
  ) {
    await expect(page.getByLabel("Schedule data state")).toHaveAttribute(
      "data-state",
      /^(ready|error)$/,
      { timeout: 20000 },
    );
  }
  await page.evaluate(async () => {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
  });
}

export async function captureRouteScreenshot(
  page: Page,
  testInfo: TestInfo,
  name: string,
  // Painted over before the capture. Signed-in surfaces render a per-run
  // identity — the disposable account's email carries a `Date.now()` suffix — so
  // without this every screenshot differs from the last even when the UI has not
  // changed. That is noise in manual review and it makes the capture unusable as
  // a committed baseline, which is where these are meant to end up.
  options?: { mask?: Locator[] },
) {
  await waitForVisualReady(page);
  await page.evaluate(() => window.scrollTo(0, 0));

  const projectPrefix = testInfo.project.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  const fileName = `${projectPrefix}-${name}.png`;
  const screenshotPath = path.join(screenshotDir, fileName);

  if (process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS === "false") return;

  mkdirSync(screenshotDir, { recursive: true });
  await page.screenshot({ path: screenshotPath, fullPage: true, mask: options?.mask });
  await testInfo.attach(fileName, { path: screenshotPath, contentType: "image/png" });
}
