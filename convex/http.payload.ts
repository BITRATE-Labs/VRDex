import type { ActionCtx } from "./_generated/server";
export type CollectorBody = Record<string, unknown> & { operation: string; workerId: string };
export type CollectorRequest = {
  ctx: ActionCtx;
  body: CollectorBody;
  collectorAccountId: string;
  presentedHash: string;
  now: number;
};
export function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
export const readJson = (request: Request) =>
  request.json().catch(() => null) as Promise<Record<string, unknown> | null>;
export async function readSelectedMessage(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return json({ error: "invalid_request" }, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 64_000) {
      await reader.cancel();
      return json({ error: "invalid_request" }, 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
