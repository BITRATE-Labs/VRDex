import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { newClerkUserId } from "./_clerkTestIdentity";
import { fixture, runtimeFixture, worker } from "./_eventBroadcastWorkerFixture";

async function projectedSourceFixture() {
    const f = await fixture();
    const ids = await f.t.run(async ({ db }) => {
        const person = await db.insert('profiles', { slug: 'projected', displayName: 'DJ', sortName: 'dj', aliases: [], tags: [], claimState: 'unclaimed', publicationState: 'published', publicSurfacingState: 'public', creationSource: 'community', updatedAt: Date.now(), profileType: 'person', person: { roleTags: [] }, outboundLinks: [{ type: 'other', label: 'Stream', source: 'owner_authored', url: 'vrcdn:alpha' }] });
        const slot = await db.insert('eventSlots', { eventId: f.event.eventId, position: 0, startAt: Date.now(), personProfileId: person, displayLabel: 'DJ', roleLabel: 'DJ', sourceType: 'manual', sourceLabel: 'Owner', confidence: 1, reviewState: 'confirmed', updatedAt: Date.now() });
        return { person, slot };
    });
    const lease = await f.t.mutation(worker('acquireSession'), f.args);
    return { ...f, ...ids, request: { ...f.args, epoch: lease.epoch }, sourceId: lease.configuration.slots[0].sourceId };
}
it('I2 detaching performer invalidates projected source even when the old profile changes later', async () => {
    const f = await projectedSourceFixture();
    await f.t.run(({ db }) => db.patch(f.slot, { personProfileId: undefined }));
    let refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].available, false);
    assert.equal(refreshed.configuration.sources.length, 0);
    await f.t.run(({ db }) => db.patch(f.person, { outboundLinks: [], fieldVisibility: { outboundLinks: 'private' } }));
    refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].available, false);
    assert.equal(refreshed.configuration.sources.length, 0);
});
it('I3 profile refresh preserves explicit disable independently of transient availability', async () => {
    const f = await projectedSourceFixture();
    await f.t.run(({ db }) => db.patch(f.sourceId, { state: 'disabled' }));
    const refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].available, false);
    assert.equal((await f.t.run(({ db }) => db.get(f.sourceId)))?.state, 'disabled');
});
it('I3 transient link loss restores availability without clearing an explicit disable', async () => {
    const f = await projectedSourceFixture();
    await f.t.run(({ db }) => db.patch(f.person, { outboundLinks: [] }));
    let refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].available, false);
    await f.t.run(({ db }) => db.patch(f.person, { outboundLinks: [{ type: 'other', label: 'Stream', source: 'owner_authored', url: 'vrcdn:alpha' }] }));
    refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].available, true);
    await f.t.run(({ db }) => db.patch(f.sourceId, { state: 'disabled' }));
    refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].available, false);
});
it('I2 detached projection does not replace a separately authored manual input', async () => {
    const f = await projectedSourceFixture();
    const manual = await f.t.run(async ({ db }) => { await db.patch(f.slot, { personProfileId: undefined }); return db.insert('eventMediaSources', { programId: f.output.programId, eventId: f.event.eventId, key: 'operator-input', position: 2, type: 'vrcdn_link', purpose: 'program', state: 'ready', label: 'Manual', eventSlotId: f.slot, sourceProfileId: f.person, publicUrl: 'https://stream.vrcdn.live/live/manual.live.ts', createdAt: Date.now(), updatedAt: Date.now() }); });
    const refreshed = await f.t.mutation(worker('refreshConfiguration'), f.request);
    assert.equal(refreshed.configuration.slots[0].sourceId, manual);
    assert.equal(refreshed.configuration.slots[0].available, true);
    assert.equal((await f.t.mutation(worker('observeProgram'), { intentSequence:0,outputId:f.output.outputId, ...f.request, state: 'live', outputMs: 10, publishing: true, sourceId: f.sourceId })).kind,"superseded");
});

