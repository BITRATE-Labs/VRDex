import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { AdmissionSchema, RELAY_POLICY } from "../../packages/media-relay/src";
import { createControlRpc, gatewayAuthorization } from "../../packages/media-relay/src/providers/convex-control";

import { createConvexControl } from "../../packages/media-relay/src/providers/convex-control";
import { harness as registryHarness, flush, source as registrySource } from "../../packages/media-relay/tests/registry-fixture";
import type { PackagerOptions } from "../../packages/media-relay/src/worker/packager";
import { fixture, get, open, preparing, readySource, release } from "./_mediaRelayAdmissionFixture";

it("unsupported terminal result reaches existing playback grants and only new Play clears it", async () => {
  const h = await fixture();
  const grant = preparing(await h.play());
  const allocation = {
    cpuUnits: 1024,
    memoryMiB: 2048,
    evidenceId: "test-proof-1",
  };
  process.env.MEDIA_RELAY_WORKER_TOKEN = "relay-test-credential";
  process.env.MEDIA_RELAY_WORKERS = JSON.stringify([
    {
      workerId: "one",
      workerEpoch: 1,
      allocation,
      maxSources: 2,
      draining: false,
    },
  ]);
  const call = (name: string, args: Record<string, unknown>) =>
    h.t.mutation(
      makeFunctionReference<"mutation">(`mediaRelayWorker:${name}`),
      { credential: "relay-test-credential", ...args },
    );
  await call("registerWorker", {
    observation: {
      workerId: "one",
      workerEpoch: 1,
      allocation,
      observedAt: Date.now(),
      activeJobs: 0,
      resources: null,
      jobs: [],
    },
  });
  const identity = {
    workerId: "one",
    workerEpoch: 1,
    streamKey: "vrcdn/Alpha/1",
  };
  const lease = await call("claimSource", identity);
  await call("observeSource", {
    ...identity,
    epoch: lease.epoch,
    state: "unavailable",
    progressAt: 0,
    terminalReason: "unsupported",
  });
  assert.deepEqual(await h.t.query(get, { grantId: grant.grantId }), {
    kind: "unavailable",
    reason: "unsupported",
  });
  assert.deepEqual(await h.t.query(get, { grantId: grant.grantId }), {
    kind: "unavailable",
    reason: "unsupported",
  });
  preparing(await h.play());
  const row = await h.t.run((ctx) => ctx.db.query("mediaRelaySources").first());
  assert.equal(row?.terminalReason, undefined);
  await assert.rejects(
    call("observeSource", {
      ...identity,
      epoch: lease.epoch,
      state: "unavailable",
      progressAt: 0,
      terminalReason: "unsupported",
    }),
  );
});

