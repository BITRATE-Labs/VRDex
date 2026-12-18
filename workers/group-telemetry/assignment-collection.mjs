import {
  RequestBudget,
  boundedProviderCategory,
  collectorAuthRequiredEvent,
  failureDisposition,
} from "./runtime.mjs";

function mustStopCollection(error) {
  return (
    ["authentication", "rate_limit", "membership"].includes(error?.category) ||
    /^Control plane (401|403|429):/.test(error?.message ?? "")
  );
}

function canReadMembershipHistory(authority, groupId, userId, authorityAge) {
  return (
    Number.isFinite(authorityAge) &&
    authorityAge >= 0 &&
    authorityAge <= 60_000 &&
    authority?.groupId === groupId &&
    authority.userId === userId &&
    authority.membershipStatus === "member" &&
    authority.permissions.some((value) => value === "*" || value === "group-audit-view")
  );
}

function reportRecoveryFailure(error, logEvent) {
  if (mustStopCollection(error)) throw error;
  logEvent({ event: "membership_recovery_failed", category: boundedProviderCategory(error?.category) });
}

export function createAssignmentCollector(runtime) {
  return async function collect(assignment) {
    const pass = new CollectionPass(runtime, assignment);
    return pass.collect();
  };
}

// Each claimed lease has an independent deadline, phase and release path.
class CollectionPass {
  constructor(runtime, assignment) {
    this.runtime = runtime;
    this.assignment = assignment;
    this.clock = runtime.clock;
    this.shouldStop = runtime.shouldStop;
    this.lease = { integrationId: assignment.integrationId, fencingToken: assignment.fencingToken };
    this.deadline = this.clock() + 240_000;
    this.phase = "connection";
    const { integrationBudgets } = runtime;
    let integrationBudget = integrationBudgets.get(assignment.integrationId);
    if (!integrationBudget || integrationBudget.limit !== assignment.requestsPerMinute) {
      integrationBudget = new RequestBudget(assignment.requestsPerMinute);
      integrationBudgets.set(assignment.integrationId, integrationBudget);
    }
    this.integrationBudget = integrationBudget;
  }

  async collect() {
    const { assignment } = this;
    const { control } = this.runtime;
    try {
      if (this.shouldStop()) return;
      if (assignment.statisticsAdmission) return await this.collectExplicit();
      if (assignment.state === "disconnecting") return await this.disconnect();
      if (assignment.collectionMode === "automatic") return await this.collectAutomatic();
      await this.collectManaged();
    } catch (error) {
      await this.recordFailure(error);
    } finally {
      await control.send("release", this.lease).catch(() => undefined);
    }
  }

  async recordFailure(error) {
    const { assignment, phase, lease } = this;
    const { attempts, control, logEvent } = this.runtime;
    const attempt = (attempts.get(assignment.integrationId) ?? 0) + 1;
    attempts.set(assignment.integrationId, attempt);
    const failure = failureDisposition(error, attempt);
    if (
      assignment.collectionMode === "automatic" &&
      phase === "analytics" &&
      [403, 404].includes(error?.status)
    )
      failure.detail = "membership";
    const telemetryOnly =
      phase === "analytics" &&
      assignment.enabledFeatures?.some((feature) => feature !== "analytics") === true &&
      !["authentication", "rate_limit", "membership"].includes(error?.category);
    await control.send("failure", {
      ...lease,
      ...failure,
      telemetryOnly,
      collectorVersion: this.runtime.collectorVersion,
      now: this.clock(),
    });
    if (failure.stopAccount) {
      logEvent(collectorAuthRequiredEvent());
      this.runtime.stopAccount();
    }
  }

  expired() {
    return this.shouldStop() || this.clock() >= this.deadline;
  }

