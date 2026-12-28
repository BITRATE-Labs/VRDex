import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { collectTemporalAgentContext } from '../deterministic';
import { TemporalPlanPlannerSchema, type TemporalPlanPlannerOutput } from '../plan-ir';
import type { TemporalParseRequest, TemporalParseResponse, TemporalAgentTraceStep, TemporalMethod } from '../types';
import { planIrSystemPrompt } from './agent-prompts';
import { parsePredictedPlanIr } from './endpoint-contract';
import { validateFinalAnswer, responseFromRejectedFinalValidation } from './final-validation';
import {
  nowMs,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENAI_REASONING_EFFORT,
  elapsedMs,
  recordFinalValidation,
  appendTrace,
  errorMessage,
  reindexTrace,
  type TemporalGraphOptions,
} from './graph-context';
import { createLangfuseHandler, createChatModel, getLangfuseTraceId, summarizeValue } from './model';
import { formatEndpointPlanPrompt, invokePlanIrEndpoint, planIrEndpointUrl } from './plan-endpoint';
import { normalizeTemporalPlan, executeTemporalPlan } from './plan-execution';
import {
  responseFromFailedPlanIr,
  selectRange,
  selectCandidate,
  executeTemporalPlanPlannerOutput,
  type PlanSelection,
} from './plan-results';
import { responseFromEnrichedCandidate } from './response';
import { applySemanticConsistencyGateIfConfigured } from './semantic-consistency';

export async function runPlanIrPath(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  if (!options.openaiApiKey) {
    return responseFromFailedPlanIr('Plan IR requires an OpenAI API key.', [], 0, 0, 0);
  }

  const planStartedAt = nowMs();
  const modelName = options.openaiModel ?? DEFAULT_OPENAI_MODEL;
  const reasoningEffort = options.openaiReasoningEffort ?? DEFAULT_OPENAI_REASONING_EFFORT;
  const trace: TemporalAgentTraceStep[] = [];
  const agentContext = collectTemporalAgentContext(request);
  const langfuseHandler = await createLangfuseHandler(options, request);
  const callbacks = langfuseHandler === null ? undefined : [langfuseHandler];
  const model = createChatModel(options.openaiApiKey, modelName, reasoningEffort);
  const planner = model.withStructuredOutput(TemporalPlanPlannerSchema);
  const system = planIrSystemPrompt(request, agentContext);
  const human = JSON.stringify({ text: request.text, calendarContext: request.calendarContext });

  let firstLlmResponseMs: number | undefined;
  let firstCandidateMs: number | undefined;
  const attachPlanDebug = (response: TemporalParseResponse) => {
    response.debug = response.debug ?? {};
    response.debug.model = modelName;
    response.debug.reasoningEffort = reasoningEffort;
    response.debug.trace = response.debug.trace ?? trace;
    if (firstLlmResponseMs !== undefined) {
      response.debug.firstLlmResponseMs = firstLlmResponseMs;
    }
    if (firstCandidateMs !== undefined) {
      response.debug.firstCandidateMs = firstCandidateMs;
    }
    response.debug.finalResponseMs = elapsedMs(planStartedAt);
    const traceId = getLangfuseTraceId(langfuseHandler);
    if (traceId !== undefined) {
      response.debug.langfuseTraceId = traceId;
    }
  };

  const llmStartedAt = nowMs();
  const planResult = await planner.invoke([
    new SystemMessage(system),
    new HumanMessage(human),
  ], callbacks === undefined ? undefined : { callbacks, runName: 'temporal-plan-ir' });
  firstLlmResponseMs = elapsedMs(planStartedAt);
  trace.push({
    index: trace.length + 1,
    type: 'llm',
    name: 'plan_ir_planner',
    durationMs: elapsedMs(llmStartedAt),
    input: {
      messageCount: 2,
      systemPromptChars: system.length,
      totalMessageChars: system.length + human.length,
    },
    output: summarizeValue(planResult),
  });

  const plans = (planResult.plans ?? []).map(normalizeTemporalPlan);
  if (planResult.outcome === 'no_plan' || plans.length === 0) {
    const response = responseFromFailedPlanIr(planResult.reason, trace, 0, 0, 1, getLangfuseTraceId(langfuseHandler));
    attachPlanDebug(response);
    return response;
  }

  const executions = await Promise.all(plans.map((plan, index) => executeTemporalPlan(plan, index, request, options)));
  for (const execution of executions) {
    appendTrace(trace, execution.trace);
  }

  const toolPasses = executions.reduce((total, execution) => total + execution.toolPasses, 0);
  const selection: PlanSelection = {
    executions, planResult, trace, method: 'agent+plan', request, toolPasses, planner: { handler: langfuseHandler },
  };
  const result = selectRange(selection, plans) ?? selectCandidate(selection);
  if (result.count > 0) {
    firstCandidateMs = executions.reduce((min, execution) => {
      if (execution.firstCandidateMs === undefined) {
        return min;
      }
      return min === undefined ? execution.firstCandidateMs : Math.min(min, execution.firstCandidateMs);
    }, undefined as number | undefined);
  }
  if ('response' in result) {
    attachPlanDebug(result.response);
    return result.response;
  }
  const { candidate: selected, count } = result;

  const finalValidationStartedAt = nowMs();
  const finalValidation = await validateFinalAnswer(model, request, selected.enriched, selected.plan.rationale, trace, callbacks);
  recordFinalValidation(trace, 'plan_ir_final_validation', finalValidationStartedAt, finalValidation);
  if (!finalValidation.accepted) {
    const response = responseFromRejectedFinalValidation(
      selected.enriched,
      finalValidation,
      count,
      toolPasses,
      1,
      trace,
      'agent+plan',
      getLangfuseTraceId(langfuseHandler),
    );
    attachPlanDebug(response);
    return response;
  }

  const response = responseFromEnrichedCandidate(
    selected.enriched,
    'agent+plan',
    Math.min(0.9, Math.max(0.5, finalValidation.confidence, selected.plan.confidence)),
    selected.plan.rationale,
    count,
    toolPasses,
    1,
    trace,
    finalValidation,
    getLangfuseTraceId(langfuseHandler),
    request.text,
  );
  attachPlanDebug(response);
  return response;
}

