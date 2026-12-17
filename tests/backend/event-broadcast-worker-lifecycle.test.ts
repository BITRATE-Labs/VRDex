import { fixtureCapacityResolver } from "../scripts/_event-allocation-fixture.mjs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { getFunctionName } from "convex/server";
import { api } from "../../convex/_generated/api";
import { createProofWorker as createEventWorker, syntheticInputs } from '../../scripts/event-proof-fixtures.mjs';
import { claimAndProcess, refreshSessions } from '../../scripts/event-media-ecs-bridge.mjs';
import {
  admittedBeforeAcquisition,
  bridgeToken,
  drainReceiptCallbacks,
  fixture,
  worker,
} from "./_eventBroadcastWorkerFixture";

it('I4 terminal media retains capacity and bridge reconciliation until process stop is confirmed', async () => {
    const f = await fixture();
    await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: f.args.sessionId, dispatchId: 'first' });
    await f.t.mutation(worker('recordDispatchedTask'), { bridgeToken, sessionId: f.args.sessionId, dispatchId: 'first', taskArn: 'task-first', taskDefinitionArn: 'definition-first' });
    const lease = await f.t.mutation(worker('acquireSession'), f.args);
    await f.t.mutation(worker('observeProgram'), { ...f.args, epoch: lease.epoch, state: 'error', outputMs: 10, publishing: false });
    const second = await f.t.run(async ({ db }) => { const old = (await db.get(f.args.sessionId))!; const { _id, _creationTime, ...row } = old; const id = await db.insert('eventMediaSessions', { ...row, status: 'scheduled', dispatchId: undefined, workerTaskId: undefined, workerTaskDefinitionArn: undefined, workerTaskStatus: undefined, epoch: undefined }); await db.patch(old.programId, { activeSessionId: id }); return id; });
    const admission = { bridgeToken, eventId: f.event.eventId, sessionId: second, dispatchId: 'second' };
    assert.equal((await f.t.mutation(worker('admitDispatch'), admission)).granted, false);
    let sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.ok(sessions.some((s: any) => s.sessionId === f.args.sessionId));
    await f.t.mutation(worker('recordProcessStatus'), { bridgeToken, sessionId: f.args.sessionId, taskArn: 'task-first', stopped: true });
    assert.equal((await f.t.mutation(worker('admitDispatch'), admission)).granted, true);
});
it('I4 bridge reconciles terminal tasks and retries task-definition cleanup after failure', async () => {
    const f = await fixture();
    await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: f.args.sessionId, dispatchId: 'cleanup' });
    await f.t.mutation(worker('recordDispatchedTask'), { bridgeToken, sessionId: f.args.sessionId, dispatchId: 'cleanup', taskArn: 'task-cleanup', taskDefinitionArn: 'definition-cleanup' });
    await f.t.run(({ db }) => db.patch(f.args.sessionId, { status: 'error' }));
    const client = { query: (ref: any, args: any) => f.t.query(ref, args), mutation: (ref: any, args: any) => f.t.mutation(ref, args) };
    const config = { bridgeToken, workerId: 'bridge', cluster: 'local-test' };
    let attempts = 0;
    const runAws = async (_config: any, args: string[]) => {
        if (args[1] === 'describe-tasks')
            return { tasks: [{ taskArn: 'task-cleanup', lastStatus: 'STOPPED' }] };
        assert.equal(args[1], 'deregister-task-definition');
        if (++attempts === 1)
            throw Error('transient cleanup failure');
        return {};
    };
    await refreshSessions(client, config, runAws);
    let sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.ok(sessions.some((s: any) => s.sessionId === f.args.sessionId));
    await refreshSessions(client, config, runAws);
    assert.equal(attempts, 2);
    sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.equal(sessions.length, 0);
    assert.equal((await f.t.mutation(worker('recordProcessStatus'), { bridgeToken, sessionId: f.args.sessionId, taskArn: 'task-cleanup', stopped: false })).accepted, false);
});
it('I4 ambiguous terminal launch remains visible and reserved without a task ARN', async () => {
    const f = await fixture();
    await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: f.args.sessionId, dispatchId: 'ambiguous' });
    await f.t.run(({ db }) => db.patch(f.args.sessionId, { status: 'error' }));
    const sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.equal(sessions[0].dispatchId, 'ambiguous');
    assert.equal(sessions[0].workerTaskId, undefined);
    assert.equal(sessions[0].workerTaskStatus, 'starting');
});
it('I4 legacy task reservations without process status stay discoverable', async () => {
    const f = await fixture();
    await f.t.run(({ db }) => db.patch(f.args.sessionId, { status: 'error', dispatchId: 'legacy-ambiguous', workerTaskId: 'legacy-task', workerProvider: 'aws_ecs', workerTaskStatus: undefined }));
    const sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.equal(sessions[0]?.workerTaskId, 'legacy-task');
});
async function assertReservedUntilConfirmed(f: Awaited<ReturnType<typeof admittedBeforeAcquisition>>) {
    assert.equal((await f.t.mutation(worker('completeTaskCleanup'), { bridgeToken, sessionId: f.args.sessionId, taskArn: 'managed-task' })).accepted, false);
    assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.dispatchStopConfirmedAt, undefined);
    const second = await f.t.run(async ({ db }) => { const id = await db.insert('eventMediaSessions', { programId: f.output.programId, eventId: f.event.eventId, status: 'scheduled', createdAt: Date.now(), updatedAt: Date.now() }); await db.patch(f.output.programId, { activeSessionId: id }); return id; });
    const admission = { bridgeToken, eventId: f.event.eventId, sessionId: second, dispatchId: 'replacement' };
    assert.equal((await f.t.mutation(worker('admitDispatch'), admission)).granted, false);
    const sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.ok(sessions.some((s: any) => s.sessionId === f.args.sessionId));
    await refreshSessions(f.client, f.config, async (_config: any, args: string[]) => args[1] === 'describe-tasks' ? { tasks: [{ taskArn: 'managed-task', lastStatus: 'STOPPED' }] } : {});
    assert.equal(typeof (await f.t.run(({ db }) => db.get(f.args.sessionId)))?.dispatchStopConfirmedAt, 'number');
    assert.equal((await f.t.mutation(worker('admitDispatch'), admission)).granted, true);
}
it('I4 pre-epoch StopTask failure retains reservation and discovery until DescribeTasks confirms stop', async () => {
    const f = await admittedBeforeAcquisition();
    await f.owner.mutation(api.events.stopEventMediaWorker, { currentSlug: f.event.slug, sessionId: f.args.sessionId });
    let attempted = false;
    await claimAndProcess(f.client, f.config, async (_config: any, args: string[]) => { assert.equal(args[1], 'stop-task'); attempted = true; throw Error('simulated AWS timeout'); });
    assert.ok(attempted);
    assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.epoch, undefined);
    await assertReservedUntilConfirmed(f);
});
it('I4 manual media closure cannot release a running admitted task', async () => {
    const f = await admittedBeforeAcquisition();
    await f.owner.mutation(api.events.markEventMediaWorkerEnded, { currentSlug: f.event.slug, sessionId: f.args.sessionId, status: 'ended' });
    assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.status, 'ended');
    await assertReservedUntilConfirmed(f);
});
it('I4 legacy failure status cannot authorize managed reservation release or cleanup', async () => {
    const f = await admittedBeforeAcquisition();
    await f.t.mutation(api.events.recordEventMediaWorkerBridgeTaskStatus, { bridgeToken, workerId: 'bridge', sessionId: f.args.sessionId, status: 'error', workerTaskStatus: 'failed' });
    assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.workerTaskStatus, 'failed');
    await assertReservedUntilConfirmed(f);
});
it('I4 late task registration survives manual closure before the ARN was recorded', async () => {
    const f = await fixture();
    await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: f.args.sessionId, dispatchId: 'late-registration' });
    await f.owner.mutation(api.events.markEventMediaWorkerEnded, { currentSlug: f.event.slug, sessionId: f.args.sessionId });
    assert.equal((await f.t.mutation(worker('recordDispatchedTask'), { bridgeToken, sessionId: f.args.sessionId, dispatchId: 'late-registration', taskArn: 'late-task', taskDefinitionArn: 'late-definition' })).accepted, true);
    const sessions = await f.t.query(api.events.listEventMediaWorkerBridgeSessions, { bridgeToken, workerId: 'bridge' });
    assert.equal(sessions[0].workerTaskId, 'late-task');
    assert.equal(sessions[0].dispatchStopConfirmedAt, undefined);
});


