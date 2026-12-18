import assert from "node:assert/strict";
import { it } from "node:test";
import { createOperatorControl } from "../../workers/restream/operator-control.mjs";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { createProofWorker as createEventWorker, syntheticInputs } from '../../scripts/event-proof-fixtures.mjs';
import { validateSourceEndpoint, isPublicIPv4 } from "../../workers/restream/source-relay.mjs";
import { bridgeToken, drainReceiptCallbacks, fixture, runtimeFixture, worker } from "./_eventBroadcastWorkerFixture";

it("automatic recovery preserves an early Next cursor instead of replaying the scheduled interval",()=>{
 const operator=createOperatorControl({control:async()=>({kind:"ok"}),renderer:{hold:()=>{}},inputs:{}});
 operator.applyConfiguration({epoch:1,intentSequence:5,committedIntent:{kind:"automatic"},lineupCursor:{sourceId:"nova",revision:1,slotKey:"nova-slot"},sources:[{id:"aurora",revision:1},{id:"nova",revision:1}],slots:[{slotKey:"aurora-slot",sourceId:"aurora",available:true,startAt:0,endAt:30000},{slotKey:"nova-slot",sourceId:"nova",available:true,startAt:30000,endAt:60000}],policy:{}});
 assert.equal(operator.getState().current?.sourceId,"nova");
 assert.equal(operator.getState().committedIntent.kind,"automatic");
});
it("direct-media EOF holds output while retrying durable completion and ignores a late reply", async () => {
    let ended = true, holds = 0, calls = 0, reply: (value: unknown) => void = () => {};
    const source = { id: "file", revision: 1, input: { kind: "direct_media", url: "https://example.com/video.mp4" } };
    const config = { epoch: 1, intentSequence: 2, committedIntent: { kind: "manual", sourceId: "file", revision: 1 }, sources: [source], slots: [], policy: {}, sessionDeadline: 100000 };
    const operator = createOperatorControl({
        clock: () => 1000,
        renderer: { hold: () => holds++, getInputs: () => [{ source: { sourceId: "file", revision: 1, slotKey: "manual-file" }, getObservation: () => ({ ended }) }], reconcileSources: () => {} },
        inputs: { reconcile: () => {}, readySources: () => [] },
        control: async (name: string) => { assert.equal(name, "completeSource"); calls++; return new Promise(resolve => { reply = resolve; }); },
    });
    operator.applyConfiguration(config);
    operator.advance({ epoch: 1, scheduleNow: 1000, commands: [], state: {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.ok(holds > 0);
    operator.advance({ epoch: 1, scheduleNow: 1000, commands: [], state: {} });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    operator.applyConfiguration({ ...config, intentSequence: 3, committedIntent: { kind: "slate" } });
    reply({ kind: "ok", intentSequence: 4 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(operator.getState().intentSequence, 3);
    assert.equal(operator.getState().current, undefined);
});
it("pre-show schedules twenty minutes before the event and cancellation settles the queued start", async () => {
    const { t, owner, event, output } = await fixture();
    const startAt = Date.now() + 45 * 60_000;
    await t.run(({ db }) => db.patch(event.eventId, { startAt }));
    const status = await owner.query(api.events.getEventMediaControlStatus, { currentSlug: event.slug });
    assert.equal(status.preShowStartAt, startAt - 20 * 60_000);
    const scheduled = await owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: event.slug, schedulePreShow: true });
    assert.equal(scheduled.scheduledStartAt, status.preShowStartAt);
    assert.equal(scheduled.readyDeadlineAt, scheduled.scheduledStartAt + 3 * 60_000);
    assert.equal(await t.mutation(api.events.claimEventMediaWorkerCommand, { bridgeToken, workerId: "bridge" }), null);
    const sessionId = scheduled.sessionId;
    const cut = await owner.mutation(api.events.queueEventMediaCommand, {
        currentSlug: event.slug, type: "switch_hold", idempotencyKey: "cut-before-scheduled-dispatch",
    });
    assert.equal(cut.status, "queued");
    assert.equal((await owner.mutation(api.events.stopEventMediaWorker, { currentSlug: event.slug, sessionId })).status, "ended");
    const state = await t.run(async ({ db }) => ({
        session: await db.get(sessionId),
        program: await db.get(output.programId),
        commands: await db.query("eventMediaCommands").withIndex("by_sessionId_status_createdAt", q => q.eq("sessionId", sessionId)).collect(),
    }));
    assert.equal(state.session?.workerTaskStatus, "stopped");
    assert.equal(state.session?.pendingControlCommandId, undefined);
    assert.equal(state.program?.activeSessionId, undefined);
    assert.equal(state.program?.state, "ready");
    assert.deepEqual(state.program?.publicLinks, [{ platform: "browser", url: "https://example.test/watch", label: "Browser watch link" }]);
    assert.equal(state.commands.find(command => command._id === cut.commandId)?.status, "cancelled");
    assert.equal(state.commands.find(command => command.commandType === "start_program")?.status, "cancelled");
    await t.run(({ db }) => db.patch(event.eventId, { startAt: Date.now() + 10 * 60_000 }));
    await assert.rejects(owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: event.slug, schedulePreShow: true }), /pre-show time has passed/);
});
it("refresh supplies authoritative slots and expires removed sources without extending authority", async () => {
    const { t, args, event, output } = await fixture();
    const ids = await t.run(async ({ db }) => {
        const slot = await db.insert("eventSlots", { eventId: event.eventId, position: 0, startAt: Date.now() - 1000, displayLabel: "DJ", roleLabel: "DJ", sourceType: "manual", sourceLabel: "Owner", confidence: 1, reviewState: "confirmed", updatedAt: Date.now() });
        const source = await db.insert("eventMediaSources", { programId: output.programId, eventId: event.eventId, key: "dj", position: 0, type: "vrcdn_link", purpose: "program", state: "ready", label: "DJ", eventSlotId: slot, publicUrl: "https://stream.vrcdn.live/live/dj.live.ts", createdAt: Date.now(), updatedAt: Date.now() });
        return { slot, source };
    });
    const lease = await t.mutation(worker("acquireSession"), args);
    assert.equal(typeof lease.serverNow, "number");
    assert.ok(lease.configuration.sessionDeadline > lease.serverNow);
    const request = { ...args, epoch: lease.epoch };
    const fresh = await t.mutation(worker("refreshConfiguration"), request);
    assert.equal(fresh.configuration.slots[0].slotKey, ids.slot);
    assert.equal(fresh.configuration.slots[0].sourceId, ids.source);
    await t.run(({ db }) => db.patch(ids.source, { state: "disabled" }));
    const revoked = await t.mutation(worker("refreshConfiguration"), request);
    assert.equal(revoked.configuration.slots[0].available, false);
    assert.equal((await t.run(({ db }) => db.get(args.sessionId)))?.leaseExpiresAt, lease.expiresAt);
});
it("autonomous observations are fenced and cannot claim live without actual encoded output", async () => {
    const { t, args, output } = await fixture();
    const lease = await t.mutation(worker("acquireSession"), args);
    const request = { ...args, epoch: lease.epoch };
    await assert.rejects(t.mutation(worker("observeProgram"), { ...request, state: "live", outputMs: 0, publishing: false }), /progress|publish/i);
    assert.equal((await t.mutation(worker("observeProgram"), { ...request, intentSequence:0,outputId:output.outputId,state: "hold", outputMs: 200, publishing: true })).kind, "ok");
    await t.run(({ db }) => db.patch(args.sessionId, { leaseExpiresAt: Date.now() - 1 }));
    assert.equal((await t.mutation(worker("observeProgram"), { ...request, intentSequence:0,outputId:output.outputId,state: "hold", outputMs: 300, publishing: true })).kind, "fenced");
});
it("worker only acknowledges encoded slot and source, then ignores command replay", async () => {
    const f = runtimeFixture();
    await f.worker.start();
    f.command();
    await f.worker.tick();
    assert.equal(f.counts().ackCount, 0);
    f.encoded();
    await f.worker.tick();
    assert.equal(f.counts().ackCount, 1);
    f.command();
    await f.worker.tick();
    assert.equal(f.counts().selections, 1);
});
it("independent monotonic watchdog fences publication despite pending request and wall clock skew", async () => {
    const f = runtimeFixture();
    await f.worker.start();
    f.advance(30000);
    f.worker.watchdog();
    assert.equal(f.counts().fenced, 1);
    assert.equal(f.worker.getState().stopped, true);
});
it("kill switch failure fences output and no sender fails closed", async () => {
    const f = runtimeFixture({ checkEnabled: async () => { throw Error("unavailable"); } });
    await assert.rejects(f.worker.start());
    assert.equal(f.counts().fenced, 1);
    const missing = runtimeFixture({ outputs: undefined });
    await assert.rejects(missing.worker.start(), /sender/i);
});
it("refresh revocation holds current and removes decoder", async () => {
    const f = runtimeFixture();
    await f.worker.start();
    f.command();
    f.encoded();
    await f.worker.tick();
    f.config.slots[0].available = false;
    f.config.sources = [];
    await f.worker.tick();
    assert.notEqual(f.worker.getState().current?.available, true);
});
it("source boundary refuses metadata, local networks, arbitrary hosts, credentials and unsupported Twitch", () => {
    for (const url of ['http://169.254.169.254/latest', 'https://127.0.0.1/feed', 'file:///etc/passwd', 'https://twitch.tv/dj', 'https://evil.test/a', 'https://user:secret@stream.vrcdn.live/live/dj.live.ts'])
        assert.throws(() => validateSourceEndpoint(url));
    assert.equal(validateSourceEndpoint('https://stream.vrcdn.live/live/dj.live.ts').hostname, 'stream.vrcdn.live');
    for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '0.0.0.0', '100.64.0.1', '::1'])
        assert.equal(isPublicIPv4(ip), false);
    assert.equal(isPublicIPv4('8.8.8.8'), true);
});
it("policy retains media permission, custom silence and automatic command sequencing without calibration env", async () => {
    const { t, owner, event, args } = await fixture();
    const previous = process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED;
    process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED = "false";
    try {
        const configure = makeFunctionReference<"mutation">('events:configureEventBroadcastPolicy');
        await assert.rejects(t.mutation(configure, { currentSlug: event.slug, policy: { maxOverrunMs: 1000 } }), /authenticat|signed/i);
        const silence = { thresholdDb: -75, durationMs: 20_000 };
        await owner.mutation(configure, { currentSlug: event.slug, policy: { silence } });
        await owner.mutation(configure, { currentSlug: event.slug, policy: { maxOverrunMs: 1000 } });
        const lease = await t.mutation(worker('acquireSession'), args);
        assert.deepEqual(lease.configuration.policy, { silence, maxOverrunMs: 1000 });
        await owner.mutation(configure, { currentSlug: event.slug, policy: {} });
        const fresh = await t.mutation(worker('refreshConfiguration'), { ...args, epoch: lease.epoch });
        assert.deepEqual(fresh.configuration.policy, { silence });
        const command = await owner.mutation(api.events.queueEventMediaCommand, { idempotencyKey:crypto.randomUUID(), currentSlug: event.slug, type: 'set_automatic_mode' as never });
        assert.equal(command.status, 'queued');
    } finally {
        if (previous === undefined) delete process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED;
        else process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED = previous;
    }
});
it("acquire and refresh default missing and empty stored policy despite legacy false calibration env", async () => {
    const { t, args, output } = await fixture();
    const previous = process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED;
    process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED = "false";
    try {
        await t.run(({ db }) => db.patch(output.programId, { broadcastPolicy: undefined }));
        const lease = await t.mutation(worker('acquireSession'), args);
        assert.deepEqual(lease.configuration.policy, { silence: { thresholdDb: -90, durationMs: 15_000 } });
        await t.run(({ db }) => db.patch(output.programId, { broadcastPolicy: {} }));
        const fresh = await t.mutation(worker('refreshConfiguration'), { ...args, epoch: lease.epoch });
        assert.deepEqual(fresh.configuration.policy, lease.configuration.policy);
    } finally {
        if (previous === undefined) delete process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED;
        else process.env.VRDEX_EVENT_BROADCAST_SILENCE_CALIBRATED = previous;
    }
});
it("transactional dispatch admission is idempotent and enforces global cap", async () => {
    const { t, args } = await fixture();
    process.env.VRDEX_EVENT_BROADCAST_MAX_CONCURRENT = '1';
    const admit = { bridgeToken, eventId: args.eventId, sessionId: args.sessionId, dispatchId: 'dispatch-a' };
    assert.equal((await t.mutation(worker('admitDispatch'), admit)).granted, true);
    assert.equal((await t.mutation(worker('admitDispatch'), admit)).granted, true);
    assert.equal((await t.mutation(worker('admitDispatch'), { ...admit, dispatchId: 'dispatch-b' })).granted, false);
    const other = await t.run(async ({ db }) => { const old = (await db.get(args.sessionId))!; const { _id, _creationTime, ...row } = old; return db.insert('eventMediaSessions', { ...row, dispatchId: undefined }); });
    assert.equal((await t.mutation(worker('admitDispatch'), { ...admit, sessionId: other, dispatchId: 'other' })).granted, false);
    delete process.env.VRDEX_EVENT_BROADCAST_MAX_CONCURRENT;
});
it("hold current retains encoded source while slate holds and automatic resumes", async () => {
    const f = runtimeFixture();
    await f.worker.start();
    f.command();
    f.encoded();
    await f.worker.tick();
    const before = f.counts().holds;
    f.command('hold_current', 2);
    await f.worker.tick();
    assert.equal(f.counts().holds, before);
    assert.equal(f.worker.getState().mode, 'manual');
    f.command('set_automatic_mode', 3);
    await f.worker.tick();
    assert.equal(f.worker.getState().mode, 'automatic');
    f.command('switch_hold', 4);
    await f.worker.tick();
    assert.ok(f.counts().holds > before);
    assert.equal(f.worker.getState().mode, 'hold');
    f.slate(); await f.worker.tick();
    assert.equal(f.worker.getState().mode, 'hold');
});
it("maximum session duration fences even while the calendar and lease continue", async () => {
    const f = runtimeFixture({ maxSessionMs: 500 });
    await f.worker.start();
    f.advance(500);
    f.worker.watchdog();
    assert.equal(f.counts().fenced, 1);
});
it("initial slot prepares then switches only from decoded readiness at its start", async () => {
    const f = runtimeFixture();
    f.config.slots[0].startAt = 1000;
    await f.worker.start();
    await f.worker.tick();
    assert.equal(f.counts().selections, 0);
    f.observations.set('slot-a', { slotKey: 'slot-a', sourceId: 'a', ready: true, progressing: true, observedAt: 0 });
    await f.worker.tick();
    assert.equal(f.counts().selections, 0);
    f.advance(1000);
    f.observations.get('slot-a').observedAt = 1000;
    await f.worker.tick();
    assert.equal(f.worker.getState().current?.slotKey, 'slot-a');
});
it("output factory receives authorized configuration only after lease acquisition", async () => {
    let received: any;
    const f = runtimeFixture({ outputs: undefined, createOutputs: ({ configuration }: any) => { received = configuration; return { start: async () => { }, enqueue: () => { }, getState: () => ({ publishing: true }), stopNow: () => { }, stop: async () => { } }; } });
    await f.worker.start();
    assert.equal(received.outputId, 'out');
    await f.worker.stop();
});
it("watchdog does not wait for a blocked refresh or decoder shutdown", async () => {
    let release: (value: any) => void = () => { };
    const f = runtimeFixture({ controlFilter: (name: string, args: any, base: any) => name === 'refreshConfiguration' ? new Promise(resolve => { release = resolve; }) : base(name, args) });
    await f.worker.start();
    const tick = f.worker.tick();
    await new Promise(resolve => setImmediate(resolve));
    f.advance(30000);
    f.worker.watchdog();
    assert.equal(f.counts().fenced, 1);
    release({ granted: false });
    await tick;
    assert.equal(f.worker.getState().stopped, true);
});
it("samples observation time after reading advancing decoder observations", async () => {
    let now = 100;
    const f = runtimeFixture({ clock: () => now++, observationClock: () => now++ });
    await f.worker.start();
    f.observations.set('slot-a', { slotKey: 'slot-a', sourceId: 'a', ready: true, progressing: true });
    await f.worker.tick();
    assert.equal(f.worker.getState().current?.slotKey, 'slot-a');
});
it("authorized performer refresh preserves repeated slots and removes revoked public links", async () => {
    const { t, args, event } = await fixture();
    const person = await t.run(async ({ db }) => {
        const id = await db.insert('profiles', { slug: 'repeat-dj', displayName: 'DJ', sortName: 'dj', aliases: [], tags: [], claimState: 'unclaimed', publicationState: 'published', publicSurfacingState: 'public', creationSource: 'community', updatedAt: Date.now(), profileType: 'person', person: { roleTags: [] }, outboundLinks: [{ type: 'other', label: 'Stream', source: 'owner_authored', url: 'vrcdn:alpha' }] });
        for (let position = 0; position < 2; position++)
            await db.insert('eventSlots', { eventId: event.eventId, position, startAt: Date.now() + position * 60000, personProfileId: id, selectedStreamId: 'alpha', displayLabel: 'DJ', roleLabel: 'DJ', sourceType: 'manual', sourceLabel: 'Owner', confidence: 1, reviewState: 'confirmed', updatedAt: Date.now() });
        return id;
    });
    const lease = await t.mutation(worker('acquireSession'), args);
    assert.equal(lease.configuration.slots.length, 2);
    assert.notEqual(lease.configuration.slots[0].slotKey, lease.configuration.slots[1].slotKey);
    assert.notEqual(lease.configuration.slots[0].sourceId, lease.configuration.slots[1].sourceId);
    assert.ok(lease.configuration.slots.every((s: any) => s.available));
    await t.run(({ db }) => db.patch(person, { outboundLinks: [] }));
    const refresh = await t.mutation(worker('refreshConfiguration'), { ...args, epoch: lease.epoch });
    assert.ok(refresh.configuration.slots.every((s: any) => !s.available));
    assert.equal(refresh.configuration.sources.length, 0);
});
it("same source ID with a changed URL cannot acknowledge the old encoded input", async () => {
    const f = runtimeFixture();
    await f.worker.start();
    f.command();
    await f.worker.tick();
    f.config.sources[0].publicUrl = 'https://stream.vrcdn.live/live/replacement.live.ts';
    f.encoded();
    await f.worker.tick();
    assert.equal(f.counts().successfulAckCount, 0);
});
it("changing or revoking selected destination fences the old sender", async () => {
    const f = runtimeFixture();
    await f.worker.start();
    f.config.outputId = 'different';
    await f.worker.tick();
    assert.equal(f.counts().fenced, 1);
});
it("stopping a still-authorized worker reports terminal error after fencing publication", async () => {
    const states: string[] = [];
    const f = runtimeFixture({ controlFilter: (name: string, args: any, base: any) => {
            if (name === 'observeProgram')
                states.push(args.state);
            return base(name, args);
        } });
    await f.worker.start();
    await f.worker.stop();
    assert.equal(f.counts().fenced, 1);
    assert.ok(states.includes('error'));
});
it("manual source selection supports an authorized source without an authored slot", async () => {
    const f = runtimeFixture();
    f.config.slots = [];
    f.observations.clear();
    f.observations.set('manual-a',{slotKey:'manual-a',sourceId:'a',revision:1,ready:true,progressing:true,observedAt:0});
    await f.worker.start();
    f.command();
    await f.worker.tick();
    assert.equal(f.worker.getState().committedIntent.kind, 'manual');
    assert.equal(f.counts().ackCount, 0);
    f.encoded('manual-a'); await f.worker.tick();
    assert.equal(f.worker.getState().current?.sourceId, 'a');
    assert.equal(f.worker.getState().mode, 'manual');
    await f.worker.tick();
    assert.equal(f.worker.getState().current?.available, true);
});
it("replacement runtime restores acknowledged manual source without a schedule slot", async () => {
    const f = runtimeFixture();
    f.config.slots = [];
    f.config.mode = 'manual';
    f.config.currentSourceId = 'a';
    await f.worker.start();
    assert.equal(f.worker.getState().current?.sourceId, 'a');
    assert.equal(f.worker.getState().mode, 'manual');
});
it('I1 response latency cannot advance preparation or promotion before server boundaries', async () => {
    let f: ReturnType<typeof runtimeFixture>;
    let backendNow = 900, receipt = 950;
    f = runtimeFixture({ controlFilter: async (name: string, args: any, base: any) => {
            if (name === 'refreshConfiguration') {
                f.advance(receipt);
                return { granted: true, serverNow: backendNow, configuration: f.config };
            }
            return base(name, args);
        } });
    f.config.slots[0].startAt = 1000;
    await f.worker.start();
    f.advance(800);
    f.observations.set('slot-a', { slotKey: 'slot-a', sourceId: 'a', ready: true, progressing: true, observedAt: 950 });
    await f.worker.tick();
    assert.equal(f.counts().selections, 0);
    backendNow = 1000;
    receipt = 1050;
    await f.worker.tick();
    assert.equal(f.counts().selections, 1);
});
it('I1 network latency cannot warm a later slot earlier than the two-minute window', async () => {
    let f: ReturnType<typeof runtimeFixture>;
    f = runtimeFixture({ controlFilter: async (name: string, args: any, base: any) => {
            if (name === 'refreshConfiguration') {
                f.advance(950);
                return { granted: true, serverNow: 900, configuration: f.config };
            }
            return base(name, args);
        } });
    f.config.slots[0].available = false;
    f.config.sources.push({ id: 'b', eventSlotId: 'slot-b', publicUrl: 'https://stream.vrcdn.live/live/b.live.ts', type: 'vrcdn_link' });
    f.config.slots.push({ slotKey: 'slot-b', sourceId: 'b', startAt: 121000, available: true });
    await f.worker.start();
    f.advance(800);
    await f.worker.tick();
    assert.equal(f.counts().prepared, 0);
});
it("kill-switch authority refresh tolerates a delayed poll without extending its ten-second hard deadline", async () => {
    let reads = 0;
    const f = runtimeFixture({ checkEnabled: async () => { reads++; return true; } });
    await f.worker.start();
    f.advance(8000); await f.worker.tick();
    // The next poll is delayed beyond the original ten-second deadline. A fresh
    // successful check before that deadline should have renewed kill-switch authority.
    f.advance(10500); f.worker.watchdog();
    assert.equal(f.worker.getState().stopped, false);
    assert.equal(reads, 2);
    // No more successful checks: the independent watchdog must still fence at 10s.
    f.advance(18000); f.worker.watchdog();
    assert.equal(f.worker.getState().stopped, true);
    assert.equal(f.counts().fenced, 1);
});
it('current decoder recovers while its unready successor is being prepared', async () => {
    const f = runtimeFixture();
    f.config.currentSourceId = 'a';
    f.config.slots[0].endAt = 10000;
    f.config.sources.push({ id: 'b', eventSlotId: 'slot-b', publicUrl: 'https://stream.vrcdn.live/live/b.live.ts', type: 'vrcdn_link' });
    f.config.slots.push({ slotKey: 'slot-b', sourceId: 'b', startAt: 10000, available: true });
    f.observations.set('a', { sourceId: 'a', slotKey: 'slot-a', ready: true, progressing: true, observedAt: 0, audioLevelDb: -24 });
    await f.worker.start();
    await f.worker.tick();
    assert.equal(f.counts().selections, 1, 'healthy current must be restored while next decoder prepares');
    assert.equal(f.worker.getState().current?.sourceId, 'a');
    assert.equal(f.counts().ackCount, 0, 'preparation does not acknowledge a new slot');
    await f.worker.stop();
});

