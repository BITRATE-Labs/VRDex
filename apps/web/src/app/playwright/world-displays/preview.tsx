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
    id: "one" as Id<"worldDisplayConnections">, name: "Orbit", code: "CLUB1", display: "orbit-spawn", sharePostersOnPages: false, version: 1, unavailable: [],
    mirrorApproved: true, shareOnPages: true, lineups: true, assets: posters ? assets : [],
    prints: Array.from({ length: 13 }, (_, i) => posters ? assets[i]?.id ?? null : null),
  });
  return (
    <PageShell>
      <PageContainer max="7xl">
        <ClubWorkspaceView data={workspace} pathname="/account/communities/afterhours/integrations">
          <div className="grid min-w-0 grid-cols-1 gap-6 [overflow-wrap:anywhere]">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Integrations</h1>
            <WorldDisplays channels={[channel]} sampleEvents={[{ id: "example" as Id<"events">,
              title: "First Night", url: assets[2].url }]} onSave={async ({ channelId, expectedVersion, lineups, shareOnPages, sharePostersOnPages, prints }) => {
              if (channelId !== channel.id || channel.version !== expectedVersion) return { saved: false };
              if (channel.unavailable.length && prints.includes(assets[2].id)) throw new Error("Unavailable poster");
              const version = channel.version + 1;
              const selected = [...new Set(prints)].flatMap(id => id && !channel.assets.some(a => a.id === id)
                ? [{ id, title: id === "sample" ? "First Night" : "Upload", url: assets[2].url }] : []);
              setChannel({ ...channel, unavailable: [], assets: [...channel.assets, ...selected], prints, lineups, shareOnPages, sharePostersOnPages: !!sharePostersOnPages, version });
              return { saved: true, version };
            }} />
          </div>
        </ClubWorkspaceView>
        <Button className="self-start" onClick={() => setChannel(c => ({ ...c, version: c.version + 1 }))}>Remote edit</Button>
        <Button className="self-start" onClick={() => setChannel(c => ({
          ...c, unavailable: [2], assets: c.assets.filter(a => a.id !== c.prints[2]),
          prints: c.prints.map((id, index) => index === 2 ? null : id),
        }))}>Withdraw print</Button>
      </PageContainer>
    </PageShell>
  );
}
