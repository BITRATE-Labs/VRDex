import { BackendNoticeCard } from "./backend-notice-card";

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
    <BackendNoticeCard
      eyebrow={pageLabels[page]}
      title={kind === "missing-url" ? "Convex URL not configured" : failedReads[page]}
    >
      {kind === "missing-url"
        ? `Run the local backend bootstrap before loading public ${page} pages from this worktree.`
        : `Start the local Convex backend and reload this page once the ${page} query is reachable.`}
    </BackendNoticeCard>
  );
}