it('R2F3 primary invalid setup fences without further renewal, optional invalid setup stays isolated', async () => {
  for(const primaryInvalid of [true,false]) {
    let renewals=0,stops=0;
    const f=runtimeFixture({outputs:{start:async()=>{},stopNow:()=>{stops++;},stop:async()=>{},enqueue:()=>{},getState:()=>({publishing:!primaryInvalid,destinations:[{outputId:'out',status:primaryInvalid?'invalid_setup':'publishing'},{outputId:'optional',status:'invalid_setup'}]})},controlFilter:(name:string,args:any,next:any)=>{if(name==='renewSession')renewals++;return next(name,args);}});
    await f.worker.start().catch(()=>{});
    f.encoded(); await f.worker.tick();
    assert.equal(f.worker.getState().stopped,primaryInvalid);
    f.advance(6000);await f.worker.tick();f.advance(11000);await f.worker.tick();
    assert.equal(renewals,primaryInvalid?0:1);
    assert.equal(stops,primaryInvalid?1:0);
    await f.worker.stop();
  }
});
it('R2F3 primary startup deadline fences even without a claimed start command, transient startup recovers',async()=>{
  for(const recover of [false,true]) {
    let publishing=false,stops=0;
    const f=runtimeFixture({outputs:{start:async()=>{},stopNow:()=>{stops++;},stop:async()=>{},enqueue:()=>{},getState:()=>({publishing})}});
    await f.worker.start();
    for(const now of [5000,10000,14000,16000]) {f.advance(now);if(recover&&now===14000){publishing=true;f.encoded();}await f.worker.tick();}
    assert.equal(f.worker.getState().stopped,!recover);assert.equal(stops,recover?0:1);await f.worker.stop();
  }
});


