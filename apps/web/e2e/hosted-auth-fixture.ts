import { test } from "@playwright/test";

import type { clerkTestAuthAvailability } from "./clerk-auth";

export function skipDisabledAuthHelpers() {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) &&
      process.env.VRDEX_ENABLE_E2E_AUTH_HELPERS !== "true",
    "Hosted auth E2E helpers are not enabled for this target.",
  );
}

export function skipUnavailableTestAuth(
  clerkTestAuth: ReturnType<typeof clerkTestAuthAvailability>,
) {
  test.skip(
    clerkTestAuth.available === false,
    clerkTestAuth.available === false ? clerkTestAuth.reason : "",
  );
  skipDisabledAuthHelpers();
}
