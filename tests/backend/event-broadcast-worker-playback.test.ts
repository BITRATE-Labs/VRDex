import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { createProofWorker as createEventWorker, syntheticInputs } from '../../scripts/event-proof-fixtures.mjs';

import { createSourceRelay } from '../../workers/restream/source-relay.mjs';
import { fixture, runtimeFixture, worker } from "./_eventBroadcastWorkerFixture";

for(const scenario of [
  {name:'gap',at:150,end:100,next:200,expected:undefined},
  {name:'exact explicit end',at:100,end:100,next:200,expected:undefined},
  {name:'after final end',at:250,end:100,expected:undefined},
  {name:'later current slot',at:200,end:100,next:200,expected:'slot-b'},
  {name:'implicit end at next boundary',at:200,next:200,expected:'slot-b'},
  {name:'unbounded final slot',at:250,expected:'slot-a'},
] as const) it(`R3F3 fresh and replacement automatic startup uses interval: ${scenario.name}`,async()=>{
  for(const remembered of [false,true]) {
    const f=runtimeFixture();
    f.config.slots=[{slotKey:'slot-a',sourceId:'a',startAt:0,endAt:'end' in scenario?scenario.end:undefined,available:true},...('next' in scenario?[{slotKey:'slot-b',sourceId:'b',startAt:scenario.next,available:true}]:[])];
    f.config.sources.push({id:'b',publicUrl:'https://stream.vrcdn.live/live/b.live.ts'});
    if(remembered)f.config.currentSourceId='a';
    await f.worker.start();f.encoded();f.advance(scenario.at);
    for(const slot of f.config.slots) f.observations.set(slot.slotKey,{...slot,observedAt:scenario.at,ready:true,progressing:true});
    await f.worker.tick();
    assert.equal(f.worker.getState().current?.slotKey,scenario.expected);
    if(!scenario.expected)assert.equal(f.counts().selections,0);
    await f.worker.stop();
  }
});
it('R3F3 an already selected healthy set can overrun its explicit end',async()=>{
  const f=runtimeFixture();f.config.slots[0].endAt=100;
  await f.worker.start();f.encoded();f.observations.set('slot-a',{slotKey:'slot-a',sourceId:'a',observedAt:0,ready:true,progressing:true});await f.worker.tick();
  assert.equal(f.worker.getState().current?.slotKey,'slot-a');f.advance(200);f.observations.get('slot-a').observedAt=200;await f.worker.tick();
  assert.equal(f.worker.getState().current?.slotKey,'slot-a');await f.worker.stop();
});