it('a three-second observation timeout recovers while authority remains valid', async () => {
  let fail = true, observations = 0;
  const metrics: Record<string, unknown>[] = [];
  const f = runtimeFixture({requestTimeoutMs:3000, metric:(value:Record<string,unknown>)=>metrics.push(value),
    controlFilter: (name:string,args:unknown,next:(name:string,args:unknown)=>Promise<unknown>) => {
      if (name === "observeProgram") {
        observations++;
        if (fail) return new Promise(()=>{});
      }
      return next(name,args);
    }});
  try {
    await f.worker.start(); f.encoded();
    await f.worker.tick();
    assert.equal(f.worker.getState().stopped,false);
    assert.equal(f.counts().fenced,0);
    assert.deepEqual(metrics.filter(m=>m.event==="event_worker_control_failure").map(m=>[m.operation,m.category,m.retrying]),[["observeProgram","timeout",true]]);
    fail=false; f.advance(1000); f.encoded(); await f.worker.tick();
    assert.ok(observations>=2);
    assert.equal(f.worker.getState().stopped,false);
  } finally { await f.worker.stop(); }
});


for (const kind of ['lease','kill-switch','session-deadline']) it(`transient control failures never extend ${kind} authority`, async () => {
  const metrics: Record<string,unknown>[] = [];
  const f=runtimeFixture({requestTimeoutMs:20,maxSessionMs:kind==='session-deadline'?5000:43200000,metric:(m:Record<string,unknown>)=>metrics.push(m),
    controlFilter:(name:string,args:unknown,next:(name:string,args:unknown)=>Promise<any>)=>{
      if(name==='observeProgram')return new Promise(()=>{});
      if(name==='acquireSession' && kind==='lease')return next(name,args).then(r=>({...r,expiresAt:6000}));
      return next(name,args);
    }});
  try{
    await f.worker.start();f.encoded();await f.worker.tick();assert.equal(f.worker.getState().stopped,false);
    f.advance(kind==='lease'?5750:kind==='kill-switch'?10000:5000);f.worker.watchdog();
    assert.equal(f.worker.getState().stopped,true);
    assert.equal(metrics.find(m=>m.event==='event_worker_authority_expired')?.authority,kind);
  }finally{await f.worker.stop();}
});

