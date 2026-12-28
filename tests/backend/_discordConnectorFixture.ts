import { afterEach, beforeEach } from "node:test";
import type { TestConvex } from "convex-test";
import type { schema } from "./_convexTestSchema";
import type { DatabaseWriter } from "../../convex/_generated/server";

export type ConnectorTest = TestConvex<typeof schema>;

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const GUILD = "876543210987654321";
export const LIVE = "111111111111111111";
export const ISSUER = "https://test.clerk.accounts.dev";
// The connector's authority user, granted manage_integrations as community staff.
export const staff = { subject: "staff", issuer: ISSUER, tokenIdentifier: `${ISSUER}|staff` };

export function installDiscordConnectorEnvironment(flags: Record<string, string>) {
  const env = {
    VRDEX_EVENT_CONNECTORS_ENABLED: "true",
    ...flags,
    DISCORD_BOT_TOKEN: "test-bot-token",
    SITE_URL: "https://vrdex.test",
    CLERK_JWT_ISSUER_DOMAIN: ISSUER,
  };
  beforeEach((test) => {
    if (!("mock" in test)) throw new Error("Expected a Discord test context");
    test.mock.timers.enable({ apis: ["setTimeout"] });
    Object.assign(process.env, env);
  });
  afterEach(() => {
    for (const key of Object.keys(env)) delete process.env[key];
  });
}

export async function seedDiscordAuthority(db: DatabaseWriter, now: number) {
  const userId = await db.insert("users", { clerkUserId: staff.subject });
  const communityProfileId = await db.insert("profiles", {
    slug: "afterglow-social",
    displayName: "Afterglow Social",
    sortName: "afterglow social",
    profileType: "community",
    community: { categoryTags: [] },
    aliases: [],
    tags: [],
    claimState: "unclaimed",
    creationSource: "self",
    publicationState: "published",
    publicSurfacingState: "public",
    updatedAt: 1,
  });
  await db.insert("communityAuthorities", {
    communityProfileId,
    subjectTokenIdentifier: staff.tokenIdentifier,
    subject: staff,
    capabilities: ["manage_integrations"],
    state: "active",
    grantedAt: now,
    updatedAt: now,
  });
  return { userId, communityProfileId };
}
