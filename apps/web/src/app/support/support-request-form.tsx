"use client";

import { FormEvent, useEffect, useId, useRef, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation } from "convex/react";
import { api } from "@convex-generated-api";
import { SupportProfileField } from "./support-profile-field";
import { Button } from "@/components/ui/button";
import { Field, FieldText, Input, Select, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { BACKEND_ERROR_COPY } from "@/lib/error-copy";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;

/**
 * One selector over two backends.
 *
 * The suppression topics keep writing `profileSuppressionRequests`, because
 * accepting one of those retracts profiles from discovery through a scheduled
 * job. Everything else has no automation behind it and lands in
 * `supportRequests`. Sharing a table would put a feedback row one operator
 * click away from opting a profile out.
 *
 * `noteLimit` differs because the two tables do. The suppression note column
 * has always been the shorter one, and one form feeding both has to hold a
 * requester to whichever limit their topic actually has, or the server refuses
 * a message the form said was fine.
 */
const TOPICS = [
  {
    value: "ownership_dispute",
    label: "Ownership dispute",
    kind: "support",
    noteLimit: 4_000,
  },
  {
    value: "transfer",
    label: "Transfer a profile",
    kind: "support",
    noteLimit: 4_000,
  },
  {
    value: "recovery",
    label: "Recover account access",
    kind: "support",
    noteLimit: 4_000,
  },
  {
    value: "owner_opt_out",
    label: "Remove my listing",
    kind: "suppression",
    noteLimit: 1_000,
  },
  {
    value: "pre_claim_safety",
    label: "Listing safety concern",
    kind: "suppression",
    noteLimit: 1_000,
  },
  {
    value: "feedback",
    label: "Report a problem or send feedback",
    kind: "support",
    noteLimit: 4_000,
  },
] as const;

type Topic = (typeof TOPICS)[number]["value"];

const TOPIC_VALUES: readonly string[] = TOPICS.map((topic) => topic.value);
const CONTACT_MAX_LENGTH = 160;
const MESSAGE_TOO_SHORT = "Tell us a little more about what you need.";

// Feedback is the one topic that can be answered by nobody, so it is the one
// that does not ask for a way to answer, or for a profile. Demanding either
// there only suppresses the feedback. Both are enforced server side too.
const TOPICS_ABOUT_A_PROFILE: readonly string[] = TOPICS.filter((topic) => topic.value !== "feedback").map(
  (topic) => topic.value,
);
const TOPICS_REQUIRING_CONTACT: readonly string[] = ["ownership_dispute", "transfer", "recovery"];

type Status =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "success"; repliable: boolean }
  | { kind: "error"; message: string };

/**
 * The refusals worth showing, because each names something the person can fix
 * without leaving the page.
 *
 * Read from the structured payload, not from `error.message`. Convex redacts
 * plain error messages on production deployments, so matching on the text works
 * in development and then silently stops working exactly where it matters:
 * every fixable rejection would have reached a real visitor as the generic
 * backend sentence. `_supportIntake.ts` throws these as `SUPPORT_INPUT_INVALID`
 * for that reason, and `/submit` and the claim flow already do the same.
 *
 * The patterns stay as a fallback for a local backend, where messages are not
 * redacted and the code path is otherwise never exercised.
 */
const userSafeErrorPatterns = [
  /That does not look like a profile\.[^\n]*/,
  /Add a contact so we can reply\./,
  /Tell us which profile this is about, by link or by name\./,
  /Tell us a little more about what you need\./,
  /That (?:message|note) is longer than we can store\.[^\n]*/,
  /That contact is too long\.[^\n]*/,
  /We have more requests than we can answer right now\.[^\n]*/,
  /You already have several requests waiting\.[^\n]*/,
  /Suppression requests need a profile slug or display name\./,
];

