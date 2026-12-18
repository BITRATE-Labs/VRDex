import type { EventIntakePatch } from "../../../../../../packages/api-contracts/src/event-intake";

export function initialFields(correction: boolean, sourceMode?: string, personalMode?: boolean, held?: string) {
  let fields: EventIntakePatch = {
    communitySlug: "afterglow",
    title: "Original title",
    eventDate: "2027-07-15",
    timeTba: true,
    venueLabel: "Original venue",
  };
  if (correction)
    fields.lineup =
      typeof sessionStorage !== "undefined" && sessionStorage.getItem("fixture-shared-correction")
        ? [
            {
              clientKey: "shared",
              position: 0,
              performerLabel: "Aurora and Kite",
              performers: [{ label: "Aurora" }, { label: "Kite" }],
            },
          ]
        : [{ clientKey: "private-person", position: 0, performerLabel: "Private performer" }];
  if (sourceMode) fields = {};
  if (personalMode) fields = { sourceText: "Harbor Sessions Friday, JustIvy 22:00 UTC" };
  const heldImport = { communitySlug: "afterglow", title: "Held night", eventDate: "2027-07-15" };
  if (held === "held")
    fields = { ...fields, timeTba: false, timezone: "UTC", start: { time: "20:00", dayOffset: 0 } };
  if (held === "held-date-only") fields = { tentative: heldImport };
  if (held === "held-cleared-start") fields = { ...fields, timeTba: false };
  if (held === "held-redated")
    fields = {
      communitySlug: "afterglow",
      title: "Held night",
      eventDate: "2027-07-16",
      tentative: { ...heldImport, timezone: "UTC", start: { time: "20:00", dayOffset: 0 } },
    };
  if (held === "held-tentative-start")
    fields = { tentative: { ...heldImport, timezone: "UTC", start: { time: "20:00", dayOffset: 0 } } };

  return fields;
}

export function waitForRelease(event: string) {
  return new Promise<void>((resolve) => window.addEventListener(event, () => resolve(), { once: true }));
}

export function beginPosterUpload() {
  const count = Number(sessionStorage.getItem("fixture-upload-count") ?? "0") + 1;
  sessionStorage.setItem("fixture-upload-count", String(count));
  return Response.json({
    posterAssetId: `poster-${count}`,
    expiresAt: Date.now() + 60000,
    transfer: { method: "POST", url: `${location.origin}/fixture-upload`, fields: {}, fileField: "file" },
  });
}

export async function readPoster(args: { posterAssetId: string }, sourceMode?: string) {
  if (sourceMode === "preview-failure") return Response.json({}, { status: 503 });
  if (sourceMode === "replacement-delay" && args.posterAssetId === "poster-2")
    await waitForRelease("release-poster-preview");
  const response = await fetch("/test-media/event-poster.png");
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    void response.blob().then((blob) => reader.readAsDataURL(blob));
  });
  return Response.json({ dataUrl: `${dataUrl}#${args.posterAssetId}` });
}

export async function extractSource(
  args: unknown,
  sourceMode: string | undefined,
  refresh: (patch: EventIntakePatch) => void,
) {
  if (sourceMode === "extraction-delay") await waitForRelease("release-extraction");
  sessionStorage.setItem("fixture-extraction", JSON.stringify(args));
  if (sourceMode === "stale") refresh({ venueLabel: "Changed elsewhere" });
  return Response.json({
    event: {
      title: sourceMode === "poster" ? null : "Afterglow Night",
      communitySlug: null,
      eventDate: null,
      start: null,
      end: null,
      startDate: null,
      endDate: null,
      timezone: null,
      venueLabel: null,
      summary: null,
      sourceUrl: null,
    },
    lineup: [],
    evidence: [
      { fieldPath: "event.title", origin: "text", excerpt: "Afterglow Night", assessment: "explicit" },
    ],
    questions: [
      {
        fieldPath: sourceMode === "poster" ? "source" : "timezone",
        reason: sourceMode === "poster" ? "disabled" : "Which time zone?",
        alternatives: [],
      },
    ],
    decision: { kind: "new" },
  });
}
