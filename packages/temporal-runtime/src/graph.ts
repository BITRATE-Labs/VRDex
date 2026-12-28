import { runAgentGraph } from './graph/agent';
import { runAmbiguityPolicy, responseFromAmbiguityPolicy } from './graph/ambiguity';
import {
  nowMs,
  planIrEnabled,
  deterministicPreflightEnabled,
  elapsedMs,
  attachTopLevelTiming,
  DEFAULT_TEMPORAL_GRAPH_LIMITS,
  shouldEscalateAfterSemanticConsistencyGate,
  errorMessage,
  type TemporalGraphState,
  type TemporalGraphOptions,
} from './graph/graph-context';
import {
  deterministicParse,
  deterministicShortCircuitBypassReason,
  shouldShortCircuitDeterministic,
  validateDeterministicResolvedResponse,
} from './graph/initial-parse';
import { runPlanIrPath, runEndpointPlanIrPath } from './graph/plan-parser';
import type { TemporalParseRequest, TemporalParseResponse } from './types';

export { DEFAULT_TEMPORAL_GRAPH_LIMITS, type TemporalGraphState, type TemporalGraphOptions } from './graph/graph-context';
export { executeTemporalPlanPlannerOutput } from './graph/plan-results';
export { verifyTemporalParseResponseWithSemanticConsistencyGate } from './graph/semantic-consistency';

export function createInitialTemporalGraphState(request: TemporalParseRequest): TemporalGraphState {
  return {
    request,
    agentAttempts: 0,
    toolPasses: 0,
    candidates: [],
    finalizableCandidateIds: [],
    decisions: [],
    validationFeedback: [],
  };
}

export async function runTemporalCoalescingGraph(
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<TemporalParseResponse> {
  const totalStartedAt = nowMs();
  const hasAgentPath = options.openaiApiKey !== undefined || (planIrEnabled(options.features) && options.planIrEndpoint !== undefined);
  const useDeterministicPreflight = deterministicPreflightEnabled(options.features);

  const ambiguityPolicyStartedAt = nowMs();
  const ambiguityPolicyResult = await runAmbiguityPolicy(request, options.implementations, options.features);
  if (ambiguityPolicyResult !== null) {
    const response = responseFromAmbiguityPolicy(ambiguityPolicyResult, elapsedMs(ambiguityPolicyStartedAt));
    attachTopLevelTiming(response, totalStartedAt, undefined, undefined, options.features);
    return response;
  }

  const fallback = await deterministicParse(request, options.implementations, options.features);
  if (!hasAgentPath) {
    attachTopLevelTiming(fallback, totalStartedAt, undefined, undefined, options.features);
    return fallback;
  }
  if (useDeterministicPreflight) {
    const ready = await checkDeterministicPreflight(request, fallback, options, totalStartedAt);
    if (ready !== undefined) return ready;
  } else {
    fallback.debug = fallback.debug ?? {};
    fallback.debug.shortCircuitReason = 'deterministic_preflight_disabled';
  }

  return runModelPaths(request, fallback, options, totalStartedAt);
}

async function runModelPaths(
  request: TemporalParseRequest,
  fallback: TemporalParseResponse,
  options: TemporalGraphOptions,
  totalStartedAt: number,
): Promise<TemporalParseResponse> {
  const maxToolCalls = options.maxToolCalls ?? DEFAULT_TEMPORAL_GRAPH_LIMITS.maxToolCalls;
  const agentStartedAt = nowMs();

  const finish = (response: TemporalParseResponse) => {
    attachTopLevelTiming(response, totalStartedAt, fallback.debug?.deterministicDurationMs, elapsedMs(agentStartedAt), options.features);
    return response;
  };

  if (planIrEnabled(options.features)) {
    try {
      const planResult = options.planIrEndpoint === undefined
        ? await runPlanIrPath(request, options)
        : await runEndpointPlanIrPath(request, options);
      finish(planResult);
      if (!shouldEscalateAfterSemanticConsistencyGate(planResult) || options.openaiApiKey === undefined) return planResult;
    } catch (error) {
      return finish(deterministicFallback(fallback, 'Plan-IR path', error));
    }
  }

  try {
    const agentResult = await runAgentGraph(request, options, maxToolCalls);
    if (agentResult) return finish(agentResult);
  } catch (error) {
    return finish(deterministicFallback(fallback, 'Agent graph', error));
  }
  return finish(fallback);
}

async function checkDeterministicPreflight(
  request: TemporalParseRequest,
  fallback: TemporalParseResponse,
  options: TemporalGraphOptions,
  totalStartedAt: number,
): Promise<TemporalParseResponse | undefined> {
  const bypassReason = deterministicShortCircuitBypassReason(request, fallback);
  if (shouldShortCircuitDeterministic(fallback) && bypassReason === undefined) {
    fallback.debug = fallback.debug ?? {};
    fallback.debug.shortCircuitReason = fallback.status === 'needs_clarification'
      ? 'deterministic_clarification_ready'
      : 'deterministic_resolved_validation_passed';
    if (fallback.status === 'resolved' && options.openaiApiKey !== undefined) {
      const validationStartedAt = nowMs();
      const validated = await validateDeterministicResolvedResponse(request, fallback, options);
      attachTopLevelTiming(validated, totalStartedAt, fallback.debug.deterministicDurationMs, elapsedMs(validationStartedAt), options.features);
      return validated;
    }
    attachTopLevelTiming(fallback, totalStartedAt, fallback.debug.deterministicDurationMs, undefined, options.features);
    return fallback;
  }
  if (bypassReason !== undefined) {
    fallback.debug = fallback.debug ?? {};
    fallback.debug.shortCircuitReason = bypassReason;
  }
  return undefined;
}

function deterministicFallback(fallback: TemporalParseResponse, stage: string, error: unknown): TemporalParseResponse {
  return {
    ...fallback,
    method: fallback.method === 'deterministic' ? 'fallback' : fallback.method,
    validation: {
      ...fallback.validation,
      warnings: [...fallback.validation.warnings, `${stage} failed; used deterministic fallback: ${errorMessage(error)}`],
    },
  };
}
