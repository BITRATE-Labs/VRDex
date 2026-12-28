import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { AdmissionSchema, RELAY_POLICY } from "../../packages/media-relay/src";

import { playbackArtwork } from "../../apps/web/src/lib/playback-metadata";
import { NEUTRAL_NOW_PLAYING_ARTWORK } from "../../apps/web/src/lib/now-playing-artwork-url";
import { fixture, get, preparing, readySource, release, resolve } from "./_mediaRelayAdmissionFixture";

it("admits guests only for a real public source and refuses disabled/zero capacity", async () => {
  const h = await fixture(false);
  assert.equal(AdmissionSchema.parse(await h.play()).kind, "unavailable");
  process.env.MEDIA_RELAY_ENABLED = "true";
  process.env.MEDIA_RELAY_MAX_SOURCES = "0";
  assert.equal(AdmissionSchema.parse(await h.play()).kind, "unavailable");
  process.env.MEDIA_RELAY_MAX_SOURCES = "2";
  assert.equal(
    AdmissionSchema.parse(await h.play({ ...h.context, linkId: "invented" }))
      .kind,
    "unavailable",
  );
  assert.equal(
    AdmissionSchema.parse(await h.play(h.context, "foreign")).kind,
    "unavailable",
  );
  preparing(await h.play());
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, {
      fieldVisibility: { outboundLinks: "private" },
    }),
  );
  assert.equal(AdmissionSchema.parse(await h.play()).kind, "unavailable");
});
it("20 concurrent Play requests share one queued source and retain independent grants", async () => {
  const h = await fixture();
  const results = await Promise.all(Array.from({ length: 20 }, () => h.play()));
  assert.equal(new Set(results.map((raw) => preparing(raw).grantId)).size, 20);
  const rows = await h.t.run((ctx) =>
    ctx.db.query("mediaRelaySources").collect(),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.state, "queued");
  const grants = await h.t.run((ctx) =>
    ctx.db.query("mediaRelayGrants").collect(),
  );
  assert.equal(grants.length, 20);
  assert.ok(
    grants.every(
      (row) =>
        row.grantId !== row._id &&
        row.expiresAt - row.issuedAt === RELAY_POLICY.grantLifetimeMs,
    ),
  );
});
it("event removal revokes only its grant; metadata edits preserve source and grant", async () => {
  const h = await fixture();
  const profile = preparing(await h.play());
  const event = preparing(await h.play(h.eventContext));
  assert.notEqual(profile.grantId, event.grantId);
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, { displayName: "New DJ", updatedAt: 9000 }),
  );
  const valid = await h.t.query(resolve, {
    grantId: profile.grantId,
    now: Date.now(),
  });
  assert.equal(valid.kind, "valid");
  assert.equal(valid.metadata.displayName, "New DJ");
  const neutral = await h.t.query(resolve, { grantId: event.grantId, now: Date.now() });
  assert.equal(neutral.kind, "valid");
  assert.deepEqual(neutral.metadata, { displayName: "Show", artworkAssetId: null, artworkRevision: null });
  await h.t.run((ctx) => ctx.db.patch(h.eventId, { mediaLinks: [] }));
  assert.equal(
    (await h.t.query(resolve, { grantId: event.grantId, now: Date.now() }))
      .kind,
    "denied",
  );
  assert.equal(
    (await h.t.query(resolve, { grantId: profile.grantId, now: Date.now() }))
      .kind,
    "valid",
  );
  assert.equal(
    (await h.t.run((ctx) => ctx.db.query("mediaRelaySources").collect()))
      .length,
    1,
  );
});
it("existing event grants survive calendar end but new starts and cancellation are denied", async () => {
  const h = await fixture();
  const grant = preparing(await h.play(h.eventContext));
  await h.t.run((ctx) => ctx.db.patch(h.eventId, { endAt: Date.now() - 1 }));
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "valid",
  );
  assert.equal(
    AdmissionSchema.parse(await h.play(h.eventContext)).kind,
    "unavailable",
  );
  await h.t.run((ctx) => ctx.db.patch(h.eventId, { eventStatus: "cancelled" }));
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "denied",
  );
});
it("grants expire at the exact boundary and release is idempotent", async () => {
  const h = await fixture();
  const grant = preparing(await h.play());
  const valid = await h.t.query(resolve, {
    grantId: grant.grantId,
    now: Date.now(),
  });
  assert.equal(valid.kind, "valid");
  assert.equal(
    (
      await h.t.query(resolve, {
        grantId: grant.grantId,
        now: valid.grant.expiresAt - 1,
      })
    ).kind,
    "valid",
  );
  assert.equal(
    (
      await h.t.query(resolve, {
        grantId: grant.grantId,
        now: valid.grant.expiresAt,
      })
    ).kind,
    "denied",
  );
  await h.t.mutation(release, { grantId: grant.grantId });
  await h.t.mutation(release, { grantId: grant.grantId });
  assert.equal(
    AdmissionSchema.parse(await h.t.query(get, { grantId: grant.grantId }))
      .kind,
    "unavailable",
  );
});
it("bounded admission limits grants and new sources transactionally", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_ADMISSIONS_PER_MINUTE = "1";
  preparing(await h.play());
  assert.equal(AdmissionSchema.parse(await h.play()).kind, "capacityLimited");
});
it("lineup slot authority follows the public performer and explicit selected stream", async () => {
  const h = await fixture();
  const slotId = await h.t.run(async (ctx) => {
    await ctx.db.patch(h.eventId, { watchMode: "performer_sequence" });
    return ctx.db.insert("eventSlots", {
      eventId: h.eventId,
      personProfileId: h.profileId,
      selectedStreamId: "Alpha",
      position: 0,
      startAt: Date.now() - 1000,
      displayLabel: "DJ",
      roleLabel: "DJ",
      sourceType: "manual",
      sourceLabel: "test",
      confidence: 1,
      reviewState: "confirmed",
      updatedAt: 1,
    });
  });
  const context = { ...h.eventContext, selectedSourceId: slotId };
  const grant = preparing(await h.play(context));
  assert.equal(
    AdmissionSchema.parse(
      await h.play({ ...context, selectedSourceId: "invented" }),
    ).kind,
    "unavailable",
  );
  assert.equal(
    AdmissionSchema.parse(await h.play(context, "foreign")).kind,
    "unavailable",
  );
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, {
      fieldVisibility: { outboundLinks: "unlisted" },
    }),
  );
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "denied",
  );
  assert.equal(
    AdmissionSchema.parse(await h.play(context)).kind,
    "unavailable",
  );
});
it("ready returns both capability URLs and release never stops another context", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_PLAYBACK_ORIGIN = "https://relay.example";
  const profile = preparing(await h.play());
  const event = preparing(await h.play(h.eventContext));
  await h.t.run(async (ctx) => {
    const row = await ctx.db.query("mediaRelaySources").first();
    assert.ok(row);
    await ctx.db.patch(row._id, readySource(row.streamKey));
  });
  const ready = AdmissionSchema.parse(
    await h.t.query(get, { grantId: profile.grantId }),
  );
  assert.equal(ready.kind, "ready");
  if (ready.kind !== "ready") throw Error("expected ready");
  assert.deepEqual(ready.grant.renditions, ["video", "audio"]);
  assert.equal(
    ready.videoPlaylist,
    `https://relay.example/p/${profile.grantId}/video/index.m3u8`,
  );
  assert.equal(
    ready.audioPlaylist,
    `https://relay.example/p/${profile.grantId}/audio/index.m3u8`,
  );
  await h.t.mutation(release, { grantId: profile.grantId });
  assert.equal(
    AdmissionSchema.parse(await h.t.query(get, { grantId: event.grantId }))
      .kind,
    "ready",
  );
  delete process.env.MEDIA_RELAY_PLAYBACK_ORIGIN;
});
it("public artwork metadata refreshes without revoking or rewriting original assets", async () => {
  const h = await fixture();
  const grant = preparing(await h.play());
  const assetId = await h.t.run(async (ctx) => {
    const assetId = await ctx.db.insert("profileAssets", {
      profileId: h.profileId,
      storageKey: "original.png",
      sourceStorageKey: "untouched.png",
      mimeType: "image/png",
      byteSize: 128,
      visibility: "public",
      source: "owner_authored",
      uploadedBy: {
        tokenIdentifier: "test:owner",
        issuer: "test",
        subject: "owner",
      },
      uploadedAt: 1,
      state: "active",
      updatedAt: 2,
    });
    await ctx.db.insert("profileAssetPlacements", {
      profileId: h.profileId,
      assetId,
      placement: "profile_image",
      position: 0,
      state: "active",
      updatedAt: 2,
    });
    return assetId;
  });
  const before = await h.t.run((ctx) => ctx.db.get(assetId));
  const resolved = await h.t.query(resolve, {
    grantId: grant.grantId,
    now: Date.now(),
  });
  assert.equal(resolved.kind, "valid");
  assert.equal(resolved.metadata.artworkAssetId, assetId);
  assert.equal(resolved.metadata.artworkRevision, "2");
  assert.deepEqual(await h.t.run((ctx) => ctx.db.get(assetId)), before);
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, {
      fieldVisibility: { avatarImageUrl: "private" },
    }),
  );
  const hidden = await h.t.query(resolve, {
    grantId: grant.grantId,
    now: Date.now(),
  });
  assert.equal(hidden.kind, "valid");
  assert.equal(hidden.metadata.artworkAssetId, null);
});
it("source capacity is bounded while an existing shared source remains available", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_MAX_SOURCES = "1";
  preparing(await h.play());
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, {
      outboundLinks: [
        {
          type: "vrcdn",
          url: "vrcdn:Alpha",
          label: "Live",
          source: "owner_authored",
        },
        {
          type: "vrcdn",
          url: "vrcdn:Beta",
          label: "Live 2",
          source: "owner_authored",
        },
      ],
    }),
  );
  assert.equal(
    AdmissionSchema.parse(
      await h.play({ ...h.context, linkId: "Beta" }, "Beta"),
    ).kind,
    "capacityLimited",
  );
  preparing(await h.play());
  const rows = await h.t.run((ctx) =>
    ctx.db.query("mediaRelaySources").collect(),
  );
  assert.equal(rows.length, 1);
});
it("future and date-only events cannot start playback, and unpublished profiles revoke grants", async () => {
  const h = await fixture();
  const grant = preparing(await h.play());
  await h.t.run((ctx) =>
    ctx.db.patch(h.eventId, {
      startAt: Date.now() + 60000,
      endAt: Date.now() + 120000,
    }),
  );
  assert.equal(
    AdmissionSchema.parse(await h.play(h.eventContext)).kind,
    "unavailable",
  );
  await h.t.run((ctx) =>
    ctx.db.patch(h.eventId, {
      scheduleKind: "date_only",
      eventDate: "2026-10-28",
    }),
  );
  assert.equal(
    AdmissionSchema.parse(await h.play(h.eventContext)).kind,
    "unavailable",
  );
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, { publicationState: "draft_private" }),
  );
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "denied",
  );
});
it("release returns grant capacity while keeping admission rate history", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_MAX_GRANTS = "1";
  const grant = preparing(await h.play());
  assert.equal(AdmissionSchema.parse(await h.play()).kind, "capacityLimited");
  await h.t.mutation(release, { grantId: grant.grantId });
  preparing(await h.play());
});
it("restored public source can revalidate an unexpired grant while explicit release stays latched", async () => {
  const h = await fixture();
  const grant = preparing(await h.play());
  const original = await h.t.run((ctx) => ctx.db.get(h.profileId));
  assert.ok(original);
  await h.t.run((ctx) => ctx.db.patch(h.profileId, { outboundLinks: [] }));
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "denied",
  );
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, { outboundLinks: original.outboundLinks }),
  );
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "valid",
  );
  await h.t.mutation(release, { grantId: grant.grantId });
  await h.t.run((ctx) => ctx.db.patch(h.profileId, { outboundLinks: [] }));
  await h.t.run((ctx) =>
    ctx.db.patch(h.profileId, { outboundLinks: original.outboundLinks }),
  );
  assert.equal(
    (await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() }))
      .kind,
    "denied",
  );
});
it('persisted operator disable denies new Play and existing gateway grants while environment stays enabled',async()=>{
 const h=await fixture();await h.play();
 const grant=await h.t.run(ctx=>ctx.db.query('mediaRelayGrants').first());assert.ok(grant);
 await h.t.run(async ctx=>{const state=await ctx.db.query('mediaRelayOperations').first();assert.ok(state);await ctx.db.patch(state._id,{enabled:false});});
 assert.equal(AdmissionSchema.parse(await h.play()).kind,'unavailable');
 const result=await h.t.query(resolve,{grantId:grant.grantId,now:Date.now()});
 assert.equal(result.kind,'denied');
});