it('F1 explicit capacity denial terminates the claimed start and permits a fresh operator retry', async () => {
    const f = await fixture();
    const occupied = await f.t.run(({ db }) => db.insert('eventMediaSessions', { programId: f.output.programId, eventId: f.event.eventId, status: 'starting', dispatchId: 'occupied', workerTaskId: 'occupied-task', workerTaskStatus: 'running', createdAt: Date.now(), updatedAt: Date.now() }));
    const client = { mutation: (ref: any, args: any) => f.t.mutation(ref, args) };
    const config = { bridgeToken, workerId: 'bridge', redactValues: [] };
    await claimAndProcess(client, config);
    assert.equal((await f.t.run(({db}) => db.get(f.args.sessionId)))?.status, 'error');
    assert.equal((await f.t.run(({db}) => db.get(f.scheduled.startCommandId!)))?.status, 'failed');
    assert.equal((await f.t.run(({db}) => db.get(occupied)))?.dispatchStopConfirmedAt, undefined);
    await f.t.mutation(worker('recordProcessStatus'), { bridgeToken, sessionId: occupied, taskArn: 'occupied-task', stopped: true });
    const retry = await f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug });
    assert.notEqual(retry.sessionId, f.args.sessionId);
    assert.equal((await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: retry.sessionId, dispatchId: 'retry' })).granted, true);
});
for (const admitted of [false, true]) it(`F1 unknown admission response retains the claimed start (reserved=${admitted})`, async () => {
    const f = await fixture();
    const { getFunctionName } = await import('convex/server');
    const client = { mutation: async (ref: any, args: any) => {
        if (getFunctionName(ref) === 'eventMediaWorker:admitDispatch') {
            if (admitted) await f.t.mutation(ref, args);
            throw Error('response lost');
        }
        return f.t.mutation(ref, args);
    } };
    await claimAndProcess(client, { bridgeToken, workerId: 'bridge', redactValues: [] });
    assert.equal((await f.t.run(({db}) => db.get(f.scheduled.startCommandId!)))?.status, 'claimed');
    await assert.rejects(f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug }), /in progress/);
    assert.equal(await claimAndProcess(client, { bridgeToken, workerId: 'bridge', redactValues: [] }), false);
    const session = await f.t.run(({db}) => db.get(f.args.sessionId));
    assert.equal(Boolean(session?.dispatchId), admitted);
    assert.equal(session?.dispatchStopConfirmedAt, undefined);
});

