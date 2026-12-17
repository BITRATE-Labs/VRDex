import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { newClerkUserId } from "./_clerkTestIdentity";
import { controlFixture, fixture, worker } from "./_eventBroadcastControlFixture";

it("Go requires fresh readiness for the first slot and starts it in Auto", async () => {
  const f = await controlFixture();
  const slotKey = await f.t.run(async ({ db }) => {
    const now = Date.now();
    const slot = await db.insert("eventSlots", {
      eventId: f.event.eventId, position: 0, startAt: now + 60_000,
      displayLabel: "Opener", roleLabel: "DJ", sourceType: "manual",
      sourceLabel: "Owner", confidence: 1, reviewState: "confirmed", updatedAt: now,
    });
    await db.patch(f.sourceId, { eventSlotId: slot });
    return slot;
  });
  const command = {
    currentSlug: f.event.slug, type: "go_opening" as const,
    targetSourceKey: "source_a", idempotencyKey: "opening-go",
    expectedSessionId: f.args.sessionId, expectedIntentSequence: 0, expectedSourceRevision: 1,
  };
  await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand, command), /no longer ready/);
  const source = { sourceId: f.sourceId, revision: 1, slotKey };
  const observe = (outputMs: number, openingSource = source) => f.t.mutation(worker("observeProgram"), {
    ...f.args, intentSequence: 0, state: "hold", outputMs,
    publishing: true, outputId: f.output.outputId, openingSource,
  });
  assert.equal((await observe(96, { ...source, revision: 2 })).kind, "ok");
  await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand, command), /no longer ready/);
  assert.equal((await observe(97)).kind, "ok");
  await f.t.run(({ db }) => db.patch(f.args.sessionId, {
    openingReady: { source, expiresAt: Date.now() - 1 },
  }));
  await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand, command), /no longer ready/);
  assert.equal((await observe(98)).kind, "ok");
  const status = await f.owner.query(api.events.getEventMediaControlStatus, { currentSlug: f.event.slug });
  assert.equal(status.openingSource?.key, "source_a");
  const go = await f.owner.mutation(api.events.queueEventMediaCommand, command);
  assert.deepEqual((await f.receipt(go.commandId)).controlTarget, { kind: "source", mode: "automatic", source });
  assert.equal((await f.begin(go.commandId)).kind, "ok");
  assert.equal((await f.promote(go.commandId)).kind, "ok");
  assert.equal((await f.ack(go.commandId, { slotKey })).kind, "ok");
  const session = await f.receipt(f.args.sessionId);
  assert.deepEqual(session.committedIntent, { kind: "automatic" });
  assert.deepEqual(session.lineupCursor, source);
  assert.equal(session.openingReady, undefined);
});

