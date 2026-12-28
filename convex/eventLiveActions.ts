import { type Infer, v } from "convex/values";
import type { twitchTokenValidator } from "./eventLive";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { probeVrcdnLiveState } from "./_vrcdnLiveProbe";
import { requestTwitchStreams, requestTwitchToken } from "./_twitchLiveProbe";
import { connectorKey, decryptSecret, encryptSecret } from "./_connectorCrypto";
import type { LiveSource } from "./_eventLive";

type TwitchState = { twitchRetryAt: number | undefined; twitchToken: Infer<typeof twitchTokenValidator> | undefined };
type Observation = { source: LiveSource; status: "live" | "offline" | "unavailable"; observedAt: number };
async function twitchAccess(state: TwitchState, clientId: string, secret: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${clientId}\0${secret}`)),
  );
  const fingerprint = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  let token: string | null = null;
  if (state.twitchToken?.fingerprint === fingerprint && state.twitchToken.expiresAt > Date.now() + 60_000) {
    try {
      token = await decryptSecret(state.twitchToken.cipher);
    } catch {
      state.twitchToken = undefined;
    }
  }
  if (!token) {
    await connectorKey("encrypt");
    const issued = await requestTwitchToken(clientId, secret);
    if (issued) {
      token = issued.accessToken;
      state.twitchToken = { cipher: await encryptSecret(token), expiresAt: issued.expiresAt, fingerprint };
    }
  }
  return token;
}
async function fetchLiveStreams(sources: LiveSource[], state: TwitchState) {
  const states = new Set<string>();
  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  const secret = process.env.TWITCH_CLIENT_SECRET?.trim();
  try {
    const { twitchRetryAt } = state;
    if (clientId && secret && (twitchRetryAt === undefined || twitchRetryAt <= Date.now())) {
      const token = await twitchAccess(state, clientId, secret);
      if (token) {
        const result = await requestTwitchStreams(
          sources.map((source) => source.identity),
          clientId,
          token,
        );
        state.twitchRetryAt = result.retryAt ?? 0;
        if (result.unauthorized) state.twitchToken = undefined;
        for (const stream of result.streams) states.add(stream.user_login);
      }
    }
  } catch {
    /* Transient failures neither establish offline status nor discard a valid cached token. */
  }
  return states;
}
async function probeTwitch(sources: LiveSource[], state: TwitchState, observations: Observation[]) {
  const twitch = sources.filter((source) => source.provider === "twitch");
  if (!twitch.length) return;
  const states = await fetchLiveStreams(twitch, state);
  for (const source of twitch)
    observations.push({ source, status: states.has(source.identity) ? "live" : "unavailable", observedAt: Date.now() });
}
async function probeVrcdn(sources: LiveSource[], observations: Observation[]) {
  const pending = sources.filter((source) => source.provider === "vrcdn");
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, async () => {
      for (let source = pending.shift(); source; source = pending.shift()) {
        try {
          const result = await probeVrcdnLiveState(source.identity, { signal: AbortSignal.timeout(5000) });
          observations.push({ source, status: result.state, observedAt: result.observedAt });
        } catch {
          observations.push({ source, status: "unavailable", observedAt: Date.now() });
        }
      }
    }),
  );
}

export const refresh = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (process.env.EVENT_LIVE_ENABLED !== "true") return null;
    const startedAt = Date.now();
    const claim = await ctx.runMutation(internal.eventLive.claimRefresh, {});
    if (!claim) return null;
    const phases = await Promise.allSettled([
      ctx.runQuery(internal.eventLive.refreshCandidates, {
        phase: "starts",
        cursor: claim.startsCursor,
        anchorAt: claim.startsAt,
      }),
      ctx.runQuery(internal.eventLive.refreshCandidates, {
        phase: "ends",
        cursor: claim.endsCursor,
        anchorAt: claim.endsAt,
      }),
      ctx.runQuery(internal.eventLive.refreshRemembered, {}),
    ]);
    const [startsResult, endsResult, rememberedResult] = phases;
    const starts =
      startsResult.status === "fulfilled"
        ? startsResult.value
        : { candidates: [], events: [], cursor: claim.startsCursor };
    const ends =
      endsResult.status === "fulfilled" ? endsResult.value : { candidates: [], events: [], cursor: claim.endsCursor };
    const remembered =
      rememberedResult.status === "fulfilled" ? rememberedResult.value : { candidates: [], events: [], visited: [] };
    const page = await ctx.runQuery(internal.eventLive.selectSources, {
      candidates: [...starts.candidates, ...ends.candidates, ...remembered.candidates],
    });
    const observations: Observation[] = [];
    const state: TwitchState = { twitchRetryAt: claim.twitchRetryAt, twitchToken: claim.twitchToken };
    await probeTwitch(page.sources, state, observations);
    await probeVrcdn(page.sources, observations);
    const { twitchRetryAt, twitchToken } = state;
    await ctx.runMutation(internal.eventLive.finishRefresh, {
      token: claim.token,
      candidates: page.candidates,
      observations,
      events: [...starts.events, ...ends.events, ...remembered.events],
      visited: remembered.visited,
      startsCursor: starts.cursor,
      endsCursor: ends.cursor,
      ...(twitchRetryAt === undefined ? {} : { twitchRetryAt }),
      twitchToken: twitchToken ?? null,
    });
    console.info(
      JSON.stringify({
        event: "event_live_refresh",
        failedPhases: phases.filter((phase) => phase.status === "rejected").length,
        sources: page.sources.length,
        live: observations.filter((o) => o.status === "live").length,
        offline: observations.filter((o) => o.status === "offline").length,
        unavailable: observations.filter((o) => o.status === "unavailable").length,
        durationMs: Date.now() - startedAt,
      }),
    );
    return null;
  },
});
