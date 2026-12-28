import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { AdmissionSchema, PlaybackRebindSchema } from "../../packages/media-relay/src";
import { fixture, get, open, preparing, readySource, release, resolve } from "./_mediaRelayAdmissionFixture";

const rebind = makeFunctionReference<"mutation">("mediaRelayPlayback:rebindPlayback");
async function sequenceFixture(automatic = false) {
  const h = await fixture();
  const slots = await h.t.run(async ctx => {
    await ctx.db.patch(h.eventId, automatic ? { watchMode: "event_stream", watchSurfaceEnabled: false, mediaLinks: [] } : { watchMode: "performer_sequence" });
    await ctx.db.patch(h.profileId, { outboundLinks: ["Alpha", "Beta"].map(id => ({ type: "vrcdn", url: `vrcdn:${id}`, label: "Live", source: "owner_authored" })) });
    const slot = (position: number, selectedStreamId: string) => ctx.db.insert("eventSlots", { eventId: h.eventId, personProfileId: h.profileId, selectedStreamId, position, startAt: Date.now() - 10000 + position * 20000, displayLabel: "DJ", roleLabel: "DJ", sourceType: "manual", sourceLabel: "test", confidence: 1, reviewState: "confirmed", updatedAt: 1 });
    return { a: await slot(0, "Alpha"), b: await slot(1, "Beta"), same: await slot(2, "Alpha") };
  });
  const context = (selectedSourceId: string) => ({ ...h.eventContext, selectedSourceId });
  const first = preparing(await h.t.mutation(open, { context: context(slots.a), streamId: "Alpha", preferredMode: "audio" }));
  const end = () => h.t.run(ctx => ctx.db.patch(h.eventId, { endAt: Date.now() - 1 }));
  const openNext = (proof = first.grantId, eventId = h.eventId, selectedSourceId = slots.b, streamId = "Beta") => h.t.mutation(open, { context: { kind: "event", eventId, selectedSourceId }, streamId, preferredMode: "audio", continuationGrantId: proof });
  return { ...h, slots, context, first, end, openNext };
}
it("automatic community event grants use the current slot and retain public-source revocation without staff enablement", async () => {
  const h = await fixture();
  const now = Date.now();
  const ids = await h.t.run(async ctx => {
    await ctx.db.patch(h.eventId, { watchSurfaceEnabled: false, watchMode: "event_stream", mediaLinks: [], endAt: now + 120000 });
    const make = (position: number, startAt: number) => ctx.db.insert("eventSlots", {
      eventId: h.eventId, personProfileId: h.profileId, selectedStreamId: "Alpha", position, startAt,
      displayLabel: "DJ", roleLabel: "DJ", sourceType: "manual", sourceLabel: "test", confidence: 1, reviewState: "confirmed", updatedAt: now });
    return { current: await make(0, now - 10000), future: await make(1, now + 60000) };
  });
  const current = { ...h.eventContext, selectedSourceId: ids.current };
  const grant = preparing(await h.play(current));
  assert.equal(AdmissionSchema.parse(await h.play({ ...current, selectedSourceId: ids.future })).kind, "unavailable");
  await h.t.run(ctx => ctx.db.patch(h.profileId, { fieldVisibility: { outboundLinks: "private" } }));
  assert.equal((await h.t.query(resolve, { grantId: grant.grantId, now: Date.now() })).kind, "denied");
});