function transactionalRuntime(relay?: any) {
    let now=0, sequence=0, commands:any[]=[], rendered:string|undefined='a';
    let prepared:string[]=[], preparedSources:any[]=[], renderedSource:string|undefined='a';
    const ready=new Set(['a']); const failures=new Map<string,number>(); const acks:any[]=[],reports:any[]=[];
    const config:any={mode:'manual',currentSourceId:'a',sessionDeadline:1000000,policy:{},outputId:'out',outputs:[{id:'out'}],sources:['a','b','c'].map(id=>({id,publicUrl:`https://example.test/${id}`})),slots:[{slotKey:'a',sourceId:'a',startAt:-1000,endAt:30000,available:true},{slotKey:'b',sourceId:'b',startAt:40000,endAt:50000,available:true}]};
    const renderer={start:async()=>{},stop:async()=>{},subscribe:()=>()=>{},reconcileSources:async(sources:any[])=>{preparedSources=sources.map(source=>({...source}));prepared=sources.map(s=>s.slotKey);},getInputs:()=>preparedSources.map(source=>({source,getObservation:()=>({...source,ready:ready.has(source.slotKey),progressing:ready.has(source.slotKey),failureSince:failures.get(source.slotKey),observedAt:now})})),selectSource:(slotKey:string)=>{if(!ready.has(slotKey)||!prepared.includes(slotKey))return false; rendered=slotKey;renderedSource=preparedSources.find(source=>source.slotKey===slotKey)?.sourceId;return true;},hold:()=>{rendered=undefined;renderedSource=undefined;},getState:()=>({running:true,outputMs:now+1,renderedSlotKey:rendered,renderedSourceId:renderedSource,renderedSourceRevision:renderedSource?preparedSources.find(s=>s.sourceId===renderedSource)?.revision:undefined})};
    const worker=createEventWorker({identity:{},clock:()=>now,renderer,outputs:{start:async()=>{},stop:async()=>{},stopNow:()=>{},getState:()=>({publishing:true})},inputs: syntheticInputs(undefined, relay), checkEnabled:async()=>true,control:async(name:string,args:any)=>{
        if(name==='acquireSession'||name==='renewSession')return {granted:true,epoch:1,serverNow:now,expiresAt:now+30000,renewAfterMs:10000,configuration:structuredClone(config)};
        if(name==='refreshConfiguration')return {granted:true,serverNow:now,configuration:structuredClone(config)};
        if(name==='claimCommands')return {granted:true,commands};
        if(name==='acknowledgeCommand'){acks.push(args);commands=[];}
        if(name==='observeProgram')reports.push(args);
        return {accepted:true};
    }});
    return {worker,config,ready,failures,acks,reports,setTime:(time:number)=>{now=time;},prepared:()=>prepared,rendered:()=>rendered,command:(commandType:string,targetSourceId?:string)=>{commands=[{_id:`command-${++sequence}`,sequence,commandType,targetSourceId}];},tick:async(time=now+1000)=>{now=time;for(let i=0;i<4;i++)await worker.tick();}};
}
it('R4F1 failed source switch retains healthy playback, removes target and permits observed retry',async()=>{
    const f=transactionalRuntime();await f.worker.start();await f.tick();
    f.command('switch_source','b');await f.tick();
    assert.equal(f.worker.getState().current?.sourceId,'a');assert.equal(f.rendered(),'a');assert.deepEqual(f.prepared(),['a','b']);
    for(let i=0;i<17;i++)await f.tick();
    assert.equal(f.acks[0].outcome,'failed');assert.equal(f.worker.getState().current?.sourceId,'a');assert.deepEqual(f.prepared(),['a']);
    f.ready.add('b');await f.tick();assert.equal(f.rendered(),'a');assert.equal(f.reports.at(-1).sourceId,'a');
    f.command('switch_source','b');await f.tick();await f.tick();
    assert.equal(f.acks.at(-1).outcome,'succeeded');assert.equal(f.acks.at(-1).observedSourceId,'b');assert.equal(f.reports.at(-1).sourceId,'b');
    await f.worker.stop();
});
for(const scenario of [{name:'early authored',manual:'b',time:1000,expected:'a'},{name:'stale authored',manual:'a',time:40000,expected:'b'},{name:'synthetic',manual:'c',time:1000,expected:'a'},{name:'gap',manual:'b',time:35000,expected:undefined},{name:'exact boundary',manual:'a',time:40000,expected:'b'}]) it(`R4F2 Return to auto reconciles ${scenario.name} to authored current interval`,async()=>{
    const f=transactionalRuntime(); f.config.currentSourceId=scenario.manual;f.ready.add('b');f.ready.add('manual-c');
    f.setTime(scenario.time);await f.worker.start();await f.tick(scenario.time);f.command('set_automatic_mode');await f.tick();await f.tick();
    assert.equal(f.worker.getState().mode,'automatic');assert.equal(f.rendered(),scenario.expected);
    assert.equal(f.acks.at(-1).observedSourceId,scenario.expected??null);assert.equal(f.reports.at(-1).mode,'automatic');
    await f.worker.stop();
});
it('R4F2 unready current interval times out without committing automatic mode',async()=>{
    const f=transactionalRuntime();f.config.currentSourceId='b';f.ready.delete('a');f.ready.add('b');
    await f.worker.start();await f.tick();f.command('set_automatic_mode');await f.tick();
    for(let i=0;i<17;i++)await f.tick();
    assert.equal(f.acks.at(-1).outcome,'failed');assert.equal(f.worker.getState().mode,'manual');assert.equal(f.worker.getState().current.sourceId,'b');assert.equal(f.rendered(),'b');
    await f.worker.stop();
});

