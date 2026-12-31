/** Shared by the standalone gateway and Convex. Keep this module free of runtime dependencies. */
export const discordCommandReplies = {
  connected: (channel: string, community: string, mode: "hold" | "autopublish") =>
    `Connected #${channel} to ${community}. ${mode === "hold" ? "Hold for review" : "Publish automatically"}.`,
  disconnected: (channel: string) => `Disconnected #${channel}.`,
  notLinked: (siteUrl: string) => `Link your Discord account on VRDex first: ${new URL("/account/connections", siteUrl)}`,
  noPermission: "You need to manage integrations for that community.",
  pausedSuffix: " Paused.",
  off: (channel: string, community: string) => `#${channel} · ${community} · Off`,
  channelUnavailable: "Channel unavailable",
  tryAgain: "Try again.",
  notConnected: "Not connected.",
} as const;