it("a future slot cannot grant an automatic viewer when the current performer has no stream", async () => {
  const h = await fixture();
  const now = Date.now();
  const future = await h.t.run(async ctx => {
    await ctx.db.patch(h.eventId, { watchSurfaceEnabled: false, mediaLinks: [] });
    const base = { eventId: h.eventId, displayLabel: "DJ", roleLabel: "DJ", sourceType: "manual", sourceLabel: "test", confidence: 1, reviewState: "confirmed" as const, updatedAt: now };
    await ctx.db.insert("eventSlots", { ...base, position: 0, startAt: now - 1000 });
    return ctx.db.insert("eventSlots", { ...base, personProfileId: h.profileId, selectedStreamId: "Alpha", position: 1, startAt: now + 30000 });
  });
  assert.equal(AdmissionSchema.parse(await h.play({ ...h.eventContext, selectedSourceId: future })).kind, "unavailable");
});
it("same-event postwindow continuation admits an independently authorized slot with a distinct bounded grant", async () => {
  const h = await sequenceFixture(); await h.end();
  assert.equal(AdmissionSchema.parse(await h.t.mutation(open, { context: h.context(h.slots.b), streamId: "Beta", preferredMode: "audio" })).kind, "unavailable");
  const next = preparing(await h.openNext()); assert.notEqual(next.grantId, h.first.grantId);
  const rows = await h.t.run(ctx => ctx.db.query("mediaRelayGrants").collect()); assert.equal(rows.length, 2);
  process.env.MEDIA_RELAY_MAX_GRANTS = "2";
  assert.equal(AdmissionSchema.parse(await h.openNext()).kind, "capacityLimited");
});
it("automatic community lineup continuation and same-source identity rebind retain event authority after the fresh-start window", async () => {
  const h = await sequenceFixture(true);
  await h.end();
  preparing(await h.openNext());
  const valid = await h.t.query(resolve, { grantId: h.first.grantId, now: Date.now() });
  assert.equal(valid.kind, "valid");
  assert.equal(PlaybackRebindSchema.parse(await h.t.mutation(rebind, {
    grantId: h.first.grantId, selectedSourceId: h.slots.same, expectedSelectedSourceId: h.slots.a,
    expectedContextRevision: valid.grant.contextRevision })).kind, "rebound");
});
for (const invalid of ["expired", "released", "revoked", "profile", "other-event", "event-stream", "target-revoked"] as const) it(`continuation denies ${invalid} authority`, async () => {
  const h = await sequenceFixture();
  let proof = h.first.grantId;
  if (invalid === "profile") proof = preparing(await h.play()).grantId;
  if (invalid === "expired") await h.t.run(async ctx => { const row = await ctx.db.query("mediaRelayGrants").withIndex("by_grantId", q => q.eq("grantId", proof)).unique(); await ctx.db.patch(row!._id, { expiresAt: Date.now() }); });
  if (invalid === "released") await h.t.mutation(release, { grantId: proof });
  if (invalid === "revoked") await h.t.run(ctx => ctx.db.patch(h.slots.a, { selectedStreamId: "Beta" }));
  if (invalid === "target-revoked") await h.t.run(ctx => ctx.db.patch(h.slots.b, { selectedStreamId: "Alpha" }));
  if (invalid === "event-stream") await h.t.run(ctx => ctx.db.patch(h.eventId, { watchMode: "event_stream" }));
  await h.end();
  const eventId = invalid === "other-event" ? await h.t.run(async ctx => { const e = await ctx.db.get(h.eventId); const { _id, _creationTime, ...fields } = e!; return ctx.db.insert("events", { ...fields, slug: "other" }); }) : h.eventId;
  assert.equal(AdmissionSchema.parse(await h.openNext(proof, eventId)).kind, "unavailable");
});
it("same-stream postwindow identity rebind retains capability, source and URL with CAS", async () => {
  const h = await sequenceFixture(); process.env.MEDIA_RELAY_PLAYBACK_ORIGIN = "https://media.example";
  await h.t.run(async ctx => { const source = await ctx.db.query("mediaRelaySources").withIndex("by_streamKey", q => q.eq("streamKey", "vrcdn/Alpha/1")).unique(); await ctx.db.patch(source!._id, readySource(source!.streamKey)); });
  const before = AdmissionSchema.parse(await h.t.query(get, { grantId: h.first.grantId })); assert.equal(before.kind, "ready"); if (before.kind !== "ready") return;
  await h.end();
  const args = { grantId: before.grant.id, selectedSourceId: h.slots.same, expectedSelectedSourceId: h.slots.a, expectedContextRevision: before.grant.contextRevision };
  const after = PlaybackRebindSchema.parse(await h.t.mutation(rebind, args)); assert.equal(after.kind, "rebound"); if (after.kind !== "rebound") return;
  assert.equal(after.grant.id, before.grant.id); assert.equal(after.grant.issuedAt, before.grant.issuedAt); assert.equal(after.grant.expiresAt, before.grant.expiresAt); const playback = AdmissionSchema.parse(await h.t.query(get, { grantId: after.grant.id })); assert.equal(playback.kind, "ready"); if (playback.kind === "ready") assert.equal(playback.videoPlaylist, before.videoPlaylist);
  assert.deepEqual(after.grant.context, h.context(h.slots.same));
  assert.equal(PlaybackRebindSchema.parse(await h.t.mutation(rebind, { ...args, selectedSourceId: h.slots.a })).kind, "denied", "stale old-context write must fail");
  assert.equal((await h.t.run(ctx => ctx.db.query("mediaRelayGrants").collect())).length, 1);
  assert.equal((await h.t.run(ctx => ctx.db.query("mediaRelaySources").collect())).length, 1);
});
for (const invalid of ["different-stream", "revoked", "released", "expired", "profile", "stale-revision"] as const) it(`identity rebind denies ${invalid}`, async () => {
  const h = await sequenceFixture();
  let grantId = h.first.grantId;
  if (invalid === "profile") grantId = preparing(await h.play()).grantId;
  const row = await h.t.run(ctx => ctx.db.query("mediaRelayGrants").withIndex("by_grantId", q => q.eq("grantId", grantId)).unique());
  if (invalid === "revoked") await h.t.run(ctx => ctx.db.patch(h.slots.a, { selectedStreamId: "Beta" }));
  if (invalid === "released") await h.t.mutation(release, { grantId });
  if (invalid === "expired") await h.t.run(ctx => ctx.db.patch(row!._id, { expiresAt: Date.now() }));
  await h.end();
  assert.equal(PlaybackRebindSchema.parse(await h.t.mutation(rebind, { grantId, selectedSourceId: invalid === "different-stream" ? h.slots.b : h.slots.same, expectedSelectedSourceId: h.slots.a, expectedContextRevision: row!.contextRevision + (invalid === "stale-revision" ? 1 : 0) })).kind, "denied");
});
it("identity-only rebind never asserts source readiness or queues an unavailable source", async () => {
  const h = await sequenceFixture();
  const before = await h.t.run(async ctx => {
    const grant = await ctx.db.query("mediaRelayGrants").withIndex("by_grantId", q => q.eq("grantId", h.first.grantId)).unique();
    const source = await ctx.db.query("mediaRelaySources").withIndex("by_streamKey", q => q.eq("streamKey", "vrcdn/Alpha/1")).unique();
    await ctx.db.patch(source!._id, { state: "unavailable" }); return { grant, sourceId: source!._id };
  });
  await h.end();
  const rebound = PlaybackRebindSchema.parse(await h.t.mutation(rebind, { grantId: h.first.grantId, selectedSourceId: h.slots.same, expectedSelectedSourceId: h.slots.a, expectedContextRevision: before.grant!.contextRevision }));
  assert.equal(rebound.kind, "rebound");
  assert.equal((await h.t.run(ctx => ctx.db.get(before.sourceId)))?.state, "unavailable");
  assert.equal(AdmissionSchema.parse(await h.t.query(get, { grantId: h.first.grantId })).kind, "unavailable");
});
it("continuation preserves ordinary rolling admission and source-capacity quotas", async () => {
  const h = await sequenceFixture(); await h.end();
  process.env.MEDIA_RELAY_ADMISSIONS_PER_MINUTE = "1";
  assert.equal(AdmissionSchema.parse(await h.openNext()).kind, "capacityLimited");
  process.env.MEDIA_RELAY_ADMISSIONS_PER_MINUTE = "100"; process.env.MEDIA_RELAY_MAX_SOURCES = "1";
  assert.equal(AdmissionSchema.parse(await h.openNext()).kind, "capacityLimited");
  assert.equal((await h.t.run(ctx => ctx.db.query("mediaRelayGrants").collect())).length, 1);
});

