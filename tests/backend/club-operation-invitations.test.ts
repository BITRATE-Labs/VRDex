import assert from "node:assert/strict";
import { it } from "node:test";
import { queued, ref } from "./_clubOperationFixture";
import type { Id } from "../../convex/_generated/dataModel";
import { publishedClubEvent } from "./_connectedClubFixture";

type QueuedClub = Awaited<ReturnType<typeof queued>>;

async function scheduleCreation(s: QueuedClub, worldId: string) {
  await s.t.run((ctx) =>
    ctx.db.patch(s.operationId, {
      payload: {
        kind: "create_instance",
        worldId,
        access: "members",
        region: "us",
      },
      readyAt: Date.now() + 3600000,
    }),
  );
}

async function completeCreation(s: QueuedClub, worldId: string) {
  await s.t.run((ctx) =>
    ctx.db.patch(s.operationId, {
      state: "succeeded",
      result: {
        worldId,
        instanceId:
          "123~group(grp_11111111-1111-1111-1111-111111111111)~groupAccessType(members)",
      },
    }),
  );
}

async function assertDependencyUnavailable(
  s: QueuedClub,
  stage: "claim" | "authorize",
  inviteId: Id<"clubOperations">,
  claim: { nonce: string } | undefined,
) {
  if (stage === "claim")
    assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  else
    assert.deepEqual(
      await s.t.mutation(ref("authorizeSubmission"), {
        ...s.worker,
        operationId: inviteId,
        nonce: claim!.nonce,
        authority: s.authority,
        friendship: "friend",
      }),
      { authorized: false, code: "dependency_unavailable" },
    );
}


