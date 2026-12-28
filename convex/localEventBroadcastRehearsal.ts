/** Internal, local-only historical fixtures. Never grants worker/publication authority. */
import { internalMutation, internalQuery, type DatabaseWriter } from "./_generated/server";
import { args, lookup, marker, owned, type Manifest } from "./localEventBroadcastRehearsal.fixture";

export { seed } from "./localEventBroadcastRehearsal.seed";
export { setScenario } from "./localEventBroadcastRehearsal.scenario";

export const inspect = internalQuery({
  args,
  handler: async ({ db }, { runId }) => {
    const m = await owned(db, runId);
    const sources = await Promise.all(
      m.sources.map(async (entry) => {
        const row = await db.get(entry.id);
        if (!row || row.eventId !== m.eventId || row.notes !== marker(runId)) throw Error("Source ownership mismatch.");
        return {
          key: entry.case,
          id: row._id,
          input: row.input ?? null,
          revision: row.revision ?? null,
          state: row.state,
          projectionAvailable: row.projectionAvailable ?? null,
        };
      }),
    );
    const rows = await db
      .query("eventMediaSessions")
      .withIndex("by_eventId_status", (q) => q.eq("eventId", m.eventId))
      .take(33);
    if (rows.length > 32 || rows.some((r) => r.programId !== m.programId))
      throw Error("Session ownership/bound exceeded.");
    const sessions = rows.map((row) => ({
      case: m.sessions.find((e) => e.id === row._id)?.case ?? "scheduled-current",
      id: row._id,
      status: row.status,
      committedIntent: row.committedIntent ?? null,
      intentSequence: row.intentSequence ?? null,
      pendingControlCommandId: row.pendingControlCommandId ?? null,
      epoch: row.epoch ?? null,
      runtimeDeadlineAt: row.runtimeDeadlineAt ?? null,
      observedOutputMs: row.observedOutputMs ?? null,
      allocation: row.allocation ?? null,
      mediaSettings: row.mediaSettings ?? null,
      destinationProfiles: row.destinationProfiles ?? null,
    }));
    const commandRows = await db
      .query("eventMediaCommands")
      .withIndex("by_eventId_createdAt", (q) => q.eq("eventId", m.eventId))
      .take(97);
    if (commandRows.length > 96 || commandRows.some((r) => r.programId !== m.programId))
      throw Error("Command ownership/bound exceeded.");
    const commands = commandRows.map((row) => ({
      case: m.commands.find((e) => e.id === row._id)?.case ?? "current",
      id: row._id,
      sessionId: row.sessionId ?? null,
      commandType: row.commandType,
      status: row.status,
      sequence: row.sequence ?? null,
      controlOutcome: row.controlOutcome ?? null,
      controlPhase: row.controlPhase ?? null,
      controlTarget: row.controlTarget ?? null,
      preparationExpiresAt: row.preparationExpiresAt ?? null,
      observedState: row.observedState ?? null,
      completedAt: row.completedAt ?? null,
      updatedAt: row.updatedAt,
    }));
    const profiles = await Promise.all(
      m.profileIds.map(async (id) => {
        const p = await db.get(id);
        if (p?.publicSurfacingReason !== marker(runId)) throw Error("Profile ownership mismatch.");
        return {
          id,
          publicationState: p.publicationState,
          fieldVisibility: p.fieldVisibility ?? null,
          outboundLinks: p.outboundLinks ?? [],
        };
      }),
    );
    const outputs = await db
      .query("eventMediaOutputs")
      .withIndex("by_programId_key", (q) => q.eq("programId", m.programId))
      .take(9);
    const audits = await db
      .query("eventMediaAuditEvents")
      .withIndex("by_programId_createdAt", (q) => q.eq("programId", m.programId))
      .take(129);
    if (outputs.length > 8 || audits.length > 128 || [...outputs, ...audits].some((row) => row.eventId !== m.eventId))
      throw Error("Admission ownership/bound exceeded.");
    // Compare complete owned admission rows without putting lease or credential
    // fields in receipts. Hashing is deterministic within this fixture snapshot.
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        event: await db.get(m.eventId),
        program: await db.get(m.programId),
        outputs,
        sessions: rows,
        commands: commandRows,
        audits,
      }),
    );
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const admission = {
      sha256,
      sessionIds: rows.map((row) => row._id),
      startCommandIds: commandRows.filter((row) => row.commandType === "start_program").map((row) => row._id),
    };
    return { sources, sessions, commands, profiles, admission };
  },
});

async function deleteRuntimeRows(db: DatabaseWriter, m: Manifest) {
  let deleted = 0;
  // Runtime handlers create only these event-scoped rows. Every read is bounded,
  // every delete checks the fixture's immutable event/program ownership.
  for (const table of [
    "eventMediaAuditEvents",
    "eventMediaControlRequests",
    "eventMediaCommands",
    "eventMediaSessions",
    "eventMediaOutputs",
  ] as const) {
    const rows = await db.query(table).take(257);
    if (rows.length > 256) throw Error("Cleanup inventory bound exceeded.");
    for (const row of rows)
      if (row.eventId === m.eventId) {
        if ("programId" in row && row.programId !== m.programId) throw Error("Cleanup ownership mismatch.");
        await db.delete(row._id);
        deleted++;
      }
  }
  return deleted;
}

async function deleteRehearsalSources(db: DatabaseWriter, m: Manifest) {
  let deleted = 0;
  const { runId } = m;
  for (const entry of m.sources) {
    const row = await db.get(entry.id);
    if (!row) continue;
    if (row.eventId !== m.eventId || row.notes !== marker(runId)) throw Error("Source ownership mismatch.");
    await db.delete(entry.id);
    deleted++;
  }
  for (const id of m.slotIds) {
    const row = await db.get(id);
    if (!row) continue;
    if (row.eventId !== m.eventId) throw Error("Slot ownership mismatch.");
    await db.delete(id);
    deleted++;
  }
  for (const id of m.profileIds) {
    const row = await db.get(id);
    if (!row) continue;
    if (row.publicSurfacingReason !== marker(runId)) throw Error("Profile ownership mismatch.");
    await db.delete(id);
    deleted++;
  }
  return deleted;
}

export const cleanup = internalMutation({
  args,
  handler: async ({ db }, { runId }) => {
    const found = await lookup(db, runId);
    if (!found) return { deleted: 0 };
    const m = await owned(db, runId);
    let deleted = await deleteRuntimeRows(db, m);
    deleted += await deleteRehearsalSources(db, m);
    for (const id of [m.programId, m.eventId, m.ownerId, m.communityId, m.userId, m._id]) {
      await db.delete(id);
      deleted++;
    }
    return { deleted };
  },
});