it("native manual postwindow selection presents an unreleased real continuation grant before old proof release", async () => {
  const { createNativeLineupAdapter } = await import("../../apps/web/src/lib/native-lineup-adapter");
  const { mock } = await import("node:test");
  const h = await sequenceFixture();
  process.env.MEDIA_RELAY_PLAYBACK_ORIGIN = "https://media.example";
  await h.t.mutation(release, { grantId: h.first.grantId });
  await h.t.run(async ctx => {
    const alpha = await ctx.db.query("mediaRelaySources").withIndex("by_streamKey", q => q.eq("streamKey", "vrcdn/Alpha/1")).unique();
    await ctx.db.patch(alpha!._id, readySource(alpha!.streamKey));
    await ctx.db.insert("mediaRelaySources", { streamKey: "vrcdn/Beta/1", streamId: "Beta", inputFormat: "vrcdn_fmp4", packagingVersion: 1, ...readySource("vrcdn/Beta/1"), createdAt: Date.now(), updatedAt: Date.now() });
  });
  class Media extends EventTarget {
    paused = true; muted = false; hidden = false; volume = 1; src = ""; currentTime = 1; readyState = 3; ended = false;
    canPlayType() { return "probably"; }
    async play() { this.paused = false; }
    pause() { this.paused = true; }
    removeAttribute() { this.src = ""; }
    load() {} remove() {}
  }
  const before = globalThis.document;
  const nodes: Media[] = [], grantIds: string[] = [];
  const releasing: Promise<unknown>[] = [];
  let finish!: () => void, entered!: () => void, admitted!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const targetEntered = new Promise<void>(resolve => { entered = resolve; });
  const targetAdmitted = new Promise<void>(resolve => { admitted = resolve; });
  let proof: string | undefined;
  let adapter: ReturnType<typeof createNativeLineupAdapter> | undefined;
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, createElement() { const node = new Media(); nodes.push(node); return node; } } });
    mock.method(globalThis, "setInterval", () => 1); mock.method(globalThis, "clearInterval", () => {});
    const now = Date.now();
    const stream = (streamId: string) => ({ streamId, pcUrl: `vrcdn:${streamId}`, questUrl: `vrcdn:${streamId}` });
    adapter = createNativeLineupAdapter({ request: { kind: "performer_sequence", eventId: h.eventId, eventSlug: "show", href: "/events/show", title: "Show", startAt: now - 1000, endAt: now + 60000,
      event: { title: "Show", startAt: now - 1000, endAt: now + 60000, slots: [{ key: h.slots.a, startAt: now - 1000, endAt: now + 3600000, stream: stream("Alpha") }, { key: h.slots.b, startAt: now + 3600000, stream: stream("Beta") }] } }, mount: { append() {} } as unknown as HTMLElement, mode: "audio", notify() {}, client: {
      async open(context, streamId, preferredMode, continuationGrantId) {
        const target = context.kind === "event" && context.selectedSourceId === h.slots.b;
        if (target) { proof = continuationGrantId; entered(); await pending; }
        const result = AdmissionSchema.parse(await h.t.mutation(open, { context, streamId, preferredMode, ...(continuationGrantId ? { continuationGrantId } : {}) }));
        if (result.kind === "ready") grantIds.push(result.grant.id);
        if (target) admitted(); return result;
      }, get: grantId => h.t.query(get, { grantId }), refresh: grantId => h.t.mutation(makeFunctionReference<"mutation">("mediaRelayPlayback:refreshPlayback"), { grantId }), restart: grantId => h.t.mutation(makeFunctionReference<"mutation">("mediaRelayPlayback:restartPlayback"), { grantId }),
      release(grantId) { const result = h.t.mutation(release, { grantId }); releasing.push(result); return result; },
    } });
    await adapter.play();
    for (let n = 0; n < 20 && !adapter.media; n++) await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(adapter.media); assert.equal(grantIds.length, 1);
    await h.end(); adapter.manual!(h.slots.b); await targetEntered;
    assert.equal(proof, grantIds[0]); assert.equal(nodes[1].paused, true);
    assert.equal((await h.t.query(resolve, { grantId: proof, now: Date.now() })).kind, "valid");
    finish(); await targetAdmitted;
    for (let n = 0; n < 20 && (!adapter.media || adapter.media.paused); n++) await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(grantIds.length, 2, "real backend admitted the target after calendar end"); assert.notEqual(grantIds[0], grantIds[1]); assert.equal(adapter.media?.paused, false);
    await Promise.all(releasing);
    assert.equal((await h.t.query(resolve, { grantId: grantIds[0], now: Date.now() })).kind, "denied");
    assert.equal((await h.t.query(resolve, { grantId: grantIds[1], now: Date.now() })).kind, "valid");
    adapter.dispose(); await Promise.all(releasing);
    assert.equal((await h.t.query(resolve, { grantId: grantIds[1], now: Date.now() })).kind, "denied");
  } finally { finish?.(); adapter?.dispose(); await Promise.all(releasing); mock.restoreAll(); Object.defineProperty(globalThis, "document", { configurable: true, value: before }); }
});


