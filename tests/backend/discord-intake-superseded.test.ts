import assert from "node:assert/strict";
import { it } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { candidate, getDraft, getRun, pendingRun, seedPost, startRun, type T } from "./_discordIntakeRunFixture";
import { M1, M2, message, record, revokeManageIntegrations, seedDiscordIntake } from "./helpers/discord-intake";
import { clerkTestIdentity, newClerkUserId } from "./_clerkTestIdentity";

const finish = (t: T, { runId, draftId }: Awaited<ReturnType<typeof startRun>>) =>
  t.mutation(internal.discordIntake.finishRun, { runId, draftId: draftId!, candidate: candidate({ kind: "new" }) });

const assertNoImport = async (t: T) => {
  await t.run(async ({ db }) => {
    assert.equal(await db.query("events").first(), null);
    assert.equal(await db.query("eventSyncLinks").first(), null);
    assert.equal(await db.query("discordIntakeSources").first(), null);
  });
};

it("supersedes an extraction when its source changes, even within one clock tick, and preserves the pending edit", async tctx => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  const createdAt = Date.now();
  tctx.mock.method(Date, "now", () => createdAt);
  const post = message(M1, { createdAt, content: "Friday" });
  await record(t, "create", post);
  const first = await startRun(t);
  await record(t, "update", { ...post, editedAt: createdAt, content: "Saturday" });
  const queued = await pendingRun(t);
  assert.deepEqual(await finish(t, first), { outcome: "superseded" });
  const closed = await getRun(t, first.runId);
  assert.equal(closed.state, "done");
  assert.equal(closed.reason, "superseded");
  assert.ok(closed.finishedAt);
  assert.ok((await getDraft(t, first.draftId!)).expiresAt <= Date.now());
  await assertNoImport(t);
  assert.deepEqual(await pendingRun(t), queued);
  const second = await startRun(t);
  assert.equal(second.claim.kind, "run");
  if (second.claim.kind === "run") assert.match(second.claim.modelText, /Saturday/);
  assert.equal((await finish(t, second)).outcome, "published");
  assert.equal((await t.run(ctx => ctx.db.query("events").collect())).length, 1);
});

it("closes a stale run after deletion, leaving the delete for the queued source checks", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  const first = await startRun(t);
  await record(t, "delete", { messageId: M1 });
  assert.equal((await finish(t, first)).outcome, "superseded");
  const runId = (await pendingRun(t))._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "trigger_deleted" });
  await assertNoImport(t);
});

it("keeps the rest of a batch when one trigger is deleted during extraction", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1, { content: "Doors at 22:00" }));
  await record(t, "create", message(M2, { content: "Bad flyer" }));
  const first = await startRun(t);
  await record(t, "delete", { messageId: M2 });
  assert.equal((await finish(t, first)).outcome, "superseded");
  assert.deepEqual((await pendingRun(t)).triggerMessageIds, [M1, M2]);
  const fresh = await startRun(t);
  assert.equal(fresh.claim.kind, "run");
  if (fresh.claim.kind === "run") {
    assert.match(fresh.claim.modelText, /Doors at 22:00/);
    assert.doesNotMatch(fresh.claim.modelText, /Bad flyer/);
  }
  assert.equal((await finish(t, fresh)).outcome, "published");
});

for (const source of ["clipped", "flyer", "text"] as const) {
  it(`invalidates a claim only for earlier posts it actually used (${source})`, async () => {
    const { t, connectorId } = await seedDiscordIntake({ mode: "autopublish" });
    const earlier = await seedPost(t, connectorId, M1, "Earlier announcement");
    if (source === "flyer") {
      await t.run(ctx => ctx.db.patch(earlier, { attachments: [
        { url: "https://cdn.discordapp.com/attachments/1/2/flyer.png", contentType: "image/png", byteLength: 100 },
      ] }));
    }
    await record(t, "create", message(M2, { content: source === "text" ? "New event" : "x".repeat(12_000) }));
    const active = await startRun(t);
    assert.equal(active.claim.kind, "run");
    if (active.claim.kind !== "run") return;
    assert.equal(active.claim.sourceText.includes("Earlier announcement"), source === "text");
    assert.equal(active.claim.modelText.includes("Earlier announcement"), source === "text");
    assert.equal(active.claim.posters.length, source === "flyer" ? 1 : 0);
    await record(t, "update", message(M1, { content: "Edited", editedAt: Date.now() }));
    const expected = source === "clipped" ? "published" : "superseded";
    assert.equal((await finish(t, active)).outcome, expected);
    assert.deepEqual((await pendingRun(t)).triggerMessageIds, source === "clipped" ? [M1] : [M2, M1]);
  });
}

