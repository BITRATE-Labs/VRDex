import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { controlFixture, projectedControlFixture, worker } from "./_eventBroadcastControlFixture";
import type { Id } from "../../convex/_generated/dataModel";

function confirmedSlot(eventId: Id<"events">) {
return {
  eventId,
  position: 0,
  startAt: Date.now() - 1000,
  displayLabel: "DJ",
  roleLabel: "DJ",
  sourceType: "manual" as const,
  sourceLabel: "Owner",
  confidence: 1,
  reviewState: "confirmed" as const,
  updatedAt: Date.now(),
};
}

for (const mode of ["automatic", "manual"] as const) {
  it(`Next projects the authoritative ${mode} target for confirmation`, async () => {
    const f = await projectedControlFixture(mode);
    const next = await f.owner.query(api.events.getNextEventMediaSource,{currentSlug:f.event.slug});
    assert.equal(next?.sourceId,f.projectedSource.id);
    assert.equal(next?.revision,f.projectedSource.revision);
  });
  it(`Next preserves ${mode} mode through preparation and promotion`, async () => {
    const f = await projectedControlFixture(mode);
    const before = await f.receipt(f.args.sessionId);
    const command = await f.receipt(f.operation.commandId);
    assert.equal(command.controlTarget.mode, mode);
    assert.equal(before.committedIntent.kind, mode);
    assert.equal((await f.promote(f.operation.commandId)).kind, "ok");
    const after = await f.receipt(f.args.sessionId);
    assert.equal(after.committedIntent.kind, mode);
    assert.deepEqual(after.lineupCursor, command.controlTarget.source);
    const recovered = await f.t.mutation(worker("refreshConfiguration"), f.args);
    assert.deepEqual(recovered.configuration.lineupCursor, command.controlTarget.source);
    assert.equal(after.currentSourceId, before.currentSourceId);
  });
  it(`failed Next retains ${mode} intent and current output`, async () => {
    const f = await projectedControlFixture(mode);
    const before = await f.receipt(f.args.sessionId);
    await f.t.run(({db}) => db.patch(f.profile.person, {outboundLinks:[]}));
    assert.equal((await f.promote(f.operation.commandId)).kind, "failed");
    const after = await f.receipt(f.args.sessionId);
    assert.deepEqual(after.committedIntent, before.committedIntent);
    assert.equal(after.currentSourceId, before.currentSourceId);
    assert.equal(after.broadcastMode, before.broadcastMode);
  });
}
it("a custom takeover preserves the lineup cursor used by Next", async () => {
  const f = await projectedControlFixture("automatic");
  const projected = await f.receipt(f.operation.commandId);
  await f.promote(f.operation.commandId);
  await f.ack(f.operation.commandId, {observedSourceId:f.projectedSource.id,sourceRevision:f.projectedSource.revision,slotKey:projected.controlTarget.source.slotKey});
  await f.t.run(({db})=>db.patch(f.args.sessionId, {currentSourceId:f.sourceId,observedSlotKey:`manual-${f.sourceId}`,committedIntent:{kind:"manual",sourceId:f.sourceId,revision:1}}));
  assert.deepEqual((await f.receipt(f.args.sessionId)).lineupCursor,projected.controlTarget.source);
  assert.equal(await f.owner.query(api.events.getNextEventMediaSource,{currentSlug:f.event.slug}),null,"the only lineup slot remains consumed during a temporary takeover");
});
for(const captured of ["source_a","hold-slate"]) it(`Hold rejects a changed captured target (${captured})`,async()=>{
 const f=await controlFixture();
 const other=await f.t.run(async({db})=>{const source=(await db.get(f.sourceId))!;const {_id,_creationTime,...copy}=source;return db.insert("eventMediaSources",{...copy,key:"other"});});
 await f.t.run(({db})=>db.patch(f.args.sessionId,{currentSourceId:other,observedSourceRevision:1}));
 await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand,{currentSlug:f.event.slug,type:"hold_current",targetSourceKey:captured,expectedIntentSequence:0,idempotencyKey:crypto.randomUUID()}),/Current source changed/);
});
it("profile link removal during preparation is denied without waiting for projection refresh", async () => {
  const f = await projectedControlFixture();
  await f.t.run((ctx) => ctx.db.patch(f.profile.person, { outboundLinks: [] }));
  assert.deepEqual(await f.promote(f.operation.commandId), {
    kind: "failed",
    reason: "source_unavailable",
  });
});
it("removing manual desired source while observing fallback is atomic and idempotent", async () => {
  const f = await controlFixture();
  const c = await f.take();
  await f.begin(c.commandId);
  await f.promote(c.commandId);
  await f.ack(c.commandId);
  const row = await f.receipt(c.commandId);
  await f.t.mutation(worker("observeProgram"), {
    ...f.args,
    intentSequence: row.sequence,
    outputMs: 101,
    outputId: f.output.outputId,
    state: "hold",
    publishing: true,
  });
  assert.equal((await f.receipt(f.args.sessionId)).currentSourceId, undefined);
  const remove = () =>
    f.owner.mutation(
      makeFunctionReference<"mutation">("eventMediaSources:remove"),
      { currentSlug: f.event.slug, sourceId: f.sourceId },
    );
  await remove();
  const before = await f.receipt(f.args.sessionId);
  await remove();
  assert.deepEqual(await f.receipt(f.args.sessionId), before);
  assert.equal(before.committedIntent.kind, "slate");
});
it("Return to auto with an unavailable current interval commits automatic slate", async () => {
  const f = await controlFixture();
  await f.t.run(async ({ db }) => {
      const slot = await db.insert("eventSlots", confirmedSlot(f.event.eventId));
    await db.patch(f.sourceId, { eventSlotId: slot, state: "disabled" });
    await db.patch(f.args.sessionId, { committedIntent: { kind: "slate" } });
  });
  const c = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "set_automatic_mode",
    idempotencyKey: "auto",
  });
  await f.begin(c.commandId);
  assert.equal((await f.promote(c.commandId)).kind, "ok");
  assert.equal(
    (await f.receipt(f.args.sessionId)).committedIntent.kind,
    "automatic",
  );
  assert.equal(
    (
      await f.ack(c.commandId, {
        observedSourceId: null,
        sourceRevision: undefined,
        slotKey: undefined,
        observedState: "hold",
      })
    ).kind,
    "ok",
  );
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
});
it("Return to auto confirms an available scheduled source", async () => {
  const f = await controlFixture();
  const take = await f.take();
  await f.begin(take.commandId);
  await f.promote(take.commandId);
  await f.ack(take.commandId);
  const slot = await f.t.run(async ({ db }) => {
    const id = await db.insert("eventSlots", confirmedSlot(f.event.eventId));
    await db.patch(f.sourceId, { eventSlotId: id });
    return id;
  });
  const auto = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug, type: "set_automatic_mode", idempotencyKey: "auto",
  });
  await f.begin(auto.commandId);
  await f.promote(auto.commandId);
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "manual");
  assert.equal((await f.ack(auto.commandId, { outputMs: 200, slotKey: slot })).kind, "ok");
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
});
it("Next joins the current interval, advances early, and Previous preserves authored adjacency", async () => {
  const f = await controlFixture();
  const slots = await f.t.run(async ({ db }) => {
    const now = Date.now();
    const a = await db.insert("eventSlots", {
      eventId: f.event.eventId,
      position: 0,
      startAt: now - 1000,
      endAt: now + 60000,
      displayLabel: "A",
      roleLabel: "DJ",
      sourceType: "manual",
      sourceLabel: "Owner",
      confidence: 1,
      reviewState: "confirmed",
      updatedAt: now,
    });
    const b = await db.insert("eventSlots", {
      eventId: f.event.eventId,
      position: 1,
      startAt: now + 60000,
      displayLabel: "B",
      roleLabel: "DJ",
      sourceType: "manual",
      sourceLabel: "Owner",
      confidence: 1,
      reviewState: "confirmed",
      updatedAt: now,
    });
    await db.patch(f.sourceId, { eventSlotId: a });
    const source = await db.insert("eventMediaSources", {
      programId: f.output.programId,
      eventId: f.event.eventId,
      eventSlotId: b,
      key: "source_b",
      position: 1,
      type: "vrcdn_link",
      purpose: "program",
      state: "ready",
      label: "B",
      publicUrl: "vrcdn:source_b",
      revision: 1,
      createdAt: now,
      updatedAt: now,
    });
    return { a, b, source };
  });
  let outputMs = 100;
  for (const [type, sourceId, slotKey] of [
    ["switch_next", f.sourceId, slots.a],
    ["switch_next", slots.source, slots.b],
    ["switch_previous", f.sourceId, slots.a],
  ] as const) {
    const c = await f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type,
      idempotencyKey: crypto.randomUUID(),
    });
    const row = await f.receipt(c.commandId);
    assert.equal(row.controlTarget.source.slotKey, slotKey);
    await f.begin(c.commandId);
    await f.promote(c.commandId);
    assert.equal(
      (
        await f.ack(c.commandId, {
          observedSourceId: sourceId,
          slotKey,
          outputMs: outputMs++,
        })
      ).kind,
      "ok",
    );
  }
});
it("a legacy profile projection stays playable while refresh restores its artist ID", async () => {
  const f = await projectedControlFixture();
  const id = f.projectedSource.id;
  assert.equal((await f.receipt(id)).sourceProfileId, f.profile.person);
  await f.t.run(({ db }) => db.patch(id, { sourceProfileId: undefined }));
  assert.equal((await f.promote(f.operation.commandId)).kind, "ok");
  await f.t.mutation(worker("refreshConfiguration"), f.args);
  const refreshed = await f.receipt(id);
  assert.equal(refreshed.sourceProfileId, f.profile.person);
  assert.equal(refreshed.projectionAvailable, true);
  assert.ok(refreshed.revision > f.projectedSource.revision);
});

