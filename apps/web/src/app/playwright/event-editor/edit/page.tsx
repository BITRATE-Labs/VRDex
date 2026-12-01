import { notFound } from "next/navigation";

import { EventEditorEditPreview, EventEditorRevocationPreview } from "../preview";

export const dynamic = "force-dynamic";

export default async function EventEditorEditFixturePage({
  searchParams,
}: {
  searchParams: Promise<{ fail?: string; flag?: string; past?: string; revokeAccess?: string; scope?: string; series?: string; state?: string }>;
}) {
  if (process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES !== "true") {
    notFound();
  }

  const { fail, flag, past, revokeAccess, scope, series, state } = await searchParams;
  if (revokeAccess === "1") return <EventEditorRevocationPreview />;
  return <EventEditorEditPreview ended={state === "ended"} fail={fail === "1"} flagOff={flag === "off"} past={past === "1"} scope={scope} series={series === "1"} />;
}
