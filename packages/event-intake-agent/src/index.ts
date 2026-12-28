import { type IntakeTimeSource } from "./time-tools";
import { resolveLineupPeople, type LineupLookup } from "./lineup";
import {
  EventIntakeCandidateSchema,
  type EventIntakeCandidate,
  type EventIntakeDecision,
  type EventIntakeFields,
} from "../../api-contracts/src/event-intake";
import { validateIntake } from "./intake-validation";
import { type Authority, createToolContext, type ToolCall, callIntakeTool } from "./intake-tools";
import {
  toolBudget,
  turnBudget,
  intakeTools,
  sourceContent,
  includePoster,
  appendTimeFacts,
  intakeRequest,
} from "./intake-request";

type PublicMatch = { slug: string; displayName: string };
export type EventIntakeTrigger = "web" | "mcp" | "discord" | "connector";
export type EventIntakeRunContext = {
  trigger: EventIntakeTrigger;
  communitySlug?: string;
  connectorId?: string;
  mode?: "hold" | "autopublish"; // copied into EventIntakeRunMeta.mode by the agent
  priorEvents?: Array<{ sourceMessageId: string; eventSlug: string }>;
};
export type EventIntakeAgentInput = {
  draftId: string;
  sourceText?: string;
  posterAssetId?: string;
  context?: EventIntakeRunContext;
};
export type EventListRow = {
  slug: string;
  title: string;
  eventDate: string | null;
  start: string | null;
  lineupSummary: string;
};
export type EventIntakeAgentDependencies = {
  authorize: (
    input: EventIntakeAgentInput,
    reserveQuota: boolean,
  ) => Promise<{
    actorUserId: string;
    version: number;
    privateSource?: boolean;
    timeSources?: IntakeTimeSource[];
  }>;
  timeSources?: IntakeTimeSource[];
  search_people: (query: string, limit: number) => Promise<PublicMatch[]>;
  search_communities: (query: string, limit: number) => Promise<PublicMatch[]>;
  list_events?: (limit: number) => Promise<EventListRow[]>;
  get_event?: (slug: string) => Promise<EventIntakeFields | null>;
  readPoster?: (posterAssetId: string) => Promise<string>;
  apiKey?: string;
  enabled?: boolean;
  model?: string;
  fetchImplementation?: typeof fetch;
  sink?: EventIntakeSink;
};
export type EventIntakeRunMeta = {
  trigger: EventIntakeTrigger;
  actorUserId: string;
  draftId: string;
  connectorId?: string;
  communitySlug?: string;
  mode?: "hold" | "autopublish";
};
export type EventIntakeGeneration = {
  turn: number;
  model: string;
  request: unknown;
  response: unknown;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
};
export type EventIntakeRunResult = {
  reason: string;
  decision?: EventIntakeDecision;
  turns: number;
  toolCalls: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
};
export type EventIntakeRunHandle = {
  generation(turn: EventIntakeGeneration): void;
  lookup?(lookup: LineupLookup): void;
  end(result: EventIntakeRunResult): Promise<void>;
};
export type EventIntakeSink = { start(meta: EventIntakeRunMeta): EventIntakeRunHandle };
export { composeSinks, createLangfuseSink, createPostHogSink } from "./sinks";
// One cap for every sink: a stalled sink end must not hold the extraction response.
const SINK_END_TIMEOUT_MS = 5_000;
// USD per million tokens, standard tier, short context, from https://developers.openai.com/api/docs/pricing (checked 2026-11-03).
export const EVENT_INTAKE_MODEL_PRICES: Record<string, { inputPerMillion: number; outputPerMillion: number }> =
  {
    "gpt-6-luna": { inputPerMillion: 0.1, outputPerMillion: 0.5 },
    "gpt-5.6-luna": { inputPerMillion: 0.2, outputPerMillion: 1.2 },
  };
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const price = EVENT_INTAKE_MODEL_PRICES[model];
  return price
    ? (inputTokens * price.inputPerMillion + outputTokens * price.outputPerMillion) / 1_000_000
    : null;
}

