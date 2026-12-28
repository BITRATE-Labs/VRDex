import { candidateToEpoch } from '../deterministic';
import type { TemporalPlanPlannerOutput, TemporalPlan } from '../plan-ir';
import type { TemporalParseRequest, TemporalMethod, TemporalParseResponse, TemporalAgentTraceStep, EnrichedCandidate } from '../types';
import { runAmbiguityPolicy, responseFromAmbiguityPolicy } from './ambiguity';
import { nowMs, elapsedMs, appendTrace, ensureGenerationId, type TemporalGraphOptions, type LangfuseHandler } from './graph-context';
import { getLangfuseTraceId } from './model';
import { normalizeTemporalPlan, executeTemporalPlan, type PlanExecution } from './plan-execution';
import { isTimeRangePlan, type PlanRangeResult } from './plan-types';
import {
  responseFromQuestionOnlyPlanClarification,
  rangeKey,
  compactRangeResult,
  responseFromEnrichedRange,
  canUseForPlanClarification,
  compactEnrichedCandidate,
  responseFromEnrichedCandidate,
  uniqueAlternativesByEpoch,
  alternativeFromEnrichedCandidate,
  alternativeFromEnrichedRange,
  rangeAlternativeSortKey,
} from './response';
import { applySemanticConsistencyGateIfConfigured } from './semantic-consistency';

export async function executeTemporalPlanPlannerOutput(
  planResult: TemporalPlanPlannerOutput,
  request: TemporalParseRequest,
  options: Pick<TemporalGraphOptions, 'features' | 'implementations' | 'openaiApiKey' | 'openaiModel' | 'openaiReasoningEffort' | 'langfuse'> & {
    method?: TemporalMethod;
    modelName?: string;
    planningDurationMs?: number;
  },
): Promise<TemporalParseResponse> {
  const startedAt = nowMs();
  const trace: TemporalAgentTraceStep[] = [];
  const method = options.method ?? 'agent+plan';
  const plans = (planResult.plans ?? []).map(normalizeTemporalPlan);

  const early = responseBeforePlanExecution(planResult, plans, trace, method);
  if (early !== undefined) {
    attachPlanExecutionDebug(early, startedAt, options.modelName, options.planningDurationMs);
    return early;
  }

  const graphOptions: TemporalGraphOptions = {
    implementations: options.implementations,
  };
  if (options.features !== undefined) {
    graphOptions.features = options.features;
  }

  const ambiguityPolicyStartedAt = nowMs();
  const ambiguityPolicyResult = await runAmbiguityPolicy(request, options.implementations, options.features);
  if (ambiguityPolicyResult !== null) {
    const response = responseFromAmbiguityPolicy(ambiguityPolicyResult, elapsedMs(ambiguityPolicyStartedAt));
    attachPlanExecutionDebug(response, startedAt, options.modelName, options.planningDurationMs);
    return response;
  }

  const executions = await Promise.all(plans.map((plan, index) => executeTemporalPlan(plan, index, request, graphOptions)));
  for (const execution of executions) {
    appendTrace(trace, execution.trace);
  }

  const toolPasses = executions.reduce((total, execution) => total + execution.toolPasses, 0);
  const selection = { executions, planResult, request, trace, method, toolPasses };
  const result = selectRange(selection, plans) ?? selectCandidate(selection);
  const response = 'response' in result ? result.response : resolvedPlanCandidate(result, selection);
  attachPlanExecutionDebug(response, startedAt, options.modelName, options.planningDurationMs);
  if ('response' in result && !result.selected) return response;
  return applySemanticConsistencyGateIfConfigured(request, response, {
    ...options,
  }, {
    solverStage: 'execute_plan_ir',
    ...(options.modelName === undefined ? {} : { modelName: options.modelName }),
    planResult,
  });
}

function responseBeforePlanExecution(
  planResult: TemporalPlanPlannerOutput,
  plans: TemporalPlan[],
  trace: TemporalAgentTraceStep[],
  method: TemporalMethod,
): TemporalParseResponse | undefined {
  if (planResult.outcome === 'clarification' && plans.length === 0 && planResult.clarificationQuestion !== null) {
    return responseFromQuestionOnlyPlanClarification(planResult.clarificationQuestion, planResult.reason, trace, method);
  }
  if (planResult.outcome === 'no_plan' || plans.length === 0) {
    return responseFromFailedPlanIr(planResult.reason, trace, 0, 0, 0);
  }
  return undefined;
}

