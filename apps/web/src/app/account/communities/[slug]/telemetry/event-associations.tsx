import { Button } from "@/components/ui/button";
import { Card, SectionHeading } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/field";
import type { Id } from "../../../../../../../../convex/_generated/dataModel";
import { type TelemetryDashboardData, formatNumber, formatTime } from "./telemetry-data";
import { type TelemetryState } from "./use-telemetry-dashboard";

export function EventAssociations({
  data,
  association,
}: {
  data: TelemetryDashboardData;
  association: TelemetryState["association"];
}) {
  const {
    communitySlug,
    associateEventInstance,
    reviewAssociationSuggestion,
    eventId,
    setEventId,
    sessionId,
    setSessionId,
    busy,
    fixtureData,
    perform,
  } = association;

  const suggested = data.associations.filter((association) => association.state === "suggested");

  function review(associationId: string, state: "confirmed" | "rejected") {
    return perform(
      () =>
        reviewAssociationSuggestion({
          communitySlug,
          associationId: associationId as Id<"eventInstanceAssociations">,
          state,
        }),
      state === "confirmed" ? "Suggestion confirmed." : "Suggestion rejected.",
    );
  }

  return (
    <Card padding="lg">
      <SectionHeading description="Confirm a session explicitly. Automated suggestions remain private until reviewed.">
        Event associations
      </SectionHeading>
      <form
        className="mt-6 grid gap-4 md:grid-cols-[1fr_1fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          if (!eventId || !sessionId) return;
          void perform(
            () =>
              associateEventInstance({
                communitySlug,
                eventId: eventId as Id<"events">,
                sessionId: sessionId as Id<"instanceSessions">,
              }),
            "Event association confirmed.",
          );
        }}
      >
        <Field>
          Event
          <Select onChange={(event) => setEventId(event.target.value)} required value={eventId}>
            <option value="">Select event</option>
            {data.events.map((item) => (
              <option key={item._id} value={item._id}>
                {item.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field>
          Instance session
          <Select onChange={(event) => setSessionId(event.target.value)} required value={sessionId}>
            <option value="">Select session</option>
            {data.sessions.map((session) => (
              <option key={session._id} value={session._id}>
                {session.vrchatWorldId} · {formatTime(session.openedAt)}
              </option>
            ))}
          </Select>
        </Field>
        <Button className="self-end" disabled={busy || Boolean(fixtureData)} type="submit">
          Confirm
        </Button>
      </form>
      {suggested.length > 0 ? (
        <div className="mt-7 grid gap-3">
          {suggested.map((association) => (
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"
              key={association._id}
            >
              <span className="text-sm">
                Suggested match · {formatNumber(association.confidence * 100)}% confidence
              </span>
              <div className="flex gap-2">
                <Button
                  disabled={busy || Boolean(fixtureData)}
                  onClick={() => review(association._id, "confirmed")}
                  size="sm"
                >
                  Confirm
                </Button>
                <Button
                  disabled={busy || Boolean(fixtureData)}
                  onClick={() => review(association._id, "rejected")}
                  size="sm"
                  variant="secondary"
                >
                  Reject
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
