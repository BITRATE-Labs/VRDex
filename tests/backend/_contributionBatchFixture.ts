import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { internal } from "../../convex/_generated/api";
import { contributionClient } from "./_contributionFixture";
import {
  schema,
  modules as baseModules,
  seed,
  NOW,
} from "./_mediaReviewFixture";

process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "true";
const modules = {
  ...baseModules,
  "../../convex/contributionOperations.ts": () =>
    import("../../convex/contributionOperations"),
  "../../convex/contributionUploads.ts": () =>
    import("../../convex/contributionUploads"),
  "../../convex/contributionBatches.ts": () =>
    import("../../convex/contributionBatches"),
};
process.env.VRDEX_CONTRIBUTION_BATCHES_ENABLED = "true";
export async function fixture(bytesRead?: number) {
  const t = convexTest({ schema, modules, transactionLimits: bytesRead === undefined ? false : { bytesRead } });
  const s = await seed(t);
  const client = contributionClient({
    userId: s.contributorUserId,
    clientId: "client",
    tokenId: "batch-token",
    scopes: ["mcp:write", "mcp:read", "profile:contribute", "assets:contribute"],
    lifetimeMs: 3_600_000,
  });
  const authority = client.verifiedAuthority();
  const tokenId = await t.run(({ db }) => client.insertToken(db));
  const batch = await t.mutation(internal.contributionBatches.create, {
    ...authority,
    input: { idempotencyKey: "batch", label: "Collection" },
  });
  const item = {
    kind: "profile_links" as const,
    itemKey: "links",
    source: {
      description: "Public artist website",
      publication: "public_allowed" as const,
    },
    profileId: s.profileId,
    expectedUpdatedAt: NOW,
    links: [{ type: "website", url: "https://example.test/new" }],
  };
  return { t, s, authority, batch, item, tokenId };
}

type BatchFixture = Awaited<ReturnType<typeof fixture>>;

export function profileImageItem(f: BatchFixture, transport: "url" | "local") {
  return {
    kind: "media",
    itemKey: "image",
    source: f.item.source,
    profileId: f.s.profileId,
    expectedUpdatedAt: NOW,
    placement: "profile_image",
    transport,
    ...(transport === "url" ? { sourceUrl: "https://example.test/image.png" } : {}),
    credit: "Artist",
    contentType: "image/png",
    byteLength: 512,
    sha256: "a".repeat(64),
  } as const;
}

export async function assertNoContributionWrites(f: BatchFixture) {
  assert.equal(
    (await f.t.run((ctx) => ctx.db.query("profiles").collect())).length,
    1,
  );
  assert.equal(
    (await f.t.run((ctx) => ctx.db.query("contributionItemAttempts").collect()))
      .length,
    0,
  );
}

export async function archiveBatch(f: BatchFixture) {
  await f.t.mutation(internal.contributionBatches.archive, {
    ...f.authority,
    batchId: f.batch.batchId,
  });
}

export async function expireBatchForCleanup(f: BatchFixture) {
  await archiveBatch(f);
  await f.t.run((ctx) =>
    ctx.db.patch(f.batch.batchId, { payloadCleanupAfter: Date.now() - 1 }),
  );
}
