// A run's conversation items, as the projection gives them, for the live-progress specs.

import type {
  TimelineItem,
  ToolCallItem,
} from '@/agent-execution/components/agent-session/projection';

let seq = 0;
/** One tool call. */
export function tool(
  toolName: string,
  category: ToolCallItem['category'],
  label: string,
): ToolCallItem {
  seq += 1;
  return {
    kind: 'tool',
    id: `t${String(seq)}`,
    seq,
    turnId: 'turn',
    ts: '2026-01-01T00:00:00Z',
    refId: `ref-${String(seq)}`,
    toolName,
    category,
    label,
    state: 'ok',
  };
}

/** One line of the agent's text. */
export function said(text: string): TimelineItem {
  seq += 1;
  return {
    kind: 'agent.text',
    id: `a${String(seq)}`,
    seq,
    turnId: 'turn',
    ts: '2026-01-01T00:00:00Z',
    refId: `ref-${String(seq)}`,
    text,
    streaming: false,
  };
}
