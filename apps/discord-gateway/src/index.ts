import { randomUUID } from "node:crypto";

import { Client, Events, GatewayIntentBits, Partials, type GatewayDispatchPayload, type Interaction } from "discord.js";

import { createHistorySweep, HISTORY_PAGE_SIZE, RECOVERY_INTERVAL_MS } from "./catchUp";
import { handleVrdexInteraction } from "./commands";
import { handlePersonalIntake, personalEventCommand } from "./personalIntake";
import { createConnectorCache } from "./connectorCache";
import { routeMediaInteraction, type DiscordMediaInteractionRoute } from "./mediaControlRouting";
import { fetchConnectors, logFailure, logRejections, relay, relayBulkDelete, relayConnected, relayDelete, sendHeartbeat, toMessagePayload } from "./relay";
import { relayScheduledEventPacket } from "./scheduledEvents";

const HEARTBEAT_INTERVAL_MS = 60_000;

const token = process.env.DISCORD_BOT_TOKEN;

if (token === undefined || token.length === 0) {
  throw new Error("DISCORD_BOT_TOKEN is required to start the VRDex Discord Gateway service.");
}

for (const name of ["CONVEX_SITE_URL", "DISCORD_INTAKE_SECRET"]) {
  if (!process.env[name]) {
    throw new Error(`${name} is required to start the VRDex Discord Gateway service.`);
  }
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildScheduledEvents],
  partials: [Partials.Message],
});
const connectors = createConnectorCache({ fetchConnectors });

const sweep = createHistorySweep({
  fetchConnectors, fetchMessagesAfter, relay, invalidate: connectors.invalidate,
  cachedLastMessageId(channelId) {
    const channel = client.channels.cache.get(channelId);
    return channel?.isTextBased() && !channel.partial ? channel.lastMessageId : undefined;
  },
});
function recoverPosts(reason?: "reconnect") {
  if (!client.isReady()) return;
  void sweep(reason)
    .then(relayed => {
      if (relayed) console.log(JSON.stringify({ event: "discord_gateway_catch_up_complete", relayed }));
    })
    .catch((error: unknown) => logFailure("discord_gateway_catch_up_failed", error));
}
client.on(Events.ClientReady, (readyClient) => {
  console.log(JSON.stringify({ event: "discord_gateway_ready", userId: readyClient.user.id }));
  recoverPosts("reconnect");
});
client.on(Events.ShardResume, () => recoverPosts("reconnect"));

client.on(Events.MessageCreate, message => relayConnected(connectors.get, "create", message, () => toMessagePayload(message)));
client.on(Events.MessageUpdate, (_previous, message) =>
  relayConnected(connectors.get, "update", message, async () => toMessagePayload(message.partial ? await message.fetch() : message)));
client.on(Events.MessageDelete, message => relayDelete(connectors.get, message));
client.on(Events.MessageBulkDelete, messages => relayBulkDelete(connectors.get, messages.values()));
client.on(Events.Raw, logRejections("discord_gateway_scheduled_event_failed", async (packet: GatewayDispatchPayload) => {
  await relayScheduledEventPacket(packet, { botUserId: client.user?.id ?? null, getConnectors: connectors.get, relay });
}));
client.on(Events.Error, error => logFailure("discord_gateway_client_error", error));

client.on(Events.InteractionCreate, logRejections("discord_gateway_interaction_failed", async (interaction: Interaction) => {
  if (interaction.isMessageContextMenuCommand() && interaction.commandName === personalEventCommand.name) {
    await handlePersonalIntake(interaction);
    return;
  }
  if ((interaction.isChatInputCommand() || interaction.isAutocomplete()) && interaction.commandName === "vrdex") {
    await handleVrdexInteraction(interaction);
    if (interaction.isChatInputCommand() && interaction.guildId && interaction.channelId) {
      connectors.invalidate({ guildId: interaction.guildId, channelId: interaction.channelId });
    }
    return;
  }

  const route = routeDiscordInteraction(interaction);

  await acknowledgeInteraction(interaction, route);
}));

await client.login(token);

const instanceId = randomUUID();
const beat = () => sendHeartbeat(client, instanceId);
void beat();
setInterval(beat, HEARTBEAT_INTERVAL_MS);
setInterval(recoverPosts, RECOVERY_INTERVAL_MS);

async function fetchMessagesAfter(channelId: string, afterId: string) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased()) throw new Error("Connected channel is not text based.");
  return [...(await channel.messages.fetch({ after: afterId, limit: HISTORY_PAGE_SIZE, cache: false })).values()];
}

function routeDiscordInteraction(interaction: Interaction): DiscordMediaInteractionRoute {
  if (interaction.isButton()) {
    return routeMediaInteraction({ kind: "button", customId: interaction.customId });
  }

  if (interaction.isStringSelectMenu()) {
    const selectedSourceKey = interaction.values[0];

    return routeMediaInteraction({
      kind: "select",
      customId: interaction.customId,
      ...(selectedSourceKey === undefined ? {} : { targetSourceKey: selectedSourceKey }),
    });
  }

  if (interaction.isModalSubmit()) {
    return routeMediaInteraction({ kind: "modal", customId: interaction.customId });
  }

  if (interaction.isChatInputCommand()) {
    return routeMediaInteraction({ kind: "slash" });
  }

  return routeMediaInteraction({ kind: "slash", customId: "unknown" });
}

async function acknowledgeInteraction(interaction: Interaction, route: DiscordMediaInteractionRoute): Promise<void> {
  if (!interaction.isRepliable()) {
    return;
  }

  if (route.ack === "defer_message_update" && interaction.isMessageComponent()) {
    await interaction.deferUpdate();
    return;
  }

  if (route.ack === "defer_ephemeral_reply") {
    await interaction.deferReply({ ephemeral: true });
    return;
  }

  await interaction.reply({
    ephemeral: true,
    content: route.reason ?? "VRDex media control request was not routed.",
  });
}
