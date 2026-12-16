import { readDisplay, type DisplayRequest } from "@/lib/server/world-displays/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request, context: DisplayRequest) {
  return readDisplay(request, context, false);
}

export const HEAD = GET;
