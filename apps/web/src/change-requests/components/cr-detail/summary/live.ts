// G · live progress, as facts (_plans/activity-view-rework/implementation-plan.md 4.2): a running
// step's work so far, read from its run's conversation projection — the same thread the run's view
// (`step-in/RunThread.tsx`) shows, never `record.transcript` (filed only when a headless run ends).
// Pure: `LiveProgress.tsx` follows the conversation and hands its items here.

import { firstLine, truncate } from '@rogo/api-schemas/primitives';

import type {
  TimelineItem,
  ToolCallItem,
} from '@/agent-execution/components/agent-session/projection';
import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import { formatDuration } from '@/shared/lib/formatDuration';

import type { Live } from './layouts';

export type Stage = 'Reading' | 'Changing' | 'Checking' | 'Handing in';

// A submit tool hands the result in (`submit_design`, `submit_release_plan`, …).
const HANDING_IN = /^(?:submit_|report_step|deliver)/;

// A tool's own name, an MCP server's prefix (`mcp__rogo__`) left off.
const handsIn = (toolName: string): boolean => HANDING_IN.test(toolName.split('__').at(-1) ?? '');

function stageOf(item: TimelineItem): Stage | null {
  if (item.kind === 'deliverable') return 'Handing in';
  if (item.kind !== 'tool') return null;
  if (handsIn(item.toolName)) return 'Handing in';
  switch (item.category) {
    case 'write': {
      return 'Changing';
    }
    case 'exec': {
      return 'Checking';
    }
    default: {
      return 'Reading';
    }
  }
}

/** The kinds of work the run went through, each with how many actions, in the order it began each. */
export function stagesOf(items: readonly TimelineItem[]): Live['stages'] {
  const counts = new Map<Stage, number>();
  for (const item of items) {
    const stage = stageOf(item);
    if (stage !== null) counts.set(stage, (counts.get(stage) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => ({ label, count }));
}

const VERB: Record<ToolCallItem['category'], string> = {
  read: 'Read',
  search: 'Searched',
  write: 'Changed',
  exec: 'Ran',
  subagent: 'Asked a helper',
};

// An action is one line of the feed, never a paragraph.
const LINE_MAX = 100;

/** One action in plain words; null for what is not an action (a system row, a question). */
export function actionOf(item: TimelineItem): string | null {
  switch (item.kind) {
    case 'tool': {
      if (handsIn(item.toolName)) return 'Handed in its result';
      const what = item.label.trim();
      return truncate(
        what === '' ? VERB[item.category] : `${VERB[item.category]} ${what}`,
        LINE_MAX,
      );
    }
    case 'deliverable': {
      return 'Handed in its result';
    }
    case 'agent.text': {
      const line = firstLine(item.text, LINE_MAX);
      return line === '' ? null : line;
    }
    default: {
      return null;
    }
  }
}

/** Its last few actions, newest last. */
export function feedOf(items: readonly TimelineItem[], max = 4): string[] {
  return items
    .flatMap((i) => {
      const a = actionOf(i);
      return a === null ? [] : [a];
    })
    .slice(-max);
}

export interface LiveInput {
  readonly items: readonly TimelineItem[];
  readonly record: ActivityRecordRow | null;
  readonly rounds: number;
  // Now, for an open record's time; null leaves an open record's time out.
  readonly nowMs: number | null;
  // Whether the run's room is followed now; false while it (re)connects.
  readonly connected?: boolean;
}

// How long it has run: up to now while open (no now: left out), else to its own end.
function timeOf(record: ActivityRecordRow | null, nowMs: number | null): string | null {
  return formatDuration(record?.startedAt ?? null, record?.completedAt ?? null, nowMs);
}

/** G's facts for a running step; with no thread, only how long it has been running. */
export function liveOf({ items, record, rounds, nowMs, connected = true }: LiveInput): Live {
  const feed = feedOf(items);
  return {
    now: feed.at(-1) ?? null,
    duration: timeOf(record, nowMs),
    rounds,
    stages: stagesOf(items),
    feed,
    note: connected ? null : 'Reconnecting to the run…',
  };
}