for (const failure of ['run-task', 'registration-response']) it(`F1 admitted ${failure} failure retains reservation and cannot start twice`, async () => {
    const f = await fixture();
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { getFunctionName } = await import('convex/server');
    const dir = await mkdtemp(join(tmpdir(), 'pr377-aws-fixture-'));
    const cli = join(dir, 'aws-fixture.mjs');
    await writeFile(cli, `
const command = process.argv[3];
if (command === 'register-task-definition') console.log(JSON.stringify({taskDefinition:{taskDefinitionArn:'definition'}}));
else if (command === 'run-task') {
  if (${JSON.stringify(failure)} === 'run-task') process.exit(1);
  console.log(JSON.stringify({tasks:[{taskArn:'task'}]}));
} else process.exit(2);
`);
    const client = { mutation: async (ref: any, args: any) => {
        const result = await f.t.mutation(ref, args);
        if (getFunctionName(ref) === 'eventMediaWorker:recordDispatchedTask') throw Error('registration response lost');
        return result;
    } };
    const config = { bridgeToken, workerId: 'bridge', region: 'us-east-1', redactValues: [], awsCommand: process.execPath, awsCommandArgs:[cli], secretRefMap: {'event-media/vrcdn/main':'test-secret'}, baseEnvironment: {}, subnets: [], securityGroups: [] };
    try {
        await claimAndProcess(client, config, undefined, () => false, { resolveAllocation: fixtureCapacityResolver });
        const session = await f.t.run(({db}) => db.get(f.args.sessionId));
        assert.ok(session?.dispatchId);
        assert.equal(session.dispatchStopConfirmedAt, undefined);
        assert.equal(session.workerTaskId, failure === 'registration-response' ? 'task' : undefined);
        assert.equal((await f.t.run(({db}) => db.get(f.scheduled.startCommandId!)))?.status, 'claimed');
        await assert.rejects(f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug }), /in progress/);
        assert.equal(await claimAndProcess(client, config, undefined, () => false, { resolveAllocation: fixtureCapacityResolver }), false);
    } finally { await rm(dir, {recursive:true, force:true}); }
});
for (const response of [{}, {granted: undefined}, {granted: 'yes'}, null]) it(`F1 malformed admission ${JSON.stringify(response)} retains claimed start`, async () => {
    const f = await fixture();
    const { getFunctionName } = await import('convex/server');
    const client = { mutation: async (ref: any, args: any) => getFunctionName(ref) === 'eventMediaWorker:admitDispatch' ? response : f.t.mutation(ref, args) };
    await claimAndProcess(client, { bridgeToken, workerId: 'bridge', redactValues: [] });
    assert.equal((await f.t.run(({db}) => db.get(f.scheduled.startCommandId!)))?.status, 'claimed');
    await assert.rejects(f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug }), /in progress/);
    assert.equal(await claimAndProcess(client, { bridgeToken, workerId: 'bridge', redactValues: [] }), false);
});

it('R2F1 rejected ordinary output save preserves the active worker configuration and publication', async () => {
  const f=await fixture();
  const save=()=>f.owner.mutation(api.events.configureVrcdnOutput,{currentSlug:f.event.slug,key:'main',label:'Main',credentialRef:'event-media/vrcdn/main',sourceConsentAccepted:true,destinationAuthorityAccepted:true,providerRulesAccepted:true,rightsClearedMediaAccepted:true,playbackLinks:[{platform:'browser',url:'https://example.test/watch'}]});
  await assert.rejects(save(),/session/); // Pending, before any dispatch reservation.
  const controller=createEventWorker({identity:f.args,control:(method:string,request:Record<string,unknown>)=>f.t.mutation(worker(method),request),
    renderer:{start:async()=>{},stop:async()=>{},subscribe:()=>()=>{},reconcileSources:async()=>{},getInputs:()=>[],hold:()=>{},getState:()=>({running:true,outputMs:1000})},
    outputs:{start:async()=>{},stop:async()=>{},stopNow:()=>{},enqueue:()=>{},getState:()=>({publishing:true})},inputs: syntheticInputs(async()=>undefined), checkEnabled:async()=>true});
  try {
    await controller.start();await controller.tick();
    await drainReceiptCallbacks(); // Start settles asynchronously before the save baseline.
    const before=await f.t.run(({db})=>db.get(f.output.outputId));
    await assert.rejects(save(),/session/);
    await controller.tick();
    assert.equal(controller.getState().stopped,false);
    assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.status,'hold');
    assert.deepEqual(await f.t.run(({db})=>db.get(f.output.outputId)),before);
  } finally {await controller.stop();}
});

it('R2F1 confirmed task STOPPED unlocks configuration even after a late failure diagnostic', async()=>{
  const f=await admittedBeforeAcquisition();
  const status=()=>f.owner.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug});
  const diagnoseFailure=()=>f.t.mutation(api.events.recordEventMediaWorkerBridgeTaskStatus,{bridgeToken,workerId:'bridge',sessionId:f.args.sessionId,status:'error',workerTaskStatus:'failed'});
  await diagnoseFailure();
  assert.equal((await status()).outputConfigurationLocked,true);
  await refreshSessions(f.client,f.config,async(_config:any,args:string[])=>args[1]==='describe-tasks'?{tasks:[{taskArn:'managed-task',lastStatus:'STOPPED',containers:[{exitCode:1}]}]}:{});
  const stopped=await f.t.run(({db})=>db.get(f.args.sessionId));
  assert.equal(typeof stopped?.dispatchStopConfirmedAt,'number');
  assert.equal((await status()).outputConfigurationLocked,false);
  // A delayed legacy diagnostic may retain the nonzero-exit label after the
  // authoritative process-stop observation; it must not revive the reservation.
  await diagnoseFailure();
  assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskStatus,'failed');
  assert.equal((await status()).outputConfigurationLocked,false);
  await f.owner.mutation(api.events.configureVrcdnOutput,{currentSlug:f.event.slug,key:'main',label:'Main',credentialRef:'event-media/vrcdn/main',sourceConsentAccepted:true,destinationAuthorityAccepted:true,providerRulesAccepted:true,rightsClearedMediaAccepted:true,playbackLinks:[{platform:'browser',url:'https://example.test/watch'}]});
});

