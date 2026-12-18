import { AIMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import type { TemporalParseRequest } from '../types';
import {
  DEFAULT_OPENAI_MODEL,
  cleanUndefined,
  type TemporalGraphOptions,
  type LangfuseHandler,
  type LangfuseCallbackParams,
} from './graph-context';

export function createChatModel(apiKey: string, model: string, reasoningEffort: string): ChatOpenAI {
  if (model.startsWith('gpt-5')) {
    return new ChatOpenAI({ apiKey, model, reasoning: { effort: normalizeReasoningEffort(reasoningEffort), summary: 'auto' }, useResponsesApi: true });
  }
  return new ChatOpenAI({ apiKey, model, temperature: 0 });
}

export async function createLangfuseHandler(options: TemporalGraphOptions, request: TemporalParseRequest): Promise<LangfuseHandler | null> {
  if (options.langfuse?.enabled !== true) {
    return null;
  }
  const { CallbackHandler } = await import('@langfuse/langchain');
  const params: LangfuseCallbackParams = {
    tags: ['temporal-parse', ...(options.langfuse.tags ?? [])],
    traceMetadata: {
      timeZone: request.calendarContext.timeZone,
      referenceInstant: request.calendarContext.referenceInstant,
      model: options.openaiModel ?? DEFAULT_OPENAI_MODEL,
    },
  };
  if (options.langfuse.sessionId !== undefined) {
    params.sessionId = options.langfuse.sessionId;
  }
  if (options.langfuse.userId !== undefined) {
    params.userId = options.langfuse.userId;
  }
  if (options.langfuse.baseUrl !== undefined) {
    params.baseUrl = options.langfuse.baseUrl;
  }
  return new CallbackHandler(params) as LangfuseHandler;
}

export function getLangfuseTraceId(handler: LangfuseHandler | null): string | undefined {
  return handler?.last_trace_id ?? undefined;
}

function normalizeReasoningEffort(effort: string): 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' {
  if (effort === 'none' || effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh') {
    return effort;
  }
  return 'low';
}

export function summarizeAiMessage(message: AIMessage): unknown {
  return cleanUndefined({
    content: summarizeValue(message.content),
    toolCalls: message.tool_calls?.map((call) => ({ name: call.name, args: summarizeValue(call.args), id: call.id })),
    reasoning: summarizeValue((message.additional_kwargs as { reasoning?: unknown }).reasoning),
  });
}

export function summarizeValue(value: unknown): unknown {
  if (value === undefined || value === null) {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > 1200 ? `${value.slice(0, 1200)}...` : value;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 10).map(summarizeValue);
  }

  const record = value as Record<string, unknown>;
  if (isCandidateLike(record)) {
    return summarizeCandidateRecord(record);
  }
  if (isEnrichedCandidateLike(record)) {
    return summarizeEnrichedCandidateRecord(record);
  }
  if (Array.isArray(record['candidates'])) {
    return cleanUndefined({
      ...Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'candidates')),
      candidates: record['candidates'].map(summarizeValue),
    });
  }

  return cleanUndefined(Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, summarizeValue(entry)]),
  ));
}

function isCandidateLike(record: Record<string, unknown>): boolean {
  return typeof record['id'] === 'string' && typeof record['isoInstant'] === 'string' && typeof record['zonedDateTime'] === 'string';
}

function isEnrichedCandidateLike(record: Record<string, unknown>): boolean {
  return record['candidate'] !== undefined && typeof record['finalizable'] === 'boolean';
}

function summarizeCandidateRecord(record: Record<string, unknown>): Record<string, unknown> {
  return cleanUndefined({
    id: record['id'],
    isoInstant: record['isoInstant'],
    zonedDateTime: record['zonedDateTime'],
    timeZone: record['timeZone'],
    precision: record['precision'],
    provenance: record['provenance'],
    assumptions: record['assumptions'],
  });
}

function summarizeEnrichedCandidateRecord(record: Record<string, unknown>): Record<string, unknown> {
  return cleanUndefined({
    candidate: summarizeValue(record['candidate']),
    facts: summarizeValue(record['facts']),
    validation: summarizeValue(record['validation']),
    finalizable: record['finalizable'],
  });
}
