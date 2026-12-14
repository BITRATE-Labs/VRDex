import { api } from "@convex-generated-api";
import { rejectBearerTokenQuery, rejectInvalidOrRateLimitedPublicApiRequest } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";
import { pilot, sandboxHost } from "@/lib/server/orbit/schedule";
import { displayResponse, unavailable } from "@/lib/server/orbit/display";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ file: string }> };

export async function GET(request: Request, context: Context) {
  if (process.env.VERCEL_ENV !== "preview" || request.headers.get("host") !== sandboxHost) return unavailable(404);
  const { file } = await context.params;
  if (!["display.json", "featured-01.png", "featured-02.png"].includes(file)) return unavailable(404);
  const invalid = rejectBearerTokenQuery(request);
  if (invalid) return invalid;
  if (new URL(request.url).search || request.headers.has("authorization")) return unavailable(404);

  const limited = await rejectInvalidOrRateLimitedPublicApiRequest(request);
  if (limited) return limited;
  try {
    // Same public lookup as /api/v0/events/[slug]. This action has no editor
    // session and does not fetch artwork or follow caller-supplied URLs.
    const value = await convexHttpClient().query(api.events.getPublicBySlug, { slug: pilot.slug });
    return displayResponse(request, file, value, Date.now());
  } catch {
    // A failed read is different from a confirmed empty wall.
    return unavailable(503);
  }
}

export const HEAD = GET;
