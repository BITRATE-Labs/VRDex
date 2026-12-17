import type { Doc } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type DatabaseWriter } from "./_generated/server";
import { args, owned, type Manifest } from "./localEventBroadcastRehearsal.fixture";
import { type Infer, v } from "convex/values";

async function assertIsolation(db: DatabaseReader, m: Doc<"localEventBroadcastRehearsals">) {
  for (const [table, ids] of [
    ["eventMediaSources", m.sources.map((r) => r.id)],
    ["eventMediaSessions", m.sessions.map((r) => r.id)],
    ["eventMediaCommands", m.commands.map((r) => r.id)],
  ] as const) {
    const rows = await db.query(table).take(129);
    const expected = new Set<string>(ids);
    if (rows.length !== ids.length || rows.some((r) => !expected.has(r._id)))
      throw Error("Migration requires isolated fixture state; unrelated broadcast rows exist.");
  }
}

const historicalStatuses = ["scheduled", "starting", "live", "hold", "fallback", "stopping"] as const;

const historicalCases = [
  ...historicalStatuses,
  "dispatch-unconfirmed",
  "task-queued",
  "task-running",
  "task-starting",
  "task-stopping",
  "task-failed",
  "task-legacy",
  "task-confirmed",
  "ended-baseline",
] as const;

const scenario = v.union(
  ...(
    [
      "assert-migration-isolation",
      ...historicalCases,
      "expire-lease",
      "expire-receipt",
      "disable-destination",
      "revoke-destination",
    ] as const
  ).map((c) => v.literal(c)),
);

type Scenario = Infer<typeof scenario>;

type HistoricalCase = (typeof historicalCases)[number];

function isHistorical(name: Scenario): name is HistoricalCase {
  return historicalCases.some((value) => value === name);
}

const taskStatuses: Partial<Record<HistoricalCase, Doc<"eventMediaSessions">["workerTaskStatus"]>> = {
  "task-queued": "queued",
  "task-running": "running",
  "task-starting": "starting",
  "task-stopping": "stopping",
  "task-failed": "failed",
  "task-confirmed": "failed",
};

async function setHistoricalSession(db: DatabaseWriter, m: Manifest, name: HistoricalCase) {
  const id = m.sessions[0].id;
  const row = await db.get(id);
  if (row?.eventId !== m.eventId || row.programId !== m.programId)
    throw Error("Historical session ownership mismatch.");
  const status = historicalStatuses.find((value) => value === name) ?? "ended";
  await db.patch(id, {
    status,
    dispatchId: name === "dispatch-unconfirmed" || name === "task-confirmed" ? "local-rehearsal-dispatch" : undefined,
    workerTaskId: ["task-queued", "task-failed", "task-legacy", "task-confirmed"].includes(name)
      ? "local-rehearsal-task"
      : undefined,
    workerTaskStatus: taskStatuses[name],
    dispatchStopConfirmedAt: name === "task-confirmed" ? 1 : undefined,
  });
  await db.patch(m.programId, { activeSessionId: undefined });
  return null;
}

async function requireScheduledSession(db: DatabaseReader, m: Manifest) {
  const program = await db.get(m.programId);
  const session = program?.activeSessionId ? await db.get(program.activeSessionId) : null;
  if (
    !session ||
    session.eventId !== m.eventId ||
    session.programId !== m.programId ||
    m.sessions.some((r) => r.id === session._id)
  )
    throw Error("Scenario requires this fixture’s real scheduled session.");
  return session;
}

async function expireReceipt(db: DatabaseWriter, m: Manifest, session: Doc<"eventMediaSessions">) {
  const command = session.pendingControlCommandId ? await db.get(session.pendingControlCommandId) : null;
  if (
    !command ||
    command.sessionId !== session._id ||
    command.eventId !== m.eventId ||
    command.programId !== m.programId ||
    !command.controlPhase
  )
    throw Error("No owned preparation receipt.");
  await db.patch(command._id, { preparationExpiresAt: 0 });
}

async function changeDestination(
  db: DatabaseWriter,
  m: Manifest,
  session: Doc<"eventMediaSessions">,
  name: "disable-destination" | "revoke-destination",
) {
  const output = session.outputId ? await db.get(session.outputId) : null;
  if (!output || output.eventId !== m.eventId || output.programId !== m.programId || output.key !== "rehearsal")
    throw Error("No owned rehearsal output.");
  if (name === "disable-destination") await db.patch(output._id, { state: "disabled" });
  else if (name === "revoke-destination") {
    if (!output.credential) throw Error("No credential grant.");
    await db.patch(output._id, {
      credential: {
        ...output.credential,
        secretRef: "local-rehearsal/revoked",
      },
    });
  }
}

export const setScenario = internalMutation({
  args: { ...args, case: scenario },
  handler: async ({ db }, { runId, case: name }) => {
    const m = await owned(db, runId);
    if (name === "assert-migration-isolation") {
      await assertIsolation(db, m);
      return null;
    }
    if (isHistorical(name)) return setHistoricalSession(db, m, name);
    const session = await requireScheduledSession(db, m);
    if (name === "expire-lease") await db.patch(session._id, { leaseExpiresAt: 0 });
    else if (name === "expire-receipt") await expireReceipt(db, m, session);
    else await changeDestination(db, m, session, name);
    return null;
  },
});
