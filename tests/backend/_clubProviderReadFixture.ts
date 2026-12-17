import { convexTest } from "convex-test";
import { schema } from "./_convexTestSchema";
import { makeFunctionReference } from "convex/server";
import { seedConnectedClub } from "./_connectedClubFixture";

const modules = {
  "../../convex/adminMode.ts": () => import("../../convex/adminMode"),
  "../../convex/clubAnalytics.ts": () => import("../../convex/clubAnalytics"),
  "../../convex/clubProviderReads.ts": () =>
    import("../../convex/clubProviderReads"),
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
};
export const ref = (name: string) =>
  makeFunctionReference<any>(`clubProviderReads:${name}`);

export function setup() {
  process.env.CLERK_JWT_ISSUER_DOMAIN = "https://test.clerk.accounts.dev";
  const t = convexTest({ schema, modules });
  return seedConnectedClub(t, {
    enabledFeatures: ["membership_management", "posts"],
  });
}
