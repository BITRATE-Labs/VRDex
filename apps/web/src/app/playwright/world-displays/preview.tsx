"use client";

import { useState, type ComponentProps } from "react";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import { ClubWorkspaceView, type WorkspaceData } from "@/app/account/communities/[slug]/club-workspace";
import { WorldDisplays } from "@/app/account/communities/[slug]/world-displays";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { Button } from "@/components/ui/button";

const workspace: WorkspaceData = {
  community: { _id: "example" as Id<"profiles">, slug: "afterhours", displayName: "Afterhours" },
  actor: { kind: "owner", roleIds: [], permissions: [] },
  roles: [], assignments: [], hasMoreAssignments: false, actionLog: [], visibility: null,
  integration: null, connectionState: "active", eventConnectorsEnabled: false,
  worldDisplaysEnabled: true, readableCategories: [],
};
type Channel = ComponentProps<typeof WorldDisplays>["channels"][number];
const assets = ["Luma", "Solaris", "Velvet Circuit"].map((title, i) => ({
  id: String(i + 1) as Id<"eventPosterArtwork">, title,
  url: "/seed/fixture-avatar-" + title.toLowerCase().replace(" ", "-") + ".svg",
}));

export function DisplayFixture({ posters }: { posters: boolean }) {
  const [channel, setChannel] = useState<Channel>({
    id: "one" as Id<"worldDisplayConnections">, name: "Orbit", code: "CLUB1", version: 1,
    mirrorApproved: true, shareOnPages: true, lineups: true, assets: posters ? assets : [],
    prints: Array.from({ length: 13 }, (_, i) => posters ? assets[i]?.id ?? null : null),
  });
  return (
    <PageShell>
      <PageContainer max="7xl">
        <ClubWorkspaceView data={workspace} pathname="/account/communities/afterhours/integrations">
          <div className="grid min-w-0 grid-cols-1 gap-6 [overflow-wrap:anywhere]">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Integrations</h1>
            <WorldDisplays channels={[channel]} onSave={async ({ channelId, expectedVersion, lineups, shareOnPages, prints }) => {
              if (channelId !== channel.id || channel.version !== expectedVersion) return { saved: false };
              const version = channel.version + 1;
              setChannel({ ...channel, prints, lineups, shareOnPages, version });
              return { saved: true, version };
            }} />
          </div>
        </ClubWorkspaceView>
        <Button className="self-start" onClick={() => setChannel(c => ({ ...c, version: c.version + 1 }))}>Remote edit</Button>
      </PageContainer>
    </PageShell>
  );
}
