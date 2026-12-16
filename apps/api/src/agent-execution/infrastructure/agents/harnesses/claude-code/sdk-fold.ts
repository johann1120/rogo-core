// ONE reading of an SDK message stream (architecture-review Phase 13).
//
// Two hosts consume the same stream and want different things from it: the
// headless runner accumulates captured turns, transcript and usage into a
// `RunResult`; the interactive session emits live events to viewers. Both used
// to carry their own copy of the message SHAPE — which block types exist,
// where the text lives, how a `tool_result` finds the `tool_use` it answers,
// which field holds per-turn usage — and the copies had already drifted: the
// headless fold read `message.message.usage` and the interactive one
// `message.usage`, so exactly one of them was reading token counts the SDK
// does not put there.
//
// So the shape is read HERE, once, and each host says what to do with what
// was read. This module knows nothing about turns, events, spans or viewers.

import type { SdkMessage, SdkRateLimitInfo } from './sdk.js';
import { summarizeToolResult } from './sdk.js';

export interface FoldedToolCall {
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
}

export interface FoldedToolResult {
  toolUseId: string;
  summary: string;
  isError: boolean;
}

export interface FoldedUsage {
  // EVERY token the model read for this turn — uncached input plus whatever
  // the prompt cache served. See `foldUsage` for why that is the sum and not
  // `input_tokens` alone.
  inputTokens: number;
  outputTokens: number;
  // The share of `inputTokens` that came from the cache. Carried so a run
  // report can tell a smaller prompt from a warmer cache; it is already
  // counted in `inputTokens` and must never be added to it again.
  cachedInputTokens: number;
}

export interface FoldedAssistantTurn {
  // The turn's text, blocks joined — empty when the turn was tools only.
  text: string;
  toolCalls: FoldedToolCall[];
  // Absent when the SDK reported no usage for this turn.
  usage?: FoldedUsage;
  // Why the API turn failed (`rate_limit`, `authentication_failed`, …);
  // absent on a turn that did not.
  error?: string;
  // The API message's id. Not unique per folded turn: one model turn streams
  // as several assistant messages (one per content block) sharing it. Absent
  // when the stream carried none.
  messageId?: string;
  // The `Task` tool_use whose subagent produced this message; absent on the
  // main agent's own.
  parentToolUseId?: string;
}

export interface FoldedResult {
  finalText: string;
  sessionId: string;
  usage: FoldedUsage;
  totalCostUsd?: number;
  stopReason?: string;
  subtype?: string;
  isError: boolean;
  errors: string[];
  numTurns?: number;
  durationMs?: number;
}

// What a host wants to hear about. Every member is optional: a headless run
// has no viewer for deltas or tool progress, and an interactive session builds
// no captured turns.
export interface SdkFoldSink {
  onInit?(init: { sessionId: string; model: string | undefined }): void;
  onTextDelta?(delta: { text: string }): void;
  onAssistant?(turn: FoldedAssistantTurn): void;
  onToolResults?(results: FoldedToolResult[]): void;
  onToolProgress?(progress: {
    toolUseId: string;
    toolName?: string;
    elapsedSeconds?: number;
  }): void;
  onToolRunSummary?(summary: { text: string; toolRefIds: string[] }): void;
  onResult?(result: FoldedResult): void;
  // Where the subscription's plan stands (`rate_limit_event`).
  onRateLimit?(info: SdkRateLimitInfo): void;
}

export function foldSdkMessage(message: SdkMessage, sink: SdkFoldSink): void {
  switch (message.type) {
    case 'system': {
      if (message.subtype === 'init') {
        sink.onInit?.({ sessionId: message.session_id ?? '', model: message.model });
      }
      return;
    }
    case 'stream_event': {
      const delta = message.event?.delta;
      if (delta?.type === 'text_delta' && delta.text) sink.onTextDelta?.({ text: delta.text });
      return;
    }
    case 'assistant': {
      sink.onAssistant?.(assistantTurn(message));
      return;
    }
    case 'user': {
      const results = toolResults(message);
      if (results.length > 0) sink.onToolResults?.(results);
      return;
    }
    case 'tool_progress': {
      toolProgress(message, sink);
      return;
    }
    case 'tool_use_summary': {
      if (message.summary === undefined) return;
      sink.onToolRunSummary?.({
        text: message.summary,
        toolRefIds: message.preceding_tool_use_ids ?? [],
      });
      return;
    }
    case 'result': {
      sink.onResult?.(foldedResult(message));
      return;
    }
    case 'rate_limit_event': {
      if (message.rate_limit_info !== undefined) sink.onRateLimit?.(message.rate_limit_info);
      return;
    }
    default: {
      return;
    }
  }
}

