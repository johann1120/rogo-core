// `session/update` → what Rogo records (plan B3 §3). One fold for both
// runners: the session emits `SessionEventBody`s from it, the headless runner
// fills its accumulator from it. Neither reads the wire shape directly.
//
// A text chunk here is a piece of an assistant message: dsh commits a message
// when it completes (its README), so for dsh it is the whole message, while a
// streaming agent sends many. The hosted session (`AcpSession`, 02 S4) joins
// them under one refId into one finished message. Per-turn token usage
// is a draft in the spec; the stable signal is the session-level
// `usage_update` (context used / window size) and the prompt response's
// `usage` when the agent sends one.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { SessionUpdate } from './AcpClient.js';

export interface FoldedToolCall {
  readonly id: string;
  // The harness's own name (`bash`, `mcp__rogo__submit`).
  readonly name: string;
  readonly title: string;
  readonly kind: string;
  readonly input: Record<string, unknown>;
  // The paths the call named (`locations`), as the harness wrote them.
  readonly locations: readonly string[];
}

export interface FoldedToolUpdate {
  readonly id: string;
  readonly status: 'pending' | 'in_progress' | 'completed' | 'failed' | null;
  // The result's text, when the update carried content.
  readonly text: string | null;
  readonly eventText: (name: string) => string | null;
}

export interface FoldedUsage {
  readonly used: number;
  readonly size: number;
  readonly costUsd: number | null;
}

export interface AcpFoldSink {
  onText: (text: string) => void;
  onThought: (text: string) => void;
  onToolCall: (call: FoldedToolCall) => void;
  onToolUpdate: (update: FoldedToolUpdate) => void;
  onUsage: (usage: FoldedUsage) => void;
}

function textOf(content: { type: string; text?: string } | undefined): string {
  return content?.type === 'text' ? (content.text ?? '') : '';
}

function mcpResultText(output: unknown): string | null {
  if (!isRecord(output) || output['error'] != null) return null;
  const result = output['result'];
  if (!isRecord(result) || result['isError'] === true) return null;
  const content = result['content'];
  if (!Array.isArray(content) || content.length !== 1) return null;
  const block: unknown = content[0];
  return isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string'
    ? block['text']
    : null;
}

export function foldUpdate(update: SessionUpdate, sink: AcpFoldSink): void {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = textOf(update.content);
      if (text.length > 0) sink.onText(text);
      return;
    }
    case 'agent_thought_chunk': {
      const text = textOf(update.content);
      if (text.length > 0) sink.onThought(text);
      return;
    }
    case 'tool_call': {
      const raw = update.rawInput;
      sink.onToolCall({
        id: update.toolCallId,
        name: update.name ?? update.title,
        title: update.title,
        kind: update.kind ?? 'other',
        input:
          raw !== null && typeof raw === 'object' && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {},
        locations: (update.locations ?? []).map((location) => location.path),
      });
      return;
    }
    case 'tool_call_update': {
      const texts = (update.content ?? [])
        .map((c) => (c.type === 'content' ? textOf(c.content) : ''))
        .filter((t) => t.length > 0);
      const text = texts.length > 0 ? texts.join('\n') : null;
      sink.onToolUpdate({
        id: update.toolCallId,
        status: update.status ?? null,
        text,
        eventText: (name) =>
          text ??
          (name === 'repository: read_file' && update.status === 'completed'
            ? mcpResultText(update.rawOutput)
            : null),
      });
      return;
    }
    case 'usage_update': {
      sink.onUsage({
        used: update.used,
        size: update.size,
        costUsd: update.cost?.amount ?? null,
      });
      return;
    }
    default: {
      // plan, plan_update, config_option_update, session_info_update,
      // compaction_*: nothing Rogo records today.
      break;
    }
  }
}