  async reserve(requestCost, automaticRequest) {
    const { assignment, lease, deadline, integrationBudget } = this;
    const { accountBudget, control } = this.runtime;
    if (this.shouldStop() || this.clock() >= deadline) return false;
    const reservedAt = this.clock();
    const localRetryAfterMs = Math.max(
      accountBudget.retryAfterMs(requestCost, reservedAt),
      integrationBudget.retryAfterMs(requestCost, reservedAt),
    );
    if (localRetryAfterMs > 0) {
      await control.send("defer", {
        ...lease,
        nextPollAt: reservedAt + localRetryAfterMs,
        now: reservedAt,
      });
      return false;
    }
    const reservation = await control.send("budget", {
      ...lease,
      requestCount: requestCost,
      ...(automaticRequest ? { automaticRequest } : {}),
      ...(assignment.statisticsAdmission
        ? { statisticsAdmissionAt: assignment.statisticsAdmission.admissionAt }
        : {}),
      now: reservedAt,
    });
    if (!reservation.granted) return false;
    accountBudget.tryConsume(requestCost, reservedAt);
    integrationBudget.tryConsume(requestCost, reservedAt);
    return !this.shouldStop() && this.clock() < deadline;
  }

  async refreshReadiness(refreshDeadline = this.deadline) {
    const { assignment, integrationBudget } = this;
    const { refreshClubAuthority, provider, control, accountBudget, logEvent } = this.runtime;
    try {
      return await refreshClubAuthority({
        assignment,
        provider,
        control,
        expectedUserId: this.runtime.expectedUserId,
        accountBudget,
        integrationBudget,
        shouldStop: () => this.shouldStop(),
        deadline: refreshDeadline,
      });
    } catch (error) {
      if (mustStopCollection(error)) throw error;
      // A readiness-only failure does not invalidate a recorded aggregate poll.
      logEvent({
        event: "club_authority_refresh_failed",
        category: boundedProviderCategory(error?.category),
      });
      return { refreshed: false };
    }
  }

  async ingest(snapshot, nextPollAt) {
    const { assignment, lease } = this;
    const { attempts, control, pollId, randomPollDelayMs } = this.runtime;
    await control.send("ingest", {
      ...lease,
      pollId: pollId(assignment.integrationId, snapshot.observedAt),
      observedAt: snapshot.observedAt,
      collectorVersion: this.runtime.collectorVersion,
      groupMemberCount: snapshot.group.memberCount,
      groupVisibility: snapshot.group.groupVisibility,
      joinPolicy: snapshot.group.joinPolicy,
      ...(snapshot.group.groupCreatedAt === undefined
        ? {}
        : { groupCreatedAt: snapshot.group.groupCreatedAt }),
      instances: snapshot.instances,
      nextPollAt: nextPollAt ?? this.clock() + randomPollDelayMs(snapshot.instances.length > 0),
    });
    attempts.delete(assignment.integrationId);
  }

  async collectExplicit() {
    const { assignment, lease } = this;
    const { control, provider, attempts } = this.runtime;
    const grant = assignment.statisticsAdmission;
    const authorizeRequest = (operation) => this.reserve(1, operation);
    const options = {
      admissionMode: "explicit",
      joinPolicy: grant.joinPolicy,
      admissionAt: grant.admissionAt,
      revoked: grant.revoked,
      authorizeRequest,
      recordInspection: (inspection) =>
        control.send("admission_inspection", {
          ...lease,
          admissionAt: grant.admissionAt,
          ...inspection,
        }),
    };
    const membership = await provider.connectGroup(assignment.vrchatGroupId, options);
    if (!membership) return;
    if (grant.revoked) {
      if (membership.membership === "member" && (await authorizeRequest("leave"))) {
        // Only an acknowledged provider leave completes cleanup; a lost reply stays pending.
        await provider.leaveGroup(assignment.vrchatGroupId, { requireConfirmation: true });
        await control.send("admission_cleanup", { ...lease, admissionAt: grant.admissionAt });
      }
      return;
    }
    if (membership.state !== "active") {
      attempts.delete(assignment.integrationId);
      return;
    }
    this.phase = "analytics";
    const snapshot = await provider.readAggregateSnapshot(assignment.vrchatGroupId, options);
    if (!snapshot) return;
    await this.ingest(snapshot);
  }

