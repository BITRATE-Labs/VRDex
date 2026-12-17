import { fixtureCapacityResolver } from "../scripts/_event-allocation-fixture.mjs";
import assert from "node:assert/strict";
import { it } from "node:test";
import { getFunctionName } from "convex/server";
import { api } from "../../convex/_generated/api";
import { claimAndProcess, refreshSessions } from '../../scripts/event-media-ecs-bridge.mjs';
import { bridgeToken, fixture, worker } from "./_eventBroadcastWorkerFixture";

async function prelaunchFixture(){
 const f=await fixture();
 const claimed=await f.t.mutation(api.events.claimEventMediaWorkerCommand,{bridgeToken,workerId:'bridge'});assert.ok(claimed);
 const identity={bridgeToken,eventId:f.event.eventId,sessionId:f.args.sessionId,dispatchId:'prelaunch',commandId:claimed.commandId,workerId:'bridge'};
 await f.t.mutation(worker('admitDispatch'),{bridgeToken,eventId:f.event.eventId,sessionId:f.args.sessionId,dispatchId:identity.dispatchId,launchProtocol:'fenced-v1'});
 return {...f,identity};
}
for(const first of ['marker','release','concurrent'])it(`R8 prelaunch ${first} has exactly one winner and real capacity follows`,async()=>{
 const f=await prelaunchFixture();
 const marker=()=>f.t.mutation(worker('markLaunchAttempt'),{...f.identity,taskDefinitionArn:'definition'});
 const release=()=>f.t.mutation(worker('releaseUnlaunchedDispatch'),f.identity);
 const results=first==='concurrent'?await Promise.all([marker(),release()]):first==='marker'?[await marker(),await release()]:[await release(),await marker()];
 assert.equal(results.filter(r=>r.accepted).length,1);
 const session=await f.t.run(({db})=>db.get(f.args.sessionId));
 if(session?.dispatchId){assert.ok(session.launchAttemptedAt);assert.equal((await marker()).accepted,false);assert.equal((await release()).accepted,false);}
 else{assert.equal(session?.status,'error');assert.equal(session?.dispatchStopConfirmedAt,undefined);const next=await f.owner.mutation(api.events.scheduleEventMediaWorker,{currentSlug:f.event.slug});assert.equal((await f.t.mutation(worker('admitDispatch'),{bridgeToken,eventId:f.event.eventId,sessionId:next.sessionId,dispatchId:'replacement'})).granted,true);}
});
for(const failure of ['config','register'])it(`R8 actual bridge ${failure} failure releases provably unlaunched admission`,async()=>{
 const f=await fixture();const calls:string[]=[];
 await claimAndProcess({mutation:(ref:any,args:any)=>f.t.mutation(ref,args)},{bridgeToken,workerId:'bridge',region:'us-east-1',redactValues:[],secretRefMap:failure==='config'?{}:{'event-media/vrcdn/main':'test-secret'},baseEnvironment:{}},async(_config:any,args:string[])=>{calls.push(args[1]);throw Error('synthetic registration failure');}, () => false, { resolveAllocation: fixtureCapacityResolver });
 const session=await f.t.run(({db})=>db.get(f.args.sessionId));assert.equal(session?.dispatchId,undefined);assert.equal(session?.status,'error');assert.equal(session?.dispatchStopConfirmedAt,undefined);assert(!calls.includes('run-task'));assert.equal(calls.includes('register-task-definition'),failure==='register');
 const next=await f.owner.mutation(api.events.scheduleEventMediaWorker,{currentSlug:f.event.slug});assert.equal((await f.t.mutation(worker('admitDispatch'),{bridgeToken,eventId:f.event.eventId,sessionId:next.sessionId,dispatchId:'replacement'})).granted,true);
});
for(const mismatch of ['event','session','dispatch','owner','command','epoch','arn','old','replacement'])it(`R8 prelaunch denies ${mismatch} identity or authority`,async()=>{
 const f=await prelaunchFixture();const identity={...f.identity};
 if(mismatch==='event')identity.eventId=(await f.owner.mutation(api.events.createCommunityEvent,{title:'Other',communitySlug:'club',startAt:Date.now()+600000,timezone:'UTC'})).eventId;
 if(mismatch==='session')identity.sessionId=await f.t.run(async({db})=>{const {_id,_creationTime,...row}=(await db.get(f.args.sessionId))!;return db.insert('eventMediaSessions',row);});
 if(mismatch==='dispatch')identity.dispatchId='other';if(mismatch==='owner')identity.workerId='replacement';
 if(mismatch==='command')identity.commandId=(await f.owner.mutation(api.events.queueEventMediaCommand,{ idempotencyKey:crypto.randomUUID(),currentSlug:f.event.slug,type:'hold_current'})).commandId;
 if(mismatch==='epoch')await f.t.run(({db})=>db.patch(f.args.sessionId,{epoch:1}));
 if(mismatch==='arn')await f.t.run(({db})=>db.patch(f.args.sessionId,{workerTaskId:'already-task'}));
 if(mismatch==='old')await f.t.run(({db})=>db.patch(f.args.sessionId,{launchProtocol:undefined}));
 if(mismatch==='replacement')await f.t.run(({db})=>db.patch(f.output.programId,{activeSessionId:undefined}));
 assert.equal((await f.t.mutation(worker('markLaunchAttempt'),{...identity,taskDefinitionArn:'definition'})).accepted,false);
 assert.equal((await f.t.mutation(worker('releaseUnlaunchedDispatch'),identity)).accepted,false);
 assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.dispatchId,'prelaunch');
});
for(const loss of ['before','after','malformed','unknown','run','record'])it(`R8 actual bridge ambiguous ${loss} retains reservation and never releases`,async()=>{
 const f=await fixture();let runs=0,releases=0;
 const client={mutation:async(ref:any,args:any)=>{
  const name=getFunctionName(ref);
  if(name==='eventMediaWorker:releaseUnlaunchedDispatch')releases++;
  if(name==='eventMediaWorker:markLaunchAttempt'){
   if(loss==='before')throw Error('not sent');
   if(loss==='unknown')return {};
   const result=await f.t.mutation(ref,args);
   if(loss==='after')throw Error('committed response lost');
   if(loss==='malformed')return {accepted:'true'};
   return result;
  }
  if(name==='eventMediaWorker:recordDispatchedTask'&&loss==='record'){await f.t.mutation(ref,args);throw Error('record response lost');}
  return f.t.mutation(ref,args);
 }};
 await claimAndProcess(client,{bridgeToken,workerId:'bridge',region:'us-east-1',redactValues:[],secretRefMap:{'event-media/vrcdn/main':'test-secret'},baseEnvironment:{}},async(_config:any,args:string[])=>{
  if(args[1]==='register-task-definition')return {taskDefinition:{taskDefinitionArn:'definition'}};
  assert.equal(args[1],'run-task');runs++;if(loss==='run')throw Error('RunTask response unknown');return {tasks:[{taskArn:'task'}]};
 }, () => false, { resolveAllocation: fixtureCapacityResolver });
 const session=await f.t.run(({db})=>db.get(f.args.sessionId));assert.ok(session?.dispatchId);assert.equal(releases,0);assert.equal(runs,['run','record'].includes(loss)?1:0);assert.equal(session?.workerTaskId,loss==='record'?'task':undefined);
});
it('R8 Stop before marker releases and durable cleanup retries without capacity leak',async()=>{
 const f=await fixture();let cleanup=0;
 const client={mutation:(ref:any,args:any)=>f.t.mutation(ref,args),query:(ref:any,args:any)=>f.t.query(ref,args)};
 await claimAndProcess(client,{bridgeToken,workerId:'bridge',region:'us-east-1',redactValues:[],secretRefMap:{'event-media/vrcdn/main':'test-secret'},baseEnvironment:{}},async(_config:any,args:string[])=>{
  if(args[1]==='register-task-definition'){await f.owner.mutation(api.events.stopEventMediaWorker,{currentSlug:f.event.slug,sessionId:f.args.sessionId});return {taskDefinition:{taskDefinitionArn:'unused-definition'}};}
  assert.equal(args[1],'deregister-task-definition');cleanup++;throw Error('cleanup unavailable');
 }, () => false, { resolveAllocation: fixtureCapacityResolver });
 const session=await f.t.run(({db})=>db.get(f.args.sessionId));assert.equal(session?.dispatchId,undefined);assert.equal(session?.workerTaskCleanupPending,true);assert.equal(cleanup,1);
 await refreshSessions(client,{bridgeToken,workerId:'bridge'},async(_config:any,args:string[])=>{assert.equal(args[1],'deregister-task-definition');cleanup++;return {};});
 assert.equal(cleanup,2);assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskCleanupPending,false);
});