for (const finish of ['observation','process','stop-ack'] as const) it(`R3F1 ${finish} settles session intent without releasing live task capacity`,async()=>{
  const f=await admittedBeforeAcquisition();
  await f.t.run(({db})=>db.patch(f.scheduled.startCommandId!,{status:'queued'}));
  const lease=await f.t.mutation(worker('acquireSession'),f.args), request={...f.args,epoch:lease.epoch};
  await f.owner.mutation(api.events.queueEventMediaCommand,{idempotencyKey:'hold',currentSlug:f.event.slug,type:'hold_current'});
  await f.t.mutation(worker('claimCommands'),request);
  await f.owner.mutation(api.events.queueEventMediaCommand,{idempotencyKey:'cut',currentSlug:f.event.slug,type:'switch_hold'});
  if(finish==='stop-ack') {
    await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
    await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand,{idempotencyKey:'late',currentSlug:f.event.slug,type:'switch_hold'}),/stopp/);
    await f.t.mutation(worker('claimCommands'),request);
  }
  const pendingBefore=(await f.owner.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug})).commands;
  assert(pendingBefore.some(c=>['queued','claimed'].includes(c.status)));
  if(finish==='observation') {
    assert.equal((await f.t.mutation(worker('observeProgram'),{...request,epoch:lease.epoch-1,state:'error',outputMs:0,publishing:false})).accepted,false);
    assert((await f.owner.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug})).commands.some(c=>c.status==='claimed'));
    await f.t.mutation(worker('observeProgram'),{...request,state:'error',outputMs:0,publishing:false});
  } else if(finish==='stop-ack') {
    const stop=pendingBefore.find(c=>c.commandType==='stop_program')!;
    await f.t.mutation(worker('acknowledgeCommand'),{...request,commandId:stop.commandId,sequence:stop.sequence,outcome:'succeeded',observedState:'ended'});
  } else {
    await refreshSessions(f.client,f.config,async(_config:any,args:string[])=>args[1]==='describe-tasks'?{tasks:[{taskArn:'managed-task',lastStatus:'STOPPED',containers:[{exitCode:1}]}]}:{});
  }
  const status=await f.owner.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug});
  assert.equal(status.commands.some(c=>['queued','claimed'].includes(c.status)),false);
  const rows=await f.t.run(({db})=>db.query('eventMediaCommands').withIndex('by_sessionId_sequence',q=>q.eq('sessionId',f.args.sessionId)).collect());
  assert(rows.every(row=>row.completedAt!==undefined));
  if(finish!=='process') {
    assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchStopConfirmedAt,undefined);
    const retry=await f.owner.mutation(api.events.scheduleEventMediaWorker,{currentSlug:f.event.slug,startImmediately:true});
    const admission={bridgeToken,eventId:f.event.eventId,sessionId:retry.sessionId,dispatchId:'retry'};
    assert.equal((await f.t.mutation(worker('admitDispatch'),admission)).granted,false);
    await refreshSessions(f.client,f.config,async(_config:any,args:string[])=>args[1]==='describe-tasks'?{tasks:[{taskArn:'managed-task',lastStatus:'STOPPED',containers:[{exitCode:1}]}]}:{});
    assert.equal((await f.t.mutation(worker('admitDispatch'),admission)).granted,true);
  }
  const settled=await f.t.run(({db})=>db.query('eventMediaCommands').withIndex('by_sessionId_sequence',q=>q.eq('sessionId',f.args.sessionId)).collect());
  await f.t.mutation(worker('recordProcessStatus'),{bridgeToken,sessionId:f.args.sessionId,taskArn:'managed-task',stopped:true});
  assert.deepEqual(await f.t.run(({db})=>db.query('eventMediaCommands').withIndex('by_sessionId_sequence',q=>q.eq('sessionId',f.args.sessionId)).collect()),settled);
});
for (const reserved of [false, true]) it(`R4F5 unusable start settles session without fabricating task stop (reserved=${reserved})`, async () => {
    const f = await fixture();
    if (reserved) await f.t.mutation(worker('admitDispatch'), {bridgeToken,eventId:f.event.eventId,sessionId:f.args.sessionId,dispatchId:'reserved'});
    const pending = await f.owner.mutation(api.events.queueEventMediaCommand, { idempotencyKey:crypto.randomUUID(),currentSlug:f.event.slug,type:'hold_current'});
    const registry = process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON;
    process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON = '[]';
    assert.equal(await f.t.mutation(api.events.claimEventMediaWorkerCommand, {bridgeToken,workerId:'bridge'}), null);
    const session = await f.t.run(({db}) => db.get(f.args.sessionId));
    assert.equal(session?.status, 'error');
    assert.equal(session?.dispatchStopConfirmedAt, undefined);
    assert.equal(session?.dispatchId, reserved ? 'reserved' : undefined);
    assert.equal((await f.t.run(({db}) => db.get(f.output.programId)))?.activeSessionId, undefined);
    for (const id of [pending.commandId,f.scheduled.startCommandId!]) assert.equal((await f.t.run(({db}) => db.get(id)))?.status,'failed');
    process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON = registry;
    if (reserved) {
        const retry = await f.owner.mutation(api.events.scheduleEventMediaWorker, {currentSlug:f.event.slug});
        assert.equal((await f.t.mutation(worker('admitDispatch'), {bridgeToken,eventId:f.event.eventId,sessionId:retry.sessionId,dispatchId:'retry'})).granted,false);
    }
    else assert.notEqual((await f.owner.mutation(api.events.scheduleEventMediaWorker, {currentSlug:f.event.slug})).sessionId,f.args.sessionId);
});
it('R4F6 acquired nonpolling worker Stop reaches exact ECS task and only STOPPED releases capacity', async () => {
    const f = await admittedBeforeAcquisition();
    const lease = await f.t.mutation(worker('acquireSession'),f.args);
    assert.equal(lease.granted,true);
    await f.t.run(({db})=>db.patch(f.scheduled.startCommandId!,{status:'queued'}));
    assert.equal(await f.t.mutation(api.events.claimEventMediaWorkerCommand,{bridgeToken,workerId:'bridge'}),null);
    await f.owner.mutation(api.events.stopEventMediaWorker, {currentSlug:f.event.slug,sessionId:f.args.sessionId});
    const calls:string[][]=[];
    assert.equal(await claimAndProcess(f.client,f.config,async (_config:any,args:string[]) => {calls.push(args);return {};}),true);
    assert.equal(calls.length,1); assert.equal(calls[0][1],'stop-task'); assert.equal(calls[0][calls[0].indexOf('--task')+1],'managed-task');
    assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskStatus,'stopping');
    assert.equal(await claimAndProcess(f.client,f.config,async()=>{throw Error('duplicate stop');}),false);
    await assertReservedUntilConfirmed(f);
});
it('R4F6 worker Stop acknowledgement racing bridge completion preserves sequence and capacity',async()=>{
 const f=await admittedBeforeAcquisition();const lease=await f.t.mutation(worker('acquireSession'),f.args);const request={...f.args,epoch:lease.epoch};
 await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
 const bridge=await f.t.mutation(api.events.claimEventMediaWorkerCommand,{bridgeToken,workerId:'bridge'});
 assert.equal(bridge?.commandType,'stop_program');
 const claimed=await f.t.mutation(worker('claimCommands'),request);const stop=claimed.commands.find((c:any)=>c.commandType==='stop_program');
 assert.equal((await f.t.mutation(worker('acknowledgeCommand'),{...request,commandId:stop._id,sequence:stop.sequence,outcome:'succeeded',observedState:'ended',observedSourceId:null})).accepted,true);
 assert.equal((await f.t.mutation(worker('recordTaskStopRequested'),{bridgeToken,sessionId:f.args.sessionId,taskArn:'wrong-task'})).accepted,false);
 assert.equal((await f.t.mutation(worker('recordTaskStopRequested'),{bridgeToken,sessionId:f.args.sessionId,taskArn:'managed-task'})).accepted,true);
 assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.status,'ended');
 assert.equal((await f.t.run(({db})=>db.get(stop._id)))?.status,'succeeded');
 await assertReservedUntilConfirmed(f);
 assert.equal((await f.t.mutation(worker('recordTaskStopRequested'),{bridgeToken,sessionId:f.args.sessionId,taskArn:'managed-task'})).accepted,true);
 assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskStatus,'stopped');
});