it("finished direct media durably returns to hold and rejects stale completion", async () => {
  const f = await controlFixture();
  await f.t.run(({ db }) => db.patch(f.sourceId, {
    type: "hls_url", input: { kind: "direct_media", url: "https://media.example.com/announcement.mp4" },
    publicUrl: "https://media.example.com/announcement.mp4",
  }));
  const take = await f.take();
  await f.begin(take.commandId);
  await f.promote(take.commandId);
  await f.ack(take.commandId);
  const command = await f.receipt(take.commandId);
  await f.t.mutation(worker("observeProgram"),{...f.args,intentSequence:command.sequence,state:"hold",outputMs:101,publishing:true,outputId:f.output.outputId});
  assert.equal((await f.receipt(f.args.sessionId)).currentSourceId,undefined,"the slate can be observed before a delayed EOF receipt succeeds");
  const args = { ...f.args, intentSequence: command.sequence, sourceId: f.sourceId, sourceRevision: 1, slotKey: `manual-${f.sourceId}` };
  assert.equal((await f.t.mutation(worker("completeSource"), { ...args, sourceRevision: 2 })).kind, "superseded");
  const result = await f.t.mutation(worker("completeSource"), args);
  assert.equal(result.kind, "ok");
  const session = await f.receipt(f.args.sessionId);
  assert.deepEqual(session.committedIntent, { kind: "slate" });
  assert.ok(session.intentSequence > command.sequence);
  assert.equal((await f.t.mutation(worker("completeSource"), args)).kind, "superseded");
  const recovered = await f.t.mutation(worker("refreshConfiguration"), f.args);
  assert.deepEqual(recovered.configuration.committedIntent, { kind: "slate" });
});
it("automatic direct-media EOF remains consumable after observed output has returned to hold",async()=>{
 const f=await controlFixture();
 const slot=await f.t.run(async({db})=>{
  const now=Date.now();
  const id=await db.insert("eventSlots",{eventId:f.event.eventId,position:0,startAt:now-1000,endAt:now+60000,displayLabel:"Video",roleLabel:"DJ",sourceType:"manual",sourceLabel:"Owner",confidence:1,reviewState:"confirmed",updatedAt:now});
  await db.patch(f.sourceId,{eventSlotId:id,type:"hls_url",input:{kind:"direct_media",url:"https://media.example.com/announcement.mp4"},publicUrl:"https://media.example.com/announcement.mp4"});
  return id;
 });
 const next=await f.owner.mutation(api.events.queueEventMediaCommand,{currentSlug:f.event.slug,type:"switch_next",idempotencyKey:crypto.randomUUID()});
 await f.begin(next.commandId);await f.promote(next.commandId);await f.ack(next.commandId,{slotKey:slot});
 const command=await f.receipt(next.commandId);
 await f.t.mutation(worker("observeProgram"),{...f.args,intentSequence:command.sequence,state:"hold",outputMs:101,publishing:true,outputId:f.output.outputId});
 assert.equal((await f.t.mutation(worker("completeSource"),{...f.args,intentSequence:command.sequence,sourceId:f.sourceId,sourceRevision:1,slotKey:slot})).kind,"ok");
 assert.deepEqual((await f.receipt(f.args.sessionId)).committedIntent,{kind:"slate"});
});
for(const mode of ["manual","automatic"] as const)it(`worker replacement never replays an interrupted ${mode} direct-media selection`,async()=>{
 const f=await controlFixture();
 const slot=await f.t.run(async({db})=>{
  const now=Date.now();
  const id=mode==="automatic" ? await db.insert("eventSlots",{eventId:f.event.eventId,position:0,startAt:now-1000,endAt:now+60000,displayLabel:"Video",roleLabel:"DJ",sourceType:"manual",sourceLabel:"Owner",confidence:1,reviewState:"confirmed",updatedAt:now}) : undefined;
  await db.patch(f.sourceId,{eventSlotId:id,type:"hls_url",input:{kind:"direct_media",url:"https://media.example.com/announcement.mp4"},publicUrl:"https://media.example.com/announcement.mp4"});
  return id;
 });
 const take=mode==="manual" ? await f.take() : await f.owner.mutation(api.events.queueEventMediaCommand,{currentSlug:f.event.slug,type:"switch_next",idempotencyKey:crypto.randomUUID()});
 await f.begin(take.commandId);await f.promote(take.commandId);await f.ack(take.commandId,slot ? {slotKey:slot} : {});
 await f.t.run(({db})=>db.patch(f.args.sessionId,{leaseExpiresAt:Date.now()-1}));
 const recovered=await f.t.mutation(worker("acquireSession"),{...f.args,workerId:"replacement-worker"});
 assert.equal(recovered.granted,true);
 assert.deepEqual(recovered.configuration.committedIntent,{kind:"slate"},"replacement must not restart a clip whose EOF receipt may have been lost");
});
it("scoped idempotency and one pending operation", async () => {
  const f = await controlFixture();
  const a = await f.take();
  const b = await f.take();
  assert.equal(a.commandId, b.commandId);
  await assert.rejects(f.take("second"), /pending/i);
  await assert.rejects(
    f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "switch_hold",
      idempotencyKey: "take",
    }),
    /idempotency/i,
  );
  const s = await f.receipt(f.args.sessionId);
  assert.deepEqual(s.committedIntent, { kind: "automatic" });
  assert.equal(s.pendingControlCommandId, a.commandId);
});
it("confirmed source revision and intent reject stale submissions without writes", async () => {
  const f = await controlFixture();
  const before = await f.receipt(f.args.sessionId);
  for (const expected of [{expectedSourceRevision:2}, {expectedIntentSequence:1}]) {
    await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug:f.event.slug, type:"switch_source", targetSourceKey:"source_a",
      idempotencyKey:JSON.stringify(expected), ...expected,
    }), /changed|stale/i);
    assert.deepEqual(await f.receipt(f.args.sessionId), before);
  }
});
it("confirmation cannot target a replacement session with the same intent sequence", async () => {
  const f = await controlFixture();
  const replacement = await f.schedule();
  const before = await f.receipt(replacement.args.sessionId);
  await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug:f.event.slug,type:"switch_source",targetSourceKey:"source_a",idempotencyKey:"old-session-confirmation",
    expectedSessionId:f.args.sessionId,expectedIntentSequence:0,expectedSourceRevision:1,
  }), /session.*changed/i);
  assert.deepEqual(await f.receipt(replacement.args.sessionId),before);
});
it("Resume is unavailable until a real source was observed before slate", async () => {
  const f = await controlFixture();
  await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand, {currentSlug:f.event.slug,type:"resume_previous",idempotencyKey:"empty-resume"}),/unavailable/i);
  const take = await f.take(); await f.begin(take.commandId); await f.promote(take.commandId); await f.ack(take.commandId);
  const cut = await f.owner.mutation(api.events.queueEventMediaCommand,{currentSlug:f.event.slug,type:"switch_hold",idempotencyKey:"cut-for-resume"});
  const held = await f.receipt(f.args.sessionId);
  assert.equal(held.resumeSource.sourceId,f.sourceId);
  await f.begin(cut.commandId);
  await f.ack(cut.commandId,{observedSourceId:null,sourceRevision:undefined,slotKey:undefined,observedState:"hold",outputMs:200});
  const resume = await f.owner.mutation(api.events.queueEventMediaCommand,{currentSlug:f.event.slug,type:"resume_previous",idempotencyKey:"resume"});
  const operation = await f.receipt(resume.commandId);
  assert.equal(operation.controlTarget.source.sourceId,f.sourceId);
  assert.equal(operation.controlTarget.mode,"manual");
  await f.begin(resume.commandId);
  await f.t.run(({db})=>db.patch(f.sourceId,{revision:2}));
  assert.equal((await f.promote(resume.commandId)).kind,"failed");
  assert.equal((await f.receipt(f.args.sessionId)).committedIntent.kind,"slate");
});
it("first automatic slate and fallback observations persist policy mode in public status", async () => {
  const f = await controlFixture();
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, undefined);
  for (const [state, outputMs] of [["hold", 10], ["fallback", 20]] as const) {
    assert.deepEqual(await f.t.mutation(worker("observeProgram"), {
      ...f.args, intentSequence: 0, state, outputMs, publishing: true,
      outputId: f.output.outputId, mode: "automatic",
    }), { kind: "ok" });
    assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
    const status = await f.owner.query(api.events.getEventMediaControlStatus, {
      currentSlug: f.event.slug,
    });
    assert.equal(status.sessions.find(row => row.sessionId === f.args.sessionId)?.broadcastMode, "automatic");
  }
});
for (const mode of ["manual", "hold"] as const)
  it(`automatic slate rejects contradictory ${mode} mode without writes`, async () => {
    const f = await controlFixture();
    const before = await f.receipt(f.args.sessionId);
    assert.deepEqual(await f.t.mutation(worker("observeProgram"), {
      ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
      publishing: true, outputId: f.output.outputId, mode,
    }), { kind: "superseded" });
    assert.deepEqual(await f.receipt(f.args.sessionId), before);
  });