it("finite native trial uses existing grants only for its signed operator and exact public context", async test => {
  const h = await fixture(false);
  const now = Date.now();
  const operatorUserId = await h.t.run(ctx => ctx.db.insert("users", { clerkUserId: "trial-operator" }));
  const config = { version: 1, trialId: "native-trial", operatorUserId,
    context: h.context, source: { streamKey: "vrcdn/Alpha/1", streamId: "Alpha", inputFormat: "vrcdn_fmp4", packagingVersion: 1 },
    origin: "https://trial.invalid", origins: ["https://app.invalid"], startsAt: now - 1000, expiresAt: now + 899000,
    limits: { upstreamBytes: 1024 ** 3, payloadBytes: 256 * 1024 ** 2, requests: 3000, retainedBytes: 128 * 1024 ** 2 },
    worker: { workerId: "trial-worker", workerEpoch: 1, allocation: { cpuUnits: 1024, memoryMiB: 2048, evidenceId: "native-trial-proof" }, maxSources: 1, draining: false },
  };
  await h.t.run(async ctx => { const operation = await ctx.db.query("mediaRelayOperations").first(); assert.ok(operation); await ctx.db.patch(operation._id, { enabled: false }); });
  process.env.MEDIA_RELAY_TRIAL_CONFIG = JSON.stringify(config);
  process.env.MEDIA_RELAY_WORKERS = JSON.stringify([config.worker]);
  process.env.MEDIA_RELAY_WORKER_TOKEN = "trial-worker-token";
  process.env.MEDIA_RELAY_GATEWAY_TOKEN = "trial-gateway-token";
  const enable = makeFunctionReference<"mutation">("mediaRelayOperations:setNativeTrialEnabled");
  const args = { enabled: true, evidence: { target: "finite-native-trial", trialId: config.trialId,
    evidenceId: config.worker.allocation.evidenceId, measuredAt: now, sourceCap: 1, maximumGrants: 2,
    memoryPeakBytes: 1024 * 1024, retainedPeakBytes: 1024 * 1024, scratchLimitBytes: 512 * 1024 ** 2, scratchHardBoundVerified: true, budgetEnforcementPassed: true, nativeContractPassed: true, cleanupPassed: true, timestampWarnings: 0 } };
  try {
    await assert.rejects(h.t.withIdentity({ subject: "trial-operator" }).mutation(enable, args));
    await h.t.mutation(enable, args);
    assert.equal(AdmissionSchema.parse(await h.play()).kind, "unavailable");
    const operator = h.t.withIdentity({ subject: "trial-operator" });
    const eligibility = makeFunctionReference<"query">("mediaRelayPlayback:getNativeTrialConfiguration");
    assert.equal(await h.t.query(eligibility, {}), null);
    assert.deepEqual((await operator.query(eligibility, {})).context, h.context);
    const openArgs = { context: h.context, streamId: "Alpha", preferredMode: "audio" };
    const first = preparing(await operator.mutation(open, openArgs));
    const second = preparing(await operator.mutation(open, openArgs));
    assert.notEqual(first.grantId, second.grantId);
    assert.equal(AdmissionSchema.parse(await operator.mutation(open, openArgs)).kind, "capacityLimited");
    assert.equal(AdmissionSchema.parse(await operator.mutation(open, { ...openArgs, context: h.eventContext })).kind, "unavailable");
    await h.t.run(async ctx => {
      const grants = await ctx.db.query("mediaRelayGrants").collect();
      assert.equal(grants.length, 2);
      assert(grants.every(grant => grant.expiresAt === config.expiresAt));
      const source = await ctx.db.query("mediaRelaySources").first();
      assert.ok(source);
      await ctx.db.patch(source._id, { ...readySource("vrcdn/Alpha/1"), progressAt: now, owner: { workerId: config.worker.workerId, workerEpoch: config.worker.workerEpoch } });
    });
    assert.equal(AdmissionSchema.parse(await h.t.query(get, { grantId: first.grantId })).kind, "ready");
    const gatewayRead = makeFunctionReference<"query">("mediaRelayWorker:readGateway");
    const gatewayArgs = { credential: "trial-gateway-token", grantId: first.grantId, rendition: "audio" };
    assert.equal((await h.t.query(gatewayRead, gatewayArgs)).kind, "active");
    await h.t.run(async ctx => { const row = await ctx.db.query("mediaRelaySources").first(); assert.ok(row); await ctx.db.patch(row._id, { owner: { workerId: "wrong-worker", workerEpoch: 1 } }); });
    assert.equal((await h.t.query(gatewayRead, gatewayArgs)).kind, "unavailable");
    await h.t.run(async ctx => { const row = await ctx.db.query("mediaRelaySources").first(); assert.ok(row); await ctx.db.patch(row._id, { owner: { workerId: config.worker.workerId, workerEpoch: config.worker.workerEpoch } }); });
    const configured = process.env.MEDIA_RELAY_TRIAL_CONFIG;
    process.env.MEDIA_RELAY_TRIAL_CONFIG = JSON.stringify({ ...config, worker: { ...config.worker, workerEpoch: 2 } });
    assert.equal(AdmissionSchema.parse(await h.t.query(get, { grantId: first.grantId })).kind, "unavailable");
    await assert.rejects(h.t.mutation(enable, args));
    process.env.MEDIA_RELAY_TRIAL_CONFIG = configured;
    await h.t.mutation(release, { grantId: second.grantId });
    assert.equal(AdmissionSchema.parse(await operator.mutation(open, openArgs)).kind, "capacityLimited");
    await h.t.run(async ctx => {
      const original = await ctx.db.query("mediaRelayGrants").withIndex("by_grantId", q => q.eq("grantId", first.grantId)).unique();
      assert.ok(original);
      const { _id, _creationTime, trialId, ...ordinary } = original;
      await ctx.db.insert("mediaRelayGrants", { ...ordinary, grantId: "historical-nontrial" });
    });
    assert.equal(AdmissionSchema.parse(await h.t.query(get, { grantId: "historical-nontrial" })).kind, "unavailable");
    await h.t.run(ctx => ctx.db.patch(h.profileId, { publicationState: "draft_private" }));
    assert.equal(AdmissionSchema.parse(await h.t.query(get, { grantId: first.grantId })).kind, "unavailable");
    await h.t.mutation(enable, { enabled: false });
    assert.equal(AdmissionSchema.parse(await h.t.query(get, { grantId: second.grantId })).kind, "unavailable");
    const registerTrial = makeFunctionReference<"mutation">("mediaRelayWorker:registerWorker");
    await h.t.mutation(registerTrial,{credential:"trial-worker-token",observation:{workerId:config.worker.workerId,workerEpoch:config.worker.workerEpoch,allocation:config.worker.allocation,observedAt:now,activeJobs:0,resources:null,jobs:[]}});
    const observeTrial = makeFunctionReference<"mutation">("mediaRelayWorker:observeSource");
    const stopArgs = {credential:"trial-worker-token",workerId:config.worker.workerId,workerEpoch:config.worker.workerEpoch,streamKey:config.source.streamKey,epoch:1,state:"stopped",progressAt:0,trialId:config.trialId};
    await assert.rejects(h.t.mutation(observeTrial,{...stopArgs,trialId:"wrong-trial"}));
    await assert.rejects(h.t.mutation(observeTrial,{...stopArgs,epoch:2}));
    await h.t.mutation(observeTrial,stopArgs);
    await h.t.mutation(observeTrial,stopArgs);
    await h.t.run(async ctx => {
      await ctx.db.patch(h.profileId, { publicationState: "published" });
      const source = await ctx.db.query("mediaRelaySources").first(); assert.ok(source);
      assert.equal(source.state,"stopped"); assert.equal(source.owner,undefined); assert.equal(source.progressAt,now);
    });
    const nextConfig = { ...config, trialId: "native-trial-next", worker: { ...config.worker, workerEpoch: 2 } };
    process.env.MEDIA_RELAY_TRIAL_CONFIG = JSON.stringify(nextConfig);
    process.env.MEDIA_RELAY_WORKERS = JSON.stringify([nextConfig.worker]);
    const nextArgs = { ...args, rearmSource: true, evidence: { ...args.evidence, trialId: nextConfig.trialId } };
    await h.t.mutation(enable, nextArgs);
    await h.t.run(async ctx => { const source = await ctx.db.query("mediaRelaySources").first(); assert.equal(source?.state,"stopped"); assert.equal(source?.trialRearmId,nextConfig.trialId); });
    const nextGrant = preparing(await operator.mutation(open, openArgs));
    await h.t.run(async ctx => { const source = await ctx.db.query("mediaRelaySources").first(); assert.ok(source); assert.equal(source.state,"queued"); assert.equal(source.trialRearmId,undefined); await ctx.db.patch(source._id,{state:"unavailable"}); });
    test.mock.method(Date,"now",()=>now+61000);
    assert.equal(AdmissionSchema.parse(await operator.mutation(open,openArgs)).kind,"unavailable");
    await assert.rejects(h.t.mutation(enable,nextArgs));
    assert.equal(AdmissionSchema.parse(await h.t.query(get,{grantId:first.grantId})).kind,"unavailable");
    await h.t.mutation(enable,{enabled:false});
    assert.equal(AdmissionSchema.parse(await h.t.query(get,{grantId:nextGrant.grantId})).kind,"unavailable");
  } finally { delete process.env.MEDIA_RELAY_TRIAL_CONFIG; }
});

