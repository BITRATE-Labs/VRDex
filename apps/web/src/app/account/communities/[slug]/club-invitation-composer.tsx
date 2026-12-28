import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { CheckboxField, Field, Input, Select, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { metricTime } from "./club-chart";
import { findPersonIdentity, ClubPerson, type PersonIdentity } from "./club-person";
import {
  type Enqueue,
  type RecipientList,
  type Review,
  type RecipientSelectionProps,
  type InvitationComposerProps,
  selectionTarget,
  reviewTarget,
  reviewTiming,
  validateCreationTime,
  isReviewedInstanceUnavailable,
} from "./club-invitation-review";

function useInvitationComposer(props: InvitationComposerProps) {
  const { canGroup, canInstance, onPreview, instances, instancesFresh, creations, getServerNow, events } = props;
  const [text, setText] = useState(""),
    [name, setName] = useState(""),
    [editing, setEditing] = useState<RecipientList | null>(null);
  const [destination, setDestination] = useState(
      canGroup ? "group" : "instance",
    ),
    [instanceId, setInstanceId] = useState(""),
    [creationId, setCreationId] = useState("");
  const [timing, setTiming] = useState("now"),
    [date, setDate] = useState(""),
    [eventId, setEventId] = useState(""),
    [offset, setOffset] = useState("0");
  const [review, setReview] = useState<Review | null>(null),
    [deleting, setDeleting] = useState<RecipientList | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ text: string; ids: string[]; selected: string[] } | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewError, setPreviewError] = useState<{ text: string; message: string } | null>(null);
  useEffect(() => {
    if (!text.trim()) return;
    let active = true;
    const timer = setTimeout(() => void onPreview(text.split(/[\s,;]+/).filter(Boolean)).then(result => {
      if (active) {
        setSelection({ text, ids: result.recipients, selected: result.recipients });
        setPreviewError(null);
      }
    }).catch(cause => {
      if (active) {
        setSelection(null);
        setPreviewError({ text, message: cause instanceof Error ? cause.message : "Unable to save invitations." });
      }
    }), 300);
    return () => { active = false; clearTimeout(timer); };
    // Preview depends on the entered IDs. Identity updates must not reset selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, previewAttempt]);
  const currentSelection = selection?.text === text ? selection : null;
  const choice = { destination, canGroup, canInstance, instances, instancesFresh, creations, instanceId, creationId };
  const selectionDestination = selectionTarget(choice);
  const recipients = () => text.split(/[\s,;]+/).filter(Boolean);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to save invitations.",
      );
    } finally {
      setBusy(false);
    }
  };
  const prepare = async () => {
    if (!currentSelection?.selected.length) throw new Error("Enter valid VRChat user IDs.");
    const normalized = await onPreview(recipients());
    const reviewedRecipients = normalized.recipients.filter(id => currentSelection.selected.includes(id));
    if (!reviewedRecipients.length) throw new Error("Enter valid VRChat user IDs.");
    const { target, destinationLabel } = reviewTarget(choice);
    const serverNow = timing === "now" && target.kind !== "scheduled_instance"
      ? null
      : await getServerNow();
    const { schedule, timeLabel, reviewedDueAt } = reviewTiming({
      timing, target, serverNow, date, events, eventId, offset, creations,
    });
    validateCreationTime(target, schedule, creations, events);
    setReview({
      reviewedRecipients,
      destination: target,
      destinationLabel,
      schedule,
      timeLabel,
      reviewedDueAt,
      duplicates: normalized.removedDuplicates,
      requestId: crypto.randomUUID(),
    });
  };
  const reviewedInstanceUnavailable = isReviewedInstanceUnavailable(review, instancesFresh, instances);
  useEffect(() => {
    if (instanceId && (!instancesFresh || reviewedInstanceUnavailable ||
      !instances.some(item => item.id === instanceId)))
      setInstanceId("");
    if (reviewedInstanceUnavailable) setReview(null);
  }, [instanceId, instances, instancesFresh, reviewedInstanceUnavailable]);
  return {
    props, busy, error, notice, setNotice, run,
    preview: { text, previewError, setPreviewError, setPreviewAttempt },
    list: {
      editing, setEditing, deleting, setDeleting, text, setText, name, setName, recipients,
      currentSelection, setSelection, selectionDestination,
    },
    delivery: {
      destination, setDestination, instanceId, setInstanceId, creationId, setCreationId,
      timing, setTiming, date, setDate, eventId, setEventId, offset, setOffset, prepare,
    },
    review, setReview, reviewedInstanceUnavailable,
  };
}

