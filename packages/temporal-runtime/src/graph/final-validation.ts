import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import * as z from 'zod';
import type {
  EnrichedCandidate,
  TemporalFinalValidation,
  TemporalAgentTraceStep,
  TemporalParseResponse,
  TemporalParseRequest,
} from '../types';

const FinalValidationSchema = z.object({
  accepted: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string(),
  missingOrContradictedSignals: z.array(z.string()).default([]),
});

export function onlyFinalizableCandidate(enrichedCandidates: Map<string, EnrichedCandidate>): EnrichedCandidate | null {
  const finalizable = [...enrichedCandidates.values()].filter((candidate) => candidate.finalizable);
  return finalizable.length === 1 ? finalizable[0]! : null;
}

export function blocksAutoFinalize(enriched: EnrichedCandidate, originalText: string): boolean {
  return enriched.candidate.precision === 'date' && hasTrailingNonYearNumber(originalText);
}

function hasTrailingNonYearNumber(text: string): boolean {
  const match = /\b(\d{1,4})\s*$/.exec(text.trim());
  if (!match?.[1]) {
    return false;
  }
  const value = Number(match[1]);
  return !(match[1].length === 4 && value >= 1900 && value <= 2200);
}

export function responseFromRejectedFinalValidation(
  enriched: EnrichedCandidate,
  finalValidation: TemporalFinalValidation,
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  trace: TemporalAgentTraceStep[],
  method: TemporalParseResponse['method'],
  langfuseTraceId?: string,
): TemporalParseResponse {
  const warning = `Final LLM validation rejected candidate: ${finalValidation.reason}`;
  const debug: NonNullable<TemporalParseResponse['debug']> = {
    chosenCandidateId: enriched.candidate.id,
    candidateCount,
    agentAttempts,
    toolPasses,
    trace,
    finalValidation,
  };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    status: 'needs_clarification',
    confidence: Math.min(finalValidation.confidence, 0.3),
    method,
    assumptions: enriched.candidate.assumptions,
    ambiguity: [warning, ...finalValidation.missingOrContradictedSignals],
    validation: {
      passed: false,
      warnings: [warning, ...finalValidation.missingOrContradictedSignals],
      checks: [...(enriched.validation?.checks ?? []), 'llm_final_validation'],
    },
    debug,
  };
}

export function responseFromUnfinalizedAgent(
  candidateCount: number,
  toolPasses: number,
  agentAttempts: number,
  trace: TemporalAgentTraceStep[],
  langfuseTraceId?: string,
): TemporalParseResponse {
  const warning = 'Agent did not produce a validated final candidate.';
  const debug: NonNullable<TemporalParseResponse['debug']> = { candidateCount, agentAttempts, toolPasses, trace };
  if (langfuseTraceId !== undefined) {
    debug.langfuseTraceId = langfuseTraceId;
  }
  return {
    status: 'failed',
    confidence: 0,
    method: 'agent+tools',
    assumptions: [],
    ambiguity: [warning],
    validation: {
      passed: false,
      warnings: [warning],
      checks: ['agent_tool_chain'],
    },
    debug,
  };
}

export function shouldRunFinalValidation(finalized: EnrichedCandidate, agentProposedCandidateIds: Set<string>): boolean {
  if (agentProposedCandidateIds.has(finalized.candidate.id)) {
    return true;
  }
  return finalized.candidate.provenance === 'shift_math' || finalized.candidate.provenance === 'sandbox';
}

export function skippedFinalValidation(finalized: EnrichedCandidate): TemporalFinalValidation {
  return {
    accepted: true,
    confidence: 0.9,
    reason: `Skipped independent LLM validation because ${finalized.candidate.provenance} produced a deterministic candidate that passed built-in validation.`,
    missingOrContradictedSignals: [],
  };
}

export async function validateFinalAnswer(
  model: ChatOpenAI,
  request: TemporalParseRequest,
  finalized: EnrichedCandidate,
  rationale: string,
  trace: TemporalAgentTraceStep[],
  callbacks: BaseCallbackHandler[] | undefined,
): Promise<TemporalFinalValidation> {
  const validator = model.withStructuredOutput(FinalValidationSchema);
  const result = await validator.invoke([
    new SystemMessage(`You are an independent final validation pass for a temporal parser.

Your job is not to be generous. Reject candidates that dropped, contradicted, or guessed around temporal signals in the original input.

Validation rules:
- Accept only if the candidate preserves every date and time signal in the input or states a reasonable ambiguity/assumption.
- Reject if a date-only noon default is used while the input contains a possible time signal, including an unconsumed bare number like "1" after a date phrase.
- Reject if the candidate's displayed date, weekday, timezone, or clock time conflicts with the user's text.
- Do not reject solely because the final weekday differs from a mentioned weekday when the input uses that weekday as an anchor for a relative offset, such as "day after next Saturday" or "two days before Friday". In those cases, validate the full phrase semantics instead of requiring the anchor weekday to equal the final weekday.
- Reject when AM/PM ambiguity, fuzzy shorthand, or trailing tokens materially affect the timestamp and were not handled by the agent.
- Do not reject solely because a weekday qualifier like "next Saturday" has multiple colloquial interpretations when the deterministic tool chain resolved it and the candidate weekday is correct.
- Do not reject solely because leetspeak is obfuscated. If the input uses a leet/l33t/133t time phrase and the agent explicitly interprets it as the cultural clock phrase 13:37, treat that interpretation as supported.
- Do not return a corrected timestamp; only accept or reject this exact candidate.`),
    new HumanMessage(JSON.stringify({
      originalText: request.text,
      calendarContext: request.calendarContext,
      candidate: finalized.candidate,
      facts: finalized.facts,
      formats: finalized.formats,
      deterministicValidation: finalized.validation,
      agentRationale: rationale,
      agentTrace: trace,
    })),
  ], callbacks === undefined ? undefined : { callbacks, runName: 'temporal-final-validation' });
  return {
    accepted: result.accepted,
    confidence: result.confidence,
    reason: result.reason,
    missingOrContradictedSignals: result.missingOrContradictedSignals ?? [],
  };
}