for (const operation of ['refreshConfiguration','claimCommands','observeProgram']) it(`explicit ${operation} refusal fences immediately`, async()=>{
  const metrics:Record<string,unknown>[]=[];
  const f=runtimeFixture({metric:(m:Record<string,unknown>)=>metrics.push(m),controlFilter:(name:string,args:unknown,next:(name:string,args:unknown)=>Promise<unknown>)=>name===operation?Promise.resolve({granted:false,accepted:false}):next(name,args)});
  try{await f.worker.start();f.encoded();await f.worker.tick();assert.equal(f.worker.getState().stopped,true);assert.equal(metrics.find(m=>m.event==='event_worker_control_failure')?.retrying,false);}
  finally{await f.worker.stop();}
});

it('kill-switch false and operator Stop still fence after a transient observation failure',async()=>{
  for(const stop of ['kill-switch','operator']){
    let fail=true,enabled=true;
    const f=runtimeFixture({requestTimeoutMs:20,checkEnabled:async()=>enabled,controlFilter:(name:string,args:unknown,next:(name:string,args:unknown)=>Promise<unknown>)=>fail&&name==='observeProgram'?new Promise(()=>{}):next(name,args)});
    try{await f.worker.start();f.encoded();await f.worker.tick();assert.equal(f.worker.getState().stopped,false);fail=false;
      if(stop==='operator'){f.config.stopped=true;f.advance(1000);}else{enabled=false;f.advance(5000);}
      await f.worker.tick();assert.equal(f.worker.getState().stopped,true);
    }finally{await f.worker.stop();}
  }
});


