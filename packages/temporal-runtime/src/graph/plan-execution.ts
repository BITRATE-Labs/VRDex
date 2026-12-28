import { candidateToEpoch } from '../deterministic';
import type { RawTemporalPlanStep, TemporalPlan, TemporalPlanStep } from '../plan-ir';
import type { TemporalToolImplementations } from '../tools';
import type { TemporalParseRequest, EnrichedCandidate, TemporalValidation } from '../types';
import { nowMs, elapsedMs, errorMessage, type UnindexedTraceStep, type TemporalGraphOptions } from './graph-context';
import { summarizeValue } from './model';
import { executePlanStep } from './plan-steps';
import {
  isTimeRangePlan,
  type PlanCandidateResult,
  type PlanRangeResult,
  type TemporalPlanStepOutput,
  type PlanCandidateOutput,
} from './plan-types';
import { compactRangeResult, enrichCandidate, compactEnrichedCandidate } from './response';

type RawTemporalPlan = {
  kind?: 'instant' | 'time_range' | undefined;
  label: string;
  rationale: string;
  assumptions?: string[] | undefined;
  confidence?: number | undefined;
  finalStep?: number | null | undefined;
  startStep?: number | null | undefined;
  endStep?: number | null | undefined;
  steps: RawTemporalPlanStep[];
};

export type PlanExecution = {
  plan: TemporalPlan;
  planIndex: number;
  candidates?: PlanCandidateResult[];
  ranges?: PlanRangeResult[];
  error?: string;
  trace: UnindexedTraceStep[];
  toolPasses: number;
  firstCandidateMs?: number;
};

export async function executeTemporalPlan(
  plan: TemporalPlan,
  planIndex: number,
  request: TemporalParseRequest,
  options: TemporalGraphOptions,
): Promise<PlanExecution> {
  const startedAt = nowMs();
  const trace: UnindexedTraceStep[] = [];
  const executions = new Map<number, Promise<TemporalPlanStepOutput>>();

  const recordTool = (stepIndex: number, step: TemporalPlanStep, output: unknown, stepStartedAt: number) => {
    trace.push({
      type: 'tool',
      name: step.operation,
      durationMs: elapsedMs(stepStartedAt),
      input: summarizeValue({ planIndex, plan: plan.label, stepIndex, step }),
      output: summarizeValue(output),
    });
  };

  const executeStep = (
    stepIndex: number,
    path: ReadonlySet<number> = new Set(),
  ): Promise<TemporalPlanStepOutput> => {
    if (path.has(stepIndex)) {
      throw new Error(
        `Plan ${plan.label} contains a cyclic reference through step ${stepIndex}.`,
      );
    }
    const existing = executions.get(stepIndex);
    if (existing !== undefined) {
      return existing;
    }
    const step = plan.steps[stepIndex];
    if (step === undefined) {
      throw new Error(`Plan ${plan.label} references missing step ${stepIndex}.`);
    }
    const dependencyPath = new Set(path);
    dependencyPath.add(stepIndex);
    const execution = executePlanStep(
      step,
      stepIndex,
      (dependencyIndex) => executeStep(dependencyIndex, dependencyPath),
      request,
      options,
      recordTool,
    );
    executions.set(stepIndex, execution);
    return execution;
  };

  try {
    const outputs = await Promise.all(plan.steps.map((_, stepIndex) => executeStep(stepIndex)));
    if (isTimeRangePlan(plan)) {
      const ranges = await enrichedRangesFromPlanOutput(plan, outputs, request, options.implementations);
      trace.push({
        type: 'router',
        name: 'plan_ir_final_range',
        output: { planIndex, plan: plan.label, ranges: ranges.map((range) => compactRangeResult(range, request.text)) },
      });
      return {
        plan,
        planIndex,
        ranges,
        trace,
        toolPasses: trace.filter((step) => step.type === 'tool').length,
        firstCandidateMs: elapsedMs(startedAt),
      };
    }

    const finalOutput = finalPlanOutput(plan, outputs);
    if (finalOutput.kind !== 'candidates') {
      throw new Error(`Plan ${plan.label} final output was ${finalOutput.kind}, not candidates.`);
    }

    const candidates = await Promise.all(finalOutput.candidates.map(async (candidate) => ({
      label: candidate.label,
      enriched: await enrichCandidate(candidate.candidate, request, options.implementations),
    })));
    trace.push({
      type: 'router',
      name: 'plan_ir_final_step',
      output: { planIndex, plan: plan.label, candidates: candidates.map((candidate) => ({ label: candidate.label, candidate: compactEnrichedCandidate(candidate.enriched) })) },
    });
    return {
      plan,
      planIndex,
      candidates,
      trace,
      toolPasses: trace.filter((step) => step.type === 'tool').length,
      firstCandidateMs: elapsedMs(startedAt),
    };
  } catch (error) {
    trace.push({
      type: 'router',
      name: 'plan_ir_plan_failed',
      output: { planIndex, plan: plan.label, error: errorMessage(error) },
    });
    return {
      plan,
      planIndex,
      error: errorMessage(error),
      trace,
      toolPasses: trace.filter((step) => step.type === 'tool').length,
    };
  }
}

