export function e2eBrowserToken() {
  const token =
    process.env.VRDEX_E2E_BROWSER_TOKEN ??
    (process.env.PLAYWRIGHT_BASE_URL ? undefined : "local-playwright-token");

  if (!token) {
    throw new Error("VRDEX_E2E_BROWSER_TOKEN must be set for hosted Playwright data-flow runs.");
  }

  return token;
}
export function e2eRunId(
  testInfo: { project: { name: string }; workerIndex: number; repeatEachIndex: number },
  defaultPrefix: "playwright" | "playwright-developer" | "playwright-auth",
) {
  const prefix = process.env.VRDEX_E2E_RUN_ID ?? defaultPrefix;

  return `${prefix}-${testInfo.project.name}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}-${Date.now()}`
    .replace(/[^a-z0-9]+/gi, "-")
    .toLowerCase()
    .slice(0, 120);
}