it('R4F5 held task on rejected start retains cleanup intent through revoked credentials',async()=>{
 const f=await fixture();
 await f.t.mutation(worker('admitDispatch'),{bridgeToken,eventId:f.event.eventId,sessionId:f.args.sessionId,dispatchId:'reserved'});
 await f.t.mutation(worker('recordDispatchedTask'),{bridgeToken,sessionId:f.args.sessionId,dispatchId:'reserved',taskArn:'held-task',taskDefinitionArn:'held-definition'});
 process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON='[]';
 assert.equal(await f.t.mutation(api.events.claimEventMediaWorkerCommand,{bridgeToken,workerId:'bridge'}),null);
 const calls:string[][]=[];const client={query:(ref:any,args:any)=>f.t.query(ref,args),mutation:(ref:any,args:any)=>f.t.mutation(ref,args)};
 const config={bridgeToken,workerId:'bridge',cluster:'local-test'};
 const running=async(_config:any,args:string[])=>{calls.push(args);return args[1]==='describe-tasks'?{tasks:[{taskArn:'held-task',lastStatus:'RUNNING'}]}:{};};
 await refreshSessions(client,config,running);await refreshSessions(client,config,running);
 assert.equal(calls.filter(args=>args[1]==='stop-task').length,2);
 assert(calls.filter(args=>args[1]==='stop-task').every(args=>args[args.indexOf('--task')+1]==='held-task'));
 const session=await f.t.run(({db})=>db.get(f.args.sessionId));assert.equal(session?.status,'error');assert.equal(session?.dispatchStopConfirmedAt,undefined);
 await refreshSessions(client,config,async(_config:any,args:string[])=>args[1]==='describe-tasks'?{tasks:[{taskArn:'held-task',lastStatus:'STOPPED'}]}:{});
 assert.equal(typeof (await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchStopConfirmedAt,'number');
});
it('R4F6 failed Stop request is retried against exact task by durable reconciliation',async()=>{
 const f=await admittedBeforeAcquisition();await f.t.mutation(worker('acquireSession'),f.args);
 await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
 await claimAndProcess(f.client,f.config,async()=>{throw Error('AWS timeout');});
 let stops=0;
 await refreshSessions(f.client,f.config,async(_config:any,args:string[])=>{if(args[1]==='describe-tasks')return {tasks:[{taskArn:'managed-task',lastStatus:'RUNNING'}]};assert.equal(args[1],'stop-task');assert.equal(args[args.indexOf('--task')+1],'managed-task');stops++;return {};});
 assert.equal(stops,1);assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchStopConfirmedAt,undefined);
});

it('R4F6 Stop before task registration is enforced when its exact ARN arrives',async()=>{
 const f=await fixture();await f.t.mutation(worker('admitDispatch'),{bridgeToken,eventId:f.event.eventId,sessionId:f.args.sessionId,dispatchId:'late-stop'});
 await f.t.run(({db})=>db.patch(f.scheduled.startCommandId!,{status:'succeeded'}));
 await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
 const client={query:(ref:any,args:any)=>f.t.query(ref,args),mutation:(ref:any,args:any)=>f.t.mutation(ref,args)},config={bridgeToken,workerId:'bridge',cluster:'local-test',redactValues:[]};
 assert.equal(await claimAndProcess(client,config,async()=>{throw Error('No exact task to stop yet');}),true);
 assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchStopConfirmedAt,undefined);
 await f.t.mutation(worker('recordDispatchedTask'),{bridgeToken,sessionId:f.args.sessionId,dispatchId:'late-stop',taskArn:'late-task',taskDefinitionArn:'late-definition'});
 let stopped=false;await refreshSessions(client,config,async(_config:any,args:string[])=>{if(args[1]==='describe-tasks')return {tasks:[{taskArn:'late-task',lastStatus:'RUNNING'}]};assert.equal(args[1],'stop-task');assert.equal(args[args.indexOf('--task')+1],'late-task');stopped=true;return {};});
 assert.equal(stopped,true);assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchStopConfirmedAt,undefined);
});