it("allows unrelated followups and identical redelivery while an older trigger is running", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  const post = message(M1);
  await record(t, "create", post);
  const active = await startRun(t);
  await record(t, "update", { ...post, editedAt: Date.now() });
  await record(t, "create", message(M2));
  assert.equal((await finish(t, active)).outcome, "published");
  assert.deepEqual((await pendingRun(t)).triggerMessageIds, [M2]);
});

it("requeues a run already in flight at rollout instead of trusting a result with no claim snapshot", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  await record(t, "create", message(M2));
  const older = await startRun(t);
  await t.run(ctx => ctx.db.patch(older.runId, { claim: undefined }));
  assert.equal((await finish(t, older)).outcome, "superseded");
  await assertNoImport(t);
  const next = await pendingRun(t);
  assert.deepEqual(next.triggerMessageIds, [M1, M2]);
  assert.equal((await t.run(ctx => ctx.db.system.get(next.scheduledFunctionId!)))!.state.kind, "pending");
  const active = await startRun(t);
  assert.equal((await finish(t, active)).outcome, "published");
});

for (const change of ["intake", "connectors", "paused", "off", "removed", "deleted", "resumed", "reassigned", "revoked"] as const) {
  it(`rechecks both flags, connector state, import direction, activation and authority at commit (${change})`, async () => {
    const { t, connectorId, communityProfileId, authorityUserId } = await seedDiscordIntake({ mode: "autopublish" });
    await record(t, "create", message(M1));
    const active = await startRun(t);
    try {
      if (change === "intake") process.env.VRDEX_DISCORD_INTAKE_ENABLED = "false";
      if (change === "connectors") process.env.VRDEX_EVENT_CONNECTORS_ENABLED = "false";
      if (change === "paused" || change === "removed") await t.run(ctx => ctx.db.patch(connectorId, { state: change }));
      if (change === "off") await t.run(ctx => ctx.db.patch(connectorId, { direction: "off" }));
      if (change === "deleted") await t.run(ctx => ctx.db.delete(connectorId));
      if (change === "resumed") await t.run(ctx => ctx.db.patch(connectorId, { discordImportFrom: Date.now() }));
      if (change === "reassigned") await t.run(async ({ db }) => {
        const userId = await db.insert("users", { clerkUserId: newClerkUserId() });
        await db.insert("profileOwners", { profileId: communityProfileId, userId, roleKey: "owner", state: "active", grantedAt: Date.now(), updatedAt: Date.now() });
        await db.patch(connectorId, { authorityUserId: userId });
      });
      if (change === "revoked") await revokeManageIntegrations(t, communityProfileId, authorityUserId);
      const expected = change === "revoked" ? "authority_lost"
        : change === "reassigned" || change === "resumed" ? "superseded" : "connector_inactive";
      assert.equal((await finish(t, active)).outcome, expected, change);
      assert.equal((await getRun(t, active.runId)).state, "done", change);
      assert.ok((await getDraft(t, active.draftId!)).expiresAt <= Date.now(), change);
      await assertNoImport(t);
      if (change === "revoked") assert.equal((await t.run(ctx => ctx.db.get(connectorId)))!.state, "paused");
    } finally {
      process.env.VRDEX_DISCORD_INTAKE_ENABLED = "true";
      process.env.VRDEX_EVENT_CONNECTORS_ENABLED = "true";
    }
  });
}

it("does not save an old claim's source under a replacement owner", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId });
  assert.equal(claim.kind, "run");
  if (claim.kind !== "run") return;
  await t.run(async ({ db }) => db.patch(connectorId, { authorityUserId: await db.insert("users", { clerkUserId: newClerkUserId() }) }));
  const result = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: claim.sourceText, sourceUrl: claim.sourceUrl });
  assert.equal(result, null);
  assert.equal((await getRun(t, runId)).reason, "superseded");
  assert.equal(await t.run(ctx => ctx.db.query("eventIntakeDrafts").first()), null);
});

