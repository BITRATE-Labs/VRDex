import { displayPosterHandlers } from "@/lib/server/world-displays/poster-session";

export async function GET(_request: Request, { params }: { params: Promise<{ posterId: string }> }) {
  return displayPosterHandlers().preview((await params).posterId);
}
