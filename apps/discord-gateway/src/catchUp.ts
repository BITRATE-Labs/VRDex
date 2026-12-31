import type { ConnectorSummary } from "./connectorCache";
import { checkpointHistory, logFailure, toMessagePayload, type MessagePayload, type RelayableMessage } from "./relay";

export const HISTORY_PAGE_SIZE = 100;
// Bound each sweep so one busy channel cannot starve the rest.
const PAGES_PER_CHANNEL = 5;
// Discard a suspended fetch well before the six-hour delete markers can expire.
const MAX_PAGE_AGE_MS = 60 * 60_000;

type Recovery = {
  fetchConnectors: () => Promise<ConnectorSummary[]>;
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

/** Advance only when every human post on a page was accepted, including duplicates. */
async function catchUpChannel(row: ConnectorSummary, options: Recovery) {
  const { connectorId, guildId, channelId, readAfter } = row;
  if (!channelId) return 0;
  // A website connection can race a cached miss. Enable live edits and deletes
  // before reading a page that might contain the original message.
  options.invalidate?.({ guildId, channelId });
  // During a rolling deployment an older backend only supplies the last live message.
  let after = readAfter ?? row.lastMessageId;
  if (!after) return 0;
  const checkpoint = options.checkpoint ?? checkpointHistory;
  let relayed = 0;
  const send = async (payload: MessagePayload) => {
    await options.relay("message", "create", guildId, channelId, payload);
    relayed++;
  };
  try {
    for (let page = 0; page < PAGES_PER_CHANNEL; page++) {
      const expiresAt = Date.now() + MAX_PAGE_AGE_MS;
      const messages = await options.fetchMessagesAfter(channelId, after);
      const through = await relayPage(messages, after, expiresAt, send);
      if (!through) break;
      if (readAfter && !(await checkpoint(connectorId, after, through))) break;
      if (messages.length < HISTORY_PAGE_SIZE) break;
      after = through;
    }
  } catch (error) {
    logFailure("discord_gateway_catch_up_failed", error, { connectorId });
  }
  return relayed;
}

export async function catchUpMissedMessages(options: Recovery): Promise<number> {
  let relayed = 0;
  for (const row of await options.fetchConnectors()) {
    if (row.kind !== "discord_announcements" || row.state !== "active" || row.direction !== "import") continue;
    relayed += await catchUpChannel(row, options);
  }
  return relayed;
}

/** A reconnect can arrive while the periodic sweep is still reading the same page. */
export function createHistorySweep(options: Recovery) {
  let running: Promise<number> | undefined;
  return () => running ??= catchUpMissedMessages(options).finally(() => { running = undefined; });
}
