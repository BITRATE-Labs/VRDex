import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";

import { httpAction, type ActionCtx } from "./_generated/server";
import { collectorOperation } from "./http.collector";
import { json, readJson, readSelectedMessage, type CollectorBody } from "./http.payload";
import { internal } from "./_generated/api";
import { DISCORD_SNOWFLAKE } from "./_discordIntake";

// Clerk hosts the auth endpoints, so Convex no longer serves /api/auth/*.
const http = httpRouter();

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

async function authenticateCollector(ctx: ActionCtx, request: Request) {
  const authorization = request.headers.get("authorization") ?? "";
  const collectorAccountId = request.headers.get("x-vrdex-collector-account")?.trim();
  const workerKey = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!collectorAccountId || workerKey.length < 32) return json({ error: "unauthorized" }, 401);

  const functions = internal.communityTelemetry;
  const authorizationRecord = await ctx.runQuery(functions.collectorWorkerAuthorization, {
    collectorAccountId: collectorAccountId as never,
  });
  const presentedHash = await sha256Hex(workerKey);
  if (!authorizationRecord || !safeEqual(authorizationRecord.workerKeyHash, presentedHash)) {
    return json({ error: "unauthorized" }, 401);
  }
  return { authorizationRecord, collectorAccountId, presentedHash };
}

function collectorBody(body: Record<string, unknown> | null): body is CollectorBody {
  return !!body && typeof body.operation === "string" && typeof body.workerId === "string";
}

function collectorError(error: unknown) {
  if (error instanceof Error && error.message.includes("Automatic operation denied"))
    return json({ error: "automatic_operation_denied" }, 403);
  const message =
    error instanceof Error && /stale|unavailable/i.test(error.message) ? "stale_lease" : "operation_failed";
  return json({ error: message }, message === "stale_lease" ? 409 : 500);
}

const telemetryWorker = httpAction(async (ctx, request) => {
  const credentials = await authenticateCollector(ctx, request);
  if (credentials instanceof Response) return credentials;
  const { authorizationRecord, collectorAccountId, presentedHash } = credentials;
  const functions = internal.communityTelemetry;
  const body = await readJson(request);
  if (!collectorBody(body)) {
    return json({ error: "invalid_request" }, 400);
  }
  // Only recording a past submitted attempt may outlive account shutdown.
  // The completion mutation still authenticates the current key and exact claim.
  const completingClubOperation = body.operation === "club_operation_complete";
  if (!authorizationRecord.enabled && !completingClubOperation) return json({ error: "collector_disabled" }, 423);
  // Re-read after the body, not only before it. The first check happens before
  // an attacker-controlled read of unbounded length, so a request authenticated
  // with a superseded key could hold its body open across a rotation and then
  // act — stamping attempts into cooldown, spending the replacement account's
  // shared budget, releasing claims. This shrinks that window to the gap
  // between here and the dispatch below; the operations that change ownership
  // or account state re-check the digest inside their own transaction, which is
  // the only place it can be closed completely.
  const currentAuthorization = await ctx.runQuery(functions.collectorWorkerAuthorization, {
    collectorAccountId: collectorAccountId as never,
  });
  if (!currentAuthorization || !safeEqual(currentAuthorization.workerKeyHash, presentedHash)) {
    return json({ error: "unauthorized" }, 401);
  }
  if (!currentAuthorization.enabled && !completingClubOperation) return json({ error: "collector_disabled" }, 423);

  // The worker reports the VRChat identity recorded in its own secret. Pairing
  // one collector id with another account's secret ARN otherwise started a task
  // that read as A while filing every result under B — the key check cannot see
  // that, because both halves are individually valid.
  // Required, not merely checked when offered. Accepting its absence left the
  // whole mispairing open to any worker that simply did not send it — a stale
  // task mid-rollout, or a custom one — which is the same hole with an easier
  // key. Workers refuse to start without it, so a request without one is not a
  // worker this control plane should be serving.
  if (typeof body.vrchatUserId !== "string" || body.vrchatUserId !== currentAuthorization.vrchatUserId) {
    return json({ error: "collector_identity_mismatch" }, 401);
  }
  const now = Date.now();
  try {
    return await collectorOperation({ ctx, body, collectorAccountId, presentedHash, now });
  } catch (error) {
    return collectorError(error);
  }
});