for(const legacy of [false,true]) it(`R5F2 cleanup failure remains retryable while later task and commands reconcile (legacy=${legacy})`,async()=>{
 const f=await admittedBeforeAcquisition();
 let second:any;
 await f.t.run(async({db})=>{
  await db.patch(f.args.sessionId,{...(legacy?{dispatchId:undefined}:{}),status:'error',updatedAt:Date.now()+1000});
  second=await db.insert('eventMediaSessions',{programId:f.output.programId,eventId:f.event.eventId,status:'stopping',dispatchId:'second',workerProvider:'aws_ecs',workerTaskId:'second-task',workerTaskStatus:'running',stopRequestedAt:Date.now(),createdAt:Date.now(),updatedAt:Date.now()});
 });
 await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:second});
 let failures=true,cleanupAttempts=0,stops=0,claims=0;
 const runAws=async(_config:any,args:string[])=>{
  if(args[1]==='describe-tasks')return {tasks:[{taskArn:'managed-task',lastStatus:'STOPPED',containers:[{exitCode:0}]},{taskArn:'second-task',lastStatus:'RUNNING'}]};
  if(args[1]==='deregister-task-definition'){cleanupAttempts++;if(failures)throw Error('test cleanup throttled');return {};}
  assert.equal(args[1],'stop-task');assert.equal(args[args.indexOf('--task')+1],'second-task');stops++;return {};
 };
 for(let i=0;i<2;i++){
  await refreshSessions(f.client,f.config,runAws);
  if(await claimAndProcess(f.client,f.config,runAws))claims++;
  assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskCleanupPending,true);
 }
 assert.equal(stops,3);assert.equal(claims,1);assert.equal(cleanupAttempts,2);
 failures=false;await refreshSessions(f.client,f.config,runAws);
 assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskCleanupPending,false);
 await refreshSessions(f.client,f.config,runAws);assert.equal(cleanupAttempts,3);
});
for(const terminal of ['ended','error','stop-ack'] as const) it(`R5F4 selected destination follows live/hold and ${terminal} without changing other outputs`,async()=>{
 const f=await admittedBeforeAcquisition();const lease=await f.t.mutation(worker('acquireSession'),f.args),request={...f.args,epoch:lease.epoch};
 const optional=await f.t.run(async({db})=>{const {_id,_creationTime,...output}=(await db.get(f.output.outputId))!;return db.insert('eventMediaOutputs',{...output,key:'other',state:'ready'});});
 const status=()=>f.owner.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug});
 const sourceId=await f.t.run(({db})=>db.insert('eventMediaSources',{programId:f.output.programId,eventId:f.event.eventId,key:'source',position:0,type:'vrcdn_link',purpose:'program',state:'ready',label:'Source',publicUrl:'vrcdn:source_a',revision:1,createdAt:Date.now(),updatedAt:Date.now()}));
 for(const [index,state] of (['live','hold'] as const).entries()){
  const evidence=state==='live'?{sourceId,sourceRevision:1,slotKey:`manual-${sourceId}`} : {};
  assert.equal((await f.t.mutation(worker('observeProgram'),{intentSequence:0,outputId:f.output.outputId,...request,...evidence,state,outputMs:1000+index*2000,publishing:true})).kind,"ok");
  assert.equal((await status()).operationReadiness.activeOutputCount,1);
  const before=await f.t.run(({db})=>db.get(f.output.outputId));assert.equal(before?.state,'active');
  await new Promise(resolve=>setTimeout(resolve,5));await f.t.mutation(worker('observeProgram'),{intentSequence:0,outputId:f.output.outputId,...request,...evidence,state,outputMs:2000+index*2000,publishing:true});
  assert.deepEqual(await f.t.run(({db})=>db.get(f.output.outputId)),before);
 }
 if(terminal==='stop-ack'){
  await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
  const {commands}=await f.t.mutation(worker('claimCommands'),request);const stop=commands.find((c:any)=>c.commandType==='stop_program');
  assert.equal((await f.t.mutation(worker('acknowledgeCommand'),{...request,commandId:stop._id,sequence:stop.sequence,outcome:'succeeded',observedState:'ended',observedOutputId:f.output.outputId})).accepted,true);
 }else assert.equal((await f.t.mutation(worker('observeProgram'),{...request,state:terminal,outputMs:2000,publishing:false})).accepted,true);
 assert.equal((await status()).operationReadiness.activeOutputCount,0);
 assert.equal((await f.t.run(({db})=>db.get(f.output.outputId)))?.state,'ready');
 assert.equal((await f.t.run(({db})=>db.get(optional)))?.state,'ready');
 assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchStopConfirmedAt,undefined);
});

for(const changed of ['disabled','revoked','replacement'] as const) it(`R5F4 terminal observations preserve ${changed} destination authority`,async()=>{
 const f=await admittedBeforeAcquisition();const lease=await f.t.mutation(worker('acquireSession'),f.args),request={...f.args,epoch:lease.epoch};
 await f.t.mutation(worker('observeProgram'),{intentSequence:0,outputId:f.output.outputId,...request,state:'hold',outputMs:1000,publishing:true});
 if(changed==='disabled')await f.t.run(({db})=>db.patch(f.output.outputId,{state:'disabled'}));
 if(changed==='revoked')process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON='[]';
 if(changed==='replacement')await f.t.run(async({db})=>{await db.patch(f.args.sessionId,{status:'ended'});const id=await db.insert('eventMediaSessions',{eventId:f.event.eventId,programId:f.output.programId,outputId:f.output.outputId,status:'live',createdAt:Date.now(),updatedAt:Date.now()});await db.patch(f.output.programId,{activeSessionId:id});});
 const before=await f.t.run(({db})=>db.get(f.output.outputId));
 const result=await f.t.mutation(worker('observeProgram'),{...request,state:'ended',outputMs:0,publishing:false});
 assert.equal(result.accepted,changed!=='replacement');assert.deepEqual(await f.t.run(({db})=>db.get(f.output.outputId)),before);
});
it('R5F4 mismatched destination and stale epoch cannot mark any output active',async()=>{
 const f=await fixture();const lease=await f.t.mutation(worker('acquireSession'),f.args),request={...f.args,epoch:lease.epoch};
 const other=await f.t.run(async({db})=>{const {_id,_creationTime,...output}=(await db.get(f.output.outputId))!;return db.insert('eventMediaOutputs',{...output,key:'other'});});
 for(const args of [{...request,epoch:lease.epoch-1,outputId:f.output.outputId},{...request,outputId:other}])assert.equal((await f.t.mutation(worker('observeProgram'),{intentSequence:0,outputId:f.output.outputId,...args,state:'hold',outputMs:1000,publishing:true})).kind,args.epoch!==lease.epoch?"fenced":"superseded");
 await f.t.mutation(worker('claimCommands'),request);
 assert.equal((await f.t.mutation(worker('acknowledgeCommand'),{...request,commandId:f.scheduled.startCommandId!,sequence:1,outcome:'succeeded',observedState:'live',observedOutputId:other})).accepted,false);
 assert.equal((await f.owner.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug})).operationReadiness.activeOutputCount,0);
});
it('R5F2 cleanup isolation does not swallow backend control failures',async()=>{
 const f=await admittedBeforeAcquisition();
 const client={...f.client,mutation:async()=>{throw Error('control identity failure');}};
 await assert.rejects(refreshSessions(client,f.config,async()=>({tasks:[{taskArn:'managed-task',lastStatus:'STOPPED'}]})),/control identity failure/);
});
it('R5F4 successful command acknowledgements activate output and terminal omission restores ready',async()=>{
 const f=await fixture();const lease=await f.t.mutation(worker('acquireSession'),f.args),request={...f.args,epoch:lease.epoch};
 await f.t.mutation(worker('claimCommands'),request);
 const ack={...request,intentSequence:0,outputMs:100,observedOutputId:f.output.outputId,commandId:f.scheduled.startCommandId!,sequence:1,outcome:'succeeded',observedState:'hold'};
 assert.equal((await f.t.mutation(worker('acknowledgeCommand'),ack)).accepted,true);
 const active=await f.t.run(({db})=>db.get(f.output.outputId));assert.equal(active?.state,'active');
 assert.equal((await f.t.mutation(worker('acknowledgeCommand'),ack)).duplicate,true);assert.deepEqual(await f.t.run(({db})=>db.get(f.output.outputId)),active);
 await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});
 const claimed=await f.t.mutation(worker('claimCommands'),request);const stop=claimed.commands.find((c:any)=>c.commandType==='stop_program');
 const ended={...request,commandId:stop._id,sequence:stop.sequence,outcome:'succeeded',observedState:'ended'};
 assert.equal((await f.t.mutation(worker('acknowledgeCommand'),ended)).accepted,true);assert.equal((await f.t.run(({db})=>db.get(f.output.outputId)))?.state,'ready');
 await f.t.run(async({db})=>{const id=await db.insert('eventMediaSessions',{programId:f.output.programId,eventId:f.event.eventId,outputId:f.output.outputId,status:'live',createdAt:Date.now(),updatedAt:Date.now()});await db.patch(f.output.programId,{activeSessionId:id});await db.patch(f.output.outputId,{state:'active'});});
 assert.equal((await f.t.mutation(worker('acknowledgeCommand'),ended)).duplicate,true);assert.equal((await f.t.run(({db})=>db.get(f.output.outputId)))?.state,'active');
});

