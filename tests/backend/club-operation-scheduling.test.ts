import { insertStaffAuthority, publishingStaff, staffSubject } from "./_connectedClubFixture";
import assert from "node:assert/strict";
import { it } from "node:test";
import { queued, ref, setup } from "./_clubOperationFixture";

it("immediate schedules use server time and preserve the original time on replay", async (test) => {
  const s = await setup();
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, {
      enabledFeatures: ["membership_management"],
    }),
  );
  const now = Date.now();
  test.mock.method(Date, "now", () => now);
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "immediate_replay",
    payloads: [
      {
        kind: "invite_member",
        targetUserId: "usr_33333333-3333-3333-3333-333333333333",
      },
    ],
    schedule: { kind: "immediate" },
  };
  const ids = await s.owner.mutation(ref("enqueue"), args);
  const original = await s.t.run((ctx) => ctx.db.get(ids[0]));
  assert.equal(original!.dueAt, now);
  assert.equal(original!.readyAt, now);
  assert.equal(original!.createdAt, now);
  test.mock.method(Date, "now", () => now + 3600000);
  assert.deepEqual(await s.owner.mutation(ref("enqueue"), args), ids);
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(ids[0])), original);
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      ...args,
      schedule: { kind: "fixed", dueAt: now },
    }),
    /request/i,
  );
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      ...args,
      payloads: [
        {
          ...args.payloads[0],
          targetUserId: "usr_44444444-4444-4444-4444-444444444444",
        },
      ],
    }),
    /request/i,
  );
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      ...args,
      requestId: "past_fixed",
      schedule: { kind: "fixed", dueAt: now },
    }),
    /Invalid execution time/,
  );
  const future = now + 7200000;
  const fixedIds = await s.owner.mutation(ref("enqueue"), {
    ...args,
    requestId: "future_fixed",
    schedule: { kind: "fixed", dueAt: future },
  });
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(fixedIds[0])))!.dueAt,
    future,
  );
});

it("pending bulk recipient edits cannot duplicate pending or completed siblings", async () => {
  const s = await setup();
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, { enabledFeatures: ["membership_management"] }),
  );
  const first = "usr_11111111-1111-1111-1111-111111111111";
  const second = "usr_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const third = "usr_33333333-3333-3333-3333-333333333333";
  const schedule = { kind: "fixed" as const, dueAt: Date.now() + 3600000 };
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId: "bulk_case_duplicate",
      payloads: [
        { kind: "invite_member", targetUserId: second },
        { kind: "invite_member", targetUserId: second.toUpperCase().replace("USR", "usr") },
      ],
      schedule,
    }),
    /Duplicate recipient/,
  );
  const [firstId, secondId] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "bulk_edit_recipients",
    payloads: [
      { kind: "invite_member", targetUserId: first },
      { kind: "invite_member", targetUserId: second },
    ],
    schedule,
  });
  const before = await s.t.run((ctx) => ctx.db.get(firstId));
  await assert.rejects(
    s.owner.mutation(ref("edit"), {
      operationId: firstId,
      expectedRevision: 1,
      payload: { kind: "invite_member", targetUserId: second.toUpperCase().replace("USR", "usr") },
      schedule,
    }),
    /Duplicate recipient/,
  );
  await s.t.run((ctx) => ctx.db.patch(secondId, { state: "succeeded" }));
  await assert.rejects(
    s.owner.mutation(ref("edit"), {
      operationId: firstId,
      expectedRevision: 1,
      payload: { kind: "invite_member", targetUserId: second },
      schedule,
    }),
    /Duplicate recipient/,
  );
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(firstId)), before);
  assert.deepEqual(
    await s.t.run((ctx) => ctx.db.query("clubOperationRevisions").take(10)),
    [],
  );
  await s.owner.mutation(ref("edit"), {
    operationId: firstId,
    expectedRevision: 1,
    payload: { kind: "invite_member", targetUserId: third },
    schedule,
  });
  assert.deepEqual((await s.t.run((ctx) => ctx.db.get(firstId)))!.payload, {
    kind: "invite_member", targetUserId: third,
  });
  assert.deepEqual((await s.t.run((ctx) => ctx.db.get(secondId)))!.payload, {
    kind: "invite_member", targetUserId: second,
  });

  const [singleId] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "single_edit_recipient",
    payloads: [{ kind: "invite_member", targetUserId: first }],
    schedule,
  });
  await s.owner.mutation(ref("edit"), {
    operationId: singleId,
    expectedRevision: 1,
    payload: { kind: "invite_member", targetUserId: second },
    schedule,
  });
  assert.deepEqual((await s.t.run((ctx) => ctx.db.get(singleId)))!.payload, {
    kind: "invite_member", targetUserId: second,
  });
});