it("a delivery before the first sweep cannot auto-publish a recovered legacy announcement", async test => {
  const { t, connectorId } = await seedDiscordIntake({ mode: "autopublish" });
  const now = Date.now(), connected = now - 120 * 86_400_000;
  test.mock.method(Date, "now", () => now);
  await t.run(ctx => ctx.db.patch(connectorId, {
    createdAt: connected, updatedAt: connected, discordImportFrom: undefined, discordAutopublishFrom: undefined,
  }));
  await record(t, "create", message(M1, { createdAt: now - 60_000 }));
  assert.equal((await finish(t, await startRun(t))).outcome, "draft");
  assert.equal(await t.run(ctx => ctx.db.query("events").first()), null);
  assert.deepEqual(await record(t, "create", message("300000000000000003", { createdAt: connected + 1 })), { recorded: 0 });
  await record(t, "create", message(M2, { createdAt: now }));
  assert.equal((await finish(t, await startRun(t))).outcome, "published");
});

it("an already queued legacy claim pins its review boundary before extraction", async test => {
  const { t, connectorId } = await seedDiscordIntake({ mode: "autopublish" });
  const now = Date.now(), day = 86_400_000, connected = now - 120 * day;
  let clock = now;
  test.mock.method(Date, "now", () => clock);
  await record(t, "create", message(M1, { createdAt: now - 30_000 }));
  await t.run(ctx => ctx.db.patch(connectorId, {
    createdAt: connected, updatedAt: connected, discordImportFrom: undefined, discordAutopublishFrom: undefined,
  }));
  const first = await startRun(t);
  const connector = await t.run(ctx => ctx.db.get(connectorId));
  assert.equal(connector?.discordImportFrom, now - day);
  assert.equal(connector?.discordAutopublishFrom, now);
  clock += 10_000;
  assert.equal((await finish(t, first)).outcome, "draft");
  assert.equal(await t.run(ctx => ctx.db.query("events").first()), null);
});

it("keeps an in-flight review post private when automatic publishing is enabled", async () => {
  const { t, connectorId, clerkUserId } = await seedDiscordIntake();
  await record(t, "create", message(M1, { createdAt: Date.now() - 20_000 }));
  const first = await startRun(t);
  const manager = t.withIdentity(clerkTestIdentity(clerkUserId));
  await manager.mutation(api.eventConnectors.update, { connectorId, mode: "autopublish" });
  assert.equal((await finish(t, first)).outcome, "draft");
  assert.equal(await t.run(ctx => ctx.db.query("events").first()), null);

  await record(t, "create", message(M2));
  assert.equal((await finish(t, await startRun(t))).outcome, "published");
});

it("separates downtime announcements from the same author using their original quiet windows", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const now = Date.now();
  const early = now - 3_600_000;
  const companion = "300000000000000003";
  await t.run(ctx => ctx.db.patch(connectorId, { createdAt: early - 10, discordImportFrom: early - 10 }));
  // A live post arrived before a page of older announcement history.
  await record(t, "create", message(M2, { createdAt: now, content: "Later show" }));
  await record(t, "create", message(M1, { createdAt: early, content: "Early show" }));
  await record(t, "create", message(companion, { createdAt: early + 10_000, content: "Early lineup" }));
  const first = await startRun(t);
  assert.equal(first.claim.kind, "run");
  if (first.claim.kind !== "run") return;
  assert.match(first.claim.modelText, /Early lineup/);
  assert.doesNotMatch(first.claim.modelText, /Later show/);
  assert.deepEqual((await getRun(t, first.runId)).triggerMessageIds, [M1, companion]);
  assert.deepEqual((await pendingRun(t)).triggerMessageIds, [M2]);
  await finish(t, first);
  const next = await startRun(t);
  assert.equal(next.claim.kind, "run");
  if (next.claim.kind !== "run") return;
  assert.match(next.claim.modelText, /Later show/);
  assert.deepEqual((await getRun(t, next.runId)).triggerMessageIds, [M2]);
  assert.equal(await pendingRun(t), null);
});

it("excludes old pending and paused messages from the first post after explicit resume", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const now = Date.now();
  await record(t, "create", message(M1, { content: "Old post", createdAt: now - 3_000 }));
  await t.run(ctx => ctx.db.patch(connectorId, { state: "paused" }));
  await record(t, "create", message(M2, { content: "While paused", createdAt: now - 2_000 }));
  await t.run(ctx => ctx.db.patch(connectorId, { state: "active", discordImportFrom: now }));
  const activeId = "300000000000000003";
  await record(t, "create", message(activeId, { content: "After resume", createdAt: now }));
  const { runId, claim } = await startRun(t);
  assert.equal(claim.kind, "run");
  if (claim.kind !== "run") return;
  assert.match(claim.modelText, /After resume/);
  assert.doesNotMatch(claim.modelText, /Old post|While paused/);
  assert.deepEqual((await getRun(t, runId)).triggerMessageIds, [activeId]);
});
