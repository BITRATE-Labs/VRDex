import type { ConnectorSummary } from "./connectorCache";
import { checkpointHistory, logFailure, toMessagePayload, type MessagePayload, type RelayableMessage } from "./relay";

export const HISTORY_PAGE_SIZE = 100;
export const RECOVERY_INTERVAL_MS = 120_000;
// A cached channel can miss a gateway event. Always check Discord again within 20 minutes.
const IDLE_RECHECK_MS = 20 * 60_000;
// Bound each sweep so one busy channel cannot starve the rest.
const PAGES_PER_CHANNEL = 5;
// Discard a suspended fetch well before the six-hour delete markers can expire.
const MAX_PAGE_AGE_MS = 60 * 60_000;

type Recovery = {
  fetchConnectors: () => Promise<ConnectorSummary[]>;
  cachedLastMessageId?: (channelId: string) => string | null | undefined;
  invalidate?: (target: { guildId: string; channelId: string }) => void;
  fetchMessagesAfter: (channelId: string, afterId: string) => Promise<RelayableMessage[]>;
  relay: typeof import("./relay").relay;
  checkpoint?: typeof checkpointHistory;
};

/** Only a complete, fresh page supplies a cursor, even when it contains no human posts. */
async function relayPage(
  messages: RelayableMessage[],
  after: string,
  expiresAt: number,
  send: (payload: MessagePayload) => Promise<void>,
) {
  messages.sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
  const through = messages.at(-1)?.id;
  if (!through || BigInt(through) <= BigInt(after)) return;
  for (const message of messages) {
    if (Date.now() >= expiresAt) return;
    if (BigInt(message.id) <= BigInt(after)) continue;
    const payload = toMessagePayload(message);
    if (payload) await send(payload);
  }
  if (Date.now() < expiresAt) return through;
}

type CheckedChannel = { channelId: string; through: string; recheckAt: number };

// Only a successful end-of-history read can suppress a later request. A missing
// cache entry is unknown, while null is Discord's explicit empty channel.
function stillQuiet(row: ConnectorSummary, checked: CheckedChannel | undefined, options: Recovery) {
  if (!checked || row.channelId !== checked.channelId || row.readAfter !== checked.through) return false;
  if (Date.now() >= checked.recheckAt) return false;
  const latest = options.cachedLastMessageId?.(checked.channelId);
  if (latest === null) return true;
  return latest !== undefined && /^\d+$/.test(latest) && BigInt(latest) <= BigInt(checked.through);
}

/** Return a confirmed cursor only at the end of history, never on failure or page-budget exhaustion. */
async function readHistory(
  options: Recovery,
  connectorId: string,
  channelId: string,
  after: string,
  send: (payload: MessagePayload) => Promise<void>,
) {
  const checkpoint = options.checkpoint ?? checkpointHistory;
  for (let page = 0; page < PAGES_PER_CHANNEL; page++) {
    const expiresAt = Date.now() + MAX_PAGE_AGE_MS;
    const messages = await options.fetchMessagesAfter(channelId, after);
    if (Date.now() >= expiresAt) return;
    if (!messages.length) return after;
    const through = await relayPage(messages, after, expiresAt, send);
    if (!through || !(await checkpoint(connectorId, after, through))) return;
    if (messages.length < HISTORY_PAGE_SIZE) return through;
    after = through;
  }
}

async function catchUpChannel(row: ConnectorSummary, options: Recovery, checked: Map<string, CheckedChannel>) {
  const { connectorId, guildId, channelId, readAfter } = row;
  if (stillQuiet(row, checked.get(connectorId), options)) return 0;
  checked.delete(connectorId);
  if (!channelId) return 0;
  // A website connection can race a cached miss. Enable live edits and deletes
  // before reading a page that might contain the original message.
  options.invalidate?.({ guildId, channelId });
  // A last live message cannot checkpoint pages of ignored or duplicate posts.
  if (!readAfter) return 0;
  let relayed = 0;
  const send = async (payload: MessagePayload) => {
    await options.relay("message", "create", guildId, channelId, payload);
    relayed++;
  };
  try {
    const recheckAt = Date.now() + IDLE_RECHECK_MS;
    const through = await readHistory(options, connectorId, channelId, readAfter, send);
    if (through) checked.set(connectorId, { channelId, through, recheckAt });
  } catch (error) {
    logFailure("discord_gateway_catch_up_failed", error, { connectorId });
  }
  return relayed;
}

export async function catchUpMissedMessages(options: Recovery, checked = new Map<string, CheckedChannel>()): Promise<number> {
  let relayed = 0;
  const active = new Set<string>();
  for (const row of await options.fetchConnectors()) {
    if (row.kind !== "discord_announcements" || row.state !== "active" || row.direction !== "import") continue;
    active.add(row.connectorId);
    relayed += await catchUpChannel(row, options, checked);
  }
  for (const id of checked.keys()) if (!active.has(id)) checked.delete(id);
  return relayed;
}

/** Coalesce periodic ticks, but never lose a reconnect during an in-flight read. */
export function createHistorySweep(options: Recovery) {
  const checked = new Map<string, CheckedChannel>();
  let running: Promise<number> | undefined;
  let reconnect = false;
  async function run() {
    let relayed = 0;
    do {
      if (reconnect) checked.clear();
      reconnect = false;
      relayed += await catchUpMissedMessages(options, checked);
    } while (reconnect);
    return relayed;
  }
  return (reason?: "reconnect") => {
    if (reason === "reconnect") reconnect = true;
    if (running) return running;
    const slow = setTimeout(() => console.warn(JSON.stringify({ event: "discord_gateway_catch_up_slow" })), RECOVERY_INTERVAL_MS);
    running = run().finally(() => {
      clearTimeout(slow);
      running = undefined;
    });
    return running;
  };
}
