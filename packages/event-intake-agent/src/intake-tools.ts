import { createIntakeTimeTools, intakeTimeTools } from "./time-tools";
import { type EventIntakeFields } from "../../api-contracts/src/event-intake";
import { type EventIntakeAgentInput, type EventListRow, type EventIntakeAgentDependencies } from "./index";
import { resolveIntakeLocalTime } from "./intake-validation";

export type Authority = Awaited<ReturnType<EventIntakeAgentDependencies["authorize"]>>;

export function createToolContext(
  input: EventIntakeAgentInput,
  deps: EventIntakeAgentDependencies,
  authority: Authority,
) {
  const people = new Set<string>(),
    communities = new Set<string>(),
    events = new Set<string>();
  const listEvents = input.context && deps.list_events,
    getEvent = input.context && deps.get_event;
  const timeSources = (deps.timeSources ?? authority.timeSources ?? []).filter(
    (source) => source.text.trim() && input.sourceText?.includes(source.text),
  );
  const eventTimeContexts = new Map<string, EventIntakeFields>();
  const timeTools = createIntakeTimeTools(input.sourceText ?? "", timeSources);
  return { people, communities, events, listEvents, getEvent, timeSources, eventTimeContexts, timeTools };
}
export type ToolContext = ReturnType<typeof createToolContext>;

type ToolArguments = Record<string, unknown>;

function searchArguments(args: ToolArguments): { query: string; limit: number } {
  if (
    !args ||
    Object.keys(args).sort().join(",") !== "limit,query" ||
    typeof args.query !== "string" ||
    args.query.length < 1 ||
    args.query.length > 120 ||
    typeof args.limit !== "number" ||
    !Number.isInteger(args.limit) ||
    args.limit < 1 ||
    args.limit > 5
  )
    throw new Error("invalid_tool");
  return { query: args.query, limit: args.limit };
}
function matchRows(
  rows: Awaited<ReturnType<EventIntakeAgentDependencies["search_people"]>>,
  limit: number,
  allowed: Set<string>,
) {
  return rows
    .slice(0, limit)
    .filter(
      (row) => typeof row.slug === "string" && row.slug.length <= 64 && typeof row.displayName === "string",
    )
    .map((row) => {
      allowed.add(row.slug);
      return { slug: row.slug, displayName: row.displayName.slice(0, 120) };
    });
}

function localTime(args: ToolArguments) {
  if (
    !args ||
    Object.keys(args).sort().join(",") !== "date,time,zone" ||
    [args.date, args.time, args.zone].some((value) => typeof value !== "string" || value.length > 64)
  )
    throw new Error("invalid_tool");
  try {
    return { instants: resolveIntakeLocalTime(args.date as string, args.time as string, args.zone as string) };
  } catch {
    return { instants: [], reason: "invalid_or_unresolved_time" };
  }
}

function eventLimit(args: ToolArguments) {
  if (
    !args ||
    Object.keys(args).join(",") !== "limit" ||
    typeof args.limit !== "number" ||
    !Number.isInteger(args.limit) ||
    args.limit < 1 ||
    args.limit > 40
  )
    throw new Error("invalid_tool");
  return args.limit;
}
function eventRows(rows: EventListRow[], limit: number, events: Set<string>) {
  return rows
    .slice(0, limit)
    .filter((row) => typeof row.slug === "string" && row.slug.length <= 64)
    .map((row) => {
      events.add(row.slug);
      return {
        slug: row.slug,
        title: row.title.slice(0, 120),
        eventDate: row.eventDate,
        start: row.start,
        lineupSummary: row.lineupSummary.slice(0, 200),
      };
    });
}

function requestedSlug(args: ToolArguments) {
  if (
    !args ||
    Object.keys(args).join(",") !== "slug" ||
    typeof args.slug !== "string" ||
    args.slug.length < 1 ||
    args.slug.length > 64
  )
    throw new Error("invalid_tool");
  return args.slug;
}

export type ToolCall = { arguments: unknown; call_id: unknown; name: string };

function parseCallArguments(call: ToolCall): ToolArguments {
  if (typeof call.arguments !== "string" || call.arguments.length > 1500 || typeof call.call_id !== "string")
    throw new Error("invalid_tool");
  return JSON.parse(call.arguments);
}

export async function callIntakeTool(call: ToolCall, deps: EventIntakeAgentDependencies, context: ToolContext) {
  const { timeTools, people, communities, events, listEvents, getEvent, eventTimeContexts } = context;
  const args = parseCallArguments(call);
  if (call.name === "search_people" || call.name === "search_communities") {
    const { query, limit } = searchArguments(args);
    const rows = await deps[call.name](query, limit);
    const allowed = call.name === "search_people" ? people : communities;
    return matchRows(rows, limit, allowed);
  }
  if (intakeTimeTools.some((tool) => tool.name === call.name)) return await timeTools.call(call.name, args);
  if (call.name === "resolve_local_time") return localTime(args);
  if (call.name === "list_events" && listEvents) {
    const limit = eventLimit(args);
    return eventRows(await listEvents(limit), limit, events);
  }
  if (call.name === "get_event" && getEvent) {
    const slug = requestedSlug(args);
    const event = events.has(slug) ? await getEvent(slug) : null;
    if (event) eventTimeContexts.set(slug, event);
    return events.has(slug) ? { event } : { event: null, reason: "unlisted_event" };
  }
  throw new Error("invalid_tool");
}