export async function runEndpointPlanIrPath(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  const endpoint = options.planIrEndpoint;
  if (endpoint === undefined) {
    return responseFromFailedPlanIr('Plan IR endpoint is not configured.', [], 0, 0, 0);
  }

  const prompt = formatEndpointPlanPrompt(request, endpoint.instructionPreset, endpoint.promptFormat);
  const planningStartedAt = nowMs();
  const completion = await invokePlanIrEndpoint(endpoint, prompt);
  const planningDurationMs = elapsedMs(planningStartedAt);
  let planResult: TemporalPlanPlannerOutput;
  try {
    planResult = parsePredictedPlanIr(completion.content);
  } catch (error) {
    throw new Error(`Endpoint Plan-IR parse failed: ${errorMessage(error)}. Content preview: ${completion.content.slice(0, 1000)}`);
  }

  const executionOptions: Pick<TemporalGraphOptions, 'features' | 'implementations'> & {
    method?: TemporalMethod;
    modelName?: string;
    planningDurationMs?: number;
  } = {
    implementations: options.implementations,
    method: 'agent+plan',
    modelName: endpoint.model,
    planningDurationMs,
  };
  if (options.features !== undefined) {
    executionOptions.features = options.features;
  }
  const response = await executeTemporalPlanPlannerOutput(
    planResult,
    request,
    executionOptions,
  );
  const llmTrace: TemporalAgentTraceStep = {
    index: 1,
    type: 'llm',
    name: 'local_endpoint_plan',
    durationMs: planningDurationMs,
    input: {
      endpoint: planIrEndpointUrl(endpoint),
      totalMessageChars: prompt.length,
      instructionPreset: endpoint.instructionPreset,
      api: endpoint.api,
      promptFormat: endpoint.promptFormat,
    },
    output: summarizeValue({ content: completion.content, finishReason: completion.finishReason, usage: completion.usage }),
  };
  response.debug = response.debug ?? {};
  response.debug.instructionPreset = endpoint.instructionPreset;
  response.debug.promptFormat = endpoint.promptFormat;
  response.debug.firstLlmResponseMs = planningDurationMs;
  response.debug.trace = reindexTrace([llmTrace, ...(response.debug.trace ?? [])]);
  return applySemanticConsistencyGateIfConfigured(request, response, options, {
    solverStage: 'local_endpoint_plan_ir',
    modelName: endpoint.model,
    planResult,
    endpointCompletion: completion,
  });
}
