"use client";

import { useConvexAuth, useQuery } from "convex/react";
import { ChevronRight, UsersRound } from "lucide-react";
import Link from "next/link";
import { api } from "@convex-generated-api";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { protectedRouteSignInPath } from "@/lib/protected-route-redirect";
import { ClubErrorBoundary } from "./[slug]/club-workspace";

function ConnectedClubDirectory() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const owned = useQuery(api.profilePrivacy.listOwnedPrivacyProfilesForAccount, isAuthenticated ? {} : "skip");
  const staffed = useQuery(api.clubStaff.listStaffWorkspaces, isAuthenticated ? {} : "skip");

  if (isLoading) return <p role="status" className="text-sm text-muted">Loading clubs…</p>;
  if (!isAuthenticated) {
    return <Link className={buttonVariants()} href={protectedRouteSignInPath("/account/communities")}>Sign in</Link>;
  }
  if (owned === undefined || staffed === undefined) return <p role="status" className="text-sm text-muted">Loading clubs…</p>;

  const clubs = new Map(staffed.workspaces.map(club => [club.slug, { ...club, role: "Staff" }]));
  for (const club of owned ?? []) {
    if (club.profileType === "community") clubs.set(club.slug, { slug: club.slug, displayName: club.displayName, role: "Owner" });
  }
  const sorted = [...clubs.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));

  return <div className="grid gap-4" data-ph-no-capture>
    {sorted.length > 0 ? (
      <Card padding="none">
        <ul aria-label="My clubs" className="divide-y divide-border">
          {sorted.map(club => (
            <li key={club.slug}>
              <Link
                className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-surface-strong focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus sm:px-5"
                href={`/account/communities/${encodeURIComponent(club.slug)}`}
              >
                <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-control bg-surface-strong text-muted">
                  <UsersRound className="size-4" />
                </span>
                <span className="min-w-0 flex-1 break-words font-semibold">{club.displayName}</span>
                <span className="text-sm text-muted">{club.role}</span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    ) : !staffed.hasMore ? <Notice>No clubs</Notice> : null}
    {staffed.hasMore ? <Notice>Some staff clubs are not shown here.</Notice> : null}
  </div>;
}

export function ClubDirectory() {
  if (!process.env.NEXT_PUBLIC_CONVEX_URL) {
    return <Link className={buttonVariants()} href={protectedRouteSignInPath("/account/communities")}>Sign in</Link>;
  }

  return (
    <ClubErrorBoundary>
      <ConnectedClubDirectory />
    </ClubErrorBoundary>
  );
}
