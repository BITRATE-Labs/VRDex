import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, Eyebrow } from "@/components/ui/card";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/cn";

const pageLabels = { event: "Event page", profile: "Public profile", world: "World page" } as const;

const failedReads = {
  event: "Event read failed",
  profile: "Profile read failed",
  world: "World read failed",
} as const;

export function PublicBackendNotice({
  kind,
  page,
}: {
  kind: "missing-url" | "error";
  page: keyof typeof pageLabels;
}) {
  return (
    <PageShell className="py-10">
      <PageContainer max="3xl">
        <Card className="shadow-panel" padding="lg">
          <Eyebrow>{pageLabels[page]}</Eyebrow>
          <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em]">
            {kind === "missing-url" ? "Convex URL not configured" : failedReads[page]}
          </h1>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-muted">
            {kind === "missing-url"
              ? `Run the local backend bootstrap before loading public ${page} pages from this worktree.`
              : `Start the local Convex backend and reload this page once the ${page} query is reachable.`}
          </p>
          <Link className={cn(buttonVariants({ size: "lg", variant: "secondary" }), "mt-6")} href="/">
            Back to homepage
          </Link>
        </Card>
      </PageContainer>
    </PageShell>
  );
}
