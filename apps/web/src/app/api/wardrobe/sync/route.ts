import { wardrobeRequest } from "@/lib/server/wardrobe-sync";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return wardrobeRequest(request);
}

export function PUT(request: Request) {
  return wardrobeRequest(request, true);
}