for (const visibility of ["link", "profile"] as const)
  it(`hidden ${visibility} before grant fails without worker refresh`, async () => {
    const f = await projectedControlFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(
        f.profile.person,
        visibility === "link"
          ? { fieldVisibility: { outboundLinks: "private" } }
          : { publicationState: "draft_private" },
      ),
    );
    assert.deepEqual(await f.promote(f.operation.commandId), {
      kind: "failed",
      reason: "source_unavailable",
    });
    assert.equal(
      (await f.receipt(f.args.sessionId)).committedIntent.kind,
      "automatic",
    );
  });
for (const promoted of [false, true])
  it(`removed and reappeared projection cannot restore ${promoted ? "promoting" : "preparing"} pinned revision on takeover`, async () => {
    const f = await projectedControlFixture("manual");
    const original = await f.receipt(f.operation.commandId);
    if (promoted) await f.promote(f.operation.commandId);
    const profile = await f.receipt(f.profile.person);
    await f.t.run((ctx) =>
      ctx.db.patch(f.profile.person, { outboundLinks: [] }),
    );
    await f.t.mutation(worker("refreshConfiguration"), f.args);
    const unavailable = await f.receipt(f.projectedSource.id);
    assert.equal(unavailable.projectionAvailable, false);
    assert.ok(unavailable.revision > original.controlTarget.source.revision);
    await f.t.run(async ({ db }) => {
      await db.patch(f.profile.person, {
        outboundLinks: profile.outboundLinks,
      });
      await db.patch(f.args.sessionId, { leaseExpiresAt: 0 });
    });
    const replacement = { ...f.args, workerId: "replacement" };
    const lease = await f.t.mutation(worker("acquireSession"), replacement);
    const current = lease.configuration.sources.find(
      (s: { id: string }) => s.id === f.projectedSource.id,
    );
    assert.ok(current.revision > unavailable.revision);
    const result = await f.t.mutation(worker("beginPreparation"), {
      ...replacement,
      epoch: lease.epoch,
      commandId: original._id,
      sequence: original.sequence,
    });
    assert.deepEqual(result, { kind: "failed", reason: "source_unavailable" });
    const session = await f.receipt(f.args.sessionId);
    assert.equal(
      session.committedIntent.kind,
      "manual",
    );
    if (promoted)
      assert.equal(
        session.committedIntent.revision,
        original.controlTarget.source.revision,
      );
    assert.equal(
      (await f.receipt(original._id)).preparationExpiresAt,
      original.preparationExpiresAt,
    );
  });
