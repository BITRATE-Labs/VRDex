import { DiscoveryLandingPage } from "../_components/discovery-public-page";
import { fetchDiscovery, fetchHomeActiveWorlds } from "@/convex/server";

export const dynamic = "force-dynamic";

export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<{ fixture?: string }> }) {
  const [activeWorlds, discovery] = await Promise.all([
    fetchHomeActiveWorlds(),
    fetchDiscovery(),
  ]);
  const fixture = process.env.NODE_ENV !== "production" && process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES === "true"
    ? (await searchParams).fixture : null;
  const empty = fixture === "empty-schedule";
  const { data } = discovery;
  const schedule = fixture === "no-credits"
    ? data.eventSchedule.map(row => ({ ...row, discoveryProfileIds: undefined }))
    : data.eventSchedule;

  return (
    <DiscoveryLandingPage
      activeWorldStatus={activeWorlds.kind}
      activeWorlds={empty ? [] : activeWorlds.worlds}
      data={empty ? { ...data, featured: [], eventSchedule: [], upcomingEvents: [] } : { ...data, eventSchedule: schedule }}
      now={discovery.now}
      status={discovery.kind}
    />
  );
}
