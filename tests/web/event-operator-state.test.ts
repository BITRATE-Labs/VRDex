import assert from "node:assert/strict";
import { it } from "node:test";
import { renderOperator } from "./helpers/render-operator";
const now = 100_000;
function fixture() {
  return {
    eventPath: "/club/events/show",
    eventTitle: "Show",
    serverNow: now,
    canControl: true,
    outputConfigurationLocked: true,
    program: {
      activeSessionId: "session",
      mediaSettings: { videoPreset: "1080p60", audioBitrateKbps: 320 },
    },
    sources: [
      {
        sourceId: "a",
        key: "a",
        label: "Aurora",
        revision: 1,
        input: { kind: "vrcdn", streamId: "aurora" },
        publicUrl: "vrcdn:aurora",
        hasPublicUrl: true,
        state: "ready",
        editable: true,
      },
      {
        sourceId: "b",
        key: "b",
        label: "Nova",
        revision: 2,
        input: { kind: "twitch", channel: "nova" },
        publicUrl: "https://www.twitch.tv/nova",
        hasPublicUrl: true,
        state: "ready",
        editable: false,
      },
    ],
    sessions: [
      {
        sessionId: "session",
        status: "live",
        controlProtocolVersion: 2,
        committedIntent: { kind: "manual", sourceId: "a", revision: 1 },
        currentSourceId: "a",
        observedSourceRevision: 1,
        observedSlotKey: "manual:a",
        observedOutputMs: 1000,
        broadcastMode: "manual",
        programObservedAt: now,
        leaseExpiresAt: now + 30_000,
        outputHealth: [],
        mediaSettings: { videoPreset: "720p30", audioBitrateKbps: 160 },
        destinationProfiles: [],
        pendingOperation: {
          commandId: "take-b",
          phase: "preparing",
          target: {
            kind: "source",
            source: { sourceId: "b", revision: 2, slotKey: "manual:b" },
            mode: "manual",
          },
        },
        resources: {
          observedAt: now,
          staleAfterMs: 30_000,
          fresh: true,
          cpuUsagePercent: 0,
          memoryUsedBytes: 1048576,
          activeFormats: [],
        },
      },
    ],
    outputs: [],
    commands: [
      {
        commandId: "take-b",
        sessionId: "session",
        status: "claimed",
        commandType: "switch_source",
        targetSourceId: "b",
      },
    ],
    twitchAccounts: [],
  };
}
function field(html: string, label: string) {
  return html.match(
    new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>(.*?)</dd>`),
  )?.[1];
}
it("a directly encoded video is On air even without a provider liveness probe", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const status = operatorFixture();
  const source = status.sources[0];
  source.input = { kind: "direct_media", url: "https://media.w3.org/2010/05/sintel/trailer.mp4" };
  source.publicUrl = source.input.url;
  const session = status.sessions[0];
  session.status = "live";
  session.currentSourceId = source.sourceId;
  session.observedSourceRevision = source.revision;
  session.observedSlotKey = "manual:a";
  const row = renderOperator(status).match(new RegExp(`<article[^>]*aria-label="${source.label}"[^>]*>(.*?)</article>`))?.[1] ?? "";
  assert.match(row, />On air</);
  assert.doesNotMatch(row, />unknown</i);
});
it("an ended broadcast awaiting cleanup displays Off air rather than Unknown", () => {
  const status = fixture();
  status.program.activeSessionId = "";
  status.sessions[0].status = "ended";
  const html = renderOperator(status);
  assert.equal(field(html, "Observed output"), "Off air");
  assert.equal(field(html, "Observed mode"), "None");
  assert.match(html, /<strong[^>]*>Off air<\/strong>/);
});
it("source availability distinguishes direct video, provider checks and fresh encoded identity", async () => {
  const { operatorSourceAvailability, operatorViewState } = await import("../../apps/web/src/lib/event-operator-state");
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const status = operatorFixture();
  const source = status.sources[0];
  const session = status.sessions[0];
  session.status = "live";
  session.currentSourceId = source.sourceId;
  session.observedSourceRevision = source.revision;
  session.observedSlotKey = "manual:a";
  const now = status.serverNow;
  const observed = operatorViewState(status, 0).observedSource;
  assert.equal(operatorSourceAvailability(source, undefined, now, observed), "On air");
  assert.equal(operatorSourceAvailability(source, {state:"offline",observedAt:now}, now, observed), "Offline");
  assert.equal(operatorSourceAvailability(source, {state:"unavailable",observedAt:now}, now, observed), "Check unavailable");
  assert.equal(operatorSourceAvailability(source, {state:"offline",observedAt:now-60_001}, now, observed), "On air");
  assert.equal(operatorSourceAvailability({...source, revision:source.revision + 1}, undefined, now, observed), "Not checked");
  assert.equal(operatorSourceAvailability(source, undefined, now, operatorViewState(status, 15_000).observedSource), "Not checked");
  assert.equal(operatorSourceAvailability(source, {state:"live",observedAt:now}, now), "Live");
  assert.equal(operatorSourceAvailability(source, {state:"live",observedAt:now}, now + 60_001), "Not checked");
  assert.equal(operatorSourceAvailability(source, {state:"offline",observedAt:now}, now), "Offline");
  assert.equal(operatorSourceAvailability(source, {state:"unavailable",observedAt:now}, now), "Check unavailable");
  assert.equal(operatorSourceAvailability({...source,input:{kind:"direct_media",url:"https://media.w3.org/2010/05/sintel/trailer.mp4"}}, undefined, now), "Direct video");
  source.input = {kind:"direct_media",url:"https://media.w3.org/2010/05/sintel/trailer.mp4"};
  const {operatorStatusWindow} = await import("../../apps/web/src/lib/event-operator-state");
  assert.ok(!operatorStatusWindow(status, source).some(row=>row.sourceId===source.sourceId));
});
it("startup and stopping retain known lifecycle labels before output observations exist", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const status = operatorFixture();
  const session = status.sessions[0];
  session.status = "starting";
  session.programObservedAt = undefined;
  session.observedOutputMs = undefined;
  let html = renderOperator(status);
  assert.match(html, /role="status">Starting<\/span>/);
  assert.equal(field(html,"Observed output"), "Starting");
  assert.doesNotMatch(html, />On air<\/span>/);
  session.status = "stopping";
  html = renderOperator(status);
  assert.match(html, /role="status">Stopping<\/span>/);
  assert.doesNotMatch(html, />On air<\/span>/);
});
it("a session without its own output ID cannot borrow the prior program destination", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const status = operatorFixture();
  status.sessions[0].status = "starting";
  status.sessions[0].outputId = undefined;
  status.sessions[0].outputHealthObservedAt = undefined;
  assert.match(renderOperator(status), /<span>VRCDN<\/span><span>No output report<\/span>/);
  assert.match(renderOperator(status), /<span>Twitch<\/span><span>No output report<\/span>/);
});
it("lifecycle labels expire with authority and unconfirmed errors do not claim Off air", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const { operatorViewState } = await import("../../apps/web/src/lib/event-operator-state");
  const status = operatorFixture();
  const session = status.sessions[0];
  session.status = "starting";
  session.programObservedAt = undefined;
  session.observedOutputMs = undefined;
  status.serverNow += 30_001;
  assert.equal(operatorViewState(status,0).actual,"Output unconfirmed");
  assert.equal(field(renderOperator(status),"Worker"),"No recent worker report");
  session.status = "stopping";
  assert.equal(field(renderOperator(status),"Worker"),"No recent worker report");
  session.status = "error";
  status.program.activeSessionId = undefined;
  assert.equal(field(renderOperator(status),"Observed output"),"Output unconfirmed");
  assert.match(renderOperator(status), /<strong[^>]*>Error<\/strong>/);
  status.outputConfigurationLocked = false;
  assert.equal(field(renderOperator(status),"Observed output"),"Off air");
});
it("a never-started output is Off air rather than Unknown", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const status = operatorFixture();
  status.sessions = [];
  status.program.activeSessionId = undefined;
  status.outputConfigurationLocked = false;
  assert.match(renderOperator(status), /<strong[^>]*>Off air<\/strong>/);
});
it("stopping preserves fresh per-output health and never promotes revoked destinations", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const status = operatorFixture();
  status.sessions[0].status = "stopping";
  status.outputs[1].authorized = false;
  const html = renderOperator(status);
  assert.match(html, /<span>VRCDN<\/span><span>publishing<\/span>/);
  assert.match(html, /<span>Twitch<\/span><span>Not authorized<\/span>/);
  status.outputs[1].authorized = true;
  status.sessions[0].outputHealth = status.sessions[0].outputHealth.filter(row=>row.outputId!==status.outputs[1].outputId);
  assert.match(renderOperator(status), /<span>Twitch<\/span><span>No output report<\/span>/);
  status.sessions[0].outputHealthObservedAt = undefined;
  assert.match(renderOperator(status), /<span>VRCDN<\/span><span>Stopping<\/span>/);
  assert.match(renderOperator(status), /<span>Twitch<\/span><span>No output report<\/span>/);
  status.outputs[1].authorized = false;
  status.sessions[0].status = "ended";
  assert.match(renderOperator(status), /<span>Twitch<\/span><span>Not authorized<\/span>/);
});
it("unleased lifecycle labels use the persisted ready deadline and bounded Stop request", async () => {
  const { operatorFixture } = await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const { operatorViewState } = await import("../../apps/web/src/lib/event-operator-state");
  const status = operatorFixture();
  const session = status.sessions[0];
  session.status = "starting";
  session.leaseExpiresAt = undefined;
  session.readyDeadlineAt = status.serverNow + 180_000;
  session.programObservedAt = undefined;
  assert.equal(operatorViewState(status,0).actual,"Starting");
  assert.equal(operatorViewState(status,180_000).actual,"Output unconfirmed");
  session.readyDeadlineAt = undefined;
  assert.equal(operatorViewState(status,0).actual,"Output unconfirmed");
  session.status = "stopping";
  session.stopRequestedAt = status.serverNow;
  assert.equal(operatorViewState(status,29_999).lifecycleFresh,true);
  assert.equal(operatorViewState(status,30_000).lifecycleFresh,false);
  session.leaseExpiresAt = status.serverNow - 1;
  assert.equal(operatorViewState(status,0).lifecycleFresh,false);
});
it("actual encoded output and committed intent stay on Aurora while Nova prepares; Cut remains enabled", () => {
  const html = renderOperator(fixture());
  assert.match(html, />Preparing</);
  assert.match(field(html, "Observed output") ?? "", /Aurora/);
  assert.match(field(html, "Desired source") ?? "", /Aurora/);
  assert.match(html, /<button(?![^>]*disabled)[^>]*>Cut to slate<\/button>/);
  assert.match(html, /<button(?![^>]*disabled)[^>]*>Cancel<\/button>/);
});
it("Cancel disappears during promotion and Stop precedence disables Cut", () => {
  const status = fixture();
  status.sessions[0].pendingOperation.phase = "promoting";
  assert.doesNotMatch(renderOperator(status), />Cancel<\/button>/);
  status.sessions[0].status = "stopping";
  assert.match(
    renderOperator(status),
    /<button[^>]*disabled=""[^>]*>Cut to slate<\/button>/,
  );
});
it("failed preparation retains committed and encoded source; schedule gaps still allow Return to auto", () => {
  const status = fixture();
  Reflect.set(status.sessions[0], "pendingOperation", null);
  status.commands[0].status = "failed";
  const html = renderOperator(status);
  assert.match(field(html, "Desired source") ?? "", /Aurora/);
  assert.match(field(html, "Observed output") ?? "", /Aurora/);
  assert.match(html, /<button(?![^>]*disabled)[^>]*>Return to auto<\/button>/);
});
it("diagnostics preserve zero, age to unknown independently, and settings separate active from next start", () => {
  const status = fixture();
  let html = renderOperator(status);
  assert.match(html, />Diagnostics</);
  assert.equal(field(html, "CPU"), "0%");
  assert.match(html, />Active</);
  assert.match(html, />Next start</);
  assert.match(html, /1080p60/);
  assert.match(html, /720p30/);
  for (const value of ["480", "720", "1080", "30", "60", "160", "320"])
    assert.match(html, new RegExp(`<option value="${value}"`));
  status.serverNow += 30_000;
  html = renderOperator(status);
  assert.equal(field(html, "CPU"), "Not reported");
});
it("activeSessionId wins over newer terminal sessions and missing active ID never borrows another live session", () => {
  const status = fixture();
  status.sessions.unshift({
    ...status.sessions[0],
    sessionId: "newer",
    status: "ended",
    currentSourceId: "b",
  });
  assert.match(
    field(renderOperator(status), "Observed output") ?? "",
    /Aurora/,
  );
  status.program.activeSessionId = "missing";
  assert.equal(field(renderOperator(status), "Observed output"), "Output unconfirmed");
});

it("completed connection tests do not replace broadcast status or hide a real broadcast failure", async () => {
  const { operatorFixture, fixtureId } =
    await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const { operatorViewState } =
    await import("../../apps/web/src/lib/event-operator-state");
  const status = operatorFixture();
  status.program.activeSessionId = undefined;
  status.sessions[0].status = "error";
  status.sessions[0].connectionTest = {
    jobId: fixtureId("eventBroadcastConnectionTests", "test"),
    revision: 1,
    marker: "test",
    deadlineAt: status.serverNow,
  };
  assert.equal(operatorViewState(status, 0).session, undefined);
  const broadcast = { ...status.sessions[0], connectionTest: undefined };
  status.sessions.push(broadcast);
  assert.equal(operatorViewState(status, 0).session, broadcast);
  status.program.activeSessionId = status.sessions[0].sessionId;
  assert.equal(operatorViewState(status, 0).session, status.sessions[0]);
});

it("status windows only include current, next and preview without treating custom sources as a missing next slot", async () => {
  const { operatorFixture, fixtureSource, fixtureId } =
    await import("../../apps/web/src/app/playwright/event-operator/fixture-state");
  const { operatorStatusWindow } =
    await import("../../apps/web/src/lib/event-operator-state");
  const status = operatorFixture();
  status.sources = [
    fixtureSource("current", "Current"),
    fixtureSource("next", "Next"),
    fixtureSource("preview", "Preview"),
    fixtureSource("visible", "Visible"),
    fixtureSource("hidden", "Hidden"),
  ];
  status.sessions[0].currentSourceId = status.sources[0].sourceId;
  status.sources[1].eventSlotId = fixtureId("eventSlots", "slot-next");
  status.nextSlot = {
    slotId: status.sources[1].eventSlotId,
    position: 2,
    startAt: status.serverNow + 1000,
    displayLabel: "Next",
    roleLabel: "DJ",
    reviewState: "confirmed",
  };
  assert.deepEqual(
    operatorStatusWindow(
      status,
      status.sources[2],
    ).map((source) => source.key),
    ["current", "next", "preview"],
  );
  delete status.nextSlot;
  status.sessions[0].currentSourceId = undefined;
  assert.deepEqual(
    operatorStatusWindow(status, status.sources[2]).map(
      (source) => source.key,
    ),
    ["preview"],
  );
});

it("superseded preparation remains a distinct receipt and cannot offer Cancel", () => {
  const status = fixture();
  Reflect.set(status.sessions[0], "pendingOperation", null);
  status.commands[0].status = "cancelled";
  Reflect.set(status.commands[0], "controlOutcome", "superseded");
  const html = renderOperator(status);
  assert.match(html, />superseded<\/span>/);
  assert.doesNotMatch(html, />Cancel<\/button>/);
  assert.match(field(html, "Observed output") ?? "", /Aurora/);
});
it("a missing active session never borrows the only live session", () => {
  const status = fixture();
  status.program.activeSessionId = "missing";
  const html = renderOperator(status);
  assert.equal(field(html, "Observed output"), "Output unconfirmed");
  assert.match(html, /<button[^>]*disabled=""[^>]*>Cut to slate<\/button>/);
});
it("connection tests disable source controls while leaving Stop available",()=>{
 const status=fixture();
 Reflect.set(status.sessions[0],"connectionTest",{jobId:"test",revision:1,marker:"fixture",deadlineAt:now+60000});
 Reflect.set(status.sessions[0],"pendingOperation",null);
 const html=renderOperator(status);
 for(const label of ["Cut to slate","Hold current","Return to auto"]) assert.match(html,new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`));
 assert.match(html,/<button(?![^>]*disabled)[^>]*>Stop<\/button>/);
});