function finalPlanOutput(plan: TemporalPlan, outputs: TemporalPlanStepOutput[]): TemporalPlanStepOutput {
  if (plan.finalStep !== null) {
    const output = outputs[plan.finalStep];
    if (output === undefined) {
      throw new Error(
        `Plan ${plan.label} finalStep references missing step ${plan.finalStep}.`,
      );
    }
    if (output.kind !== 'candidates') {
      throw new Error(
        `Plan ${plan.label} finalStep ${plan.finalStep} produced ${output.kind}, not candidates.`,
      );
    }
    return output;
  }

  for (let index = outputs.length - 1; index >= 0; index -= 1) {
    const output = outputs[index];
    if (output?.kind === 'candidates') {
      return output;
    }
  }
  throw new Error(`Plan ${plan.label} did not produce a candidate.`);
}

async function enrichedRangesFromPlanOutput(
  plan: TemporalPlan,
  outputs: TemporalPlanStepOutput[],
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
): Promise<PlanRangeResult[]> {
  const startStep = requireRangeStep(plan.startStep ?? null, plan, 'startStep');
  const endStep = requireRangeStep(plan.endStep ?? null, plan, 'endStep');
  const startOutput = outputs[startStep];
  const endOutput = outputs[endStep];
  if (startOutput?.kind !== 'candidates') {
    throw new Error(`Range plan ${plan.label} startStep ${startStep} did not produce candidates.`);
  }
  if (endOutput?.kind !== 'candidates') {
    throw new Error(`Range plan ${plan.label} endStep ${endStep} did not produce candidates.`);
  }

  const pairs = pairRangeCandidateOutputs(startOutput.candidates, endOutput.candidates);
  const startValidationText = rangeEndpointValidationText(plan, startStep, request.text);
  const endValidationText = rangeEndpointValidationText(plan, endStep, request.text);
  return Promise.all(pairs.map(async (pair) => {
    const [start, end] = await Promise.all([
      enrichCandidate(pair.start.candidate, request, implementations, startValidationText),
      enrichCandidate(pair.end.candidate, request, implementations, endValidationText),
    ]);
    const range: PlanRangeResult = {
      start: { enriched: start, label: pair.start.label },
      end: { enriched: end, label: pair.end.label },
      label: pair.label ?? plan.label,
      validation: validateRange(start, end),
      finalizable: false,
    };
    range.finalizable = range.validation.passed;
    return range;
  }));
}

function rangeEndpointValidationText(plan: TemporalPlan, stepIndex: number, fallback: string): string {
  return planStepValidationText(plan, stepIndex, new Set()) ?? fallback;
}