it('R2F2 detached projections do not hide authored and manual sources on acquisition or refresh', async () => {
  const {t,args,event,output} = await fixture();
  const ids = await t.run(async ({db}) => {
    const now=Date.now();
    const slotData={eventId:event.eventId,position:0,startAt:now-1000,displayLabel:'DJ',roleLabel:'DJ',sourceType:'manual' as const,sourceLabel:'Owner',confidence:1,reviewState:'confirmed' as const,updatedAt:now};
    const stale=await db.insert('eventSlots',slotData);
    for(let i=0;i<100;i++) await db.insert('eventMediaSources',{programId:output.programId,eventId:event.eventId,key:`stale-${i}`,position:i,type:'vrcdn_link',purpose:'program',state:'ready',label:'Detached',eventSlotId:stale,profileProjection:true,projectionAvailable:true,publicUrl:'https://stream.vrcdn.live/live/stale.live.ts',createdAt:now,updatedAt:now});
    await db.delete(stale);
    const slot=await db.insert('eventSlots',slotData);
    const source=await db.insert('eventMediaSources',{programId:output.programId,eventId:event.eventId,key:'authored',position:101,type:'vrcdn_link',purpose:'program',state:'ready',label:'DJ',eventSlotId:slot,publicUrl:'https://stream.vrcdn.live/live/dj.live.ts',createdAt:now,updatedAt:now});
    const manual=await db.insert('eventMediaSources',{programId:output.programId,eventId:event.eventId,key:'manual',position:102,type:'vrcdn_link',purpose:'program',state:'ready',label:'Manual',publicUrl:'https://stream.vrcdn.live/live/manual.live.ts',createdAt:now,updatedAt:now});
    return {slot,source,manual};
  });
  const lease=await t.mutation(worker('acquireSession'),args);
  const request={...args,epoch:lease.epoch};
  for(const config of [lease.configuration,(await t.mutation(worker('refreshConfiguration'),request)).configuration]) {
    assert.deepEqual(new Set(config.sources.map((s:any)=>s.id)),new Set([ids.source,ids.manual]));
    assert.equal(config.slots[0].sourceId,ids.source);
    assert.equal(config.slots[0].available,true);
  }
  await t.run(({db})=>db.patch(ids.source,{state:'disabled'}));
  const revoked=await t.mutation(worker('refreshConfiguration'),request);
  assert.equal(revoked.configuration.slots[0].available,false);
  assert.deepEqual(revoked.configuration.sources.map((s:any)=>s.id),[ids.manual]);
  await t.run(async ({db})=>{
    const source=await db.get(ids.manual); assert(source);
    const {_id,_creationTime,...record}=source;
    for(let i=0;i<64;i++) await db.insert('eventMediaSources',{...record,key:`manual-${i}`,position:200+i});
  });
  await assert.rejects(t.mutation(worker('refreshConfiguration'),request),/worker limits/);
});

it('R4F4 repeated profile projections stay byte-identical until stream or permission changes', async () => {
    const f = await projectedSourceFixture();
    const row = () => f.t.run(({db}) => db.get(f.sourceId));
    const refresh = () => f.t.mutation(worker('refreshConfiguration'), f.request);
    let before = await row();
    await new Promise(resolve => setTimeout(resolve, 5));
    await refresh(); await refresh();
    assert.deepEqual(await row(), before);
    for (const patch of [{outboundLinks:[{type:'other' as const,label:'Stream',source:'owner_authored' as const,url:'vrcdn:bravo'}]}, {fieldVisibility:{outboundLinks:'private' as const}}, {fieldVisibility:{outboundLinks:'public' as const}}]) {
        await f.t.run(({db}) => db.patch(f.person, patch));
        await refresh(); const changed = await row();
        assert.notDeepEqual(changed, before);
        await new Promise(resolve => setTimeout(resolve, 5));
        await refresh(); assert.deepEqual(await row(), changed); before = changed;
    }
    await f.t.run(async({db}) => {
        const original=await db.get(f.person);const {_id,_creationTime,...profile}=original!;
        const replacement=await db.insert('profiles',{...profile,slug:'replacement-performer'});
        await db.patch(f.slot,{personProfileId:replacement});
    });
    await refresh();const replaced=await row();assert.notEqual(replaced?.sourceProfileId,before?.sourceProfileId);
    await new Promise(resolve=>setTimeout(resolve,5));await refresh();assert.deepEqual(await row(),replaced);
    await f.t.run(({db}) => db.patch(f.slot, {personProfileId:undefined}));
    await refresh(); before = await row();
    await new Promise(resolve => setTimeout(resolve, 5));
    await refresh(); assert.deepEqual(await row(), before);
});