export type PlanSelection = {
  executions: PlanExecution[];
  planResult: Pick<TemporalPlanPlannerOutput, 'outcome' | 'reason' | 'clarificationQuestion'>;
  trace: TemporalAgentTraceStep[];
  method: TemporalMethod;
  request: TemporalParseRequest;
  toolPasses: number;
  planner?: { handler: LangfuseHandler | null };
};

type SelectionResult = { response: TemporalParseResponse; selected: boolean; count: number };
type CandidateSelection = { candidate: { plan: TemporalPlan; enriched: EnrichedCandidate }; count: number };

function planAttempt({ planner }: PlanSelection): [number, string | undefined] {
  return planner === undefined ? [0, undefined] : [1, getLangfuseTraceId(planner.handler)];
}

function missingPlanOutput(selection: PlanSelection, count: number, kind: 'range' | 'candidate'): SelectionResult {
  const { executions, planResult, trace, toolPasses } = selection;
  const reason = selection.planner === undefined ? planResult.reason
    : planResult.reason || `Plan IR did not produce a validation-passing ${kind}.`;
  const errors = executions.map((execution) => execution.error).filter((error): error is string => error !== undefined);
  const response = responseFromFailedPlanIr([reason, ...errors].join(' '), trace, count, toolPasses, ...planAttempt(selection));
  return { response, selected: false, count };
}

export function selectRange(selection: PlanSelection, plans: TemporalPlan[]): SelectionResult | undefined {
  const { executions, planResult, trace, method, request, toolPasses } = selection;
  const ranges = executions.flatMap((execution) => (execution.ranges ?? []).map((range) => ({
    plan: execution.plan,
    planIndex: execution.planIndex,
    range,
  })));
  const finalizableRanges = ranges.filter((execution) => execution.range.finalizable);
  const count = ranges.length;
  if (count === 0 && !plans.some(isTimeRangePlan)) return undefined;
  if (finalizableRanges.length === 0) return missingPlanOutput(selection, count, 'range');

  const uniqueRangeKeys = [...new Set(finalizableRanges.map((execution) => rangeKey(execution.range)))];
  if (planResult.outcome === 'clarification' || uniqueRangeKeys.length > 1) {
    const response = responseFromRangePlanClarification(
      planResult.clarificationQuestion ?? 'Which time range did you mean?',
      finalizableRanges,
      trace,
      ranges.length,
      toolPasses,
      ...planAttempt(selection),
      request.text,
    );
    return { response, selected: true, count };
  }

  const selected = finalizableRanges[0]!;
  trace.push({
    index: trace.length + 1,
    type: 'router',
    name: 'plan_ir_select_range',
    output: { plan: selected.plan.label, range: compactRangeResult(selected.range, request.text) },
  });
  const [attempts, traceId] = planAttempt(selection);
  const response = responseFromEnrichedRange(
    selected.range,
    method,
    Math.min(0.9, Math.max(0.5, selected.plan.confidence)),
    selected.plan.rationale,
    ranges.length,
    toolPasses,
    attempts,
    trace,
    traceId,
    request.text,
  );
  return { response, selected: true, count };
}

export function selectCandidate(selection: PlanSelection): CandidateSelection | SelectionResult {
  const { executions, planResult, trace, request, toolPasses } = selection;
  const candidates = executions.flatMap((execution) => (execution.candidates ?? []).map((candidate) => ({
    plan: execution.plan,
    planIndex: execution.planIndex,
    enriched: candidate.enriched,
    label: candidate.label,
  })));
  const finalizable = candidates.filter((execution) => execution.enriched.finalizable);
  const clarificationCandidates = planResult.outcome === 'clarification'
    ? candidates.filter((execution) => canUseForPlanClarification(execution.enriched))
    : finalizable;
  const count = candidates.length;
  if (finalizable.length === 0 && clarificationCandidates.length <= 1) {
    return missingPlanOutput(selection, count, 'candidate');
  }

  const uniqueEpochs = [...new Set(finalizable.map((execution) => String(candidateToEpoch(execution.enriched.candidate))))];
  if (planResult.outcome === 'clarification' || uniqueEpochs.length > 1) {
    const response = responseFromPlanClarification(
      planResult.clarificationQuestion ?? 'Which interpretation did you mean?',
      planResult.outcome === 'clarification' ? clarificationCandidates : finalizable,
      trace,
      candidates.length,
      toolPasses,
      ...planAttempt(selection),
      request.text,
    );
    return { response, selected: true, count };
  }

  const selected = finalizable[0]!;
  trace.push({
    index: trace.length + 1,
    type: 'router',
    name: 'plan_ir_select_candidate',
    output: { plan: selected.plan.label, candidate: compactEnrichedCandidate(selected.enriched) },
  });
  return { candidate: selected, count };
}

