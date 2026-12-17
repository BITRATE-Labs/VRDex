import { convexTest } from "convex-test";

import { schema } from "./_convexTestSchema";

const profileModules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/profiles.ts": () => import("../../convex/profiles"),
};

export function createProfileTest() {
  return convexTest({ schema, modules: { ...profileModules } });
}

export function createProfileAssetTest() {
  return convexTest({
    schema,
    modules: {
      ...profileModules,
      "../../convex/profileAssets.ts": () => import("../../convex/profileAssets"),
    },
  });
}
