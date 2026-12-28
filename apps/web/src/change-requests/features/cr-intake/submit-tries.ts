import { countOf } from '@rogo/api-schemas/primitives';

import type {
  TimelineItem,
  ToolCallItem,
} from '@/agent-execution/components/agent-session/projection';

function isSubmit(item: TimelineItem): item is ToolCallItem {
  return item.kind === 'tool' && item.toolName.split(/__|\.|: /).at(-1) === 'submit_proposal';
}

export function isRefusedSubmit(item: TimelineItem): item is ToolCallItem {
  return isSubmit(item) && item.state === 'error';
}

export function submitWords(items: readonly TimelineItem[], stored?: number): string | null {
  const submits = items.filter((item) => isSubmit(item));
  const accepted = submits.findLastIndex((item) => item.state === 'ok');
  const refused =
    stored ?? submits.slice(accepted + 1).filter((item) => item.state === 'error').length;
  const times = countOf(refused, 'time');
  if (submits.at(-1)?.state === 'running') {
    return refused === 0
      ? 'Submitting the proposal'
      : `Submitting the proposal again, refused ${times} so far`;
  }
  return refused === 0 ? null : `Submit refused ${times}, the analyst is fixing it`;
}