it("dependent invitations wait for the selected creation and use only its confirmed destination", async () => {
  const s = await queued();
  const worldId = "wrld_44444444-4444-4444-4444-444444444444";
  const targetUserId = "usr_55555555-5555-5555-5555-555555555555";
  await scheduleCreation(s, worldId);
  const [inviteId] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "dependent_invite",
    payloads: [
      {
        kind: "invite_to_created_instance",
        creationOperationId: s.operationId,
        creationRevision: 1,
        targetUserId,
      },
    ],
    schedule: { kind: "fixed", dueAt: Date.now() },
  });
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(inviteId)))!.state,
    "pending",
  );
  const instanceId =
    "123~group(grp_11111111-1111-1111-1111-111111111111)~groupAccessType(members)";
  await s.t.run(async (ctx) => {
    await ctx.db.patch(s.operationId, {
      state: "succeeded",
      result: { worldId, instanceId },
    });
    await ctx.db.patch(inviteId, { readyAt: Date.now() });
  });
  const claim = await s.t.mutation(ref("claim"), s.worker);
  assert.deepEqual(claim.payload, {
    kind: "invite_to_instance",
    targetUserId,
    worldId,
    instanceId,
  });
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(inviteId)))!.payload.kind,
    "invite_to_created_instance",
  );
  assert.deepEqual(
    await s.t.mutation(ref("authorizeSubmission"), {
      ...s.worker,
      operationId: inviteId,
      nonce: claim.nonce,
      authority: s.authority,
      friendship: "friend",
    }),
    { authorized: true, code: null },
  );
});
it("creation edits invalidate reviewed invitations at claim and final authorization", async () => {
  const worldA = "wrld_44444444-4444-4444-4444-444444444444";
  const worldB = "wrld_66666666-6666-6666-6666-666666666666";
  const instanceId =
    "123~group(grp_11111111-1111-1111-1111-111111111111)~groupAccessType(members)";
  for (const changedField of ["world", "access"] as const) {
    for (const stage of ["claim", "authorize"] as const) {
      const s = await queued();
      const creation = {
        kind: "create_instance",
        worldId: worldA,
        access: "members",
        region: "us",
      } as const;
      const targetUserId = "usr_55555555-5555-5555-5555-555555555555";
      const schedule = { kind: "fixed", dueAt: Date.now() };
      await s.t.run((ctx) =>
        ctx.db.patch(s.operationId, {
          payload: creation,
          readyAt: Date.now() + 3600000,
        }),
      );
      const [inviteId] = await s.owner.mutation(ref("enqueue"), {
        communityProfileId: s.communityProfileId,
        requestId: `changed_${changedField}_${stage}`,
        payloads: [{
          kind: "invite_to_created_instance",
          creationOperationId: s.operationId,
          creationRevision: 1,
          targetUserId,
        }],
        schedule,
      });
      const reviewed = await s.t.run((ctx) => ctx.db.get(inviteId));
      assert.equal(reviewed!.dependencyRevision, 1);
      let claim;
      if (stage === "authorize") {
        await s.t.run((ctx) =>
          ctx.db.patch(s.operationId, {
            state: "succeeded",
            result: { worldId: worldA, instanceId },
          }),
        );
        claim = await s.t.mutation(ref("claim"), s.worker);
        assert.equal(claim.operationId, inviteId);
        // A pending creation can still be edited while an invitation is claimed.
        await s.t.run((ctx) =>
          ctx.db.patch(s.operationId, { state: "pending" }),
        );
      }
      const editedCreation = changedField === "world"
        ? { ...creation, worldId: worldB }
        : { ...creation, access: "plus" };
      await s.owner.mutation(ref("edit"), {
        expectedRevision: 1,
        operationId: s.operationId,
        payload: editedCreation,
        schedule,
      });
      await s.t.run((ctx) =>
        ctx.db.patch(s.operationId, {
          state: "succeeded",
          result: {
            worldId: editedCreation.worldId,
            instanceId,
          },
        }),
      );
      await assertDependencyUnavailable(s, stage, inviteId, claim);
      const invite = await s.t.run((ctx) => ctx.db.get(inviteId));
      assert.equal(invite!.state, "rejected");
      assert.equal(invite!.code, "dependency_unavailable");
    }
  }
});
it("ordinary invitation edits preserve review and cannot approve a changed parent", async () => {
  const s = await queued();
  const worldA = "wrld_44444444-4444-4444-4444-444444444444";
  const worldB = "wrld_66666666-6666-6666-6666-666666666666";
  const schedule = { kind: "fixed", dueAt: Date.now() };
  const creation = { kind: "create_instance", worldId: worldA, access: "members", region: "us" };
  const payload = {
    kind: "invite_to_created_instance",
    creationOperationId: s.operationId,
    creationRevision: 1,
    targetUserId: "usr_55555555-5555-5555-5555-555555555555",
  };
  await s.t.run((ctx) => ctx.db.patch(s.operationId, {
    payload: creation, readyAt: Date.now() + 3600000,
  }));
  const [inviteId] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId, requestId: "reviewed_invite",
    payloads: [payload], schedule,
  });
  const editedPayload = { ...payload, targetUserId: "usr_77777777-7777-7777-7777-777777777777" };
  const editedSchedule = { ...schedule, dueAt: schedule.dueAt + 60000 };
  await s.owner.mutation(ref("edit"), {
    expectedRevision: 1,
    operationId: inviteId, payload: editedPayload, schedule: editedSchedule,
  });
  const edited = await s.t.run((ctx) => ctx.db.get(inviteId));
  assert.equal(edited!.dependencyRevision, 1);
  assert.deepEqual(edited!.payload, editedPayload);
  assert.equal(edited!.dueAt, editedSchedule.dueAt);
  const [otherCreation] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId, requestId: "other_creation",
    payloads: [{ ...creation, worldId: worldB }], schedule,
  });
  await assert.rejects(s.owner.mutation(ref("edit"), {
    expectedRevision: 2,
    operationId: inviteId,
    payload: { ...editedPayload, creationOperationId: otherCreation },
    schedule: editedSchedule,
  }), /Instance creation is unavailable/);
  await s.owner.mutation(ref("cancel"), { operationId: otherCreation, expectedRevision: 1 });
  await s.owner.mutation(ref("edit"), {
    expectedRevision: 1,
    operationId: s.operationId, payload: { ...creation, worldId: worldB }, schedule,
  });
  // Neither the generic editor's old payload nor a caller supplying the live
  // revision can turn a timing/recipient edit into a new destination approval.
  for (const creationRevision of [1, 2]) {
    await assert.rejects(s.owner.mutation(ref("edit"), {
      expectedRevision: 2,
      operationId: inviteId, payload: { ...editedPayload, creationRevision }, schedule,
    }), /Instance creation is unavailable/);
  }
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(inviteId)), edited);
  await s.owner.mutation(ref("cancel"), { operationId: inviteId, expectedRevision: 2 });
  const [replacement] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId, requestId: "rereview_invite",
    payloads: [{ ...editedPayload, creationRevision: 2 }], schedule,
  });
  await s.t.run((ctx) => ctx.db.patch(s.operationId, {
    state: "succeeded", result: { worldId: worldB,
      instanceId: "123~group(grp_11111111-1111-1111-1111-111111111111)~groupAccessType(members)" },
  }));
  const claim = await s.t.mutation(ref("claim"), s.worker);
  assert.equal(claim.operationId, replacement);
  assert.equal(claim.payload.worldId, worldB);
  assert.deepEqual(await s.t.mutation(ref("authorizeSubmission"), {
    ...s.worker, operationId: replacement, nonce: claim.nonce,
    authority: s.authority, friendship: "friend",
  }), { authorized: true, code: null });
});
it("older dependent invitations without a reviewed creation revision fail closed", async () => {
  for (const missing of ["caller", "stored"] as const) {
    for (const stage of ["claim", "authorize"] as const) {
      const s = await queued();
      const worldId = "wrld_44444444-4444-4444-4444-444444444444";
      await scheduleCreation(s, worldId);
      const [inviteId] = await s.owner.mutation(ref("enqueue"), {
        communityProfileId: s.communityProfileId,
        requestId: `older_invite_${stage}`,
        payloads: [{
          kind: "invite_to_created_instance",
          creationOperationId: s.operationId,
          creationRevision: 1,
          targetUserId: "usr_55555555-5555-5555-5555-555555555555",
        }],
        schedule: { kind: "fixed", dueAt: Date.now() },
      });
      await completeCreation(s, worldId);
      let claim;
      if (stage === "authorize") {
        claim = await s.t.mutation(ref("claim"), s.worker);
        assert.equal(claim.operationId, inviteId);
      }
      await s.t.run(async (ctx) => {
        const job = await ctx.db.get(inviteId);
        await ctx.db.patch(inviteId, missing === "stored"
          ? { dependencyRevision: undefined }
          : { payload: { ...job!.payload, creationRevision: undefined } });
      });
      if (stage === "claim") {
        const job = await s.t.run((ctx) => ctx.db.get(inviteId));
        await assert.rejects(s.owner.mutation(ref("edit"), {
          expectedRevision: 1,
          operationId: inviteId, payload: job!.payload, schedule: job!.schedule,
        }), /Instance creation is unavailable/);
      }
      await assertDependencyUnavailable(s, stage, inviteId, claim);
      assert.equal(
        (await s.t.run((ctx) => ctx.db.get(inviteId)))!.code,
        "dependency_unavailable",
      );
    }
  }
});
it("creation event reassociation rejects reviewed dependent invitations at claim and final authorization", async () => {
  for (const stage of ["claim", "authorize"]) {
    const s = await queued();
    const worldId = "wrld_44444444-4444-4444-4444-444444444444";
    const payload = {
      kind: "create_instance",
      worldId,
      access: "members",
      region: "us",
    };
    const dueAt = Date.now();
    const [eventA, eventB] = await s.t.run(async (ctx) => {
      const events = [];
      for (const slug of ["event-a", "event-b"])
        events.push(
          await ctx.db.insert("events", {
            slug,
            title: slug,
            sortTitle: slug,
            startAt: dueAt,
            communityProfileId: s.communityProfileId,
            sourceType: "manual",
            sourceLabel: "test",
            eventStatus: "scheduled",
            publicationState: "published",
            publishedAt: dueAt,
            updatedAt: dueAt,
          }),
        );
      await ctx.db.patch(s.operationId, {
        payload: payload as any,
        eventId: events[0],
        schedule: { kind: "fixed", dueAt, eventId: events[0] },
        dueAt,
        readyAt: dueAt,
      });
      return events;
    });
    const [inviteId] = await s.owner.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId: "event_dependency",
      payloads: [
        {
          kind: "invite_to_created_instance",
          creationOperationId: s.operationId,
          creationRevision: 1,
          targetUserId: "usr_55555555-5555-5555-5555-555555555555",
        },
      ],
      schedule: { kind: "fixed", dueAt },
    });
    let claim;
    if (stage === "authorize") {
      await completeCreation(s, worldId);
      claim = await s.t.mutation(ref("claim"), s.worker);
      // Simulate an in-flight invitation while a prior creation revision changes.
      await s.t.run((ctx) => ctx.db.patch(s.operationId, { state: "pending" }));
    }
    await s.owner.mutation(ref("edit"), {
      expectedRevision: 1,
      operationId: s.operationId,
      payload,
      schedule: { kind: "fixed", dueAt, eventId: eventB },
    });
    await completeCreation(s, worldId);
    await s.t.run((ctx) => ctx.db.patch(eventB, { eventStatus: "cancelled" }));
    if (stage === "claim")
      assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
    else
      assert.equal(
        (
          await s.t.mutation(ref("authorizeSubmission"), {
            ...s.worker,
            operationId: inviteId,
            nonce: claim.nonce,
            authority: s.authority,
            friendship: "friend",
          })
        ).authorized,
        false,
      );
    const invite = await s.t.run((ctx) => ctx.db.get(inviteId));
    assert.equal(invite!.state, "rejected");
    assert.equal(invite!.code, "dependency_unavailable");
    assert.equal(invite!.eventId, eventA);
    assert.deepEqual(invite!.schedule, { kind: "fixed", dueAt });
  }
});
it("dependent invitations cannot precede creation and later parent timing changes reject without detaching schedules", async () => {
  const s = await queued();
  const dueAt = Date.now() + 60000;
  await s.t.run((ctx) =>
    ctx.db.patch(s.operationId, {
      payload: {
        kind: "create_instance",
        worldId: "wrld_44444444-4444-4444-4444-444444444444",
        access: "members",
        region: "us",
      },
      dueAt,
      readyAt: dueAt,
      schedule: { kind: "fixed", dueAt },
    }),
  );
  const payload = {
    kind: "invite_to_created_instance",
    creationOperationId: s.operationId,
    creationRevision: 1,
    targetUserId: "usr_55555555-5555-5555-5555-555555555555",
  };
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "timing_invite",
    payloads: [payload],
    schedule: { kind: "fixed", dueAt: Date.now() },
  };
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), args),
    /before instance creation/,
  );
  const [id] = await s.owner.mutation(ref("enqueue"), {
    ...args,
    schedule: { kind: "fixed", dueAt },
  });
  await assert.rejects(
    s.owner.mutation(ref("edit"), {
      expectedRevision: 1,
      operationId: id,
      payload,
      schedule: args.schedule,
    }),
    /before instance creation/,
  );
  await s.t.run(async (ctx) => {
    await ctx.db.patch(s.operationId, {
      dueAt: dueAt + 60000,
      schedule: { kind: "fixed", dueAt: dueAt + 60000 },
    });
    await ctx.db.patch(id, { readyAt: Date.now() });
  });
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  const rejected = await s.t.run((ctx) => ctx.db.get(id));
  assert.equal(rejected!.code, "instance_creation_rescheduled");
  assert.deepEqual(rejected!.schedule, { kind: "fixed", dueAt });
  assert.equal(rejected!.payload.kind, "invite_to_created_instance");
  const eventId = await s.t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      slug: "dependency-time",
      title: "Event",
      sortTitle: "event",
      startAt: dueAt + 120000,
      ...publishedClubEvent(s.communityProfileId),
    });
    await ctx.db.patch(s.operationId, {
      eventId,
      schedule: { kind: "event_relative", eventId, offsetMs: 0 },
      dueAt: Date.now(),
    });
    return eventId;
  });
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      ...args,
      requestId: "event_timing_invite",
      schedule: { kind: "fixed", dueAt },
    }),
    /before instance creation/,
  );
  const [relativeId] = await s.owner.mutation(ref("enqueue"), {
    ...args,
    requestId: "relative_invite",
    schedule: { kind: "event_relative", eventId, offsetMs: 60000 },
    reviewedDueAt: dueAt + 180000,
  });
  const relative = await s.t.run((ctx) => ctx.db.get(relativeId));
  assert.equal(relative!.dueAt, dueAt + 180000);
});
it("failed or foreign creation never substitutes another destination", async () => {
  const s = await queued();
  const worldId = "wrld_44444444-4444-4444-4444-444444444444";
  await scheduleCreation(s, worldId);
  const [inviteId] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "dependent_failure",
    payloads: [
      {
        kind: "invite_to_created_instance",
        creationOperationId: s.operationId,
        creationRevision: 1,
        targetUserId: "usr_55555555-5555-5555-5555-555555555555",
      },
    ],
    schedule: { kind: "fixed", dueAt: Date.now() },
  });
  await s.t.run((ctx) =>
    ctx.db.patch(s.operationId, { state: "indeterminate" }),
  );
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(inviteId)))!.code,
    "instance_creation_failed",
  );
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId: "failed_reuse",
      payloads: [
        {
          kind: "invite_to_created_instance",
          creationOperationId: s.operationId,
          creationRevision: 1,
          targetUserId: "usr_55555555-5555-5555-5555-555555555555",
        },
      ],
      schedule: { kind: "fixed", dueAt: Date.now() },
    }),
  );
});

