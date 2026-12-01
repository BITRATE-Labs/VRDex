"use client";

import { useMutation } from "convex/react";
import { useState } from "react";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import type { EventIdentityOption } from "@/lib/event-editor-identity";
import { EventIdentityPicker } from "./event-identity-picker";

export function LinkExistingSlotPerformer({ currentSlug, slotKey, label }: { currentSlug: string; slotKey: string; label: string }) {
  const [person, setPerson] = useState<EventIdentityOption | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const link = useMutation(api.events.linkExistingSlotPerformer);

  async function save() {
    if (!person) return;
    setBusy(true);
    setFailed(false);
    try {
      await link({ currentSlug, slotKey, expectedLabel: label, personSlug: person.slug });
      window.location.reload();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <details className="text-sm">
      <summary className="cursor-pointer">Link profile and keep stream</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <EventIdentityPicker kind="person" selectedSlug={person?.slug} selectedOption={person} onSelect={setPerson} onClear={() => setPerson(null)} disabled={busy} />
        <Button type="button" disabled={!person || busy} onClick={() => void save()}>Link profile</Button>
        {failed ? <span role="alert">Could not link profile. Reload and try again.</span> : null}
      </div>
    </details>
  );
}