function requestErrorMessage(error: unknown): string {
  const data = (error as { data?: { code?: string; message?: string } } | null)?.data;

  if (data?.code === "SUPPORT_INPUT_INVALID" && data.message) {
    return data.message;
  }

  const message = error instanceof Error ? error.message : String(error);

  for (const pattern of userSafeErrorPatterns) {
    const match = message.match(pattern);

    if (match) {
      return match[0];
    }
  }

  // The shared sentence, not a fourth spelling of it. `error-copy.ts` exists
  // because three forms each had their own wording for "the backend did not
  // answer", so fixing one left the others saying something else. The patterns
  // above are this form's own, which is the part that is meant to differ.
  return BACKEND_ERROR_COPY;
}

function textField(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

function isTopic(value: string): value is Topic {
  return TOPIC_VALUES.includes(value);
}

/**
 * The unconfigured branch, above the hooks rather than below them.
 *
 * `ConvexClientProvider` deliberately renders its children with no Convex
 * context when `NEXT_PUBLIC_CONVEX_URL` is absent, which is the normal state of
 * a shell-only preview and of a self-hosted instance mid-setup. `useMutation`
 * requires that context, and hooks run before any early return inside the same
 * component, so the notice below could never be reached: the page threw
 * instead of explaining itself.
 *
 * What it says is for whoever is reading it. This inherited the suppression
 * form's wording, which named Convex and told the reader to start a local
 * backend -- an instruction only an operator can act on, in front of a visitor
 * who wanted to report something. The runbook is where that belongs; see
 * `docs/deployment/convex-environments.md`.
 */
export function SupportRequestForm() {
  if (!convexUrl) {
    return (
      <Notice className="px-5 py-6 leading-7" variant="dashed">
        This form is unavailable right now. Please try again later.
      </Notice>
    );
  }

  return <ConnectedSupportRequestForm />;
}

function RequestDetails({
  topic,
  messageId,
  messageError,
}: {
  topic: Topic | "";
  messageId: string;
  messageError?: string;
}) {
  const selectedTopic = TOPICS.find((entry) => entry.value === topic);
  const contactRequired = TOPICS_REQUIRING_CONTACT.includes(topic);
  return (
    <>
      <Field>
        <span>
          <span id={messageId}>Message</span>
          <FieldText aria-hidden="true" className="ml-2 font-normal">
            Required
          </FieldText>
          <FieldText id={`${messageId}-hint`} className="block font-normal">
            Tell us what happened. Paste links to anything that backs it up.
          </FieldText>
        </span>
        <span className="grid">
          <Textarea
            aria-describedby={messageError ? `${messageId}-hint ${messageId}-error` : `${messageId}-hint`}
            aria-invalid={messageError ? true : undefined}
            aria-labelledby={messageId}
            className="min-h-32 aria-invalid:border-danger aria-invalid:focus-visible:ring-danger"
            maxLength={selectedTopic?.noteLimit ?? 4_000}
            minLength={10}
            name="message"
            required
          />
          <FieldText id={`${messageId}-error`} role="alert" className="block text-danger-strong">
            {messageError ? <span className="mt-2 block">{messageError}</span> : null}
          </FieldText>
        </span>
      </Field>

      <Field>
        <span>
          <span id={`${messageId}-contact`}>
            {contactRequired ? "Contact for follow-up" : "Contact for follow-up, if you want a reply"}
          </span>
          {contactRequired ? (
            <FieldText aria-hidden="true" className="ml-2 font-normal">
              Required
            </FieldText>
          ) : null}
        </span>
        <Input
          className="placeholder:text-muted"
          maxLength={CONTACT_MAX_LENGTH}
          name="requesterContact"
          aria-labelledby={`${messageId}-contact`}
          placeholder="Email or Discord handle"
          required={contactRequired}
        />
      </Field>
    </>
  );
}

function ConnectedSupportRequestForm() {
  const messageId = useId();
  const searchParams = useSearchParams();
  const requestedTopic = searchParams.get("topic") ?? "";
  const submitSupportRequest = useMutation(api.supportRequests.submitSupportRequest);
  const requestSuppression = useMutation(api.suppressions.requestProfileSuppression);
  // Empty until chosen. A link that names one topic preselects it; a link that
  // names none, like the claim page's, leaves this blank rather than defaulting
  // to a specific request. That footer offers transfer, recovery, and dispute
  // in one sentence, so defaulting to any of the three silently mislabels the
  // other two.
  const [topic, setTopic] = useState<Topic | "">(isTopic(requestedTopic) ? requestedTopic : "");
  const [profileKey, setProfileKey] = useState(0);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const messageError =
    status.kind === "error" && status.message === MESSAGE_TOO_SHORT ? status.message : undefined;
  const submitDisabled = status.kind === "submitting" || topic === "";
  const [, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLParagraphElement>(null);
  const inFlightGeneration = useRef<number | null>(null);
  // Bumped whenever the deep link changes. A submit captures the value it
  // started under and drops its own result if that no longer matches, because
  // by then the visitor is filling in a different request: without it the old
  // promise cleared their draft and reported success for the topic they left.
  const submissionGeneration = useRef(0);
  const previousRequestedTopic = useRef(requestedTopic);

  // The initializer above runs once. Navigating between `?topic=` links while
  // the form is already mounted -- the footer's two entries do exactly that --
  // changes the query string without remounting, so without this the selector
  // kept its previous topic and could file an ownership dispute for someone who
  // clicked "Privacy request".
  //
  // Unconditional, so a link that carries no topic clears it rather than
  // leaving the last one selected. The footer's "Contact" goes to a bare
  // `/support`, which is precisely the case a guarded version missed.
  // Shared by the deep link and the selector, because both mean the same
  // thing: the request being written is not the one that was written before.
  // Only the deep link did this, so changing the type left a success notice
  // from the last request sitting above the new one, and let an in-flight
  // mutation come back and clear the draft that replaced it.
  function startFreshRequest(nextTopic: Topic | "") {
    setTopic(nextTopic);
    setProfileKey((key) => key + 1);
    setStatus({ kind: "idle" });
    submissionGeneration.current += 1;
  }

  useEffect(() => {
    if (previousRequestedTopic.current === requestedTopic) return;
    previousRequestedTopic.current = requestedTopic;
    setTopic(isTopic(requestedTopic) ? requestedTopic : "");

    // The fields and the notice too, not only the selector. Following the
    // footer's other support link is starting a different request, but the
    // router changes the query without remounting: a half-written message would
    // have carried over into the new category, and a success notice from the
    // last one would have sat above an untouched form claiming it was sent.
    formRef.current?.reset();
    setProfileKey((key) => key + 1);
    setStatus({ kind: "idle" });
    submissionGeneration.current += 1;
  }, [requestedTopic]);

  useEffect(() => {
    const actions = actionsRef.current;
    if (!actions?.contains(document.activeElement)) return;

    if (status.kind === "success") {
      successRef.current?.focus();
    } else if (status.kind === "error") {
      const message = formRef.current?.elements.namedItem("message");
      if (messageError && message instanceof HTMLTextAreaElement) {
        message.focus({ preventScroll: true });
        message.closest("label")?.scrollIntoView({ block: "nearest" });
      } else {
        actions.scrollIntoView({ block: "nearest" });
      }
    }
  }, [messageError, status.kind]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const generation = submissionGeneration.current;
    if (status.kind === "submitting" || inFlightGeneration.current === generation) return;

    const form = event.currentTarget;
    const formData = new FormData(form);
    const selected = TOPICS.find((entry) => entry.value === topic);

    if (selected === undefined) {
      return;
    }

    const profileSlug = textField(formData.get("profileSlug")) || undefined;
    const profileType = (textField(formData.get("profileType")) || undefined) as
      | "person"
      | "community"
      | undefined;
    const displayName = textField(formData.get("displayName")) || undefined;
    // Trimmed here, because both mutations normalize it away and the success
    // notice is decided from this value. Spaces alone counted as a contact and
    // promised a reply to an address the digest does not contain.
    const requesterContact = textField(formData.get("requesterContact")).trim() || undefined;
    const message = textField(formData.get("message"));

    inFlightGeneration.current = generation;
    setStatus({ kind: "submitting" });

    try {
      if (selected.kind === "suppression") {
        await requestSuppression({
          requestType: selected.value as "owner_opt_out" | "pre_claim_safety",
          profileSlug,
          // Load-bearing, not decoration. A name-only request with no type makes
          // the acceptance resolver scan people *and* communities, so accepting
          // one opt-out for "Aurora" could retract every namesake of both kinds.
          profileType,
          displayName,
          requesterContact,
          requesterNote: message,
        });
      } else {
        await submitSupportRequest({
          topic: selected.value as "ownership_dispute" | "transfer" | "recovery" | "feedback",
          profileSlug,
          profileType,
          displayName,
          requesterContact,
          message,
        });
      }

      if (generation !== submissionGeneration.current) {
        return;
      }

      form.reset();
      setProfileKey((key) => key + 1);
      setTopic("");
      startTransition(() => setStatus({ kind: "success", repliable: Boolean(requesterContact) }));
    } catch (error) {
      if (generation !== submissionGeneration.current) {
        return;
      }

      startTransition(() => setStatus({ kind: "error", message: requestErrorMessage(error) }));
    } finally {
      if (inFlightGeneration.current === generation) inFlightGeneration.current = null;
    }
  }

  const aboutAProfile = TOPICS_ABOUT_A_PROFILE.includes(topic);

  return (
    <form className="grid gap-5" onSubmit={onSubmit} ref={formRef}>
      <div role="status" className="empty:sr-only">
        {status.kind === "success" ? (
          <Notice variant="success">
            <p
              ref={successRef}
              tabIndex={-1}
              className="w-fit focus:outline-hidden focus-visible:underline focus-visible:decoration-2 focus-visible:underline-offset-4"
            >
              <strong>Request sent.</strong>{" "}
              {status.repliable
                ? "We reply to the contact you gave."
                : "You did not leave a contact, so we cannot reply to this one."}
            </p>
          </Notice>
        ) : null}
      </div>
      <Field>
        <span>
          <span id={`${messageId}-topic`}>Request type</span>
          <FieldText aria-hidden="true" className="ml-2 font-normal">
            Required
          </FieldText>
        </span>
        <Select
          // Locked while a request is in flight. Changing it mid-submit started
          // a fresh request, which made the generation guard drop the result of
          // the one already accepted: no success, no error, and a re-enabled
          // button, so the obvious next move was to send it again.
          disabled={status.kind === "submitting"}
          aria-labelledby={`${messageId}-topic`}
          name="topic"
          onChange={(event) => startFreshRequest(event.currentTarget.value as Topic | "")}
          required
          value={topic}
        >
          <option disabled value="">
            Choose one
          </option>
          {TOPICS.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </Select>
      </Field>

      {aboutAProfile ? (
        <SupportProfileField key={profileKey} required disabled={status.kind === "submitting"} />
      ) : topic === "feedback" ? (
        <details className="rounded-control border border-border p-4">
          <summary className="cursor-pointer text-sm font-medium">Related profile (optional)</summary>
          <div className="mt-4">
            <SupportProfileField key={profileKey} required={false} disabled={status.kind === "submitting"} />
          </div>
        </details>
      ) : null}

      <RequestDetails topic={topic} messageId={messageId} messageError={messageError} />

      <div ref={actionsRef}>
        <div role="alert">
          {status.kind === "error" && !messageError ? (
            <Notice className="mb-3" variant="error">
              {status.message}
            </Notice>
          ) : null}
        </div>
        {/* Preserve focus through sending so retry stays in keyboard reach. */}
        <Button
          aria-disabled={submitDisabled}
          className="aria-disabled:cursor-not-allowed aria-disabled:bg-surface-raised aria-disabled:!text-muted aria-disabled:opacity-100 aria-disabled:hover:bg-surface-raised"
          disabled={topic === "" && status.kind !== "submitting" && status.kind !== "success"}
          onClick={(event) => {
            if (submitDisabled || inFlightGeneration.current === submissionGeneration.current) {
              event.preventDefault();
            }
          }}
          size="lg"
          type="submit"
          variant="primary"
        >
          {status.kind === "submitting" ? "Sending..." : "Send request"}
        </Button>
      </div>
    </form>
  );
}
