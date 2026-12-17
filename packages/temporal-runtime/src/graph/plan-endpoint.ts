import type { TemporalPlanIrEndpointConfig, TemporalParseRequest, TemporalPlanIrInstructionPreset } from '../types';
import { ENDPOINT_PLAN_INSTRUCTION_PRESETS } from './endpoint-contract';

export type EndpointCompletion = {
  content: string;
  finishReason?: string;
  usage?: unknown;
};

type OpenAiCompatibleCompletionResponse = {
  choices?: Array<{
    text?: unknown;
    finish_reason?: unknown;
    message?: {
      content?: unknown;
    };
  }>;
  usage?: unknown;
};

export async function invokePlanIrEndpoint(endpoint: TemporalPlanIrEndpointConfig, prompt: string): Promise<EndpointCompletion> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), endpoint.timeoutMs);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (endpoint.apiKey !== undefined) {
      headers['Authorization'] = `Bearer ${endpoint.apiKey}`;
    }
    const payload: Record<string, unknown> = {
      model: endpoint.model,
      max_tokens: endpoint.maxTokens,
      temperature: 0,
    };
    if (endpoint.api === 'chat') {
      payload['messages'] = [{ role: 'user', content: prompt }];
    } else {
      payload['prompt'] = prompt;
    }
    const response = await fetch(planIrEndpointUrl(endpoint), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const bodyText = await response.text();
    if (!response.ok) {
      throw new Error(`Endpoint returned HTTP ${response.status}: ${bodyText.slice(0, 1000)}`);
    }
    return readEndpointCompletion(endpoint, bodyText);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`Endpoint request timed out after ${endpoint.timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function readEndpointCompletion(endpoint: TemporalPlanIrEndpointConfig, bodyText: string): EndpointCompletion {
  const body = JSON.parse(bodyText) as OpenAiCompatibleCompletionResponse;
  const choice = body.choices?.[0];
  const content = endpoint.api === 'chat' ? choice?.message?.content : choice?.text;
  if (typeof content !== 'string') {
    throw new Error(`Endpoint response did not include ${endpoint.api === 'chat' ? 'choices[0].message.content' : 'choices[0].text'}: ${bodyText.slice(0, 1000)}`);
  }
  const completion: EndpointCompletion = {
    content: content.trim(),
  };
  if (choice !== undefined && typeof choice.finish_reason === 'string') {
    completion.finishReason = choice.finish_reason;
  }
  if (body.usage !== undefined) {
    completion.usage = body.usage;
  }
  return completion;
}

export function planIrEndpointUrl(endpoint: TemporalPlanIrEndpointConfig): string {
  let end = endpoint.baseUrl.length;
  while (end > 0 && endpoint.baseUrl.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  const baseUrl = endpoint.baseUrl.slice(0, end);
  const versionedBaseUrl = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
  return `${versionedBaseUrl}/${endpoint.api === 'chat' ? 'chat/completions' : 'completions'}`;
}

export function formatEndpointPlanPrompt(request: TemporalParseRequest, instructionPreset: TemporalPlanIrInstructionPreset, promptFormat: TemporalPlanIrEndpointConfig['promptFormat']): string {
  const input = {
    referenceInstant: request.calendarContext.referenceInstant,
    text: request.text,
    timeZone: request.calendarContext.timeZone,
  };
  const instruction = ENDPOINT_PLAN_INSTRUCTION_PRESETS[instructionPreset];
  if (promptFormat === 'chat') {
    return `${instruction}\n\nInput:\n${formatEndpointInputJson(input)}`;
  }
  return `### Instruction:\n${instruction}\n\n### Input:\n${formatEndpointInputJson(input)}\n\n### Response:\n`;
}

function formatEndpointInputJson(input: { referenceInstant: string; text: string; timeZone: string }): string {
  const entries = [
    ['referenceInstant', input.referenceInstant],
    ['text', input.text],
    ['timeZone', input.timeZone],
  ];
  return `{${entries.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(', ')}}`;
}