type Composer = ReturnType<typeof useInvitationComposer>;

export function RecipientSelection({ ids, selected, onSelect, people = [] }: RecipientSelectionProps & { people?: PersonIdentity[] }) {
  return <div className="grid gap-3"><p className="text-sm">Selected: {selected.length}</p><ul aria-label="Select recipients" className="max-h-96 divide-y divide-border overflow-y-auto">{ids.map(id => <li key={id} className="flex items-start gap-3 py-3"><CheckboxField aria-label={`Select recipient ${id}`} checked={selected.includes(id)} onChange={event => onSelect(id, event.target.checked)}>{""}</CheckboxField><ClubPerson userId={id} identity={findPersonIdentity(people, id)} visibleIds={ids} /></li>)}</ul></div>;
}

export function ReviewedRecipients({ review, people = [], recipientEligibility }: { review: Review; people?: PersonIdentity[]; recipientEligibility?: (userId: string, destination: Enqueue["destination"]) => ReactNode }) {
  return <ul aria-label="Reviewed recipients" className="max-h-96 overflow-y-auto divide-y divide-border">{review.reviewedRecipients.map(id => <li className="py-3" key={id}><ClubPerson userId={id} identity={findPersonIdentity(people, id)} visibleIds={review.reviewedRecipients} exactId />{recipientEligibility?.(id, review.destination)}</li>)}</ul>;
}