it('R4F3 draft host projection authorizes delegated hosts and conceals all other viewers and paths',async()=>{
    const f=await fixture();await f.t.run(({db})=>db.patch(f.event.eventId,{publicationState:'draft_private'}));
    const hostQuery=makeFunctionReference<'query'>('events:getHostBySlug');
    const args={slug:f.event.slug,communitySlug:'club'};
    assert.equal(await f.t.query(api.events.getPublicBySlug,{slug:f.event.slug}),null);
    assert.equal((await f.owner.query(hostQuery,args)).title,'Worker event');
    assert.equal(await f.t.query(hostQuery,args),null);
    assert.equal(await f.owner.query(hostQuery,{...args,communitySlug:'other'}),null);
    const subject=newClerkUserId();
    await f.t.run(async({db})=>{
        await db.insert('users',{clerkUserId:subject,name:'Reader'});
        const event=await db.get(f.event.eventId);
        await db.insert('communityAuthorities',{communityProfileId:event!.communityProfileId!,subjectTokenIdentifier:`test|${subject}`,subject:{subject,issuer:'test',tokenIdentifier:`test|${subject}`},capabilities:['host_events'],state:'active',grantedAt:Date.now(),updatedAt:Date.now()});
    });
    const reader=f.t.withIdentity({subject,issuer:'test',tokenIdentifier:`test|${subject}`});
    assert.equal(await reader.query(api.events.getHostAccess,args),true);
    const projected=await reader.query(hostQuery,args);
    assert.equal(projected.title,'Worker event');
    assert.doesNotMatch(JSON.stringify(projected),/secretRef|credential|claimedByWorker|preserved.*Association/);
    await assert.rejects(reader.mutation(api.events.queueEventMediaCommand,{ idempotencyKey:crypto.randomUUID(),currentSlug:f.event.slug,type:'switch_hold'}));
    await assert.rejects(reader.query(api.events.getEventMediaControlStatus,{currentSlug:f.event.slug}));
    await f.t.run(async({db})=>{for(const authority of await db.query('communityAuthorities').collect())await db.patch(authority._id,{capabilities:['view_event_operations']});});
    assert.equal(await reader.query(hostQuery,args),null);
    assert.equal(await reader.query(api.events.getHostAccess,args),false);
    await f.t.run(async({db})=>{for(const authority of await db.query('communityAuthorities').collect())await db.patch(authority._id,{capabilities:['manage_events']});});
    assert.equal(await reader.query(api.events.getHostAccess,args),true);
    await f.t.run(async({db})=>{
      const event=await db.get(f.event.eventId);
      const roleId=await db.insert('communityRoles',{communityProfileId:event!.communityProfileId!,key:'host',label:'Host',permissions:['host_events'],assignableRoleIds:[],state:'active',createdAt:Date.now(),updatedAt:Date.now()});
      for(const authority of await db.query('communityAuthorities').collect())await db.patch(authority._id,{roleId,capabilities:[]});
    });
    assert.equal(await reader.query(api.events.getHostAccess,args),true);
    await f.t.run(async({db})=>{for(const authority of await db.query('communityAuthorities').collect())await db.patch(authority._id,{state:'revoked'});});
    assert.equal(await reader.query(api.events.getHostAccess,args),false);
    assert.equal(await reader.query(hostQuery,args),null);
    await f.t.run(({db})=>db.patch(f.event.eventId,{publicationState:'published'}));
    assert.equal(await f.t.query(hostQuery,args),null);
    assert.equal(await f.t.query(hostQuery,{...args,communitySlug:'other'}),null);
});
it('R5F1 controls require an active session and history cannot be attached on start',async()=>{
 const f=await fixture();await f.t.run(async({db})=>{await db.patch(f.args.sessionId,{status:'ended'});await db.patch(f.output.programId,{activeSessionId:undefined});});
 await assert.rejects(f.owner.mutation(api.events.queueEventMediaCommand,{currentSlug:f.event.slug,type:'switch_hold',idempotencyKey:'cut'}),/active/);
 const old=await f.t.run(({db})=>db.insert('eventMediaCommands',{programId:f.output.programId,eventId:f.event.eventId,commandType:'switch_hold',status:'queued',actorSurface:'web',publicFallbackLinks:[],createdAt:1,updatedAt:1}));
 const next=await f.owner.mutation(api.events.scheduleEventMediaWorker,{currentSlug:f.event.slug,startImmediately:true});
 const lease=await f.t.mutation(worker('acquireSession'),{...f.args,sessionId:next.sessionId});
 const claims=await f.t.mutation(worker('claimCommands'),{...f.args,sessionId:next.sessionId,epoch:lease.epoch});
 assert.ok(!claims.commands.some((c:{_id:string})=>c._id===old));assert.equal((await f.t.run(({db})=>db.get(old)))?.sessionId,undefined);
});

