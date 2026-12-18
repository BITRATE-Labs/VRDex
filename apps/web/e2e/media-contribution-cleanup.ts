import { expect, type APIRequestContext, type APIResponse, type BrowserContext, type TestInfo } from "@playwright/test";
import { cleanupClerkTestAccountData, deleteClerkTestAccountByEmail } from "./clerk-auth";
import { mediaCleanupFailure } from "./media-recovery-cleanup";
import { rpc, expectRefusal } from "./media-contribution-rpc";

export type MediaFixtureState = {
  profileId?: string;
  profileSlug?: string;
  expectedReservations?: number;
  expiringTransfer?: { url: string; fields: Record<string, string>; fileField: "file"; image: Buffer };
  pendingUpload?: { intentId: string; safeAfter: number };
};

type CleanupContext = {
  request: APIRequestContext;
  contexts: BrowserContext[];
  token: string;
  headers: Record<string, string>;
  runId: string;
  fixture: MediaFixtureState;
  emails: string[];
  stages: string[];
  testInfo: TestInfo;
  expectedCommit?: string;
};

async function replayExpiredUpload(request: APIRequestContext, transfer: NonNullable<MediaFixtureState["expiringTransfer"]>) {
  const replay = await request.post(transfer.url, { multipart: {
    ...transfer.fields,
    [transfer.fileField]: {
      name: "fixture.png", mimeType: "image/png", buffer: transfer.image,
    },
  } }).catch(() => undefined);
  return replay?.status() === 403;
}

async function checkAbandonedUpload({ request, headers, runId, fixture, stages }: CleanupContext, profileId: string, cleanupErrors: string[]) {
  if (!fixture.pendingUpload || !fixture.expiringTransfer || cleanupErrors.length) return;
  while (Date.now() < fixture.pendingUpload.safeAfter)
    await new Promise((resolve) => setTimeout(resolve,
      Math.min(60_000, Math.max(1_000, fixture.pendingUpload!.safeAfter - Date.now() + 1_000))));
  if (!await replayExpiredUpload(request, fixture.expiringTransfer)) {
    cleanupErrors.push("expired abandoned S3 POST replay refusal");
    return;
  }
  fixture.expiringTransfer = undefined;
  const proof = await request.post("/api/e2e/media", { headers, data: {
    op: "worker-upload-proof", runId, profileId, intentId: fixture.pendingUpload.intentId,
  } }).catch(() => undefined);
  const result = await proof?.json().catch(() => null) as { workerReclaimedUpload?: boolean } | null | undefined;
  if (!proof?.ok() || !result?.workerReclaimedUpload)
    cleanupErrors.push("authenticated abandoned upload worker cleanup");
  else stages.push("abandoned direct S3 upload reclaimed by worker with exact object and capacity readback");
}

async function deleteMediaWithRetries({ request, headers, runId, fixture, stages }: CleanupContext, profileId: string, cleanupErrors: string[]) {
  let cleanup: Awaited<ReturnType<typeof request.delete>> | undefined;
  const deadline = Date.now() + 12 * 60_000;
  while (cleanupErrors.length === 0 && Date.now() < deadline) {
    const attempt = await request.delete("/api/e2e/media", { headers, data: { runId, profileId } }).catch(() => undefined);
    if (attempt?.status() !== 409) { cleanup = attempt; break; }
    const pending = await attempt.json().catch(() => null) as { retryAt?: number } | null;
    if (typeof pending?.retryAt !== "number") { cleanup = attempt; break; }
    const retryAt = pending.retryAt;
    await new Promise((resolve) => setTimeout(resolve,
      Math.min(60_000, Math.max(1_000, retryAt - Date.now() + 1_000))));
    if (fixture.expiringTransfer && Date.now() >= retryAt) {
      if (!await replayExpiredUpload(request, fixture.expiringTransfer)) {
        cleanupErrors.push("expired minted S3 POST replay refusal");
        break; // Preserve the frozen fixture and its object keys for recovery.
      }
      stages.push("expired minted S3 POST replay refused before exact object deletion");
      fixture.expiringTransfer = undefined;
    }
  }
  return cleanup;
}