http.route({ path: "/telemetry/worker", method: "POST", handler: telemetryWorker });

/** 503 while Discord intake is off, 401 unless the bearer matches `DISCORD_INTAKE_SECRET`; null lets the request through. */
function discordIntakeGate(request: Request): Response | null {
  if (process.env.VRDEX_DISCORD_INTAKE_ENABLED !== "true") return json({ error: "disabled" }, 503);
  const secret = process.env.DISCORD_INTAKE_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  const presented = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!secret || !safeEqual(presented, secret)) return json({ error: "unauthorized" }, 401);
  return null;
}

const isSnowflake = (value: unknown): value is string => typeof value === "string" && DISCORD_SNOWFLAKE.test(value);
function isRelayAction(action: unknown): action is "create" | "update" | "delete" {
  return action === "create" || action === "update" || action === "delete";
}

http.route({
  path: "/discord-intake/connectors",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const denied = discordIntakeGate(request);
    if (denied) return denied;
    const params = new URL(request.url).searchParams;
    const guildId = params.get("guildId") ?? undefined;
    const channelId = params.get("channelId") ?? undefined;
    if (
      (channelId !== undefined && guildId === undefined) ||
      [guildId, channelId].some((id) => id !== undefined && !isSnowflake(id))
    ) {
      return json({ error: "invalid_request" }, 400);
    }
    const historyOnly = guildId === undefined && params.get("history") === "cursor";
    const list = () => ctx.runQuery(internal.discordIntake.listChannelConnectors, { guildId, channelId, historyOnly });
    const connectors = await list();
    if (guildId !== undefined) return json({ connectors });
    const legacy = (row: (typeof connectors)[number]) =>
      row.kind === "discord_announcements" && row.readAfter === undefined;
    const connectorIds = connectors.filter(legacy).map(row => row.connectorId);
    if (!connectorIds.length) return json({ connectors });
    await ctx.runMutation(internal.discordIntake.initializeHistory, { connectorIds });
    // Older gateways may still use lastMessageId. Only expose initialized imports to a sweep.
    return json({ connectors: (await list()).filter(row => !legacy(row)) });
  }),
});

http.route({
  path: "/discord-intake/checkpoint",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const denied = discordIntakeGate(request);
    if (denied) return denied;
    const { connectorId, after, through } = (await readJson(request)) ?? {};
    if (typeof connectorId !== "string" || !isSnowflake(after) || !isSnowflake(through))
      return json({ error: "invalid_request" }, 400);
    return json({ advanced: await ctx.runMutation(internal.discordIntake.checkpointHistory, {
      connectorId, after, through,
    }) });
  }),
});

http.route({
  path: "/discord-intake/relay",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const denied = discordIntakeGate(request);
    if (denied) return denied;
    const body = await readJson(request);
    const { kind, action, guildId, channelId, payload } = body ?? {};
    if (!isRelayAction(action) || !isSnowflake(guildId) || typeof payload !== "object" || payload === null) {
      return json({ error: "invalid_request" }, 400);
    }
    if (kind === "scheduled_event") {
      return json({
        enqueued: await ctx.runMutation(internal.eventSyncKinds.discordScheduledEvents.relayScheduledEvent, {
          action,
          guildId,
          payload,
          receivedAt: Date.now(),
        }),
      });
    }
    if (kind !== "message" || !isSnowflake(channelId)) return json({ error: "invalid_request" }, 400);
    try {
      return json(
        await ctx.runMutation(internal.discordIntake.recordMessage, {
          action,
          guildId,
          channelId,
          payload: payload as never,
        }),
      );
    } catch (error) {
      if (error instanceof ConvexError && (error.data as { code?: string } | null)?.code === "DISCORD_INTAKE_INVALID")
        return json({ error: "invalid_request" }, 400);
      throw error;
    }
  }),
});

