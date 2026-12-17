"use client";

import { usePendingEventInput } from "./use-event-editor-leave-guard";
import { useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { EventIdentityPicker } from "./event-identity-picker";
import {
  eventPerformerLabel,
  savedEventPerformer,
  selectEventPerformer,
  type EventIdentityOption,
  type EventPerformerValue,
} from "@/lib/event-editor-identity";

type PerformerRow = { key: string; label: string; personSlug?: string | null };

/** Presentation hydration never authors persisted labels or marks a lineup dirty. */
export function useEventPerformerEditor(initialPeople: EventIdentityOption[] = []) {
  const peopleRef = useRef(new Map(initialPeople.map((person) => [person.slug, person])));
  const [, refresh] = useState(0);
  const [authored, setAuthored] = useState<Record<string, PerformerRow & { value: EventPerformerValue }>>({});
  function resolve(person: EventIdentityOption) {
    if (peopleRef.current.get(person.slug) === person) return;
    peopleRef.current.set(person.slug, person);
    refresh((version) => version + 1);
  }
  function value(row: PerformerRow) {
    const intent = authored[row.key];
    return intent && intent.label === row.label && intent.personSlug === row.personSlug
      ? intent.value
      : savedEventPerformer({
          ...row,
          profileName: row.personSlug ? peopleRef.current.get(row.personSlug)?.title : undefined,
        });
  }
  function change(row: PerformerRow, next: EventPerformerValue) {
    const personSlug = next.kind === "linked" ? next.personSlug : "";
    const label =
      eventPerformerLabel({ value: next, profileName: peopleRef.current.get(personSlug)?.title }) ||
      (next.kind === "linked" ? row.label : "");
    setAuthored((current) => ({ ...current, [row.key]: { key: row.key, label, personSlug, value: next } }));
    return { personSlug, label };
  }
  return {
    value,
    change,
    resolve,
    person: (slug?: string | null) => (slug ? peopleRef.current.get(slug) : undefined),
  };
}

function PerformerBilling({
  value,
  person,
  required,
  disabled,
  onChange,
}: {
  value: Extract<EventPerformerValue, { kind: "linked" }>;
  person?: EventIdentityOption;
  required?: boolean;
  disabled?: boolean;
  onChange(value: EventPerformerValue): void;
}) {
  const override = value.billing.kind === "override";
  return (
    <details open={override || undefined} className="text-sm">
      <summary className="cursor-pointer text-muted">Display name as</summary>
      <Field className="mt-2">
        <span className="sr-only">Display name as</span>
        <Input
          data-pending-event-input={
            (value.billing.kind === "override" && !value.billing.label.trim()) || undefined
          }
          required={required && override}
          pattern={".*\\S.*"}
          disabled={disabled}
          value={value.billing.kind === "override" ? value.billing.label : ""}
          placeholder={person?.title}
          onChange={(event) =>
            onChange({
              ...value,
              billing: event.currentTarget.value
                ? { kind: "override", label: event.currentTarget.value }
                : { kind: "default" },
            })
          }
        />
      </Field>
    </details>
  );
}

export function EventPerformerField({
  value,
  selectedPerson,
  onChange,
  onResolve,
  disabled,
  required,
  pendingInput,
}: {
  value: EventPerformerValue;
  selectedPerson?: EventIdentityOption;
  onChange(value: EventPerformerValue): void;
  onResolve?(person: EventIdentityOption): void;
  disabled?: boolean;
  required?: boolean;
  pendingInput?: boolean;
}) {
  usePendingEventInput(
    value.kind === "linked" && value.billing.kind === "override" && !value.billing.label.trim(),
  );
  const [linking, setLinking] = useState(false);
  const [cached, setCached] = useState<EventIdentityOption>();
  const person =
    value.kind === "linked"
      ? [selectedPerson, cached].find((option) => option?.slug === value.personSlug)
      : undefined;
  const manual = value.kind === "manual" && value.label !== "";

  function resolve(option: EventIdentityOption) {
    setCached(option);
    onResolve?.(option);
  }
  return (
    <div className="grid min-w-0 gap-3" data-performer-field>
      {manual ? (
        <div className="grid gap-2">
          <Field>
            Performer
            <Input
              data-pending-event-input={pendingInput || undefined}
              required={required}
              pattern={".*\\S.*"}
              value={value.label}
              disabled={disabled}
              onChange={(event) => onChange({ kind: "manual", label: event.currentTarget.value })}
            />
          </Field>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-muted">Unlinked</span>
            <button type="button" disabled={disabled} onClick={() => setLinking(true)}>
              Link profile
            </button>
          </div>
        </div>
      ) : null}
      {!manual || linking ? (
        <EventIdentityPicker
          kind="person"
          selectedSlug={value.kind === "linked" ? value.personSlug : undefined}
          selectedOption={person}
          disabled={disabled}
          required={required && !manual}
          pendingInput={pendingInput}
          onResolve={resolve}
          onSelect={(option) => {
            resolve(option);
            onChange(selectEventPerformer({ current: value, person: option }));
            setLinking(false);
          }}
          onClear={() => {
            onChange({ kind: "manual", label: eventPerformerLabel({ value, profileName: person?.title }) });
            setLinking(false);
          }}
          manualAction={{
            label: "Add manual entry",
            onChoose: (label) => {
              onChange({ kind: "manual", label });
              setLinking(false);
            },
          }}
        />
      ) : null}

      {value.kind === "linked" ? (
        <PerformerBilling
          value={value}
          person={person}
          required={required}
          disabled={disabled}
          onChange={onChange}
        />
      ) : null}
    </div>
  );
}

export type LineupPerformer = {
  label: string;
  personSlug?: string;
  previousCreditKey?: string;
  editorKey?: string;
};

export function LineupPerformerFields({
  rowKey,
  people,
  initial,
  editor,
  onChange,
  children,
}: {
  rowKey: string;
  people?: LineupPerformer[];
  initial: LineupPerformer;
  editor: ReturnType<typeof useEventPerformerEditor>;
  onChange(people: LineupPerformer[]): void;
  children: ReactNode;
}) {
  const [keys, setKeys] = useState<string[]>([]);
  const count = people?.length ?? 0;
  const keysFor = (length: number) => Array.from({ length }, (_, index) => keys[index] ?? "initial-" + index);
  usePendingEventInput(Boolean(people?.some((person) => !person.label.trim())));
  function move(index: number, target: number) {
    if (!people) return;
    const next = [...people];
    [next[index], next[target]] = [next[target]!, next[index]!];
    const nextKeys = keysFor(count);
    [nextKeys[index], nextKeys[target]] = [nextKeys[target]!, nextKeys[index]!];
    setKeys(nextKeys);
    onChange(next);
  }
  return (
    <div className="grid min-w-0 gap-3">
      {people === undefined
        ? children
        : people.map((person, index) => {
            const row = { key: rowKey + ":performer:" + (keys[index] ?? "initial-" + index), ...person };
            return (
              <div key={row.key} className="grid min-w-0 gap-2">
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={"Move performer " + (index + 1) + " up"}
                    disabled={index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUp aria-hidden="true" className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={"Move performer " + (index + 1) + " down"}
                    disabled={index === count - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDown aria-hidden="true" className="size-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={"Remove performer " + (index + 1)}
                    onClick={() => {
                      setKeys(keysFor(count).filter((_, position) => position !== index));
                      onChange(people.filter((_, position) => position !== index));
                    }}
                  >
                    <X aria-hidden="true" className="size-4" />
                  </Button>
                </div>
                <EventPerformerField
                  required
                  pendingInput={!person.label.trim()}
                  value={editor.value(row)}
                  selectedPerson={editor.person(person.personSlug)}
                  onResolve={editor.resolve}
                  onChange={(value) => {
                    const next = editor.change(row, value);
                    onChange(
                      people.map((item, position) =>
                        position === index
                          ? {
                              label: next.label,
                              ...(next.personSlug ? { personSlug: next.personSlug } : {}),
                              ...(next.personSlug === (item.personSlug ?? "")
                                ? {
                                    ...(item.previousCreditKey
                                      ? { previousCreditKey: item.previousCreditKey }
                                      : {}),
                                    ...(item.editorKey ? { editorKey: item.editorKey } : {}),
                                  }
                                : {}),
                            }
                          : item,
                      ),
                    );
                  }}
                />
              </div>
            );
          })}
      {count < 8 ? (
        <Button
          type="button"
          variant="secondary"
          className="w-fit max-w-full px-[min(1rem,16px)]"
          onClick={() => {
            const existing =
              people ??
              (initial.label.trim() || initial.personSlug || initial.previousCreditKey ? [initial] : []);
            setKeys([...keysFor(existing.length), crypto.randomUUID()]);
            onChange([...existing, { label: "" }]);
          }}
        >
          <Plus aria-hidden="true" className="size-4" />
          Add performer to set
        </Button>
      ) : null}
    </div>
  );
}