it('R4F1 revoking the previous or pending source never resurrects revoked access on failure',async()=>{
 for(const revoked of ['a','b']) {
  const f=transactionalRuntime();await f.worker.start();await f.tick();f.command('switch_source','b');await f.tick();
  f.config.sources=f.config.sources.filter((s:any)=>s.id!==revoked);f.config.slots.find((s:any)=>s.sourceId===revoked).available=false;
  for(let i=0;i<17;i++)await f.tick();
  assert.equal(f.acks.at(-1).outcome,'failed');assert(!f.prepared().includes(revoked));
  assert.equal(f.rendered(),revoked==='a'?undefined:'a');await f.worker.stop();
 }
});

it('R4F1 R4F2 real backend observation and command ack agree through failure, retry and Return to auto',async()=>{
 const f=await fixture();const now=Date.now();
 const sources=await f.t.run(async({db})=>{
  const result:any[]=[];
  for(const [index,key] of ['a','b'].entries()){
   const slot=await db.insert('eventSlots',{eventId:f.event.eventId,position:index,startAt:now+(index===0?-1000:60000),endAt:now+(index===0?60000:120000),displayLabel:key,roleLabel:'DJ',sourceType:'manual',sourceLabel:'Owner',confidence:1,reviewState:'confirmed',updatedAt:now});
   const source=await db.insert('eventMediaSources',{programId:f.output.programId,eventId:f.event.eventId,key,position:index,type:'vrcdn_link',purpose:'program',state:'ready',label:key,eventSlotId:slot,publicUrl:`https://stream.vrcdn.live/live/source_${key}.live.ts`,createdAt:now,updatedAt:now});result.push({slot,source});
  }return result;
 });
 let time=0,rendered:any,prepared:any[]=[];const ready=new Set([sources[0].slot]);
 const renderer={start:async()=>{},stop:async()=>{},subscribe:()=>()=>{},reconcileSources:async(rows:any[])=>{prepared=rows;},getInputs:()=>prepared.map(source=>({source,getObservation:()=>({...source,ready:ready.has(source.slotKey),progressing:ready.has(source.slotKey),observedAt:time})})),selectSource:(key:string)=>{if(!ready.has(key))return false;rendered=prepared.find(source=>source.slotKey===key);return !!rendered;},hold:()=>{rendered=undefined;},getState:()=>({running:true,outputMs:time+1,renderedSlotKey:rendered?.slotKey,renderedSourceId:rendered?.sourceId,renderedSourceRevision:rendered?.revision})};
 const runtime=createEventWorker({identity:{...f.args},renderer,clock:()=>time,inputs: syntheticInputs(async(s:any)=>s.publicUrl), checkEnabled:async()=>true,outputs:{start:async()=>{},stop:async()=>{},stopNow:()=>{},getState:()=>({publishing:true})},control:(name:string,args:any)=>f.t.mutation(worker(name),args)});
 const tick=async()=>{time+=1000;for(let i=0;i<4;i++)await runtime.tick();assert.equal(runtime.getState().stopped,false);};
 const state=()=>f.t.run(({db})=>db.get(f.args.sessionId));
 await runtime.start();await tick();await tick();await tick();
 assert.equal((await state())?.currentSourceId,sources[0].source);
 const failed=await f.owner.mutation(api.events.queueEventMediaCommand,{ idempotencyKey:crypto.randomUUID(),currentSlug:f.event.slug,type:'switch_source',targetSourceKey:'b'});
 for(let i=0;i<18;i++)await tick();
 assert.equal((await f.t.run(({db})=>db.get(failed.commandId)))?.status,'failed');
 assert.equal((await state())?.currentSourceId,sources[0].source);assert.equal((await state())?.committedIntent?.kind,'automatic');
 ready.add(sources[1].slot);await tick();assert.equal((await state())?.currentSourceId,sources[0].source);
 const retry=await f.owner.mutation(api.events.queueEventMediaCommand,{ idempotencyKey:crypto.randomUUID(),currentSlug:f.event.slug,type:'switch_source',targetSourceKey:'b'});await tick();await tick();
 assert.equal((await f.t.run(({db})=>db.get(retry.commandId)))?.observedSourceId,sources[1].source);assert.equal((await state())?.committedIntent?.kind,'manual');
 const auto=await f.owner.mutation(api.events.queueEventMediaCommand,{ idempotencyKey:crypto.randomUUID(),currentSlug:f.event.slug,type:'set_automatic_mode'});await tick();await tick();
 assert.equal((await f.t.run(({db})=>db.get(auto.commandId)))?.observedSourceId,sources[0].source);
 assert.equal((await state())?.currentSourceId,sources[0].source);assert.equal((await state())?.committedIntent?.kind,'automatic');
 await runtime.stop();
});
it('R5F3 actual controller retains current plus manual target and retires target on rollback', async()=>{
 const relay=await createSourceRelay({operatorEndpoints:['https://example.test/a','https://example.test/b','https://example.test/c']});const f=transactionalRuntime(relay);
 const resolve=(id:string)=>relay.resolveSource({...f.config.sources.find((s:any)=>s.id===id),revision:1,type:'vrcdn_link'});
 try{
  await f.worker.start();await f.tick();const a=resolve('a');f.command('switch_source','b');await f.tick();const b=resolve('b');
  assert.equal(resolve('a'),a);assert.deepEqual(f.prepared(),['a','b']);
  for(let i=0;i<17;i++)await f.tick();assert.equal(f.acks[0].outcome,'failed');assert.equal(resolve('a'),a);assert.equal((await fetch(b)).status,404);
  f.config.sources.find((s:any)=>s.id==='b').publicUrl='http://127.0.0.1/private';f.command('switch_source','b');await f.tick();
  assert.equal(f.worker.getState().stopped,false);assert.equal(f.rendered(),'a');assert.equal(resolve('a'),a);
 }finally{await f.worker.stop();relay.stop();}
});

