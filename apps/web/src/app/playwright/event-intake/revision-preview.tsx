"use client";

import { useEffect, useState } from "react";
import { ConvexProviderWithAuth } from "convex/react";
import { EventIntakeForm } from "../../events/event-intake-form";
import { SupportRequestForm } from "../../support/support-request-form";
import { EventContributionControls } from "../../events/event-contribution-controls";
import { revisionFixture } from "./revision-fixture";

const fetchAccessToken = async () => "fixture-token";
const useFixtureAuth = () => ({
  isLoading: false,
  isAuthenticated:
    typeof sessionStorage === "undefined" || sessionStorage.getItem("fixture-personal-signed-out") !== "true",
  fetchAccessToken,
});

export function EventIntakeRevisionPreview({
  correction,
  sourceMode,
  staff = false,
  held,
  initialCommunitySlug,
}: {
  correction: boolean;
  sourceMode?: string;
  staff?: boolean;
  held?: string;
  initialCommunitySlug?: string;
}) {
  const [fixture] = useState(() => revisionFixture(correction, sourceMode, staff, held));
  useEffect(() => {
    if (!sourceMode && !held) return;
    const original = window.fetch;
    window.fetch = (input, init) =>
      ["/api/event-intake", `${location.origin}/fixture-upload`].includes(String(input))
        ? fixture.transport(input, init)
        : original(input, init);
    return () => {
      window.fetch = original;
    };
  }, [fixture, sourceMode, held]);
  const [refreshed, setRefreshed] = useState(false);
  return (
    <ConvexProviderWithAuth client={fixture.client} useAuth={useFixtureAuth}>
      <main className="mx-auto w-full max-w-6xl p-5">
        {!sourceMode ? (
          <button
            onClick={() => {
              fixture.refresh({ venueLabel: "New venue" });
              setRefreshed(true);
            }}
          >
            Update elsewhere
          </button>
        ) : null}
        {refreshed ? <output>Query refreshed</output> : null}
        {sourceMode === "support" ? (
          <SupportRequestForm />
        ) : correction ? (
          <EventContributionControls eventId="fixture-event" />
        ) : (
          <EventIntakeForm
            heading={sourceMode ? <h1 className="text-3xl font-semibold">Add event</h1> : undefined}
            draftId={initialCommunitySlug ? undefined : "fixture-draft"}
            initialCommunitySlug={initialCommunitySlug}
          />
        )}
      </main>
    </ConvexProviderWithAuth>
  );
}
