import { progressingRenderer, trackedPublication } from "./_broadcastRendererFixture";
import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { createProofWorker as createEventWorker, syntheticInputs } from '../../scripts/event-proof-fixtures.mjs';
import { admittedBeforeAcquisition, drainReceiptCallbacks, fixture, worker } from "./_eventBroadcastWorkerFixture";

it('Stop supersedes an in-flight progress report without fencing the owner before acknowledgement', async () => {
  const f = await admittedBeforeAcquisition();
  const lease = await f.t.mutation(worker('acquireSession'), f.args);
  const request = {...f.args, epoch: lease.epoch};
  const stop = await f.owner.mutation(api.events.stopEventMediaWorker, {currentSlug:f.event.slug,sessionId:f.args.sessionId});
  const report = {...request,intentSequence:0,outputId:f.output.outputId,state:'hold',outputMs:1000,publishing:true};
  assert.deepEqual(await f.t.mutation(worker('observeProgram'), report), {kind:'superseded'});
  assert.equal((await f.t.mutation(worker('observeProgram'), {...report,epoch:lease.epoch-1})).kind,'fenced');
  assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.status,'stopping');
  const claims = await f.t.mutation(worker('claimCommands'), request);
  const command = claims.commands.find(row=>row._id===stop.stopCommandId)!;
  await f.t.mutation(worker('acknowledgeCommand'), {...request,commandId:command._id,sequence:command.sequence,outcome:'succeeded',observedState:'ended'});
  assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.status,'ended');
});
for (const startClaimed of [false, true])
  it(`confirmed Cut followed by older Start keeps current worker publishing (claimed=${startClaimed})`, async () => {
    const f = await fixture();
    let time = 0,
      publishing = false,
      stops = 0;
    const acknowledgments: any[] = [];
    const renderer = {
      start: async () => {},
      stop: async () => {},
      subscribe: () => () => {},
      reconcileSources: async () => {},
      getInputs: () => [],
      selectSource: () => false,
      hold: () => {},
      getState: () => ({ running: true, outputMs: time + 1 }),
    };
    const runtime = createEventWorker({
      identity: { ...f.args },
      renderer,
      clock: () => time,
      inputs: syntheticInputs(async (s: any) => s.publicUrl), checkEnabled: async () => true,
      outputs: {
        start: async () => {
          publishing = true;
        },
        stop: async () => {},
        stopNow: () => {
          stops++;
          publishing = false;
        },
        getState: () => ({ publishing }),
      },
      control: async (name: string, args: any) => {
        const result = await f.t.mutation(worker(name), args);
        if (name === "acknowledgeCommand")
          acknowledgments.push({ args, result });
        return result;
      },
    });
    try {
      await runtime.start();
      if (startClaimed) {
        publishing = false;
        time += 1000;
        await runtime.tick();
        assert.equal(
          (await f.t.run(({ db }) => db.get(f.scheduled.startCommandId!)))
            ?.status,
          "claimed",
        );
        assert.equal(acknowledgments.length, 0);
        publishing = true;
      }
      const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
        currentSlug: f.event.slug,
        type: "switch_hold",
        idempotencyKey: "cut",
      });
      for (let i = 0; i < 3; i++) {
        time += 1000;
        await runtime.tick();
        assert.equal(runtime.getState().stopped, false);
        assert.equal(publishing, true);
      }
      assert.equal(stops, 0);
      assert.equal(acknowledgments[0].args.commandId, cut.commandId);
      assert.equal(acknowledgments[0].result.kind, "ok");
      const start = acknowledgments.find(
        (row) => row.args.commandId === f.scheduled.startCommandId,
      );
      assert.equal(start.result.kind, "superseded");
      const session = await f.t.run(({ db }) => db.get(f.args.sessionId));
      assert.equal(session?.committedIntent?.kind, "slate");
      assert.equal(session?.status, "hold");
      assert.equal(
        (await f.t.run(({ db }) => db.get(f.scheduled.startCommandId!)))
          ?.status,
        "cancelled",
      );
    } finally {
      await runtime.stop();
    }
  });

function receiptGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function ordinaryReceiptRuntime(
  intercept?: (
    name: string,
    args: any,
    next: () => Promise<any>,
  ) => Promise<any>,
) {
  const f = await fixture();
  const { createEventWorker: createRuntime } =
    await import("../../workers/restream/event-worker.mjs");
  let time = 0,
    outputMs = 1000,
    renewals = 0;
  const { outputs, stopCount } = trackedPublication();
  const calls: { name: string; args: any; result?: any }[] = [];
  const runtime = createRuntime({
    identity: { ...f.args },
    clock: () => time,
    inputs: syntheticInputs(),
    checkEnabled: async () => true,
    renderer: progressingRenderer(() => ++outputMs),
    outputs,
    control: async (name: string, args: any) => {
      const call: any = { name, args: structuredClone(args) };
      calls.push(call);
      if (name === "renewSession") renewals++;
      const next = async () => {
        const result = await f.t.mutation(worker(name), args);
        call.result = result;
        return result;
      };
      return intercept ? intercept(name, args, next) : next();
    },
  });
  await runtime.start();
  return {
    ...f,
    runtime,
    calls,
    counts: () => ({ stops: stopCount(), renewals }),
    setOutput: (value: number) => {
      outputMs = value;
    },
    tick: async (elapsed = 1000) => {
      time += elapsed;
      await runtime.tick();
      await drainReceiptCallbacks();
    },
    command: (id: any) => f.t.run(({ db }) => db.get(id)),
    admin: () =>
      f.owner.mutation(api.events.queueEventMediaCommand, {
        currentSlug: f.event.slug,
        type: "publish_current_public_watch_link",
        idempotencyKey: crypto.randomUUID(),
      }),
  };
}
async function delayFirstAcknowledgement() {
  const gate = receiptGate();
  let first = true;
  const f = await ordinaryReceiptRuntime(async (name, _args, next) => {
    if (name === "acknowledgeCommand" && first) {
      first = false;
      await gate.promise;
    }
    return next();
  });
  return { gate, f };
}

it("ordinary receipts serialize behind delayed Start while renewal and Cut remain independent", async () => {
  const { gate, f } = await delayFirstAcknowledgement();
  try {
    const admin = await f.admin();
    await f.tick();
    assert.deepEqual(
      f.calls
        .filter((c) => c.name === "acknowledgeCommand")
        .map((c) => c.args.commandId),
      [f.scheduled.startCommandId],
    );
    await f.tick(5000);
    await f.tick(5000);
    assert.equal(f.counts().renewals, 1);
    assert.equal(f.counts().stops, 0);
    const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "switch_hold",
      idempotencyKey: "ordinary-race-cut",
    });
    for (let i = 0; i < 4; i++) await f.tick(0);
    assert.equal((await f.command(cut.commandId))?.status, "succeeded");
    assert.equal(f.runtime.getState().committedIntent.kind, "slate");
    gate.resolve();
    await drainReceiptCallbacks();
    for (let i = 0; i < 4; i++) await f.tick(0);
    assert.equal(
      (await f.command(f.scheduled.startCommandId))?.status,
      "cancelled",
    );
    assert.equal((await f.command(admin.commandId))?.status, "cancelled");
    assert.equal(f.counts().stops, 0);
  } finally {
    gate.resolve();
    await f.runtime.stop();
  }
});
it("ordinary Start evidence blocks a newer report until its delayed acknowledgement commits", async () => {
  const { gate, f } = await delayFirstAcknowledgement();
  try {
    const admin = await f.admin();
    await f.tick();
    await f.tick();
    assert.equal(
      f.calls.filter((c) => c.name === "observeProgram").length,
      0,
      "newer observation must not overtake frozen receipt",
    );
    gate.resolve();
    await drainReceiptCallbacks();
    await f.tick();
    assert.equal(
      (await f.command(f.scheduled.startCommandId))?.status,
      "succeeded",
    );
    await f.tick();
    assert.equal((await f.command(admin.commandId))?.status, "failed");
    assert.deepEqual(
      f.calls
        .filter((c) => c.name === "acknowledgeCommand")
        .map((c) => c.args.commandId),
      [f.scheduled.startCommandId, admin.commandId],
    );
    assert.equal(f.counts().stops, 0);
  } finally {
    gate.resolve();
    await f.runtime.stop();
  }
});
for (const committed of [false, true])
  it(`ordinary acknowledgement preserves exact payload after lost reply (committed=${committed})`, async () => {
    let first = true;
    const f = await ordinaryReceiptRuntime(async (name, args, next) => {
      if (name === "acknowledgeCommand" && first) {
        first = false;
        if (committed) await next();
        throw Error("response lost");
      }
      return next();
    });
    try {
      await f.tick();
      await f.tick();
      await f.tick();
      const acks = f.calls.filter((c) => c.name === "acknowledgeCommand");
      assert.equal(acks.length, 2);
      assert.deepEqual(
        acks[1].args,
        acks[0].args,
        "ambiguous outcome must retry exact fingerprint",
      );
      assert.equal(
        (await f.command(f.scheduled.startCommandId))?.status,
        "succeeded",
      );
      assert.equal(acks[1].result.duplicate, committed);
      const admin = await f.admin();
      await f.tick();
      await f.tick();
      assert.equal((await f.command(admin.commandId))?.status, "failed");
      assert.equal(f.counts().stops, 0);
    } finally {
      await f.runtime.stop();
    }
  });
