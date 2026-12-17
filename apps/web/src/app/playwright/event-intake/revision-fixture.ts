import { type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import type { EventIntakePatch } from "../../../../../../packages/api-contracts/src/event-intake";
import { type QueryArgs, fixtureDirectory } from "./revision-directory";
import {
  initialFields,
  waitForRelease,
  beginPosterUpload,
  readPoster,
  extractSource,
} from "./revision-scenarios";

type PosterRequest = { expectedVersion?: number; posterAssetId: string };

function initialDraft(fields: EventIntakePatch, version: number, held?: string, personalMode?: boolean) {
  return {
    artworkSourceId:
      typeof sessionStorage !== "undefined"
        ? (sessionStorage.getItem("fixture-artwork-source") ?? undefined)
        : undefined,
    _id: "fixture-draft",
    version,
    fields,
    artworkAssetId:
      typeof sessionStorage !== "undefined" && sessionStorage.getItem("fixture-artwork") ? "art" : undefined,
    ...(held ? { connectorId: "fixture-connector" } : {}),
    ...(personalMode ? { personalSubmissionId: "fixture-personal" } : {}),
  };
}

// Exercise the connected forms and reactive queries with a local transport.
// The matching backend conflict checks have their own Convex tests.
export function revisionFixture(correction: boolean, sourceMode?: string, staff = false, held?: string) {
  const personalMode = sourceMode?.startsWith("discord");
  let personalStatus =
    typeof sessionStorage !== "undefined" && sessionStorage.getItem("fixture-personal-prepared")
      ? "ready"
      : "pending";
  let personalExpiresAt: number | undefined;
  let personalCreateFields: EventIntakePatch | undefined;
  let personalTarget: { eventId: string; updatedAt: number; baseline: EventIntakePatch } | null = null;

  let fields = initialFields(correction, sourceMode, personalMode, held);

  let version = 1;
  let completion: { sourceId: string; version: number } | undefined;
  let droppedCompletion = false;
  if (sourceMode && typeof sessionStorage !== "undefined") {
    const stored = sessionStorage.getItem("fixture-source-draft");
    if (stored) ({ fields, version } = JSON.parse(stored));
  }

  let draft = initialDraft(fields, version, held, personalMode);

  let delayedDraft: typeof draft | undefined;
  let event = { eventId: "fixture-event", updatedAt: version, fields };
  const listeners = new Set<() => void>();
  let access = { canCorrect: !staff, canSuggest: false, canTakeOver: staff, canRemove: staff };

  const directory = fixtureDirectory(sourceMode, listeners);

  const viewer = {
    user: {
      name: "Fixture contributor",
      defaultEventTimezone:
        typeof sessionStorage !== "undefined"
          ? (sessionStorage.getItem("fixture-correction-timezone") ?? undefined)
          : undefined,
    },
  };
  const personalProjection = () => ({
    status: personalStatus,
    preparationExpiresAt: personalExpiresAt ?? null,
    ownerCommunitySlug:
      sourceMode !== "discord-contribution" && fields.communitySlug === "afterglow" ? "afterglow" : null,
    target: personalTarget,
    attachments:
      personalStatus === "ready"
        ? []
        : (sourceMode === "discord-multiple" ? [1, 2] : [1]).map((index) => ({
            id: `poster-${index}`,
            url: "/test-media/event-poster.png",
            label: `Poster ${index}`,
          })),
  });
  const refresh = (patch: EventIntakePatch) => {
    fields = { ...fields, ...patch };
    if (
      draft?.artworkSourceId &&
      "posterSourceId" in patch &&
      fields.posterSourceId !== draft.artworkSourceId
    ) {
      draft = { ...draft, artworkSourceId: undefined, artworkAssetId: undefined };
      sessionStorage.removeItem("fixture-artwork-source");
    }
    version += 1;
    draft = { ...draft, version, fields };
    event = { ...event, updatedAt: version, fields };
    if (sourceMode) sessionStorage.setItem("fixture-source-draft", JSON.stringify({ fields, version }));
    listeners.forEach((listener) => listener());
  };

  function selectUpdateTarget(args: Record<string, unknown>) {
    if (args.expectedVersion !== version) throw new ConvexError({ code: "VERSION_CONFLICT" });
    if (!args.eventId) {
      const clear = Object.fromEntries(Object.keys(personalTarget?.baseline ?? {}).map((key) => [key, null]));
      personalTarget = null;
      refresh({ ...clear, ...personalCreateFields });
      return { version };
    }
    const baseline: EventIntakePatch = {
      communitySlug: "afterglow",
      title: "Existing harbor event",
      eventDate: "2026-12-01",
      timezone: "UTC",
      start: { time: "22:00" },
      venueLabel: "Original room",
      lineup: [{ clientKey: "original-set", position: 0, performerLabel: "Original DJ" }],
    };
    if (!personalTarget)
      personalCreateFields = {
        ...Object.fromEntries(
          Object.keys(baseline).map((key) => [key, fields[key as keyof EventIntakePatch] ?? null]),
        ),
        tentative: fields.tentative,
      };
    personalTarget = { eventId: String(args.eventId), updatedAt: 1, baseline };
    refresh({ ...baseline });
    return { version };
  }

  function publishReviewedDraft(args: Record<string, unknown>) {
    sessionStorage.setItem("fixture-owner-operation", JSON.stringify(args));
    if (sessionStorage.getItem("fixture-owner-denied")) throw new ConvexError({ code: "EVENT_STAFF_REQUIRED" });
    return {
      eventId: "fixture-event",
      eventPath: "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions",
      outcome: "updated",
    };
  }

  function saveRevision(name: string, args: Record<string, unknown>) {
    if (name === "eventCorrections:takeOverContributedEvent") {
      access = { ...access, canTakeOver: false };
      listeners.forEach((listener) => listener());
      return true;
    }
    if (name === "eventCorrections:removeContributedEvent") return true;
    const expected =
      name === "eventIntake:saveEventIntakeDraft" || name === "eventIntakeHeld:publish"
        ? args.expectedVersion
        : args.expectedUpdatedAt;
    if (expected !== version) throw new ConvexError({ code: "VERSION_CONFLICT" });
    if (name === "eventIntakeHeld:publish") {
      sessionStorage.setItem("fixture-published", JSON.stringify(fields));
      // A resolved draft reads as null for any manager but its actor.
      draft = null as unknown as typeof draft;
      listeners.forEach((listener) => listener());
      return {
        outcome: "published",
        eventId: "fixture-event",
        eventPath: "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions",
      };
    }
    if (sessionStorage.getItem("fixture-save-fail") === "true") throw new Error("Fixture save failed");
    const patch = args.patch as EventIntakePatch;
    if (
      name === "eventCorrections:updateOwnContributedEvent" &&
      Object.keys(patch).some(
        (key) =>
          ![
            "title",
            "eventDate",
            "timeTba",
            "timezone",
            "start",
            "end",
            "doors",
            "venueLabel",
            "worldSlug",
            "sourceUrl",
            "summary",
            "lineup",
            "sharedLineup",
          ].includes(key),
      )
    )
      throw new ConvexError({ code: "PATCH_FIELD" });
    refresh(patch);
    return name === "eventIntake:saveEventIntakeDraft"
      ? { draftId: draft._id, version }
      : { eventId: event.eventId, updatedAt: version };
  }

  const client = {
    setAuth(_fetch: unknown, onChange: (authenticated: boolean) => void) {
      onChange(true);
    },
    clearAuth() {},

    async query(query: FunctionReference<"query">, args: QueryArgs) {
      const name = getFunctionName(query);
      if (name === "eventIntake:getEventIntakeDraft") return draft;
      if (name === "discordPersonalIntake:getSubmission") return personalProjection();
      if (name === "eventCorrections:getOwnContributedEvent") {
        if (sessionStorage.getItem("fixture-publication-foreign") || held)
          throw new Error("CONTRIBUTOR_REQUIRED");

        return event;
      }

      if (name === "profiles:lookupPeople") return directory.lookupPeople(args);
      if (name === "profiles:getPublicBySlug") return directory.publicProfile(args);

      if (name === "worlds:getPublicBySlug") {
        if (sourceMode === "world-delay") await waitForRelease("release-world-presentation");
        return args.slug === "harbor-world"
          ? {
              slug: args.slug,
              displayName: "Harbor World",
              tags: [],
              heroImageUrl: "/test-media/event-poster.png",
            }
          : null;
      }
      if (name === "search:searchUniversal") {
        if (directory.loading) await waitForRelease("release-community-search");

        return directory.search(args);
      }
      return null;
    },
    watchQuery(query: FunctionReference<"query">, args?: { query?: string; profileType?: string }) {
      return {
        localQueryResult: () => {
          switch (getFunctionName(query)) {
            case "discordPersonalIntake:getSubmission":
              return personalProjection();
            case "events:listManagedEvents":
              return [
                {
                  eventId: "fixture-existing",
                  title: "Existing harbor event",
                  slug: "existing",
                  communitySlug: "afterglow",
                },
              ];
            case "eventIntake:getEventIntakeDraft":
              return delayedDraft ?? draft;
            case "accounts:viewer":
              return viewer;

            case "events:listManagedCommunities":
              return directory.managedCommunities();
            case "search:searchUniversal":
              return directory.searchLocal(args);

            case "eventCorrections:getOwnContributedEvent":
              return event;
            case "eventCorrections:getEventContributionAccess":
              return access;
            default:
              return directory.empty;
          }
        },
        onUpdate: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        journal: () => undefined,
      };
    },
    async action(action: FunctionReference<"action">, args: { expectedVersion: number }) {
      sessionStorage.setItem("event-intake-review-command", getFunctionName(action));
      if (args.expectedVersion !== version) throw new ConvexError({ code: "VERSION_CONFLICT" });
      if (sourceMode === "duplicates" && !fields.duplicateAcknowledgements?.includes("similar-event"))
        throw new ConvexError({
          code: "NEAR_DUPLICATE",
          choices: [
            {
              eventId: "similar-event",
              title: "Another Afterglow Night",
              eventPath: "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions",
            },
          ],
        });
      sessionStorage.setItem(
        "fixture-publication-count",
        String(Number(sessionStorage.getItem("fixture-publication-count") ?? "0") + 1),
      );
      if (sessionStorage.getItem("fixture-publication-defer") === "true")
        await waitForRelease("release-publication");
      sessionStorage.setItem("fixture-published", JSON.stringify(fields));
      if (sourceMode === "discord-contribution") {
        draft = null as unknown as typeof draft;
        listeners.forEach((listener) => listener());
        sessionStorage.setItem("fixture-personal-resolved", "true");
        await waitForRelease("release-personal-publication");
      }
      return {
        eventId: "fixture-event",
        eventPath: "/playwright-afterglow-social/events/playwright-afterglow-harbor-sessions",
      };
    },
    async mutation(mutation: FunctionReference<"mutation">, args: Record<string, unknown>) {
      const name = getFunctionName(mutation);

      if (name === "discordPersonalIntake:selectUpdateTarget") return selectUpdateTarget(args);
      if (name === "discordPersonalIntake:publishReviewedDraft") return publishReviewedDraft(args);

      if (
        name === "supportRequests:submitSupportRequest" ||
        name === "suppressions:requestProfileSuppression"
      ) {
        sessionStorage.setItem("fixture-support-submission", JSON.stringify({ name, args }));
        if (sessionStorage.getItem("fixture-support-defer") === "true")
          await waitForRelease("fixture-support-release");
        if (sessionStorage.getItem("fixture-support-fail") === "true")
          throw new ConvexError({
            code: "SUPPORT_INPUT_INVALID",
            message: "Tell us a little more about what you need.",
          });
        return null;
      }
      sessionStorage.setItem("event-intake-review-command", name);
      sessionStorage.setItem(
        "event-intake-review-count",
        String(Number(sessionStorage.getItem("event-intake-review-count") ?? "0") + 1),
      );
      if (sessionStorage.getItem("event-intake-review-defer") === "true")
        await waitForRelease("event-intake-review-release");
      sessionStorage.setItem("event-intake-revision-submission", JSON.stringify(args));

      return saveRevision(name, args);
    },
  } as unknown as ConvexReactClient;

  async function prepareDiscordSource(args: unknown) {
    sessionStorage.setItem("fixture-personal-preparation-input", JSON.stringify(args));
    sessionStorage.setItem(
      "fixture-personal-preparations",
      String(Number(sessionStorage.getItem("fixture-personal-preparations") ?? "0") + 1),
    );
    if (sessionStorage.getItem("fixture-personal-fail-once")) {
      sessionStorage.removeItem("fixture-personal-fail-once");
      personalStatus = "failed";
      listeners.forEach((listener) => listener());
      return Response.json({ status: 502 }, { status: 502 });
    }
    if (sessionStorage.getItem("fixture-personal-preparation-defer")) {
      sessionStorage.removeItem("fixture-personal-preparation-defer");
      personalStatus = "processing";
      personalExpiresAt = Date.now() + 1000;
      listeners.forEach((listener) => listener());
      await waitForRelease("release-personal-preparation");
    }
    if (sourceMode === "discord-delayed") {
      delayedDraft = draft;
      window.addEventListener(
        "release-personal-draft",
        () => {
          delayedDraft = undefined;
          listeners.forEach((listener) => listener());
        },
        { once: true },
      );
    }
    personalStatus = "ready";
    sessionStorage.setItem("fixture-personal-prepared", "true");
    draft = { ...draft, artworkSourceId: "poster-1", artworkAssetId: "art" };
    sessionStorage.setItem("fixture-artwork-source", "poster-1");
    sessionStorage.setItem("fixture-artwork", "selected");
    if (sessionStorage.getItem("fixture-personal-fail-after-adoption")) {
      sessionStorage.removeItem("fixture-personal-fail-after-adoption");
      personalStatus = "failed";
      refresh({ posterSourceId: "poster-1" });
      return Response.json({ status: 429 }, { status: 429 });
    }
    refresh({
      posterSourceId: "poster-1",
      tentative: {
        title: "Harbor Sessions",
        communitySlug: "afterglow",
        eventDate: "2026-12-01",
        timezone: "UTC",
        start: { time: "22:00" },
      },
    });
    if (sourceMode === "discord-lineup") {
      refresh({
        tentative: {
          title: "Harbor Sessions",
          communitySlug: "afterglow",
          eventDate: "2027-11-06",
          timezone: null,
          lineup: [
            {
              clientKey: "first",
              position: 0,
              performerLabel: "First DJ",
              start: { time: "23:00", dayOffset: 0 },
            },
            {
              clientKey: "second",
              position: 1,
              performerLabel: "Second DJ",
              start: { time: "01:30", dayOffset: 1 },
            },
          ],
        },
        questions: ["lineup.0.start: date_timezone_required", "lineup.1.start: date_timezone_required"],
      });
    }
    if (sourceMode === "discord-contribution")
      refresh({
        communitySlug: "afterglow",
        title: "Harbor Sessions",
        eventDate: "2026-12-01",
        timezone: "UTC",
        start: { time: "22:00" },
        tentative: null,
      });
    return Response.json({ ...draft, preparationStatus: "ready" });
  }

  function canComplete(args: PosterRequest) {
    return !(
      args.expectedVersion !== undefined &&
      args.expectedVersion !== version &&
      !(
        completion &&
        completion.sourceId === args.posterAssetId &&
        completion.version === version &&
        args.expectedVersion === version - 1
      )
    );
  }

  async function completePosterUpload(args: PosterRequest) {
    if (sourceMode === "completion-delay") await waitForRelease("release-poster-completion");
    if (sourceMode === "derivative-failure" && !sessionStorage.getItem("fixture-derivative-failed")) {
      sessionStorage.setItem("fixture-derivative-failed", "true");
      return Response.json({}, { status: 503 });
    }

    if (!canComplete(args)) return Response.json({}, { status: 409 });

    if (!draft.artworkSourceId && fields.posterSourceId === args.posterAssetId) {
      draft = { ...draft, artworkSourceId: args.posterAssetId, artworkAssetId: "art" };
      sessionStorage.setItem("fixture-artwork-source", args.posterAssetId);
      refresh({});
      completion = { sourceId: args.posterAssetId, version };
    }
    if (sourceMode === "completion-response-lost" && !droppedCompletion) {
      droppedCompletion = true;
      throw new TypeError("Failed to fetch");
    }
    return Response.json({
      posterAssetId: args.posterAssetId,
      version,
      artworkAssetId: draft.artworkSourceId === args.posterAssetId ? "art" : undefined,
    });
  }

  function selectArtwork(args: PosterRequest) {
    if (args.expectedVersion !== version) return Response.json({}, { status: 409 });
    const sourceId = args.posterAssetId;
    draft = { ...draft, artworkAssetId: sourceId ? "art" : undefined, artworkSourceId: sourceId ?? undefined };
    if (sourceId) sessionStorage.setItem("fixture-artwork-source", sourceId);
    else sessionStorage.removeItem("fixture-artwork-source");
    refresh({});
    sessionStorage.setItem("fixture-artwork", "selected");
    return Response.json({ artworkAssetId: sourceId ? "art" : null, artworkSourceId: sourceId, version });
  }

  const transport: typeof fetch = (input, init) => {
    try {
      if (String(input).endsWith("/fixture-upload")) {
        if (sourceMode === "upload-stale") refresh({ venueLabel: "Changed elsewhere" });
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      const { operation, input: args } = JSON.parse(String(init?.body));
      if ("actorUserId" in args) throw new Error("Browser actor forbidden");
      switch (operation) {
        case "discord_source_prepare":
          return prepareDiscordSource(args);

        case "poster_upload_begin":
          return Promise.resolve(beginPosterUpload());

        case "poster_upload_complete":
          return completePosterUpload(args);

        case "poster_read":
          return readPoster(args, sourceMode);

        case "artwork_select":
          return Promise.resolve(selectArtwork(args));

        case "extract":
          return extractSource(args, sourceMode, refresh);

        default:
          throw new Error("Unexpected fixture operation");
      }
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return { client, refresh, transport };
}