for (const priorObservation of [false, true]) it(`R5_REVIEW legacy ${priorObservation ? 'cleanup retry' : 'first stopped observation'} preserves replacement publication`, async () => {
  const f = await admittedBeforeAcquisition();
  await f.t.run(({ db }) => db.patch(f.args.sessionId, { dispatchId: undefined, status: 'error' }));
  let failCleanup = true, attempts = 0, publicationReports = 0;
  const client = { ...f.client, mutation: async (ref: any, args: any) => {
    if (getFunctionName(ref) === 'events:recordEventMediaWorkerBridgeTaskStatus') publicationReports++;
    return f.client.mutation(ref, args);
  } };
  const runAws = async (_config: any, args: string[]) => {
    if (args[1] === 'describe-tasks') return { tasks: [{ taskArn: 'managed-task', lastStatus: 'STOPPED', containers: [{ exitCode: 0 }] }] };
    assert.equal(args[1], 'deregister-task-definition'); attempts++;
    if (failCleanup) throw Error('cleanup throttled');
    return {};
  };
  if (priorObservation) await refreshSessions(client, f.config, runAws);
  const scheduled = await f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug, startImmediately: true });
  const lease = await f.t.mutation(worker('acquireSession'), { ...f.args, sessionId: scheduled.sessionId, epoch: 0 });
  assert.equal(lease.granted, true);
  const request = { ...f.args, sessionId: scheduled.sessionId, epoch: lease.epoch };
  assert.equal((await f.t.mutation(worker('observeProgram'), { intentSequence:0,outputId:f.output.outputId, ...request, state: 'hold', outputMs: 1000, publishing: true })).kind,"ok");
  const publication = () => f.t.run(async ({ db }) => ({ program: await db.get(f.output.programId), output: await db.get(f.output.outputId) }));
  const before = await publication();
  assert.equal(before.program?.activeSessionId, scheduled.sessionId); assert.equal(before.program?.state, 'hold'); assert.equal(before.output?.state, 'active');
  for (let i = 0; i < 2; i++) {
    await refreshSessions(client, f.config, runAws);
    assert.deepEqual(await publication(), before);
    assert.equal(publicationReports, 1, "cleanup retries must not replay publication status");
    assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.workerTaskCleanupPending, true);
    assert.equal((await f.t.mutation(worker('renewSession'), request)).granted, true);
  }
  failCleanup = false;
  await refreshSessions(client, f.config, runAws);
  assert.deepEqual(await publication(), before);
  assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.workerTaskCleanupPending, false);
  assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.workerTaskStatus, 'stopped');
  const cleanedAttempts = attempts;
  await refreshSessions(client, f.config, runAws);
  assert.equal(attempts, cleanedAttempts); assert.deepEqual(await publication(), before);
});

for (const change of ['cancelled','disabled'] as const) it(`pending Stop still fences ${change} authority during a progress report`, async () => {
  const f = await admittedBeforeAcquisition();
  const lease = await f.t.mutation(worker('acquireSession'), f.args);
  await f.owner.mutation(api.events.stopEventMediaWorker, {currentSlug:f.event.slug,sessionId:f.args.sessionId});
  await f.t.run(async ({db})=>{
    if(change==='cancelled')await db.patch(f.event.eventId,{eventStatus:'cancelled'});
    else await db.patch(f.output.outputId,{state:'disabled'});
  });
  assert.deepEqual(await f.t.mutation(worker('observeProgram'), {...f.args,epoch:lease.epoch,intentSequence:0,outputId:f.output.outputId,state:'hold',outputMs:1000,publishing:true}), {kind:'fenced',reason:change==='cancelled'?'stopped':'destination'});
});