it("immediate dependent invitations retain review, server ordering and event cancellation", async () => {
  const s = await queued();
  const creation = {
    kind: "create_instance",
    worldId: "wrld_44444444-4444-4444-4444-444444444444",
    access: "members",
    region: "us",
  } as const;
  const eventId = await s.t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      slug: "immediate-event",
      title: "Immediate event",
      sortTitle: "event",
      communityProfileId: s.communityProfileId,
      startAt: Date.now() + 3600000,
      sourceType: "manual",
      sourceLabel: "test",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: Date.now(),
    });
    await ctx.db.patch(s.operationId, {
      payload: creation,
      eventId,
      schedule: { kind: "fixed", dueAt: Date.now() + 3600000, eventId },
      dueAt: Date.now() + 3600000,
      readyAt: Date.now() + 3600000,
    });
    return eventId;
  });
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "immediate_dependency",
    payloads: [
      {
        kind: "invite_to_created_instance",
        creationOperationId: s.operationId,
        creationRevision: 1,
        targetUserId: "usr_55555555-5555-5555-5555-555555555555",
      },
    ],
    schedule: { kind: "immediate" },
  };
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), args),
    /before instance creation/,
  );
  await s.owner.mutation(ref("edit"), {
    expectedRevision: 1,
    operationId: s.operationId,
    payload: creation,
    schedule: { kind: "immediate", eventId },
  });
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), args),
    /Instance creation is unavailable/,
  );
  args.payloads[0].creationRevision = 2;
  const [inviteId] = await s.owner.mutation(ref("enqueue"), args);
  const invite = await s.t.run((ctx) => ctx.db.get(inviteId));
  assert.equal(invite!.dependencyRevision, 2);
  assert.equal(invite!.eventId, eventId);
  const parent = await s.t.run((ctx) => ctx.db.get(s.operationId));
  assert.ok(invite!.dueAt >= parent!.dueAt);
  assert.deepEqual(parent!.schedule, { kind: "immediate", eventId });
  const revisions = await s.t.run((ctx) =>
    ctx.db.query("clubOperationRevisions").take(10),
  );
  assert.equal(revisions[0].schedule.kind, "fixed");
  await s.t.run(async (ctx) => {
    await ctx.db.patch(s.operationId, {
      state: "succeeded",
      result: { worldId: creation.worldId, instanceId: "123" },
    });
    await ctx.db.patch(eventId, { startAt: Date.now() + 7200000 });
  });
  const [secondInvite] = await s.owner.mutation(ref("enqueue"), {
    ...args,
    requestId: "immediate_after_success",
  });
  assert.ok(
    (await s.t.run((ctx) => ctx.db.get(secondInvite)))!.dueAt <
      Date.now() + 60000,
  );
  await s.t.run((ctx) => ctx.db.patch(eventId, { eventStatus: "cancelled" }));
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      ...args,
      requestId: "explicit_cancelled",
      schedule: { kind: "immediate", eventId },
    }),
    /unavailable/i,
  );
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(inviteId)))!.state,
    "cancelled",
  );
});