function resolvedPlanCandidate(
  { candidate: selected, count }: CandidateSelection,
  { method, toolPasses, trace, request }: PlanSelection,
): TemporalParseResponse {
  return responseFromEnrichedCandidate(
    selected.enriched,
    method,
    Math.min(0.9, Math.max(0.5, selected.plan.confidence)),
    selected.plan.rationale,
    count,
    toolPasses,
    0,
    trace,
    undefined,
    undefined,
    request.text,
  );
}

function responseFromPlanClarification(
  question: string,
  executions: Array<{ plan: TemporalPlan; enriched: EnrichedCandidate; label?: string | undefined }>,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId: string | undefined,
  originalText: string,
): TemporalParseResponse {
  const alternatives = uniqueAlternativesByEpoch(executions
    .map((execution) => alternativeFromEnrichedCandidate(execution.label ?? execution.plan.label, execution.enriched, 'agent+plan', 0.75, originalText))
  ).sort((a, b) => a.epoch - b.epoch);
  return planClarification('instant', question, alternatives, trace, candidateCount, toolPasses, agentAttempts, langfuseTraceId);
}

function responseFromRangePlanClarification(
  question: string,
  executions: Array<{ plan: TemporalPlan; range: PlanRangeResult }>,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId: string | undefined,
  originalText: string,
): TemporalParseResponse {
  const alternatives = uniqueAlternativesByEpoch(executions
    .map((execution) => alternativeFromEnrichedRange(execution.range.label ?? execution.plan.label, execution.range, 'agent+plan', 0.75, originalText))
  ).sort((a, b) => rangeAlternativeSortKey(a) - rangeAlternativeSortKey(b));
  return planClarification('range', question, alternatives, trace, candidateCount, toolPasses, agentAttempts, langfuseTraceId);
}

function planClarification(
  kind: 'instant' | 'range',
  question: string,
  alternatives: NonNullable<TemporalParseResponse['clarificationAlternatives']>,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId: string | undefined,
): TemporalParseResponse {
  const isRange = kind === 'range';
  const insufficientAlternatives = isRange
    ? 'Plan IR produced multiple ranges but not enough usable clarification alternatives.'
    : 'Plan IR produced multiple candidates but not enough usable clarification alternatives.';
  const failure = isRange ? 'Plan IR range clarification failed.' : 'Plan IR clarification failed.';
  const debug: NonNullable<TemporalParseResponse['debug']> = { candidateCount, agentAttempts, toolPasses, trace };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  const response: TemporalParseResponse = {
    status: alternatives.length > 1 ? 'needs_clarification' : 'failed',
    confidence: 0,
    method: 'agent+plan',
    assumptions: [],
    ambiguity: alternatives.length > 1 ? [question] : [insufficientAlternatives],
    validation: {
      passed: false,
      warnings: alternatives.length > 1 ? [question] : [failure],
      checks: [isRange ? 'plan_ir_range_clarification' : 'plan_ir_clarification'],
    },
    debug,
  };
  if (alternatives.length > 1) {
    response.clarificationQuestion = question;
    response.clarificationAlternatives = alternatives;
  }
  return response;
}

export function responseFromFailedPlanIr(
  reason: string,
  trace: TemporalAgentTraceStep[],
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  langfuseTraceId?: string,
): TemporalParseResponse {
  const debug: NonNullable<TemporalParseResponse['debug']> = { candidateCount, agentAttempts, toolPasses, trace };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    status: 'failed',
    confidence: 0,
    method: 'agent+plan',
    assumptions: [],
    ambiguity: [reason],
    validation: {
      passed: false,
      warnings: [reason],
      checks: ['plan_ir'],
    },
    debug,
  };
}

function attachPlanExecutionDebug(
  response: TemporalParseResponse,
  executionStartedAt: number,
  modelName?: string,
  planningDurationMs?: number,
): void {
  ensureGenerationId(response);
  response.debug = response.debug ?? {};
  if (modelName !== undefined) {
    response.debug.model = modelName;
  }
  const executionDurationMs = elapsedMs(executionStartedAt);
  response.debug.firstCandidateMs = planningDurationMs === undefined ? executionDurationMs : planningDurationMs + executionDurationMs;
  response.debug.finalResponseMs = planningDurationMs === undefined ? executionDurationMs : planningDurationMs + executionDurationMs;
  response.debug.agentDurationMs = response.debug.finalResponseMs;
  response.debug.totalDurationMs = response.debug.finalResponseMs;
}