http.route({
  path: "/discord-intake/selected-message",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const denied = discordIntakeGate(request);
    if (denied) return denied;
    try {
      const input = await readSelectedMessage(request);
      if (input instanceof Response) return input;
      const result = await ctx.runMutation(internal.discordPersonalIntake.captureSelectedMessage, input);
      const site = new URL(process.env.SITE_URL!);
      const path =
        result.kind === "link_required"
          ? "/api/discord/verify/start?returnTo=%2Faccount%2Fconnections"
          : result.kind === "draft"
            ? `/events/new?draft=${encodeURIComponent(result.draftId)}`
            : result.kind === "event"
              ? result.eventPath
              : null;
      return json({ ...result, ...(path ? { url: new URL(path, site.origin).toString() } : {}) });
    } catch {
      return json({ error: "invalid_request" }, 400);
    }
  }),
});

http.route({
  path: "/discord-intake/command",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const denied = discordIntakeGate(request);
    if (denied) return denied;
    const body = await readJson(request);
    const { command, guildId, channelId, invokerDiscordUserId, invokerHasManageGuild, options } = body ?? {};
    if (
      (command !== "connect" && command !== "disconnect" && command !== "status" && command !== "autocomplete") ||
      !isSnowflake(guildId) ||
      !isSnowflake(channelId) ||
      !isSnowflake(invokerDiscordUserId) ||
      typeof invokerHasManageGuild !== "boolean" ||
      typeof options !== "object" ||
      options === null
    ) {
      return json({ error: "invalid_request" }, 400);
    }
    return json(
      await ctx.runAction(internal.discordIntake.handleCommand, {
        command,
        guildId,
        channelId,
        invokerDiscordUserId,
        invokerHasManageGuild,
        options: options as never,
      }),
    );
  }),
});

http.route({
  path: "/discord-intake/heartbeat",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const denied = discordIntakeGate(request);
    if (denied) return denied;
    const body = await readJson(request);
    if (
      typeof body?.instanceId !== "string" ||
      !body.instanceId ||
      typeof body.at !== "number" ||
      !Number.isFinite(body.at)
    ) {
      return json({ error: "invalid_request" }, 400);
    }
    await ctx.runMutation(internal.discordIntake.recordHeartbeat, { instanceId: body.instanceId, at: body.at });
    return json({ ok: true });
  }),
});

// --- Google Calendar push notifications (event connectors plan 08) ---
// Imports live with the block so parallel route additions do not collide.
import { connectorsEnabled } from "./_eventConnectors";
import { googleCalendarEnabled, watchChannelToken } from "./_googleCalendar";

// Google retries a 5xx, so a disabled kind and every ignored message answer 200; only a bad token gets 401.
const googleCalendarNotify = httpAction(async (ctx, request) => {
  const ok = new Response(null, { status: 200 });
  if (!connectorsEnabled() || !googleCalendarEnabled()) return ok;
  const token = request.headers.get("x-goog-channel-token") ?? "";
  const channelId = request.headers.get("x-goog-channel-id") ?? "";
  const connectorId = token.split(".")[0];
  if (!connectorId || !safeEqual(token, await watchChannelToken(connectorId, channelId)))
    return new Response(null, { status: 401 });
  const connector = await ctx.runQuery(internal.googleCalendarConnector.notifyTarget, { connectorId });
  if (!connector) return new Response(null, { status: 401 });
  if (connector.state !== "active" || (connector.direction !== "import" && connector.direction !== "bidirectional"))
    return ok;
  if (channelId !== connector.target.watchChannelId || request.headers.get("x-goog-resource-state") === "sync")
    return ok;
  await ctx.runMutation(internal.googleCalendarConnector.enqueuePoll, { connectorId: connector._id });
  return ok;
});

http.route({ path: "/connectors/google/notify", method: "POST", handler: googleCalendarNotify });
// --- end Google Calendar push notifications ---

export default http;