function RecipientEditor({ model }: { model: Composer }) {
  const { busy, run, setNotice } = model;
  const { lists, moreLists, renderRecipientSelection, onPreview, onSaveList, onRemoveList } = model.props;
  const {
    editing, setEditing, deleting, setDeleting, text, setText, name, setName, recipients,
    currentSelection, setSelection, selectionDestination,
  } = model.list;
  return (
    <Card padding="lg">
      <div className="grid gap-5">
        <SectionTitle>Recipients</SectionTitle>
        <Field>
          Saved list
          <Select
            value={editing?._id ?? ""}
            disabled={busy}
            onChange={(event) => {
              const list = lists.find(
                (item) => item._id === event.target.value,
              );
              setEditing(list ?? null);
              setName(list?.name ?? "");
              setText(list?.recipients.join("\n") ?? "");
            }}
          >
            <option value="">New list</option>
            {lists.map((list) => (
              <option key={list._id} value={list._id}>
                {list.name} ({list.recipients.length})
              </option>
            ))}
          </Select>
        </Field>
        {moreLists}
        <Field>
          VRChat user IDs
          <Textarea
            rows={5}
            value={text}
            disabled={busy}
            onChange={(event) => setText(event.target.value)}
            placeholder="usr_…"
          />
        </Field>
        <p className="text-sm text-muted">
          Up to 100 entries, separated by spaces, commas, or new lines.
        </p>
        {currentSelection ? (() => {
          const selectionProps: RecipientSelectionProps = {
            ids: currentSelection.ids,
            selected: currentSelection.selected,
            destination: selectionDestination,
            onSelect: (id, checked) => setSelection(current => current?.text === text ? { ...current, selected: checked ? [...current.selected, id] : current.selected.filter(value => value !== id) } : current),
          };
          return renderRecipientSelection ? renderRecipientSelection(selectionProps) : <RecipientSelection {...selectionProps} />;
        })() : null}
        <Field>
          List name
          <Input
            value={name}
            maxLength={80}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy || !name.trim() || !text.trim()}
            onClick={() =>
              void run(async () => {
                const result = await onPreview(recipients());
                await onSaveList({
                  name,
                  recipients: result.recipients,
                  ...(editing
                    ? {
                        listId: editing._id,
                        expectedRevision: editing.revision,
                      }
                    : {}),
                });
                setEditing(null);
                setNotice("List saved.");
              })
            }
          >
            {editing ? "Update list" : "Save list"}
          </Button>
          {editing ? (
            <Button disabled={busy} onClick={() => setDeleting(editing)}>
              Delete list
            </Button>
          ) : null}
        </div>
        {deleting ? (
          <div
            role="dialog"
            aria-label="Delete recipient list"
            className="rounded-control border border-border p-4"
          >
            <p>Delete {deleting.name}?</p>
            <div className="mt-3 flex gap-2">
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await onRemoveList(deleting._id, deleting.revision);
                    setDeleting(null);
                    setEditing(null);
                    setName("");
                    setNotice("List deleted.");
                  })
                }
              >
                Confirm deletion
              </Button>
              <Button disabled={busy} onClick={() => setDeleting(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function DeliveryEditor({ model }: { model: Composer }) {
  const { busy, run, list: { currentSelection } } = model;
  const { canGroup, canInstance, instances, instanceControls, creations, moreCreations, botUrl, events, moreEvents } = model.props;
  const {
    destination, setDestination, instanceId, setInstanceId, creationId, setCreationId,
    timing, setTiming, date, setDate, eventId, setEventId, offset, setOffset, prepare,
  } = model.delivery;
  return (
    <Card padding="lg">
      <div className="grid gap-5">
        <SectionTitle>Destination and timing</SectionTitle>
        <Field>
          Destination
          <Select
            value={destination}
            disabled={busy}
            onChange={(event) => setDestination(event.target.value)}
          >
            {canGroup ? (
              <option value="group">Primary group</option>
            ) : null}
            {canInstance ? (
              <>
                <option value="instance">Existing instance</option>
                <option value="scheduled_instance">
                  Instance creation
                </option>
              </>
            ) : null}
          </Select>
        </Field>
        {destination === "instance" ? (
          <>
            <Field>
              Instance
              <Select
                value={instanceId}
                onChange={(event) => setInstanceId(event.target.value)}
                disabled={busy}
              >
                <option value="">Choose instance</option>
                {instances.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name || item.id}
                  </option>
                ))}
              </Select>
            </Field>
            {instanceControls}
          </>
        ) : null}
        {destination === "scheduled_instance" ? (
          <>
            <Field>
              Instance creation
              <Select
                value={creationId}
                onChange={(event) => setCreationId(event.target.value)}
                disabled={busy}
              >
                <option value="">Choose creation</option>
                {creations
                  .filter(
                    (item) =>
                      item.payload.kind === "create_instance" &&
                      [
                        "pending",
                        "claimed",
                        "submitted",
                        "succeeded",
                      ].includes(item.state),
                  )
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {metricTime(item.dueAt)} · {item.state} ·{" "}
                      {item.payload.kind === "create_instance"
                        ? item.payload.worldId
                        : ""}
                    </option>
                  ))}
              </Select>
            </Field>
            {moreCreations}
          </>
        ) : null}
        {destination !== "group" && botUrl ? (
          <a
            className="w-fit text-sm underline"
            href={botUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open assigned bot in VRChat
          </a>
        ) : null}
        <Field>
          Send invitations
          <Select
            value={timing}
            disabled={busy}
            onChange={(event) => setTiming(event.target.value)}
          >
            <option value="now">Now</option>
            <option value="fixed">Date and time</option>
            <option value="event">Relative to event</option>
          </Select>
        </Field>
        {timing === "fixed" ? (
          <Field>
            Invitation time
            <Input
              type="datetime-local"
              value={date}
              disabled={busy}
              onChange={(event) => setDate(event.target.value)}
            />
          </Field>
        ) : null}
        {timing === "event" ? (
          <>
            <Field>
              Event
              <Select
                value={eventId}
                disabled={busy}
                onChange={(event) => setEventId(event.target.value)}
              >
                <option value="">Choose event</option>
                {events.map((event) => (
                  <option
                    value={event.id}
                    key={event.id}
                    disabled={event.status === "cancelled"}
                  >
                    {event.title}
                  </option>
                ))}
              </Select>
            </Field>
            {moreEvents}
            <Field>
              Minutes after event start
              <Input
                type="number"
                value={offset}
                disabled={busy}
                onChange={(event) => setOffset(event.target.value)}
              />
            </Field>
          </>
        ) : null}
        <Button
          className="w-fit"
          variant="primary"
          disabled={busy || !currentSelection?.selected.length || (!canGroup && !canInstance)}
          onClick={() => void run(prepare)}
        >
          Review invitations
        </Button>
      </div>
    </Card>
  );
}