function planStepValidationText(plan: TemporalPlan, stepIndex: number, seen: Set<number>): string | null {
  if (seen.has(stepIndex)) {
    return null;
  }
  seen.add(stepIndex);
  const step = plan.steps[stepIndex];
  if (step === undefined) {
    return null;
  }

  const parts: string[] = [];
  for (const dependency of [step.baseStep, step.timeStep, step.timeZoneStep]) {
    if (dependency === null) continue;
    const text = planStepValidationText(plan, dependency, seen);
    if (text !== null) parts.push(text);
  }
  parts.push(...validationTextForOperation(step));
  return parts.length > 0 ? parts.join(' ') : null;
}

function validationTextForOperation(step: TemporalPlanStep): string[] {
  switch (step.operation) {
    case 'resolve_calendar_query':
      return optionalPlanText(step.query);
    case 'resolve_clock_time':
    case 'interpret_clock_phrase':
    case 'resolve_timezone':
      return optionalPlanText(step.text);
    case 'resolve_holiday':
      return optionalPlanText(step.holidayName);
    case 'resolve_weekday_anchor':
      return optionalPlanText([step.weekdayAnchor, step.weekday].filter((value) => value !== null).join(' '));
    case 'set_clock_time':
    case 'combine_date_time':
    case 'propose_candidate':
      return step.time === null ? [] : [formatPlanTimeForValidation(step.time)];
    case 'shift_datetime':
      return [];
  }
}

function optionalPlanText(value: string | null): string[] {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? [] : [trimmed];
}

function formatPlanTimeForValidation(time: { hour: number; minute: number }): string {
  return `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`;
}

function requireRangeStep(value: number | null, plan: TemporalPlan, field: 'startStep' | 'endStep'): number {
  if (value === null) {
    throw new Error(`Range plan ${plan.label} requires ${field}.`);
  }
  return value;
}

function pairRangeCandidateOutputs(
  starts: PlanCandidateOutput[],
  ends: PlanCandidateOutput[],
): Array<{ start: PlanCandidateOutput; end: PlanCandidateOutput; label?: string | undefined }> {
  if (starts.length === 0 || ends.length === 0) {
    return [];
  }
  if (starts.length === ends.length) {
    return starts.map((start, index) => ({ start, end: ends[index]!, label: start.label ?? ends[index]?.label }));
  }
  if (starts.length === 1) {
    return ends.map((end) => ({ start: starts[0]!, end, label: end.label ?? starts[0]!.label }));
  }
  if (ends.length === 1) {
    return starts.map((start) => ({ start, end: ends[0]!, label: start.label ?? ends[0]!.label }));
  }
  throw new Error(`Cannot pair ${starts.length} range starts with ${ends.length} range ends.`);
}

export function validateRange(start: EnrichedCandidate, end: EnrichedCandidate): TemporalValidation {
  const warnings: string[] = [];
  if (!start.finalizable) {
    warnings.push(...(start.validation?.warnings ?? ['Range start is not finalizable.']).map((warning) => `Range start: ${warning}`));
  }
  if (!end.finalizable) {
    warnings.push(...(end.validation?.warnings ?? ['Range end is not finalizable.']).map((warning) => `Range end: ${warning}`));
  }
  const startEpoch = candidateToEpoch(start.candidate);
  const endEpoch = candidateToEpoch(end.candidate);
  if (endEpoch <= startEpoch) {
    warnings.push('Range end must be after range start; overnight ranges must explicitly shift the end date.');
  }
  return {
    passed: warnings.length === 0,
    warnings,
    checks: ['range_endpoint_validation', 'range_order_validation'],
  };
}

export function normalizeTemporalPlan(plan: RawTemporalPlan): TemporalPlan {
  const normalized: TemporalPlan = {
    kind: plan.kind ?? 'instant',
    label: plan.label,
    rationale: plan.rationale,
    assumptions: plan.assumptions ?? [],
    confidence: plan.confidence ?? 0.7,
    finalStep: plan.finalStep ?? null,
    startStep: plan.startStep ?? null,
    endStep: plan.endStep ?? null,
    steps: plan.steps.map(normalizeTemporalPlanStep),
  };
  return normalized;
}

function normalizeTemporalPlanStep(step: RawTemporalPlanStep): TemporalPlanStep {
  return {
    ...step,
    assumptions: step.assumptions ?? [],
  };
}