it("fresh manual selection admits only an exact authored-active overlap, preserving missing-current and future guards", async () => {
  const h = await fixture(); const now = Date.now();
  const ids = await h.t.run(async ctx => {
    await ctx.db.patch(h.eventId, { watchSurfaceEnabled: false, watchMode: "event_stream", mediaLinks: [], endAt: now + 120000 });
    const base = { eventId: h.eventId, personProfileId: h.profileId, selectedStreamId: "Alpha", displayLabel: "DJ", roleLabel: "DJ", sourceType: "manual", sourceLabel: "test", confidence: 1, reviewState: "confirmed" as const, updatedAt: now };
    const a = await ctx.db.insert("eventSlots", { ...base, position: 0, startAt: now - 10000, endAt: now + 30000 });
    const b = await ctx.db.insert("eventSlots", { ...base, position: 1, startAt: now - 10000, endAt: now + 30000 });
    const future = await ctx.db.insert("eventSlots", { ...base, position: 2, startAt: now + 60000 });
    return { a,b,future };
  });
  const play = (selectedSourceId: string) => h.play({ ...h.eventContext, selectedSourceId });
  preparing(await play(ids.a)); preparing(await play(ids.b));
  assert.equal(AdmissionSchema.parse(await play(ids.future)).kind,"unavailable");
  await h.t.run(ctx => ctx.db.patch(ids.b,{ startAt: now + 30000, endAt: now + 60000 }));
  assert.equal(AdmissionSchema.parse(await play(ids.b)).kind,"unavailable");
  await h.t.run(async ctx => { await ctx.db.patch(ids.a,{ selectedStreamId: undefined, personProfileId: undefined }); });
  assert.equal(AdmissionSchema.parse(await play(ids.future)).kind,"unavailable");
});
