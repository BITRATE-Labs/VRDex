import { beforeEach } from "node:test";

export const DAY = 86_400_000;
export const evidence = (fieldPath: string, assessment: "explicit" | "inferred" = "explicit") => ({ fieldPath, origin: "text" as const, excerpt: null, assessment });

export function setupHeldIntake() {
  process.env.CLERK_JWT_ISSUER_DOMAIN = "test";
  process.env.EVENT_DATE_ONLY_ENABLED = "true";
  process.env.VRDEX_EVENT_CONNECTORS_ENABLED = "true";
  beforeEach(test => test.mock.timers.enable({ apis: ["setTimeout"] }));
}