it("external gateway query authenticates its own scope and rechecks grant context, epoch, expiry and unsupported without mutating admission", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_GATEWAY_TOKEN = "gateway-only-token";
  process.env.MEDIA_RELAY_WORKER_TOKEN = "worker-only-token";
  const gateway = makeFunctionReference<"query">(
    "mediaRelayWorker:readGateway",
  );
  const grantId = preparing(await h.play()).grantId;
  const args = {
    credential: "gateway-only-token",
    grantId,
    rendition: "video",
  };
  await assert.rejects(
    h.t.query(gateway, { ...args, credential: "worker-only-token" }),
  );
  const queued = await h.t.query(gateway, args);
  assert.equal(queued.kind, "active");
  assert.equal(queued.snapshot, null);
  await h.t.run(async (ctx) => {
    const row = await ctx.db.query("mediaRelaySources").first();
    assert.ok(row);
    await ctx.db.patch(row._id, {
      state: "ready",
      epoch: 3,
      leaseExpiresAt: Date.now() + 30000,
    });
  });
  const ready = await h.t.query(gateway, args);
  assert.equal(ready.epoch, 3);
  assert.ok(ready.leaseExpiresAt > Date.now());
  assert.equal(ready.snapshot, null);
  await h.t.run(async (ctx) => {
    const row = await ctx.db.query("mediaRelaySources").first();
    assert.ok(row);
    const now = Date.now();
    await ctx.db.patch(row._id, {
      leaseExpiresAt: now - 1,
      snapshots: {
        video: {
          streamKey: "vrcdn/Alpha/1",
          epoch: 3,
          rendition: "video",
          targetDurationSeconds: 2,
          sequence: 0,
          discontinuitySequence: 0,
          generatedAt: now,
          segments: [
            {
              sequence: 0,
              objectKey: "vrcdn/Alpha/1/epochs/3/attempt-1-abc/video-0.ts",
              durationSeconds: 2,
              programDateTime: now,
              discontinuity: false,
            },
          ],
        },
      },
    });
  });
  assert.equal(
    (await h.t.query(gateway, args)).snapshot,
    null,
    "expired server lease must not expose an authoritative media pointer",
  );
  const sourceId = await h.t.run(async (ctx) => {
    const source = await ctx.db.query("mediaRelaySources").first();
    assert.ok(source);
    await ctx.db.patch(source._id, {
      state: "unavailable",
      terminalReason: "unsupported",
    });
    return source._id;
  });
  assert.deepEqual(await h.t.query(gateway, args), {
    kind: "unavailable",
    reason: "unsupported",
  });
  assert.deepEqual(await h.t.query(gateway, args), {
    kind: "unavailable",
    reason: "unsupported",
  });
  await h.t.run(async (ctx) => {
    const source = await ctx.db.get(sourceId);
    assert.equal(source?.state, "unavailable");
    assert.equal(source?.admissionRevision, undefined);
    await ctx.db.patch(h.profileId, { publicationState: "draft_private" });
  });
  assert.deepEqual(await h.t.query(gateway, args), { kind: "denied" });
  await h.t.run(async (ctx) => {
    await ctx.db.patch(h.profileId, { publicationState: "published" });
    const row = await ctx.db.query("mediaRelayGrants").first();
    assert.ok(row);
    await ctx.db.patch(row._id, { expiresAt: Date.now() });
  });
  assert.deepEqual(await h.t.query(gateway, args), { kind: "denied" });
  process.env.MEDIA_RELAY_GATEWAY_TOKEN = "worker-only-token";
  await assert.rejects(
    h.t.query(gateway, { ...args, credential: "worker-only-token" }),
  );
});

it("gateway credentials cannot register workers even when misconfigured to the same token", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_GATEWAY_TOKEN = "same-token";
  process.env.MEDIA_RELAY_WORKER_TOKEN = "same-token";
  process.env.MEDIA_RELAY_WORKERS = JSON.stringify([
    {
      workerId: "one",
      workerEpoch: 1,
      allocation: {
        cpuUnits: 1024,
        memoryMiB: 2048,
        evidenceId: "test-proof-1",
      },
      maxSources: 2,
      draining: false,
    },
  ]);
  const register = makeFunctionReference<"mutation">(
    "mediaRelayWorker:registerWorker",
  );
  await assert.rejects(
    h.t.mutation(register, {
      credential: "same-token",
      observation: {
        workerId: "one",
        workerEpoch: 1,
        observedAt: Date.now(),
        allocation: {
          cpuUnits: 1024,
          memoryMiB: 2048,
          evidenceId: "test-proof-1",
        },
        activeJobs: 0,
        resources: null,
        jobs: [],
      },
    }),
  );
});