export { resolveIntakeLocalTime } from "./intake-validation";

function fallback(reason: string): EventIntakeCandidate {
  const schema = EventIntakeCandidateSchema.shape.event;
  const fields = Object.fromEntries(schema.keyof().options.map((field) => [field, null]));
  return {
    event: schema.parse(fields),
    lineup: [],
    evidence: [],
    questions: [{ fieldPath: "source", reason, alternatives: [] }],
    decision: { kind: "new" },
  };
}

function checkInput(input: EventIntakeAgentInput) {
  if (
    !input.draftId ||
    (input.sourceText?.length ?? 0) > 12_000 ||
    (!input.sourceText?.trim() && !input.posterAssetId)
  )
    throw new Error("EXTRACTION_INPUT_INVALID");
}

function startSink(input: EventIntakeAgentInput, deps: EventIntakeAgentDependencies, authority: Authority) {
  const { context } = input;
  const meta: EventIntakeRunMeta = {
    trigger: context?.trigger ?? "web",
    actorUserId: authority.actorUserId,
    draftId: input.draftId,
    ...(context?.connectorId ? { connectorId: context.connectorId } : {}),
    ...(context?.communitySlug ? { communitySlug: context.communitySlug } : {}),
    ...(context?.mode ? { mode: context.mode } : {}),
  };
  let handle: EventIntakeRunHandle | undefined;
  try {
    handle = deps.sink?.start(meta);
  } catch {
    /* sinks never affect a run */
  }
  return handle;
}

type Usage = { turns: number; toolCalls: number; inputTokens: number; outputTokens: number };
function recordGeneration(
  usage: Usage,
  model: string,
  body: string,
  data: { usage?: { input_tokens?: unknown; output_tokens?: unknown } },
  latencyMs: number,
  authority: Authority,
  handle?: EventIntakeRunHandle,
) {
  const turnInput = Number(data.usage?.input_tokens ?? 0),
    turnOutput = Number(data.usage?.output_tokens ?? 0);
  usage.inputTokens += turnInput;
  usage.outputTokens += turnOutput;
  if (handle)
    try {
      handle.generation({
        turn: usage.turns,
        model,
        request: authority.privateSource
          ? undefined
          : JSON.parse(body, function (this: { type?: unknown }, key, value) {
              return key === "image_url" && this.type === "input_image" ? "[image]" : value;
            }),
        response: authority.privateSource ? undefined : data,
        inputTokens: turnInput,
        outputTokens: turnOutput,
        latencyMs,
      });
    } catch {
      /* sinks never affect a run */
    }
}

function readOutput(data: { status?: unknown; output?: unknown }) {
  if (data.status !== "completed" || !Array.isArray(data.output)) throw new Error("incomplete_response");
  if (
    data.output.some((item: { content?: { type: string }[] }) =>
      item.content?.some((part) => part.type === "refusal"),
    )
  )
    throw new Error("refusal");
  const calls = data.output.filter((item: { type: string }) => item.type === "function_call");
  return { output: data.output, calls: calls as ToolCall[] };
}
function parseCandidate(output: unknown[]) {
  const parts = output.flatMap(
    (item) => (item as { content?: { type: string; text?: string }[] }).content ?? [],
  );
  const text = parts
    .filter((part: { type: string }) => part.type === "output_text")
    .map((part) => part.text)
    .join("");
  return EventIntakeCandidateSchema.parse(JSON.parse(text));
}

function failureReason(error: unknown) {
  const code = error instanceof Error ? error.message : "provider_failure";
  return [
    "provider_failure",
    "incomplete_response",
    "refusal",
    "tool_budget",
    "invalid_tool",
    "invalid_poster",
    "temporal_runtime_unavailable",
  ].includes(code)
    ? code
    : "invalid_response";
}

