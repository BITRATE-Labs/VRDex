import { personalEventUpdatePatch } from "@/lib/calendar/personal-event-intake";
import { ConvexError } from "convex/values";
import { api } from "@convex-generated-api";
import { type EventIntakePatch as EventIntakeFields } from "../../../../../packages/api-contracts/src/event-intake";
import { type IntakeSourceAction } from "./event-intake-source";
import {
  candidatePatch,
  posterDeclaration,
  websiteIntakeCommand,
  EventIntakeCandidateSchema,
} from "@/lib/event-intake-source";
import { EventPosterUploadSchema } from "../../../../../packages/api-contracts/src/event-intake";
import type { FunctionReturnType } from "convex/server";
import { type EventSubmitCompletion } from "./use-event-intake-state";
import { type IntakeDraft } from "./use-event-intake-draft";

type SavedDraft = Awaited<ReturnType<IntakeDraft["saveFields"]>>;

async function uploadSource(
  { saveFields, saved }: IntakeDraft,
  next: EventIntakeFields,
  revision: number,
  sourceReset: Partial<EventIntakeFields>,
  file?: File,
  onStaged?: Parameters<IntakeSourceAction>[4],
) {
  if (!file) throw new Error("INVALID_POSTER");
  const declaration = await posterDeclaration(file);
  next = { ...next, posterDeclaration: declaration };
  const current = await saveFields(next, revision);
  onStaged?.(next);
  const upload = EventPosterUploadSchema.parse(
    await websiteIntakeCommand("poster_upload_begin", { draftId: current.draftId, ...declaration }),
  );
  next = { ...next, posterSourceId: upload.posterAssetId, posterDeclaration: declaration, ...sourceReset };
  const staged = await saveFields(next, revision);
  onStaged?.(next);
  const body = new FormData();
  Object.entries(upload.transfer.fields).forEach(([key, value]) => body.append(key, value));
  body.append(upload.transfer.fileField, file);
  const response = await fetch(upload.transfer.url, {
    method: "POST",
    body,
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok) throw new Error("UPLOAD_FAILED");
  const completed = await websiteIntakeCommand("poster_upload_complete", {
    draftId: staged.draftId,
    posterAssetId: upload.posterAssetId,
    expectedVersion: staged.version,
  });
  saved.current = { ...staged, version: completed.version };
  return { fields: next, ...(completed.artworkAssetId ? { artworkSourceId: upload.posterAssetId } : {}) };
}

async function extractSource(
  { saveFields }: IntakeDraft,
  current: SavedDraft,
  next: EventIntakeFields,
  revision: number,
) {
  const candidate = EventIntakeCandidateSchema.parse(
    await websiteIntakeCommand("extract", {
      draftId: current.draftId,
      ...(next.sourceText ? { sourceText: next.sourceText } : {}),
      ...(next.posterSourceId ? { posterAssetId: next.posterSourceId } : {}),
    }),
  );
  next = { ...next, ...candidatePatch(candidate) };
  // Save against the version that supplied the source, never a refreshed query revision.
  await saveFields(next, revision);
  return { fields: next, candidate };
}

export function intakeSourceAction(draft: IntakeDraft): IntakeSourceAction {
  const { published, loaded, saved, saveFields } = draft;
  return async (action, fields, revision, file, onStaged) => {
    if (action === "read")
      return websiteIntakeCommand("poster_read", { posterAssetId: fields.posterSourceId }).then((result) => ({
        preview: result.dataUrl,
      }));
    if (published.current) throw new ConvexError({ code: "PATCH_FIELD" });
    // On a connector draft the import is the only copy of the source, so it outlives a poster change.
    const sourceReset = loaded?.connectorId ? {} : { tentative: null, questions: null, evidence: null };
    const targetSourceId = fields.posterSourceId;
    let next: EventIntakeFields = { ...fields };
    if (action === "upload") {
      return uploadSource(draft, next, revision, sourceReset, file, onStaged);
    }
    if (action === "remove") {
      next = { ...next, posterSourceId: null, posterDeclaration: null, ...sourceReset };
    }
    // Replay completion against its saved version before persisting later local edits.
    const current = action === "retry" && saved.current ? saved.current : await saveFields(next, revision);
    if (action !== "retry") onStaged?.(next);
    if (action === "retry") {
      const result = await websiteIntakeCommand("poster_upload_complete", {
        draftId: current.draftId,
        posterAssetId: targetSourceId,
        expectedVersion: current.version,
      });
      saved.current = { ...current, version: result.version };
      return { fields: next, ...(result.artworkAssetId ? { artworkSourceId: targetSourceId } : {}) };
    }
    if (action === "remove") {
      onStaged?.(next);
      return { fields: next, artworkSourceId: null };
    }
    return extractSource(draft, current, next, revision);
  };
}

function requestKey({ request }: IntakeDraft, current: SavedDraft) {
  if (request.current?.version !== current.version)
    request.current = { version: current.version, key: crypto.randomUUID() };
  return request.current.key;
}

async function publishOwned(
  draft: IntakeDraft,
  current: SavedDraft,
  fields: EventIntakeFields,
  review: FunctionReturnType<typeof api.discordPersonalIntake.getSubmission>,
): Promise<EventSubmitCompletion> {
  const { setPublishingHeld, ownerPublish, artworkChoice } = draft;
  setPublishingHeld(true);
  try {
    const result = await ownerPublish({
      draftId: current.draftId,
      expectedVersion: current.version,
      idempotencyKey: requestKey(draft, current),
      operation: review.target
        ? {
            kind: "owner_update",
            eventId: review.target.eventId,
            expectedUpdatedAt: review.target.updatedAt,
            patch: personalEventUpdatePatch(review.target.baseline, fields),
            artwork: artworkChoice ?? (fields.posterSourceId ? "replace" : "keep"),
          }
        : { kind: "owner_create", communitySlug: review.ownerCommunitySlug! },
    });
    return { kind: "published", eventId: result.eventId, eventPath: result.eventPath };
  } catch (error) {
    setPublishingHeld(false);
    throw error;
  }
}

async function publishConnector(
  { setPublishingHeld, publishHeld }: IntakeDraft,
  current: SavedDraft,
): Promise<EventSubmitCompletion> {
  // The community's listing, not the viewer's contribution: nothing to correct afterwards.
  setPublishingHeld(true);
  try {
    const { eventId, eventPath } = await publishHeld({
      draftId: current.draftId,
      expectedVersion: current.version,
    });
    return { kind: "published", eventId, eventPath };
  } catch (error) {
    setPublishingHeld(false);
    throw error;
  }
}

async function publishContribution(
  draft: IntakeDraft,
  current: SavedDraft,
  fields: EventIntakeFields,
): Promise<EventSubmitCompletion> {
  const { loaded, setPublishingHeld, publish, published, convex } = draft;
  const idempotencyKey = requestKey(draft, current);
  if (loaded?.personalSubmissionId) setPublishingHeld(true);
  try {
    const result = await publish({
      draftId: current.draftId,
      expectedVersion: current.version,
      idempotencyKey,
    });
    const completion = { kind: "published" as const, eventId: result.eventId, eventPath: result.eventPath };
    published.current = { completion, fields };
    if (loaded?.personalSubmissionId) return completion;
    // Capture the authorized revision now; subsequent submits never adopt a refreshed revision.
    published.current.revision = (
      await convex.query(api.eventCorrections.getOwnContributedEvent, { eventId: result.eventId })
    ).updatedAt;
    return completion;
  } catch (error) {
    setPublishingHeld(false);
    throw error;
  }
}

export async function publishIntake(
  draft: IntakeDraft,
  fields: EventIntakeFields,
  revision: number,
): Promise<EventSubmitCompletion> {
  const { published, correctPublished, saveFields, loaded, convex, selectingUpdate } = draft;
  if (published.current) return correctPublished(fields);
  const current = await saveFields(fields, revision);
  if (loaded?.personalSubmissionId) {
    const review = await convex.query(api.discordPersonalIntake.getSubmission, { draftId: current.draftId });
    if (selectingUpdate && !review.target) throw new Error("Select event");
    if (review.target || review.ownerCommunitySlug) return publishOwned(draft, current, fields, review);
  }
  if (loaded?.connectorId) return publishConnector(draft, current);
  return publishContribution(draft, current, fields);
}
