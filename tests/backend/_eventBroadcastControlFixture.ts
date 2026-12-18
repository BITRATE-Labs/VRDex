import { loadEventsWithFixtureCapacity } from "./_eventCapacityFixture";
import { broadcastPerformer, seedBroadcastProgram, prepareScheduledWorker } from "./_broadcastProgramFixture";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { schema } from "./_convexTestSchema";

export const worker = (name: string) =>
  makeFunctionReference<"mutation">(`eventMediaWorker:${name}`);
const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/events.ts": loadEventsWithFixtureCapacity,
  "../../convex/adminMode.ts": () => import("../../convex/adminMode"),
  "../../convex/eventMediaSources.ts": () =>
    import("../../convex/eventMediaSources"),
  "../../convex/eventMediaControlMigration.ts": () =>
    import("../../convex/eventMediaControlMigration"),
  "../../convex/eventMediaWorker.ts": () =>
    import("../../convex/eventMediaWorker"),
};
const bridgeToken = "worker-test-only-credential";
process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN = bridgeToken;

async function setupFixture() {
  const t = convexTest({ schema, modules });
  const { owner, event, output } = await seedBroadcastProgram(t);
  async function schedule() {
    // Seed an already admitted session: these tests exercise control mutations,
    // not capacity admission. The production measured allocation map stays empty.
    const scheduled = await t.run(async ({ db }) => {
      const now = Date.now();
      const sessionId = await db.insert("eventMediaSessions", {
        programId: output.programId, eventId: event.eventId,
        outputId: output.outputId, controlProtocolVersion: 2,
        committedIntent: { kind: "automatic" }, intentSequence: 0,
        status: "scheduled", nextCommandSequence: 2,
        scheduledStartAt: now, readyDeadlineAt: now + 180_000,
        createdAt: now, updatedAt: now,
      });
      const startCommandId = await db.insert("eventMediaCommands", {
        programId: output.programId, eventId: event.eventId, sessionId,
        commandType: "start_program", sequence: 1, status: "queued",
        targetOutputId: output.outputId, publicFallbackLinks: [],
        actorSurface: "web", availableAt: now, createdAt: now, updatedAt: now,
      });
      await db.patch(output.programId, {
        activeSessionId: sessionId, currentOutputId: output.outputId,
        state: "ready", updatedAt: now,
      });
      return { sessionId, startCommandId };
    });
    return prepareScheduledWorker(t, scheduled, event.eventId, bridgeToken);
  }
  return { t, owner, event, output, schedule };
}
export async function fixture() {
  const f = await setupFixture();
  return { ...f, ...(await f.schedule()) };
}

export async function controlFixture() {
  const f = await fixture();
  const sourceId = await f.t.run((ctx) =>
    ctx.db.insert("eventMediaSources", {
      programId: f.output.programId,
      eventId: f.event.eventId,
      key: "source_a",
      position: 0,
      type: "vrcdn_link",
      purpose: "program",
      state: "ready",
      label: "A",
      revision: 1,
      input: { kind: "vrcdn", streamId: "source_a" },
      publicUrl: "https://stream.vrcdn.live/live/source_a.live.ts",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const lease = await f.t.mutation(worker("acquireSession"), f.args);
  const args = { ...f.args, epoch: lease.epoch };
  const take = (key = "take") =>
    f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "switch_source",
      targetSourceKey: "source_a",
      idempotencyKey: key,
    });
  const receipt = async (id: any) =>
    (await f.t.run((ctx) => ctx.db.get(id))) as any;
  const begin = async (id: any) => {
    const c = await receipt(id);
    return f.t.mutation(worker("beginPreparation"), {
      ...args,
      commandId: id,
      sequence: c.sequence,
    });
  };
  const promote = async (id: any) => {
    const c = await receipt(id);
    return f.t.mutation(worker("promoteOperation"), {
      ...args,
      commandId: id,
      sequence: c.sequence,
      target: c.controlTarget,
    });
  };
  const ack = async (id: any, more = {}) => {
    const c = await receipt(id);
    return f.t.mutation(worker("acknowledgeCommand"), {
      ...args,
      commandId: id,
      sequence: c.sequence,
      outcome: "succeeded",
      intentSequence: c.sequence,
      outputMs: 100,
      observedSourceId: sourceId,
      sourceRevision: 1,
      slotKey: `manual-${sourceId}`,
      observedOutputId: f.output.outputId,
      observedState: "live",
      ...more,
    });
  };
  return { ...f, args, sourceId, take, receipt, begin, promote, ack };
}
export async function projectedControlFixture(mode: "automatic" | "manual" = "automatic") {
  const f = await controlFixture();
  const profile = await f.t.run(async ({ db }) => {
    const person = await db.insert("profiles", broadcastPerformer("dj", "vrcdn:source_a"));
    const slot = await db.insert("eventSlots", {
      eventId: f.event.eventId,
      position: 0,
      startAt: Date.now() - 1000,
      personProfileId: person,
      selectedStreamId: "source_a",
      displayLabel: "DJ",
      roleLabel: "DJ",
      sourceType: "manual",
      sourceLabel: "Owner",
      confidence: 1,
      reviewState: "confirmed",
      updatedAt: Date.now(),
    });
    return { person, slot };
  });
  const config = (await f.t.mutation(worker("refreshConfiguration"), f.args))
    .configuration;
  const source = config.sources.find(
    (s: { eventSlotId: string }) => s.eventSlotId === profile.slot,
  )!;
  if (mode === "manual") await f.t.run(({db}) => db.patch(f.args.sessionId, {
    committedIntent: {kind:"manual", sourceId:f.sourceId, revision:1},
    broadcastMode:"manual",
  }));
  const c = await f.owner.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug,
    type: "switch_next",
    idempotencyKey: "profile",
  });
  await f.begin(c.commandId);
  return { ...f, profile, projectedSource: source, operation: c };
}