it("premature ready, undersized sibling, expired lease and old epoch cannot expose playable admission", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_PLAYBACK_ORIGIN = "https://relay.example";
  process.env.MEDIA_RELAY_GATEWAY_TOKEN = "gateway-only-token";
  process.env.MEDIA_RELAY_WORKER_TOKEN = "worker-only-token";
  const grantId = preparing(await h.play()).grantId;
  const gateway = makeFunctionReference<"query">("mediaRelayWorker:readGateway");
  const valid = readySource("vrcdn/Alpha/1");
  const variants = [
    {state:"ready" as const},
    {...valid,snapshots:{...valid.snapshots,audio:{...valid.snapshots.audio,segments:valid.snapshots.audio.segments.slice(0,2)}}},
    {...valid,epoch:2},
    {...valid,snapshots:{...valid.snapshots,audio:{...valid.snapshots.audio,epoch:2}}},
    {...valid,snapshots:{...valid.snapshots,audio:{...valid.snapshots.audio,generatedAt:Date.now()-10000}}},
    {...valid,leaseExpiresAt:Date.now()-1},
  ];
  for (const patch of variants) {
    await h.t.run(async ctx=>{const row=await ctx.db.query("mediaRelaySources").first();assert(row);await ctx.db.patch(row._id,patch);});
    assert.equal((await h.t.query(get,{grantId})).kind,"preparing");
    const auth=await h.t.query(gateway,{credential:"gateway-only-token",grantId,rendition:"video"});
    assert(auth.state!=="ready" || auth.snapshot===null);
  }
  await h.t.run(async ctx=>{const row=await ctx.db.query("mediaRelaySources").first();assert(row);await ctx.db.patch(row._id,readySource(row.streamKey));});
  assert.equal((await h.t.query(get,{grantId})).kind,"ready");
});
for (const variant of ["svg", "surface-mismatch", "oversize", "raster"] as const) it(`artwork metadata uses neutral fallback for ${variant} unless the selected route can render it`, async () => {
  const h = await fixture();
  const {slotId,logoId} = await h.t.run(async ctx => {
    await ctx.db.patch(h.eventId,{watchMode:"performer_sequence"});
    const slotId = await ctx.db.insert("eventSlots",{eventId:h.eventId,personProfileId:h.profileId,selectedStreamId:"Alpha",position:0,startAt:Date.now()-1000,displayLabel:"DJ",roleLabel:"DJ",sourceType:"manual",sourceLabel:"test",confidence:1,reviewState:"confirmed",updatedAt:1});
    const asset = {profileId:h.profileId,storageKey:"unchanged",mimeType:variant === "svg" ? "image/svg+xml" : "image/png",byteSize:variant === "oversize" ? 13*1024*1024 : 128,visibility:"public" as const,source:"owner_authored" as const,uploadedBy:{tokenIdentifier:"test:owner",issuer:"test",subject:"owner"},uploadedAt:1,state:"active" as const,updatedAt:2};
    const logoId = await ctx.db.insert("profileAssets",asset);
    await ctx.db.insert("profileAssetPlacements",{profileId:h.profileId,assetId:logoId,placement:"primary_logo",position:0,state:"active",updatedAt:2});
    if (variant === "surface-mismatch") {
      const avatar = await ctx.db.insert("profileAssets",{...asset,storageKey:"avatar"});
      await ctx.db.insert("profileAssetPlacements",{profileId:h.profileId,assetId:avatar,placement:"profile_image",position:0,state:"active",updatedAt:2});
      await ctx.db.patch(h.profileId,{fieldVisibility:{avatarImageUrl:"unlisted"}});
    }
    return {slotId,logoId};
  });
  const grant = preparing(await h.play({...h.eventContext,selectedSourceId:slotId}));
  const result = await h.t.query(resolve,{grantId:grant.grantId,now:Date.now()});
  assert.equal(result.kind,"valid");
  assert.equal(result.metadata.artworkAssetId,variant === "raster" ? logoId : null);
  const url = playbackArtwork({status:"playing",mode:"audio",volume:1,muted:false,metadata:result.metadata,request:{kind:"vrcdn",profileId:h.profileId,profileSlug:"dj",sourceId:"Alpha",src:"vrcdn:Alpha",transport:"mpegts",href:"/people/dj",title:"DJ"}});
  if (variant === "raster") assert.match(url!,/brand=wordmark-v1-512/);
  else assert.equal(url,NEUTRAL_NOW_PLAYING_ARTWORK);
});