function startRun(input: EventIntakeAgentInput, deps: EventIntakeAgentDependencies, authority: Authority) {
  const started = Date.now(),
    model = deps.model ?? process.env.VRDEX_EVENT_INTAKE_MODEL ?? "gpt-6-luna";
  const handle = startSink(input, deps, authority);
  const usage: Usage = { turns: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  const context = createToolContext(input, deps, authority);
  const runTools = intakeTools(context);
  const messages: unknown[] = [];
  return { started, model, handle, usage, context, runTools, messages };
}

async function requestTurn(
  input: EventIntakeAgentInput,
  deps: EventIntakeAgentDependencies,
  apiKey: string,
  authority: Authority,
  run: ReturnType<typeof startRun>,
) {
  const { model, usage, messages, runTools, handle } = run;
  usage.turns++;
  const request = intakeRequest(model, input, authority, messages, runTools, usage.toolCalls);
  const body = JSON.stringify(request),
    sent = Date.now();
  const response = await (deps.fetchImplementation ?? fetch)("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(20_000),
    body,
  });
  if (!response.ok) throw new Error("provider_failure");
  const raw = await response.text(),
    latencyMs = Date.now() - sent;
  if (raw.length > 160_000) throw new Error("invalid_response");
  const data = JSON.parse(raw);
  recordGeneration(usage, model, body, data, latencyMs, authority, handle);
  return readOutput(data);
}

function providerConfig(deps: EventIntakeAgentDependencies) {
  const apiKey = deps.apiKey ?? process.env.OPENAI_API_KEY;
  const enabled = deps.enabled ?? process.env.VRDEX_EVENT_INTAKE_AI_ENABLED === "true";
  return { apiKey, enabled };
}

function nextToolCall(calls: ToolCall[], usage: Usage) {
  if (calls.length !== 1 || usage.toolCalls >= toolBudget) throw new Error("tool_budget");
  return calls[0];
}

// Dependencies are server-owned closures, never accepted from request JSON.
export async function extractEventIntake(
  input: EventIntakeAgentInput,
  deps: EventIntakeAgentDependencies,
): Promise<EventIntakeCandidate> {
  checkInput(input);
  const { apiKey, enabled } = providerConfig(deps);
  const authority = await deps.authorize(input, Boolean(enabled && apiKey));
  if (!enabled || !apiKey) return fallback("extraction_unavailable");
  const run = startRun(input, deps, authority);
  const { started, model, handle, usage, context, messages } = run;
  let reason = "success",
    decision: EventIntakeDecision | undefined;
  try {
    const content = sourceContent(input);
    if (input.posterAssetId) {
      const image = await deps.readPoster?.(input.posterAssetId);
      includePoster(content, image);
    }
    appendTimeFacts(content, input, context.timeSources);
    messages.push({ role: "user", content });
    while (usage.turns < turnBudget) {
      const { output, calls } = await requestTurn(input, deps, apiKey, authority, run);
      if (calls.length) {
        const call = nextToolCall(calls, usage);
        const toolResult = await callIntakeTool(call, deps, context);
        usage.toolCalls++;
        messages.push(...output, {
          type: "function_call_output",
          call_id: call.call_id,
          output: JSON.stringify(toolResult),
        });
        continue;
      }
      const result = validateIntake(parseCandidate(output), input, context);
      await resolveLineupPeople(
        result,
        deps.search_people,
        authority.privateSource ? undefined : (lookup) => handle?.lookup?.(lookup),
      );
      decision = result.decision;
      return EventIntakeCandidateSchema.parse(result);
    }
    throw new Error("tool_budget");
  } catch (error) {
    reason = failureReason(error);
    return fallback(reason);
  } finally {
    const { turns, toolCalls, inputTokens, outputTokens } = usage;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        handle?.end({
          reason,
          ...(reason === "success" ? { decision } : {}),
          turns,
          toolCalls,
          durationMs: Date.now() - started,
          inputTokens,
          outputTokens,
          costUsd: estimateCostUsd(model, inputTokens, outputTokens),
        }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SINK_END_TIMEOUT_MS);
        }),
      ]);
    } catch {
      /* sinks never affect a run */
    } finally {
      clearTimeout(timer);
    }
  }
}
