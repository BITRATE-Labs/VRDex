import assert from "node:assert/strict";
import { createAssignmentCollector } from "./assignment-collection.mjs";
import { RequestBudget } from "./runtime.mjs";
import { recoverMembershipPage } from "./membership-recovery.mjs";
export function harness({
  collectionMode,
  state = "active",
  features = ["analytics", "posts"],
  error,
  ingestError,
  membershipState = "active",
  requestsPerMinute = 100,
  namedMembershipCollectionEnabled,
  publicationPolicy,
} = {}) {
  const calls = [];
  const failures = [];
  let now = 1000000;
  let connection = state;
  const sandbox = {
    Date: { now: () => now },
    clock: () => now,
    shouldStop: () => sandbox.stopping,
    stopAccount: () => {
      sandbox.stopping = true;
    },
    get expectedUserId() {
      return sandbox.secret.vrchatUserId;
    },
    integrationBudgets: new Map(),
    attempts: new Map(),
    stopping: false,
    accountBudget: new RequestBudget(100),
    secret: { vrchatUserId: "bot" },
    collectorVersion: "test",
    randomPollDelayMs: () => 60000,
    pollId: () => "poll",
    logEvent: () => {},
    pauseWithHeartbeats: async () => {},
    control: {
      send: async (op, args) => {
        calls.push(op);
        if (op === "membership") connection = args.state;
        if (op === "ingest" && ingestError) throw new Error("Control plane 400: malformed snapshot");
        if (op === "failure") {
          failures.push(args);
          if (!args.telemetryOnly) connection = "degraded";
        }
        if (!collectionMode && op === "membership_recovery_claim") return null;
        return { granted: true };
      },
    },
    provider: {
      connectGroup: async () => {
        calls.push("connect");
        return { state: membershipState };
      },
      leaveGroup: async () => {
        calls.push("leave");
      },
      readAggregateSnapshot: async () => {
        calls.push("aggregate");
        if (error) throw error;
        return { observedAt: now, group: { memberCount: 1 }, instances: [] };
      },
    },
    checkClubOperations: async (assignment, budget, deadline) => {
      calls.push("operation");
      if (collectionMode === "automatic") assert.fail("Automatic assignment reached management");
      assert.equal(assignment.state, "active");
      assert.ok(deadline > now);
      assert.ok(now < 1000000 + 15 * 60000, "work is reached before cutoff");
    },
    checkClubReads: async (assignment) => {
      assert.equal(assignment.state, "active");
      calls.push("read");
      if (collectionMode === "automatic") assert.fail("Automatic assignment reached provider reads");
    },
    refreshClubAuthority: async ({ assignment }) => {
      assert.equal(assignment.state, "active");
      calls.push("authority");
      if (collectionMode === "automatic") assert.fail("Automatic assignment reached authority refresh");
      return {};
    },
    collectMembershipPage: async () => {
      calls.push("history");
      if (collectionMode === "automatic")
        assert.fail("Automatic assignment reached named membership collection");
    },
    recoverMembershipPage:
      collectionMode === "automatic"
        ? async () => assert.fail("Automatic assignment reached historical membership repair")
        : (args) => recoverMembershipPage({ ...args, clock: () => now }),
  };
  const collect = createAssignmentCollector(sandbox);
  return {
    calls,
    failures,
    sandbox,
    advance: (ms) => {
      now += ms;
    },
    clock: () => now,
    pass: async () => {
      await collect({
        ...(collectionMode === undefined ? {} : { collectionMode }),
        integrationId: "club",
        vrchatGroupId: "grp_00000000-0000-0000-0000-000000000001",
        fencingToken: 1,
        epochStartedAt: 1,
        requestsPerMinute,
        state: connection,
        enabledFeatures: features ?? undefined,
        ...(collectionMode === undefined ? { namedMembershipCollectionEnabled, publicationPolicy } : {}),
      });
      now += 60000;
    },
  };
}