it("role batches reject mixed-case provider role duplicates on enqueue and edit", async () => {
  const s = await setup();
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, { enabledFeatures: ["membership_management"] }),
  );
  const targetUserId = "usr_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const roleId = "grol_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const otherRoleId = "grol_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const upperRoleId = roleId.toUpperCase().replace("GROL", "grol");
  const schedule = { kind: "fixed" as const, dueAt: Date.now() + 3600000 };
  for (const kind of ["assign_role", "remove_role"] as const) {
    const args = {
      communityProfileId: s.communityProfileId,
      payloads: [
        { kind, targetUserId, roleId },
        { kind, targetUserId, roleId: upperRoleId },
      ],
      schedule,
    };
    await assert.rejects(
      s.owner.mutation(ref("enqueue"), { ...args, requestId: `duplicate_${kind}` }),
      /Duplicate recipient/,
    );
    const [, secondId] = await s.owner.mutation(ref("enqueue"), {
      ...args,
      requestId: `edit_${kind}`,
      payloads: [args.payloads[0], { ...args.payloads[1], roleId: otherRoleId }],
    });
    await assert.rejects(
      s.owner.mutation(ref("edit"), {
        operationId: secondId,
        expectedRevision: 1,
        payload: { kind, targetUserId, roleId: upperRoleId },
        schedule,
      }),
      /Duplicate recipient/,
    );
  }
});

it("operation role arrays reject mixed-case duplicates before enqueue or edit", async () => {
  const s = await setup();
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, { enabledFeatures: ["posts", "instances"] }),
  );
  const roleId = "grol_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const upperRoleId = `grol_${roleId.slice(5).toUpperCase()}`;
  const schedule = { kind: "fixed" as const, dueAt: Date.now() + 3600000 };
  const payloads = [
    { kind: "create_instance", worldId: "wrld_44444444-4444-4444-4444-444444444444", access: "members", region: "us" },
    { kind: "publish_post", title: "Post", text: "Body", visibility: "group", sendNotification: false },
    { kind: "edit_post", postId: "not_33333333-3333-3333-3333-333333333333", expectedUpdatedAt: "2026-09-28T12:00:00Z", postPageOffset: 0, title: "Post", text: "Body", visibility: "group", sendNotification: false },
  ];
  for (const payload of payloads) {
    const valid = { ...payload, roleIds: [roleId] };
    const duplicate = { ...payload, roleIds: [roleId, upperRoleId] };
    await assert.rejects(
      s.owner.mutation(ref("enqueue"), {
        communityProfileId: s.communityProfileId,
        requestId: `duplicate_${payload.kind}`,
        payloads: [duplicate],
        schedule,
      }),
      /Invalid role selection/,
    );
    const [operationId] = await s.owner.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId: `valid_${payload.kind}`,
      payloads: [valid],
      schedule,
    });
    await assert.rejects(
      s.owner.mutation(ref("edit"), {
        operationId,
        expectedRevision: 1,
        payload: duplicate,
        schedule,
      }),
      /Invalid role selection/,
    );
    const operation = await s.t.run((ctx) => ctx.db.get(operationId));
    assert.deepEqual(operation?.payload, valid);
    assert.equal(operation?.revision, 1);
  }
});

