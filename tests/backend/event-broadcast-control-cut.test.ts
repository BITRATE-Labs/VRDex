import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { controlFixture, worker } from "./_eventBroadcastControlFixture";

it("ack then Cut leaves old observation superseded and Cut bypasses future ordinary heads", async () => {
  const f = await controlFixture();
  const c = await f.take();
  await f.begin(c.commandId);
  await f.promote(c.commandId);
  await f.ack(c.commandId);
  await f.t.run((ctx) =>
    ctx.db.insert("eventMediaCommands", {
      programId: f.output.programId,
      eventId: f.event.eventId,
      sessionId: f.args.sessionId,
      commandType: "hold_current",
      status: "claimed",
      sequence: 999,
      availableAt: Date.now() + 60000,
      publicFallbackLinks: [],
      actorSurface: "worker",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_hold",
    idempotencyKey: "cut",
  });
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "manual");
  const claims = await f.t.mutation(worker("claimCommands"), f.args);
  assert.equal(claims.commands[0]._id, cut.commandId);
  assert.equal((await f.ack(c.commandId)).kind, "superseded");
  assert.equal(
    (await f.receipt(f.args.sessionId)).committedIntent.kind,
    "slate",
  );
  const r = await f.receipt(cut.commandId);
  await f.begin(cut.commandId);
  assert.equal(
    (
      await f.ack(cut.commandId, {
        intentSequence: r.sequence,
        observedSourceId: null,
        sourceRevision: undefined,
        slotKey: undefined,
        observedState: "hold",
        outputMs: 200,
      })
    ).kind,
    "ok",
  );
  const confirmed = await f.receipt(f.args.sessionId);
  assert.equal(confirmed.broadcastMode, "hold");
  assert.equal((await f.ack(c.commandId)).kind, "superseded");
  assert.deepEqual(await f.receipt(f.args.sessionId), confirmed);
});
it("late Start observation cannot overwrite a committed Cut", async () => {
  const f = await controlFixture();
  await f.t.mutation(worker("claimCommands"), f.args);
  await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_hold",
    idempotencyKey: "cut",
  });
  const c = await f.receipt(f.scheduled.startCommandId);
  const before = await f.receipt(f.args.sessionId);
  assert.equal(
    (
      await f.t.mutation(worker("acknowledgeCommand"), {
        ...f.args,
        commandId: c._id,
        sequence: c.sequence,
        outcome: "succeeded",
        intentSequence: 0,
        outputMs: 100,
        observedSourceId: f.sourceId,
        sourceRevision: 1,
        slotKey: `manual-${f.sourceId}`,
        observedState: "live",
        observedOutputId: f.output.outputId,
      })
    ).kind,
    "superseded",
  );
  assert.deepEqual(await f.receipt(f.args.sessionId), before);
});
it("Cut and Stop remain claimable beyond an ordinary batch backlog", async () => {
  const f = await controlFixture();
  await f.t.run(async ({ db }) => {
    for (let i = 0; i < 45; i++)
      await db.insert("eventMediaCommands", {
        programId: f.output.programId,
        eventId: f.event.eventId,
        sessionId: f.args.sessionId,
        commandType: "mark_source_live",
        status: "queued",
        sequence: 10 + i,
        availableAt: Date.now() + 60000,
        publicFallbackLinks: [],
        actorSurface: "worker",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
  });
  const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_hold",
    idempotencyKey: "cut",
  });
  assert.equal(
    (await f.t.mutation(worker("claimCommands"), f.args)).commands[0]._id,
    cut.commandId,
  );
  await f.owner.mutation(api.events.stopEventMediaWorker, {
    currentSlug: f.event.slug,
    sessionId: f.args.sessionId,
  });
  assert.equal(
    (await f.t.mutation(worker("claimCommands"), f.args)).commands[0]
      .commandType,
    "stop_program",
  );
});
it("Cut confirmation requires the persisted worker receipt budget", async () => {
  const f = await controlFixture();
  const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_hold",
    idempotencyKey: "cut",
  });
  const evidence = {
    observedSourceId: null,
    sourceRevision: undefined,
    slotKey: undefined,
    observedState: "hold",
  };
  assert.equal((await f.ack(cut.commandId, evidence)).kind, "superseded");
  assert.equal(
    (await f.receipt(f.args.sessionId)).pendingControlCommandId,
    cut.commandId,
  );
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, undefined);
  await f.begin(cut.commandId);
  assert.equal((await f.ack(cut.commandId, evidence)).kind, "ok");
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "hold");
});
for (const commandType of ["start_program", "mark_source_live"] as const)
  it(`confirmed Cut supersedes older ${commandType} receipt without accepting its evidence`, async () => {
    const f = await controlFixture();
    const commandId =
      commandType === "start_program"
        ? f.scheduled.startCommandId!
        : await f.t.run(({ db }) =>
            db.insert("eventMediaCommands", {
              programId: f.output.programId,
              eventId: f.event.eventId,
              sessionId: f.args.sessionId,
              commandType,
              sequence: 2,
              status: "queued",
              publicFallbackLinks: [],
              actorSurface: "worker",
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }),
          );
    await f.t.mutation(worker("claimCommands"), f.args);
    const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "switch_hold",
      idempotencyKey: "cut",
    });
    await f.begin(cut.commandId);
    assert.equal(
      (
        await f.ack(cut.commandId, {
          observedSourceId: null,
          sourceRevision: undefined,
          slotKey: undefined,
          observedState: "hold",
        })
      ).kind,
      "ok",
    );
    const before = await f.receipt(f.args.sessionId);
    assert.equal(before.broadcastMode, "hold");
    const command = await f.receipt(commandId);
    const late = {
      ...f.args,
      commandId,
      sequence: command.sequence,
      outcome: "succeeded",
      intentSequence: 0,
      outputMs: 200,
      observedSourceId: f.sourceId,
      sourceRevision: 1,
      slotKey: `manual-${f.sourceId}`,
      observedOutputId: f.output.outputId,
      observedState: "live",
    };
    assert.deepEqual(await f.t.mutation(worker("acknowledgeCommand"), late), {
      kind: "superseded",
    });
    assert.deepEqual(await f.receipt(f.args.sessionId), before);
    const settled = await f.receipt(commandId);
    assert.equal(settled.status, "cancelled");
    assert.equal(settled.controlOutcome, "superseded");
    assert.equal(settled.observedSourceId, undefined);
    assert.deepEqual(await f.t.mutation(worker("acknowledgeCommand"), late), {
      kind: "superseded",
    });
    assert.deepEqual(await f.receipt(commandId), settled);
    assert.equal(
      (await f.t.mutation(worker("claimCommands"), f.args)).commands.some(
        (c: any) => c._id === commandId,
      ),
      false,
    );
    assert.equal(
      (
        await f.t.mutation(worker("acknowledgeCommand"), {
          ...late,
          epoch: f.args.epoch - 1,
        })
      ).accepted,
      false,
    );
    await f.t.run(({ db }) =>
      db.patch(f.output.outputId, { state: "disabled" }),
    );
    assert.deepEqual(await f.t.mutation(worker("acknowledgeCommand"), late), {
      kind: "fenced",
      reason: "destination",
    });
    await f.t.run(({ db }) => db.patch(f.output.outputId, { state: "active" }));
    await f.owner.mutation(api.events.stopEventMediaWorker, {
      currentSlug: f.event.slug,
      sessionId: f.args.sessionId,
    });
    assert.deepEqual(await f.t.mutation(worker("acknowledgeCommand"), late), {
      kind: "fenced",
      reason: "stopped",
    });
    const stop = (await f.t.mutation(worker("claimCommands"), f.args))
      .commands[0];
    assert.equal(stop.commandType, "stop_program");
    assert.equal(
      (
        await f.t.mutation(worker("acknowledgeCommand"), {
          ...f.args,
          commandId: stop._id,
          sequence: stop.sequence,
          outcome: "succeeded",
          observedState: "ended",
          observedSourceId: null,
        })
      ).accepted,
      true,
    );
  });