for (const type of ["switch_next", "next_slot"])
  for (const scenario of [
    { name: "gap slate", now: 35000, current: undefined, expected: "b" },
    {
      name: "after last slate",
      now: 60000,
      current: undefined,
      expected: undefined,
    },
    {
      name: "before first slate",
      now: 0,
      current: undefined,
      expected: "a",
      beforeFirst: true,
    },
    {
      name: "active interval slate",
      now: 1000,
      current: undefined,
      expected: "a",
    },
    {
      name: "synthetic manual in gap",
      now: 35000,
      current: "c",
      expected: "b",
    },
  ])
    it(`R7F2 ${type} from ${scenario.name} resolves current schedule`, async () => {
      const f = transactionalRuntime();
      f.config.currentSourceId = scenario.current;
      f.config.mode = scenario.current ? "manual" : "hold";
      f.ready.add("a");
      f.ready.add("b");
      f.ready.add("manual-c");
      f.setTime(scenario.now);
      if ("beforeFirst" in scenario) f.config.slots[0].startAt = 1000;
      await f.worker.start();
      await f.tick(scenario.now);
      f.command(type);
      await f.tick(scenario.now + 100);
      await f.tick(scenario.now + 200);
      assert.equal(
        f.acks.at(-1)?.outcome,
        scenario.expected ? "succeeded" : "failed",
      );
      assert.equal(f.acks.at(-1)?.observedSourceId, scenario.expected);
      assert.equal(f.rendered(), scenario.expected);
      await f.worker.stop();
    });

for (const scenario of [
  "ended-current",
  "unavailable-current",
  "removed-current",
  "unavailable-active",
  "empty",
] as const)
  it(`R7F2 Next handles ${scenario} without replaying expired first slot`, async () => {
    const f = transactionalRuntime();
    f.ready.add("b");
    f.setTime(35000);
    if (scenario === "unavailable-active") {
      f.config.mode = "hold";
      f.config.currentSourceId = undefined;
      f.config.slots[0].endAt = 39000;
      f.config.slots[0].available = false;
    }
    await f.worker.start();
    if (scenario === "unavailable-current") f.config.slots[0].available = false;
    if (scenario === "removed-current") f.config.slots.shift();
    if (scenario === "empty") f.config.slots = [];
    await f.tick(35000);
    f.command("next_slot");
    await f.tick(35100);
    await f.tick(35200);
    assert.equal(
      f.acks.at(-1)?.outcome,
      scenario === "empty" ? "failed" : "succeeded",
    );
    if (scenario !== "empty") {
      assert.equal(f.acks.at(-1).observedSourceId, "b");
      assert.equal(f.rendered(), "b");
    }
    await f.worker.stop();
  });
