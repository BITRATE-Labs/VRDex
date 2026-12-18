import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { schema } from "./_convexTestSchema";
import { AdmissionSchema } from "../../packages/media-relay/src";

const modules = {
  "../../convex/mediaRelayOperations.ts": () => import("../../convex/mediaRelayOperations"),
  "../../convex/mediaRelayWorker.ts": () =>
    import("../../convex/mediaRelayWorker"),
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/mediaRelayPlayback.ts": () =>
    import("../../convex/mediaRelayPlayback"),
};
export const open = makeFunctionReference<"mutation">(
  "mediaRelayPlayback:openPlayback",
);
export const get = makeFunctionReference<"query">("mediaRelayPlayback:getPlayback");
export const release = makeFunctionReference<"mutation">(
  "mediaRelayPlayback:releasePlayback",
);
export const resolve = makeFunctionReference<"query">(
  "mediaRelayPlayback:resolveGrant",
);
export function readySource(streamKey: string, epoch = 1) {
  const now = Date.now();
  const snapshot = (rendition: "video" | "audio") => ({streamKey,epoch,rendition,targetDurationSeconds:2,sequence:0,discontinuitySequence:0,generatedAt:now,segments:[0,1,2].map(sequence=>({sequence,objectKey:`${streamKey}/epochs/${epoch}/attempt-1-fixture/${rendition}-${sequence}.ts`,durationSeconds:2,programDateTime:now+sequence*2000,discontinuity:false}))});
  return {state:"ready" as const,epoch,leaseExpiresAt:now+30000,snapshots:{video:snapshot("video"),audio:snapshot("audio")}};
}
export async function fixture(enabled = true) {
  process.env.MEDIA_RELAY_ENABLED = String(enabled);
  process.env.MEDIA_RELAY_MAX_SOURCES = "2";
  process.env.MEDIA_RELAY_MAX_GRANTS = "100";
  process.env.MEDIA_RELAY_ADMISSIONS_PER_MINUTE = "100";
  const t = convexTest({ schema, modules });
  await t.run(ctx => ctx.db.insert("mediaRelayOperations", {key:"global", enabled:true, drainingWorkers:[], updatedAt:Date.now()}));
  const ids = await t.run(async (ctx) => {
    const profileId = await ctx.db.insert("profiles", {
      slug: "dj",
      displayName: "DJ",
      sortName: "dj",
      aliases: [],
      tags: [],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "community",
      updatedAt: 1,
      profileType: "person",
      person: { roleTags: [] },
      outboundLinks: [
        {
          type: "vrcdn",
          url: "vrcdn:Alpha",
          label: "Live",
          source: "owner_authored",
        },
      ],
    });
    const eventId = await ctx.db.insert("events", {
      slug: "show",
      title: "Show",
      sortTitle: "show",
      startAt: Date.now() - 1000,
      endAt: Date.now() + 60000,
      watchSurfaceEnabled: true,
      watchMode: "event_stream",
      mediaLinks: [
        {
          type: "vrcdn",
          label: "Live",
          url: "vrcdn:Alpha",
          presentation: "open",
        },
      ],
      sourceType: "manual",
      sourceLabel: "test",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: 1,
    });
    return { profileId, eventId };
  });
  const context = {
    kind: "profile",
    profileId: ids.profileId,
    linkId: "Alpha",
  };
  const eventContext = {
    kind: "event",
    eventId: ids.eventId,
    selectedSourceId: "Alpha",
  };
  const play = (contextOverride = context, streamId = "Alpha") =>
    t.mutation(open, {
      context: contextOverride,
      streamId,
      preferredMode: "audio",
    });
  return { t, ...ids, context, eventContext, play };
}
export function preparing(raw: unknown) {
  const value = AdmissionSchema.parse(raw);
  assert.equal(value.kind, "preparing", JSON.stringify(value));
  if (value.kind !== "preparing") throw Error("expected preparing");
  return value;
}
