import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";

import * as workerFunctions from "../../convex/eventMediaWorker";
import { fixture, worker } from "./_eventBroadcastWorkerFixture";

async function measuredWorker(
  f: Awaited<ReturnType<typeof fixture>>,
  name: keyof typeof workerFunctions,
  args: any,
) {
  let rows = 0;
  const queries: any[] = [];
  const result = await f.t.run(async (ctx) => {
    function queryProxy(query: any, entry: any): any {
      return new Proxy(query, {
        get(target, key) {
          if (["collect", "take", "first", "unique"].includes(String(key)))
            return async (...args: any[]) => {
              const value = await target[key](...args);
              const count = Array.isArray(value) ? value.length : value ? 1 : 0;
              rows += count;
              entry.rows += count;
              entry.operations.push(String(key));
              return value;
            };
          if (["withIndex", "filter", "order"].includes(String(key)))
            return (...args: any[]) => {
              if (key === "withIndex") entry.index = args[0];
              return queryProxy(target[key](...args), entry);
            };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }
    const db = new Proxy(ctx.db, {
      get(target, key) {
        if (key === "query")
          return (table: string) => {
            const entry = { table, rows: 0, index: undefined, operations: [] };
            queries.push(entry);
            return queryProxy(target.query(table as never), entry);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return (workerFunctions[name] as any)._handler({ ...ctx, db }, args);
  });
  return { result, rows, queries };
}
it("R7F3 completed command history does not increase polling or acknowledgement reads", async () => {
  const f = await fixture();
  const lease = await f.t.mutation(worker("acquireSession"), f.args),
    request = { ...f.args, epoch: lease.epoch };
  await f.t.run(async ({ db }) => {
    await db.patch(f.scheduled.startCommandId!, { status: "succeeded" });
    for (let i = 0; i < 2000; i++)
      await db.insert("eventMediaCommands", {
        programId: f.output.programId,
        eventId: f.event.eventId,
        sessionId: f.args.sessionId,
        sequence: i + 2,
        commandType: "hold_current",
        status: "succeeded",
        actorSurface: "worker",
        publicFallbackLinks: [],
        createdAt: i,
        updatedAt: i,
      });
    await db.patch(f.args.sessionId, { nextCommandSequence: 2002 });
  });
  const queued = await f.owner.mutation(api.events.queueEventMediaCommand, { idempotencyKey:crypto.randomUUID(),
    currentSlug: f.event.slug,
    type: "hold_current",
  });
  const claimed = await measuredWorker(f, "claimCommands", request);
  assert.equal(claimed.result.commands.length, 1);
  assert.equal(claimed.result.commands[0]._id, queued.commandId);
  assert(claimed.rows < 100, `poll read ${claimed.rows} rows`);
  const receipt={...request,commandId:queued.commandId,sequence:claimed.result.commands[0].sequence};
  await f.t.mutation(worker("beginPreparation"),receipt);
  await f.t.mutation(worker("promoteOperation"),{...receipt,target:claimed.result.commands[0].controlTarget});
  const ack = await measuredWorker(f, "acknowledgeCommand", {
    ...request,intentSequence:receipt.sequence,outputMs:100,observedState:"hold",observedOutputId:f.output.outputId,
    commandId: queued.commandId,
    sequence: claimed.result.commands[0].sequence,
    outcome: "succeeded",
  });
  assert.equal(ack.result.kind, "ok");
  assert(ack.rows < 12, `ack read ${ack.rows} rows`);
});
it("R7F4 acquisition ignores large terminal and expired nonterminal histories", async () => {
  const f = await fixture();
  await f.t.run(async ({ db }) => {
    for (let i = 0; i < 2000; i++)
      await db.insert("eventMediaSessions", {
        programId: f.output.programId,
        eventId: f.event.eventId,
        status: i % 3 === 0 ? "ended" : i % 3 === 1 ? "error" : "starting",
        leaseExpiresAt: i % 3 === 2 ? Date.now() - 1000 : Date.now() + 60000,
        createdAt: i,
        updatedAt: i,
      });
  });
  const measured = await measuredWorker(f, "acquireSession", f.args);
  assert.equal(measured.result.granted, true);
  assert(measured.rows < 50, `acquire read ${measured.rows} rows`);
});
it("R7F3 bounded polling leaves legacy and sessionless controls untouched", async () => {
  const f = await fixture();
  const lease = await f.t.mutation(worker("acquireSession"), f.args),
    request = { ...f.args, epoch: lease.epoch };
  const ids = await f.t.run(async ({ db }) => {
    await db.patch(f.scheduled.startCommandId!, { status: "succeeded" });
    const result = [];
    for (let i = 0; i < 95; i++)
      result.push(
        await db.insert("eventMediaCommands", {
          programId: f.output.programId,
          eventId: f.event.eventId,
          sessionId: i % 2 ? f.args.sessionId : undefined,
          commandType: "hold_current",
          status: i % 3 ? "queued" : "claimed",
          actorSurface: "worker",
          publicFallbackLinks: [],
          createdAt: i,
          updatedAt: i,
        }),
      );
    return result;
  });
  const newer = await f.owner.mutation(api.events.queueEventMediaCommand, { idempotencyKey:crypto.randomUUID(),
    currentSlug: f.event.slug,
    type: "set_automatic_mode",
  });
  assert.equal((await f.t.run(({db})=>db.get(newer.commandId)))?.sequence,2);
  for(let poll=0;poll<3;poll++) {
    const measured=await measuredWorker(f,"claimCommands",request);
    assert(measured.rows<100);assert.deepEqual(measured.result.commands.map((c:{_id:string})=>c._id),[newer.commandId]);
  }
  for(const id of ids)assert.equal((await f.t.run(({db})=>db.get(id)))?.sequence,undefined);
});
it("R7F3 future pending head blocks later claims and earlier pending rows block out-of-order acknowledgements", async () => {
  const f = await fixture();
  const lease = await f.t.mutation(worker("acquireSession"), f.args),
    request = { ...f.args, epoch: lease.epoch };
  const ids = await f.t.run(async ({ db }) => {
    await db.patch(f.scheduled.startCommandId!, { status: "succeeded" });
    const base = {
      programId: f.output.programId,
      eventId: f.event.eventId,
      sessionId: f.args.sessionId,
      commandType: "mark_source_live",
      status: "queued" as const,
      actorSurface: "worker" as const,
      publicFallbackLinks: [],
      createdAt: 0,
      updatedAt: 0,
    };
    return [
      await db.insert("eventMediaCommands", {
        ...base,
        sequence: 2,
        availableAt: Date.now() + 60000,
      }),
      await db.insert("eventMediaCommands", { ...base, sequence: 3 }),
    ];
  });
  assert.equal(
    (await measuredWorker(f, "claimCommands", request)).result.commands.length,
    0,
  );
  await f.t.run(({ db }) => db.patch(ids[0], { availableAt: 0 }));
  const claimed = (await measuredWorker(f, "claimCommands", request)).result
    .commands;
  assert.deepEqual(
    claimed.map((c: any) => c._id),
    ids,
  );
  assert.deepEqual(
    (await f.t.mutation(worker("claimCommands"), request)).commands.map(
      (c: any) => c._id,
    ),
    ids,
    "unacknowledged batch replays in order",
  );
  const ack = (index: number) =>
    measuredWorker(f, "acknowledgeCommand", {
      ...request,
      commandId: ids[index],
      sequence: index + 2,
      outcome: "succeeded",
    });
  assert.equal((await ack(1)).result.accepted, false);
  assert.equal((await ack(0)).result.accepted, true);
  assert.equal((await ack(1)).result.accepted, true);
});
for (const status of [
  "scheduled",
  "starting",
  "live",
  "hold",
  "fallback",
  "stopping",
] as const)
  it(`R7F4 bounded ${status} siblings exclude an unexpired owner despite inconsistent pointer`, async () => {
    const f = await fixture();
    const siblings = await f.t.run(async ({ db }) => {
      const ids = [];
      for (let i = 0; i < 25; i++)
        ids.push(
          await db.insert("eventMediaSessions", {
            programId: f.output.programId,
            eventId: f.event.eventId,
            status,
            workerId: `sibling-${i}`,
            epoch: 1,
            leaseExpiresAt: Date.now() + 60000,
            createdAt: i,
            updatedAt: i,
          }),
        );
      await db.patch(f.output.programId, { activeSessionId: f.args.sessionId });
      return ids;
    });
    const denied = await measuredWorker(f, "acquireSession", f.args);
    assert.equal(denied.result.granted, false);
    assert(denied.rows < 20);
    await f.t.run(async ({ db }) => {
      for (const id of siblings)
        await db.patch(id, { leaseExpiresAt: Date.now() - 1 });
    });
    const allowed = await measuredWorker(f, "acquireSession", f.args);
    assert.equal(allowed.result.granted, true);
    assert(allowed.rows < 50);
  });