it("refresh extends only a near-expiry authorized grant, retaining ID and source without restarting", async () => {
  const h = await fixture();
  const admitted = preparing(await h.play());
  const refresh = makeFunctionReference<"mutation">(
    "mediaRelayPlayback:refreshPlayback",
  );
  const read = () =>
    h.t.run(async (ctx) => ({
      grant: await ctx.db.query("mediaRelayGrants").first(),
      source: await ctx.db.query("mediaRelaySources").first(),
    }));
  const original = await read();
  await h.t.mutation(refresh, { grantId: admitted.grantId });
  assert.deepEqual(await read(), original);
  await h.t.run(async (ctx) => {
    assert.ok(original.grant);
    await ctx.db.patch(original.grant._id, { expiresAt: Date.now() + 1000 });
  });
  await h.t.mutation(refresh, { grantId: admitted.grantId });
  const renewed = await read();
  assert.equal(renewed.grant?.grantId, admitted.grantId);
  assert.ok(
    (renewed.grant?.expiresAt ?? 0) >
      Date.now() + RELAY_POLICY.grantLifetimeMs - 10000,
  );
  assert.deepEqual(renewed.source, original.source);
  await h.t.mutation(release, { grantId: admitted.grantId });
  assert.equal(
    AdmissionSchema.parse(
      await h.t.mutation(refresh, { grantId: admitted.grantId }),
    ).kind,
    "unavailable",
  );
});
it("native requests preserve original expiry and require deliberate resume without hidden renewal", async test => {
  let now = Date.now();
  test.mock.method(Date, "now", () => now);
  const h = await fixture();
  process.env.MEDIA_RELAY_GATEWAY_TOKEN = "fixture-gateway";
  process.env.MEDIA_RELAY_WORKER_TOKEN = "fixture-worker";
  process.env.MEDIA_RELAY_PLAYBACK_ORIGIN = "https://relay.invalid";
  const admitted = preparing(await h.play());
  const originalExpiry = now + 1000;
  await h.t.run(async ctx => {
    const grant = await ctx.db.query("mediaRelayGrants").first();
    const source = await ctx.db.query("mediaRelaySources").first();
    assert(grant && source);
    await ctx.db.patch(grant._id, { expiresAt: originalExpiry });
    await ctx.db.patch(source._id, readySource(source.streamKey));
  });
  const sourceBefore = await h.t.run(ctx => ctx.db.query("mediaRelaySources").first());
  const rpc = createControlRpc({ url: "https://control.invalid", credential: "fixture-gateway", fetcher: async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    const value = request.path === "mediaRelayWorker:readGateway"
      ? await h.t.query(makeFunctionReference<"query">("mediaRelayWorker:readGateway"), request.args)
      : await h.t.mutation(makeFunctionReference<"mutation">("mediaRelayPlayback:refreshPlayback"), request.args);
    return Response.json({ status: "success", value });
  } });
  const authorize = gatewayAuthorization(rpc);
  const read = () => authorize({ grantId: admitted.grantId, rendition: "audio", signal: new AbortController().signal });
  const first = await read();
  assert.equal(first.kind, "active");
  now = originalExpiry + 1;
  assert.equal((await read()).kind, "denied");
  assert.deepEqual(await h.t.run(ctx => ctx.db.query("mediaRelaySources").first()), sourceBefore);
  await h.t.run(ctx => ctx.db.patch(h.profileId, { fieldVisibility: { outboundLinks: "private" } }));
  assert.equal((await read()).kind, "denied");
});
it("refresh refuses exact expiry and revoked context but allows valid post-window event continuation", async () => {
  const h = await fixture();
  const refresh = makeFunctionReference<"mutation">(
    "mediaRelayPlayback:refreshPlayback",
  );
  const admitted = preparing(
    await h.t.mutation(open, {
      context: h.eventContext,
      streamId: "Alpha",
      preferredMode: "video",
    }),
  );
  await h.t.run(async (ctx) => {
    await ctx.db.patch(h.eventId, { endAt: Date.now() - 1 });
    const row = await ctx.db.query("mediaRelayGrants").first();
    assert.ok(row);
    await ctx.db.patch(row._id, { expiresAt: Date.now() + 1000 });
  });
  assert.equal(
    AdmissionSchema.parse(
      await h.t.mutation(refresh, { grantId: admitted.grantId }),
    ).kind,
    "preparing",
  );
  await h.t.run(async (ctx) => {
    const row = await ctx.db.query("mediaRelayGrants").first();
    assert.ok(row);
    await ctx.db.patch(row._id, { expiresAt: Date.now() });
  });
  assert.equal(
    AdmissionSchema.parse(
      await h.t.mutation(refresh, { grantId: admitted.grantId }),
    ).kind,
    "unavailable",
  );
  const profile = preparing(await h.play());
  await h.t.run(async (ctx) => {
    await ctx.db.patch(h.profileId, { publicationState: "draft_private" });
  });
  assert.equal(
    AdmissionSchema.parse(
      await h.t.mutation(refresh, { grantId: profile.grantId }),
    ).kind,
    "unavailable",
  );
});
it("refresh keeps stable rendition URLs and accepts metadata-only edits", async () => {
  const h = await fixture();
  process.env.MEDIA_RELAY_PLAYBACK_ORIGIN = "https://playback.example";
  const admitted = preparing(await h.play());
  await h.t.run(async (ctx) => {
    const source = await ctx.db.query("mediaRelaySources").first();
    assert.ok(source);
    await ctx.db.patch(source._id, readySource(source.streamKey));
  });
  const before = AdmissionSchema.parse(
    await h.t.query(get, { grantId: admitted.grantId }),
  );
  assert.equal(before.kind, "ready");
  if (before.kind !== "ready") return;
  await h.t.run(async (ctx) => {
    await ctx.db.patch(h.profileId, { displayName: "Renamed DJ" });
    const row = await ctx.db.query("mediaRelayGrants").first();
    assert.ok(row);
    await ctx.db.patch(row._id, { expiresAt: Date.now() + 1000 });
  });
  const after = AdmissionSchema.parse(
    await h.t.mutation(
      makeFunctionReference<"mutation">("mediaRelayPlayback:refreshPlayback"),
      { grantId: admitted.grantId },
    ),
  );
  assert.equal(after.kind, "ready");
  if (after.kind !== "ready") return;
  assert.equal(after.metadata.displayName, "Renamed DJ");
  assert.equal(after.videoPlaylist, before.videoPlaylist);
  assert.equal(after.audioPlaylist, before.audioPlaylist);
  assert.equal(after.grant.contextRevision, before.grant.contextRevision);
});