for (const type of ["previous_slot", "switch_previous"])
  it(`R7F2 ${type} from slate fails without selecting a future or expired slot`, async () => {
    const f = transactionalRuntime();
    f.config.mode = "hold";
    f.config.currentSourceId = undefined;
    f.setTime(35000);
    await f.worker.start();
    await f.tick(35000);
    f.command(type);
    await f.tick(35100);
    assert.equal(f.acks.at(-1)?.outcome, "failed");
    assert.equal(f.rendered(), undefined);
    await f.worker.stop();
  });
it("R7F2 failed Next from gap keeps slate until an explicit successful retry", async () => {
  const f = transactionalRuntime();
  f.config.mode = "hold";
  f.config.currentSourceId = undefined;
  f.setTime(35000);
  await f.worker.start();
  await f.tick(35000);
  f.command("switch_next");
  await f.tick(35100);
  for (let time = 36100; time <= 51100; time += 1000) await f.tick(time);
  assert.equal(f.acks.at(-1)?.outcome, "failed");
  assert.equal(f.rendered(), undefined);
  assert.equal(f.worker.getState().mode, "hold");
  f.ready.add("b");
  await f.tick(51200);
  assert.equal(f.rendered(), undefined);
  // Extend the authored future slot to exercise retry rather than after-last failure.
  f.config.slots[1].startAt = 60000;
  f.config.slots[1].endAt = 70000;
  f.command("next_slot");
  await f.tick(51300);
  await f.tick(51400);
  assert.equal(f.acks.at(-1)?.observedSourceId, "b");
  assert.equal(f.rendered(), "b");
  await f.worker.stop();
});

const lineupEdits = [
  "remove", "replace", "replace-source", "reorder",
  "gap", "before-first", "after-last", "unavailable",
] as const;

function applyLineupEdit(f: ReturnType<typeof transactionalRuntime>, edit: typeof lineupEdits[number]) {
  const expired = { slotKey: "c", sourceId: "c", startAt: -30000, endAt: -10000, available: true };
  const b = { ...f.config.slots[1], startAt: 0, endAt: 80000 };
  switch (edit) {
    case "remove":
      return [expired, b];
    case "replace":
      // Same source ID, distinct slot key.
      f.ready.add("replacement");
      return [expired, { ...b, slotKey: "replacement" }];
    case "replace-source":
      return [expired, { ...b, slotKey: "a" }];
    case "reorder":
      return [b, expired];
    case "gap":
      return [expired, { ...b, startAt: 10000 }];
    case "before-first":
      return [{ ...b, startAt: 10000 }];
    case "after-last":
      return [expired];
    case "unavailable":
      return [expired, { ...b, available: false }];
  }
}

for (const edit of lineupEdits) {
  it(`R8 automatic established current handles ${edit} without replaying expired C`, async () => {
    const f = transactionalRuntime();
    f.config.mode = "automatic";
    f.config.currentSourceId = undefined;
    f.config.slots[0].endAt = 90000;
    f.config.slots[1].startAt = 95000;
    f.config.slots[1].endAt = 100000;
    f.ready.add("c");
    f.ready.add("b");
    await f.worker.start();
    for (const time of [1000, 2000, 3000]) await f.tick(time);
    assert.equal(f.worker.getState().current?.sourceId, "a");
    assert.equal(f.rendered(), "a");

    f.config.slots = applyLineupEdit(f, edit);
    for (const time of [4000, 5000, 6000]) await f.tick(time);
    const waitsForStart = edit === "gap" || edit === "before-first";
    if (waitsForStart || edit === "after-last" || edit === "unavailable") {
      assert.equal(f.rendered(), undefined);
    } else {
      assert.equal(f.worker.getState().current?.sourceId, "b");
    }
    assert.notEqual(f.rendered(), "c");
    if (waitsForStart) {
      await f.tick(9999);
      assert.equal(f.rendered(), undefined);
      await f.tick(10000);
      await f.tick(11000);
      assert.equal(f.worker.getState().current?.sourceId, "b");
    }
    await f.worker.stop();
  });
}

