import assert from "node:assert/strict";
import { after, beforeEach } from "node:test";
import { convexTest } from "convex-test";
import { seedConnectedClub } from "./_connectedClubFixture";
import { makeFunctionReference } from "convex/server";
import { schema } from "./_convexTestSchema";

const modules = {
  "../../convex/adminMode.ts": () => import("../../convex/adminMode"),
  "../../convex/http.ts": () => import("../../convex/http"),
  "../../convex/communityTelemetry.ts": () =>
    import("../../convex/communityTelemetry"),
  "../../convex/clubOperations.ts": () => import("../../convex/clubOperations"),
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
};
export const ref = (name: string) =>
  makeFunctionReference<any>(`clubOperations:${name}`);
beforeEach((test) => test.mock.timers.enable({ apis: ["setTimeout"] }));
const oldIssuer = process.env.CLERK_JWT_ISSUER_DOMAIN;
process.env.CLERK_JWT_ISSUER_DOMAIN = "https://test.clerk.accounts.dev";
after(() => {
  if (oldIssuer === undefined) delete process.env.CLERK_JWT_ISSUER_DOMAIN;
  else process.env.CLERK_JWT_ISSUER_DOMAIN = oldIssuer;
});
export function setup() {
  const t = convexTest({ schema, modules });
  return seedConnectedClub(t, {
    vrchatUserId: "usr_22222222-2222-2222-2222-222222222222",
    vrchatGroupId: "grp_11111111-1111-1111-1111-111111111111",
  });
}
export function groupPost(title: string, text: string) {
  return { kind: "publish_post", title, text, visibility: "group", sendNotification: false };
}

export async function queued() {
  const s = await setup();
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, {
      enabledFeatures: ["posts", "membership_management", "instances"],
    }),
  );
  const payload = groupPost("Test post", "Fixture post");
  const ids = await s.owner.mutation(ref("enqueue"), {
    communityProfileId: s.communityProfileId,
    requestId: "request_123",
    payloads: [payload],
    schedule: { kind: "fixed", dueAt: Date.now() },
  });
  const worker = {
    epochStartedAt: s.snapshot.epochStartedAt,
    collectorAccountId: s.collectorAccountId,
    integrationId: s.integrationId,
    workerKeyHash: "hash",
    workerId: "worker",
    fencingToken: 1,
  };
  const authority = {
    ...s.snapshot.authority,
    ownerUserId: "usr_33333333-3333-3333-3333-333333333333",
    permissions: ["group-announcement-manage"],
  };
  return { ...s, operationId: ids[0], worker, authority };
}
export async function workerKeyHash(key: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
export async function clubWorkerRequest(s: Awaited<ReturnType<typeof queued>>, key: string) {
  const hash = await workerKeyHash(key);
  await s.t.run((ctx) =>
    ctx.db.patch(s.collectorAccountId, { workerKeyHash: hash }),
  );
  const request = async (
    operation: string,
    extra: Record<string, unknown> = {},
    accountId = s.collectorAccountId,
    bearer = key,
  ) =>
    s.t.fetch("/telemetry/worker", {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        "x-vrdex-collector-account": accountId,
      },
      body: JSON.stringify({
        operation,
        workerId: s.worker.workerId,
        vrchatUserId: s.authority.userId,
        integrationId: s.integrationId,
        fencingToken: s.worker.fencingToken,
        epochStartedAt: s.worker.epochStartedAt,
        ...extra,
      }),
    });
  return { hash, request };
}

export async function submittedOverHttp() {
  const s = await queued();
  const key = "submitted-operation-worker-key-".repeat(2);
  const { request, hash } = await clubWorkerRequest(s, key);
  const claimed = await request("club_operation_claim");
  assert.equal(claimed.status, 200);
  const claim = await claimed.json();
  const target = { operationId: s.operationId, nonce: claim.nonce };
  const authorized = await request("club_operation_authorize", {
    ...target,
    authority: s.authority,
  });
  assert.deepEqual(await authorized.json(), { authorized: true, code: null });
  return {
    ...s,
    worker: { ...s.worker, workerKeyHash: hash },
    key,
    hash,
    request,
    target,
  };
}

export function authorizeClaim(s: Awaited<ReturnType<typeof queued>>, nonce: string) {
  return s.t.mutation(ref("authorizeSubmission"), {
    ...s.worker,
    operationId: s.operationId,
    nonce,
    authority: s.authority,
  });
}
