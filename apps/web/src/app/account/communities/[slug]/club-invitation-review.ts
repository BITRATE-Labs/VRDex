import { type ReactNode } from "react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { type ProviderItem } from "./club-provider-read";
import { metricTime } from "./club-chart";
import type { Id } from "../../../../../../../convex/_generated/dataModel";

export type Enqueue = FunctionArgs<typeof api.clubInvitations.enqueue>;
export type RecipientList = FunctionReturnType<
  typeof api.clubInvitations.lists
>["page"][number];
type Event = FunctionReturnType<
  typeof api.clubProviderReads.listEvents
>["page"][number];
type Operation = FunctionReturnType<
  typeof api.clubOperations.list
>["page"][number];
type Preview = FunctionReturnType<typeof api.clubInvitations.preview>;
export type Review = Pick<
  Enqueue,
  "reviewedRecipients" | "destination" | "schedule" | "requestId"
> & { destinationLabel: string; timeLabel: string; reviewedDueAt: number | null; duplicates: number };

export type RecipientSelectionProps = {
  ids: string[];
  selected: string[];
  destination: Enqueue["destination"] | null;
  onSelect: (userId: string, checked: boolean) => void;
};

export type InvitationComposerProps = {
  lists: RecipientList[];
  events: Event[];
  instances: ProviderItem[];
  instancesFresh: boolean;
  creations: Operation[];
  canGroup: boolean;
  canInstance: boolean;
  botUrl?: string;
  onPreview: (recipients: string[]) => Promise<Preview>;
  onEnqueue: (review: Review) => Promise<void>;
  getServerNow: () => Promise<number>;
  onSaveList: (list: {
    name: string;
    recipients: string[];
    listId?: Id<"clubRecipientLists">;
    expectedRevision?: number;
  }) => Promise<void>;
  onRemoveList: (id: Id<"clubRecipientLists">, expectedRevision: number) => Promise<void>;
  recipientEligibility?: (
    userId: string,
    destination: Enqueue["destination"],
  ) => ReactNode;
  renderReviewedRecipients?: (review: Review) => ReactNode;
  renderRecipientSelection?: (selection: RecipientSelectionProps) => ReactNode;
  moreLists?: ReactNode;
  moreEvents?: ReactNode;
  moreCreations?: ReactNode;
  instanceControls?: ReactNode;
};

type DestinationChoice = Pick<InvitationComposerProps, "instances" | "instancesFresh" | "creations" | "canGroup" | "canInstance"> & {
  destination: string;
  instanceId: string;
  creationId: string;
};

export function selectionTarget({
  destination, canGroup, canInstance, instances, instancesFresh, creations, instanceId, creationId,
}: DestinationChoice): Enqueue["destination"] | null {
  const selectedInstance = instances.find(item => item.id === instanceId);
  const selectedCreation = creations.find(item => item.id === creationId);
  if (destination === "group" && canGroup) return { kind: "group" };
  if (!canInstance) return null;
  if (destination === "instance" && instancesFresh && selectedInstance?.worldId && selectedInstance.instanceId) {
    return { kind: "instance", worldId: selectedInstance.worldId, instanceId: selectedInstance.instanceId };
  }
  if (destination === "scheduled_instance" && selectedCreation) {
    return { kind: "scheduled_instance", creationOperationId: selectedCreation.id, creationRevision: selectedCreation.revision };
  }
  return null;
}

function selectedCreationTarget(creations: Operation[], creationId: string) {
  const creation = creations.find((item) => item.id === creationId);
  if (
    !creation ||
    creation.payload.kind !== "create_instance" ||
    !["pending", "claimed", "submitted", "succeeded"].includes(
      creation.state,
    )
  )
    throw new Error("Choose an instance creation.");
  const target: Enqueue["destination"] = {
    kind: "scheduled_instance",
    creationOperationId: creation.id,
    creationRevision: creation.revision,
  };
  const destinationLabel = `Instance creation: ${metricTime(creation.dueAt)} · ${creation.payload.worldId}`;
  return { target, destinationLabel };
}