it("bounded grant cleanup preserves rate history, active authority, and source continuity", async (test) => {
  const { t } = await fixture();
  const now = Date.now();
  test.mock.method(Date, "now", () => now);
  const data = await t.run(async ctx => {
    await ctx.db.insert("mediaRelaySources", {streamKey:"vrcdn/Alpha/1",streamId:"Alpha",inputFormat:"vrcdn_fmp4",packagingVersion:1,state:"stopped",epoch:8,createdAt:1,updatedAt:now});
    const existing = await ctx.db.query('profiles').first();
    assert.ok(existing);
    const base = {streamKey:'vrcdn/Alpha/1',context:{kind:'profile' as const,profileId:existing._id,linkId:'Alpha'},contextRevision:1};
    for (let i=0;i<205;i++) await ctx.db.insert('mediaRelayGrants',{...base,grantId:`old${i}`,issuedAt:now-120000,expiresAt:now-60001});
    await ctx.db.insert('mediaRelayGrants',{...base,grantId:'released-old',issuedAt:now-120000,expiresAt:now+100000,releasedAt:now-60001});
    await ctx.db.insert('mediaRelayGrants',{...base,grantId:'released-recent',issuedAt:now-1000,expiresAt:now+100000,releasedAt:now-1000});
    await ctx.db.insert('mediaRelayGrants',{...base,grantId:'active',issuedAt:now-120000,expiresAt:now+100000});
    await ctx.db.insert('mediaRelayGrants',{...base,grantId:'expiry-boundary',issuedAt:now-120000,expiresAt:now-60000});
    await ctx.db.insert('mediaRelayGrants',{...base,grantId:'release-boundary',issuedAt:now-120000,expiresAt:now+100000,releasedAt:now-60000});
    return await ctx.db.query('mediaRelaySources').collect();
  });
  const cleanup = makeFunctionReference<'mutation'>('mediaRelayPlayback:cleanupGrants');
  assert.equal(await t.mutation(cleanup,{}),200);
  assert.equal(await t.mutation(cleanup,{}),6);
  await t.run(async ctx => {
    assert.deepEqual((await ctx.db.query('mediaRelayGrants').collect()).map(g=>g.grantId).sort(),['active','expiry-boundary','release-boundary','released-recent']);
    assert.deepEqual(await ctx.db.query('mediaRelaySources').collect(),data);
  });
});
for (const rejects of [false, true]) it(`terminal cleanup ${rejects ? "rejection" : "pending stop"} retains the real backend lease across explicit retry and another worker claim`, async () => {
  const h = await fixture();
  const admitted = preparing(await h.play());
  process.env.MEDIA_RELAY_WORKER_TOKEN = "cleanup-test-token";
  const bindings = ["one", "two"].map(workerId => ({workerId, workerEpoch:1, allocation:{cpuUnits:1024,memoryMiB:2048,evidenceId:"cleanup-proof"},maxSources:2,draining:false}));
  process.env.MEDIA_RELAY_WORKERS = JSON.stringify(bindings);
  const first = bindings[0]!;
  const second = bindings[1]!;
  const rpc = async (_method: "query" | "mutation", name: string, args: Record<string, unknown>) => h.t.mutation(makeFunctionReference<"mutation">(`mediaRelayWorker:${name}`), {credential:"cleanup-test-token",...args});
  const control = createConvexControl(rpc, first);
  const other = createConvexControl(rpc, second);
  await other.register({workerId:"two",workerEpoch:1,observedAt:Date.now(),allocation:second.allocation,activeJobs:0,resources:null,jobs:[]},new AbortController().signal);
  let settle!: () => void;
  const stopped = new Promise<void>((resolve,reject) => {settle = () => rejects ? reject(Error("cleanup EIO")) : resolve();});
  let attempt: PackagerOptions | undefined;
  let now = Date.now();
  const registry = registryHarness({control,binding:first,clock:{monotonic:()=>now,wall:()=>Date.now()},packager:async opts => {attempt=opts;return {stop:()=>stopped};},limits:{cleanupTimeoutMs:20}}).registry;
  const tick = async () => {registry.reconcile();await flush();};
  const row = () => h.t.run(ctx => ctx.db.query("mediaRelaySources").unique());
  try {
    await tick();
    now += 1000;
    await tick();
    assert(attempt);
    const leaseExpiry = (await row())?.leaseExpiresAt;
    assert(leaseExpiry && leaseExpiry > Date.now());
    control.renew = async () => {throw Error("renew transport failed");};
    now += 10000;
    await tick();
    assert.equal(attempt.signal.aborted,true);
    if (rejects) {settle();await flush();}
    await tick();
    await h.t.mutation(makeFunctionReference<"mutation">("mediaRelayPlayback:restartPlayback"),{grantId:admitted.grantId});
    assert.equal((await row())?.leaseExpiresAt,leaseExpiry);
    assert.equal((await row())?.owner?.workerId,"one");
    await assert.rejects(other.claim(registrySource,new AbortController().signal),/already leased/);
    assert.equal(registry.diagnostics().activeJobs,1);
    if (!rejects) {
      settle();await flush();await tick();
      assert.equal((await row())?.state,"unavailable");
      assert.equal((await row())?.leaseExpiresAt,undefined);
      await h.t.mutation(makeFunctionReference<"mutation">("mediaRelayPlayback:restartPlayback"),{grantId:admitted.grantId});
      const next = await other.claim(registrySource,new AbortController().signal);
      assert.equal(next.epoch,2);
    }
  } finally {settle();await flush();await registry.stop();}
});