it('R8 reclaimed competing bridges issue exactly one RunTask and never overwrite winner definition',async()=>{
 const f=await fixture();let calls=0,firstRelease:()=>void=()=>{};const firstHeld=new Promise<void>(resolve=>{firstRelease=resolve;});let firstRegistered:()=>void=()=>{};const registered=new Promise<void>(resolve=>{firstRegistered=resolve;});const deregistered:string[]=[];
 const client={mutation:(ref:any,args:any)=>f.t.mutation(ref,args)};
 const config={bridgeToken,workerId:'first',region:'us-east-1',redactValues:[],secretRefMap:{'event-media/vrcdn/main':'test-secret'},baseEnvironment:{}};
 const runAws=async(_config:any,args:string[])=>{
  if(args[1]==='register-task-definition'){
   if(_config.workerId==='first'){firstRegistered();await firstHeld;return {taskDefinition:{taskDefinitionArn:'arn:aws:ecs:us-east-1:123456789012:task-definition/unused:1'}};}
   return {taskDefinition:{taskDefinitionArn:'winner-definition'}};
  }
  if(args[1]==='deregister-task-definition'){deregistered.push(args.at(-1)!);throw Error('unused cleanup failure');}
  assert.equal(args[1],'run-task');calls++;return {tasks:[{taskArn:'winner-task'}]};
 };
 const first=claimAndProcess(client,config,runAws, () => false, { resolveAllocation: fixtureCapacityResolver });
 try {
  await Promise.race([registered, first.then(() => { throw Error('First bridge finished before task registration.'); })]);
  await f.t.run(({db})=>db.patch(f.scheduled.startCommandId!,{status:'queued'}));
  await claimAndProcess(client,{...config,workerId:'second'},runAws, () => false, { resolveAllocation: fixtureCapacityResolver });
 } finally {
  firstRelease();
  await first;
 }
 const session=await f.t.run(({db})=>db.get(f.args.sessionId));assert.equal(calls,1);assert.equal(session?.workerTaskDefinitionArn,'winner-definition');assert.equal(session?.workerTaskId,'winner-task');assert.deepEqual(deregistered,['arn:aws:ecs:us-east-1:123456789012:task-definition/unused:1']);
 const audits=await f.t.run(({db})=>db.query('eventMediaAuditEvents').collect());assert(audits.some(a=>a.action==='worker_unused_definition_manual_cleanup'&&a.privateSummary==='arn:aws:ecs:us-east-1:123456789012:task-definition/unused:1'));
});
it('R8 duplicate marker with same definition never deregisters winner',async()=>{
 const f=await fixture();let releases=0,runs=0;
 const client={mutation:async(ref:any,args:any)=>{if(getFunctionName(ref)==='eventMediaWorker:markLaunchAttempt'){await f.t.mutation(ref,args);return f.t.mutation(ref,args);}return f.t.mutation(ref,args);}};
 await claimAndProcess(client,{bridgeToken,workerId:'bridge',region:'us-east-1',redactValues:[],secretRefMap:{'event-media/vrcdn/main':'test-secret'},baseEnvironment:{}},async(_config:any,args:string[])=>{if(args[1]==='register-task-definition')return {taskDefinition:{taskDefinitionArn:'winner-definition'}};if(args[1]==='deregister-task-definition')releases++;else runs++;return {};}, () => false, { resolveAllocation: fixtureCapacityResolver });
 assert.equal(releases,0);assert.equal(runs,0);assert.equal((await f.t.run(({db})=>db.get(f.args.sessionId)))?.workerTaskDefinitionArn,'winner-definition');
});
it('R8 unused-definition audit refuses arbitrary provider text and winner ARN',async()=>{
 const f=await prelaunchFixture();
 for(const taskDefinitionArn of ['secret-like-provider-exception','x'.repeat(513)])assert.equal((await f.t.mutation(worker('recordUnusedDefinitionCleanup'),{bridgeToken,sessionId:f.args.sessionId,taskDefinitionArn})).accepted,false);
 assert.equal((await f.t.run(({db})=>db.query('eventMediaAuditEvents').collect())).filter(a=>a.action==='worker_unused_definition_manual_cleanup').length,0);
});
