import { useEffect, type RefObject } from "react";
import type { useRouter } from "next/navigation";
import { resolveEventTimezoneDefault } from "@/lib/event-timezone-default";

type DefaultTimezoneOptions = {
  savedPreference?: string | null;
  existingEvent?: object;
  newDraft?: boolean;
  form: RefObject<HTMLFormElement | null>;
  editingTimezoneAuthored: RefObject<boolean>;
  timezoneAuthored: RefObject<boolean>;
  initializedRef?: RefObject<boolean>;
  setEditingTimezone: (zone: string) => void;
  applyDefault: (zone: string) => void;
};

// Resolve the browser default after hydration. Both forms protect authored
// values and pending wall-clock edits, but own different persisted snapshots.
export function useEventTimezoneDefaults({
  savedPreference,
  existingEvent,
  newDraft,
  form,
  editingTimezoneAuthored,
  timezoneAuthored,
  initializedRef,
  setEditingTimezone,
  applyDefault,
}: DefaultTimezoneOptions) {
  useEffect(() => {
    const creating = newDraft ?? !existingEvent;
    if (
      (!initializedRef || initializedRef.current) &&
      (editingTimezoneAuthored.current || (creating && timezoneAuthored.current))
    )
      return;
    if (form.current?.querySelector('[data-time-pending="true"]')) return;
    if (initializedRef) initializedRef.current = true;
    const zone = resolveEventTimezoneDefault({
      savedPreference,
      browserTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    setEditingTimezone(zone);
    if (!timezoneAuthored.current) applyDefault(zone);
  }, [
    savedPreference,
    existingEvent,
    newDraft,
    form,
    editingTimezoneAuthored,
    timezoneAuthored,
    initializedRef,
    setEditingTimezone,
    applyDefault,
  ]);
}

type Destination = string | { kind: "saved" } | { kind: "published"; eventPath: string };

// Run the leave guard after the saved snapshot has committed. Consume the
// completion even if navigation is declined, so an unrelated render cannot retry it.
export function useEventSubmissionNavigation({
  completion,
  consume,
  router,
  requestLeave,
  onDone,
}: {
  completion: Destination | undefined;
  consume: (value: undefined) => void;
  router: ReturnType<typeof useRouter>;
  requestLeave: (navigate: () => void) => boolean;
  onDone?: () => void;
}) {
  useEffect(() => {
    if (!completion) return;
    consume(undefined);
    if (typeof completion === "string") {
      requestLeave(() => router.replace(completion));
    } else if (completion.kind === "published") {
      requestLeave(() => router.replace(completion.eventPath));
    } else if (onDone) {
      requestLeave(() => onDone());
    }
  }, [completion, consume, requestLeave, router, onDone]);
}