for (const optionalActive of [false, true]) it(`R6F1 abrupt exact-task STOPPED permits replacement without resaving (optional active=${optionalActive})`, async () => {
  const f = await admittedBeforeAcquisition();
  const lease = await f.t.mutation(worker('acquireSession'), f.args);
  const request = { ...f.args, epoch: lease.epoch };
  const optional = await f.t.run(async ({ db }) => {
    const { _id, _creationTime, ...output } = (await db.get(f.output.outputId))!;
    return db.insert('eventMediaOutputs', { ...output, key: 'optional', state: optionalActive ? 'active' : 'ready' });
  });
  assert.equal((await f.t.mutation(worker('observeProgram'), { intentSequence:0,outputId:f.output.outputId, ...request, state: 'hold', outputMs: 1000, publishing: true })).kind,"ok");
  const confirm = { bridgeToken, sessionId: f.args.sessionId, taskArn: 'managed-task', stopped: true };
  assert.equal((await f.t.mutation(worker('recordProcessStatus'), { ...confirm, taskArn: 'wrong-task' })).accepted, false);
  await f.t.mutation(worker('recordProcessStatus'), { ...confirm, stopped: false });
  assert.equal((await f.t.run(({ db }) => db.get(f.output.outputId)))?.state, 'active');
  assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.dispatchStopConfirmedAt, undefined);
  await f.t.mutation(worker('recordProcessStatus'), confirm);
  const output = await f.t.run(({ db }) => db.get(f.output.outputId));
  assert.equal(output?.state, 'ready');
  assert.equal((await f.t.run(({ db }) => db.get(optional)))?.state, optionalActive ? 'active' : 'ready');
  assert.equal((await f.owner.query(api.events.getEventMediaControlStatus, { currentSlug: f.event.slug })).operationReadiness.activeOutputCount, optionalActive ? 1 : 0);
  const session = await f.t.run(({ db }) => db.get(f.args.sessionId));
  assert.equal(session?.status, 'error'); assert.equal(session?.workerTaskCleanupPending, true); assert.equal(typeof session?.dispatchStopConfirmedAt, 'number');
  await f.t.mutation(worker('recordProcessStatus'), confirm);
  assert.deepEqual(await f.t.run(({ db }) => db.get(f.output.outputId)), output);
  const replacement = await f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug, outputKey: 'main', startImmediately: true });
  assert.equal((await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: replacement.sessionId, dispatchId: 'replacement' })).granted, true);
  const acquired = await f.t.mutation(worker('acquireSession'), { ...f.args, sessionId: replacement.sessionId, epoch: 0 });
  assert.equal(acquired.granted, true);
  assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.workerTaskCleanupPending, true, 'cleanup success is not required for replacement admission');
});
for (const change of ['terminal-first', 'disabled', 'revoked', 'replacement'] as const) it(`R6F1 STOPPED respects ${change} output authority`, async () => {
  const f = await admittedBeforeAcquisition();
  const lease = await f.t.mutation(worker('acquireSession'), f.args), request = { ...f.args, epoch: lease.epoch };
  await f.t.mutation(worker('observeProgram'), { intentSequence:0,outputId:f.output.outputId, ...request, state: 'hold', outputMs: 1000, publishing: true });
  if (change === 'disabled') await f.t.run(({ db }) => db.patch(f.output.outputId, { state: 'disabled' }));
  if (change === 'revoked') process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON = '[]';
  if (change === 'terminal-first' || change === 'replacement') {
    await f.t.mutation(worker('observeProgram'), { ...request, state: 'ended', outputMs: 0, publishing: false });
    assert.equal((await f.t.run(({ db }) => db.get(f.output.programId)))?.activeSessionId, undefined);
  }
  let replacementRequest: any;
  if (change === 'replacement') {
    const scheduled = await f.owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: f.event.slug, outputKey: 'main', startImmediately: true });
    const acquired = await f.t.mutation(worker('acquireSession'), { ...f.args, sessionId: scheduled.sessionId, epoch: 0 });
    assert.equal(acquired.granted, true); replacementRequest = { ...f.args, sessionId: scheduled.sessionId, epoch: acquired.epoch };
    await f.t.mutation(worker('observeProgram'), { intentSequence:0,outputId:f.output.outputId, ...replacementRequest, state: 'hold', outputMs: 2000, publishing: true });
  }
  const output = await f.t.run(({ db }) => db.get(f.output.outputId));
  const program = await f.t.run(({ db }) => db.get(f.output.programId));
  for (let i = 0; i < 2; i++) {
    assert.equal((await f.t.mutation(worker('recordProcessStatus'), { bridgeToken, sessionId: f.args.sessionId, taskArn: 'managed-task', stopped: true })).accepted, true);
    assert.deepEqual(await f.t.run(({ db }) => db.get(f.output.outputId)), output);
  }
  if (replacementRequest) {
    assert.deepEqual(await f.t.run(({ db }) => db.get(f.output.programId)), program);
    assert.equal((await f.t.mutation(worker('renewSession'), replacementRequest)).granted, true);
  }
});

for (const mismatch of ['event', 'program'] as const) it(`R6F1 STOPPED cannot reset a selected output with mismatched ${mismatch}`, async () => {
  const f = await admittedBeforeAcquisition();
  const other = await f.owner.mutation(api.events.createCommunityEvent, { title: 'Other event', communitySlug: 'club', startAt: Date.now() + 600000, timezone: 'UTC' });
  const foreign = await f.t.run(async ({ db }) => {
    const { _id, _creationTime, ...program } = (await db.get(f.output.programId))!;
    const otherProgram = await db.insert('eventMediaPrograms', { ...program, eventId: other.eventId, activeSessionId: undefined });
    const { _id: outputId, _creationTime: outputTime, ...output } = (await db.get(f.output.outputId))!;
    const id = await db.insert('eventMediaOutputs', { ...output, state: 'active', ...(mismatch === 'event' ? { eventId: other.eventId } : { programId: otherProgram }) });
    await db.patch(f.args.sessionId, { outputId: id }); return id;
  });
  const before = await f.t.run(({ db }) => db.get(foreign));
  await f.t.mutation(worker('recordProcessStatus'), { bridgeToken, sessionId: f.args.sessionId, taskArn: 'managed-task', stopped: true });
  assert.deepEqual(await f.t.run(({ db }) => db.get(foreign)), before);
  assert.equal((await f.t.run(({ db }) => db.get(f.args.sessionId)))?.workerTaskCleanupPending, true);
});