it("unpublished event schedules require event-management authority on enqueue and edit", async () => {
  const s = await setup();
  const staffSubject = {
    subject: "inviter",
    issuer: "https://test.clerk.accounts.dev",
    tokenIdentifier: "https://test.clerk.accounts.dev|inviter",
  };
  const managerSubject = {
    subject: "event-manager",
    issuer: "https://test.clerk.accounts.dev",
    tokenIdentifier: "https://test.clerk.accounts.dev|event-manager",
  };
  const eventStartAt = Date.now() + 3600000;
  const eventId = await s.t.run(async (ctx) => {
    await ctx.db.patch(s.integrationId, { enabledFeatures: ["membership_management"] });
    await ctx.db.insert("users", { clerkUserId: staffSubject.subject });
    await ctx.db.insert("users", { clerkUserId: managerSubject.subject });
    await ctx.db.patch(s.roleId, { permissions: ["invite_group_members"] });
    const managerRoleId = await ctx.db.insert("communityRoles", {
      communityProfileId: s.communityProfileId,
      key: "event-manager",
      label: "Event manager",
      permissions: ["invite_group_members", "manage_events", "manage_scheduled_actions"],
      assignableRoleIds: [],
      state: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    for (const [subject, roleId] of [
      [staffSubject, s.roleId],
      [managerSubject, managerRoleId],
    ] as const)
      await ctx.db.insert("communityAuthorities", {
        communityProfileId: s.communityProfileId,
        subject,
        subjectTokenIdentifier: subject.tokenIdentifier,
        roleId,
        state: "active",
        grantedAt: Date.now(),
        updatedAt: Date.now(),
      });
    return ctx.db.insert("events", {
      slug: "private-schedule",
      title: "Private schedule",
      sortTitle: "private schedule",
      communityProfileId: s.communityProfileId,
      startAt: eventStartAt,
      sourceType: "manual",
      sourceLabel: "test",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: Date.now(),
    });
  });
  const staff = s.t.withIdentity(staffSubject);
  const manager = s.t.withIdentity(managerSubject);
  const payload = {
    kind: "invite_member",
    targetUserId: "usr_33333333-3333-3333-3333-333333333333",
  };
  const schedule = { kind: "event_relative", eventId, offsetMs: 0 };
  const [staffOperationId] = await staff.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "staff_public_event",
    payloads: [payload],
    schedule,
    reviewedDueAt: eventStartAt,
  });
  await s.t.run((ctx) => ctx.db.patch(eventId, { publicationState: "draft_private" }));
  await assert.rejects(
    staff.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId: "staff_private_event",
      payloads: [payload],
      schedule,
      reviewedDueAt: eventStartAt,
    }),
    /Event unavailable/,
  );
  const before = await s.t.run((ctx) => ctx.db.get(staffOperationId));
  await assert.rejects(
    staff.mutation(ref("edit"), {
      operationId: staffOperationId,
      expectedRevision: 1,
      payload,
      schedule,
    }),
    /Event unavailable/,
  );
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(staffOperationId)), before);
  for (const [caller, requestId] of [
    [s.owner, "owner_private_event"],
    [manager, "manager_private_event"],
  ] as const) {
    const [operationId] = await caller.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId,
      payloads: [payload],
      schedule,
      reviewedDueAt: eventStartAt,
    });
    await caller.mutation(ref("edit"), {
      operationId,
      expectedRevision: 1,
      payload,
      schedule,
      reviewedDueAt: eventStartAt,
    });
    assert.equal((await s.t.run((ctx) => ctx.db.get(operationId)))!.revision, 2);
  }
});

it("event-relative enqueue requires the exact future time reviewed and preserves replay", async () => {
  const s = await setup();
  const now = Date.now();
  const startAt = now + 3600000;
  const eventId = await s.t.run((ctx) => ctx.db.insert("events", {
    slug: "moving-enqueue-event",
    title: "Moving enqueue event",
    sortTitle: "moving enqueue event",
    communityProfileId: s.communityProfileId,
    startAt,
    sourceType: "manual",
    sourceLabel: "test",
    eventStatus: "scheduled",
    publicationState: "published",
    updatedAt: now,
  }));
  await s.t.run((ctx) => ctx.db.patch(s.integrationId, { enabledFeatures: ["membership_management"] }));
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "moving_enqueue",
    payloads: [{ kind: "invite_member", targetUserId: "usr_33333333-3333-3333-3333-333333333333" }],
    schedule: { kind: "event_relative", eventId, offsetMs: 0 },
  };
  await assert.rejects(s.owner.mutation(ref("enqueue"), args), /Refresh to continue/);
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: startAt + 3600000 }));
  await assert.rejects(s.owner.mutation(ref("enqueue"), { ...args, reviewedDueAt: startAt }), /Refresh to continue/);
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: now - 60000 }));
  await assert.rejects(s.owner.mutation(ref("enqueue"), { ...args, reviewedDueAt: now - 60000 }), /Refresh to continue/);
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt }));
  const ids = await s.owner.mutation(ref("enqueue"), { ...args, reviewedDueAt: startAt });
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: now - 60000 }));
  assert.deepEqual(await s.owner.mutation(ref("enqueue"), { ...args, reviewedDueAt: startAt }), ids);
  assert.equal((await s.t.run((ctx) => ctx.db.get(ids[0])))!.dueAt, startAt);
});