  async disconnect() {
    const { assignment, lease } = this;
    const { control, provider } = this.runtime;
    if (!(await this.reserve(1, assignment.collectionMode === "automatic" ? "leave" : undefined)))
      return;
    await provider.leaveGroup(assignment.vrchatGroupId);
    await control.send("membership", {
      ...lease,
      state: "disconnected",
      joinPolicy: assignment.joinPolicy,
      groupVisibility: assignment.groupVisibility,
      detail: "service_account_left_group",
      now: this.clock(),
    });
    return;
  }

  recordMembership(membership) {
    const { lease } = this;
    const { control } = this.runtime;
    return control.send("membership", {
      ...lease,
      state: membership.state,
      joinPolicy: membership.joinPolicy,
      groupVisibility: membership.groupVisibility,
      detail: membership.transition,
      now: this.clock(),
    });
  }

  async collectAutomatic() {
    const { assignment, lease } = this;
    const { provider, control } = this.runtime;
    const authorizeRequest = (operation) => this.reserve(1, operation);
    if (assignment.state === "connecting") {
      const membership = await provider.connectGroup(assignment.vrchatGroupId, {
        admissionMode: "automatic",
        authorizeRequest,
      });
      if (!membership) return;
      if (membership.admissionRequired) {
        await control.send("admission_required", {
          ...lease,
          epochStartedAt: assignment.epochStartedAt,
          reason: membership.admissionRequired,
        });
        return;
      }
      await this.recordMembership(membership);
      if (membership.state !== "active") return;
    }
    this.phase = "analytics";
    const snapshot = await provider.readAggregateSnapshot(assignment.vrchatGroupId, {
      admissionMode: "automatic",
      authorizeRequest,
    });
    if (!snapshot) return;
    await this.ingest(snapshot);
  }

  async connect() {
    const { assignment } = this;
    const { provider } = this.runtime;
    // getGroup, optional joinGroup, then getGroup after the join.
    if (!(await this.reserve(3))) return;
    const membership = await provider.connectGroup(assignment.vrchatGroupId);
    await this.recordMembership(membership);
    if (membership.state !== "active") return false;
    this.assignment = { ...assignment, state: membership.state };
    return true;
  }

  async collectManaged() {
    if (this.assignment.state !== "active" && !(await this.connect())) return;
    const { assignment, integrationBudget, deadline, lease } = this;
    const { checkClubOperations, checkClubReads, control, randomPollDelayMs } = this.runtime;
    // Management has its own fresh authorization and per-request budget guards.
    // Run it before optional analytics so endpoint outages cannot consume its deadline.
    this.phase = "management";
    if (this.expired()) return;
    await checkClubOperations(assignment, integrationBudget, deadline);
    if (this.expired()) return;
    await checkClubReads(assignment, integrationBudget, deadline);
    if (this.expired()) return;
    if (assignment.enabledFeatures && !assignment.enabledFeatures.includes("analytics")) {
      await this.refreshReadiness();
      if (this.expired()) return;
      await control.send("defer", {
        ...lease,
        nextPollAt: this.clock() + randomPollDelayMs(false),
        now: this.clock(),
      });
      return;
    }
    await this.collectAnalytics();
  }

  async collectAnalytics() {
    const { assignment } = this;
    const { provider, randomPollDelayMs } = this.runtime;
    this.phase = "analytics";
    const guardedSnapshot =
      assignment.namedMembershipCollectionEnabled === false ||
      assignment.publicationPolicy === "automatic_aggregate";
    if (!guardedSnapshot && !(await this.reserve(2))) return;
    let telemetryError;
    try {
      const snapshot = await provider.readAggregateSnapshot(
        assignment.vrchatGroupId,
        guardedSnapshot ? { authorizeRequest: (operation) => this.reserve(1, operation) } : undefined,
      );
      if (!snapshot) return;
      const nextPollAt = this.clock() + randomPollDelayMs(snapshot.instances.length > 0);
      await this.ingest(snapshot, nextPollAt);
    } catch (error) {
      // Stop immediately for shared/account or membership faults. Ordinary
      // aggregate/ingest failures still allow the independent readiness refresh.
      if (mustStopCollection(error)) throw error;
      telemetryError = error;
    }
    if (this.expired()) {
      if (telemetryError) throw telemetryError;
      return;
    }
    this.phase = "management";
    const refreshed = await this.refreshReadiness();
    this.phase = "analytics";
    if (telemetryError) throw telemetryError;
    if (this.expired()) return;
    if (assignment.namedMembershipCollectionEnabled !== false) {
      await this.collectMembership(refreshed.authority);
    }
  }

