export function retryAfterMs(response) {
  const value = response.headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : undefined;
}

export function joinPolicy(value) {
  if (value === "open") return "free";
  if (value === "request") return "request";
  if (value === "invite" || value === "closed") return "invite";
  return "unknown";
}

export function groupVisibility(value) {
  if (value === "private") return "private";
  if (value === "default") return "public";
  return "unknown";
}

export async function boundedProviderJson(body, maxResponseBytes, allowEmptyResponse, errorMessage) {
  const reader = body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxResponseBytes) throw new Error(errorMessage);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (allowEmptyResponse && length === 0) return null;
  return JSON.parse(new TextDecoder().decode(bytes));
}