it("deployment operator lookup is exact, verified, unique and denies browser identity", async () => {
  const h = await fixture();
  const lookup = makeFunctionReference<"query">("mediaRelayOperations:nativeTrialOperator");
  const email = "operator@example.invalid";
  const id = await h.t.run(ctx => ctx.db.insert("users",{ clerkUserId:"operator", email }));
  assert.equal(await h.t.query(lookup,{email}),null);
  await h.t.run(ctx=>ctx.db.patch(id,{emailVerificationTime:Date.now()}));
  assert.equal(await h.t.query(lookup,{email}),id);
  await assert.rejects(h.t.withIdentity({subject:"operator"}).query(lookup,{email}));
  assert.equal(await h.t.query(lookup,{email:"other@example.invalid"}),null);
  await h.t.run(ctx=>ctx.db.insert("users",{clerkUserId:"duplicate",email,emailVerificationTime:Date.now()}));
  assert.equal(await h.t.query(lookup,{email}),null);
});

it("only exact canonical provider MP4 links are admitted as live relay sources", async () => {
  const h = await fixture();
  await h.t.run(ctx=>ctx.db.patch(h.profileId,{outboundLinks:[{type:"vrcdn",url:"https://stream.vrcdn.live/live/Alpha.live.mp4",label:"Live",source:"owner_authored"}]}));
  preparing(await h.play());
  await h.t.run(ctx=>ctx.db.patch(h.profileId,{outboundLinks:[{type:"vrcdn",url:"https://stream.vrcdn.live/recordings/Alpha.mp4",label:"Live",source:"owner_authored"}]}));
  assert.equal(AdmissionSchema.parse(await h.play()).kind,"unavailable");
});
