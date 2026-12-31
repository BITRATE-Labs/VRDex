import assert from "node:assert/strict";
import { candidate, type T } from "./_discordIntakeRunFixture";

const LINK = "https://bucket.example/profile-assets/quarantine/x?X-Amz-Signature=sig";
export const DISPLAY = Buffer.from([1, 2, 3, 250, 251, 252, 7]);
export type Requests = { bridge: Array<Record<string, unknown>>; model: Array<{ input: Array<{ content: Array<{ type: string; image_url?: string; detail?: string }> }> }> };
/** Substitute only the external poster bridge, signed URL and extraction response. */
export const routedFetch = (
  t: T,
  requests: Requests,
  routes: { store?: () => Response; read?: () => Response; link?: () => Response; answer?: ReturnType<typeof candidate> } = {},
): typeof fetch => async (url, init) => {
  const href = String(url);
  if (href === LINK) {
    assert.equal(init?.redirect, "error");
    return routes.link?.() ?? new Response(DISPLAY);
  }
  if (href === "https://api.openai.com/v1/responses") {
    requests.model.push(JSON.parse(String(init?.body)));
    const text = JSON.stringify(routes.answer ?? candidate({ kind: "not_event", reason: "" }));
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 1, output_tokens: 1 } });
  }
  assert.equal(href, "https://vrdex.test/api/internal/discord-intake/poster");
  assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${"p".repeat(40)}`);
  const body = JSON.parse(String(init?.body));
  requests.bridge.push(body);
  if (body.op === "read") return routes.read?.() ?? Response.json({ url: LINK, mimeType: "image/webp" });
  if (routes.store) return routes.store();
  const now = Date.now();
  // The ready source the web bridge leaves behind after its upload and freeze.
  const posterAssetId = await t.run(async ({ db }) => {
    const owner = { actorUserId: body.actorUserId, draftId: body.draftId, expiresAt: now + 86_400_000 };
    const sourceId = await db.insert("eventPosterSources", {
      ...owner, purpose: "event_poster", contentType: body.contentType, byteLength: body.byteLength,
      sha256: "a".repeat(64), reservedBytes: body.byteLength, state: "ready", uploadedAt: now,
      lastActivityAt: now, uploadExpiresAt: now,
    });
    const artworkAssetId = await db.insert("eventPosterArtwork", { ...owner, sourceId, state: "ready", createdAt: now });
    await db.patch(body.draftId, { artworkAssetId });
    return sourceId;
  });
  return Response.json({ posterAssetId });
};