it('failure diagnostics cannot prevent a hard authority fence',async()=>{
  const f=runtimeFixture({metric:(m:Record<string,unknown>)=>{if(m.event==='event_worker_control_failure')throw Error('diagnostic unavailable');},controlFilter:(name:string,args:unknown,next:(name:string,args:unknown)=>Promise<unknown>)=>name==='refreshConfiguration'?Promise.resolve({granted:false}):next(name,args)});
  try{await f.worker.start();await f.worker.tick();assert.equal(f.worker.getState().stopped,true);assert.equal(f.counts().fenced,1);}finally{await f.worker.stop();}
});


it('a late control response cannot revive publication after watchdog expiry',async()=>{
  let complete!: (value:unknown)=>void;
  const response=new Promise(resolve=>{complete=resolve;});
  const f=runtimeFixture({controlFilter:(name:string,args:unknown,next:(name:string,args:unknown)=>Promise<unknown>)=>name==='observeProgram'?response:next(name,args)});
  try{
    await f.worker.start();f.encoded();const tick=f.worker.tick();await drainReceiptCallbacks();
    f.advance(10000);f.worker.watchdog();assert.equal(f.worker.getState().stopped,true);
    complete({accepted:true});await tick;assert.equal(f.worker.getState().stopped,true);assert.equal(f.counts().fenced,1);
  }finally{complete({accepted:true});await f.worker.stop();}
});

