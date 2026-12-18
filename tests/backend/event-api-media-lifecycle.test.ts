import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { NOW, modules, schema, seedOwnedCommunity } from "./_eventOwnershipFixture";

type EventOwner = ReturnType<ReturnType<typeof convexTest>["withIdentity"]>;

function mainOutput(currentSlug: string, playback: "browser" | "none" = "browser") {
  return {
    currentSlug,
    key: "main",
    label: "Main output",
    credentialRef: "vrcdn/main",
    sourceConsentAccepted: true,
    destinationAuthorityAccepted: true,
    providerRulesAccepted: true,
    rightsClearedMediaAccepted: true,
    playbackLinks: playback === "browser"
      ? [{ platform: "browser" as const, label: "Watch", url: "https://example.com/watch" }]
      : [],
  };
}

async function scheduleOutput(owner: EventOwner, currentSlug: string, playback: "browser" | "none" = "browser") {
  await owner.mutation(api.events.configureVrcdnOutput, mainOutput(currentSlug, playback));
  return owner.mutation(api.events.scheduleEventMediaWorker, { currentSlug });
}

describe("API-created event ownership", () => {
  it("cancels scheduled media work and requests a stop for active media", async () => {
    const t = convexTest({ schema, modules });
    const { identity, userId } = await seedOwnedCommunity(t);
    const createMediaEvent = async (title: string) => {
      const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
        title,
        communitySlug: "faceless",
        startAt: NOW + 86_400_000,
      });
      const scheduled = await scheduleOutput(t.withIdentity(identity), created.slug);
      return { ...created, ...scheduled };
    };

    const configured = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Configured media event",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      published: true,
    });
    const configuredOutput = await t.withIdentity(identity).mutation(
      api.events.configureVrcdnOutput,
      mainOutput(configured.slug),
    );
    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: configured.slug,
      cancelled: true,
      reason: "Cancelled before scheduling.",
    });
    const configuredState = await t.run(async (ctx) => ({
      program: await ctx.db.get(configuredOutput.programId),
      output: await ctx.db.get(configuredOutput.outputId),
    }));
    assert.ok(configuredState.program);
    assert.equal(configuredState.program.state, "ended");
    assert.equal(configuredState.program.currentOutputId, undefined);
    assert.deepEqual(configuredState.program.publicLinks, []);
    assert.equal(configuredState.output?.state, "disabled");
    assert.deepEqual((await t.query(api.events.getPublicBySlug, { slug: configured.slug }))?.mediaLinks, []);
    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.configureVrcdnOutput, {
        ...mainOutput(configured.slug),
        key: "reopened",
        label: "Reopened output",
      }),
      /cancelled event cannot configure/i,
    );
    assert.deepEqual((await t.query(api.events.getPublicBySlug, { slug: configured.slug }))?.mediaLinks, []);

    const queued = await createMediaEvent("Queued media event");
    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: queued.slug,
      cancelled: true,
      reason: "Cancelled for test coverage.",
    });
    const queuedState = await t.run(async (ctx) => ({
      program: await ctx.db.get(queued.programId),
      session: await ctx.db.get(queued.sessionId),
      command: queued.startCommandId === undefined ? null : await ctx.db.get(queued.startCommandId),
    }));
    assert.ok(queuedState.program);
    assert.equal(queuedState.program.state, "ended");
    assert.deepEqual(queuedState.program.publicLinks, []);
    assert.ok(queuedState.session);
    assert.equal(queuedState.session.status, "ended");
    assert.equal(queuedState.session.workerTaskStatus, "stopped");
    assert.equal(queuedState.command?.status, "cancelled");
    assert.equal(
      (await t.query(internal.events.listCommunityManagedEventsForApiOwner, { ownerUserId: userId }))[0]?.status,
      "cancelled",
    );
    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.scheduleEventMediaWorker, {
        currentSlug: queued.slug,
      }),
      /cancelled event cannot schedule/i,
    );

    const active = await createMediaEvent("Active media event");
    await t.run(async (ctx) => {
      await ctx.db.patch(active.sessionId, {
        status: "starting",
        workerTaskStatus: "starting",
        startedAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.patch(active.programId, {
        state: "starting",
        activeSessionId: active.sessionId,
        updatedAt: NOW,
      });
      if (active.startCommandId !== undefined) {
        await ctx.db.patch(active.startCommandId, {
          status: "claimed",
          claimedByWorkerId: "worker-1",
          claimedAt: NOW,
          updatedAt: NOW,
        });
      }
      for (let index = 0; index < 60; index += 1) {
        await ctx.db.insert("eventMediaSessions", {
          programId: active.programId,
          eventId: active.eventId,
          status: "ended",
          workerTaskStatus: "stopped",
          artifactLinks: [],
          createdAt: NOW - index - 1,
          updatedAt: NOW - index - 1,
        });
      }
    });
    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: active.slug,
      cancelled: true,
      reason: "Cancelled while live.",
    });
    const activeState = await t.run(async (ctx) => ({
      program: await ctx.db.get(active.programId),
      session: await ctx.db.get(active.sessionId),
      commands: await ctx.db
        .query("eventMediaCommands")
        .withIndex("by_eventId_createdAt", (query) => query.eq("eventId", active.eventId))
        .collect(),
    }));
    assert.ok(activeState.program);
    assert.equal(activeState.program.state, "stopping");
    assert.deepEqual(activeState.program.publicLinks, []);
    assert.ok(activeState.session);
    assert.equal(activeState.session.status, "stopping");
    assert.equal(activeState.session.workerTaskStatus, "stopping");
    assert.equal(
      activeState.commands.find((command) => command.commandType === "start_program")?.status,
      "cancelled",
    );
    assert.equal(
      activeState.commands.find((command) => command.commandType === "stop_program")?.status,
      undefined,
    );

    const previousBridgeToken = process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN;
    process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN = "test-event-media-bridge-token";
    try {
      await t.mutation(api.events.recordEventMediaWorkerBridgeTaskStatus, {
        bridgeToken: "test-event-media-bridge-token",
        workerId: "worker-1",
        sessionId: active.sessionId,
        status: "starting",
        workerProvider: "aws_ecs",
        workerTaskId: "arn:aws:ecs:us-east-1:123456789012:task/cluster/task-after-cancel",
        workerTaskStatus: "starting",
      });
    } finally {
      if (previousBridgeToken === undefined) {
        delete process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN;
      } else {
        process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN = previousBridgeToken;
      }
    }
    const reportedState = await t.run(async (ctx) => ({
      session: await ctx.db.get(active.sessionId),
      commands: await ctx.db
        .query("eventMediaCommands")
        .withIndex("by_eventId_createdAt", (query) => query.eq("eventId", active.eventId))
        .collect(),
    }));
    assert.ok(reportedState.session);
    assert.equal(reportedState.session.status, "stopping");
    assert.equal(reportedState.session.workerTaskStatus, "stopping");
    assert.equal(
      reportedState.commands.find((command) => command.commandType === "stop_program")?.status,
      "queued",
    );

    await t.withIdentity(identity).mutation(api.events.recordEventMediaWorkerTaskStatus, {
      currentSlug: active.slug,
      sessionId: active.sessionId,
      status: "live",
      workerTaskStatus: "running",
    });
    const operatorReportedState = await t.run(async (ctx) => ({
      program: await ctx.db.get(active.programId),
      session: await ctx.db.get(active.sessionId),
    }));
    assert.ok(operatorReportedState.program);
    assert.equal(operatorReportedState.program.state, "stopping");
    assert.deepEqual(operatorReportedState.program.publicLinks, []);
    assert.ok(operatorReportedState.session);
    assert.equal(operatorReportedState.session.status, "stopping");
    assert.equal(operatorReportedState.session.workerTaskStatus, "stopping");
  });

  it("never publishes stale media outputs for a cancelled event", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Cancelled stale output",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      mediaLinks: [
        { type: "watch", label: "Watch", url: "https://example.com/authored-watch" },
        { type: "ticket", label: "Tickets", url: "https://example.com/tickets" },
      ],
      published: true,
    });
    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: created.slug,
      cancelled: true,
      reason: "Cancelled for test coverage.",
    });
    await t.run(async (ctx) => {
      const playbackLinks = [
        { platform: "browser" as const, label: "Watch", url: "https://example.com/stale" },
      ];
      const programId = await ctx.db.insert("eventMediaPrograms", {
        eventId: created.eventId,
        state: "ready",
        publicLinks: playbackLinks,
        directFallbackLinks: [],
        createdAt: NOW,
        updatedAt: NOW,
      });
      const outputId = await ctx.db.insert("eventMediaOutputs", {
        programId,
        eventId: created.eventId,
        key: "stale",
        type: "vrcdn",
        accountModel: "operator_owned",
        state: "ready",
        label: "Stale output",
        playbackLinks,
        createdAt: NOW,
        updatedAt: NOW,
      });
      await ctx.db.patch(programId, { currentOutputId: outputId });
    });

    const publicEvent = await t.query(api.events.getPublicBySlug, { slug: created.slug });
    const editableEvent = await t.withIdentity(identity).query(api.events.getEditableBySlug, {
      slug: created.slug,
    });
    assert.equal(publicEvent?.status, "cancelled");
    assert.deepEqual(publicEvent?.authoredMediaLinks.map((link) => link.type), ["ticket"]);
    assert.deepEqual(publicEvent?.mediaLinks.map((link) => link.type), ["ticket"]);
    assert.deepEqual(editableEvent?.authoredMediaLinks.map((link) => link.type), ["watch", "ticket"]);
  });

  it("does not reschedule a worker after its start command has been claimed", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Claimed worker start",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
    });
    const scheduled = await scheduleOutput(t.withIdentity(identity), created.slug, "none");
    assert.ok(scheduled.startCommandId);
    await t.run((ctx) =>
      ctx.db.patch(scheduled.startCommandId!, {
        status: "claimed",
        claimedByWorkerId: "worker-1",
        claimedAt: NOW,
        updatedAt: NOW,
      }),
    );
    const before = await t.run((ctx) => ctx.db.get(scheduled.sessionId));

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.scheduleEventMediaWorker, {
        currentSlug: created.slug,
        scheduledStartAt: (before?.scheduledStartAt ?? NOW) + 60_000,
      }),
      /start is already in progress/i,
    );
    const after = await t.run((ctx) => ctx.db.get(scheduled.sessionId));
    assert.equal(after?.scheduledStartAt, before?.scheduledStartAt);
  });

  it("claims only due lifecycle commands and lets a restarted bridge reconcile prior tasks", async () => {
    const previousBridgeToken = process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN;
    process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN = "test-event-media-bridge-token";

    try {
      const t = convexTest({ schema, modules });
      const { identity } = await seedOwnedCommunity(t);
      const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
        title: "Future media event",
        communitySlug: "faceless",
        startAt: Date.now() + 86_400_000,
      });
      const scheduled = await scheduleOutput(t.withIdentity(identity), created.slug);
      assert.ok(scheduled.startCommandId);
      const now = Date.now();

      await t.run(async (ctx) => {
        for (let index = 0; index < 50; index += 1) {
          await ctx.db.insert("eventMediaCommands", {
            programId: scheduled.programId,
            eventId: created.eventId,
            commandType: "switch_next",
            status: "queued",
            actorSurface: "web",
            publicFallbackLinks: [],
            availableAt: now - 1_000,
            createdAt: now - 1_000 + index,
            updatedAt: now - 1_000 + index,
          });
        }
      });

      assert.equal(
        await t.mutation(api.events.claimEventMediaWorkerCommand, {
          bridgeToken: "test-event-media-bridge-token",
          workerId: "new-bridge",
        }),
        null,
      );

      const stopCommandId = await t.run((ctx) =>
        ctx.db.insert("eventMediaCommands", {
          programId: scheduled.programId,
          eventId: created.eventId,
          sessionId: scheduled.sessionId,
          commandType: "stop_program",
          status: "queued",
          actorSurface: "worker",
          publicFallbackLinks: [],
          availableAt: now - 1,
          createdAt: now,
          updatedAt: now,
        }),
      );
      const claimedStop = await t.mutation(api.events.claimEventMediaWorkerCommand, {
        bridgeToken: "test-event-media-bridge-token",
        workerId: "new-bridge",
      });
      assert.equal(claimedStop?.commandId, stopCommandId);
      assert.equal(claimedStop?.commandType, "stop_program");
      assert.equal(
        await t.mutation(api.events.claimEventMediaWorkerCommand, {
          bridgeToken: "test-event-media-bridge-token",
          workerId: "new-bridge",
        }),
        null,
      );

      await t.run(async (ctx) => {
        await ctx.db.patch(scheduled.startCommandId!, { availableAt: now - 1 });
        await ctx.db.patch(scheduled.sessionId, {
          status: "starting",
          workerId: "old-bridge",
          workerProvider: "aws_ecs",
          workerTaskId: "arn:aws:ecs:us-east-1:123456789012:task/cluster/task-1",
          workerTaskDefinitionArn: "arn:aws:ecs:us-east-1:123456789012:task-definition/vrdex-worker:1",
          workerTaskStatus: "starting",
          updatedAt: now,
        });
      });

      const sessions = await t.query(api.events.listEventMediaWorkerBridgeSessions, {
        bridgeToken: "test-event-media-bridge-token",
        workerId: "new-bridge",
      });
      assert.deepEqual(sessions.map((session) => session.sessionId), [scheduled.sessionId]);

      const claimedStart = await t.mutation(api.events.claimEventMediaWorkerCommand, {
        bridgeToken: "test-event-media-bridge-token",
        workerId: "new-bridge",
      });
      assert.equal(claimedStart?.commandId, scheduled.startCommandId);
      assert.equal(claimedStart?.commandType, "start_program");
    } finally {
      if (previousBridgeToken === undefined) {
        delete process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN;
      } else {
        process.env.VRDEX_EVENT_MEDIA_BRIDGE_TOKEN = previousBridgeToken;
      }
    }
  });
});