function InvitationReview({ review, model }: { review: Review; model: Composer }) {
  const { busy, run, setReview, reviewedInstanceUnavailable, setNotice } = model;
  const { botUrl, renderReviewedRecipients, recipientEligibility, getServerNow, events, onEnqueue } = model.props;
  return (
    <Card padding="lg">
      <section aria-label="Review invitations" className="grid gap-5">
        <SectionTitle>Review invitations</SectionTitle>
        <dl className="grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-muted">Recipients</dt>
            <dd className="text-2xl font-semibold">
              {review.reviewedRecipients.length}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Destination</dt>
            <dd className="break-words">{review.destinationLabel}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Send</dt>
            <dd>{review.timeLabel}</dd>
          </div>
        </dl>
        {review.duplicates ? (
          <p className="text-sm text-muted">
            Duplicates removed: {review.duplicates}
          </p>
        ) : null}
        <p className="text-sm text-muted">
          Eligibility is checked when each invitation is sent.
        </p>
        {review.destination.kind === "scheduled_instance" ? (
          <p className="text-sm text-muted">
            Invitations wait for this instance creation to succeed.
          </p>
        ) : null}
        {reviewedInstanceUnavailable ? (
          <Notice>Instance unavailable.</Notice>
        ) : null}
        {review.destination.kind !== "group" && botUrl ? (
          <a
            className="w-fit text-sm underline"
            href={botUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open assigned bot in VRChat
          </a>
        ) : null}
        {renderReviewedRecipients ? renderReviewedRecipients(review) : <ReviewedRecipients review={review} recipientEligibility={recipientEligibility} />}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            disabled={busy || !!reviewedInstanceUnavailable}
            onClick={() =>
              void run(async () => {
                if (review.reviewedDueAt !== null) {
                  const serverNow = await getServerNow();
                  const currentEvent = review.schedule.kind === "event_relative"
                    ? events.find((event) => event.id === review.schedule.eventId)
                    : null;
                  if (review.reviewedDueAt <= serverNow ||
                      (review.schedule.kind === "event_relative" &&
                        (!currentEvent || currentEvent.status === "cancelled" ||
                          currentEvent.startAt + review.schedule.offsetMs <= serverNow)))
                    throw new Error("Choose a future invitation time.");
                  if (review.schedule.kind === "event_relative" && currentEvent &&
                      currentEvent.startAt + review.schedule.offsetMs !== review.reviewedDueAt) {
                    setReview(null);
                    throw new Error("Refresh to continue.");
                  }
                }
                await onEnqueue(review);
                setReview(null);
                setNotice("Invitations queued.");
              })
            }
          >
            Confirm invitations
          </Button>
          <Button disabled={busy} onClick={() => setReview(null)}>
            Back to edit
          </Button>
        </div>
      </section>
    </Card>
  );
}

export function InvitationComposer(props: InvitationComposerProps) {
  const model = useInvitationComposer(props);
  const { busy, error, notice, review } = model;
  const { text, previewError, setPreviewError, setPreviewAttempt } = model.preview;
  return (
    <div className="grid gap-6">
      {error ? (
        <Notice variant="error" role="alert">
          {error}
        </Notice>
      ) : null}
      {previewError?.text === text ? <Notice variant="error" role="alert">
        {previewError.message}
        <Button className="ml-3" size="sm" variant="secondary" disabled={busy} onClick={() => {
          setPreviewError(null);
          setPreviewAttempt(attempt => attempt + 1);
        }}>Retry</Button>
      </Notice> : null}
      {notice ? <Notice role="status">{notice}</Notice> : null}
      {review ? (
        <InvitationReview review={review} model={model} />
      ) : (
        <>
          <RecipientEditor model={model} />
          <DeliveryEditor model={model} />
        </>
      )}
    </div>
  );
}
