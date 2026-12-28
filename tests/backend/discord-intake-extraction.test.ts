import assert from "node:assert/strict";
import { it } from "node:test";
import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { ConvexError } from "convex/values";
import { failureReason } from "../../convex/discordIntakeRun";
import { AUTHOR_B, M1, M2, message, record, revokeManageIntegrations, seedDiscordIntake } from "./helpers/discord-intake";
import {
  M3,
  M4,
  type T,
  candidate,
  getDraft,
  getRun,
  linkEvent,
  pendingRun,
  seedEvent,
  seedPost,
} from "./_discordIntakeRunFixture";

it("pauses the connector at 20 runs in a UTC day", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const dayStart = new Date().setUTCHours(0, 0, 0, 0);
  await t.run(async ctx => { for (let i = 0; i < 20; i += 1) await ctx.db.insert("discordIntakeRuns", { connectorId, authorId: AUTHOR_B, triggerMessageIds: [], state: "done", startedAt: dayStart + i, createdAt: dayStart + i }); });
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "binding_cap" });
  const connector = await t.run(ctx => ctx.db.get(connectorId));
  assert.equal(connector!.state, "paused"); assert.equal(connector!.lastError, "binding_cap");
  const resume = (await t.run(ctx => ctx.db.system.query("_scheduled_functions").collect())).find(job => job.name.includes("resumeConnector"))!;
  assert.equal(resume.scheduledTime, dayStart + 86_400_000);
});

it("alerts ops with IDs only when the daily cap pauses a connector, and resumeConnector resolves it", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const dayStart = new Date().setUTCHours(0, 0, 0, 0);
  await t.run(async ctx => { for (let i = 0; i < 20; i += 1) await ctx.db.insert("discordIntakeRuns", { connectorId, authorId: AUTHOR_B, triggerMessageIds: [], state: "done", startedAt: dayStart + i, createdAt: dayStart + i }); });
  await record(t, "create", message(M1));
  await t.mutation(internal.discordIntake.claimRun, { runId: (await pendingRun(t))._id });
  assert.deepEqual(await opsSends(t), [{ to: "basic@basicbit.net", subject: "[VRDex ops] Discord intake daily cap reached", body: `Discord intake connector ${connectorId} (community ${communityProfileId}) reached its daily run cap.` }]);
  await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
  assert.deepEqual((await opsSends(t)).map(send => send.subject), ["[VRDex ops] Discord intake daily cap reached", `[VRDex ops] Resolved: discord-intake-cap:${connectorId}`]);
});

it("resumeConnector reopens only a connector the daily cap paused", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const cases = [["paused", "binding_cap", "active"], ["paused", "authority_lost", "paused"], ["removed", "binding_cap", "removed"]] as const;
  for (const [state, lastError, expected] of cases) {
    await t.run(ctx => ctx.db.patch(connectorId, { state, lastError }));
    await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
    assert.equal((await t.run(ctx => ctx.db.get(connectorId)))!.state, expected, `${state} ${lastError}`);
  }
});

it("pauses the connector when its authority lost manage_integrations", async () => {
  const { t, connectorId, communityProfileId, authorityUserId } = await seedDiscordIntake();
  await revokeManageIntegrations(t, communityProfileId, authorityUserId);
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "authority_lost" });
  const connector = await t.run(ctx => ctx.db.get(connectorId));
  assert.equal(connector!.state, "paused"); assert.equal(connector!.lastError, "authority_lost");
});

it("skips runs while event connectors are disabled", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  delete process.env.VRDEX_EVENT_CONNECTORS_ENABLED;
  try {
    assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "connector_inactive" });
  } finally {
    process.env.VRDEX_EVENT_CONNECTORS_ENABLED = "true";
  }
  const run = await getRun(t, runId);
  assert.equal(run.state, "done"); assert.equal(run.startedAt, undefined);
});

it("skips runs while Discord intake is disabled", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  delete process.env.VRDEX_DISCORD_INTAKE_ENABLED;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "connector_inactive" });
  assert.equal((await getRun(t, runId)).state, "done");
});