it("event-relative edits reject missing or stale reviewed time without changing the action", async () => {
  const s = await setup();
  const reviewedDueAt = Date.now() + 3600000;
  const eventId = await s.t.run((ctx) => ctx.db.insert("events", {
    slug: "moving-edit-event",
    title: "Moving edit event",
    sortTitle: "moving edit event",
    communityProfileId: s.communityProfileId,
    startAt: reviewedDueAt,
    sourceType: "manual",
    sourceLabel: "test",
    eventStatus: "scheduled",
    publicationState: "published",
    updatedAt: Date.now(),
  }));
  const payload = {
    kind: "publish_post",
    title: "Event post",
    text: "Scheduled post",
    visibility: "group",
    sendNotification: false,
  };
  await s.t.run((ctx) => ctx.db.patch(s.integrationId, { enabledFeatures: ["posts"] }));
  const [operationId] = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "event_edit_drift",
    payloads: [payload],
    schedule: { kind: "fixed", dueAt: reviewedDueAt },
  });
  const schedule = { kind: "event_relative" as const, eventId, offsetMs: 0 };
  const before = await s.t.run((ctx) => ctx.db.get(operationId));
  await assert.rejects(
    s.owner.mutation(ref("edit"), { operationId, expectedRevision: 1, payload, schedule }),
    /Refresh to continue/,
  );
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: reviewedDueAt + 3600000 }));
  await assert.rejects(
    s.owner.mutation(ref("edit"), {
      operationId, expectedRevision: 1, payload, schedule, reviewedDueAt,
    }),
    /Refresh to continue/,
  );
  const pastAt = Date.now() - 60000;
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: pastAt }));
  await assert.rejects(
    s.owner.mutation(ref("edit"), {
      operationId, expectedRevision: 1, payload, schedule,
      reviewedDueAt: pastAt,
    }),
    /Invalid execution time/,
  );
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(operationId)), before);
  assert.deepEqual(await s.t.run((ctx) => ctx.db.query("clubOperationRevisions").take(10)), []);
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: reviewedDueAt + 3600000 }));
  await s.owner.mutation(ref("edit"), {
    operationId, expectedRevision: 1, payload, schedule,
    reviewedDueAt: reviewedDueAt + 3600000,
  });
  assert.equal((await s.t.run((ctx) => ctx.db.get(operationId)))!.dueAt, reviewedDueAt + 3600000);
});

it("internal enqueue replay compares payload values independent of key order", async () => {
  const s = await queued();
  const { enqueueClubOperations } = await import("../../convex/clubOperations");
  const payload = {
    kind: "publish_post",
    title: "Order",
    text: "Body",
    visibility: "group",
    sendNotification: false,
    roleIds: [
      "grol_11111111-1111-1111-1111-111111111111",
      "grol_22222222-2222-2222-2222-222222222222",
    ],
    imageId: undefined,
  } as const;
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "key_order_replay",
    payloads: [{ ...payload, roleIds: [...payload.roleIds] }],
    schedule: { kind: "immediate" as const },
  };
  const ids = await s.owner.run((ctx) => enqueueClubOperations(ctx, args));
  const reordered = {
    ...args,
    payloads: [
      {
        roleIds: [...payload.roleIds],
        text: payload.text,
        title: payload.title,
        visibility: payload.visibility,
        sendNotification: false,
        kind: payload.kind,
      },
    ],
  };
  assert.deepEqual(
    await s.owner.run((ctx) => enqueueClubOperations(ctx, reordered)),
    ids,
  );
  await assert.rejects(
    s.owner.run((ctx) =>
      enqueueClubOperations(ctx, {
        ...reordered,
        payloads: [{ ...reordered.payloads[0], roleIds: [] }],
      }),
    ),
    /Request ID already used/,
  );
  await assert.rejects(
    s.owner.run((ctx) =>
      enqueueClubOperations(ctx, {
        ...reordered,
        payloads: [
          { ...reordered.payloads[0], roleIds: [...payload.roleIds].reverse() },
        ],
      }),
    ),
    /Request ID already used/,
  );
});