for (const stoppedInRefresh of [true, false]) for (const transientBeforeStop of [false, true]) it(`operator Stop settles before exit (refresh stopped=${stoppedInRefresh}, prior transient=${transientBeforeStop})`, async () => {
  const f = await fixture();
  let publishing = true, stopRequested = false, tickFinished = false, injectTimeout = false, elapsed = 0;
  let releaseAck!: () => void;
  const ackGate = new Promise<void>(resolve => { releaseAck = resolve; });
  const runtime = createEventWorker({
    identity: {...f.args},
    clock: () => elapsed,
    control: async (name: string, args: Record<string, unknown>) => {
      if (name === "observeProgram" && injectTimeout) {
        injectTimeout = false;
        throw new DOMException("Worker operation timed out", "TimeoutError");
      }
      if (name === "acknowledgeCommand" && args.observedState === "ended") await ackGate;
      const result = await f.t.mutation(worker(name), args);
      // A Stop arriving just after refresh is first visible in the claimed batch.
      if (name === "refreshConfiguration" && stopRequested && !stoppedInRefresh)
        return {...result, configuration:{...result.configuration, stopped:false}};
      return result;
    },
    renderer: {start:async()=>{},stop:async()=>{},subscribe:()=>()=>{},reconcileSources:async()=>{},getInputs:()=>[],hold:()=>{},getState:()=>({running:true,outputMs:1000})},
    outputs: {start:async()=>{},stop:async()=>{},stopNow:()=>{publishing=false;},enqueue:()=>{},getState:()=>({publishing})},
    inputs: syntheticInputs(async()=>undefined), checkEnabled:async()=>true,
  });
  try {
    await runtime.start();
    await runtime.tick();
    await drainReceiptCallbacks();
    if (transientBeforeStop) {
      injectTimeout = true;
      await runtime.tick();
      assert.equal(runtime.getState().stopped,false);
      elapsed = 1000;
    }
    const stop = await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
    stopRequested = true;
    const tick = runtime.tick().then(() => { tickFinished = true; });
    await drainReceiptCallbacks();
    assert.equal(publishing,false);
    assert.equal(runtime.getState().stopped,true);
    assert.equal(tickFinished,false);
    releaseAck();
    await tick;
    const state = await f.t.run(async ({db}) => ({session:await db.get(f.args.sessionId),command:await db.get(stop.stopCommandId)}));
    assert.equal(state.command?.status,'succeeded');
    assert.equal(state.session?.status,'ended');
  } finally { releaseAck(); await runtime.stop(); }
});