it("leaves a run that is no longer pending untouched", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  const running = await getRun(t, runId);
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "connector_inactive" });
  assert.deepEqual(await getRun(t, runId), running);
});

it("defers an author's next run while their previous run is still running", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const first = (await pendingRun(t))._id;
  await t.mutation(internal.discordIntake.claimRun, { runId: first });
  await record(t, "create", message(M2));
  const second = await pendingRun(t);
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId: second._id }), { kind: "skip", reason: "deferred" });
  const deferred = await getRun(t, second._id);
  assert.equal(deferred.state, "pending");
  assert.notEqual(deferred.scheduledFunctionId, second.scheduledFunctionId);
  assert.equal((await t.run(ctx => ctx.db.system.get(deferred.scheduledFunctionId!)))!.state.kind, "pending");
  await record(t, "create", message(M3));
  assert.deepEqual((await getRun(t, second._id)).triggerMessageIds, [M2, M3]);
  await t.mutation(internal.discordIntake.failRun, { runId: first, reason: "extraction_failed" });
  assert.equal((await t.mutation(internal.discordIntake.claimRun, { runId: second._id })).kind, "run");
});

it("defers behind an expired running run until the sweep closes it and joins its posts", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const stale = (await pendingRun(t))._id;
  await t.mutation(internal.discordIntake.claimRun, { runId: stale });
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId: stale, sourceText: "Ari: Friday", sourceUrl: "https://discord.com/channels/x" });
  await t.run(ctx => ctx.db.patch(stale, { startedAt: Date.now() - 20 * 60_000 }));
  await record(t, "create", message(M2));
  const next = (await pendingRun(t))._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId: next }), { kind: "skip", reason: "deferred" });
  assert.equal((await getRun(t, stale)).state, "running");
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  const closed = await getRun(t, stale);
  assert.equal(closed.state, "failed"); assert.equal(closed.reason, "stalled"); assert.ok(closed.finishedAt);
  assert.ok((await t.run(ctx => ctx.db.get(draftId)))!.expiresAt <= Date.now());
  const joined = await getRun(t, next);
  assert.equal(joined.state, "pending");
  assert.deepEqual(joined.triggerMessageIds, [M2, M1]);
});

it("alerts ops once after three failed runs, counting one that failed before its claim, and resolves on the next finished run", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  // An older finished run: the failure without a claim must still rank among the three most recent.
  await t.run(ctx => ctx.db.insert("discordIntakeRuns", { connectorId, authorId: AUTHOR_B, triggerMessageIds: [], state: "done", startedAt: Date.now() - 60_000, createdAt: Date.now() - 60_000 }));
  const sends = () => t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(job => job.name.includes("opsAlertEmail")).map(job => job.args[0] as { subject: string; body: string }));
  const nextRun = async (messageId: string, claim: boolean) => {
    await record(t, "create", message(messageId));
    const runId = (await pendingRun(t))._id;
    if (claim) await t.mutation(internal.discordIntake.claimRun, { runId });
    return runId;
  };
  for (const [index, messageId] of [M1, M2, M3].entries()) {
    const claimed = index < 2;
    const runId = await nextRun(messageId, claimed);
    if (claimed) await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: Friday", sourceUrl: "https://discord.com/channels/x" });
    await t.mutation(internal.discordIntake.failRun, { runId, reason: "extraction_failed" });
    assert.equal((await sends()).length, index === 2 ? 1 : 0);
    const run = await getRun(t, runId);
    assert.equal(run.state, "failed");
    if (claimed) assert.ok((await t.run(ctx => ctx.db.get(run.draftId!)))!.expiresAt <= Date.now());
  }
  const [alert] = await sends();
  assert.equal(alert.subject, "[VRDex ops] Discord intake runs failing");
  assert.ok(alert.body.includes(connectorId) && alert.body.includes("extraction_failed"));
  const runId = await nextRun(M4, true);
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: hello", sourceUrl: "https://discord.com/channels/x" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "not_event", reason: "" }) });
  assert.equal(result.outcome, "not_event");
  assert.equal((await getRun(t, runId)).reason, "not_event");
  assert.ok((await t.run(ctx => ctx.db.get(draftId)))!.expiresAt <= Date.now());
  assert.ok((await sends()).some(send => send.subject.startsWith("[VRDex ops] Resolved: discord-intake:")));
});