export function reviewTarget({
  destination, canGroup, canInstance, instances, instancesFresh, creations, instanceId, creationId,
}: DestinationChoice) {
  let target: Enqueue["destination"];
  let destinationLabel: string;
  if (destination === "group" && canGroup) {
    target = { kind: "group" };
    destinationLabel = "Primary group";
  } else if (destination === "instance" && canInstance) {
    if (!instancesFresh) throw new Error("Instance unavailable.");
    const instance = instances.find((item) => item.id === instanceId);
    if (!instance?.worldId || !instance.instanceId)
      throw new Error("Choose an instance.");
    target = {
      kind: "instance",
      worldId: instance.worldId,
      instanceId: instance.instanceId,
    };
    destinationLabel = `${instance.name || "Instance"}: ${instance.worldId}:${instance.instanceId}`;
  } else if (destination === "scheduled_instance" && canInstance) {
    return selectedCreationTarget(creations, creationId);
  } else throw new Error("Choose an invitation destination.");
  return { target, destinationLabel };
}

type ReviewTiming = Pick<Review, "schedule" | "timeLabel" | "reviewedDueAt">;

function reviewEventTiming(events: Event[], eventId: string, offset: string, serverNow: number): ReviewTiming {
  const event = events.find((item) => item.id === eventId);
  const minutes = Number(offset);
  if (
    !event ||
    event.status === "cancelled" ||
    !offset.trim() ||
    !Number.isFinite(minutes)
  )
    throw new Error("Choose an event and a valid offset.");
  const reviewedDueAt = event.startAt + minutes * 60000;
  if (reviewedDueAt <= serverNow)
    throw new Error("Choose a future invitation time.");
  const schedule: Enqueue["schedule"] = {
    kind: "event_relative",
    eventId: event.id,
    offsetMs: minutes * 60000,
  };
  const timeLabel = `${event.title}: ${metricTime(reviewedDueAt)} (${minutes} minutes from start)`;
  return { schedule, timeLabel, reviewedDueAt };
}

export function reviewTiming({ timing, target, serverNow, date, events, eventId, offset, creations }: {
  timing: string;
  target: Enqueue["destination"];
  serverNow: number | null;
  date: string;
  events: Event[];
  eventId: string;
  offset: string;
  creations: Operation[];
}): ReviewTiming {
  if (timing === "event") return reviewEventTiming(events, eventId, offset, serverNow!);
  let schedule: Enqueue["schedule"];
  let timeLabel: string;
  let reviewedDueAt: number | null = null;
  if (timing === "now") {
    const creation = target.kind === "scheduled_instance"
      ? creations.find((item) => item.id === target.creationOperationId)
      : null;
    if (creation && creation.dueAt > serverNow!) {
      reviewedDueAt = creation.dueAt;
      schedule = { kind: "fixed", dueAt: creation.dueAt };
      timeLabel = metricTime(creation.dueAt);
    } else {
      schedule = { kind: "immediate" };
      timeLabel = "Now";
    }
  } else {
    const dueAt = new Date(date).getTime();
    if (!Number.isFinite(dueAt) || dueAt <= serverNow!)
      throw new Error("Choose a future invitation time.");
    reviewedDueAt = dueAt;
    schedule = { kind: "fixed", dueAt };
    timeLabel = metricTime(dueAt);
  }
  return { schedule, timeLabel, reviewedDueAt };
}

export function validateCreationTime(target: Enqueue["destination"], schedule: Enqueue["schedule"], creations: Operation[], events: Event[]) {
  if (target.kind === "scheduled_instance" && schedule.kind !== "immediate") {
    const creation = creations.find(
      (item) => item.id === target.creationOperationId,
    )!;
    const dueAt =
      schedule.kind === "fixed"
        ? schedule.dueAt
        : events.find((item) => item.id === schedule.eventId)!.startAt +
          schedule.offsetMs;
    if (dueAt < creation.dueAt)
      throw new Error(
        "Invitation time must be at or after instance creation.",
      );
  }
}

export function isReviewedInstanceUnavailable(review: Review | null, instancesFresh: boolean, instances: ProviderItem[]) {
  const reviewedInstance = review?.destination.kind === "instance" ? review.destination : null;
  return reviewedInstance !== null &&
    (!instancesFresh || !instances.some(item =>
      item.worldId === reviewedInstance.worldId &&
      item.instanceId === reviewedInstance.instanceId));
}
