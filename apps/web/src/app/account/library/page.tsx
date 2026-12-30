import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { LibraryPanel } from "./library-panel";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata = { title: "Wardrobe", robots: { index: false, follow: false } };

export default function ItemLibraryPage() {
  if (!process.env.NEXT_PUBLIC_CONVEX_URL) notFound();

  const previewEnd = Date.parse(process.env.VRDEX_LIBRARY_PREVIEW_EXPIRES ?? "");
  const date = Number.isFinite(previewEnd)
    ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(previewEnd)
    : null;

  return (
    <PageShell className="py-4 sm:py-7">
      <PageContainer max="6xl">
        {date && (
          <p className="text-xs text-muted sm:text-sm">
            Private preview · Export before {date} to keep your edits.
          </p>
        )}
        <LibraryPanel />
      </PageContainer>
    </PageShell>
  );
}