async function verifyCleanup({ request, fixture }: CleanupContext, cleanup: APIResponse | undefined, profileSlug: string | undefined, cleanupErrors: string[]) {
  if (cleanupErrors.length === 0 && !cleanup?.ok())
    cleanupErrors.push(cleanup
      ? mediaCleanupFailure(cleanup.status(), await cleanup.json().catch(() => null))
      : "media/profile cleanup (no response)");
  if (cleanup?.ok()) {
    const result = await cleanup.json() as { alreadyDeleted?: boolean; deletedObjects?: number; releasedReservations?: number };
    if (!result.alreadyDeleted && fixture.expectedReservations !== undefined &&
      (result.releasedReservations !== fixture.expectedReservations || !result.deletedObjects))
      cleanupErrors.push("exact S3 and reservation cleanup readback");
  }
  if (cleanup?.ok() && profileSlug) {
    try {
      const absent = await rpc(request, undefined, "vrdex_get_profile", { slug: profileSlug });
      expectRefusal(absent, `Profile was not found for slug "${profileSlug}".`);
    } catch {
      cleanupErrors.push("profile absence readback");
    }
  }
}

async function cleanupAccounts({ request, token, emails }: CleanupContext, cleanupErrors: string[]) {
  for (const email of emails) {
    const cleaned = await cleanupClerkTestAccountData(request, token, { email }).catch(() => undefined);
    if (!cleaned?.ok()) { cleanupErrors.push("Convex account cleanup"); continue; }
    const deleted = await deleteClerkTestAccountByEmail(email);
    if (!deleted.checked || deleted.failed > 0) cleanupErrors.push("Clerk account cleanup");
    const absent = await cleanupClerkTestAccountData(request, token, { email }).catch(() => undefined);
    if (!absent?.ok() || (await absent.json()).deleted !== false) cleanupErrors.push("Convex account absence readback");
    const clerkAbsent = await deleteClerkTestAccountByEmail(email);
    if (!clerkAbsent.checked || clerkAbsent.failed > 0 || clerkAbsent.deleted !== 0) cleanupErrors.push("Clerk account absence readback");
  }
}

export async function cleanupMediaFixture(context: CleanupContext) {
  const { request, contexts, fixture, headers, runId, testInfo, expectedCommit, stages } = context;
  const { profileId, profileSlug } = fixture;
  const cleanupErrors: string[] = [];
  // An authenticated browser reprovisions a missing users row. Stop those
  // clients before deleting identities, including when the test timed out.
  const closed = await Promise.allSettled(contexts.map((context) => context.close()));
  if (closed.some((result) => result.status === "rejected")) cleanupErrors.push("browser context closure");
  if (profileId) {
    await checkAbandonedUpload(context, profileId, cleanupErrors);
    const cleanup = await deleteMediaWithRetries(context, profileId, cleanupErrors);
    await verifyCleanup(context, cleanup, profileSlug, cleanupErrors);
  } else {
    // Creation may commit before its response is lost. No media call has run
    // without profileId, so the existing run-scoped profile cleanup is sufficient.
    const cleanup = await request.delete("/api/e2e/profile-submissions", { headers, data: { runId } }).catch(() => undefined);
    if (!cleanup?.ok()) cleanupErrors.push("profile creation recovery");
  }
  // Keep the fixture identities reachable if media cleanup needs operator recovery.
  if (cleanupErrors.length === 0) await cleanupAccounts(context, cleanupErrors);

  if (cleanupErrors.length) {
    await testInfo.attach("media-cleanup-recovery", { body: JSON.stringify({ runId, profileId, cleanupErrors }), contentType: "application/json" });
  }
  expect(cleanupErrors, "All fixture cleanup operations must succeed").toEqual([]);
  await testInfo.attach("media-lifecycle-evidence", { body: JSON.stringify({ candidate: expectedCommit, stages, cleanup: "verified", authority: "B assigned media_reviewer for publication/replacement; synthetic ownership only for final claim refusal" }), contentType: "application/json" });
}