it("immediate request replay rejects another authorized actor", async () => {
  const s = await queued();
  const { staff, subject } = await publishingStaff(s);
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "immediate_actor_replay",
    payloads: [
      {
        kind: "publish_post",
        title: "Reviewed post",
        text: "Same content",
        visibility: "group",
        sendNotification: false,
      },
    ],
    schedule: { kind: "immediate" },
  };
  const ids = await s.owner.mutation(ref("enqueue"), args);
  const original = await s.t.run((ctx) => ctx.db.get(ids[0]));
  await assert.rejects(
    staff.mutation(ref("enqueue"), args),
    /Request ID already used/,
  );
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(ids[0])), original);
  assert.deepEqual(await s.owner.mutation(ref("enqueue"), args), ids);
  // A fresh request succeeds, proving the rejected replay was not a permission denial.
  const staffIds = await staff.mutation(ref("enqueue"), {
    ...args,
    requestId: "immediate_staff_request",
  });
  assert.notEqual(staffIds[0], ids[0]);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(staffIds[0])))!.createdBy
      .tokenIdentifier,
    subject.tokenIdentifier,
  );
});
it("pending edits reject another authorized editor's obsolete revision without side effects", async () => {
  const s = await queued();
  const subject = staffSubject("editor");
  const worldA = "wrld_11111111-1111-1111-1111-111111111111";
  const worldB = "wrld_22222222-2222-2222-2222-222222222222";
  const payload = {
    kind: "create_instance",
    worldId: worldA,
    access: "members",
    region: "use",
  };
  await s.t.run(async (ctx) => {
    await insertStaffAuthority(ctx.db, s, subject, ["manage_instances", "manage_scheduled_actions"]);
    await ctx.db.patch(s.operationId, { payload });
  });
  const other = s.t.withIdentity(subject);
  const original = await s.t.run((ctx) => ctx.db.get(s.operationId));
  await s.owner.mutation(ref("edit"), {
    operationId: s.operationId,
    expectedRevision: original!.revision,
    payload: { ...payload, worldId: worldB },
    schedule: { kind: "immediate" },
  });
  const before = await s.t.run(async (ctx) => ({
    job: await ctx.db.get(s.operationId),
    revisions: await ctx.db.query("clubOperationRevisions").collect(),
    integration: await ctx.db.get(s.integrationId),
  }));
  await assert.rejects(
    other.mutation(ref("edit"), {
      operationId: s.operationId,
      expectedRevision: original!.revision,
      payload,
      schedule: { kind: "fixed", dueAt: Date.now() + 1200000 },
    }),
    /Refresh to continue/,
  );
  assert.deepEqual(
    await s.t.run(async (ctx) => ({
      job: await ctx.db.get(s.operationId),
      revisions: await ctx.db.query("clubOperationRevisions").collect(),
      integration: await ctx.db.get(s.integrationId),
    })),
    before,
  );
  await other.mutation(ref("edit"), {
    operationId: s.operationId,
    expectedRevision: before.job!.revision,
    payload: before.job!.payload,
    schedule: { kind: "immediate" },
  });
  const after = await s.t.run((ctx) => ctx.db.get(s.operationId));
  assert.equal(after!.revision, original!.revision + 2);
  assert.deepEqual(after!.payload, { ...payload, worldId: worldB });
});

it("finished event-relative instance creation keeps its execution time after an event moves", async () => {
  const s = await queued();
  const now = Date.now();
  const worldId = "wrld_44444444-4444-4444-4444-444444444444";
  const eventId = await s.t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      slug: "finished-creation-event", title: "Finished creation", sortTitle: "finished creation",
      communityProfileId: s.communityProfileId, startAt: now - 60_000,
      sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled",
      publicationState: "published", updatedAt: now,
    });
    await ctx.db.patch(s.operationId, {
      payload: { kind: "create_instance", worldId, access: "members", region: "us" },
      schedule: { kind: "event_relative", eventId, offsetMs: 0 },
      eventId, dueAt: now - 60_000, readyAt: now - 60_000,
    });
    return eventId;
  });
  const args = {
    communityProfileId: s.communityProfileId,
    requestId: "moved_creation_invite",
    payloads: [{ kind: "invite_to_created_instance", creationOperationId: s.operationId,
      creationRevision: 1, targetUserId: "usr_55555555-5555-5555-5555-555555555555" }],
    schedule: { kind: "immediate" },
  };
  await s.t.run((ctx) => ctx.db.patch(eventId, { startAt: now + 3600_000 }));
  await assert.rejects(s.owner.mutation(ref("enqueue"), args), /before instance creation/);
  await s.t.run((ctx) => ctx.db.patch(s.operationId, {
    state: "succeeded", completedAt: now,
    result: { worldId, instanceId: "123~group(grp_11111111-1111-1111-1111-111111111111)~groupAccessType(members)" },
  }));
  const [inviteId] = await s.owner.mutation(ref("enqueue"), args);
  assert.equal((await s.t.run((ctx) => ctx.db.get(inviteId)))!.state, "pending");
  const claim = await s.t.mutation(ref("claim"), s.worker);
  assert.equal(claim.operationId, inviteId);
});