it("active silence analysis keeps its startup threshold while duration-only updates take effect", async () => {
    let receivedThreshold: number | undefined;
    const f = runtimeFixture({ renderer: undefined, createRenderer: ({ silenceThresholdDb }: { silenceThresholdDb: number }) => {
        receivedThreshold = silenceThresholdDb;
        return f.renderer;
    } });
    f.config.policy = { silence: { thresholdDb: -90, durationMs: 15_000 } };
    f.config.slots[0].endAt = 1000;
    f.config.sources.push({ id: 'b', eventSlotId: 'slot-b', publicUrl: 'https://stream.vrcdn.live/live/b.live.ts', type: 'vrcdn_link' });
    f.config.slots.push({ slotKey: 'slot-b', sourceId: 'b', startAt: 1000, available: true });
    f.observations.set('slot-a', { slotKey: 'slot-a', sourceId: 'a', observedAt: 0, ready: true, progressing: true, analysisActive: true, audioLevelDb: -120, silenceSince: 0 });
    f.observations.set('slot-b', { slotKey: 'slot-b', sourceId: 'b', observedAt: 0, ready: true, progressing: false, prerollReady: true });
    await f.worker.start();
    assert.equal(receivedThreshold, -90);
    await f.worker.tick();
    f.config.policy.silence.thresholdDb = -80;
    for (const now of [5000, 10_000, 15_000]) {
        f.advance(now);
        f.encoded();
        for (const observation of f.observations.values()) observation.observedAt = now;
        await f.worker.tick();
        assert.equal(f.worker.getState().stopped, false);
    }
    assert.equal(f.worker.getState().current?.slotKey, 'slot-a');
    assert.equal(f.counts().selections, 1);
    f.config.policy.silence = { thresholdDb: -90, durationMs: 16_000 };
    await f.worker.tick();
    assert.equal(f.worker.getState().current?.slotKey, 'slot-a');
    f.advance(16_000);
    for (const observation of f.observations.values()) observation.observedAt = 16_000;
    await f.worker.tick();
    assert.equal(f.worker.getState().current?.slotKey, 'slot-b');
    assert.equal(f.counts().selections, 2);
    await f.worker.stop();
});
