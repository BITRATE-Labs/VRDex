import { loadEventsWithFixtureCapacity } from "./_eventCapacityFixture";
import { seedBroadcastProgram, prepareScheduledWorker } from "./_broadcastProgramFixture";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { schema } from "./_convexTestSchema";
import { createProofWorker as createEventWorker, syntheticInputs } from '../../scripts/event-proof-fixtures.mjs';

export const worker = (name: string) => makeFunctionReference<"mutation">(`eventMediaWorker:${name}`);
const modules = {
    "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
    "../../convex/events.ts": loadEventsWithFixtureCapacity,
    "../../convex/eventMediaWorker.ts": () => import("../../convex/eventMediaWorker"),
};
export const bridgeToken = "worker-test-only-credential";
process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN = bridgeToken;
export async function fixture() {
    const t = convexTest({ schema, modules });
    const { owner, event, output } = await seedBroadcastProgram(t);
    const scheduled = await owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug: event.slug });
    const { args } = await prepareScheduledWorker(t, scheduled, event.eventId, bridgeToken);
    return { t, owner, event, output, scheduled, args };
}
export function runtimeFixture(options: Record<string, unknown> = {}) {
    let now = 0, encoded = 0, renderedSlotKey: string | undefined, renderedSourceId: string | undefined;
    let fenced = 0, selections = 0, ackCount = 0, successfulAckCount = 0, holds = 0, prepared = 0;
    let commands: any[] = [];
    const config: any = { sessionDeadline: 1000000, mode: "automatic", policy: {}, sources: [{ id: "a", eventSlotId: "slot-a", publicUrl: "https://stream.vrcdn.live/live/a.live.ts", type: "vrcdn_link" }], slots: [{ slotKey: "slot-a", sourceId: "a", startAt: 0, available: true }], outputs: [{ id: "out" }], outputId: "out" };
    const observations = new Map<string, any>();
    observations.set("slot-a",{slotKey:"slot-a",sourceId:"a",revision:1,ready:true,progressing:true,observedAt:0});
    const renderer = { start: async () => { }, stop: async () => { }, subscribe: () => () => { }, reconcileSources: async (sources: any[]) => { prepared += sources.length; }, getInputs: () => [...observations.values()].map(o => ({ source: {...o,revision:o.revision??1}, getObservation: () => ({ ...o, revision:o.revision??1, observedAt: typeof options.observationClock === "function" ? options.observationClock() : o.observedAt }) })), selectSource: (slot: string) => { selections++; return true; }, hold: () => { holds++; }, getState: () => ({ running: true, outputMs: encoded, renderedSlotKey, renderedSourceId, renderedSourceRevision:renderedSourceId?1:undefined }) };
    const control = async (name: string, args: any) => {
        if (name === "acquireSession" || name === "renewSession")
            return { granted: true, epoch: 1, serverNow: 0, expiresAt: 30000, renewAfterMs: 10000, configuration: config };
        if (name === "refreshConfiguration")
            return { granted: true, serverNow: now, configuration: config };
        if (name === "claimCommands")
            return { granted: true, commands };
        if (name === "acknowledgeCommand") {
            ackCount++; if(args.outcome==='succeeded')successfulAckCount++;
            commands = [];
            return { accepted: true };
        }
        return { accepted: true };
    };
    const worker = createEventWorker({ identity: { eventId: "e", sessionId: "s", workerId: "unique", epoch: 0 }, control: (name: string, args: any) => typeof options.controlFilter === "function" ? options.controlFilter(name, args, control) : control(name, args), clock: () => now, renderer, inputs: syntheticInputs(async (s: any) => s.publicUrl), checkEnabled: async () => true, outputs: { start: async () => { }, enqueue: () => { }, getState: () => ({ publishing: true }), stopNow: () => { fenced++; }, stop: async () => { } }, ...options });
    const tickOnce=worker.tick;worker.tick=async()=>{for(let i=0;i<4;i++)await tickOnce();};
    return { worker, renderer, config, observations, advance: (n: number) => { now = n; }, encoded: (slot: string | undefined = "slot-a") => { encoded += 100; renderedSlotKey = slot; renderedSourceId = slot ? "a" : undefined; }, slate: () => { encoded += 100; renderedSlotKey = undefined; renderedSourceId = undefined; }, command: (type = "switch_source", sequence = 1) => { commands = [{ _id: `c${sequence}`, sequence, commandType: type, targetSourceId: "a" }]; }, counts: () => ({ fenced, selections, ackCount, successfulAckCount, holds, prepared }) };
}
export async function admittedBeforeAcquisition() {
    const f = await fixture();
    await f.t.mutation(worker('admitDispatch'), { bridgeToken, eventId: f.event.eventId, sessionId: f.args.sessionId, dispatchId: 'managed' });
    await f.t.mutation(worker('recordDispatchedTask'), { bridgeToken, sessionId: f.args.sessionId, dispatchId: 'managed', taskArn: 'managed-task', taskDefinitionArn: 'managed-definition' });
    await f.t.run(async ({ db }) => { if (f.scheduled.startCommandId)
        await db.patch(f.scheduled.startCommandId, { status: 'succeeded' }); });
    const client = { query: (ref: any, args: any) => f.t.query(ref, args), mutation: (ref: any, args: any) => f.t.mutation(ref, args) };
    return { ...f, client, config: { bridgeToken, workerId: 'bridge', cluster: 'local-test', redactValues: [] } };
}
export async function drainReceiptCallbacks() {
  for (let i = 0; i < 4; i++)
    await new Promise<void>((resolve) => setImmediate(resolve));
}