it("explicit stale Start reply is reconciled with continued claims and refreshed encoded evidence", async () => {
  const { gate, f } = await delayFirstAcknowledgement();
  try {
    await f.tick();
    const original = f.calls.find((c) => c.name === "acknowledgeCommand")!;
    await f.t.mutation(worker("observeProgram"), {
      ...f.args,
      epoch: 1,
      intentSequence: 0,
      outputMs: 5000,
      state: "hold",
      outputId: f.output.outputId,
      publishing: true,
    });
    f.setOutput(6000);
    gate.resolve();
    await drainReceiptCallbacks();
    assert.equal(original.result.kind, "superseded");
    assert.equal(
      (await f.command(f.scheduled.startCommandId))?.status,
      "claimed",
    );
    await f.tick();
    await f.tick();
    assert.equal(
      (await f.command(f.scheduled.startCommandId))?.status,
      "succeeded",
    );
    const retry = f.calls.filter((c) => c.name === "acknowledgeCommand")[1];
    assert.ok(retry.args.outputMs > original.args.outputMs);
    const admin = await f.admin();
    await f.tick();
    await f.tick();
    assert.equal((await f.command(admin.commandId))?.status, "failed");
    assert.equal(f.counts().stops, 0);
  } finally {
    gate.resolve();
    await f.runtime.stop();
  }
});
it("unsupported ordinary admin fails without successful media evidence or program mutation", async () => {
  const f = await ordinaryReceiptRuntime();
  try {
    await f.tick();
    await f.tick();
    const before = await f.t.run(({ db }) => db.get(f.output.programId));
    const admin = await f.admin();
    await f.tick();
    await f.tick();
    const ack = f.calls.find(
      (c) =>
        c.name === "acknowledgeCommand" && c.args.commandId === admin.commandId,
    )!;
    assert.equal(ack.args.outcome, "failed");
    assert.equal(ack.args.observedState, undefined);
    assert.equal(ack.args.observedSourceId, undefined);
    assert.equal(ack.args.outputMs, undefined);
    assert.equal((await f.command(admin.commandId))?.status, "failed");
    const after = await f.t.run(({ db }) => db.get(f.output.programId));
    assert.equal(after?.state, before?.state);
    assert.equal(after?.currentSourceId, before?.currentSourceId);
    assert.equal(after?.currentOutputId, before?.currentOutputId);
    assert.equal(f.counts().stops, 0);
  } finally {
    await f.runtime.stop();
  }
});
it("Return to auto may promote before Start reply and superseded Start remains retryable until settled", async () => {
  const startGate = receiptGate(),
    controlGate = receiptGate();
  let first = true;
  let returnId: any;
  const f = await ordinaryReceiptRuntime(async (name, args, next) => {
    if (name === "acknowledgeCommand") {
      if (first) {
        first = false;
        await startGate.promise;
      } else if (args.commandId === returnId) await controlGate.promise;
    }
    return next();
  });
  try {
    await f.tick();
    const returned = await f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "set_automatic_mode",
      idempotencyKey: "overtake-start",
    });
    returnId = returned.commandId;
    for (let i = 0; i < 4; i++) await f.tick(0);
    assert.equal((await f.command(returnId))?.controlPhase, "promoting");
    assert.equal(f.runtime.getState().committedIntent.kind, "automatic");
    startGate.resolve();
    await drainReceiptCallbacks();
    assert.equal(
      f.calls.find(
        (c) =>
          c.name === "acknowledgeCommand" &&
          c.args.commandId === f.scheduled.startCommandId,
      )?.result.kind,
      "superseded",
    );
    assert.equal(
      (await f.command(f.scheduled.startCommandId))?.status,
      "claimed",
    );
    controlGate.resolve();
    await drainReceiptCallbacks();
    for (let i = 0; i < 4; i++) await f.tick();
    assert.equal((await f.command(returnId))?.status, "succeeded");
    assert.equal(
      (await f.command(f.scheduled.startCommandId))?.status,
      "cancelled",
    );
    assert.equal(f.counts().stops, 0);
    const admin = await f.admin();
    await f.tick();
    await f.tick();
    assert.equal((await f.command(admin.commandId))?.status, "failed");
  } finally {
    startGate.resolve();
    controlGate.resolve();
    await f.runtime.stop();
  }
});
it("terminal Stop fences publication while ordinary Start acknowledgement is unresolved", async () => {
  const { gate, f } = await delayFirstAcknowledgement();
  try {
    await f.tick();
    await f.owner.mutation(api.events.stopEventMediaWorker, {
      currentSlug: f.event.slug,
      sessionId: f.args.sessionId,
    });
    await f.tick();
    assert.equal(f.runtime.getState().stopped, true);
    assert.equal(f.counts().stops, 1);
    gate.resolve();
    await drainReceiptCallbacks();
    assert.equal(f.counts().stops, 1);
  } finally {
    gate.resolve();
    await f.runtime.stop();
  }
});