it('R8 healthy automatic current overruns with decoded ready successor until confirmed media death',async()=>{
 const f=transactionalRuntime();f.config.mode='automatic';f.config.currentSourceId=undefined;f.ready.add('b');
 await f.worker.start();await f.tick(1000);await f.tick(2000);assert.equal(f.rendered(),'a');
 for(let time=5000;time<=40000;time+=5000)await f.tick(time);await f.tick(41000);await f.tick(42000);assert.equal(f.worker.getState().current?.sourceId,'a');assert.equal(f.rendered(),'a');assert(f.prepared().includes('b'));
 f.ready.delete('a');f.failures.set('a',43000);await f.tick(43000);await f.tick(43999);assert.equal(f.worker.getState().current?.sourceId,'a');
 await f.tick(44000);assert.equal(f.worker.getState().current?.sourceId,'b');assert.equal(f.rendered(),'b');await f.worker.stop();
});

for (const { replacement, current, reported } of [
  { replacement: "future", current: "b", reported: "b" },
  { replacement: "expired", current: "a", reported: undefined },
  { replacement: "expired-before-future", current: "c", reported: "c" },
] as const)
  it(`R8 correction keeps established identity through same-key ${replacement} replacement`, async () => {
    const f = transactionalRuntime();
    f.config.mode = 'automatic'; f.config.currentSourceId = undefined;
    f.config.slots = [{ slotKey: 'a', sourceId: 'a', startAt: -1000, endAt: 90000, available: true }];
    f.ready.add('b'); f.ready.add('c');
    await f.worker.start();
    for (const time of [1000, 2000, 3000]) await f.tick(time);
    assert.equal(f.worker.getState().current?.sourceId, 'a');
    assert.equal(f.reports.at(-1).sourceId, 'a');
    const expiredC = { slotKey: 'c', sourceId: 'c', startAt: -30000, endAt: -10000, available: true };
    const sameKey = { slotKey: 'a', sourceId: 'b', startAt: replacement === 'future' ? 10000 : -20000, endAt: replacement === 'future' ? 80000 : 3000, available: true };
    const later = { slotKey: 'b', sourceId: 'c', startAt: 10000, endAt: 80000, available: true };
    f.config.slots = [expiredC, sameKey, ...(replacement === 'expired-before-future' ? [later] : [])];
    for (const time of [4000, 5000, 6000, 9999]) {
      await f.tick(time);
      assert.equal(f.worker.getState().current?.sourceId, 'a', `old identity at ${time}`);
      assert.notEqual(f.worker.getState().current?.available, true);
      assert.equal(f.rendered(), undefined, `slate before boundary at ${time}`);
      assert.equal(f.reports.at(-1).sourceId, undefined);
      if (replacement === 'future') assert.deepEqual(f.prepared(), ['a'], 'available same-key replacement stays warm');
      if (replacement === 'expired') assert.deepEqual(f.prepared(), [], 'expired replacement never prepares');
    }
    await f.tick(10000); await f.tick(11000);
    assert.equal(f.worker.getState().current?.sourceId, current);
    assert.equal(f.reports.at(-1).sourceId, reported);
    await f.worker.stop();
  });
for (const commandType of ['next_slot', 'switch_next', 'previous_slot'] as const)
  it(`R8 correction ${commandType} treats same-key replacement as missing current identity`, async () => {
    const f = transactionalRuntime(); f.config.mode = 'automatic'; f.config.currentSourceId = undefined;
    f.config.slots = [{ slotKey: 'a', sourceId: 'a', startAt: -1000, endAt: 90000, available: true }];
    f.ready.add('b');
    await f.worker.start(); for (const time of [1000, 2000, 3000]) await f.tick(time);
    f.config.slots = [{ slotKey: 'a', sourceId: 'b', startAt: 10000, endAt: 30000, available: true }, { slotKey: 'b', sourceId: 'c', startAt: 40000, endAt: 80000, available: true }];
    await f.tick(4000); f.command(commandType); await f.tick(5000); await f.tick(6000);
    if (commandType === 'previous_slot') {
      assert.equal(f.acks.at(-1)?.outcome, 'failed'); assert.equal(f.rendered(), undefined);
    } else {
      assert.equal(f.acks.at(-1)?.outcome, 'succeeded');
      assert.equal(f.acks.at(-1)?.observedSourceId, 'b', 'explicit Next joins replacement rather than skipping it');
      assert.equal(f.worker.getState().mode, 'manual'); assert.equal(f.reports.at(-1).sourceId, 'b');
    }
    await f.worker.stop();
  });