function toolProgress(message: SdkMessage, sink: SdkFoldSink): void {
  if (message.tool_use_id === undefined) return;
  sink.onToolProgress?.({
    toolUseId: message.tool_use_id,
    ...(message.tool_name !== undefined && { toolName: message.tool_name }),
    ...(message.elapsed_time_seconds !== undefined && {
      elapsedSeconds: message.elapsed_time_seconds,
    }),
  });
}

function assistantTurn(message: SdkMessage): FoldedAssistantTurn {
  const blocks = message.message?.content ?? [];
  const text = blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('\n');

  const toolCalls: FoldedToolCall[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.type !== 'tool_use' || block.name === undefined) continue;
    toolCalls.push({
      toolUseId: block.id ?? `tool-${String(index)}`,
      name: block.name,
      input: block.input ?? {},
    });
  }

  const usage = foldUsage(message);
  return {
    text,
    toolCalls,
    ...(usage !== undefined && { usage }),
    ...(message.error !== undefined && { error: message.error }),
    ...(message.message?.id !== undefined && { messageId: message.message.id }),
    ...(typeof message.parent_tool_use_id === 'string' && {
      parentToolUseId: message.parent_tool_use_id,
    }),
  };
}

function toolResults(message: SdkMessage): FoldedToolResult[] {
  const out: FoldedToolResult[] = [];
  for (const block of message.message?.content ?? []) {
    if (block.type !== 'tool_result' || block.tool_use_id === undefined) continue;
    out.push({
      toolUseId: block.tool_use_id,
      summary: summarizeToolResult(block.content),
      isError: block.is_error === true,
    });
  }
  return out;
}

// The SDK has moved per-turn usage between `message.usage` and
// `message.message.usage` across versions; both hosts used to read one and
// silently report zeros when the stream carried the other.
// `input_tokens` is the UNCACHED input only: the Anthropic API reports cache
// hits in `cache_read_input_tokens` and cache writes in
// `cache_creation_input_tokens`, and the Agent SDK passes all three through
// untouched. Reading `input_tokens` alone reported a 71-turn session as having
// read 208 tokens, because the Agent SDK caches the prompt and almost every
// turn was a cache hit — so context size was invisible in exactly the runs we
// wanted to measure it in (cr-test-pipeline-latency Phase 1).
//
// So `inputTokens` here is the whole prefill. That is already what the dsh
// harness reports, so the two harnesses now agree on what the number means
// rather than disagreeing by two orders of magnitude. Cost accounting does not
// go through this: it comes from the SDK's `total_cost_usd`.
function foldUsage(message: SdkMessage): FoldedUsage | undefined {
  const usage = message.message?.usage ?? message.usage;
  if (usage === undefined) return undefined;
  if (usage.input_tokens === undefined && usage.output_tokens === undefined) return undefined;
  const cachedInputTokens =
    (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return {
    inputTokens: (usage.input_tokens ?? 0) + cachedInputTokens,
    outputTokens: usage.output_tokens ?? 0,
    cachedInputTokens,
  };
}

function foldedResult(message: SdkMessage): FoldedResult {
  const usage = foldUsage(message) ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  return {
    finalText: message.result ?? '',
    sessionId: message.session_id ?? '',
    usage,
    ...(message.total_cost_usd !== undefined && { totalCostUsd: message.total_cost_usd }),
    ...(message.stop_reason != null && { stopReason: message.stop_reason }),
    ...(message.subtype !== undefined && { subtype: message.subtype }),
    // A result is an error when the SDK says so, or when its subtype is
    // anything but `success` (error_max_turns, error_during_execution, …).
    isError:
      message.is_error === true || (message.subtype !== undefined && message.subtype !== 'success'),
    errors: message.errors ?? [],
    ...(message.num_turns !== undefined && { numTurns: message.num_turns }),
    ...(message.duration_ms !== undefined && { durationMs: message.duration_ms }),
  };
}
