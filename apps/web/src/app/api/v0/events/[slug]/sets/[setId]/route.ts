import { publicEventSetsResponse } from "@/lib/server/api-event-sets";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ slug: string; setId: string }> }) {
  return publicEventSetsResponse(request, await context.params);
}