  async claimRecovery(authority, membershipDeadline) {
    const { assignment } = this;
    const { control, expectedUserId, logEvent } = this.runtime;
    const authorityAge = authority ? this.clock() - authority.observedAt : Infinity;
    if (
      assignment.enabledFeatures?.includes("analytics") &&
      !this.shouldStop() &&
      this.clock() < membershipDeadline &&
      canReadMembershipHistory(authority, assignment.vrchatGroupId, expectedUserId, authorityAge)
    ) {
      try {
        return !!(await control.send("membership_recovery_claim", {
          integrationId: assignment.integrationId,
          fencingToken: assignment.fencingToken,
          epochStartedAt: assignment.epochStartedAt,
          groupId: assignment.vrchatGroupId,
        }));
      } catch (error) {
        reportRecoveryFailure(error, logEvent);
      }
    }
    return false;
  }

  async collectMembership(authority) {
    const { assignment, deadline, integrationBudget } = this;
    const { collectMembershipPage, provider, control, accountBudget, pauseWithHeartbeats } =
      this.runtime;
    const catchupEndAt = this.clock() - 60_000;
    const membershipDeadline = Math.min(deadline, this.clock() + 90_000);
    const activeRecovery = await this.claimRecovery(authority, membershipDeadline);
    // Leave time for the next ownership-proof poll before its two-minute freshness limit.
    for (let page = 0; page < 32 && !this.shouldStop() && this.clock() < membershipDeadline; page++) {
      // Leave room for control-plane and provider latency before the hard one-minute boundary.
      if (authority && this.clock() - authority.observedAt > 30_000)
        authority = (await this.refreshReadiness()).authority;
      const result = await collectMembershipPage({
        assignment,
        authority,
        provider,
        control,
        expectedUserId: this.runtime.expectedUserId,
        accountBudget,
        integrationBudget,
        shouldStop: () => this.shouldStop(),
        deadline: membershipDeadline,
        catchupEndAt,
      });
      if (Number.isFinite(result?.retryAt) && result.retryAt > this.clock()) {
        await pauseWithHeartbeats(
          Math.min(result.retryAt - this.clock(), Math.max(0, membershipDeadline - this.clock())),
        );
        continue;
      }
      if (!result?.collected) break;
      if (activeRecovery) break;
    }
    if (!this.shouldStop() && this.clock() < membershipDeadline) {
      await this.recoverMembership(authority, membershipDeadline);
    }
  }

  async recoverMembership(authority, membershipDeadline) {
    const { assignment, integrationBudget } = this;
    const { recoverMembershipPage, provider, control, accountBudget, logEvent, pauseWithHeartbeats } =
      this.runtime;
    let checkAuthority = false;
    while (!this.shouldStop() && this.clock() < membershipDeadline) {
      let result;
      try {
        const authorityAge = authority ? this.clock() - authority.observedAt : Infinity;
        if (
          checkAuthority &&
          (!Number.isFinite(authorityAge) || authorityAge < 0 || authorityAge > 30_000)
        ) {
          result = await this.refreshReadiness(membershipDeadline);
          authority = result.authority;
        }
        if (authority)
          result = await recoverMembershipPage({
            assignment,
            authority,
            provider,
            control,
            expectedUserId: this.runtime.expectedUserId,
            accountBudget,
            integrationBudget,
            shouldStop: () => this.shouldStop(),
            deadline: membershipDeadline,
          });
      } catch (error) {
        reportRecoveryFailure(error, logEvent);
        break;
      }
      if (!Number.isFinite(result?.retryAt) || result.retryAt <= this.clock()) break;
      await pauseWithHeartbeats(
        Math.min(result.retryAt - this.clock(), Math.max(0, membershipDeadline - this.clock())),
      );
      // Reuse fresh authority after a wait; every retry still claims and checks the current job.
      checkAuthority = true;
    }
  }
}