const AI_ENV = ["VRDEX_EVENT_INTAKE_AI_ENABLED", "OPENAI_API_KEY", "SITE_URL", "VRDEX_DISCORD_POSTER_TOKEN", "LANGFUSE_PUBLIC_KEY"] as const;
/** Turns the model on with a scripted fetch; restores fetch and env afterwards. */
async function withModel(fetchImplementation: typeof fetch, body: () => Promise<void>) {
  const saved = Object.fromEntries(AI_ENV.map(key => [key, process.env[key]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, { VRDEX_EVENT_INTAKE_AI_ENABLED: "true", OPENAI_API_KEY: "sk-test", SITE_URL: "https://vrdex.test", VRDEX_DISCORD_POSTER_TOKEN: "p".repeat(40) });
  delete process.env.LANGFUSE_PUBLIC_KEY;
  globalThis.fetch = fetchImplementation;
  try { await body(); }
  finally {
    globalThis.fetch = realFetch;
    for (const key of AI_ENV) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
}

it("closes the run even when extraction fails", async () => {
  const { t } = await seedDiscordIntake();
  await withModel(async () => { throw new Error("network down"); }, async () => {
    await record(t, "create", message(M1, { attachments: [{ url: "https://cdn.discordapp.com/attachments/1/2/f.png", contentType: "image/png", byteLength: 10 }] }));
    const runId = (await pendingRun(t))._id;
    await t.action(internal.discordIntakeRun.runPending, { runId });
    const run = await getRun(t, runId);
    assert.equal(run.state, "failed");
    assert.equal(run.reason, "invalid_response");
    assert.ok(run.finishedAt);
  });
});

it("stores only a code as a failure reason, never a message that carries a URL", () => {
  const signed = "https://cdn.discordapp.com/attachments/1/2/f.png?ex=1&hm=abc";
  assert.equal(failureReason(new Error(`request to ${signed} failed`)), "run_failed");
  assert.equal(failureReason(new Error(signed)), "run_failed");
  assert.equal(failureReason(new Error("POSTER_READ_FAILED")), "POSTER_READ_FAILED");
  assert.equal(failureReason(new ConvexError({ code: "DISCORD_INTAKE_RUN_NOT_RUNNING" })), "DISCORD_INTAKE_RUN_NOT_RUNNING");
  assert.equal(failureReason("not an error"), "run_failed");
});

it("runs the agent through list_events and get_event and applies with the updatedAt get_event saw", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const runId = (await pendingRun(t))._id;
  const call = (name: string, args: unknown) => ({ type: "function_call", name, arguments: JSON.stringify(args), call_id: name });
  const answer = { ...candidate({ kind: "update", slug: "night-at-ari" }), event: { ...candidate({}).event, communitySlug: null } };
  const turns = [
    () => [call("list_events", { limit: 10 })],
    () => [call("get_event", { slug: "night-at-ari" })],
    async () => {
      // Staff edit the event after the agent read it.
      await t.run(ctx => ctx.db.patch(eventId, { venueLabel: "Staff Room", updatedAt: Date.now() + 1 }));
      return [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }];
    },
  ];
  await withModel(async url => {
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    return Response.json({ status: "completed", output: await turns.shift()!(), usage: { input_tokens: 1, output_tokens: 1 } });
  }, () => t.action(internal.discordIntakeRun.runPending, { runId }));
  const run = await getRun(t, runId);
  assert.equal(run.state, "done");
  assert.equal(run.reason, "conflict");
  assert.equal((await t.run(ctx => ctx.db.get(eventId)))!.venueLabel, "Staff Room");
  const runEvents = (await t.run(ctx => ctx.db.query("productAnalyticsOutbox").collect())).filter(row => row.event === "event_intake_run");
  assert.deepEqual(runEvents.map(row => [row.properties.trigger, row.properties.reason]), [["discord", "success"]]);
});

it("keeps connector posters out of the authority's own poster quota", async () => {
  const { t, authorityUserId, connectorId } = await seedDiscordIntake();
  const draft = (extra: object) => t.run(ctx => ctx.db.insert("eventIntakeDrafts", { actorUserId: authorityUserId, version: 1, fields: {}, provenance: [], createdAt: Date.now(), updatedAt: Date.now(), expiresAt: Date.now() + 86_400_000, ...extra }));
  const own = await draft({});
  const connectorDraft = await draft({ connectorId });
  const begin = (draftId: Id<"eventIntakeDrafts">) => t.mutation(internal.eventIntakeSources.beginPosterUpload, { actorUserId: authorityUserId, draftId, contentType: "image/png", byteLength: 128, sha256: "a".repeat(64) });
  for (let index = 0; index < 20; index++) await begin(connectorDraft);
  for (let index = 0; index < 20; index++) await begin(own);
  await assert.rejects(begin(own), /POSTER_QUOTA/);
  await begin(connectorDraft);
});

const POSTER = { url: "https://cdn.discordapp.com/attachments/1/2/f.png", contentType: "image/png", byteLength: 10 };
const LINK = "https://bucket.example/profile-assets/quarantine/x?X-Amz-Signature=sig";
const DISPLAY = Buffer.from([1, 2, 3, 250, 251, 252, 7]);
type Requests = { bridge: Array<Record<string, unknown>>; model: Array<{ input: Array<{ content: Array<{ type: string; image_url?: string; detail?: string }> }> }> };
/** A run's fetches: the poster bridge, the signed link it returns, and a model that answers not_event. */
const routedFetch = (t: T, requests: Requests, routes: { store?: () => Response; read?: () => Response; link?: () => Response } = {}): typeof fetch => async (url, init) => {
  const href = String(url);
  if (href === LINK) {
    assert.equal(init?.redirect, "error");
    return routes.link?.() ?? new Response(DISPLAY);
  }
  if (href === "https://api.openai.com/v1/responses") {
    requests.model.push(JSON.parse(String(init?.body)));
    const text = JSON.stringify(candidate({ kind: "not_event", reason: "" }));
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 1, output_tokens: 1 } });
  }
  assert.equal(href, "https://vrdex.test/api/internal/discord-intake/poster");
  assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${"p".repeat(40)}`);
  const body = JSON.parse(String(init?.body));
  requests.bridge.push(body);
  if (body.op === "read") return routes.read?.() ?? Response.json({ url: LINK, mimeType: "image/webp" });
  if (routes.store) return routes.store();
  const now = Date.now();
  // The ready source the web bridge leaves behind after its upload and freeze.
  const posterAssetId = await t.run(ctx => ctx.db.insert("eventPosterSources", { purpose: "event_poster", actorUserId: body.actorUserId, draftId: body.draftId, contentType: body.contentType, byteLength: body.byteLength, sha256: "a".repeat(64), reservedBytes: 20, state: "ready", uploadedAt: now, lastActivityAt: now, expiresAt: now + 86_400_000, uploadExpiresAt: now }));
  return Response.json({ posterAssetId });
};
const opsSends = (t: T) => t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(job => job.name.includes("opsAlertEmail")).map(job => job.args[0] as { to: string; subject: string; body: string }));

it("stores the run's poster and gives the model the data URL rebuilt from the signed link", async () => {
  const { t, authorityUserId } = await seedDiscordIntake();
  const requests: Requests = { bridge: [], model: [] };
  await record(t, "create", message(M1, { attachments: [POSTER] }));
  const runId = (await pendingRun(t))._id;
  await withModel(routedFetch(t, requests), () => t.action(internal.discordIntakeRun.runPending, { runId }));
  assert.equal(requests.bridge.length, 2);
  const [store, read] = requests.bridge;
  const run = await getRun(t, runId);
  assert.deepEqual(store, { op: "store", actorUserId: authorityUserId, draftId: run.draftId, ...POSTER });
  const posterAssetId = (await t.run(ctx => ctx.db.query("eventPosterSources").collect()))[0]._id;
  assert.deepEqual(read, { op: "read", actorUserId: authorityUserId, posterAssetId });
  const image = requests.model[0].input[0].content.find(part => part.type === "input_image");
  assert.equal(image?.image_url, `data:image/webp;base64,${DISPLAY.toString("base64")}`);
  assert.equal(run.state, "done");
  assert.equal(run.reason, "not_event");
});

for (const [name, routes, code] of [
  ["the bridge refuses the read", { read: () => new Response(null, { status: 503 }) }, "POSTER_BRIDGE_FAILED"],
  ["the signed link fails", { link: () => new Response(null, { status: 403 }) }, "POSTER_READ_FAILED"],
] as const) {
  it(`logs the real cause and closes the run when ${name}`, async test => {
    const warn = test.mock.method(console, "warn", () => {});
    const { t } = await seedDiscordIntake();
    await record(t, "create", message(M1, { attachments: [POSTER] }));
    const runId = (await pendingRun(t))._id;
    await withModel(routedFetch(t, { bridge: [], model: [] }, routes), () => t.action(internal.discordIntakeRun.runPending, { runId }));
    assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["discord intake poster read failed", { runId, reason: code }]]);
    const run = await getRun(t, runId);
    assert.equal(run.state, "failed");
    assert.ok(run.finishedAt);
  });
}

it("labels posts for the model only and saves plain chronological text on the draft", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  await seedPost(t, connectorId, M1, "Friday 9pm");
  await record(t, "create", message(M2, { content: "flyer" }));
  const requests: Requests = { bridge: [], model: [] };
  const runId = (await pendingRun(t))._id;
  await withModel(routedFetch(t, requests), () => t.action(internal.discordIntakeRun.runPending, { runId }));
  const sent = requests.model[0].input[0].content.find(part => part.type === "input_text") as { text: string };
  assert.ok(sent.text.startsWith(`New or changed posts:\n[message ${M2}]`) && sent.text.includes("Earlier posts, for context only:"));
  const { fields } = await getDraft(t, (await getRun(t, runId)).draftId!);
  assert.match(fields.sourceText, /^Ari \([^)]+\): Friday 9pm\n\nAri \([^)]+\): flyer$/);
});

it("alarms when no poster stores, continues text-only, and resolves when one stores again", async test => {
  test.mock.method(console, "warn", () => {});
  const { t } = await seedDiscordIntake();
  const requests: Requests = { bridge: [], model: [] };
  await record(t, "create", message(M1, { attachments: [POSTER] }));
  const failed = (await pendingRun(t))._id;
  await withModel(routedFetch(t, requests, { store: () => new Response(null, { status: 503 }) }), () => t.action(internal.discordIntakeRun.runPending, { runId: failed }));
  assert.deepEqual(await opsSends(t), [{ to: "basic@basicbit.net", subject: "[VRDex ops] Discord intake posters failing", body: "Poster storage failed: POSTER_BRIDGE_FAILED." }]);
  assert.equal((await getRun(t, failed)).state, "done");
  assert.equal(requests.model.length, 1);
  assert.equal(requests.model[0].input[0].content.some(part => part.type === "input_image"), false);

  await record(t, "create", message(M2, { attachments: [POSTER] }));
  const stored = (await pendingRun(t))._id;
  await withModel(routedFetch(t, requests), () => t.action(internal.discordIntakeRun.runPending, { runId: stored }));
  assert.deepEqual((await opsSends(t)).map(send => send.subject), ["[VRDex ops] Discord intake posters failing", "[VRDex ops] Resolved: discord-intake-posters"]);
});

it("neither alarms nor resolves on a run with no posters", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  await t.run(ctx => ctx.db.insert("opsAlerts", { key: "discord-intake-posters", lastSentAt: Date.now() }));
  await withModel(routedFetch(t, { bridge: [], model: [] }), () => t.action(internal.discordIntakeRun.runPending, { runId }));
  assert.deepEqual(await opsSends(t), []);
  assert.equal((await t.run(ctx => ctx.db.query("opsAlerts").collect()))[0].resolvedAt, undefined);
});