it("v2 rejects omitted worker protocol", async () => {
  const f = await fixture();
  const { protocolVersion, ...args } = f.args;
  await assert.rejects(
    f.t.mutation(worker("acquireSession"), args),
    /protocol/i,
  );
});
it("coherent observations reject stale intent, revision, slot, destination and regressing watermark without writes", async () => {
  const f = await controlFixture();
  const c = await f.take();
  await f.begin(c.commandId);
  await f.promote(c.commandId);
  await f.ack(c.commandId);
  const receipt = await f.receipt(c.commandId);
  const good = {
    ...f.args,
    state: "live",
    publishing: true,
    intentSequence: receipt.sequence,
    outputMs: 200,
    sourceId: f.sourceId,
    sourceRevision: 1,
    slotKey: `manual-${f.sourceId}`,
    outputId: f.output.outputId,
  };
  assert.deepEqual(await f.t.mutation(worker("observeProgram"), good), {
    kind: "ok",
  });
  const before = await f.receipt(f.args.sessionId);
  for (const change of [
    { mode: "automatic" },
    { mode: "hold" },
    { intentSequence: 0 },
    { sourceRevision: 2 },
    { slotKey: "wrong" },
    { outputId: undefined },
    { outputMs: 199 },
    { sourceId: undefined },
  ]) {
    assert.equal(
      (await f.t.mutation(worker("observeProgram"), { ...good, ...change }))
        .kind,
      "superseded",
    );
    assert.deepEqual(await f.receipt(f.args.sessionId), before);
  }
  assert.equal(
    (
      await f.t.mutation(worker("observeProgram"), {
        ...good,
        state: "hold",
        mode: "manual",
        outputMs: 201,
        sourceId: undefined,
        sourceRevision: undefined,
        slotKey: undefined,
      })
    ).kind,
    "ok",
  );
  assert.equal(
    (await f.receipt(f.args.sessionId)).committedIntent.kind,
    "manual",
  );
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "manual");
});
it("equal output watermark cannot describe two rendered identities", async () => {
  const f = await controlFixture();
  const c = await f.take();
  await f.begin(c.commandId);
  await f.promote(c.commandId);
  await f.ack(c.commandId);
  const row = await f.receipt(c.commandId);
  const before = await f.receipt(f.args.sessionId);
  assert.equal(
    (
      await f.t.mutation(worker("observeProgram"), {
        ...f.args,
        intentSequence: row.sequence,
        outputMs: 100,
        outputId: f.output.outputId,
        state: "hold",
        publishing: true,
      })
    ).kind,
    "superseded",
  );
  assert.deepEqual(await f.receipt(f.args.sessionId), before);
});
it("successful control cannot use terminal lifecycle evidence", async () => {
  const f = await controlFixture();
  const c = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_hold",
    idempotencyKey: "cut",
  });
  await f.begin(c.commandId);
  assert.equal(
    (
      await f.ack(c.commandId, {
        observedSourceId: null,
        sourceRevision: undefined,
        slotKey: undefined,
        observedState: "error",
      })
    ).kind,
    "superseded",
  );
});
it("concurrent admissions serialize one ordinary target and exact retry", async () => {
  const f = await controlFixture();
  const results = await Promise.allSettled([f.take("a"), f.take("b")]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  const winner = results.find((r) => r.status === "fulfilled")!;
  assert.equal(winner.status, "fulfilled");
  const c = await f.receipt(winner.value.commandId);
  assert.equal((await f.take(c.idempotencyKey)).commandId, c._id);
});
it("idempotency scopes stable actors and replacement sessions", async () => {
  const f = await controlFixture();
  const cut = {
    currentSlug: f.event.slug,
    type: "switch_hold" as const,
    idempotencyKey: "shared",
  };
  const first = await f.owner.mutation(api.events.queueEventMediaCommand, cut);
  const subject = newClerkUserId();
  await f.t.run(async ({ db }) => {
    const event = (await db.get(f.event.eventId))!;
    await db.insert("users", {
      clerkUserId: subject,
      name: "Delegate",
      emailVerificationTime: Date.now(),
    });
    await db.insert("communityAuthorities", {
      communityProfileId: event.communityProfileId!,
      subjectTokenIdentifier: `test|${subject}`,
      subject: { subject, issuer: "test", tokenIdentifier: `test|${subject}` },
      capabilities: ["manage_event_media"],
      state: "active",
      grantedAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  const delegate = f.t.withIdentity({
    subject,
    issuer: "test",
    tokenIdentifier: `test|${subject}`,
    emailVerified: true,
  });
  const second = await delegate.mutation(
    api.events.queueEventMediaCommand,
    cut,
  );
  assert.notEqual(second.commandId, first.commandId);
  await f.t.run((ctx) =>
    ctx.db.patch(f.args.sessionId, { status: "ended", leaseExpiresAt: 0 }),
  );
  const next = await f.owner.mutation(api.events.scheduleEventMediaWorker, {
    currentSlug: f.event.slug,
    startImmediately: true,
  });
  const third = await f.owner.mutation(api.events.queueEventMediaCommand, cut);
  assert.notEqual(third.commandId, first.commandId);
  assert.notEqual(next.sessionId, f.args.sessionId);
  assert.equal((await f.receipt(next.sessionId)).committedIntent.kind, "slate");
});
it("non-source queue requests also enforce scoped payload idempotency", async () => {
  const f = await controlFixture();
  const request = {
    currentSlug: f.event.slug,
    type: "mark_source_live" as const,
    targetSourceKey: "source_a",
    idempotencyKey: "mark",
  };
  const a = await f.owner.mutation(api.events.queueEventMediaCommand, request);
  const b = await f.owner.mutation(api.events.queueEventMediaCommand, request);
  assert.equal(a.commandId, b.commandId);
  await assert.rejects(
    f.owner.mutation(api.events.queueEventMediaCommand, {
      ...request,
      type: "mark_source_offline",
    }),
    /Idempotency/,
  );
});
it("source revision change does not re-resolve an idempotent receipt", async () => {
  const f = await controlFixture();
  const a = await f.take();
  await f.t.run((ctx) => ctx.db.patch(f.sourceId, { revision: 2 }));
  assert.equal((await f.take()).commandId, a.commandId);
  const row = await f.receipt(a.commandId);
  assert.equal(row.controlTarget.source.revision, 1);
  assert.deepEqual(await f.begin(a.commandId), {
    kind: "failed",
    reason: "source_unavailable",
  });
});
it("idempotency keys do not collide between events", async () => {
  const f = await controlFixture();
  const first = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_hold",
    idempotencyKey: "shared",
  });
  const event = await f.owner.mutation(api.events.createCommunityEvent, {
    communitySlug: "club",
    title: "Second",
    startAt: Date.now() + 600000,
    timezone: "UTC",
  });
  await f.owner.mutation(api.events.configureVrcdnOutput, {
    currentSlug: event.slug,
    key: "main",
    label: "Main",
    credentialRef: "event-media/vrcdn/main",
    sourceConsentAccepted: true,
    destinationAuthorityAccepted: true,
    providerRulesAccepted: true,
    rightsClearedMediaAccepted: true,
    playbackLinks: [{ platform: "browser", url: "https://example.test/watch" }],
  });
  await f.owner.mutation(api.events.scheduleEventMediaWorker, {
    currentSlug: event.slug,
    startImmediately: true,
  });
  const second = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: event.slug,
    type: "switch_hold",
    idempotencyKey: "shared",
  });
  assert.notEqual(second.commandId, first.commandId);
});
for (const protocolVersion of [0, 1, 3])
  it(`protocol ${protocolVersion} cannot acquire version 2 session`, async () => {
    const f = await fixture();
    await assert.rejects(
      f.t.mutation(worker("acquireSession"), { ...f.args, protocolVersion }),
      /protocol 2/,
    );
  });

for (const fence of ["epoch", "lease", "replacement"] as const)
  it(`stale ${fence} rejects completion and periodic mode without observation writes`, async () => {
    const f = await controlFixture();
    await f.t.mutation(worker("observeProgram"), {
      ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
      publishing: true, outputId: f.output.outputId,
    });
    const c = await f.take();
    await f.begin(c.commandId);
    await f.promote(c.commandId);
    await f.t.run(async ({ db }) => {
      if (fence === "epoch") await db.patch(f.args.sessionId, { epoch: f.args.epoch + 1 });
      if (fence === "lease") await db.patch(f.args.sessionId, { leaseExpiresAt: 0 });
      if (fence === "replacement") {
        const session = (await db.get(f.args.sessionId))!;
        const { _id, _creationTime, ...record } = session;
        const replacement = await db.insert("eventMediaSessions", { ...record, workerId: "new" });
        await db.patch(f.output.programId, { activeSessionId: replacement });
      }
    });
    const before = await f.receipt(f.args.sessionId);
    assert.deepEqual(await f.ack(c.commandId), { kind: "fenced", reason: "lease" });
    assert.deepEqual(await f.t.mutation(worker("observeProgram"), {
      ...f.args, intentSequence: before.intentSequence, state: "hold", outputMs: 20,
      publishing: true, outputId: f.output.outputId,
    }), { kind: "fenced", reason: "lease" });
    assert.deepEqual(await f.receipt(f.args.sessionId), before);
    assert.equal(before.broadcastMode, "automatic");
  });
