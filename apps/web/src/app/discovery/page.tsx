import { DiscoveryLandingPage } from "../_components/discovery-public-page";
import { fetchDiscovery, fetchHomeActiveWorlds } from "@/convex/server";

export const dynamic = "force-dynamic";

export default async function DiscoveryPage({ searchParams }: { searchParams: Promise<{ fixture?: string }> }) {
  const [activeWorlds, discovery] = await Promise.all([
    fetchHomeActiveWorlds(),
    fetchDiscovery(),
  ]);
  const emptySchedule = process.env.NODE_ENV !== "production" && process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES === "true"
    && (await searchParams).fixture === "empty-schedule";

  return (
    <DiscoveryLandingPage
      activeWorldStatus={activeWorlds.kind}
      activeWorlds={emptySchedule ? [] : activeWorlds.worlds}
      data={emptySchedule ? { ...discovery.data, featured: [], eventSchedule: [], upcomingEvents: [] } : discovery.data}
      now={discovery.now}
      status={discovery.kind}
    />
  );
}
