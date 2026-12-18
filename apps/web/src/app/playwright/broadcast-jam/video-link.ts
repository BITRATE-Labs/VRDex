import {
  parseBroadcastInputUrl,
  broadcastInputKey,
  broadcastInputPublicUrl,
} from "../../../../../../convex/_broadcastInputUrl";

function youtubeLink(url: URL, parts: string[]) {
  const id =
    url.hostname === "youtu.be"
      ? parts[0]
      : parts[0] === "watch"
        ? url.searchParams.get("v")
        : ["live", "shorts", "embed"].includes(parts[0] ?? "")
          ? parts[1]
          : undefined;
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id))
    throw Error("Use a link to a specific YouTube video.");
  return {
    key: `youtube:${id}`,
    url: `https://www.youtube.com/watch?v=${id}`,
    provider: "YouTube",
    title: "YouTube video",
  };
}

function directVideoLink(url: URL) {
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw Error("Use an HTTPS video link without credentials.");
  const host = url.hostname;
  const parts = url.pathname.split("/").filter(Boolean);
  const youtube =
    host === "youtu.be" || ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host);
  if (youtube) return youtubeLink(url, parts);
  if (/\.(m3u8|mp4|webm|ts)$/i.test(url.pathname))
    return {
      key: url.href,
      url: url.href,
      provider: "Video link",
      title: parts.at(-1) ?? "Video link",
    };
  throw Error("Use a YouTube, Twitch, VRCDN or direct video link.");
}
// Prototype URL recognition only. This does not establish worker playback support.
export function previewVideoLink(value: string) {
  try {
    const input = parseBroadcastInputUrl(value.trim());
    return {
      key: broadcastInputKey(input),
      url: broadcastInputPublicUrl(input),
      provider:
        input.kind === "twitch" ? "Twitch" : input.kind === "vrcdn" ? "VRCDN" : "Video link",
      title:
        input.kind === "twitch"
          ? input.channel
          : input.kind === "vrcdn"
            ? input.streamId
            : new URL(input.url).hostname,
    };
  } catch {
    return directVideoLink(new URL(value.trim()));
  }
}
